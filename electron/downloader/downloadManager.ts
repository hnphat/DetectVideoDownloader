import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import type { Session } from 'electron';
import type {
  DetectedStream,
  DownloadTask,
  StartDownloadRequest
} from '../../src/types/media';
import type { SettingsStore } from '../settings';
import { downloadDirectVideo } from './directDownloader';
import { startLiveRecording, type LiveRecorderHandle } from './ffmpegMuxer';
import { ensureUniquePath, removeDirSafe, sanitizeFileName } from './fileUtils';
import { downloadHlsVod } from './hlsDownloader';

interface RuntimeJob {
  controller: AbortController;
  paused: boolean;
  tempDir: string;
  liveHandle?: LiveRecorderHandle;
}

export class DownloadManager {
  private tasks: DownloadTask[] = [];
  private jobs = new Map<string, RuntimeJob>();
  private tempDirsByTask = new Map<string, string>();
  private sessionLookup: (tabId: number) => Session;

  constructor(
    private settingsStore: SettingsStore,
    private getStream: (streamId: string) => DetectedStream | undefined,
    sessionLookup: (tabId: number) => Session,
    private onUpdate: (tasks: DownloadTask[]) => void
  ) {
    this.sessionLookup = sessionLookup;
  }

  getTasks(): DownloadTask[] {
    return this.tasks.map((t) => ({ ...t }));
  }

  private emit(): void {
    this.onUpdate(this.getTasks());
  }

  private findTask(taskId: string): DownloadTask | undefined {
    return this.tasks.find((t) => t.id === taskId);
  }

  startDownload(req: StartDownloadRequest): DownloadTask {
    const stream = this.getStream(req.streamId);
    if (!stream) {
      throw new Error('Không tìm thấy luồng video đã chọn');
    }
    if (stream.protection !== 'none') {
      throw new Error(
        stream.protectionReason || 'Luồng được bảo vệ DRM/mã hóa — không hỗ trợ tải xuống'
      );
    }
    if (stream.kind === 'dash') {
      throw new Error('Luồng DASH (.mpd) chưa hỗ trợ tải trực tiếp');
    }

    const settings = this.settingsStore.get();
    const outputDir = req.outputDir || settings.downloadDir;
    fs.mkdirSync(outputDir, { recursive: true });

    let variantUrl = req.variantUrl;
    let audioUrl = req.audioUrl;
    let resolutionLabel = stream.resolutionLabel;
    let isLive = Boolean(stream.isLive);

    if (stream.kind === 'hls' && stream.isMaster && stream.variants && stream.variants.length > 0) {
      const selected =
        (variantUrl ? stream.variants.find((v) => v.url === variantUrl) : undefined) ||
        stream.variants.find((v) => v.isActive) ||
        stream.variants[0];

      if (selected.protection && selected.protection !== 'none') {
        throw new Error(selected.protectionReason || 'Biến thể này được bảo vệ DRM/mã hóa');
      }

      variantUrl = selected.url;
      if (!audioUrl && selected.audioTrack?.url) audioUrl = selected.audioTrack.url;
      resolutionLabel = selected.resolutionLabel || resolutionLabel;
      if (selected.isLive !== undefined) isLive = selected.isLive;
    }

    const baseTitle = req.fileName || stream.fileNameHint || stream.pageTitle || 'video';
    const labelSuffix =
      resolutionLabel && !baseTitle.includes(resolutionLabel) ? ` - ${resolutionLabel}` : '';
    const ext =
      stream.kind === 'webm'
        ? '.webm'
        : stream.kind === 'hls'
          ? '.mp4'
          : stream.kind === 'mp4'
            ? '.mp4'
            : '.mp4';

    const outputPath = ensureUniquePath(outputDir, sanitizeFileName(`${baseTitle}${labelSuffix}`), ext);
    const fileName = path.basename(outputPath);

    const task: DownloadTask = {
      id: randomUUID(),
      streamId: stream.id,
      url: stream.url,
      variantUrl,
      audioUrl,
      kind: stream.kind,
      isLive,
      title: baseTitle,
      fileName,
      outputPath,
      resolutionLabel,
      status: 'queued',
      progress: 0,
      downloadedSegments: 0,
      totalSegments: 0,
      downloadedBytes: 0,
      totalBytes: stream.contentLength || 0,
      speedBps: 0,
      createdAt: Date.now(),
      headers: { ...stream.headers }
    };

    const tempDir = path.join(outputDir, `.dvd_tmp_${task.id.slice(0, 8)}`);
    this.tempDirsByTask.set(task.id, tempDir);
    this.tasks.unshift(task);
    this.emit();

    this.launchTask(task, stream.tabId);
    return { ...task };
  }

