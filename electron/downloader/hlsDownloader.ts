import fs from 'fs';
import path from 'path';
import { setMaxListeners } from 'events';
import type { Session } from 'electron';
import type { RequestHeaderContext } from '../../src/types/media';
import { isM3u8Content, parseM3u8, type ParsedM3u8 } from '../parser/m3u8Parser';
import { fastFetchBuffer, HttpStatusError, mergeSessionCookies } from './fastHttp';
import { remuxToContainer, resolveFfmpegPath } from './ffmpegMuxer';
import { formatHeaderMap, removeDirSafe } from './fileUtils';

export interface HlsDownloadOptions {
  mediaUrl: string;
  audioUrl?: string;
  outputPath: string;
  tempDir: string;
  headers: RequestHeaderContext;
  session: Session;
  concurrency: number;
  signal: AbortSignal;
  isPaused: () => boolean;
  onStatus: (status: 'preparing' | 'downloading' | 'muxing') => void;
  onProgress: (info: {
    downloadedSegments: number;
    totalSegments: number;
    downloadedBytes: number;
    speedBps: number;
    etaSec?: number;
  }) => void;
}

const STREAM_HIGH_WATER_MARK = 2 * 1024 * 1024; // 2 MB buffer for fast NTFS concatenation

async function fetchViaSession(
  session: Session,
  url: string,
  headers: RequestHeaderContext,
  signal: AbortSignal,
  byteRange?: { length: number; offset: number }
): Promise<Buffer> {
  const reqHeaders = new Headers(formatHeaderMap(headers));
  if (byteRange) {
    reqHeaders.set('Range', `bytes=${byteRange.offset}-${byteRange.offset + byteRange.length - 1}`);
  }
  const res = await session.fetch(url, {
    method: 'GET',
    headers: reqHeaders,
    signal,
    redirect: 'follow'
  });
  if (!res.ok) {
    if (res.status === 401 || res.status === 403) {
      throw new HttpStatusError(res.status, `HTTP ${res.status}: Link tải đã hết hạn hoặc bị từ chối`);
    }
    throw new HttpStatusError(res.status, `HTTP ${res.status}`);
  }
  return Buffer.from(await res.arrayBuffer());
}

