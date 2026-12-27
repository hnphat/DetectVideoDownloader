import fs from 'fs';
import path from 'path';

const INVALID_CHARS = /[<>:"/\\|?*\x00-\x1f]/g;

export function sanitizeFileName(name: string, maxLength = 120): string {
  const cleaned = name
    .replace(INVALID_CHARS, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\.+$/, '');
  const safe = cleaned || 'video';
  return safe.slice(0, maxLength).trim();
}

export function ensureUniquePath(dir: string, baseName: string, ext: string): string {
  const cleanExt = ext.startsWith('.') ? ext : `.${ext}`;
  const cleanBase = sanitizeFileName(baseName);
  let candidate = path.join(dir, `${cleanBase}${cleanExt}`);
  let counter = 1;
  while (fs.existsSync(candidate)) {
    candidate = path.join(dir, `${cleanBase} (${counter})${cleanExt}`);
    counter++;
  }
  return candidate;
}

export function formatHeaderMap(headers: {
  referer?: string;
  origin?: string;
  userAgent?: string;
  cookie?: string;
  authorization?: string;
}): Record<string, string> {
  const out: Record<string, string> = {};
  if (headers.referer) out['Referer'] = headers.referer;
  if (headers.origin) out['Origin'] = headers.origin;
  if (headers.userAgent) out['User-Agent'] = headers.userAgent;
  if (headers.cookie) out['Cookie'] = headers.cookie;
  if (headers.authorization) out['Authorization'] = headers.authorization;
  return out;
}

export function formatFfmpegHeadersArg(headers: {
  referer?: string;
  origin?: string;
  userAgent?: string;
  cookie?: string;
  authorization?: string;
}): string | null {
  const entries = Object.entries(formatHeaderMap(headers));
  if (entries.length === 0) return null;
  return entries.map(([k, v]) => `${k}: ${v}`).join('\r\n') + '\r\n';
}

export async function removeDirSafe(dir: string): Promise<void> {
  try {
    await fs.promises.rm(dir, { recursive: true, force: true });
  } catch {
    // ignore cleanup error
  }
}
