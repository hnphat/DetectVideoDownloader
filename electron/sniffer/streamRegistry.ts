import { randomUUID } from 'crypto';
import type { Session } from 'electron';
import type {
  DetectedStream,
  RequestHeaderContext,
  StreamKind,
  VideoElementInfo
} from '../../src/types/media';
import {
  formatResolutionLabel,
  isM3u8Content,
  parseM3u8
} from '../parser/m3u8Parser';
import { detectKindFromUrl } from './networkSniffer';

export interface PageMetaProvider {
  getPageMeta(tabId: number): { url: string; title: string; session: Session } | null;
}

function normalizeUrlKey(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    return `${u.origin}${u.pathname}${u.search}`;
  } catch {
    return rawUrl;
  }
}

function deriveFileNameHint(url: string, pageTitle?: string): string {
  const cleanTitle = (pageTitle || '').trim();
  if (cleanTitle && cleanTitle !== 'New Tab' && cleanTitle !== 'about:blank') {
    return cleanTitle.slice(0, 120);
  }
  try {
    const u = new URL(url);
    const seg = u.pathname.split('/').filter(Boolean).pop() || 'video';
    return seg.replace(/\.(m3u8|mp4|webm|mov|mkv|m4v|mpd)$/i, '') || 'video';
  } catch {
    return 'video';
  }
}

function getDirPrefix(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    const idx = u.pathname.lastIndexOf('/');
    return `${u.origin}${idx >= 0 ? u.pathname.slice(0, idx + 1) : '/'}`;
  } catch {
    return rawUrl;
  }
}

export class StreamRegistry {
  private streamsByTab = new Map<number, DetectedStream[]>();
  private videoInfoByTab = new Map<number, VideoElementInfo[]>();
  private segmentHintByTab = new Map<number, string>();
  private inFlightParse = new Set<string>();

  constructor(
    private metaProvider: PageMetaProvider,
    private onChange: (tabId: number, streams: DetectedStream[]) => void
  ) {}

  getStreams(tabId: number): DetectedStream[] {
    const list = this.streamsByTab.get(tabId) || [];
    return [...list].sort((a, b) => {
      // Prioritize active, then non-DRM, then master playlists, then longest duration, then newest
      if (Boolean(a.isActive) !== Boolean(b.isActive)) return a.isActive ? -1 : 1;
      if ((a.protection === 'none') !== (b.protection === 'none')) {
        return a.protection === 'none' ? -1 : 1;
      }
      if (Boolean(a.isMaster) !== Boolean(b.isMaster)) return a.isMaster ? -1 : 1;
      const durDiff = (b.durationSec || 0) - (a.durationSec || 0);
      if (Math.abs(durDiff) > 5) return durDiff;
      return b.lastActiveAt - a.lastActiveAt;
    });
  }

  getStreamById(streamId: string): DetectedStream | undefined {
    for (const list of this.streamsByTab.values()) {
      const found = list.find((s) => s.id === streamId);
      if (found) return found;
    }
    return undefined;
  }

  clearTab(tabId: number): void {
    this.streamsByTab.set(tabId, []);
    this.videoInfoByTab.delete(tabId);
    this.segmentHintByTab.delete(tabId);
    this.onChange(tabId, []);
  }

  removeTab(tabId: number): void {
    this.streamsByTab.delete(tabId);
    this.videoInfoByTab.delete(tabId);
    this.segmentHintByTab.delete(tabId);
  }

  private ensureTabList(tabId: number): DetectedStream[] {
    let list = this.streamsByTab.get(tabId);
    if (!list) {
      list = [];
      this.streamsByTab.set(tabId, list);
    }
    return list;
  }

  private emit(tabId: number): void {
    this.onChange(tabId, this.getStreams(tabId));
  }

