import { spawn, type ChildProcess } from 'child_process';
import fs from 'fs';
import path from 'path';
import type { RequestHeaderContext } from '../../src/types/media';
import { formatFfmpegHeadersArg } from './fileUtils';

let cachedFfmpegPath: string | null | undefined;

export function resolveFfmpegPath(): string | null {
  if (cachedFfmpegPath !== undefined) return cachedFfmpegPath;

  const candidates: string[] = [];

  if (process.resourcesPath) {
    candidates.push(
      path.join(process.resourcesPath, 'app.asar.unpacked', 'node_modules', 'ffmpeg-static', 'ffmpeg.exe'),
      path.join(process.resourcesPath, 'ffmpeg.exe')
    );
  }

  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const rawPath: string | null = require('ffmpeg-static');
    if (rawPath) {
      candidates.push(rawPath.replace('app.asar', 'app.asar.unpacked'));
      candidates.push(rawPath);
    }
  } catch {
    // Fallback below
  }

  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) {
      cachedFfmpegPath = candidate;
      return cachedFfmpegPath;
    }
  }

  cachedFfmpegPath = null;
  return null;
}

function runFfmpeg(args: string[]): Promise<void> {
  const ffmpegPath = resolveFfmpegPath();
  if (!ffmpegPath) {
    return Promise.reject(new Error('Không tìm thấy FFmpeg đi kèm ứng dụng'));
  }
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegPath, args, { windowsHide: true });
    let stderr = '';
    proc.stderr?.on('data', (chunk) => {
      stderr += String(chunk);
      if (stderr.length > 8000) stderr = stderr.slice(-8000);
    });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`FFmpeg thoát với mã ${code}: ${stderr.split('\n').slice(-4).join(' ')}`));
    });
  });
}

export interface RemuxOptions {
  videoInput: string;
  audioInput?: string;
  outputPath: string;
  isMpegTs: boolean;
  isConcatList?: boolean;
  autoFallbackMkv?: boolean;
}

/**
 * Lossless stream copy remux (-c copy) — keeps exact video/audio quality, FPS, and codecs from web.
 */
export async function remuxToContainer(opts: RemuxOptions): Promise<string> {
  const buildArgs = (targetPath: string, useMkv: boolean): string[] => {
    const args: string[] = ['-y', '-hide_banner', '-loglevel', 'warning'];

    if (opts.isConcatList) {
      args.push('-f', 'concat', '-safe', '0');
    }
    args.push('-i', opts.videoInput);

    if (opts.audioInput) {
      args.push('-i', opts.audioInput);
      args.push('-map', '0:v:0', '-map', '1:a:0?');
    }

    args.push('-c', 'copy');

    if (!useMkv && opts.isMpegTs) {
      args.push('-bsf:a', 'aac_adtstoasc');
    }
    if (!useMkv) {
      args.push('-movflags', '+faststart');
    }

    args.push(targetPath);
    return args;
  };

  const isMkvTarget = opts.outputPath.toLowerCase().endsWith('.mkv');
  try {
    await runFfmpeg(buildArgs(opts.outputPath, isMkvTarget));
    return opts.outputPath;
  } catch (err) {
    if (!isMkvTarget && opts.autoFallbackMkv !== false) {
      const parsed = path.parse(opts.outputPath);
      const mkvPath = path.join(parsed.dir, `${parsed.name}.mkv`);
      await runFfmpeg(buildArgs(mkvPath, true));
      return mkvPath;
    }
    throw err;
  }
}

export interface LiveRecorderHandle {
  stop: () => Promise<void>;
  kill: () => void;
  promise: Promise<string>;
}

/**
 * Records a live HLS stream losslessly (-c copy) to MPEG-TS, then remuxes to MP4 when stopped.
 */
export function startLiveRecording(params: {
  url: string;
  outputPath: string;
  headers: RequestHeaderContext;
  onTick?: (elapsedSec: number, bytes: number) => void;
}): LiveRecorderHandle {
  const ffmpegPath = resolveFfmpegPath();
  if (!ffmpegPath) {
    throw new Error('Không tìm thấy FFmpeg đi kèm ứng dụng');
  }

  const parsed = path.parse(params.outputPath);
  const tempTsPath = path.join(parsed.dir, `.${parsed.name}.live.ts`);
  const args: string[] = ['-y', '-hide_banner', '-loglevel', 'warning'];

  const headerArg = formatFfmpegHeadersArg(params.headers);
  if (headerArg) {
    args.push('-headers', headerArg);
  }

  args.push('-i', params.url, '-c', 'copy', '-f', 'mpegts', tempTsPath);

  const proc: ChildProcess = spawn(ffmpegPath, args, {
    windowsHide: true,
    stdio: ['pipe', 'ignore', 'pipe']
  });

  let stderr = '';
  let stoppedManually = false;
  let aborted = false;
  const startedAt = Date.now();

  proc.stderr?.on('data', (chunk) => {
    stderr += String(chunk);
    if (stderr.length > 4000) stderr = stderr.slice(-4000);
  });

  const timer = setInterval(() => {
    if (!params.onTick) return;
    let bytes = 0;
    try {
      bytes = fs.statSync(tempTsPath).size;
    } catch {
      bytes = 0;
    }
    params.onTick((Date.now() - startedAt) / 1000, bytes);
  }, 800);

  const promise = new Promise<string>((resolve, reject) => {
    proc.on('error', (err) => {
      clearInterval(timer);
      reject(err);
    });

    proc.on('close', async (code) => {
      clearInterval(timer);
      if (aborted) {
        try {
          await fs.promises.rm(tempTsPath, { force: true });
        } catch {
          // ignore
        }
        reject(new Error('CANCELLED'));
        return;
      }

      const exists = fs.existsSync(tempTsPath) && fs.statSync(tempTsPath).size > 0;
      if ((code === 0 || stoppedManually || code === 255) && exists) {
        try {
          const finalPath = await remuxToContainer({
            videoInput: tempTsPath,
            outputPath: params.outputPath,
            isMpegTs: true,
            autoFallbackMkv: true
          });
          await fs.promises.rm(tempTsPath, { force: true });
          resolve(finalPath);
        } catch {
          // Fallback: keep the valid .ts file
          const tsOut = path.join(parsed.dir, `${parsed.name}.ts`);
          try {
            await fs.promises.rename(tempTsPath, tsOut);
            resolve(tsOut);
          } catch (e) {
            reject(e);
          }
        }
      } else {
        reject(new Error(`Ghi luồng LIVE thất bại (${code}): ${stderr.split('\n').slice(-3).join(' ')}`));
      }
    });
  });

  const stop = async (): Promise<void> => {
    stoppedManually = true;
    try {
      proc.stdin?.write('q\n');
    } catch {
      proc.kill('SIGTERM');
    }
  };

  const kill = (): void => {
    aborted = true;
    try {
      proc.kill('SIGTERM');
    } catch {
      // ignore
    }
  };

  return { stop, kill, promise };
}
