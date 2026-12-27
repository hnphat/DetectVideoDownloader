import React from 'react';
import {
  CheckCircle2,
  FolderOpen,
  Pause,
  Play,
  RotateCcw,
  Square,
  Trash2,
  X
} from 'lucide-react';
import type { DownloadTask } from '../types/media';
import { formatBytes, formatDuration, formatSpeed } from '../utils/format';

interface DownloadPanelProps {
  downloads: DownloadTask[];
  onPause: (taskId: string) => void;
  onResume: (taskId: string) => void;
  onCancel: (taskId: string) => void;
  onRetry: (taskId: string) => void;
  onStopRecording: (taskId: string) => void;
  onRemove: (taskId: string) => void;
  onClearCompleted: () => void;
  onOpenFile: (filePath: string) => void;
  onShowInFolder: (filePath: string) => void;
}

const STATUS_LABEL: Record<DownloadTask['status'], string> = {
  queued: 'Đang chờ…',
  preparing: 'Đang đọc playlist…',
  downloading: 'Đang tải…',
  recording: 'Đang ghi LIVE…',
  muxing: 'Đang ghép FFmpeg (-c copy)…',
  paused: 'Đã tạm dừng',
  completed: 'Hoàn tất',
  error: 'Lỗi',
  cancelled: 'Đã hủy'
};

export const DownloadPanel: React.FC<DownloadPanelProps> = ({
  downloads,
  onPause,
  onResume,
  onCancel,
  onRetry,
  onStopRecording,
  onRemove,
  onClearCompleted,
  onOpenFile,
  onShowInFolder
}) => {
  const hasFinished = downloads.some((t) => t.status === 'completed' || t.status === 'cancelled');

  return (
    <div className="flex flex-col h-full">
      <div className="px-3 py-2.5 border-b border-surface-700/70 flex items-center justify-between">
        <span className="text-[11px] text-slate-400">
          Tổng <strong className="text-slate-200">{downloads.length}</strong> tác vụ
        </span>
        {hasFinished && (
          <button
            type="button"
            onClick={onClearCompleted}
            className="flex items-center gap-1 text-[11px] text-slate-400 hover:text-slate-200"
          >
            <Trash2 className="w-3 h-3" />
            Dọn lịch sử
          </button>
        )}
      </div>

      <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
        {downloads.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center px-6 text-slate-500">
            <CheckCircle2 className="w-10 h-10 mb-3 opacity-30" />
            <p className="text-sm font-medium text-slate-300 mb-1">Chưa có lượt tải nào</p>
            <p className="text-xs leading-relaxed">
              Video tải về sẽ được ghép bằng chế độ copy luồng gốc để giữ nguyên chuẩn chất lượng như đang xem trên web.
            </p>
          </div>
        ) : (
          downloads.map((task) => {
            const isActive =
              task.status === 'downloading' ||
              task.status === 'preparing' ||
              task.status === 'muxing' ||
              task.status === 'recording';
            return (
              <div
                key={task.id}
                className="rounded-xl border border-surface-700/80 bg-surface-850 p-3 space-y-2"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <p
                      className="text-xs font-semibold text-slate-100 truncate"
                      title={task.fileName}
                    >
                      {task.fileName}
                    </p>
                    <p
                      className={`text-[11px] mt-0.5 ${
                        task.status === 'completed'
                          ? 'text-emerald-400'
                          : task.status === 'error'
                            ? 'text-rose-400'
                            : task.status === 'recording'
                              ? 'text-red-400'
                              : 'text-sky-300'
                      }`}
                    >
                      {STATUS_LABEL[task.status]}
                      {task.speedBps > 0 ? ` • ${formatSpeed(task.speedBps)}` : ''}
                      {task.etaSec && task.etaSec > 0 && task.status === 'downloading'
                        ? ` • còn ${formatDuration(task.etaSec)}`
                        : ''}
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={() => (isActive ? onCancel(task.id) : onRemove(task.id))}
                    title={isActive ? 'Hủy tải' : 'Xóa khỏi danh sách'}
                    className="p-1 rounded hover:bg-surface-700 text-slate-400 hover:text-slate-100"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>

                {/* Progress bar */}
                {task.status !== 'completed' && task.status !== 'cancelled' && task.status !== 'recording' && (
                  <div className="w-full h-1.5 rounded-full bg-surface-950 overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all duration-200 ${
                        task.status === 'error'
                          ? 'bg-rose-500'
                          : task.status === 'paused'
                            ? 'bg-amber-400'
                            : task.status === 'muxing'
                              ? 'bg-indigo-400 animate-pulse'
                              : 'bg-sky-500'
                      }`}
                      style={{ width: `${Math.max(2, task.progress)}%` }}
                    />
                  </div>
                )}

                <div className="flex items-center justify-between text-[11px] text-slate-400">
                  <span>
                    {task.kind === 'hls' && task.totalSegments > 0
                      ? `${task.downloadedSegments}/${task.totalSegments} segments • ${formatBytes(task.downloadedBytes)}`
                      : task.totalBytes > 0
                        ? `${formatBytes(task.downloadedBytes)} / ${formatBytes(task.totalBytes)}`
                        : formatBytes(task.downloadedBytes)}
                  </span>
                  {task.status !== 'recording' && <span>{task.progress}%</span>}
                </div>

                {task.error && (
                  <p className="text-[11px] text-rose-300 bg-rose-500/10 border border-rose-500/25 rounded-md p-2 leading-snug">
                    {task.error}
                  </p>
                )}

                {/* Action buttons */}
                <div className="flex items-center gap-1.5 pt-0.5">
                  {task.status === 'downloading' && (
                    <button
                      type="button"
                      onClick={() => onPause(task.id)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-surface-800 hover:bg-surface-700 text-[11px] text-slate-200"
                    >
                      <Pause className="w-3 h-3" />
                      Tạm dừng
                    </button>
                  )}
                  {task.status === 'paused' && (
                    <button
                      type="button"
                      onClick={() => onResume(task.id)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-sky-600 hover:bg-sky-500 text-[11px] text-white font-medium"
                    >
                      <Play className="w-3 h-3" />
                      Tiếp tục
                    </button>
                  )}
                  {task.status === 'recording' && (
                    <button
                      type="button"
                      onClick={() => onStopRecording(task.id)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-red-600 hover:bg-red-500 text-[11px] text-white font-medium"
                    >
                      <Square className="w-3 h-3" />
                      Dừng &amp; Lưu file
                    </button>
                  )}
                  {(task.status === 'error' || task.status === 'cancelled') && (
                    <button
                      type="button"
                      onClick={() => onRetry(task.id)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-sky-600 hover:bg-sky-500 text-[11px] text-white font-medium"
                    >
                      <RotateCcw className="w-3 h-3" />
                      Thử lại
                    </button>
                  )}
                  {task.status === 'completed' && (
                    <>
                      <button
                        type="button"
                        onClick={() => onOpenFile(task.outputPath)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-emerald-600/90 hover:bg-emerald-500 text-[11px] text-white font-medium"
                      >
                        <Play className="w-3 h-3" />
                        Mở video
                      </button>
                      <button
                        type="button"
                        onClick={() => onShowInFolder(task.outputPath)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-surface-800 hover:bg-surface-700 text-[11px] text-slate-200"
                      >
                        <FolderOpen className="w-3 h-3" />
                        Thư mục
                      </button>
                    </>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
