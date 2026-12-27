import path from 'path';
import {
  app,
  BrowserView,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  session,
  shell
} from 'electron';
import type {
  AppSettings,
  AppStateSnapshot,
  DetectedStream,
  StartDownloadRequest,
  TabInfo,
  VideoElementInfo
} from '../src/types/media';
import { DownloadManager } from './downloader/downloadManager';
import { resolveFfmpegPath } from './downloader/ffmpegMuxer';
import { SettingsStore } from './settings';
import { NetworkSniffer } from './sniffer/networkSniffer';
import { StreamRegistry } from './sniffer/streamRegistry';

const TOP_CHROME_HEIGHT = 86;
const BROWSER_PARTITION = 'persist:web-browser';

interface ManagedTab {
  id: number;
  view: BrowserView;
  title: string;
  url: string;
  loading: boolean;
}

let mainWindow: BrowserWindow | null = null;
let settingsStore: SettingsStore;
let streamRegistry: StreamRegistry;
let downloadManager: DownloadManager;
let networkSniffer: NetworkSniffer;

const tabs = new Map<number, ManagedTab>();
let activeTabId: number | null = null;
let nextTabId = 1;
let sidebarWidth = 370;
let browserVisible = true;

function getBrowserSession() {
  return session.fromPartition(BROWSER_PARTITION);
}

function findTabByWebContentsId(wcId: number): ManagedTab | undefined {
  for (const tab of tabs.values()) {
    if (!tab.view.webContents.isDestroyed() && tab.view.webContents.id === wcId) {
      return tab;
    }
  }
  return undefined;
}

function normalizeInputUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return 'about:blank';
  if (/^https?:\/\//i.test(trimmed) || trimmed === 'about:blank') return trimmed;
  if (/^[a-zA-Z0-9-]+(\.[a-zA-Z0-9-]+)+(:\d+)?(\/.*)?$/.test(trimmed)) {
    return `https://${trimmed}`;
  }
  if (/^localhost(:\d+)?(\/.*)?$/i.test(trimmed) || /^\d{1,3}(\.\d{1,3}){3}(:\d+)?/.test(trimmed)) {
    return `http://${trimmed}`;
  }
  return `https://www.google.com/search?q=${encodeURIComponent(trimmed)}`;
}

function buildTabInfoList(): TabInfo[] {
  const out: TabInfo[] = [];
  for (const tab of tabs.values()) {
    const wc = tab.view.webContents;
    const streams = streamRegistry.getStreams(tab.id);
    const hasActiveDownloadable = streams.some(
      (s) => s.protection === 'none' && s.kind !== 'dash'
    );
    out.push({
      id: tab.id,
      title: tab.title || 'Tab mới',
      url: tab.url || '',
      loading: tab.loading,
      canGoBack: !wc.isDestroyed() && wc.canGoBack(),
      canGoForward: !wc.isDestroyed() && wc.canGoForward(),
      streamCount: streams.length,
      hasActiveDownloadable
    });
  }
  return out;
}

function sendTabsUpdated(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send('tabs:updated', {
    tabs: buildTabInfoList(),
    activeTabId
  });
}

function updateFloatingButton(tabId: number, streams: DetectedStream[]): void {
  const tab = tabs.get(tabId);
  if (!tab || tab.view.webContents.isDestroyed()) return;
  const settings = settingsStore.get();
  if (!settings.showFloatingButton || streams.length === 0) {
    tab.view.webContents.send('browser:floating-state', {
      visible: false,
      label: '',
      count: 0
    });
    return;
  }

  const downloadable = streams.find((s) => s.protection === 'none' && s.kind !== 'dash');
  const chosen = downloadable || streams[0];

  if (!downloadable) {
    tab.view.webContents.send('browser:floating-state', {
      visible: true,
      label: 'Phát hiện DRM',
      sublabel: 'Không hỗ trợ tải luồng được bảo vệ',
      disabled: true,
      count: streams.length
    });
    return;
  }

  let variantUrl: string | undefined;
  let qualLabel = chosen.resolutionLabel || '';
  if (chosen.isMaster && chosen.variants && chosen.variants.length > 0) {
    const activeVar = chosen.variants.find((v) => v.isActive) || chosen.variants[0];
    variantUrl = activeVar.url;
    qualLabel = activeVar.resolutionLabel || qualLabel || 'Tốt nhất';
  }

  const kindTag = chosen.isLive ? 'LIVE' : chosen.kind.toUpperCase();
  const subParts = [kindTag, qualLabel].filter(Boolean);
  if (streams.length > 1) subParts.push(`+${streams.length - 1} luồng khác`);

  tab.view.webContents.send('browser:floating-state', {
    visible: true,
    label: chosen.isLive ? 'Ghi luồng LIVE' : 'Tải video này',
    sublabel: subParts.join(' • '),
    streamId: chosen.id,
    variantUrl,
    disabled: false,
    count: streams.length
  });
}

