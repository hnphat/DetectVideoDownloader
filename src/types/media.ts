export type StreamKind = 'hls' | 'mp4' | 'webm' | 'video' | 'dash';

export type StreamProtection = 'none' | 'drm' | 'encrypted';

export interface RequestHeaderContext {
  referer?: string;
  origin?: string;
  userAgent?: string;
  cookie?: string;
  authorization?: string;
}

export interface HlsAudioTrack {
  groupId: string;
  name: string;
  language?: string;
  isDefault: boolean;
  autoSelect: boolean;
  url?: string;
}

export interface HlsSubtitleTrack {
  groupId: string;
  name: string;
  language?: string;
  isDefault: boolean;
  url?: string;
}

export interface HlsVariant {
  url: string;
  bandwidth: number;
  averageBandwidth?: number;
  width?: number;
  height?: number;
  resolutionLabel?: string;
  frameRate?: number;
  codecs?: string;
  audioGroupId?: string;
  subtitleGroupId?: string;
  audioTrack?: HlsAudioTrack;
  isActive?: boolean;
  protection?: StreamProtection;
  protectionReason?: string;
  durationSec?: number;
  segmentCount?: number;
  isLive?: boolean;
}

export interface DetectedStream {
  id: string;
  tabId: number;
  url: string;
  kind: StreamKind;
  contentType?: string;
  pageUrl?: string;
  pageTitle?: string;
  fileNameHint?: string;
  headers: RequestHeaderContext;
  detectedAt: number;
  lastActiveAt: number;
  source: 'network' | 'dom' | 'manual';
  // Parsed metadata
  parsed: boolean;
  parseError?: string;
  isMaster?: boolean;
  isLive?: boolean;
  isActive?: boolean;
  protection: StreamProtection;
  protectionReason?: string;
  durationSec?: number;
  segmentCount?: number;
  hasDiscontinuity?: boolean;
  hasInitMap?: boolean;
  width?: number;
  height?: number;
  resolutionLabel?: string;
  bandwidth?: number;
  codecs?: string;
  contentLength?: number;
  variants?: HlsVariant[];
  audioTracks?: HlsAudioTrack[];
  subtitleTracks?: HlsSubtitleTrack[];
  parentMasterId?: string;
}

export interface VideoElementInfo {
  tabId: number;
  frameUrl: string;
  src: string;
  isBlob: boolean;
  videoWidth: number;
  videoHeight: number;
  duration: number;
  paused: boolean;
  pageTitle: string;
  pageUrl: string;
  updatedAt: number;
}

export interface TabInfo {
  id: number;
  title: string;
  url: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  streamCount: number;
  hasActiveDownloadable: boolean;
}

export type DownloadStatus =
  | 'queued'
  | 'preparing'
  | 'downloading'
  | 'recording'
  | 'muxing'
  | 'paused'
  | 'completed'
  | 'error'
  | 'cancelled';

export interface DownloadTask {
  id: string;
  streamId: string;
  url: string;
  variantUrl?: string;
  audioUrl?: string;
  kind: StreamKind;
  isLive?: boolean;
  title: string;
  fileName: string;
  outputPath: string;
  resolutionLabel?: string;
  status: DownloadStatus;
  progress: number; // 0..100
  downloadedSegments: number;
  totalSegments: number;
  downloadedBytes: number;
  totalBytes: number;
  speedBps: number;
  etaSec?: number;
  error?: string;
  createdAt: number;
  completedAt?: number;
  headers: RequestHeaderContext;
}

export interface StartDownloadRequest {
  streamId: string;
  variantUrl?: string;
  audioUrl?: string;
  fileName?: string;
  outputDir?: string;
}

export interface AppSettings {
  downloadDir: string;
  concurrency: number;
  autoRemuxMp4: boolean;
  showFloatingButton: boolean;
  homeUrl: string;
}

export interface AppStateSnapshot {
  tabs: TabInfo[];
  activeTabId: number | null;
  streams: DetectedStream[];
  downloads: DownloadTask[];
  settings: AppSettings;
  ffmpegAvailable: boolean;
  ffmpegPath?: string;
}

export interface ElectronApi {
  getInitialState: () => Promise<AppStateSnapshot>;
  createTab: (url?: string) => Promise<number>;
  closeTab: (tabId: number) => Promise<void>;
  switchTab: (tabId: number) => Promise<void>;
  navigate: (tabId: number, url: string) => Promise<void>;
  goBack: (tabId: number) => Promise<void>;
  goForward: (tabId: number) => Promise<void>;
  reload: (tabId: number) => Promise<void>;
  setSidebarWidth: (width: number) => Promise<void>;
  setBrowserVisible: (visible: boolean) => Promise<void>;
  clearStreams: (tabId: number) => Promise<void>;
  addManualUrl: (tabId: number, url: string) => Promise<{ ok: boolean; error?: string; stream?: DetectedStream }>;
  refreshStream: (streamId: string) => Promise<{ ok: boolean; error?: string }>;
  startDownload: (req: StartDownloadRequest) => Promise<{ ok: boolean; error?: string; task?: DownloadTask }>;
  pauseDownload: (taskId: string) => Promise<void>;
  resumeDownload: (taskId: string) => Promise<void>;
  cancelDownload: (taskId: string) => Promise<void>;
  retryDownload: (taskId: string) => Promise<void>;
  stopRecording: (taskId: string) => Promise<void>;
  removeDownload: (taskId: string) => Promise<void>;
  clearCompletedDownloads: () => Promise<void>;
  openFile: (filePath: string) => Promise<void>;
  showInFolder: (filePath: string) => Promise<void>;
  pickDownloadDir: () => Promise<string | null>;
  updateSettings: (partial: Partial<AppSettings>) => Promise<AppSettings>;
  copyText: (text: string) => Promise<void>;
  onTabsUpdated: (cb: (payload: { tabs: TabInfo[]; activeTabId: number | null }) => void) => () => void;
  onStreamsUpdated: (cb: (payload: { tabId: number; streams: DetectedStream[] }) => void) => () => void;
  onDownloadsUpdated: (cb: (downloads: DownloadTask[]) => void) => () => void;
  onSettingsUpdated: (cb: (settings: AppSettings) => void) => () => void;
}

declare global {
  interface Window {
    electronAPI: ElectronApi;
  }
}
