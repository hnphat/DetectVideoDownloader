import type { Session } from 'electron';
import type { RequestHeaderContext, StreamKind } from '../../src/types/media';

export interface SniffedMediaEvent {
  webContentsId: number;
  url: string;
  kind: StreamKind;
  contentType?: string;
  contentLength?: number;
  headers: RequestHeaderContext;
  frameUrl?: string;
}

export interface SniffedSegmentEvent {
  webContentsId: number;
  url: string;
  referer?: string;
}

const HLS_CONTENT_TYPES = [
  'application/vnd.apple.mpegurl',
  'application/x-mpegurl',
  'audio/mpegurl',
  'audio/x-mpegurl'
];

const DASH_CONTENT_TYPES = ['application/dash+xml'];

const VIDEO_EXT_MAP: Array<[RegExp, StreamKind]> = [
  [/\.m3u8(\?|$|#)/i, 'hls'],
  [/\.mpd(\?|$|#)/i, 'dash'],
  [/\.mp4(\?|$|#)/i, 'mp4'],
  [/\.m4v(\?|$|#)/i, 'mp4'],
  [/\.webm(\?|$|#)/i, 'webm'],
  [/\.mov(\?|$|#)/i, 'video'],
  [/\.mkv(\?|$|#)/i, 'video']
];

const SEGMENT_EXT_RE = /\.(ts|m4s|cmfv|cmfa)(\?|$|#)/i;
const IGNORE_EXT_RE = /\.(png|jpe?g|gif|webp|svg|ico|woff2?|ttf|css|js|json|html?|xml|vtt|srt)(\?|$|#)/i;

function getHeader(headers: Record<string, string | string[]> | undefined, name: string): string | undefined {
  if (!headers) return undefined;
  const target = name.toLowerCase();
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === target) {
      const val = headers[key];
      return Array.isArray(val) ? val[0] : val;
    }
  }
  return undefined;
}

export function detectKindFromUrl(url: string): StreamKind | null {
  for (const [regex, kind] of VIDEO_EXT_MAP) {
    if (regex.test(url)) return kind;
  }
  return null;
}

export function detectKindFromContentType(contentType: string | undefined): StreamKind | null {
  if (!contentType) return null;
  const ct = contentType.split(';')[0].trim().toLowerCase();
  if (HLS_CONTENT_TYPES.includes(ct)) return 'hls';
  if (DASH_CONTENT_TYPES.includes(ct)) return 'dash';
  if (ct === 'video/mp4') return 'mp4';
  if (ct === 'video/webm') return 'webm';
  if (ct === 'video/mp2t') return null; // segment, handled separately
  if (ct.startsWith('video/')) return 'video';
  return null;
}

export class NetworkSniffer {
  private requestHeaders = new Map<number, RequestHeaderContext>();
  private attachedSessions = new WeakSet<Session>();

  constructor(
    private onMedia: (ev: SniffedMediaEvent) => void,
    private onSegment: (ev: SniffedSegmentEvent) => void
  ) {}

  attach(session: Session): void {
    if (this.attachedSessions.has(session)) return;
    this.attachedSessions.add(session);

    session.webRequest.onBeforeSendHeaders({ urls: ['http://*/*', 'https://*/*'] }, (details, callback) => {
      if (details.webContentsId && details.webContentsId > 0) {
        const ctx: RequestHeaderContext = {
          referer: getHeader(details.requestHeaders, 'referer'),
          origin: getHeader(details.requestHeaders, 'origin'),
          userAgent: getHeader(details.requestHeaders, 'user-agent'),
          cookie: getHeader(details.requestHeaders, 'cookie'),
          authorization: getHeader(details.requestHeaders, 'authorization')
        };
        this.requestHeaders.set(details.id, ctx);
        // Prevent unbounded growth
        if (this.requestHeaders.size > 4000) {
          const oldestKey = this.requestHeaders.keys().next().value;
          if (oldestKey !== undefined) this.requestHeaders.delete(oldestKey);
        }

        if (SEGMENT_EXT_RE.test(details.url)) {
          this.onSegment({
            webContentsId: details.webContentsId,
            url: details.url,
            referer: ctx.referer
          });
        }
      }
      callback({ requestHeaders: details.requestHeaders });
    });

    session.webRequest.onHeadersReceived({ urls: ['http://*/*', 'https://*/*'] }, (details, callback) => {
      const wcId = details.webContentsId;
      const savedHeaders = this.requestHeaders.get(details.id) || {};
      this.requestHeaders.delete(details.id);

      if (wcId && wcId > 0 && details.statusCode >= 200 && details.statusCode < 400) {
        const url = details.url;
        const contentType = getHeader(details.responseHeaders, 'content-type');
        const contentLengthRaw = getHeader(details.responseHeaders, 'content-length');
        const contentLength = contentLengthRaw ? Number.parseInt(contentLengthRaw, 10) : undefined;

        const isSegmentUrl = SEGMENT_EXT_RE.test(url);
        const ctLower = (contentType || '').split(';')[0].trim().toLowerCase();

        if (isSegmentUrl || ctLower === 'video/mp2t') {
          this.onSegment({
            webContentsId: wcId,
            url,
            referer: savedHeaders.referer
          });
        } else {
          const kindByCt = detectKindFromContentType(contentType);
          const kindByUrl = IGNORE_EXT_RE.test(url) ? null : detectKindFromUrl(url);
          const kind = kindByCt || kindByUrl;

          if (kind) {
            // Skip tiny direct video files (< 150 KB, usually tiny hover icons/spinners)
            const isTinyVideo =
              (kind === 'mp4' || kind === 'webm' || kind === 'video') &&
              Number.isFinite(contentLength) &&
              (contentLength as number) > 0 &&
              (contentLength as number) < 150 * 1024;

            if (!isTinyVideo) {
              this.onMedia({
                webContentsId: wcId,
                url,
                kind,
                contentType,
                contentLength: Number.isFinite(contentLength) ? contentLength : undefined,
                headers: savedHeaders
              });
            }
          }
        }
      }

      callback({ responseHeaders: details.responseHeaders });
    });

    session.webRequest.onErrorOccurred({ urls: ['http://*/*', 'https://*/*'] }, (details) => {
      this.requestHeaders.delete(details.id);
    });
  }
}
