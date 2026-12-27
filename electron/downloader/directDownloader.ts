import fs from 'fs';
import path from 'path';
import { setMaxListeners } from 'events';
import type { Session } from 'electron';
import type { RequestHeaderContext } from '../../src/types/media';
import { fastOpenStream, fastProbeRange, mergeSessionCookies } from './fastHttp';
import { formatHeaderMap } from './fileUtils';

export interface DirectDownloadOptions {
  url: string;
  outputPath: string;
  headers: RequestHeaderContext;
  session: Session;
  concurrency?: number;
  signal: AbortSignal;
  onProgress: (info: {
    downloadedBytes: number;
    totalBytes: number;
    speedBps: number;
    etaSec?: number;
  }) => void;
}

interface ChunkMeta {
  start: number;
  end: number;
  downloaded: number;
}

interface ParallelMeta {
  url: string;
  totalBytes: number;
  chunks: ChunkMeta[];
}

const MIN_PARALLEL_SIZE = 2 * 1024 * 1024; // 2 MB
const MIN_CHUNK_SIZE = 1 * 1024 * 1024; // 1 MB
const MAX_PARALLEL_PARTS = 8;

async function downloadParallelRanges(
  opts: DirectDownloadOptions,
  mergedHeaders: RequestHeaderContext,
  totalBytes: number,
  targetUrl: string
): Promise<string> {
  const partPath = `${opts.outputPath}.part`;
  const metaPath = `${opts.outputPath}.meta.json`;
  const desiredParts = Math.min(
    MAX_PARALLEL_PARTS,
    Math.max(2, opts.concurrency || 6),
    Math.floor(totalBytes / MIN_CHUNK_SIZE)
  );

  let meta: ParallelMeta | null = null;
  if (fs.existsSync(metaPath) && fs.existsSync(partPath)) {
    try {
      const saved = JSON.parse(await fs.promises.readFile(metaPath, 'utf-8')) as ParallelMeta;
      if (saved.totalBytes === totalBytes && Array.isArray(saved.chunks) && saved.chunks.length > 0) {
        meta = saved;
      }
    } catch {
      meta = null;
    }
  }

  if (!meta) {
    const chunkSize = Math.ceil(totalBytes / desiredParts);
    const chunks: ChunkMeta[] = [];
    for (let start = 0; start < totalBytes; start += chunkSize) {
      const end = Math.min(totalBytes - 1, start + chunkSize - 1);
      chunks.push({ start, end, downloaded: 0 });
    }
    meta = { url: targetUrl, totalBytes, chunks };
    // Pre-create target file
    const initHandle = await fs.promises.open(partPath, 'w');
    try {
      await initHandle.truncate(totalBytes);
    } finally {
      await initHandle.close();
    }
  }

  const fh = await fs.promises.open(partPath, 'r+');
  let downloadedBytes = meta.chunks.reduce((sum, c) => sum + c.downloaded, 0);
  let lastReportAt = Date.now();
  let lastBytes = downloadedBytes;
  let lastMetaSaveAt = Date.now();
  let speedBps = 0;

  const saveMeta = async (force = false) => {
    const now = Date.now();
    if (!force && now - lastMetaSaveAt < 1000) return;
    lastMetaSaveAt = now;
    try {
      await fs.promises.writeFile(metaPath, JSON.stringify(meta), 'utf-8');
    } catch {
      // ignore meta write error
    }
  };

  const report = (force = false) => {
    const now = Date.now();
    const dt = (now - lastReportAt) / 1000;
    if (!force && dt < 0.2) return;
    if (dt > 0) {
      const inst = Math.max(0, downloadedBytes - lastBytes) / dt;
      speedBps = speedBps > 0 ? speedBps * 0.55 + inst * 0.45 : inst;
      lastReportAt = now;
      lastBytes = downloadedBytes;
    }
    const remaining = Math.max(0, totalBytes - downloadedBytes);
    const etaSec = speedBps > 0 ? remaining / speedBps : undefined;
    opts.onProgress({ downloadedBytes, totalBytes, speedBps, etaSec });
  };

  report(true);

  const downloadChunk = async (chunk: ChunkMeta): Promise<void> => {
    const maxAttempts = 4;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      if (opts.signal.aborted) throw new Error('ABORTED');
      const offset = chunk.start + chunk.downloaded;
      if (offset > chunk.end) return;

      try {
        const { stream } = await fastOpenStream({
          url: targetUrl,
          headers: mergedHeaders,
          extraHeaders: { Range: `bytes=${offset}-${chunk.end}` },
          signal: opts.signal,
          idleTimeoutMs: 20_000
        });

        let pos = offset;
        await new Promise<void>((resolve, reject) => {
          let chain = Promise.resolve();
          let settled = false;

          const finish = (err?: Error) => {
            if (settled) return;
            settled = true;
            if (err) reject(err);
            else resolve();
          };

          const onAbort = () => {
            (stream as { destroy?: () => void }).destroy?.();
            finish(new Error('ABORTED'));
          };
          opts.signal.addEventListener('abort', onAbort, { once: true });

          stream.on('data', (raw: Buffer | string) => {
            const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
            const writePos = pos;
            pos += buf.byteLength;
            chain = chain
              .then(() => fh.write(buf, 0, buf.byteLength, writePos))
              .then(() => {
                chunk.downloaded += buf.byteLength;
                downloadedBytes += buf.byteLength;
                report();
                void saveMeta(false);
              })
              .catch((err) => {
                (stream as { destroy?: () => void }).destroy?.();
                finish(err instanceof Error ? err : new Error(String(err)));
              });
          });

          stream.on('end', () => {
            opts.signal.removeEventListener('abort', onAbort);
            chain.then(() => finish()).catch((err) => finish(err));
          });
          stream.on('error', (err) => {
            opts.signal.removeEventListener('abort', onAbort);
            finish(opts.signal.aborted ? new Error('ABORTED') : err);
          });
        });

        return;
      } catch (err) {
        if (opts.signal.aborted) throw new Error('ABORTED');
        if (attempt === maxAttempts) throw err;
        await new Promise((r) => setTimeout(r, 250 * attempt));
      }
    }
  };

  try {
    await Promise.all(meta.chunks.map((c) => downloadChunk(c)));
    await fh.close();
    await fs.promises.rm(metaPath, { force: true });
    await fs.promises.rename(partPath, opts.outputPath);
    opts.onProgress({
      downloadedBytes: totalBytes,
      totalBytes,
      speedBps: 0,
      etaSec: 0
    });
    return opts.outputPath;
  } catch (err) {
    await saveMeta(true);
    await fh.close().catch(() => undefined);
    throw err;
  }
}