  private launchTask(task: DownloadTask, tabId: number): void {
    const tempDir =
      this.tempDirsByTask.get(task.id) ||
      path.join(path.dirname(task.outputPath), `.dvd_tmp_${task.id.slice(0, 8)}`);
    this.tempDirsByTask.set(task.id, tempDir);

    const job: RuntimeJob = {
      controller: new AbortController(),
      paused: false,
      tempDir
    };
    this.jobs.set(task.id, job);

    const session = this.sessionLookup(tabId);
    const settings = this.settingsStore.get();

    task.error = undefined;
    task.speedBps = 0;

    if (task.kind === 'hls' && task.isLive) {
      task.status = 'recording';
      this.emit();
      try {
        const handle = startLiveRecording({
          url: task.variantUrl || task.url,
          outputPath: task.outputPath,
          headers: task.headers,
          onTick: (elapsedSec, bytes) => {
            task.downloadedBytes = bytes;
            task.speedBps = elapsedSec > 0 ? bytes / elapsedSec : 0;
            this.emit();
          }
        });
        job.liveHandle = handle;
        handle.promise
          .then((finalPath) => {
            task.outputPath = finalPath;
            task.fileName = path.basename(finalPath);
            task.status = 'completed';
            task.progress = 100;
            task.speedBps = 0;
            task.completedAt = Date.now();
            this.jobs.delete(task.id);
            this.emit();
          })
          .catch((err) => {
            this.jobs.delete(task.id);
            if (err instanceof Error && err.message === 'CANCELLED') {
              task.status = 'cancelled';
            } else {
              task.status = 'error';
              task.error = err instanceof Error ? err.message : String(err);
            }
            task.speedBps = 0;
            this.emit();
          });
      } catch (err) {
        this.jobs.delete(task.id);
        task.status = 'error';
        task.error = err instanceof Error ? err.message : String(err);
        this.emit();
      }
      return;
    }

    if (task.kind === 'hls') {
      downloadHlsVod({
        mediaUrl: task.variantUrl || task.url,
        audioUrl: task.audioUrl,
        outputPath: task.outputPath,
        tempDir,
        headers: task.headers,
        session,
        concurrency: settings.concurrency,
        signal: job.controller.signal,
        isPaused: () => job.paused,
        onStatus: (st) => {
          task.status = st;
          if (st === 'muxing') {
            task.progress = 99;
            task.speedBps = 0;
            task.etaSec = undefined;
          }
          this.emit();
        },
        onProgress: (p) => {
          task.downloadedSegments = p.downloadedSegments;
          task.totalSegments = p.totalSegments;
          task.downloadedBytes = p.downloadedBytes;
          task.speedBps = p.speedBps;
          task.etaSec = p.etaSec;
          task.progress =
            p.totalSegments > 0
              ? Math.min(98, Math.round((p.downloadedSegments / p.totalSegments) * 100))
              : 0;
          this.emit();
        }
      })
        .then((finalPath) => {
          task.outputPath = finalPath;
          task.fileName = path.basename(finalPath);
          task.status = 'completed';
          task.progress = 100;
          task.speedBps = 0;
          task.etaSec = 0;
          task.completedAt = Date.now();
          this.jobs.delete(task.id);
          this.tempDirsByTask.delete(task.id);
          this.emit();
        })
        .catch((err) => {
          this.jobs.delete(task.id);
          if (job.controller.signal.aborted || (err instanceof Error && err.message === 'ABORTED')) {
            if (task.status !== 'paused') {
              task.status = 'cancelled';
            }
          } else {
            task.status = 'error';
            task.error = err instanceof Error ? err.message : String(err);
          }
          task.speedBps = 0;
          task.etaSec = undefined;
          this.emit();
        });
      return;
    }

    // Direct video (MP4 / WebM / Video)
    task.status = 'downloading';
    this.emit();
    downloadDirectVideo({
      url: task.url,
      outputPath: task.outputPath,
      headers: task.headers,
      session,
      concurrency: settings.concurrency,
      signal: job.controller.signal,
      onProgress: (p) => {
        task.downloadedBytes = p.downloadedBytes;
        task.totalBytes = p.totalBytes;
        task.speedBps = p.speedBps;
        task.etaSec = p.etaSec;
        task.progress =
          p.totalBytes > 0 ? Math.min(100, Math.round((p.downloadedBytes / p.totalBytes) * 100)) : 0;
        this.emit();
      }
    })
      .then((finalPath) => {
        task.outputPath = finalPath;
        task.fileName = path.basename(finalPath);
        task.status = 'completed';
        task.progress = 100;
        task.speedBps = 0;
        task.etaSec = 0;
        task.completedAt = Date.now();
        this.jobs.delete(task.id);
        this.emit();
      })
      .catch((err) => {
        this.jobs.delete(task.id);
        if (job.controller.signal.aborted || (err instanceof Error && err.message === 'ABORTED')) {
          if (task.status !== 'paused') {
            task.status = 'cancelled';
          }
        } else {
          task.status = 'error';
          task.error = err instanceof Error ? err.message : String(err);
        }
        task.speedBps = 0;
        task.etaSec = undefined;
        this.emit();
      });
  }

