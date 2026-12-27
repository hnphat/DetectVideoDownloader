import { contextBridge, ipcRenderer } from 'electron';
import type {
  AppSettings,
  DetectedStream,
  DownloadTask,
  ElectronApi,
  StartDownloadRequest,
  TabInfo
} from '../src/types/media';

const api: ElectronApi = {
  getInitialState: () => ipcRenderer.invoke('app:get-initial-state'),
  createTab: (url?: string) => ipcRenderer.invoke('tabs:create', url),
  closeTab: (tabId: number) => ipcRenderer.invoke('tabs:close', tabId),
  switchTab: (tabId: number) => ipcRenderer.invoke('tabs:switch', tabId),
  navigate: (tabId: number, url: string) => ipcRenderer.invoke('tabs:navigate', tabId, url),
  goBack: (tabId: number) => ipcRenderer.invoke('tabs:back', tabId),
  goForward: (tabId: number) => ipcRenderer.invoke('tabs:forward', tabId),
  reload: (tabId: number) => ipcRenderer.invoke('tabs:reload', tabId),
  setSidebarWidth: (width: number) => ipcRenderer.invoke('layout:set-sidebar-width', width),
  setBrowserVisible: (visible: boolean) => ipcRenderer.invoke('layout:set-browser-visible', visible),
  clearStreams: (tabId: number) => ipcRenderer.invoke('streams:clear', tabId),
  addManualUrl: (tabId: number, url: string) => ipcRenderer.invoke('streams:add-manual', tabId, url),
  refreshStream: (streamId: string) => ipcRenderer.invoke('streams:refresh', streamId),
  startDownload: (req: StartDownloadRequest) => ipcRenderer.invoke('downloads:start', req),
  pauseDownload: (taskId: string) => ipcRenderer.invoke('downloads:pause', taskId),
  resumeDownload: (taskId: string) => ipcRenderer.invoke('downloads:resume', taskId),
  cancelDownload: (taskId: string) => ipcRenderer.invoke('downloads:cancel', taskId),
  retryDownload: (taskId: string) => ipcRenderer.invoke('downloads:retry', taskId),
  stopRecording: (taskId: string) => ipcRenderer.invoke('downloads:stop-recording', taskId),
  removeDownload: (taskId: string) => ipcRenderer.invoke('downloads:remove', taskId),
  clearCompletedDownloads: () => ipcRenderer.invoke('downloads:clear-completed'),
  openFile: (filePath: string) => ipcRenderer.invoke('shell:open-file', filePath),
  showInFolder: (filePath: string) => ipcRenderer.invoke('shell:show-in-folder', filePath),
  pickDownloadDir: () => ipcRenderer.invoke('settings:pick-dir'),
  updateSettings: (partial: Partial<AppSettings>) => ipcRenderer.invoke('settings:update', partial),
  copyText: (text: string) => ipcRenderer.invoke('clipboard:copy', text),

  onTabsUpdated: (cb) => {
    const listener = (_: Electron.IpcRendererEvent, payload: { tabs: TabInfo[]; activeTabId: number | null }) =>
      cb(payload);
    ipcRenderer.on('tabs:updated', listener);
    return () => ipcRenderer.removeListener('tabs:updated', listener);
  },
  onStreamsUpdated: (cb) => {
    const listener = (_: Electron.IpcRendererEvent, payload: { tabId: number; streams: DetectedStream[] }) =>
      cb(payload);
    ipcRenderer.on('streams:updated', listener);
    return () => ipcRenderer.removeListener('streams:updated', listener);
  },
  onDownloadsUpdated: (cb) => {
    const listener = (_: Electron.IpcRendererEvent, downloads: DownloadTask[]) => cb(downloads);
    ipcRenderer.on('downloads:updated', listener);
    return () => ipcRenderer.removeListener('downloads:updated', listener);
  },
  onSettingsUpdated: (cb) => {
    const listener = (_: Electron.IpcRendererEvent, settings: AppSettings) => cb(settings);
    ipcRenderer.on('settings:updated', listener);
    return () => ipcRenderer.removeListener('settings:updated', listener);
  }
};

contextBridge.exposeInMainWorld('electronAPI', api);
