import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowUpCircle,
  CheckCircle2,
  CloudDownload,
  DownloadCloud,
  ExternalLink,
  FileArchive,
  FolderOpen,
  Loader2,
  RefreshCw,
  Rocket,
  ShieldAlert,
  Sparkles,
  XCircle,
} from 'lucide-react';
import { toast } from 'sonner';
import type { AppUpdateInfo, AppUpdateProgress, AppSettings } from '@shared/types';
import { starApi } from '@/lib/api';

interface VersionUpdateCardProps {
  appVersion: string;
  settings: AppSettings;
  onUpdateSettings: (patch: Partial<AppSettings>) => Promise<void>;
  onOpenExternal: (url: string) => void;
}

function formatBytes(bytes?: number): string {
  const n = Number(bytes) || 0;
  if (n <= 0) return '0 B';
  if (n >= 1024 * 1024 * 1024) return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${n} B`;
}

function formatSpeed(bps?: number): string {
  const n = Number(bps) || 0;
  if (n <= 0) return '';
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB/s`;
  return `${Math.round(n / 1024)} KB/s`;
}

const emptyProgress: AppUpdateProgress = {
  phase: 'idle',
  receivedBytes: 0,
  totalBytes: 0,
  percent: 0,
  speedBytesPerSec: 0,
};

