import React, { useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  KeyRound,
  Loader2,
  Pause,
  RotateCcw,
  X,
  XCircle,
  Zap,
} from 'lucide-react';
import { toast } from 'sonner';
import type { DownloadTask } from '@shared/types';
import { formatBytes } from '@shared/conflicts';
import { starApi } from '@/lib/api';

interface DownloadsDrawerProps {
  open: boolean;
  tasks: DownloadTask[];
  onClose: () => void;
  onClearTasks?: (scope: 'error' | 'finished' | 'all', taskIds?: string[]) => void;
  onGoSettings?: () => void;
  onOpenExternal?: (url: string) => void;
  onOpenNexusWindow?: (url: string, modTitle?: string) => void;
}

function formatSpeed(bps?: number): string {
  if (!bps || bps <= 0) return '';
  if (bps >= 1024 * 1024) {
    return `${(bps / (1024 * 1024)).toFixed(2)} MB/s`;
  }
  return `${Math.round(bps / 1024)} KB/s`;
}

export const DownloadsDrawer: React.FC<DownloadsDrawerProps> = ({
  open,
  tasks,
  onClose,
  onClearTasks,
  onGoSettings,
  onOpenExternal,
  onOpenNexusWindow,
}) => {
  const [busyIds, setBusyIds] = useState<Record<string, boolean>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);

  if (!open) return null;

  const failedCount = tasks.filter((t) => t.status === 'error').length;
  const completedCount = tasks.filter((t) => t.status === 'completed').length;

  const handlePause = async (taskId: string) => {
    setBusyIds((prev) => ({ ...prev, [taskId]: true }));
    try {
      await starApi.cancelDownloadTask(taskId);
    } finally {
      setBusyIds((prev) => ({ ...prev, [taskId]: false }));
    }
  };

  const handleResumeRetry = async (task: DownloadTask) => {
    setBusyIds((prev) => ({ ...prev, [task.id]: true }));
    try {
      await starApi.retryDownloadTask(task.id);
      toast.success(`已重新完成安装：${task.modName}`);
    } catch (err) {
      const msg = (err instanceof Error ? err.message : String(err))
        .replace(/^Error invoking remote method '[^']+':\s*/i, '')
        .replace(/^Error:\s*/i, '')
        .replace(/^NEXUS_FREE_USE_NXM:\s*/i, '')
        .trim();
      toast.error(`续传重试失败：${task.modName}`, {
        description: msg,
        duration: 9000,
      });
    } finally {
      setBusyIds((prev) => ({ ...prev, [task.id]: false }));
    }
  };

  const handleCopyError = async (task: DownloadTask) => {
    const text = `[Star_Modmanager 下载报错]\nMod: ${task.modName} v${task.version} (${task.source})\n错误: ${task.error || task.message || '未知错误'}${task.errorHint ? `\n建议: ${task.errorHint}` : ''}`;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(task.id);
      setTimeout(() => setCopiedId((cur) => (cur === task.id ? null : cur)), 2000);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/25 backdrop-blur-[2px] flex justify-end animate-fade-in"
      onClick={onClose}
    >
      <aside
        className="animate-drawer-in w-[440px] max-w-full h-full bg-white border-l border-[#EAECEF] shadow-[-12px_0_40px_-16px_rgba(15,23,42,0.16)] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-[#EAECEF] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Download className="w-4 h-4 text-[#0D0D0D]" />
            <h2 className="text-[15px] font-bold text-[#0D0D0D]">下载与多线程安装队列</h2>
          </div>
          <div className="flex items-center gap-1.5">
            {onClearTasks && failedCount > 0 && (
              <button
                type="button"
                onClick={() => onClearTasks('error')}
                className="btn-tactile h-7 px-2.5 rounded-full bg-[#FFF1F2] hover:bg-[#FFE4E6] border border-[#FECDD3] text-[#E11D48] text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
              >
                <X className="w-3 h-3" />
                <span className="tabular-nums">清空失败 {failedCount}</span>
              </button>
            )}
            {onClearTasks && completedCount > 0 && (
              <button
                type="button"
                onClick={() => onClearTasks('finished')}
                className="btn-tactile h-7 px-2.5 rounded-full bg-white hover:bg-[#F4F4F5] border border-[#E4E4E7] text-[#52525B] text-[11px] font-medium flex items-center gap-1 cursor-pointer"
              >
                <Check className="w-3 h-3" />
                <span className="tabular-nums">清空已完成 {completedCount}</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭下载队列"
              className="p-1.5 rounded-full text-[#71717A] hover:text-[#0D0D0D] hover:bg-[#F4F4F5] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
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
                  className={`rounded-2xl bg-white border p-3.5 space-y-2.5 ${
                    task.status === 'error'
                      ? 'border-[#FECDD3]'
                      : task.status === 'waiting-browser'
                        ? 'border-[#FDE68A]'
                        : 'border-[#EAECEF]'
                  }`}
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
                      {active && <Loader2 className="w-4 h-4 text-[#2563EB] animate-spin shrink-0" />}
                      {task.status === 'completed' && (
                        <CheckCircle2 className="w-4 h-4 text-[#059669] shrink-0" />
                      )}
                      {task.status === 'waiting-browser' && (
                        <AlertTriangle className="w-4 h-4 text-[#D97706] shrink-0" />
                      )}
                      {task.status === 'error' && (
                        <XCircle className="w-4 h-4 text-[#E11D48] shrink-0" />
                      )}
                      {(task.status === 'error' || task.status === 'completed') && onClearTasks && (
                        <button
                          type="button"
                          onClick={() => onClearTasks('all', [task.id])}
                          title="从队列中移除该任务"
                          aria-label="从队列中移除该任务"
                          className="h-6 w-6 rounded-full text-[#A1A1AA] hover:text-[#E11D48] hover:bg-[#FFF1F2] flex items-center justify-center cursor-pointer"
                        >
                          <X className="w-3 h-3" />
                        </button>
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
                  {active &&
                    (hasChunks && task.chunkBitmap ? (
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
                              style={{
                                transform: `scaleX(${Math.max(0.02, Math.min(1, pct / 100))})`,
                              }}
                            />
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div className="h-1.5 w-full rounded-full bg-[#F4F4F5] overflow-hidden">
                        <div
                          className="h-full rounded-full bg-[#0D0D0D] origin-left transition-transform duration-150"
                          style={{
                            transform: `scaleX(${Math.max(0.06, Math.min(1, task.progress / 100))})`,
                          }}
                        />
                      </div>
                    ))}

                  {/* Amber warning notice card when waiting for browser Slow Download click */}
                  {task.status === 'waiting-browser' ? (
                    <div className="rounded-xl bg-[#FFFBEB] border border-[#FDE68A] p-3 space-y-2">
                      <div className="flex items-start gap-2 text-[12px] text-[#92400E] font-semibold leading-snug break-words">
                        <AlertTriangle className="w-3.5 h-3.5 text-[#D97706] shrink-0 mt-0.5" />
                        <span className="break-words">
                          {task.message || '请在浏览器官方下载页点击 “Slow Download”'}
                        </span>
                      </div>
                      {task.errorHint && (
                        <p className="text-[11.5px] text-[#B45309] leading-relaxed break-words">
                          {task.errorHint}
                        </p>
                      )}
                      {task.fallbackUrl && (
                        <div className="flex items-center gap-1.5 flex-wrap pt-0.5">
                          <button
                            type="button"
                            onClick={() =>
                              onOpenNexusWindow
                                ? onOpenNexusWindow(task.fallbackUrl!, task.modName)
                                : onOpenExternal?.(task.fallbackUrl!)
                            }
                            className="btn-tactile h-7 px-3 rounded-full bg-[#D97706] hover:bg-[#B45309] text-white text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
                          >
                            <ExternalLink className="w-3 h-3" />
                            <span>重新打开下载页</span>
                          </button>
                        </div>
                      )}
                    </div>
                  ) : task.status === 'error' ? (
                    <div className="rounded-xl bg-[#FFF1F2] border border-[#FECDD3] p-3 space-y-2">
                      <div className="flex items-start gap-2 text-[12px] text-[#9F1239] font-semibold leading-snug break-words">
                        <AlertTriangle className="w-3.5 h-3.5 text-[#E11D48] shrink-0 mt-0.5" />
                        <span className="break-words">{task.error || task.message}</span>
                      </div>
                      {task.errorHint && (
                        <p className="text-[11.5px] text-[#881337]/90 leading-relaxed break-words">
                          {task.errorHint}
                        </p>
                      )}
                      <div className="flex items-center gap-1.5 flex-wrap pt-0.5">
                        {task.errorKind === 'missing-nexus-key' ? (
                          <>
                            {onOpenExternal && (
                              <button
                                type="button"
                                onClick={() =>
                                  onOpenExternal('https://next.nexusmods.com/settings/api-keys')
                                }
                                className="btn-tactile h-7 px-3 rounded-full bg-[#0D0D0D] hover:bg-[#27272A] text-white text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
                              >
                                <ExternalLink className="w-3 h-3" />
                                <span>申请 Personal API Key</span>
                              </button>
                            )}
                            {onGoSettings && (
                              <button
                                type="button"
                                onClick={onGoSettings}
                                className="btn-tactile h-7 px-2.5 rounded-full bg-white hover:bg-[#FFE4E6] border border-[#FECDD3] text-[#9F1239] text-[11px] font-medium flex items-center gap-1 cursor-pointer"
                              >
                                <KeyRound className="w-3 h-3" />
                                <span>前往设置填写</span>
                              </button>
                            )}
                          </>
                        ) : task.errorKind === 'nexus-free-nxm' && task.fallbackUrl ? (
                          <button
                            type="button"
                            onClick={() =>
                              onOpenNexusWindow
                                ? onOpenNexusWindow(task.fallbackUrl!, task.modName)
                                : onOpenExternal?.(task.fallbackUrl!)
                            }
                            className="btn-tactile h-7 px-3 rounded-full bg-[#0D0D0D] hover:bg-[#27272A] text-white text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
                          >
                            <ExternalLink className="w-3 h-3" />
                            <span>在浏览器打开 Nexus 下载页</span>
                          </button>
                        ) : (
                          <>
                            {task.fallbackUrl && onOpenExternal && (
                              <button
                                type="button"
                                onClick={() => onOpenExternal(task.fallbackUrl!)}
                                className="btn-tactile h-7 px-3 rounded-full bg-[#0D0D0D] hover:bg-[#27272A] text-white text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
                              >
                                <ExternalLink className="w-3 h-3" />
                                <span>打开 Nexus 文件页</span>
                              </button>
                            )}
                            {task.canRetry && (
                              <button
                                type="button"
                                onClick={() => handleResumeRetry(task)}
                                disabled={isBusy}
                                className="btn-tactile h-7 px-3 rounded-full bg-[#0D0D0D] hover:bg-[#27272A] text-white text-[11px] font-semibold flex items-center gap-1 cursor-pointer disabled:opacity-50"
                              >
                                <RotateCcw className="w-3 h-3" />
                                <span>继续续传</span>
                              </button>
                            )}
                          </>
                        )}
                        {task.errorKind !== 'missing-nexus-key' && onGoSettings && (
                          <button
                            type="button"
                            onClick={onGoSettings}
                            className="btn-tactile h-7 px-2.5 rounded-full bg-white hover:bg-[#FFE4E6] border border-[#FECDD3] text-[#9F1239] text-[11px] font-medium flex items-center gap-1 cursor-pointer"
                          >
                            <Zap className="w-3 h-3" />
                            <span>网络加速设置</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleCopyError(task)}
                          className="btn-tactile h-7 px-2.5 rounded-full bg-white hover:bg-[#FFE4E6] border border-[#FECDD3] text-[#9F1239] text-[11px] font-medium flex items-center gap-1 cursor-pointer"
                        >
                          {copiedId === task.id ? (
                            <Check className="w-3 h-3 text-[#059669]" />
                          ) : (
                            <Copy className="w-3 h-3" />
                          )}
                          <span>{copiedId === task.id ? '已复制' : '复制报错'}</span>
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-center justify-between gap-2 text-[11.5px]">
                      <span
                        className={`truncate ${
                          task.status === 'completed' ? 'text-[#059669]' : 'text-[#52525B]'
                        }`}
                        title={task.message}
                      >
                        {task.message}
                      </span>
                      {task.totalBytes > 0 && (
                        <span className="font-mono-data text-[#9CA3AF] shrink-0">
                          {formatBytes(task.downloadedBytes)} / {formatBytes(task.totalBytes)}
                        </span>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </aside>
    </div>
  );
};