  pause(taskId: string): void {
    const task = this.findTask(taskId);
    const job = this.jobs.get(taskId);
    if (!task || !job) return;
    if (task.status !== 'downloading' && task.status !== 'preparing') return;

    task.status = 'paused';
    task.speedBps = 0;
    task.etaSec = undefined;
    if (task.kind === 'hls') {
      job.paused = true;
    } else {
      job.controller.abort();
    }
    this.emit();
  }

  resume(taskId: string): void {
    const task = this.findTask(taskId);
    if (!task || task.status !== 'paused') return;
    const job = this.jobs.get(taskId);
    if (task.kind === 'hls' && job) {
      job.paused = false;
      task.status = 'downloading';
      this.emit();
      return;
    }
    const stream = this.getStream(task.streamId);
    this.launchTask(task, stream?.tabId ?? -1);
  }

  stopRecording(taskId: string): void {
    const task = this.findTask(taskId);
    const job = this.jobs.get(taskId);
    if (!task || !job || !job.liveHandle) return;
    task.status = 'muxing';
    this.emit();
    void job.liveHandle.stop();
  }

  async cancel(taskId: string): Promise<void> {
    const task = this.findTask(taskId);
    if (!task) return;
    const job = this.jobs.get(taskId);
    task.status = 'cancelled';
    task.speedBps = 0;
    task.etaSec = undefined;

    if (job) {
      if (job.liveHandle) job.liveHandle.kill();
      job.paused = false;
      job.controller.abort();
      this.jobs.delete(taskId);
    }

    const tempDir = this.tempDirsByTask.get(taskId);
    if (tempDir) {
      await removeDirSafe(tempDir);
      this.tempDirsByTask.delete(taskId);
    }
    try {
      await fs.promises.rm(`${task.outputPath}.part`, { force: true });
      await fs.promises.rm(`${task.outputPath}.meta.json`, { force: true });
    } catch {
      // ignore
    }
    this.emit();
  }

  retry(taskId: string): void {
    const task = this.findTask(taskId);
    if (!task) return;
    if (task.status !== 'error' && task.status !== 'cancelled') return;
    const stream = this.getStream(task.streamId);
    this.launchTask(task, stream?.tabId ?? -1);
  }

  remove(taskId: string): void {
    const idx = this.tasks.findIndex((t) => t.id === taskId);
    if (idx < 0) return;
    const task = this.tasks[idx];
    if (
      task.status === 'downloading' ||
      task.status === 'preparing' ||
      task.status === 'recording' ||
      task.status === 'muxing'
    ) {
      void this.cancel(taskId);
    }
    this.tasks.splice(idx, 1);
    this.emit();
  }

  clearCompleted(): void {
    this.tasks = this.tasks.filter(
      (t) => t.status !== 'completed' && t.status !== 'cancelled'
    );
    this.emit();
  }
}
