import React, { useEffect, useMemo, useState } from 'react';
import { Download, Radio, Settings } from 'lucide-react';
import { AddressBar } from './components/AddressBar';
import { DownloadPanel } from './components/DownloadPanel';
import { SettingsPanel } from './components/SettingsPanel';
import { StreamPanel } from './components/StreamPanel';
import type {
  AppSettings,
  DetectedStream,
  DownloadTask,
  HlsVariant,
  TabInfo
} from './types/media';

const SIDEBAR_WIDTH = 370;
type SideTab = 'streams' | 'downloads' | 'settings';

export default function App() {
  const [tabs, setTabs] = useState<TabInfo[]>([]);
  const [activeTabId, setActiveTabId] = useState<number | null>(null);
  const [streams, setStreams] = useState<DetectedStream[]>([]);
  const [downloads, setDownloads] = useState<DownloadTask[]>([]);
  const [settings, setSettings] = useState<AppSettings>({
    downloadDir: '',
    concurrency: 12,
    autoRemuxMp4: true,
    showFloatingButton: true,
    homeUrl: 'https://hlsjs.video-dev.org/demo/'
  });
  const [ffmpegAvailable, setFfmpegAvailable] = useState(false);
  const [ffmpegPath, setFfmpegPath] = useState<string | undefined>();
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [sideTab, setSideTab] = useState<SideTab>('streams');
  const [toast, setToast] = useState<string | null>(null);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((prev) => (prev === msg ? null : prev)), 2600);
  };

  useEffect(() => {
    const api = window.electronAPI;
    api.getInitialState().then((snap) => {
      setTabs(snap.tabs);
      setActiveTabId(snap.activeTabId);
      setStreams(snap.streams);
      setDownloads(snap.downloads);
      setSettings(snap.settings);
      setFfmpegAvailable(snap.ffmpegAvailable);
      setFfmpegPath(snap.ffmpegPath);
    });

    const offTabs = api.onTabsUpdated((payload) => {
      setTabs(payload.tabs);
      setActiveTabId(payload.activeTabId);
    });
    const offStreams = api.onStreamsUpdated((payload) => {
      setStreams(payload.streams);
    });
    const offDownloads = api.onDownloadsUpdated((list) => {
      setDownloads(list);
    });
    const offSettings = api.onSettingsUpdated((next) => {
      setSettings(next);
    });

    return () => {
      offTabs();
      offStreams();
      offDownloads();
      offSettings();
    };
  }, []);

  useEffect(() => {
    window.electronAPI.setSidebarWidth(sidebarOpen ? SIDEBAR_WIDTH : 0);
  }, [sidebarOpen]);

  const activeTab = useMemo(
    () => tabs.find((t) => t.id === activeTabId) || null,
    [tabs, activeTabId]
  );

  const activeDownloadsCount = useMemo(
    () =>
      downloads.filter(
        (d) =>
          d.status === 'downloading' ||
          d.status === 'preparing' ||
          d.status === 'muxing' ||
          d.status === 'recording'
      ).length,
    [downloads]
  );

  const handleDownload = async (stream: DetectedStream, variant?: HlsVariant) => {
    const res = await window.electronAPI.startDownload({
      streamId: stream.id,
      variantUrl: variant?.url,
      audioUrl: variant?.audioTrack?.url
    });
    if (!res.ok) {
      showToast(res.error || 'Không thể bắt đầu tải xuống');
      return;
    }
    setSidebarOpen(true);
    setSideTab('downloads');
    showToast('Đã thêm vào hàng đợi tải xuống');
  };

  const handleUpdateSettings = async (partial: Partial<AppSettings>) => {
    const next = await window.electronAPI.updateSettings(partial);
    setSettings(next);
  };

  const handlePickDir = async () => {
    const dir = await window.electronAPI.pickDownloadDir();
    if (dir) {
      await handleUpdateSettings({ downloadDir: dir });
    }
  };

  return (
    <div className="h-screen w-screen flex flex-col bg-surface-950 text-slate-100 overflow-hidden">
      <AddressBar
        tabs={tabs}
        activeTab={activeTab}
        sidebarOpen={sidebarOpen}
        onToggleSidebar={() => setSidebarOpen((v) => !v)}
        onCreateTab={() => window.electronAPI.createTab()}
        onCloseTab={(id) => window.electronAPI.closeTab(id)}
        onSwitchTab={(id) => window.electronAPI.switchTab(id)}
        onNavigate={(url) => activeTabId !== null && window.electronAPI.navigate(activeTabId, url)}
        onBack={() => activeTabId !== null && window.electronAPI.goBack(activeTabId)}
        onForward={() => activeTabId !== null && window.electronAPI.goForward(activeTabId)}
        onReload={() => activeTabId !== null && window.electronAPI.reload(activeTabId)}
      />

      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* BrowserView placeholder — Electron mounts native BrowserView over this region */}
        <main className="flex-1 bg-surface-950 flex items-center justify-center text-slate-600 text-xs">
          <span>Đang hiển thị trình duyệt web…</span>
        </main>

        {/* External Stream / Download Sidebar */}
        {sidebarOpen && (
          <aside
            style={{ width: SIDEBAR_WIDTH }}
            className="shrink-0 h-full bg-surface-900 border-l border-surface-700/80 flex flex-col"
          >
            {/* Sidebar tabs */}
            <nav className="grid grid-cols-3 border-b border-surface-700/80 shrink-0">
              <button
                type="button"
                onClick={() => setSideTab('streams')}
                className={`h-[40px] inline-flex items-center justify-center gap-1.5 text-xs font-semibold border-b-2 transition-colors ${
                  sideTab === 'streams'
                    ? 'border-sky-500 text-sky-300 bg-surface-850/60'
                    : 'border-transparent text-slate-400 hover:text-slate-200'
                }`}
              >
                <Radio className="w-3.5 h-3.5" />
                <span>Luồng ({streams.length})</span>
              </button>
              <button
                type="button"
                onClick={() => setSideTab('downloads')}
                className={`h-[40px] inline-flex items-center justify-center gap-1.5 text-xs font-semibold border-b-2 transition-colors ${
                  sideTab === 'downloads'
                    ? 'border-sky-500 text-sky-300 bg-surface-850/60'
                    : 'border-transparent text-slate-400 hover:text-slate-200'
                }`}
              >
                <Download className="w-3.5 h-3.5" />
                <span>Tải về{activeDownloadsCount > 0 ? ` (${activeDownloadsCount})` : ''}</span>
              </button>
              <button
                type="button"
                onClick={() => setSideTab('settings')}
                className={`h-[40px] inline-flex items-center justify-center gap-1.5 text-xs font-semibold border-b-2 transition-colors ${
                  sideTab === 'settings'
                    ? 'border-sky-500 text-sky-300 bg-surface-850/60'
                    : 'border-transparent text-slate-400 hover:text-slate-200'
                }`}
              >
                <Settings className="w-3.5 h-3.5" />
                <span>Cài đặt</span>
              </button>
            </nav>

            <div className="flex-1 min-h-0 overflow-hidden">
              {sideTab === 'streams' && (
                <StreamPanel
                  streams={streams}
                  activeTabId={activeTabId}
                  onClear={() => activeTabId !== null && window.electronAPI.clearStreams(activeTabId)}
                  onAddManual={(url) =>
                    activeTabId !== null
                      ? window.electronAPI.addManualUrl(activeTabId, url)
                      : Promise.resolve({ ok: false, error: 'Chưa có tab hoạt động' })
                  }
                  onRefresh={async (id) => {
                    await window.electronAPI.refreshStream(id);
                  }}
                  onDownload={handleDownload}
                  onCopy={(text) => {
                    window.electronAPI.copyText(text);
                    showToast('Đã copy link vào clipboard');
                  }}
                />
              )}

              {sideTab === 'downloads' && (
                <DownloadPanel
                  downloads={downloads}
                  onPause={(id) => window.electronAPI.pauseDownload(id)}
                  onResume={(id) => window.electronAPI.resumeDownload(id)}
                  onCancel={(id) => window.electronAPI.cancelDownload(id)}
                  onRetry={(id) => window.electronAPI.retryDownload(id)}
                  onStopRecording={(id) => window.electronAPI.stopRecording(id)}
                  onRemove={(id) => window.electronAPI.removeDownload(id)}
                  onClearCompleted={() => window.electronAPI.clearCompletedDownloads()}
                  onOpenFile={(fp) => window.electronAPI.openFile(fp)}
                  onShowInFolder={(fp) => window.electronAPI.showInFolder(fp)}
                />
              )}

              {sideTab === 'settings' && (
                <SettingsPanel
                  settings={settings}
                  ffmpegAvailable={ffmpegAvailable}
                  ffmpegPath={ffmpegPath}
                  onUpdate={handleUpdateSettings}
                  onPickDir={handlePickDir}
                />
              )}
            </div>

            {toast && (
              <div className="px-3 py-2 bg-sky-600/95 text-white text-xs font-medium text-center shrink-0">
                {toast}
              </div>
            )}
          </aside>
        )}
      </div>
    </div>
  );
}