  registerMedia(params: {
    tabId: number;
    url: string;
    kind: StreamKind;
    contentType?: string;
    contentLength?: number;
    headers: RequestHeaderContext;
    source: 'network' | 'dom' | 'manual';
  }): DetectedStream {
    const list = this.ensureTabList(params.tabId);
    const key = normalizeUrlKey(params.url);
    const meta = this.metaProvider.getPageMeta(params.tabId);
    const now = Date.now();

    let existing = list.find((s) => normalizeUrlKey(s.url) === key);
    if (existing) {
      existing.lastActiveAt = now;
      if (params.contentType && !existing.contentType) existing.contentType = params.contentType;
      if (params.contentLength && !existing.contentLength) existing.contentLength = params.contentLength;
      if (params.headers.referer && !existing.headers.referer) existing.headers.referer = params.headers.referer;
      if (params.headers.origin && !existing.headers.origin) existing.headers.origin = params.headers.origin;
      if (params.headers.cookie && !existing.headers.cookie) existing.headers.cookie = params.headers.cookie;
      if (params.headers.userAgent && !existing.headers.userAgent) existing.headers.userAgent = params.headers.userAgent;
      if (params.headers.authorization && !existing.headers.authorization) {
        existing.headers.authorization = params.headers.authorization;
      }
      // If a variant URL of a master playlist is requested directly, mark it active
      this.markMatchingVariantActive(params.tabId, params.url);
      this.reconcileActiveWithVideo(params.tabId);
      this.emit(params.tabId);
      return existing;
    }

    // Check if this HLS URL is already listed as a variant of an existing master playlist
    const parentMaster =
      params.kind === 'hls'
        ? list.find(
            (s) => s.isMaster && s.variants?.some((v) => normalizeUrlKey(v.url) === key)
          )
        : undefined;

    const stream: DetectedStream = {
      id: randomUUID(),
      tabId: params.tabId,
      url: params.url,
      kind: params.kind,
      contentType: params.contentType,
      contentLength: params.contentLength,
      pageUrl: meta?.url,
      pageTitle: meta?.title,
      fileNameHint: deriveFileNameHint(params.url, meta?.title),
      headers: { ...params.headers },
      detectedAt: now,
      lastActiveAt: now,
      source: params.source,
      parsed: params.kind !== 'hls',
      protection: params.kind === 'dash' ? 'drm' : 'none',
      protectionReason:
        params.kind === 'dash'
          ? 'Luồng DASH (.mpd) chưa hỗ trợ tải trực tiếp (thường kèm DRM)'
          : undefined,
      parentMasterId: parentMaster?.id
    };

    if (parentMaster) {
      this.markMatchingVariantActive(params.tabId, params.url);
      // Do not clutter top-level list if already inside parentMaster, but still emit update
      this.emit(params.tabId);
      return parentMaster;
    }

    list.push(stream);
    this.reconcileActiveWithVideo(params.tabId);
    this.emit(params.tabId);

    if (stream.kind === 'hls') {
      void this.parseHlsStream(stream);
    }
    return stream;
  }