async function downloadSingleStream(
  opts: DirectDownloadOptions,
  mergedHeaders: RequestHeaderContext
): Promise<string> {
  const partPath = `${opts.outputPath}.part`;
  let existingBytes = 0;
  try {
    const stat = await fs.promises.stat(partPath);
    existingBytes = stat.size;
  } catch {
    existingBytes = 0;
  }

  let bodyStream: NodeJS.ReadableStream | null = null;
  let isResumed = false;
  let contentLength = 0;

  // Try native Keep-Alive stream first, fallback to Electron session.fetch
  try {
    const extraHeaders = existingBytes > 0 ? { Range: `bytes=${existingBytes}-` } : undefined;
    const opened = await fastOpenStream({
      url: opts.url,
      headers: mergedHeaders,
      extraHeaders,
      signal: opts.signal,
      idleTimeoutMs: 20_000
    });
    isResumed = opened.statusCode === 206 && existingBytes > 0;
    const cl = opened.headers['content-length'];
    contentLength = cl ? Number.parseInt(String(cl), 10) : 0;
    bodyStream = opened.stream;
  } catch {
    if (opts.signal.aborted) throw new Error('ABORTED');
    const reqHeaders = new Headers(formatHeaderMap(mergedHeaders));
    if (existingBytes > 0) reqHeaders.set('Range', `bytes=${existingBytes}-`);
    const res = await opts.session.fetch(opts.url, {
      method: 'GET',
      headers: reqHeaders,
      signal: opts.signal,
      redirect: 'follow'
    });
    if (!res.ok) {
      if (res.status === 401 || res.status === 403) {
        throw new Error(`HTTP ${res.status}: Link đã hết hạn hoặc bị từ chối truy cập`);
      }
      throw new Error(`HTTP ${res.status} khi tải video`);
    }
    isResumed = res.status === 206 && existingBytes > 0;
    const cl = res.headers.get('content-length');
    contentLength = cl ? Number.parseInt(cl, 10) : 0;
    if (!res.body) throw new Error('Phản hồi không có nội dung video');

    const reader = res.body.getReader();
    if (!isResumed) existingBytes = 0;
    const totalBytes = isResumed ? existingBytes + contentLength : contentLength;
    const writeStream = fs.createWriteStream(partPath, {
      flags: isResumed ? 'a' : 'w',
      highWaterMark: 1024 * 1024
    });

    let downloadedBytes = existingBytes;
    let lastReportAt = Date.now();
    let lastBytes = existingBytes;
    let speedBps = 0;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (opts.signal.aborted) throw new Error('ABORTED');
        if (value) {
          const ok = writeStream.write(Buffer.from(value));
          if (!ok) await new Promise<void>((r) => writeStream.once('drain', r));
          downloadedBytes += value.byteLength;
          const now = Date.now();
          const dt = (now - lastReportAt) / 1000;
          if (dt >= 0.2) {
            const inst = (downloadedBytes - lastBytes) / dt;
            speedBps = speedBps > 0 ? speedBps * 0.55 + inst * 0.45 : inst;
            lastReportAt = now;
            lastBytes = downloadedBytes;
            const remaining = totalBytes > downloadedBytes ? totalBytes - downloadedBytes : 0;
            opts.onProgress({
              downloadedBytes,
              totalBytes,
              speedBps,
              etaSec: totalBytes > 0 && speedBps > 0 ? remaining / speedBps : undefined
            });
          }
        }
      }
      await new Promise<void>((resolve, reject) => {
        writeStream.end(() => resolve());
        writeStream.on('error', reject);
      });
      await fs.promises.rename(partPath, opts.outputPath);
      opts.onProgress({
        downloadedBytes,
        totalBytes: totalBytes || downloadedBytes,
        speedBps: 0,
        etaSec: 0
      });
      return opts.outputPath;
    } catch (err) {
      writeStream.destroy();
      throw err;
    }
  }

  if (!isResumed) existingBytes = 0;
  const totalBytes = isResumed ? existingBytes + contentLength : contentLength;
  const writeStream = fs.createWriteStream(partPath, {
    flags: isResumed ? 'a' : 'w',
    highWaterMark: 1024 * 1024
  });

  let downloadedBytes = existingBytes;
  let lastReportAt = Date.now();
  let lastBytes = existingBytes;
  let speedBps = 0;

  try {
    await new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        (bodyStream as { destroy?: () => void })?.destroy?.();
        reject(new Error('ABORTED'));
      };
      opts.signal.addEventListener('abort', onAbort, { once: true });

      bodyStream!.on('data', (raw: Buffer | string) => {
        const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
        if (!writeStream.write(buf)) {
          (bodyStream as { pause?: () => void })?.pause?.();
          writeStream.once('drain', () => (bodyStream as { resume?: () => void })?.resume?.());
        }
        downloadedBytes += buf.byteLength;
        const now = Date.now();
        const dt = (now - lastReportAt) / 1000;
        if (dt >= 0.2) {
          const inst = (downloadedBytes - lastBytes) / dt;
          speedBps = speedBps > 0 ? speedBps * 0.55 + inst * 0.45 : inst;
          lastReportAt = now;
          lastBytes = downloadedBytes;
          const remaining = totalBytes > downloadedBytes ? totalBytes - downloadedBytes : 0;
          opts.onProgress({
            downloadedBytes,
            totalBytes,
            speedBps,
            etaSec: totalBytes > 0 && speedBps > 0 ? remaining / speedBps : undefined
          });
        }
      });

      bodyStream!.on('end', () => {
        opts.signal.removeEventListener('abort', onAbort);
        resolve();
      });
      bodyStream!.on('error', (err) => {
        opts.signal.removeEventListener('abort', onAbort);
        reject(opts.signal.aborted ? new Error('ABORTED') : err);
      });
      writeStream.on('error', reject);
    });

    await new Promise<void>((resolve, reject) => {
      writeStream.end(() => resolve());
      writeStream.on('error', reject);
    });
    await fs.promises.rename(partPath, opts.outputPath);
    opts.onProgress({
      downloadedBytes,
      totalBytes: totalBytes || downloadedBytes,
      speedBps: 0,
      etaSec: 0
    });
    return opts.outputPath;
  } catch (err) {
    writeStream.destroy();
    throw err;
  }
}

export async function downloadDirectVideo(opts: DirectDownloadOptions): Promise<string> {
  try {
    setMaxListeners(0, opts.signal);
  } catch {
    // ignore if unsupported
  }
  await fs.promises.mkdir(path.dirname(opts.outputPath), { recursive: true });
  const mergedHeaders = await mergeSessionCookies(opts.session, opts.url, opts.headers);

  // Use multi-connection parallel byte-range download when server supports Accept-Ranges
  if ((opts.concurrency || 1) >= 2) {
    try {
      const probe = await fastProbeRange(opts.url, mergedHeaders, opts.signal);
      if (probe.acceptRanges && probe.totalBytes >= MIN_PARALLEL_SIZE) {
        return await downloadParallelRanges(opts, mergedHeaders, probe.totalBytes, probe.finalUrl);
      }
    } catch {
      if (opts.signal.aborted) throw new Error('ABORTED');
      // Fall back to single stream gracefully
    }
  }

  return downloadSingleStream(opts, mergedHeaders);
}