export const VersionUpdateCard: React.FC<VersionUpdateCardProps> = ({
  appVersion,
  settings,
  onUpdateSettings,
  onOpenExternal,
}) => {
  const [info, setInfo] = useState<AppUpdateInfo | null>(null);
  const [progress, setProgress] = useState<AppUpdateProgress>(emptyProgress);
  const [checking, setChecking] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [showNotes, setShowNotes] = useState(false);
  const mountedRef = useRef(true);

  const refreshProgress = useCallback(async () => {
    try {
      const p = await starApi.getAppUpdateProgress();
      if (mountedRef.current) setProgress(p);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void refreshProgress();
    const unsub = starApi.onAppUpdateProgress((p) => {
      if (!mountedRef.current) return;
      setProgress(p);
      if (p.phase === 'ready') {
        setDownloading(false);
        toast.success('更新包已下载完成，可点击「立即重新安装」');
      }
      if (p.phase === 'failed') {
        setDownloading(false);
      }
    });
    return () => {
      mountedRef.current = false;
      unsub();
    };
  }, [refreshProgress]);

  const handleCheck = useCallback(
    async (force = true) => {
      setChecking(true);
      try {
        const next = await starApi.checkForAppUpdate(force);
        if (!mountedRef.current) return;
        setInfo(next);
        if (next.error && !next.hasUpdate) {
          toast.error('检查更新失败', { description: next.error, duration: 7000 });
        } else if (next.hasUpdate) {
          toast.success(`发现新版本 v${next.latestVersion}`, {
            description: '可在「版本与热更新」中直接下载并重新安装',
            duration: 6000,
          });
        } else {
          toast.success(`已是最新版本 v${next.currentVersion}`);
        }
      } catch (err) {
        toast.error(`检查更新失败：${err instanceof Error ? err.message : String(err)}`);
      } finally {
        if (mountedRef.current) setChecking(false);
      }
    },
    []
  );

  // 首次进入设置页时自动检查一次（结果有缓存，不会重复打 GitHub API）
  useEffect(() => {
    if (settings.autoCheckAppUpdate === false) return;
    if (info) return;
    const timer = setTimeout(() => {
      void handleCheck(false);
    }, 600);
    return () => clearTimeout(timer);
  }, [handleCheck, info, settings.autoCheckAppUpdate]);

  const handleDownload = async () => {
    setDownloading(true);
    try {
      const next = await starApi.downloadAppUpdate('setup');
      if (mountedRef.current) setProgress(next);
      toast.success('更新包已下载并校验完成');
    } catch (err) {
      toast.error(`更新包下载失败：${err instanceof Error ? err.message : String(err)}`, {
        duration: 8000,
      });
      await refreshProgress();
    } finally {
      if (mountedRef.current) setDownloading(false);
    }
  };

  const handleInstall = async () => {
    setInstalling(true);
    try {
      const res = await starApi.installAppUpdate('setup');
      toast.info(res.message, { duration: 9000 });
      if (res.mode === 'folder' && info?.htmlUrl) {
        // 未能直接拉起安装器时，给出 Release 页面兜底
        onOpenExternal(info.htmlUrl);
      }
    } catch (err) {
      toast.error(`启动安装程序失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (mountedRef.current) setInstalling(false);
    }
  };

  const handleCancelDownload = async () => {
    await starApi.cancelAppUpdateDownload().catch(() => {});
    setDownloading(false);
    await refreshProgress();
  };

  const readyToInstall = progress.phase === 'ready' && Boolean(progress.filePath);
  const percent = progress.phase === 'ready' ? 100 : Math.max(0, Math.min(100, progress.percent));

  return (
    <section className="rounded-3xl bg-[#FAFAFB] border border-[#EAECEF] p-6 space-y-4">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2.5">
          <Rocket className="w-4 h-4 text-[#4338CA]" />
          <h2 className="text-[15.5px] font-bold text-[#0D0D0D]">版本与热更新</h2>
          <span className="px-2 py-0.5 rounded-full bg-white border border-[#E4E4E7] text-[11px] font-mono-data text-[#52525B]">
            v{appVersion}
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => handleCheck(true)}
            disabled={checking || downloading}
            className="btn-tactile h-9 px-4 rounded-full bg-white hover:bg-[#F4F4F5] border border-[#E4E4E7] text-[12.5px] font-semibold text-[#18181B] flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            {checking ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <RefreshCw className="w-3.5 h-3.5" />
            )}
            <span>{checking ? '检查中...' : '检查更新'}</span>
          </button>
          <button
            type="button"
            onClick={() =>
              onOpenExternal(info?.htmlUrl || 'https://github.com/chixialiangkong/ModManager/releases')
            }
            className="btn-tactile h-9 px-3.5 rounded-full bg-white hover:bg-[#F4F4F5] border border-[#E4E4E7] text-[12.5px] font-medium text-[#52525B] flex items-center gap-1.5 cursor-pointer"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            <span>Release 页面</span>
          </button>
        </div>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
        <div className="rounded-2xl bg-white border border-[#EAECEF] px-3.5 py-2.5">
          <div className="text-[11px] text-[#71717A]">当前版本</div>
          <div className="mt-0.5 text-[13.5px] font-bold text-[#0D0D0D] font-mono-data">v{appVersion}</div>
        </div>
        <div className="rounded-2xl bg-white border border-[#EAECEF] px-3.5 py-2.5">
          <div className="text-[11px] text-[#71717A]">最新版本</div>
          <div className="mt-0.5 text-[13.5px] font-bold text-[#0D0D0D] font-mono-data">
            {info ? `v${info.latestVersion || info.currentVersion}` : '—'}
          </div>
        </div>
        <div className="rounded-2xl bg-white border border-[#EAECEF] px-3.5 py-2.5">
          <div className="text-[11px] text-[#71717A]">更新状态</div>
          <div
            className={`mt-0.5 text-[13px] font-semibold ${
              info?.hasUpdate ? 'text-[#4338CA]' : 'text-[#059669]'
            }`}
          >
            {!info ? '尚未检查' : info.hasUpdate ? '可升级' : '已是最新'}
          </div>
        </div>
        <div className="rounded-2xl bg-white border border-[#EAECEF] px-3.5 py-2.5">
          <div className="text-[11px] text-[#71717A]">更新源</div>
          <div className="mt-0.5 text-[12px] font-semibold text-[#0D0D0D] font-mono-data truncate" title={info?.repo}>
            {info?.repo || 'chixialiangkong/ModManager'}
          </div>
        </div>
      </div>

      {info?.error && !info.hasUpdate && (
        <div className="rounded-xl bg-[#FFFBEB] border border-[#FDE68A] px-3.5 py-2.5 text-[12px] text-[#92400E] flex items-start gap-2">
          <ShieldAlert className="w-3.5 h-3.5 text-[#D97706] shrink-0 mt-0.5" />
          <span className="break-words">{info.error}</span>
        </div>
      )}

      {info?.hasUpdate && (
        <div className="rounded-2xl bg-white border border-[#E0E7FF] p-4 space-y-3">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2 text-[13.5px] font-bold text-[#312E81]">
              <Sparkles className="w-4 h-4 text-[#4338CA]" />
              <span>发现新版本 v{info.latestVersion}</span>
              {info.publishedAt && (
                <span className="text-[11px] font-normal text-[#71717A]">
                  {new Date(info.publishedAt).toLocaleDateString('zh-CN')}
                </span>
              )}
            </div>
            <div className="flex items-center gap-1.5">
              {info.setupAsset && (
                <span className="text-[11px] text-[#71717A] font-mono-data">
                  安装包 {formatBytes(info.setupAsset.size)}
                </span>
              )}
              <button
                type="button"
                onClick={() => setShowNotes((v) => !v)}
                className="text-[11.5px] text-[#2563EB] hover:underline font-medium cursor-pointer"
              >
                {showNotes ? '收起更新说明' : '查看更新说明'}
              </button>
            </div>
          </div>

          {showNotes && (
            <pre className="max-h-[200px] overflow-y-auto whitespace-pre-wrap break-words rounded-xl bg-[#FAFAFB] border border-[#EAECEF] p-3 text-[11.5px] leading-relaxed text-[#3F3F46] font-sans">
              {info.releaseNotes || '该版本未附带更新说明。'}
            </pre>
          )}

          {percent > 0 && (
            <div className="space-y-1.5">
              <div className="h-1.5 w-full rounded-full bg-[#EEF2FF] overflow-hidden">
                <div
                  className={`h-full rounded-full origin-left transition-transform duration-150 ${
                    progress.phase === 'ready' ? 'bg-[#059669]' : 'bg-[#4338CA]'
                  }`}
                  style={{ transform: `scaleX(${Math.max(0.01, percent / 100)})` }}
                />
              </div>
              <div className="flex items-center justify-between text-[11px] text-[#71717A] font-mono-data">
                <span className="truncate pr-2">
                  {progress.message || '正在准备更新包…'}
                </span>
                <span className="shrink-0">
                  {percent}%
                  {progress.speedBytesPerSec > 0 ? ` · ${formatSpeed(progress.speedBytesPerSec)}` : ''}
                  {progress.totalBytes > 0
                    ? ` · ${formatBytes(progress.receivedBytes)} / ${formatBytes(progress.totalBytes)}`
                    : ''}
                </span>
              </div>
            </div>
          )}

          <div className="flex items-center gap-1.5 flex-wrap">
            {!readyToInstall && !downloading && (
              <button
                type="button"
                onClick={handleDownload}
                className="btn-tactile h-9 px-4 rounded-full bg-[#0D0D0D] hover:bg-[#27272A] text-white text-[12.5px] font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                <DownloadCloud className="w-4 h-4" />
                <span>下载更新（Setup 安装包）</span>
              </button>
            )}
            {downloading && (
              <>
                <button
                  type="button"
                  disabled
                  className="btn-tactile h-9 px-4 rounded-full bg-[#0D0D0D] text-white text-[12.5px] font-semibold flex items-center gap-1.5 opacity-80 cursor-wait"
                >
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>正在下载更新包…</span>
                </button>
                <button
                  type="button"
                  onClick={handleCancelDownload}
                  className="btn-tactile h-9 px-3.5 rounded-full bg-white hover:bg-[#F4F4F5] border border-[#E4E4E7] text-[12.5px] font-medium text-[#52525B] flex items-center gap-1.5 cursor-pointer"
                >
                  <XCircle className="w-3.5 h-3.5" />
                  <span>取消</span>
                </button>
              </>
            )}
            {readyToInstall && !downloading && (
              <>
                <button
                  type="button"
                  onClick={handleInstall}
                  disabled={installing}
                  className="btn-tactile h-9 px-4 rounded-full bg-[#4338CA] hover:bg-[#3730A3] text-white text-[12.5px] font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                >
                  {installing ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <ArrowUpCircle className="w-4 h-4" />
                  )}
                  <span>{installing ? '正在启动安装程序…' : '立即重新安装'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (progress.filePath) {
                      void starApi.openPath(progress.filePath.replace(/[\\/][^\\/]+$/, ''));
                    }
                  }}
                  className="btn-tactile h-9 px-3.5 rounded-full bg-white hover:bg-[#F4F4F5] border border-[#E4E4E7] text-[12.5px] font-medium text-[#52525B] flex items-center gap-1.5 cursor-pointer"
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  <span>打开安装包位置</span>
                </button>
              </>
            )}
            {info.portableAsset && (
              <button
                type="button"
                onClick={() => onOpenExternal(info.portableAsset!.url)}
                className="btn-tactile h-9 px-3.5 rounded-full bg-white hover:bg-[#F4F4F5] border border-[#E4E4E7] text-[12.5px] font-medium text-[#52525B] flex items-center gap-1.5 cursor-pointer"
              >
                <FileArchive className="w-3.5 h-3.5" />
                <span>下载便携版</span>
              </button>
            )}
          </div>

          <p className="text-[11.5px] text-[#71717A] leading-relaxed">
            点击「立即重新安装」后，安装程序会自动拉起并覆盖安装当前版本，安装向导完成时自动重新启动
            Star_Modmanager；你的游戏库、Mod 暂存仓库与设置都保存在用户数据目录，不会被覆盖。下载会先并发测速
            ghproxy.net / gh-proxy.com 等国内镜像，再断点续传，GitHub 直连不通也能装。
          </p>
        </div>
      )}

      <div className="pt-4 border-t border-[#EAECEF] flex items-center justify-between gap-4 flex-wrap">
        <div>
          <div className="text-[13.5px] font-semibold text-[#0D0D0D] flex items-center gap-1.5">
            <CloudDownload className="w-4 h-4 text-[#4338CA]" />
            <span>启动时自动检查新版本</span>
          </div>
          <p className="mt-1 text-[12px] text-[#71717A]">
            每次启动 8 秒后自动检查一次 GitHub Release，有新版本时在右上角显示「可更新」徽章；只提示，不会自动安装。
          </p>
        </div>
        <button
          type="button"
          onClick={() =>
            onUpdateSettings({ autoCheckAppUpdate: settings.autoCheckAppUpdate === false })
          }
          className={`btn-tactile h-9 px-4 rounded-full text-[12.5px] font-semibold cursor-pointer border ${
            settings.autoCheckAppUpdate !== false
              ? 'bg-[#ECFDF5] border-[#A7F3D0] text-[#047857]'
              : 'bg-white border-[#E4E4E7] text-[#18181B] hover:bg-[#F4F4F5]'
          }`}
        >
          {settings.autoCheckAppUpdate !== false ? '自动检查：开' : '自动检查：关'}
        </button>
      </div>

      {readyToInstall && (
        <div className="text-[11.5px] text-[#059669] flex items-center gap-1.5">
          <CheckCircle2 className="w-3.5 h-3.5" />
          <span className="font-mono-data break-all">{progress.filePath}</span>
        </div>
      )}
    </section>
  );
};
