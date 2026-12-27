import type {
  HlsAudioTrack,
  HlsSubtitleTrack,
  HlsVariant,
  StreamProtection
} from '../../src/types/media';

export interface ParsedSegment {
  url: string;
  duration: number;
  discontinuity: boolean;
  byteRange?: { length: number; offset: number };
}

export interface ParsedInitMap {
  url: string;
  byteRange?: { length: number; offset: number };
}

export interface ParsedM3u8 {
  url: string;
  isMaster: boolean;
  isLive: boolean;
  protection: StreamProtection;
  protectionReason?: string;
  durationSec: number;
  hasDiscontinuity: boolean;
  initMap?: ParsedInitMap;
  variants: HlsVariant[];
  audioTracks: HlsAudioTrack[];
  subtitleTracks: HlsSubtitleTrack[];
  segments: ParsedSegment[];
}

const DRM_KEYFORMATS = [
  'edef8ba9-79d6-4ace-a3c8-27dcd51d21ed', // Widevine
  'com.apple.streamingkeydelivery', // FairPlay
  'com.microsoft.playready', // PlayReady
  '9a04f079-9840-4286-ab92-e65be0885f95', // PlayReady UUID
  '94ce86fb-07ff-4f43-adb8-93d2fa968ca2', // FairPlay UUID
  'com.widevine.alpha'
];

export function resolveUrl(baseUrl: string, maybeRelative: string): string {
  try {
    return new URL(maybeRelative, baseUrl).toString();
  } catch {
    return maybeRelative;
  }
}

export function parseAttributeList(input: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const regex = /([A-Z0-9-]+)=("([^"]*)"|[^,]*)/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(input)) !== null) {
    const key = match[1].trim().toUpperCase();
    const rawVal = match[3] !== undefined ? match[3] : match[2];
    attrs[key] = rawVal.trim();
  }
  return attrs;
}

export function formatResolutionLabel(width?: number, height?: number): string | undefined {
  if (!height || height <= 0) {
    if (width && width > 0) return `${width}w`;
    return undefined;
  }
  if (height >= 2160 || (width && width >= 3840)) return '4K (2160p)';
  if (height >= 1440 || (width && width >= 2560)) return '1440p';
  if (height >= 1080 || (width && width >= 1920)) return '1080p';
  if (height >= 720 || (width && width >= 1280)) return '720p';
  if (height >= 480) return '480p';
  if (height >= 360) return '360p';
  if (height >= 240) return '240p';
  return `${height}p`;
}

function parseByteRange(raw: string | undefined, prevEnd: number): { length: number; offset: number } | undefined {
  if (!raw) return undefined;
  const parts = raw.split('@');
  const length = Number.parseInt(parts[0], 10);
  if (!Number.isFinite(length) || length <= 0) return undefined;
  const offset = parts.length > 1 ? Number.parseInt(parts[1], 10) : prevEnd;
  if (!Number.isFinite(offset) || offset < 0) return undefined;
  return { length, offset };
}

function detectKeyProtection(attrs: Record<string, string>): {
  protection: StreamProtection;
  reason?: string;
} {
  const method = (attrs['METHOD'] || 'NONE').toUpperCase();
  if (method === 'NONE') return { protection: 'none' };

  const keyFormat = (attrs['KEYFORMAT'] || '').toLowerCase();
  const uri = (attrs['URI'] || '').toLowerCase();

  if (
    method.includes('SAMPLE-AES') ||
    DRM_KEYFORMATS.some((kf) => keyFormat.includes(kf)) ||
    uri.startsWith('skd://') ||
    uri.startsWith('data:text/plain;base64,')
  ) {
    let system = 'DRM';
    if (keyFormat.includes('edef8ba9') || keyFormat.includes('widevine')) system = 'Widevine DRM';
    else if (keyFormat.includes('streamingkeydelivery') || keyFormat.includes('94ce86fb') || uri.startsWith('skd://'))
      system = 'FairPlay DRM';
    else if (keyFormat.includes('playready') || keyFormat.includes('9a04f079')) system = 'PlayReady DRM';
    else if (method.includes('SAMPLE-AES')) system = `${method} DRM`;

    return {
      protection: 'drm',
      reason: `Luồng được bảo vệ bởi ${system} — không hỗ trợ tải xuống`
    };
  }

  return {
    protection: 'encrypted',
    reason: `Luồng sử dụng mã hóa (${method}) — không hỗ trợ giải mã/tải xuống`
  };
}

