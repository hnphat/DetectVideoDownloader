import React from 'react';
import { CheckCircle2, FolderOpen, AlertTriangle } from 'lucide-react';
import type { AppSettings } from '../types/media';

interface SettingsPanelProps {
  settings: AppSettings;
  ffmpegAvailable: boolean;
  ffmpegPath?: string;
  onUpdate: (partial: Partial<AppSettings>) => void;
  onPickDir: () => void;
}

export const SettingsPanel: React.FC<SettingsPanelProps> = ({
  settings,
  ffmpegAvailable,
  ffmpegPath,
  onUpdate,
  onPickDir
}) => {
  return (
    <div className="p-3.5 space-y-4 overflow-y-auto h-full text-xs">
      {/* Download directory */}
      <div className="space-y-1.5">
        <label className="block font-semibold text-slate-200">Thư mục lưu video</label>
        <div className="flex items-center gap-1.5">
          <input
            type="text"
            readOnly
            value={settings.downloadDir}
            className="flex-1 h-[32px] px-2.5 rounded-md bg-surface-950 border border-surface-700 text-slate-300 truncate select-text"
          />
          <button
            type="button"
            onClick={onPickDir}
            className="h-[32px] px-2.5 rounded-md bg-surface-800 border border-surface-700 hover:bg-surface-700 text-slate-100 inline-flex items-center gap-1 shrink-0"
          >
            <FolderOpen className="w-3.5 h-3.5" />
            Chọn
          </button>
        </div>
      </div>

      {/* Concurrency */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <label className="font-semibold text-slate-200">Số luồng tải song song</label>
          <span className="font-mono text-sky-400 font-semibold">{settings.concurrency} luồng</span>
        </div>
        <input
          type="range"
          min={1}
          max={32}
          value={settings.concurrency}
          onChange={(e) => onUpdate({ concurrency: Number(e.target.value) })}
          className="w-full accent-sky-500"
        />
        <div className="grid grid-cols-3 gap-1.5">
          {[
            { label: 'Ổn định (6)', val: 6 },
            { label: 'Nhanh (12)', val: 12 },
            { label: 'Tối đa (24)', val: 24 }
          ].map((preset) => (
            <button
              key={preset.val}
              type="button"
              onClick={() => onUpdate({ concurrency: preset.val })}
              className={`py-1 px-2 rounded-md border text-[11px] font-medium transition-colors ${
                settings.concurrency === preset.val
                  ? 'bg-sky-600/25 border-sky-500/60 text-sky-200'
                  : 'bg-surface-850 border-surface-700 text-slate-300 hover:bg-surface-800'
              }`}
            >
              {preset.label}
            </button>
          ))}
        </div>
        <p className="text-[11px] text-slate-400">
          Áp dụng cho cả segment <code className="text-sky-300">.m3u8</code> (HTTP Keep-Alive, tải hình &amp; tiếng song song) và video <code className="text-sky-300">.mp4</code> đa kết nối (tối đa 8 phần).
        </p>
      </div>

      {/* Floating button toggle */}
      <label className="flex items-center justify-between gap-3 p-2.5 rounded-lg bg-surface-850 border border-surface-700/80 cursor-pointer">
        <div>
          <p className="font-semibold text-slate-200">Hiện nút tải nổi trên trang web</p>
          <p className="text-[11px] text-slate-400">
            Tự động hiện nút tải ở góc phải dưới khi bắt được video.
          </p>
        </div>
        <input
          type="checkbox"
          checked={settings.showFloatingButton}
          onChange={(e) => onUpdate({ showFloatingButton: e.target.checked })}
          className="w-4 h-4 accent-sky-500 shrink-0"
        />
      </label>

      {/* Home URL */}
      <div className="space-y-1.5">
        <label className="block font-semibold text-slate-200">Trang chủ mặc định</label>
        <input
          type="text"
          value={settings.homeUrl}
          onChange={(e) => onUpdate({ homeUrl: e.target.value })}
          className="w-full h-[32px] px-2.5 rounded-md bg-surface-950 border border-surface-700 text-slate-200 focus:outline-none focus:border-sky-500 select-text"
        />
      </div>

      {/* FFmpeg Status */}
      <div
        className={`p-3 rounded-lg border space-y-1 ${
          ffmpegAvailable
            ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-200'
            : 'bg-amber-500/10 border-amber-500/30 text-amber-200'
        }`}
      >
        <div className="flex items-center gap-1.5 font-semibold">
          {ffmpegAvailable ? (
            <>
              <CheckCircle2 className="w-4 h-4 text-emerald-400" />
              <span>FFmpeg đã sẵn sàng (-c copy)</span>
            </>
          ) : (
            <>
              <AlertTriangle className="w-4 h-4 text-amber-400" />
              <span>Chưa tìm thấy FFmpeg</span>
            </>
          )}
        </div>
        <p className="text-[11px] opacity-85 break-all">
          {ffmpegAvailable
            ? ffmpegPath || 'Ghép stream không nén lại để giữ nguyên chuẩn gốc.'
            : 'Ứng dụng sẽ tạm nối thô các segment (.ts).'}
        </p>
      </div>

      {/* Compliance note */}
      <div className="p-3 rounded-lg bg-surface-850 border border-surface-700/60 text-[11px] text-slate-400 leading-relaxed">
        Ứng dụng chỉ hỗ trợ bắt và tải các luồng video không mã hóa DRM mà bạn có quyền lưu trữ. Các luồng có DRM (Widevine/FairPlay/PlayReady) hoặc mã hóa khóa sẽ được đánh dấu và không hỗ trợ tải.
      </div>
    </div>
  );
};
