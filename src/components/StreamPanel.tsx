import React, { useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  Film,
  Link2,
  Lock,
  Radio,
  RefreshCw,
  ShieldAlert,
  Trash2
} from 'lucide-react';
import type { DetectedStream, HlsVariant } from '../types/media';
import {
  formatBitrate,
  formatBytes,
  formatDuration,
  shortenUrl
} from '../utils/format';

interface StreamPanelProps {
  streams: DetectedStream[];
  activeTabId: number | null;
  onClear: () => void;
  onAddManual: (url: string) => Promise<{ ok: boolean; error?: string }>;
  onRefresh: (streamId: string) => Promise<void>;
  onDownload: (stream: DetectedStream, variant?: HlsVariant) => Promise<void>;
  onCopy: (text: string) => void;
}

export const StreamPanel: React.FC<StreamPanelProps> = ({
  streams,
  activeTabId,
  onClear,
  onAddManual,
  onRefresh,
  onDownload,
  onCopy
}) => {
  const [manualUrl, setManualUrl] = useState('');
  const [manualBusy, setManualBusy] = useState(false);
  const [manualError, setManualError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [refreshingId, setRefreshingId] = useState<string | null>(null);

  const handleManualSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualUrl.trim() || activeTabId === null) return;
    setManualBusy(true);
    setManualError(null);
    const res = await onAddManual(manualUrl.trim());
    setManualBusy(false);
    if (res.ok) {
      setManualUrl('');
    } else {
      setManualError(res.error || 'Không thể kiểm tra URL này');
    }
  };

  const handleCopy = (id: string, url: string) => {
    onCopy(url);
    setCopiedId(id);
    setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1500);
  };

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const handleRefresh = async (id: string) => {
    setRefreshingId(id);
    try {
      await onRefresh(id);
    } finally {
      setRefreshingId(null);
    }
  };

  return (
    <div className="flex flex-col h-full">
      {/* Manual m3u8 / video URL input */}
      <div className="p-3 border-b border-surface-700/70 space-y-2">
        <form onSubmit={handleManualSubmit} className="flex items-center gap-1.5">
          <div className="relative flex-1">
            <Link2 className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={manualUrl}
              onChange={(e) => setManualUrl(e.target.value)}
              placeholder="Dán link .m3u8 hoặc .mp4 thủ công..."
              className="w-full h-[32px] pl-8 pr-2.5 rounded-md bg-surface-950 border border-surface-700 text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500/80 select-text"
            />
          </div>
          <button
            type="submit"
            disabled={manualBusy || !manualUrl.trim()}
            className="h-[32px] px-2.5 rounded-md bg-sky-600 hover:bg-sky-500 disabled:opacity-40 text-xs font-semibold text-white transition-colors shrink-0"
          >
            {manualBusy ? 'Đang tải…' : 'Bắt link'}
          </button>
        </form>
        {manualError && (
          <p className="text-[11px] text-rose-400 leading-snug">{manualError}</p>
        )}

        <div className="flex items-center justify-between pt-0.5">
          <span className="text-[11px] text-slate-400">
            Đã phát hiện <strong className="text-slate-200">{streams.length}</strong> luồng
          </span>
          {streams.length > 0 && (
            <button
              type="button"
              onClick={onClear}
              className="flex items-center gap-1 text-[11px] text-slate-400 hover:text-rose-300 transition-colors"
            >
              <Trash2 className="w-3 h-3" />
              Xóa danh sách
            </button>
          )}
        </div>
      </div>

      {/* Detected streams list */}
      <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
        {streams.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center px-6 text-slate-500">
            <Film className="w-10 h-10 mb-3 opacity-35" />
            <p className="text-sm font-medium text-slate-300 mb-1">
              Chưa bắt được luồng video nào
            </p>
            <p className="text-xs leading-relaxed">
              Mở trang web có trình chiếu video và bấm phát. Ứng dụng sẽ tự động bắt link{' '}
              <span className="text-sky-400 font-mono">.m3u8</span>,{' '}
              <span className="text-sky-400 font-mono">.mp4</span>,{' '}
              <span className="text-sky-400 font-mono">.webm</span> và hiện nút tải tại đây.
            </p>
          </div>
        ) : (
          streams.map((stream) => {
            const isBlocked = stream.protection !== 'none' || stream.kind === 'dash';
            const activeVariant =
              stream.variants?.find((v) => v.isActive) || stream.variants?.[0];
            const displayRes =
              activeVariant?.resolutionLabel || stream.resolutionLabel || undefined;
            const expanded = Boolean(expandedIds[stream.id]);
            const dur = formatDuration(activeVariant?.durationSec || stream.durationSec);
            const size = stream.contentLength ? formatBytes(stream.contentLength) : '';

            return (
              <div
                key={stream.id}
                className={`rounded-xl border p-3 transition-colors ${
                  isBlocked
                    ? 'bg-surface-850/70 border-rose-500/35'
                    : stream.isActive
                      ? 'bg-surface-800/90 border-sky-500/50 shadow-sm shadow-sky-950/40'
                      : 'bg-surface-850 border-surface-700/80 hover:border-surface-700'
                }`}
              >
                {/* Badges */}
                <div className="flex flex-wrap items-center gap-1.5 mb-2">
                  <span
                    className={`px-1.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-wide ${
                      stream.kind === 'hls'
                        ? 'bg-sky-500/20 text-sky-300 border border-sky-500/30'
                        : stream.kind === 'dash'
                          ? 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
                          : 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                    }`}
                  >
                    {stream.kind === 'hls' ? 'M3U8 / HLS' : stream.kind.toUpperCase()}
                  </span>

                  {stream.isLive && (
                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-red-500/25 text-red-300 border border-red-500/40 text-[10px] font-bold">
                      <Radio className="w-2.5 h-2.5" />
                      LIVE
                    </span>
                  )}

                  {displayRes && (
                    <span className="px-1.5 py-0.5 rounded bg-slate-700/70 text-slate-100 text-[10px] font-semibold">
                      {displayRes}
                    </span>
                  )}

                  {stream.isActive && !isBlocked && (
                    <span className="px-1.5 py-0.5 rounded bg-indigo-500/25 text-indigo-200 border border-indigo-400/35 text-[10px] font-semibold">
                      Đang xem
                    </span>
                  )}

                  {isBlocked && (
                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-300 border border-rose-500/40 text-[10px] font-semibold">
                      <Lock className="w-2.5 h-2.5" />
                      {stream.protection === 'drm' ? 'DRM' : stream.kind === 'dash' ? 'DASH' : 'Mã hóa'}
                    </span>
                  )}

                  {stream.source === 'manual' && (
                    <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-400 text-[10px]">
                      Thủ công
                    </span>
                  )}
                </div>

                {/* Title & metadata */}
                <p className="text-xs font-medium text-slate-100 truncate mb-1" title={stream.fileNameHint}>
                  {stream.fileNameHint || 'Video không tên'}
                </p>

                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-slate-400 mb-2">
                  {dur && <span>Thời lượng: {dur}</span>}
                  {size && <span>{size}</span>}
                  {stream.segmentCount ? <span>{stream.segmentCount} segments</span> : null}
                  {stream.variants && stream.variants.length > 0 && (
                    <span>{stream.variants.length} mức chất lượng</span>
                  )}
                  {stream.audioTracks && stream.audioTracks.length > 0 && (
                    <span>+{stream.audioTracks.length} audio</span>
                  )}
                  {!stream.parsed && stream.kind === 'hls' && (
                    <span className="text-sky-400">Đang phân tích playlist…</span>
                  )}
                </div>

                {/* URL box */}
                <div className="flex items-center gap-1.5 px-2 py-1.5 rounded-md bg-surface-950/90 border border-surface-700/70 mb-2.5">
                  <code
                    className="flex-1 text-[11px] text-slate-300 truncate select-text"
                    title={stream.url}
                  >
                    {shortenUrl(stream.url, 44)}
                  </code>
                  <button
                    type="button"
                    onClick={() => handleCopy(stream.id, stream.url)}
                    title="Copy link"
                    className="p-1 rounded hover:bg-surface-800 text-slate-400 hover:text-sky-300 shrink-0 transition-colors"
                  >
                    {copiedId === stream.id ? (
                      <Check className="w-3.5 h-3.5 text-emerald-400" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                  </button>
                  {stream.kind === 'hls' && (
                    <button
                      type="button"
                      onClick={() => handleRefresh(stream.id)}
                      title="Phân tích lại playlist"
                      className="p-1 rounded hover:bg-surface-800 text-slate-400 hover:text-sky-300 shrink-0 transition-colors"
                    >
                      <RefreshCw
                        className={`w-3.5 h-3.5 ${refreshingId === stream.id ? 'animate-spin text-sky-400' : ''}`}
                      />
                    </button>
                  )}
                </div>

                {/* Parse error or protection notice */}
                {isBlocked && (
                  <div className="flex items-start gap-1.5 p-2 rounded-md bg-rose-500/10 border border-rose-500/25 text-[11px] text-rose-300 mb-2.5">
                    <ShieldAlert className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    <span>
                      {stream.protectionReason ||
                        'Luồng được bảo vệ — ứng dụng không hỗ trợ vượt DRM hoặc giải mã.'}
                    </span>
                  </div>
                )}
                {!isBlocked && stream.parseError && (
                  <div className="p-2 rounded-md bg-amber-500/10 border border-amber-500/25 text-[11px] text-amber-200 mb-2.5">
                    {stream.parseError}
                  </div>
                )}

                {/* Main action row */}
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={isBlocked}
                    onClick={() => onDownload(stream, activeVariant)}
                    className="flex-1 h-[34px] inline-flex items-center justify-center gap-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:bg-surface-800 disabled:text-slate-500 disabled:cursor-not-allowed text-xs font-semibold text-white transition-colors"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>
                      {isBlocked
                        ? 'Không hỗ trợ tải'
                        : stream.isLive
                          ? `Ghi LIVE${displayRes ? ` • ${displayRes}` : ''}`
                          : `Tải xuống${displayRes ? ` • ${displayRes}` : ''}`}
                    </span>
                  </button>

                  {stream.variants && stream.variants.length > 1 && (
                    <button
                      type="button"
                      onClick={() => toggleExpand(stream.id)}
                      className="h-[34px] px-2.5 inline-flex items-center gap-1 rounded-lg bg-surface-900 border border-surface-700 hover:border-slate-500 text-xs text-slate-200 transition-colors"
                    >
                      <span>Chất lượng</span>
                      {expanded ? (
                        <ChevronUp className="w-3.5 h-3.5" />
                      ) : (
                        <ChevronDown className="w-3.5 h-3.5" />
                      )}
                    </button>
                  )}
                </div>

                {/* Expandable variant list */}
                {expanded && stream.variants && stream.variants.length > 0 && (
                  <div className="mt-2.5 pt-2.5 border-t border-surface-700/70 space-y-1.5">
                    {stream.variants.map((v) => {
                      const vKey = `${stream.id}:${v.url}`;
                      const vBlocked = v.protection && v.protection !== 'none';
                      return (
                        <div
                          key={v.url}
                          className={`flex items-center gap-2 p-2 rounded-lg border text-[11px] ${
                            v.isActive
                              ? 'bg-indigo-500/10 border-indigo-400/40'
                              : 'bg-surface-950/70 border-surface-700/60'
                          }`}
                        >
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="font-semibold text-slate-100">
                                {v.resolutionLabel || (v.height ? `${v.height}p` : 'Auto')}
                              </span>
                              {v.isActive && (
                                <span className="text-[10px] text-indigo-300 font-medium">
                                  Đang xem
                                </span>
                              )}
                              {v.frameRate && v.frameRate > 31 && (
                                <span className="text-[10px] text-slate-400">
                                  {Math.round(v.frameRate)}fps
                                </span>
                              )}
                            </div>
                            <div className="text-slate-400 truncate">
                              {formatBitrate(v.bandwidth)}
                              {v.audioTrack ? ` • Audio: ${v.audioTrack.name}` : ''}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleCopy(vKey, v.url)}
                            title="Copy link biến thể"
                            className="p-1.5 rounded hover:bg-surface-800 text-slate-400 hover:text-sky-300"
                          >
                            {copiedId === vKey ? (
                              <Check className="w-3 h-3 text-emerald-400" />
                            ) : (
                              <Copy className="w-3 h-3" />
                            )}
                          </button>
                          <button
                            type="button"
                            disabled={Boolean(vBlocked)}
                            onClick={() => onDownload(stream, v)}
                            className="px-2.5 py-1 rounded-md bg-sky-600/90 hover:bg-sky-500 disabled:bg-surface-800 disabled:text-slate-500 text-white font-semibold"
                          >
                            Tải
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