function mergeProtection(
  current: { protection: StreamProtection; reason?: string },
  next: { protection: StreamProtection; reason?: string }
): { protection: StreamProtection; reason?: string } {
  if (current.protection === 'drm') return current;
  if (next.protection === 'drm') return next;
  if (current.protection === 'encrypted') return current;
  if (next.protection === 'encrypted') return next;
  return { protection: 'none' };
}

export function isM3u8Content(text: string): boolean {
  const trimmed = text.replace(/^\uFEFF/, '').trimStart();
  return trimmed.startsWith('#EXTM3U');
}

export function parseM3u8(content: string, baseUrl: string): ParsedM3u8 {
  const clean = content.replace(/^\uFEFF/, '');
  const lines = clean.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

  if (lines.length === 0 || !lines[0].startsWith('#EXTM3U')) {
    throw new Error('Nội dung không phải playlist M3U8 hợp lệ (thiếu #EXTM3U)');
  }

  const hasStreamInf = lines.some((l) => l.startsWith('#EXT-X-STREAM-INF:'));
  const variants: HlsVariant[] = [];
  const audioTracks: HlsAudioTrack[] = [];
  const subtitleTracks: HlsSubtitleTrack[] = [];
  const segments: ParsedSegment[] = [];

  let protectionState: { protection: StreamProtection; reason?: string } = { protection: 'none' };
  let hasEndList = false;
  let hasDiscontinuity = false;
  let initMap: ParsedInitMap | undefined;

  let pendingVariant: Partial<HlsVariant> | null = null;
  let pendingDuration: number | null = null;
  let pendingByteRangeRaw: string | undefined;
  let pendingDiscontinuity = false;
  let prevSegmentEnd = 0;
  let prevInitEnd = 0;

  for (const line of lines) {
    if (line.startsWith('#EXT-X-KEY:') || line.startsWith('#EXT-X-SESSION-KEY:')) {
      const attrs = parseAttributeList(line.slice(line.indexOf(':') + 1));
      protectionState = mergeProtection(protectionState, detectKeyProtection(attrs));
      continue;
    }

    if (line.startsWith('#EXT-X-CONTENT-PROTECTION')) {
      protectionState = {
        protection: 'drm',
        reason: 'Luồng có nội dung bảo vệ DRM — không hỗ trợ tải xuống'
      };
      continue;
    }

    if (line.startsWith('#EXT-X-MEDIA:')) {
      const attrs = parseAttributeList(line.slice('#EXT-X-MEDIA:'.length));
      const type = (attrs['TYPE'] || '').toUpperCase();
      const groupId = attrs['GROUP-ID'] || 'default';
      const name = attrs['NAME'] || attrs['LANGUAGE'] || groupId;
      const language = attrs['LANGUAGE'];
      const isDefault = (attrs['DEFAULT'] || '').toUpperCase() === 'YES';
      const autoSelect = (attrs['AUTOSELECT'] || '').toUpperCase() === 'YES';
      const url = attrs['URI'] ? resolveUrl(baseUrl, attrs['URI']) : undefined;

      if (type === 'AUDIO') {
        audioTracks.push({ groupId, name, language, isDefault, autoSelect, url });
      } else if (type === 'SUBTITLES') {
        subtitleTracks.push({ groupId, name, language, isDefault, url });
      }
      continue;
    }

    if (line.startsWith('#EXT-X-STREAM-INF:')) {
      const attrs = parseAttributeList(line.slice('#EXT-X-STREAM-INF:'.length));
      const bandwidth = Number.parseInt(attrs['BANDWIDTH'] || '0', 10) || 0;
      const averageBandwidth = attrs['AVERAGE-BANDWIDTH']
        ? Number.parseInt(attrs['AVERAGE-BANDWIDTH'], 10)
        : undefined;

      let width: number | undefined;
      let height: number | undefined;
      if (attrs['RESOLUTION']) {
        const resParts = attrs['RESOLUTION'].toLowerCase().split('x');
        if (resParts.length === 2) {
          const w = Number.parseInt(resParts[0], 10);
          const h = Number.parseInt(resParts[1], 10);
          if (Number.isFinite(w) && w > 0) width = w;
          if (Number.isFinite(h) && h > 0) height = h;
        }
      }

      const frameRate = attrs['FRAME-RATE'] ? Number.parseFloat(attrs['FRAME-RATE']) : undefined;
      pendingVariant = {
        bandwidth,
        averageBandwidth: Number.isFinite(averageBandwidth) ? averageBandwidth : undefined,
        width,
        height,
        resolutionLabel: formatResolutionLabel(width, height),
        frameRate: Number.isFinite(frameRate) ? frameRate : undefined,
        codecs: attrs['CODECS'],
        audioGroupId: attrs['AUDIO'],
        subtitleGroupId: attrs['SUBTITLES']
      };
      continue;
    }

    if (line.startsWith('#EXT-X-MAP:')) {
      const attrs = parseAttributeList(line.slice('#EXT-X-MAP:'.length));
      if (attrs['URI']) {
        const byteRange = parseByteRange(attrs['BYTERANGE'], prevInitEnd);
        if (byteRange) prevInitEnd = byteRange.offset + byteRange.length;
        initMap = {
          url: resolveUrl(baseUrl, attrs['URI']),
          byteRange
        };
      }
      continue;
    }

    if (line.startsWith('#EXT-X-DISCONTINUITY')) {
      hasDiscontinuity = true;
      pendingDiscontinuity = true;
      continue;
    }

    if (line.startsWith('#EXT-X-ENDLIST')) {
      hasEndList = true;
      continue;
    }

    if (line.startsWith('#EXTINF:')) {
      const value = line.slice('#EXTINF:'.length).split(',')[0].trim();
      const dur = Number.parseFloat(value);
      pendingDuration = Number.isFinite(dur) && dur > 0 ? dur : 0;
      continue;
    }

    if (line.startsWith('#EXT-X-BYTERANGE:')) {
      pendingByteRangeRaw = line.slice('#EXT-X-BYTERANGE:'.length).trim();
      continue;
    }

    if (line.startsWith('#')) {
      continue;
    }

    // URI line
    const fullUrl = resolveUrl(baseUrl, line);
    if (pendingVariant) {
      variants.push({
        url: fullUrl,
        bandwidth: pendingVariant.bandwidth || 0,
        averageBandwidth: pendingVariant.averageBandwidth,
        width: pendingVariant.width,
        height: pendingVariant.height,
        resolutionLabel: pendingVariant.resolutionLabel,
        frameRate: pendingVariant.frameRate,
        codecs: pendingVariant.codecs,
        audioGroupId: pendingVariant.audioGroupId,
        subtitleGroupId: pendingVariant.subtitleGroupId
      });
      pendingVariant = null;
    } else if (pendingDuration !== null) {
      const byteRange = parseByteRange(pendingByteRangeRaw, prevSegmentEnd);
      if (byteRange) prevSegmentEnd = byteRange.offset + byteRange.length;
      segments.push({
        url: fullUrl,
        duration: pendingDuration,
        discontinuity: pendingDiscontinuity,
        byteRange
      });
      pendingDuration = null;
      pendingByteRangeRaw = undefined;
      pendingDiscontinuity = false;
    }
  }

  // Link matching audio track to each variant
  if (hasStreamInf) {
    for (const v of variants) {
      if (v.audioGroupId) {
        const candidates = audioTracks.filter((a) => a.groupId === v.audioGroupId && a.url);
        v.audioTrack =
          candidates.find((a) => a.isDefault) ||
          candidates.find((a) => a.autoSelect) ||
          candidates[0];
      }
      if (protectionState.protection !== 'none') {
        v.protection = protectionState.protection;
        v.protectionReason = protectionState.reason;
      }
    }
    // Sort highest quality first
    variants.sort((a, b) => {
      const hDiff = (b.height || 0) - (a.height || 0);
      if (hDiff !== 0) return hDiff;
      return (b.bandwidth || 0) - (a.bandwidth || 0);
    });
  }

  const durationSec = segments.reduce((sum, s) => sum + s.duration, 0);

  return {
    url: baseUrl,
    isMaster: hasStreamInf,
    isLive: !hasStreamInf && !hasEndList && segments.length > 0,
    protection: protectionState.protection,
    protectionReason: protectionState.reason,
    durationSec,
    hasDiscontinuity,
    initMap,
    variants,
    audioTracks,
    subtitleTracks,
    segments
  };
}