async function fetchBinaryWithRetry(
  session: Session,
  url: string,
  headers: RequestHeaderContext,
  signal: AbortSignal,
  opts?: {
    byteRange?: { length: number; offset: number };
    allowCompression?: boolean;
    onChunkBytes?: (bytes: number) => void;
    maxAttempts?: number;
    preferSession?: boolean;
  }
): Promise<Buffer> {
  const maxAttempts = opts?.maxAttempts ?? 4;
  let useSession = Boolean(opts?.preferSession);
  let lastErr: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (signal.aborted) throw new Error('ABORTED');
    let streamedBytes = 0;

    try {
      if (useSession) {
        const buf = await fetchViaSession(session, url, headers, signal, opts?.byteRange);
        opts?.onChunkBytes?.(buf.byteLength);
        return buf;
      }

      const extraHeaders = opts?.byteRange
        ? { Range: `bytes=${opts.byteRange.offset}-${opts.byteRange.offset + opts.byteRange.length - 1}` }
        : undefined;

      const res = await fastFetchBuffer({
        url,
        headers,
        extraHeaders,
        signal,
        allowCompression: opts?.allowCompression,
        idleTimeoutMs: 15_000,
        onData: (chunk) => {
          streamedBytes += chunk.byteLength;
          opts?.onChunkBytes?.(chunk.byteLength);
        }
      });
      return res.buffer;
    } catch (err) {
      // Roll back live byte counter for partial failed attempt
      if (streamedBytes > 0) {
        opts?.onChunkBytes?.(-streamedBytes);
      }
      if (signal.aborted) throw new Error('ABORTED');
      lastErr = err;

      // On first failure with native HTTP (e.g. TLS fingerprint / 403), try Electron session fallback once
      if (!useSession && attempt < maxAttempts) {
        if (err instanceof HttpStatusError && (err.statusCode === 403 || err.statusCode === 401)) {
          useSession = true;
          continue;
        }
        if (!(err instanceof HttpStatusError)) {
          useSession = true;
        }
      } else if (err instanceof HttpStatusError && (err.statusCode === 401 || err.statusCode === 403)) {
        throw err;
      }

      if (attempt < maxAttempts) {
        const delayMs = attempt === 1 ? 150 : attempt === 2 ? 400 : 900;
        await new Promise((r) => setTimeout(r, delayMs));
      }
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

async function fetchPlaylist(
  session: Session,
  url: string,
  headers: RequestHeaderContext,
  signal: AbortSignal
): Promise<ParsedM3u8> {
  const buf = await fetchBinaryWithRetry(session, url, headers, signal, {
    allowCompression: true,
    maxAttempts: 3
  });
  const text = buf.toString('utf-8');
  if (!isM3u8Content(text)) {
    throw new Error('URL không trả về playlist M3U8 hợp lệ');
  }
  return parseM3u8(text, url);
}

async function concatFilesFast(filePaths: string[], destPath: string): Promise<void> {
  await fs.promises.mkdir(path.dirname(destPath), { recursive: true });
  const out = fs.createWriteStream(destPath, { highWaterMark: STREAM_HIGH_WATER_MARK });
  for (const fp of filePaths) {
    await new Promise<void>((resolve, reject) => {
      const inp = fs.createReadStream(fp, { highWaterMark: STREAM_HIGH_WATER_MARK });
      inp.on('error', reject);
      inp.on('end', resolve);
      inp.pipe(out, { end: false });
    });
  }
  await new Promise<void>((resolve, reject) => {
    out.end(() => resolve());
    out.on('error', reject);
  });
}

async function waitWhilePaused(isPaused: () => boolean, signal: AbortSignal): Promise<void> {
  while (isPaused()) {
    if (signal.aborted) throw new Error('ABORTED');
    await new Promise((r) => setTimeout(r, 150));
  }
}

interface DownloadWorkItem {
  url: string;
  targetPath: string;
  byteRange?: { length: number; offset: number };
  isInit?: boolean;
}

export async function downloadHlsVod(opts: HlsDownloadOptions): Promise<string> {
  try {
    setMaxListeners(0, opts.signal);
  } catch {
    // ignore if unsupported
  }
  opts.onStatus('preparing');
  await fs.promises.mkdir(opts.tempDir, { recursive: true });
  await fs.promises.mkdir(path.dirname(opts.outputPath), { recursive: true });

  // Merge latest cookies from Chromium session so native keep-alive pool matches browser auth state
  const mergedHeaders = await mergeSessionCookies(opts.session, opts.mediaUrl, opts.headers);

  // Load media playlist (if user passed a master playlist directly, pick highest variant)
  let videoPlaylist = await fetchPlaylist(opts.session, opts.mediaUrl, mergedHeaders, opts.signal);
  let audioUrl = opts.audioUrl;

  if (videoPlaylist.protection !== 'none') {
    throw new Error(
      videoPlaylist.protectionReason || 'Luồng được bảo vệ DRM/mã hóa — không hỗ trợ tải xuống'
    );
  }

  if (videoPlaylist.isMaster) {
    const chosen = videoPlaylist.variants[0];
    if (!chosen) throw new Error('Master playlist không chứa biến thể video nào');
    if (!audioUrl && chosen.audioTrack?.url) audioUrl = chosen.audioTrack.url;
    videoPlaylist = await fetchPlaylist(opts.session, chosen.url, mergedHeaders, opts.signal);
  }

  if (videoPlaylist.protection !== 'none') {
    throw new Error(
      videoPlaylist.protectionReason || 'Luồng được bảo vệ DRM/mã hóa — không hỗ trợ tải xuống'
    );
  }
  if (videoPlaylist.isLive) {
    throw new Error('Đây là luồng LIVE — vui lòng dùng chế độ Ghi luồng');
  }
  if (videoPlaylist.segments.length === 0) {
    throw new Error('Playlist không chứa segment video nào');
  }

  let audioPlaylist: ParsedM3u8 | undefined;
  if (audioUrl) {
    audioPlaylist = await fetchPlaylist(opts.session, audioUrl, mergedHeaders, opts.signal);
    if (audioPlaylist.protection !== 'none') {
      throw new Error(audioPlaylist.protectionReason || 'Track âm thanh được bảo vệ DRM/mã hóa');
    }
  }

  // Build unified queue so video & audio tracks download in parallel with zero idle tail time
  const workQueue: DownloadWorkItem[] = [];

  const buildTrackPlan = (playlist: ParsedM3u8, prefix: string) => {
    const isFmp4 = Boolean(playlist.initMap);
    const ext = isFmp4 ? '.m4s' : '.ts';
    const files: string[] = [];

    if (playlist.initMap) {
      const initFile = path.join(opts.tempDir, `${prefix}_init.mp4`);
      workQueue.push({
        url: playlist.initMap.url,
        targetPath: initFile,
        byteRange: playlist.initMap.byteRange,
        isInit: true
      });
      files.push(initFile);
    }

    playlist.segments.forEach((seg, i) => {
      const segPath = path.join(opts.tempDir, `${prefix}_seg_${String(i).padStart(6, '0')}${ext}`);
      workQueue.push({
        url: seg.url,
        targetPath: segPath,
        byteRange: seg.byteRange
      });
      files.push(segPath);
    });

    return { files, isFmp4 };
  };

  const videoTrack = buildTrackPlan(videoPlaylist, 'v');
  const audioTrack = audioPlaylist ? buildTrackPlan(audioPlaylist, 'a') : undefined;

  const totalSegments =
    videoPlaylist.segments.length + (audioPlaylist ? audioPlaylist.segments.length : 0);

  let downloadedSegments = 0;
  let downloadedBytes = 0;
  let lastReportAt = Date.now();
  let lastBytes = 0;
  let speedBps = 0;

  // Read existing temp filenames once (avoids per-segment stat syscalls on fresh downloads)
  const existingSizes = new Map<string, number>();
  try {
    const entries = await fs.promises.readdir(opts.tempDir);
    await Promise.all(
      entries
        .filter((name) => !name.endsWith('.tmp'))
        .map(async (name) => {
          try {
            const full = path.join(opts.tempDir, name);
            const st = await fs.promises.stat(full);
            if (st.size > 0) existingSizes.set(full, st.size);
          } catch {
            // ignore
          }
        })
    );
  } catch {
    // fresh directory
  }

  const report = (force = false) => {
    const now = Date.now();
    const dt = (now - lastReportAt) / 1000;
    if (!force && dt < 0.2) return;
    if (dt > 0) {
      const delta = Math.max(0, downloadedBytes - lastBytes);
      const inst = delta / dt;
      speedBps = speedBps > 0 ? speedBps * 0.55 + inst * 0.45 : inst;
      lastReportAt = now;
      lastBytes = downloadedBytes;
    }
    const remainingSegs = Math.max(0, totalSegments - downloadedSegments);
    const avgSegBytes = downloadedSegments > 0 ? downloadedBytes / downloadedSegments : 0;
    const etaSec =
      speedBps > 0 && avgSegBytes > 0 ? (remainingSegs * avgSegBytes) / speedBps : undefined;

    opts.onProgress({
      downloadedSegments,
      totalSegments,
      downloadedBytes: Math.max(0, downloadedBytes),
      speedBps,
      etaSec
    });
  };

  opts.onStatus('downloading');
  report(true);

  let cursor = 0;
  const workerCount = Math.min(Math.max(1, opts.concurrency), workQueue.length);

  // Share a single session fallback flag if the server consistently blocks native HTTP
  let preferSession = false;

  const worker = async () => {
    while (true) {
      await waitWhilePaused(opts.isPaused, opts.signal);
      if (opts.signal.aborted) throw new Error('ABORTED');
      const idx = cursor++;
      if (idx >= workQueue.length) return;

      const item = workQueue[idx];
      const existingSize = existingSizes.get(item.targetPath);
      if (existingSize && existingSize > 0) {
        downloadedBytes += existingSize;
        if (!item.isInit) downloadedSegments++;
        report();
        continue;
      }

      const buf = await fetchBinaryWithRetry(opts.session, item.url, mergedHeaders, opts.signal, {
        byteRange: item.byteRange,
        preferSession,
        onChunkBytes: (delta) => {
          downloadedBytes = Math.max(0, downloadedBytes + delta);
          report();
        }
      }).catch(async (err) => {
        if (err instanceof HttpStatusError && err.statusCode === 403 && !preferSession) {
          preferSession = true;
          return fetchBinaryWithRetry(opts.session, item.url, mergedHeaders, opts.signal, {
            byteRange: item.byteRange,
            preferSession: true,
            onChunkBytes: (delta) => {
              downloadedBytes = Math.max(0, downloadedBytes + delta);
              report();
            }
          });
        }
        throw err;
      });

      const tmpPart = `${item.targetPath}.tmp`;
      await fs.promises.writeFile(tmpPart, buf);
      await fs.promises.rename(tmpPart, item.targetPath);

      if (!item.isInit) downloadedSegments++;
      report();
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  report(true);

  opts.onStatus('muxing');

  let finalOutput = opts.outputPath;
  const ffmpegAvailable = Boolean(resolveFfmpegPath());

  if (!ffmpegAvailable) {
    const parsed = path.parse(opts.outputPath);
    finalOutput = path.join(parsed.dir, `${parsed.name}${videoTrack.isFmp4 ? '.mp4' : '.ts'}`);
    await concatFilesFast(videoTrack.files, finalOutput);
    await removeDirSafe(opts.tempDir);
    return finalOutput;
  }

  let videoCombined: string;
  let useConcatList = false;

  if (!videoTrack.isFmp4 && videoPlaylist.hasDiscontinuity) {
    const listPath = path.join(opts.tempDir, 'v_concat.txt');
    const lines = videoTrack.files.map((fp) => `file '${fp.replace(/'/g, "'\\''")}'`);
    await fs.promises.writeFile(listPath, lines.join('\n'), 'utf-8');
    videoCombined = listPath;
    useConcatList = true;
  } else {
    videoCombined = path.join(
      opts.tempDir,
      videoTrack.isFmp4 ? 'v_combined.mp4' : 'v_combined.ts'
    );
    await concatFilesFast(videoTrack.files, videoCombined);
  }

  let audioCombined: string | undefined;
  if (audioTrack) {
    audioCombined = path.join(
      opts.tempDir,
      audioTrack.isFmp4 ? 'a_combined.mp4' : 'a_combined.ts'
    );
    await concatFilesFast(audioTrack.files, audioCombined);
  }

  finalOutput = await remuxToContainer({
    videoInput: videoCombined,
    audioInput: audioCombined,
    outputPath: opts.outputPath,
    isMpegTs: !videoTrack.isFmp4,
    isConcatList: useConcatList,
    autoFallbackMkv: true
  });

  await removeDirSafe(opts.tempDir);
  return finalOutput;
}
