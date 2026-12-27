import http from 'http';
import https from 'https';
import zlib from 'zlib';
import type { Session } from 'electron';
import type { RequestHeaderContext } from '../../src/types/media';
import { formatHeaderMap } from './fileUtils';

// Dedicated HTTP/HTTPS Keep-Alive pools eliminate per-segment TCP/TLS handshakes
// and bypass Electron Chromium IPC overhead for bulk media downloads.
export const httpAgent = new http.Agent({
  keepAlive: true,
  keepAliveMsecs: 30_000,
  maxSockets: 64,
  maxFreeSockets: 32,
  scheduling: 'fifo'
});

export const httpsAgent = new https.Agent({
  keepAlive: true,
  keepAliveMsecs: 30_000,
  maxSockets: 64,
  maxFreeSockets: 32,
  scheduling: 'fifo'
});

const MAX_REDIRECTS = 8;
const DEFAULT_IDLE_TIMEOUT_MS = 15_000;

export async function mergeSessionCookies(
  session: Session,
  url: string,
  headers: RequestHeaderContext
): Promise<RequestHeaderContext> {
  try {
    const cookies = await session.cookies.get({ url });
    if (!cookies || cookies.length === 0) return { ...headers };

    const cookieMap = new Map<string, string>();
    if (headers.cookie) {
      for (const pair of headers.cookie.split(';')) {
        const idx = pair.indexOf('=');
        if (idx > 0) {
          cookieMap.set(pair.slice(0, idx).trim(), pair.slice(idx + 1).trim());
        }
      }
    }
    for (const c of cookies) {
      if (c.name) cookieMap.set(c.name, c.value);
    }

    const combined = Array.from(cookieMap.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');

    return {
      ...headers,
      cookie: combined || headers.cookie
    };
  } catch {
    return { ...headers };
  }
}

function buildOutgoingHeaders(
  headers: RequestHeaderContext,
  extra?: Record<string, string>,
  acceptEncoding?: string
): Record<string, string> {
  const out: Record<string, string> = {
    Connection: 'keep-alive',
    Accept: '*/*',
    ...formatHeaderMap(headers)
  };
  if (acceptEncoding) out['Accept-Encoding'] = acceptEncoding;
  if (extra) {
    for (const [k, v] of Object.entries(extra)) {
      if (v !== undefined) out[k] = v;
    }
  }
  return out;
}

export class HttpStatusError extends Error {
  constructor(
    public statusCode: number,
    message: string
  ) {
    super(message);
    this.name = 'HttpStatusError';
  }
}

export interface FastRequestOptions {
  url: string;
  headers: RequestHeaderContext;
  extraHeaders?: Record<string, string>;
  signal: AbortSignal;
  idleTimeoutMs?: number;
  allowCompression?: boolean;
  onData?: (chunk: Buffer) => void;
}

export interface FastBufferResponse {
  buffer: Buffer;
  statusCode: number;
  headers: http.IncomingHttpHeaders;
  finalUrl: string;
}

function openRequest(
  rawUrl: string,
  method: 'GET' | 'HEAD',
  outgoingHeaders: Record<string, string>,
  signal: AbortSignal,
  idleTimeoutMs: number,
  redirectCount = 0
): Promise<{ res: http.IncomingMessage; finalUrl: string }> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error('ABORTED'));
      return;
    }

    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch (err) {
      reject(err);
      return;
    }

    const isHttps = parsed.protocol === 'https:';
    const lib = isHttps ? https : http;
    const agent = isHttps ? httpsAgent : httpAgent;

    let settled = false;
    let idleTimer: NodeJS.Timeout | null = null;

    const clearTimer = () => {
      if (idleTimer) {
        clearTimeout(idleTimer);
        idleTimer = null;
      }
    };

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      clearTimer();
      signal.removeEventListener('abort', onAbort);
      reject(err);
    };

    const onAbort = () => {
      req.destroy(new Error('ABORTED'));
      fail(new Error('ABORTED'));
    };

    const req = lib.request(
      parsed,
      {
        method,
        agent,
        headers: outgoingHeaders
      },
      (res) => {
        clearTimer();
        signal.removeEventListener('abort', onAbort);
        const status = res.statusCode || 0;
        const loc = res.headers.location;

        if (
          loc &&
          (status === 301 || status === 302 || status === 303 || status === 307 || status === 308)
        ) {
          res.resume();
          if (redirectCount >= MAX_REDIRECTS) {
            fail(new Error('Quá nhiều lần chuyển hướng HTTP'));
            return;
          }
          const nextUrl = new URL(loc, rawUrl).toString();
          settled = true;
          openRequest(nextUrl, method, outgoingHeaders, signal, idleTimeoutMs, redirectCount + 1)
            .then(resolve)
            .catch(reject);
          return;
        }

        if (settled) return;
        settled = true;
        resolve({ res, finalUrl: rawUrl });
      }
    );

    const resetIdleTimer = () => {
      clearTimer();
      idleTimer = setTimeout(() => {
        req.destroy(new Error('TIMEOUT'));
        fail(new Error('Kết nối bị treo quá thời gian chờ'));
      }, idleTimeoutMs);
    };

    signal.addEventListener('abort', onAbort, { once: true });
    req.on('error', (err) => {
      if (signal.aborted) fail(new Error('ABORTED'));
      else fail(err instanceof Error ? err : new Error(String(err)));
    });

    resetIdleTimer();
    req.end();
  });
}

