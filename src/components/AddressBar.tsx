import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Globe,
  PanelRightClose,
  PanelRightOpen,
  Plus,
  RotateCw,
  X
} from 'lucide-react';
import type { TabInfo } from '../types/media';

interface AddressBarProps {
  tabs: TabInfo[];
  activeTab: TabInfo | null;
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  onCreateTab: () => void;
  onCloseTab: (tabId: number) => void;
  onSwitchTab: (tabId: number) => void;
  onNavigate: (url: string) => void;
  onBack: () => void;
  onForward: () => void;
  onReload: () => void;
}

export const AddressBar: React.FC<AddressBarProps> = ({
  tabs,
  activeTab,
  sidebarOpen,
  onToggleSidebar,
  onCreateTab,
  onCloseTab,
  onSwitchTab,
  onNavigate,
  onBack,
  onForward,
  onReload
}) => {
  const [urlInput, setUrlInput] = useState(activeTab?.url || '');
  const [isFocused, setIsFocused] = useState(false);

  useEffect(() => {
    if (!isFocused) {
      setUrlInput(activeTab?.url || '');
    }
  }, [activeTab?.id, activeTab?.url, isFocused]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!urlInput.trim()) return;
    onNavigate(urlInput);
    (document.activeElement as HTMLElement | null)?.blur?.();
  };

  return (
    <header className="h-[86px] bg-surface-900 border-b border-surface-700/80 flex flex-col justify-between px-2.5 pt-1.5 pb-2 shrink-0">
      {/* Tab strip */}
      <div className="flex items-center gap-1 h-[32px] overflow-x-auto no-scrollbar">
        {tabs.map((tab) => {
          const isActive = activeTab?.id === tab.id;
          return (
            <div
              key={tab.id}
              onClick={() => onSwitchTab(tab.id)}
              className={`group flex items-center gap-2 h-[30px] px-2.5 rounded-t-lg text-xs cursor-pointer max-w-[210px] min-w-[110px] border transition-colors ${
                isActive
                  ? 'bg-surface-800 border-surface-700 text-slate-100 font-medium'
                  : 'bg-surface-950/50 border-transparent text-slate-400 hover:bg-surface-850 hover:text-slate-200'
              }`}
            >
              <Globe className="w-3.5 h-3.5 shrink-0 text-sky-400/80" />
              <span className="truncate flex-1">{tab.title || 'Tab mới'}</span>
              {tab.streamCount > 0 && (
                <span
                  className={`px-1.5 py-0.5 rounded-full text-[10px] font-semibold leading-none ${
                    tab.hasActiveDownloadable
                      ? 'bg-sky-500/25 text-sky-300'
                      : 'bg-rose-500/25 text-rose-300'
                  }`}
                >
                  {tab.streamCount}
                </span>
              )}
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onCloseTab(tab.id);
                }}
                title="Đóng tab"
                className="p-0.5 rounded hover:bg-slate-600/40 text-slate-400 hover:text-slate-100 opacity-70 group-hover:opacity-100"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          );
        })}

        <button
          type="button"
          onClick={onCreateTab}
          title="Mở tab mới"
          className="h-[28px] w-[28px] shrink-0 flex items-center justify-center rounded-md text-slate-400 hover:text-slate-100 hover:bg-surface-800 transition-colors"
        >
          <Plus className="w-4 h-4" />
        </button>
      </div>

      {/* Navigation & Address Bar */}
      <div className="flex items-center gap-2 h-[38px]">
        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={!activeTab?.canGoBack}
            onClick={onBack}
            title="Quay lại"
            className="p-2 rounded-lg text-slate-300 hover:bg-surface-800 disabled:opacity-30 disabled:hover:bg-transparent transition-colors"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <button
            type="button"
            disabled={!activeTab?.canGoForward}
            onClick={onForward}
            title="Tiến tới"
            className="p-2 rounded-lg text-slate-300 hover:bg-surface-800 disabled:opacity-30 disabled:hover:bg-transparent transition-colors"
          >
            <ArrowRight className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={onReload}
            title="Tải lại trang"
            className="p-2 rounded-lg text-slate-300 hover:bg-surface-800 transition-colors"
          >
            <RotateCw className={`w-4 h-4 ${activeTab?.loading ? 'animate-spin text-sky-400' : ''}`} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 flex items-center">
          <input
            type="text"
            value={urlInput}
            onFocus={(e) => {
              setIsFocused(true);
              e.currentTarget.select();
            }}
            onBlur={() => setIsFocused(false)}
            onChange={(e) => setUrlInput(e.target.value)}
            placeholder="Nhập địa chỉ trang web chiếu phim / video..."
            className="w-full h-[34px] px-3.5 rounded-lg bg-surface-950 border border-surface-700 text-sm text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500/80 focus:ring-1 focus:ring-sky-500/40 select-text"
          />
        </form>

        <button
          type="button"
          onClick={onToggleSidebar}
          title={sidebarOpen ? 'Ẩn bảng bắt luồng' : 'Hiện bảng bắt luồng'}
          className={`flex items-center gap-2 h-[34px] px-3 rounded-lg border text-xs font-semibold transition-colors ${
            sidebarOpen
              ? 'bg-sky-500/15 border-sky-500/40 text-sky-300 hover:bg-sky-500/20'
              : 'bg-surface-800 border-surface-700 text-slate-200 hover:bg-surface-700'
          }`}
        >
          {sidebarOpen ? (
            <PanelRightClose className="w-4 h-4" />
          ) : (
            <PanelRightOpen className="w-4 h-4" />
          )}
          <span>Luồng</span>
          {(activeTab?.streamCount || 0) > 0 && (
            <span className="px-1.5 py-0.5 rounded-full bg-sky-500 text-slate-950 text-[10px] font-bold leading-none">
              {activeTab?.streamCount}
            </span>
          )}
        </button>
      </div>
    </header>
  );
};
