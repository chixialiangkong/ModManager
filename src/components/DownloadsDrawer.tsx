import React, { useState } from 'react';
import {
  CheckCircle2,
  Download,
  Loader2,
  Pause,
  RotateCcw,
  X,
  XCircle,
  Zap,
} from 'lucide-react';
import type { DownloadTask } from '@shared/types';
import { formatBytes } from '@shared/conflicts';
import { starApi } from '@/lib/api';

interface DownloadsDrawerProps {
  open: boolean;
  tasks: DownloadTask[];
  onClose: () => void;
}

function formatSpeed(bps?: number): string {
  if (!bps || bps <= 0) return '';
  if (bps >= 1024 * 1024) {
    return `${(bps / (1024 * 1024)).toFixed(2)} MB/s`;
  }
  return `${Math.round(bps / 1024)} KB/s`;
}

export const DownloadsDrawer: React.FC<DownloadsDrawerProps> = ({ open, tasks, onClose }) => {
  const [busyIds, setBusyIds] = useState<Record<string, boolean>>({});

  if (!open) return null;

  const handlePause = async (taskId: string) => {
    setBusyIds((prev) => ({ ...prev, [taskId]: true }));
    try {
      await starApi.cancelDownloadTask(taskId);
    } finally {
      setBusyIds((prev) => ({ ...prev, [taskId]: false }));
    }
  };

  const handleResumeRetry = async (taskId: string) => {
    setBusyIds((prev) => ({ ...prev, [taskId]: true }));
    try {
      await starApi.retryDownloadTask(taskId);
    } catch {
      // Task status event already updates drawer error message
    } finally {
      setBusyIds((prev) => ({ ...prev, [taskId]: false }));
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/25 backdrop-blur-[2px] flex justify-end animate-fade-in"
      onClick={onClose}
    >
      <aside
        className="animate-drawer-in w-[420px] max-w-full h-full bg-white border-l border-[#EAECEF] shadow-[-12px_0_40px_-16px_rgba(15,23,42,0.16)] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-[#EAECEF] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Download className="w-4 h-4 text-[#0D0D0D]" />
            <h2 className="text-[15px] font-bold text-[#0D0D0D]">下载与多线程安装队列</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭下载队列"
            className="p-1.5 rounded-full text-[#71717A] hover:text-[#0D0D0D] hover:bg-[#F4F4F5] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-2.5 bg-[#FAFAFB]">
          {tasks.length === 0 ? (
            <div className="py-16 text-center text-[13px] text-[#71717A]">
              暂无下载任务，在“在线模组库”点击一键安装即可在此查看多线程分片与断点续传进度。
            </div>
          ) : (
            tasks.map((task) => {
              const active =
                task.status === 'downloading' ||
                task.status === 'extracting' ||
                task.status === 'deploying';
              const speedLabel =
                task.status === 'downloading' ? formatSpeed(task.speedBytesPerSec) : '';
              const hasChunks = Boolean(task.chunkBitmap && task.chunkBitmap.length > 1);
              const isBusy = Boolean(busyIds[task.id]);

              return (
                <div
                  key={task.id}
                  className="rounded-2xl bg-white border border-[#EAECEF] p-3.5 space-y-2.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-[13.5px] font-semibold text-[#0D0D0D] truncate">
                        {task.modName}
                      </div>
                      <div className="mt-0.5 flex items-center gap-1.5 flex-wrap text-[11px] text-[#71717A] font-mono-data">
                        <span>
                          v{task.version} · {task.source}
                        </span>
                        {task.threads && task.threads > 1 && (
                          <span className="px-1.5 py-0.2 rounded-full bg-[#ECFDF5] text-[#047857] font-sans font-semibold text-[10.5px]">
                            {task.threads} 线程分片
                          </span>
                        )}
                        {task.resumedBytes && task.resumedBytes > 0 ? (
                          <span className="px-1.5 py-0.2 rounded-full bg-[#EFF6FF] text-[#1D4ED8] font-sans font-semibold text-[10.5px]">
                            已续传 {formatBytes(task.resumedBytes)}
                          </span>
                        ) : null}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {task.status === 'downloading' && (
                        <button
                          type="button"
                          onClick={() => handlePause(task.id)}
                          disabled={isBusy}
                          title="暂停下载（保留断点进度，稍后可续传）"
                          className="btn-tactile h-7 px-2.5 rounded-full bg-[#F4F4F5] hover:bg-[#E4E4E7] text-[#18181B] text-[11px] font-medium flex items-center gap-1 cursor-pointer disabled:opacity-50"
                        >
                          <Pause className="w-3 h-3" />
                          <span>暂停</span>
                        </button>
                      )}
                      {task.status === 'error' && task.canRetry && (
                        <button
                          type="button"
                          onClick={() => handleResumeRetry(task.id)}
                          disabled={isBusy}
                          title="从上次断开的字节位置继续断点续传"
                          className="btn-tactile h-7 px-2.5 rounded-full bg-[#0D0D0D] hover:bg-[#27272A] text-white text-[11px] font-semibold flex items-center gap-1 cursor-pointer disabled:opacity-50"
                        >
                          <RotateCcw className="w-3 h-3" />
                          <span>继续续传</span>
                        </button>
                      )}
                      {active && <Loader2 className="w-4 h-4 text-[#2563EB] animate-spin shrink-0" />}
                      {task.status === 'completed' && (
                        <CheckCircle2 className="w-4 h-4 text-[#059669] shrink-0" />
                      )}
                      {task.status === 'error' && (
                        <XCircle className="w-4 h-4 text-[#E11D48] shrink-0" />
                      )}
                    </div>
                  </div>

                  {task.cdnNode && (
                    <div className="flex items-center justify-between gap-2 text-[11px] text-[#52525B]">
                      <span className="flex items-center gap-1 truncate">
                        <Zap className="w-3 h-3 text-[#059669] shrink-0" />
                        <span className="truncate">节点：{task.cdnNode}</span>
                      </span>
                      {speedLabel && (
                        <span className="font-mono-data font-semibold text-[#059669] shrink-0">
                          {speedLabel}
                        </span>
                      )}
                    </div>
                  )}

                  {/* aria2-style segmented chunk bar when multi-threaded, or clean single progress bar */}
                  {active && (
                    hasChunks && task.chunkBitmap ? (
                      <div className="flex items-center gap-0.5 h-1.5 w-full">
                        {task.chunkBitmap.map((pct, i) => (
                          <div
                            key={i}
                            className="flex-1 h-full rounded-full bg-[#EAECEF] overflow-hidden"
                          >
                            <div
                              className={`h-full rounded-full origin-left transition-transform duration-150 ${
                                pct >= 100 ? 'bg-[#059669]' : 'bg-[#0D0D0D]'
                              }`}
                              style={{ transform: `scaleX(${Math.max(0.02, Math.min(1, pct / 100))})` }}
                            />
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div className="h-1.5 w-full rounded-full bg-[#F4F4F5] overflow-hidden">
                        <div
                          className="h-full rounded-full bg-[#0D0D0D] origin-left transition-transform duration-150"
                          style={{ transform: `scaleX(${Math.max(0.06, Math.min(1, task.progress / 100))})` }}
                        />
                      </div>
                    )
                  )}

                  <div className="flex items-center justify-between gap-2 text-[11.5px]">
                    <span
                      className={`truncate ${
                        task.status === 'error'
                          ? 'text-[#E11D48]'
                          : task.status === 'completed'
                            ? 'text-[#059669]'
                            : 'text-[#52525B]'
                      }`}
                      title={task.error || task.message}
                    >
                      {task.error || task.message}
                    </span>
                    {task.totalBytes > 0 && (
                      <span className="font-mono-data text-[#9CA3AF] shrink-0">
                        {formatBytes(task.downloadedBytes)} / {formatBytes(task.totalBytes)}
                      </span>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </aside>
    </div>
  );
};