function wrapDecompress(res: http.IncomingMessage): NodeJS.ReadableStream {
  const enc = String(res.headers['content-encoding'] || '').toLowerCase().trim();
  if (enc === 'gzip') return res.pipe(zlib.createGunzip());
  if (enc === 'deflate') return res.pipe(zlib.createInflate());
  if (enc === 'br') return res.pipe(zlib.createBrotliDecompress());
  return res;
}

export async function fastFetchBuffer(opts: FastRequestOptions): Promise<FastBufferResponse> {
  const idleTimeoutMs = opts.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
  const outgoing = buildOutgoingHeaders(
    opts.headers,
    opts.extraHeaders,
    opts.allowCompression ? 'gzip, deflate, br' : 'identity'
  );

  const { res, finalUrl } = await openRequest(opts.url, 'GET', outgoing, opts.signal, idleTimeoutMs);
  const status = res.statusCode || 0;

  if (status < 200 || status >= 300) {
    res.resume();
    if (status === 401 || status === 403) {
      throw new HttpStatusError(status, `HTTP ${status}: Link tải đã hết hạn hoặc bị từ chối`);
    }
    throw new HttpStatusError(status, `HTTP ${status}`);
  }

  const stream = wrapDecompress(res);
  const chunks: Buffer[] = [];
  let total = 0;

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    let idleTimer: NodeJS.Timeout | null = null;

    const clearTimer = () => {
      if (idleTimer) {
        clearTimeout(idleTimer);
        idleTimer = null;
      }
    };

    const done = (err?: Error) => {
      if (settled) return;
      settled = true;
      clearTimer();
      opts.signal.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else resolve();
    };

    const resetTimer = () => {
      clearTimer();
      idleTimer = setTimeout(() => {
        res.destroy(new Error('TIMEOUT'));
        done(new Error('Tải dữ liệu bị treo quá thời gian chờ'));
      }, idleTimeoutMs);
    };

    const onAbort = () => {
      res.destroy(new Error('ABORTED'));
      done(new Error('ABORTED'));
    };

    opts.signal.addEventListener('abort', onAbort, { once: true });
    resetTimer();

    stream.on('data', (chunk: Buffer | string) => {
      resetTimer();
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      chunks.push(buf);
      total += buf.byteLength;
      if (opts.onData) opts.onData(buf);
    });
    stream.on('end', () => done());
    stream.on('error', (err) => {
      if (opts.signal.aborted) done(new Error('ABORTED'));
      else done(err instanceof Error ? err : new Error(String(err)));
    });
    res.on('error', (err) => {
      if (opts.signal.aborted) done(new Error('ABORTED'));
      else done(err instanceof Error ? err : new Error(String(err)));
    });
  });

  const buffer = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, total);
  return {
    buffer,
    statusCode: status,
    headers: res.headers,
    finalUrl
  };
}

export async function fastOpenStream(opts: FastRequestOptions): Promise<{
  stream: NodeJS.ReadableStream;
  res: http.IncomingMessage;
  statusCode: number;
  headers: http.IncomingHttpHeaders;
  finalUrl: string;
}> {
  const idleTimeoutMs = opts.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
  const outgoing = buildOutgoingHeaders(opts.headers, opts.extraHeaders, 'identity');
  const { res, finalUrl } = await openRequest(opts.url, 'GET', outgoing, opts.signal, idleTimeoutMs);
  const status = res.statusCode || 0;
  if (status < 200 || status >= 300) {
    res.resume();
    if (status === 401 || status === 403) {
      throw new HttpStatusError(status, `HTTP ${status}: Link tải đã hết hạn hoặc bị từ chối`);
    }
    throw new HttpStatusError(status, `HTTP ${status}`);
  }
  return {
    stream: res,
    res,
    statusCode: status,
    headers: res.headers,
    finalUrl
  };
}

export interface RangeProbeResult {
  totalBytes: number;
  acceptRanges: boolean;
  finalUrl: string;
}

export async function fastProbeRange(
  url: string,
  headers: RequestHeaderContext,
  signal: AbortSignal
): Promise<RangeProbeResult> {
  const outgoing = buildOutgoingHeaders(headers, { Range: 'bytes=0-0' }, 'identity');
  const { res, finalUrl } = await openRequest(url, 'GET', outgoing, signal, 10_000);
  const status = res.statusCode || 0;
  res.resume();

  if (status === 206) {
    const cr = String(res.headers['content-range'] || '');
    const m = /\/(\d+)$/.exec(cr);
    const total = m ? Number.parseInt(m[1], 10) : 0;
    return {
      totalBytes: Number.isFinite(total) ? total : 0,
      acceptRanges: total > 0,
      finalUrl
    };
  }

  if (status >= 200 && status < 300) {
    const cl = res.headers['content-length'];
    const total = cl ? Number.parseInt(String(cl), 10) : 0;
    const ar = String(res.headers['accept-ranges'] || '').toLowerCase();
    return {
      totalBytes: Number.isFinite(total) ? total : 0,
      acceptRanges: ar === 'bytes' && total > 0,
      finalUrl
    };
  }

  return { totalBytes: 0, acceptRanges: false, finalUrl: url };
}