function layoutActiveBrowserView(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const [contentW, contentH] = mainWindow.getContentSize();
  const active = activeTabId !== null ? tabs.get(activeTabId) : undefined;

  if (!active || !browserVisible) {
    mainWindow.setBrowserView(null);
    return;
  }

  mainWindow.setBrowserView(active.view);
  const viewW = Math.max(200, contentW - Math.max(0, sidebarWidth));
  const viewH = Math.max(120, contentH - TOP_CHROME_HEIGHT);
  active.view.setBounds({
    x: 0,
    y: TOP_CHROME_HEIGHT,
    width: viewW,
    height: viewH
  });
}

function createTab(initialUrl?: string): number {
  const id = nextTabId++;
  const bSession = getBrowserSession();
  networkSniffer.attach(bSession);

  const view = new BrowserView({
    webPreferences: {
      session: bSession,
      preload: path.join(__dirname, 'browser-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true
    }
  });

  const targetUrl = normalizeInputUrl(initialUrl || settingsStore.get().homeUrl);
  const tab: ManagedTab = {
    id,
    view,
    title: 'Tab mới',
    url: targetUrl,
    loading: false
  };
  tabs.set(id, tab);

  const wc = view.webContents;

  // Open popups/target=_blank inside a new managed tab instead of spawning unmanaged windows
  wc.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      const newId = createTab(url);
      switchTab(newId);
    }
    return { action: 'deny' };
  });

  wc.on('did-start-loading', () => {
    tab.loading = true;
    sendTabsUpdated();
  });

  wc.on('did-stop-loading', () => {
    tab.loading = false;
    tab.url = wc.getURL() || tab.url;
    tab.title = wc.getTitle() || tab.title;
    sendTabsUpdated();
    updateFloatingButton(tab.id, streamRegistry.getStreams(tab.id));
  });

  wc.on('page-title-updated', (_ev, title) => {
    tab.title = title;
    sendTabsUpdated();
  });

  wc.on('did-navigate', (_ev, url) => {
    tab.url = url;
    // Clear previous page streams on top-level navigation
    streamRegistry.clearTab(tab.id);
    sendTabsUpdated();
  });

  wc.on('did-navigate-in-page', (_ev, url, isMainFrame) => {
    if (isMainFrame) {
      tab.url = url;
      sendTabsUpdated();
    }
  });

  wc.loadURL(targetUrl).catch(() => {
    // User can enter another URL
  });

  switchTab(id);
  return id;
}

function switchTab(tabId: number): void {
  if (!tabs.has(tabId)) return;
  activeTabId = tabId;
  layoutActiveBrowserView();
  sendTabsUpdated();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('streams:updated', {
      tabId,
      streams: streamRegistry.getStreams(tabId)
    });
  }
}

function closeTab(tabId: number): void {
  const tab = tabs.get(tabId);
  if (!tab) return;
  tabs.delete(tabId);
  streamRegistry.removeTab(tabId);

  if (!tab.view.webContents.isDestroyed()) {
    if (mainWindow && !mainWindow.isDestroyed() && activeTabId === tabId) {
      mainWindow.setBrowserView(null);
    }
    (tab.view.webContents as unknown as { destroy?: () => void }).destroy?.();
  }

  if (tabs.size === 0) {
    createTab();
    return;
  }

  if (activeTabId === tabId) {
    const next = tabs.keys().next().value as number;
    switchTab(next);
  } else {
    sendTabsUpdated();
  }
}

function isFromMainShell(sender: Electron.WebContents): boolean {
  return Boolean(mainWindow && !mainWindow.isDestroyed() && sender.id === mainWindow.webContents.id);
}