  async addManualUrl(tabId: number, rawUrl: string): Promise<DetectedStream> {
    const trimmed = rawUrl.trim();
    if (!trimmed) throw new Error('Vui lòng nhập URL video hoặc link .m3u8');
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(trimmed);
    } catch {
      throw new Error('URL không hợp lệ');
    }
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      throw new Error('Chỉ hỗ trợ URL http:// hoặc https://');
    }

    const meta = this.metaProvider.getPageMeta(tabId);
    const kindByUrl = detectKindFromUrl(trimmed);
    const kind: StreamKind = kindByUrl || 'hls';

    const stream = this.registerMedia({
      tabId,
      url: trimmed,
      kind,
      headers: {
        referer: meta?.url && meta.url.startsWith('http') ? meta.url : undefined,
        origin: meta?.url && meta.url.startsWith('http') ? new URL(meta.url).origin : undefined
      },
      source: 'manual'
    });

    if (stream.kind === 'hls' || !kindByUrl) {
      await this.parseHlsStream(stream, true);
    }
    return stream;
  }

  async refreshStream(streamId: string): Promise<DetectedStream> {
    const stream = this.getStreamById(streamId);
    if (!stream) throw new Error('Không tìm thấy luồng video');
    if (stream.kind === 'hls') {
      await this.parseHlsStream(stream, true);
    }
    return stream;
  }

  recordSegment(tabId: number, segmentUrl: string): void {
    this.segmentHintByTab.set(tabId, segmentUrl);
    const segPrefix = getDirPrefix(segmentUrl);
    const list = this.streamsByTab.get(tabId);
    if (!list) return;

    let changed = false;
    for (const s of list) {
      if (s.kind !== 'hls') continue;
      if (s.isMaster && s.variants && s.variants.length > 0) {
        for (const v of s.variants) {
          const match = getDirPrefix(v.url) === segPrefix;
          if (match && !v.isActive) {
            // Only flip active variant inside this master
            s.variants.forEach((other) => (other.isActive = false));
            v.isActive = true;
            s.isActive = true;
            s.resolutionLabel = v.resolutionLabel || s.resolutionLabel;
            s.width = v.width || s.width;
            s.height = v.height || s.height;
            s.lastActiveAt = Date.now();
            changed = true;
            break;
          }
        }
      } else if (getDirPrefix(s.url) === segPrefix && !s.isActive) {
        s.isActive = true;
        s.lastActiveAt = Date.now();
        changed = true;
      }
    }
    if (changed) this.emit(tabId);
  }

  updateVideoElementInfo(info: VideoElementInfo): void {
    const list = this.videoInfoByTab.get(info.tabId) || [];
    const idx = list.findIndex((v) => v.frameUrl === info.frameUrl && v.src === info.src);
    if (idx >= 0) list[idx] = info;
    else list.push(info);
    // Keep only recent entries
    const cutoff = Date.now() - 60_000;
    this.videoInfoByTab.set(
      info.tabId,
      list.filter((v) => v.updatedAt >= cutoff)
    );

    // If DOM reports a direct non-blob http(s) video URL, register it
    if (!info.isBlob && /^https?:\/\//i.test(info.src)) {
      const kind = detectKindFromUrl(info.src) || 'video';
      this.registerMedia({
        tabId: info.tabId,
        url: info.src,
        kind,
        headers: {
          referer: info.pageUrl && info.pageUrl.startsWith('http') ? info.pageUrl : undefined
        },
        source: 'dom'
      });
    }

    this.reconcileActiveWithVideo(info.tabId);
    this.emit(info.tabId);
  }

  private markMatchingVariantActive(tabId: number, variantUrl: string): void {
    const list = this.streamsByTab.get(tabId);
    if (!list) return;
    const key = normalizeUrlKey(variantUrl);
    for (const s of list) {
      if (!s.isMaster || !s.variants) continue;
      const found = s.variants.find((v) => normalizeUrlKey(v.url) === key);
      if (found) {
        s.variants.forEach((v) => (v.isActive = false));
        found.isActive = true;
        s.isActive = true;
        s.lastActiveAt = Date.now();
      }
    }
  }

  private reconcileActiveWithVideo(tabId: number): void {
    const streams = this.streamsByTab.get(tabId);
    const videos = this.videoInfoByTab.get(tabId);
    if (!streams || streams.length === 0 || !videos || videos.length === 0) return;

    // Pick the best active/playing <video> element (prefer unpaused, largest area)
    const sortedVideos = [...videos].sort((a, b) => {
      if (a.paused !== b.paused) return a.paused ? 1 : -1;
      return b.videoWidth * b.videoHeight - a.videoWidth * a.videoHeight;
    });
    const best = sortedVideos[0];
    if (!best) return;

    const targetHeight = best.videoHeight;
    const targetWidth = best.videoWidth;

    for (const s of streams) {
      if (best.pageTitle && (!s.pageTitle || s.pageTitle === 'New Tab')) {
        s.pageTitle = best.pageTitle;
        s.fileNameHint = deriveFileNameHint(s.url, best.pageTitle);
      }

      if (s.kind === 'hls' && s.isMaster && s.variants && s.variants.length > 0) {
        const hasActiveVariant = s.variants.some((v) => v.isActive);
        if (!hasActiveVariant && targetHeight > 0) {
          const exact = s.variants.find(
            (v) => v.height === targetHeight && (!targetWidth || !v.width || v.width === targetWidth)
          );
          if (exact) {
            s.variants.forEach((v) => (v.isActive = false));
            exact.isActive = true;
            s.isActive = true;
          }
        }
      } else if (s.kind !== 'hls') {
        if (!best.isBlob && best.src && normalizeUrlKey(best.src) === normalizeUrlKey(s.url)) {
          s.isActive = true;
        }
      }
    }

    // Apply DOM video dimensions to single non-master HLS or direct video if missing
    if (targetHeight > 0) {
      const activeStream = streams.find((s) => s.isActive) || (streams.length === 1 ? streams[0] : undefined);
      if (activeStream && !activeStream.isMaster) {
        if (!activeStream.height) {
          activeStream.height = targetHeight;
          activeStream.width = targetWidth;
          activeStream.resolutionLabel = formatResolutionLabel(targetWidth, targetHeight);
        }
        if (best.duration > 0 && Number.isFinite(best.duration) && !activeStream.durationSec) {
          activeStream.durationSec = best.duration;
        }
      }
    }
  }

  private async fetchTextWithSession(
    session: Session,
    url: string,
    headers: RequestHeaderContext
  ): Promise<{ text: string; contentType?: string }> {
    const reqHeaders = new Headers();
    if (headers.referer) reqHeaders.set('Referer', headers.referer);
    if (headers.origin) reqHeaders.set('Origin', headers.origin);
    if (headers.userAgent) reqHeaders.set('User-Agent', headers.userAgent);
    if (headers.authorization) reqHeaders.set('Authorization', headers.authorization);
    if (headers.cookie) reqHeaders.set('Cookie', headers.cookie);

    const res = await session.fetch(url, {
      method: 'GET',
      headers: reqHeaders,
      redirect: 'follow'
    });
    if (!res.ok) {
      if (res.status === 401 || res.status === 403) {
        throw new Error(`HTTP ${res.status}: Link đã hết hạn hoặc bị từ chối truy cập`);
      }
      throw new Error(`HTTP ${res.status} khi tải playlist`);
    }
    const text = await res.text();
    const contentType = res.headers.get('content-type') || undefined;
    return { text, contentType };
  }

  private async parseHlsStream(stream: DetectedStream, force = false): Promise<void> {
    if (this.inFlightParse.has(stream.id) && !force) return;
    const meta = this.metaProvider.getPageMeta(stream.tabId);
    if (!meta) return;

    this.inFlightParse.add(stream.id);
    try {
      const { text, contentType } = await this.fetchTextWithSession(
        meta.session,
        stream.url,
        stream.headers
      );

      if (!isM3u8Content(text)) {
        // Manual URL might actually be a direct video
        if (contentType && contentType.startsWith('video/')) {
          stream.kind = contentType.includes('mp4')
            ? 'mp4'
            : contentType.includes('webm')
              ? 'webm'
              : 'video';
          stream.contentType = contentType;
          stream.parsed = true;
          stream.parseError = undefined;
          this.emit(stream.tabId);
          return;
        }
        throw new Error('URL không trả về playlist M3U8 hợp lệ');
      }

      const parsed = parseM3u8(text, stream.url);
      stream.parsed = true;
      stream.parseError = undefined;
      stream.isMaster = parsed.isMaster;
      stream.isLive = parsed.isLive;
      stream.protection = parsed.protection;
      stream.protectionReason = parsed.protectionReason;
      stream.hasDiscontinuity = parsed.hasDiscontinuity;
      stream.hasInitMap = Boolean(parsed.initMap);

      if (parsed.isMaster) {
        stream.variants = parsed.variants;
        stream.audioTracks = parsed.audioTracks;
        stream.subtitleTracks = parsed.subtitleTracks;

        // If any variant was previously added as top-level before master arrived, fold it in
        const tabList = this.streamsByTab.get(stream.tabId);
        if (tabList) {
          const variantKeys = new Set(parsed.variants.map((v) => normalizeUrlKey(v.url)));
          const filtered = tabList.filter((item) => {
            if (item.id === stream.id) return true;
            if (variantKeys.has(normalizeUrlKey(item.url))) {
              const matched = parsed.variants.find(
                (v) => normalizeUrlKey(v.url) === normalizeUrlKey(item.url)
              );
              if (matched) matched.isActive = true;
              stream.isActive = true;
              return false;
            }
            return true;
          });
          this.streamsByTab.set(stream.tabId, filtered);
        }

        // Probe first/highest variant lightly to obtain duration, LIVE, and DRM status
        const probeTarget = parsed.variants.find((v) => v.isActive) || parsed.variants[0];
        if (probeTarget) {
          try {
            const sub = await this.fetchTextWithSession(
              meta.session,
              probeTarget.url,
              stream.headers
            );
            if (isM3u8Content(sub.text)) {
              const subParsed = parseM3u8(sub.text, probeTarget.url);
              stream.durationSec = subParsed.durationSec || stream.durationSec;
              stream.isLive = subParsed.isLive;
              stream.segmentCount = subParsed.segments.length;
              stream.hasDiscontinuity = subParsed.hasDiscontinuity;
              stream.hasInitMap = Boolean(subParsed.initMap);
              if (subParsed.protection !== 'none' && stream.protection === 'none') {
                stream.protection = subParsed.protection;
                stream.protectionReason = subParsed.protectionReason;
              }
              probeTarget.durationSec = subParsed.durationSec;
              probeTarget.segmentCount = subParsed.segments.length;
              probeTarget.isLive = subParsed.isLive;
              probeTarget.protection = subParsed.protection;
              probeTarget.protectionReason = subParsed.protectionReason;
            }
          } catch {
            // Non-fatal: master metadata is still useful
          }
        }
      } else {
        stream.durationSec = parsed.durationSec;
        stream.segmentCount = parsed.segments.length;
      }

      // Check segment hint for active status
      const segHint = this.segmentHintByTab.get(stream.tabId);
      if (segHint) {
        this.recordSegment(stream.tabId, segHint);
      }
      this.reconcileActiveWithVideo(stream.tabId);
      this.emit(stream.tabId);
    } catch (err) {
      stream.parsed = true;
      stream.parseError = err instanceof Error ? err.message : String(err);
      this.emit(stream.tabId);
    } finally {
      this.inFlightParse.delete(stream.id);
    }
  }
}
