import assert from 'assert';
import {
  formatResolutionLabel,
  isM3u8Content,
  parseM3u8,
  resolveUrl
} from '../electron/parser/m3u8Parser';

let passed = 0;
function test(name: string, fn: () => void) {
  try {
    fn();
    passed++;
    console.log(`PASS: ${name}`);
  } catch (err) {
    console.error(`FAIL: ${name}`);
    throw err;
  }
}

test('isM3u8Content detects standard and BOM playlists', () => {
  assert.strictEqual(isM3u8Content('#EXTM3U\n#EXT-X-VERSION:3'), true);
  assert.strictEqual(isM3u8Content('\uFEFF#EXTM3U\n#EXTINF:6,'), true);
  assert.strictEqual(isM3u8Content('<html><body>Not m3u8</body></html>'), false);
});

test('resolveUrl resolves relative and absolute URLs', () => {
  assert.strictEqual(
    resolveUrl('https://cdn.example.com/videos/master.m3u8?token=1', '1080p/index.m3u8'),
    'https://cdn.example.com/videos/1080p/index.m3u8'
  );
  assert.strictEqual(
    resolveUrl('https://cdn.example.com/videos/master.m3u8', '/root/seg.ts'),
    'https://cdn.example.com/root/seg.ts'
  );
});

test('parseM3u8 parses Master playlist with variants and separate audio', () => {
  const master = `#EXTM3U
#EXT-X-VERSION:4
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="Vietnamese",LANGUAGE="vi",DEFAULT=YES,AUTOSELECT=YES,URI="audio/vi.m3u8"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="English",LANGUAGE="en",DEFAULT=NO,AUTOSELECT=YES,URI="audio/en.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=1500000,RESOLUTION=854x480,FRAME-RATE=24.000,CODECS="avc1.4d401f,mp4a.40.2",AUDIO="aud"
480p/prog.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=5200000,RESOLUTION=1920x1080,FRAME-RATE=60.000,CODECS="avc1.64002a,mp4a.40.2",AUDIO="aud"
1080p/prog.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=2800000,RESOLUTION=1280x720,AUDIO="aud"
720p/prog.m3u8
`;
  const parsed = parseM3u8(master, 'https://example.com/movie/master.m3u8');
  assert.strictEqual(parsed.isMaster, true);
  assert.strictEqual(parsed.isLive, false);
  assert.strictEqual(parsed.protection, 'none');
  assert.strictEqual(parsed.variants.length, 3);
  // Sorted highest first
  assert.strictEqual(parsed.variants[0].height, 1080);
  assert.strictEqual(parsed.variants[0].resolutionLabel, '1080p');
  assert.strictEqual(parsed.variants[0].url, 'https://example.com/movie/1080p/prog.m3u8');
  assert.strictEqual(parsed.variants[0].frameRate, 60);
  assert.strictEqual(
    parsed.variants[0].audioTrack?.url,
    'https://example.com/movie/audio/vi.m3u8'
  );
  assert.strictEqual(parsed.variants[1].resolutionLabel, '720p');
  assert.strictEqual(parsed.variants[2].resolutionLabel, '480p');
  assert.strictEqual(parsed.audioTracks.length, 2);
});

test('parseM3u8 parses VOD Media playlist with duration, fMP4 initMap, discontinuity', () => {
  const vod = `#EXTM3U
#EXT-X-VERSION:7
#EXT-X-TARGETDURATION:6
#EXT-X-MAP:URI="init.mp4"
#EXTINF:6.000,
seg_000.m4s
#EXTINF:6.000,
seg_001.m4s
#EXT-X-DISCONTINUITY
#EXTINF:4.500,
seg_002.m4s
#EXT-X-ENDLIST
`;
  const parsed = parseM3u8(vod, 'https://example.com/hls/video.m3u8');
  assert.strictEqual(parsed.isMaster, false);
  assert.strictEqual(parsed.isLive, false);
  assert.strictEqual(parsed.protection, 'none');
  assert.strictEqual(parsed.segments.length, 3);
  assert.strictEqual(parsed.durationSec, 16.5);
  assert.strictEqual(parsed.hasDiscontinuity, true);
  assert.strictEqual(parsed.initMap?.url, 'https://example.com/hls/init.mp4');
  assert.strictEqual(parsed.segments[2].discontinuity, true);
});

test('parseM3u8 identifies LIVE stream without #EXT-X-ENDLIST', () => {
  const live = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-MEDIA-SEQUENCE:100
#EXTINF:4.0,
chunk_100.ts
#EXTINF:4.0,
chunk_101.ts
`;
  const parsed = parseM3u8(live, 'https://live.example.com/stream.m3u8');
  assert.strictEqual(parsed.isMaster, false);
  assert.strictEqual(parsed.isLive, true);
  assert.strictEqual(parsed.durationSec, 8);
});

test('parseM3u8 detects DRM (Widevine / FairPlay / SAMPLE-AES)', () => {
  const drmPlaylist = `#EXTM3U
#EXT-X-KEY:METHOD=SAMPLE-AES,URI="skd://license.example.com/key",KEYFORMAT="com.apple.streamingkeydelivery"
#EXTINF:6.0,
seg_0.ts
#EXT-X-ENDLIST
`;
  const parsed = parseM3u8(drmPlaylist, 'https://example.com/drm/index.m3u8');
  assert.strictEqual(parsed.protection, 'drm');
  assert.ok(parsed.protectionReason?.includes('FairPlay'));
});

test('parseM3u8 detects AES-128 encryption and flags as encrypted', () => {
  const encPlaylist = `#EXTM3U
#EXT-X-KEY:METHOD=AES-128,URI="https://example.com/key.bin"
#EXTINF:5.0,
seg_0.ts
#EXT-X-ENDLIST
`;
  const parsed = parseM3u8(encPlaylist, 'https://example.com/enc/index.m3u8');
  assert.strictEqual(parsed.protection, 'encrypted');
  assert.ok(parsed.protectionReason?.includes('AES-128'));
});

test('parseM3u8 allows METHOD=NONE', () => {
  const noneKey = `#EXTM3U
#EXT-X-KEY:METHOD=NONE
#EXTINF:5.0,
seg_0.ts
#EXT-X-ENDLIST
`;
  const parsed = parseM3u8(noneKey, 'https://example.com/free/index.m3u8');
  assert.strictEqual(parsed.protection, 'none');
});

test('formatResolutionLabel handles standard tiers', () => {
  assert.strictEqual(formatResolutionLabel(3840, 2160), '4K (2160p)');
  assert.strictEqual(formatResolutionLabel(1920, 1080), '1080p');
  assert.strictEqual(formatResolutionLabel(1280, 720), '720p');
  assert.strictEqual(formatResolutionLabel(undefined, 360), '360p');
});

console.log(`\nAll ${passed} tests passed!`);