function registerIpcHandlers(): void {
  // --- Untrusted browser-preload channels (strictly validated) ---
  ipcMain.on('browser:video-info', (ev, payload: Omit<VideoElementInfo, 'tabId' | 'updatedAt'>) => {
    const tab = findTabByWebContentsId(ev.sender.id);
    if (!tab || !payload || typeof payload !== 'object') return;
    streamRegistry.updateVideoElementInfo({
      tabId: tab.id,
      frameUrl: String(payload.frameUrl || ''),
      src: String(payload.src || ''),
      isBlob: Boolean(payload.isBlob),
      videoWidth: Number(payload.videoWidth) || 0,
      videoHeight: Number(payload.videoHeight) || 0,
      duration: Number(payload.duration) || 0,
      paused: Boolean(payload.paused),
      pageTitle: String(payload.pageTitle || ''),
      pageUrl: String(payload.pageUrl || ''),
      updatedAt: Date.now()
    });
  });

  ipcMain.on('browser:trigger-download', (ev, payload: { streamId?: string; variantUrl?: string }) => {
    const tab = findTabByWebContentsId(ev.sender.id);
    if (!tab || !payload || typeof payload.streamId !== 'string') return;
    const stream = streamRegistry.getStreamById(payload.streamId);
    if (!stream || stream.tabId !== tab.id) return;
    try {
      downloadManager.startDownload({
        streamId: stream.id,
        variantUrl: typeof payload.variantUrl === 'string' ? payload.variantUrl : undefined
      });
    } catch (err) {
      if (mainWindow && !mainWindow.isDestroyed()) {
        dialog.showMessageBox(mainWindow, {
          type: 'warning',
          title: 'Không thể tải xuống',
          message: err instanceof Error ? err.message : String(err)
        });
      }
    }
  });

  // --- Trusted UI shell IPC handlers ---
  const handle = (channel: string, fn: (...args: any[]) => any) => {
    ipcMain.handle(channel, (ev, ...args) => {
      if (!isFromMainShell(ev.sender)) {
        throw new Error('Unauthorized IPC caller');
      }
      return fn(...args);
    });
  };

  handle('app:get-initial-state', (): AppStateSnapshot => {
    const ffmpegPath = resolveFfmpegPath();
    return {
      tabs: buildTabInfoList(),
      activeTabId,
      streams: activeTabId !== null ? streamRegistry.getStreams(activeTabId) : [],
      downloads: downloadManager.getTasks(),
      settings: settingsStore.get(),
      ffmpegAvailable: Boolean(ffmpegPath),
      ffmpegPath: ffmpegPath || undefined
    };
  });

  handle('tabs:create', (url?: string) => createTab(url));
  handle('tabs:close', (tabId: number) => closeTab(tabId));
  handle('tabs:switch', (tabId: number) => switchTab(tabId));
  handle('tabs:navigate', (tabId: number, rawUrl: string) => {
    const tab = tabs.get(tabId);
    if (!tab || tab.view.webContents.isDestroyed()) return;
    const url = normalizeInputUrl(rawUrl);
    tab.url = url;
    streamRegistry.clearTab(tab.id);
    tab.view.webContents.loadURL(url).catch(() => undefined);
    sendTabsUpdated();
  });
  handle('tabs:back', (tabId: number) => {
    const tab = tabs.get(tabId);
    if (tab && !tab.view.webContents.isDestroyed() && tab.view.webContents.canGoBack()) {
      tab.view.webContents.goBack();
    }
  });
  handle('tabs:forward', (tabId: number) => {
    const tab = tabs.get(tabId);
    if (tab && !tab.view.webContents.isDestroyed() && tab.view.webContents.canGoForward()) {
      tab.view.webContents.goForward();
    }
  });
  handle('tabs:reload', (tabId: number) => {
    const tab = tabs.get(tabId);
    if (tab && !tab.view.webContents.isDestroyed()) {
      tab.view.webContents.reload();
    }
  });

  handle('layout:set-sidebar-width', (width: number) => {
    sidebarWidth = Math.max(0, Math.min(720, Number(width) || 0));
    layoutActiveBrowserView();
  });
  handle('layout:set-browser-visible', (visible: boolean) => {
    browserVisible = Boolean(visible);
    layoutActiveBrowserView();
  });

  handle('streams:clear', (tabId: number) => {
    streamRegistry.clearTab(tabId);
  });
  handle('streams:add-manual', async (tabId: number, url: string) => {
    try {
      const stream = await streamRegistry.addManualUrl(tabId, url);
      return { ok: true, stream };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });
  handle('streams:refresh', async (streamId: string) => {
    try {
      await streamRegistry.refreshStream(streamId);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  handle('downloads:start', (req: StartDownloadRequest) => {
    try {
      const task = downloadManager.startDownload(req);
      return { ok: true, task };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });
  handle('downloads:pause', (taskId: string) => downloadManager.pause(taskId));
  handle('downloads:resume', (taskId: string) => downloadManager.resume(taskId));
  handle('downloads:cancel', (taskId: string) => downloadManager.cancel(taskId));
  handle('downloads:retry', (taskId: string) => downloadManager.retry(taskId));
  handle('downloads:stop-recording', (taskId: string) => downloadManager.stopRecording(taskId));
  handle('downloads:remove', (taskId: string) => downloadManager.remove(taskId));
  handle('downloads:clear-completed', () => downloadManager.clearCompleted());

  handle('shell:open-file', (filePath: string) => {
    if (filePath) return shell.openPath(filePath);
  });
  handle('shell:show-in-folder', (filePath: string) => {
    if (filePath) shell.showItemInFolder(filePath);
  });

  handle('settings:pick-dir', async () => {
    if (!mainWindow) return null;
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Chọn thư mục lưu video',
      properties: ['openDirectory', 'createDirectory']
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    return res.filePaths[0];
  });
  handle('settings:update', (partial: Partial<AppSettings>) => {
    const next = settingsStore.update(partial);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('settings:updated', next);
    }
    for (const tabId of tabs.keys()) {
      updateFloatingButton(tabId, streamRegistry.getStreams(tabId));
    }
    return next;
  });

  handle('clipboard:copy', (text: string) => {
    clipboard.writeText(String(text || ''));
  });
}

function createMainWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1380,
    height: 860,
    minWidth: 960,
    minHeight: 620,
    title: 'DetectVideoDownloader',
    backgroundColor: '#0b0e14',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  mainWindow.on('resize', () => layoutActiveBrowserView());
  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    mainWindow.loadURL(devUrl);
  } else {
    mainWindow.loadFile(path.join(__dirname, '../../dist/index.html'));
  }

  mainWindow.webContents.once('did-finish-load', () => {
    if (tabs.size === 0) {
      createTab();
    } else {
      layoutActiveBrowserView();
      sendTabsUpdated();
    }
  });
}

app.whenReady().then(() => {
  settingsStore = new SettingsStore();

  streamRegistry = new StreamRegistry(
    {
      getPageMeta: (tabId) => {
        const tab = tabs.get(tabId);
        if (!tab || tab.view.webContents.isDestroyed()) return null;
        return {
          url: tab.view.webContents.getURL() || tab.url,
          title: tab.view.webContents.getTitle() || tab.title,
          session: getBrowserSession()
        };
      }
    },
    (tabId, streams) => {
      sendTabsUpdated();
      updateFloatingButton(tabId, streams);
      if (mainWindow && !mainWindow.isDestroyed() && tabId === activeTabId) {
        mainWindow.webContents.send('streams:updated', { tabId, streams });
      }
    }
  );

  networkSniffer = new NetworkSniffer(
    (ev) => {
      const tab = findTabByWebContentsId(ev.webContentsId);
      if (!tab) return;
      streamRegistry.registerMedia({
        tabId: tab.id,
        url: ev.url,
        kind: ev.kind,
        contentType: ev.contentType,
        contentLength: ev.contentLength,
        headers: ev.headers,
        source: 'network'
      });
    },
    (seg) => {
      const tab = findTabByWebContentsId(seg.webContentsId);
      if (!tab) return;
      streamRegistry.recordSegment(tab.id, seg.url);
    }
  );

  downloadManager = new DownloadManager(
    settingsStore,
    (streamId) => streamRegistry.getStreamById(streamId),
    () => getBrowserSession(),
    (downloads) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('downloads:updated', downloads);
      }
    }
  );

  registerIpcHandlers();
  createMainWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
