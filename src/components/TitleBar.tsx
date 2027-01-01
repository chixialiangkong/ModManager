import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Download,
  Minus,
  Square,
  Copy,
  Sparkles,
  X,
  FolderOpen,
} from 'lucide-react';
import { isElectronEnv, starApi } from '@/lib/api';
import type { AppUpdateInfo, DownloadTask } from '@shared/types';

interface TitleBarProps {
  activeGameName?: string;
  tasks: DownloadTask[];
  onToggleDownloads: () => void;
  onOpenStaging: () => void;
  updateAvailable?: AppUpdateInfo | null;
  onOpenUpdate?: () => void;
}

export const StarEmblem: React.FC<{ className?: string }> = ({ className = 'w-4 h-4' }) => (
  <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
    <path
      d="M12 2.4L14.5 9.5L21.6 12L14.5 14.5L12 21.6L9.5 14.5L2.4 12L9.5 9.5L12 2.4Z"
      fill="currentColor"
    />
    <circle cx="18.6" cy="5.4" r="1.4" fill="currentColor" opacity="0.55" />
  </svg>
);

export const TitleBar: React.FC<TitleBarProps> = ({
  activeGameName,
  tasks,
  onToggleDownloads,
  onOpenStaging,
  updateAvailable,
  onOpenUpdate,
}) => {
  const [maximized, setMaximized] = useState(false);
  const inElectron = isElectronEnv();

  const activeDownloads = tasks.filter(
    (t) => t.status === 'downloading' || t.status === 'extracting' || t.status === 'deploying'
  );
  const failedDownloads = tasks.filter((t) => t.status === 'error');
  const waitingDownloads = tasks.filter((t) => t.status === 'waiting-browser');

  useEffect(() => {
    if (!inElectron) return;
    starApi.windowIsMaximized().then(setMaximized).catch(() => {});
  }, [inElectron]);

  const handleMaximize = async () => {
    const next = await starApi.windowMaximize();
    setMaximized(next);
  };

  return (
    <header className="app-drag h-[40px] shrink-0 select-none bg-[#F7F7F8] border-b border-[#EAECEF] flex items-center justify-between pl-4 pr-2 z-40">
      <div className="flex items-center gap-2.5 min-w-0">
        <div className="flex items-center gap-2">
          <span className="w-6 h-6 rounded-lg bg-[#0D0D0D] text-white flex items-center justify-center shadow-xs">
            <StarEmblem className="w-3.5 h-3.5" />
          </span>
          <span className="text-[13.5px] font-bold tracking-[-0.015em] text-[#0D0D0D]">
            Star_Modmanager
          </span>
        </div>

        {activeGameName && (
          <>
            <span className="text-[#D4D4D8] text-xs">/</span>
            <span className="text-[12.5px] font-medium text-[#71717A] truncate max-w-[260px]">
              {activeGameName}
            </span>
          </>
        )}
      </div>

      <div className="app-no-drag flex items-center gap-1.5">
        {updateAvailable?.hasUpdate && onOpenUpdate && (
          <button
            type="button"
            onClick={onOpenUpdate}
            title={`发现新版本 v${updateAvailable.latestVersion}，点击前往检查并安装`}
            className="btn-tactile h-7 px-2.5 rounded-full text-[12px] font-semibold flex items-center gap-1.5 cursor-pointer border bg-[#EEF2FF] border-[#C7D2FE] text-[#4338CA] hover:bg-[#E0E7FF]"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span className="tabular-nums">v{updateAvailable.latestVersion} 可更新</span>
          </button>
        )}

        <button
          type="button"
          onClick={onOpenStaging}
          title="打开 Mod 暂存仓库文件夹"
          className="btn-tactile h-7 w-7 rounded-full text-[#52525B] hover:text-[#0D0D0D] hover:bg-black/[0.06] flex items-center justify-center cursor-pointer"
        >
          <FolderOpen className="w-3.5 h-3.5" />
        </button>

        <button
          type="button"
          onClick={onToggleDownloads}
          title={
            failedDownloads.length > 0
              ? `下载队列（有 ${failedDownloads.length} 个任务出错，点击查看详情或续传）`
              : waitingDownloads.length > 0
                ? '请在已打开的浏览器页面点击 Slow Download 继续下载'
                : '下载队列'
          }
          className={`btn-tactile h-7 px-2.5 rounded-full text-[12px] font-medium flex items-center gap-1.5 cursor-pointer border ${
            activeDownloads.length > 0
              ? 'bg-[#EFF6FF] border-[#BFDBFE] text-[#1D4ED8]'
              : failedDownloads.length > 0
                ? 'bg-[#FFF1F2] border-[#FECDD3] text-[#E11D48] hover:bg-[#FFE4E6]'
                : waitingDownloads.length > 0
                  ? 'bg-[#FFFBEB] border-[#FDE68A] text-[#B45309] hover:bg-[#FEF3C7]'
                  : 'bg-white border-[#E5E7EB] text-[#3F3F46] hover:bg-[#F4F4F5] hover:text-[#0D0D0D]'
          }`}
        >
          {activeDownloads.length === 0 && failedDownloads.length > 0 ? (
            <AlertCircle className="w-3.5 h-3.5" />
          ) : activeDownloads.length === 0 && waitingDownloads.length > 0 ? (
            <AlertTriangle className="w-3.5 h-3.5 text-[#D97706]" />
          ) : (
            <Download className={`w-3.5 h-3.5 ${activeDownloads.length > 0 ? 'animate-pulse' : ''}`} />
          )}
          {activeDownloads.length > 0 && (
            <span className="tabular-nums">{activeDownloads.length}</span>
          )}
          {activeDownloads.length === 0 && failedDownloads.length > 0 && (
            <span className="tabular-nums font-semibold">{failedDownloads.length} 失败</span>
          )}
          {activeDownloads.length === 0 &&
            failedDownloads.length === 0 &&
            waitingDownloads.length > 0 && (
              <span className="font-semibold">待点击</span>
            )}
        </button>

        {inElectron && (
          <div className="flex items-center ml-1 pl-1.5 border-l border-[#E5E7EB]">
            <button
              type="button"
              onClick={() => starApi.windowMinimize()}
              aria-label="最小化"
              className="w-8 h-7 rounded-lg flex items-center justify-center text-[#52525B] hover:text-[#0D0D0D] hover:bg-black/[0.06] transition-colors cursor-pointer"
            >
              <Minus className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={handleMaximize}
              aria-label={maximized ? '还原窗口' : '最大化'}
              className="w-8 h-7 rounded-lg flex items-center justify-center text-[#52525B] hover:text-[#0D0D0D] hover:bg-black/[0.06] transition-colors cursor-pointer"
            >
              {maximized ? <Copy className="w-3 h-3" /> : <Square className="w-3 h-3" />}
            </button>
            <button
              type="button"
              onClick={() => starApi.windowClose()}
              aria-label="关闭窗口"
              className="w-8 h-7 rounded-lg flex items-center justify-center text-[#52525B] hover:text-white hover:bg-[#E11D48] transition-colors cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>
    </header>
  );
};
