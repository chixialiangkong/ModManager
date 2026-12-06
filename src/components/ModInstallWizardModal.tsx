import React, { useEffect, useState } from 'react';
import {
  Check,
  FolderOpen,
  Layers,
  Loader2,
  Play,
  SlidersHorizontal,
  Terminal,
  X,
} from 'lucide-react';
import type { InstallOptionGroup, PendingModInstallPrompt } from '@shared/types';
import { OverlayDialog } from '@/components/OverlayDialog';

interface ModInstallWizardModalProps {
  prompt: PendingModInstallPrompt | null;
  onResolve: (
    pendingId: string,
    decision: { mode: 'apply-options' | 'force-direct'; selectedOptionIds?: string[] }
  ) => Promise<void>;
  onLaunchInstaller: (pendingId: string) => Promise<void>;
  onOpenFolder: (dirPath: string) => void;
  onCancel: (pendingId: string) => Promise<void>;
}

export const ModInstallWizardModal: React.FC<ModInstallWizardModalProps> = ({
  prompt,
  onResolve,
  onLaunchInstaller,
  onOpenFolder,
  onCancel,
}) => {
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!prompt?.groups) {
      setSelectedIds(new Set());
      return;
    }
    const init = new Set<string>();
    for (const g of prompt.groups) {
      for (const opt of g.options) {
        if (opt.defaultSelected) init.add(opt.id);
      }
      if (g.selectType === 'single' && g.options.length > 0 && !g.options.some((o) => init.has(o.id))) {
        init.add(g.options[0].id);
      }
    }
    setSelectedIds(init);
  }, [prompt]);

  if (!prompt) return null;

  const toggleOption = (group: InstallOptionGroup, optionId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (group.selectType === 'single') {
        for (const o of group.options) next.delete(o.id);
        next.add(optionId);
      } else if (group.selectType === 'optional-single') {
        const wasOn = next.has(optionId);
        for (const o of group.options) next.delete(o.id);
        if (!wasOn) next.add(optionId);
      } else {
        if (next.has(optionId)) next.delete(optionId);
        else next.add(optionId);
      }
      return next;
    });
  };

  const selectAllInGroup = (group: InstallOptionGroup) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      const allSelected = group.options.every((o) => next.has(o.id));
      for (const o of group.options) {
        if (allSelected) next.delete(o.id);
        else next.add(o.id);
      }
      return next;
    });
  };

  const handleConfirmOptions = async () => {
    setBusy(true);
    try {
      await onResolve(prompt.pendingId, {
        mode: 'apply-options',
        selectedOptionIds: Array.from(selectedIds),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleForceDirect = async () => {
    setBusy(true);
    try {
      await onResolve(prompt.pendingId, { mode: 'force-direct' });
    } finally {
      setBusy(false);
    }
  };

  const handleLaunch = async () => {
    setBusy(true);
    try {
      await onLaunchInstaller(prompt.pendingId);
    } finally {
      setBusy(false);
    }
  };

  const handleClose = async () => {
    if (busy) return;
    await onCancel(prompt.pendingId);
  };

  const isInstaller = prompt.kind === 'installer';
  const isFomod = prompt.kind === 'fomod';

  return (
    <OverlayDialog titleId="mod-install-wizard-title" onClose={handleClose}>
      <div className="w-full max-w-[660px] bg-white rounded-3xl border border-[#EAECEF] shadow-[0_24px_60px_-16px_rgba(15,23,42,0.22)] overflow-hidden flex flex-col max-h-[84vh]">
        {/* Header */}
        <div className="px-6 py-4 border-b border-[#EAECEF] flex items-start justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <div className="w-10 h-10 rounded-2xl bg-[#0D0D0D] text-white flex items-center justify-center shrink-0 mt-0.5">
              {isInstaller ? (
                <Terminal className="w-5 h-5" />
              ) : isFomod ? (
                <SlidersHorizontal className="w-5 h-5" />
              ) : (
                <Layers className="w-5 h-5" />
              )}
            </div>
            <div className="min-w-0">
              <h2 id="mod-install-wizard-title" className="text-[16px] font-bold text-[#0D0D0D] leading-snug">
                {isInstaller
                  ? '检测到官方独立安装向导'
                  : isFomod
                    ? 'FOMOD 可选配置向导'
                    : '选择 Mod 多版本可选分支'}
              </h2>
              <p className="mt-0.5 text-[12.5px] text-[#71717A] truncate">
                {prompt.modName} · v{prompt.version}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={handleClose}
            disabled={busy}
            aria-label="关闭安装向导"
            className="p-1.5 rounded-full text-[#71717A] hover:text-[#0D0D0D] hover:bg-[#F4F4F5] cursor-pointer disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-4 bg-[#FAFAFB]">
          <p className="text-[13px] text-[#52525B] leading-relaxed">{prompt.summary}</p>

          {isInstaller ? (
            <div className="rounded-2xl bg-white border border-[#EAECEF] p-4 space-y-3">
              <div className="flex items-center justify-between gap-2 text-[12px]">
                <span className="font-semibold text-[#18181B]">已自动识别安装程序</span>
                <span className="px-2 py-0.5 rounded-full bg-[#ECFDF5] text-[#047857] font-semibold text-[11px]">
                  官方原版脚本
                </span>
              </div>
              <div className="rounded-xl bg-[#F4F4F5] px-3.5 py-2.5 font-mono-data text-[12px] text-[#0D0D0D] break-all">
                {prompt.installerPath || prompt.installerName}
              </div>
              <p className="text-[12px] text-[#71717A] leading-relaxed">
                点击下方「立即运行官方安装程序」会在新窗口中运行该脚本或安装向导，按提示走完一次即可。安装完成后，后续下载的所有普通 Mod 都会自动归位并直接生效。
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {(prompt.groups ?? []).map((group) => (
                <div
                  key={group.id}
                  className="rounded-2xl bg-white border border-[#EAECEF] overflow-hidden"
                >
                  <div className="px-4 py-2.5 bg-[#F7F7F8] border-b border-[#EAECEF] flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="text-[13px] font-bold text-[#0D0D0D] truncate">
                        {group.name}
                      </span>
                      <span className="px-2 py-0.5 rounded-full bg-white border border-[#E4E4E7] text-[10.5px] font-semibold text-[#52525B] shrink-0">
                        {group.selectType === 'single'
                          ? '单选必选'
                          : group.selectType === 'optional-single'
                            ? '单选可选'
                            : '可多选'}
                      </span>
                    </div>
                    {group.selectType === 'multi' && group.options.length > 1 && (
                      <button
                        type="button"
                        onClick={() => selectAllInGroup(group)}
                        className="text-[11.5px] font-medium text-[#2563EB] hover:underline cursor-pointer shrink-0"
                      >
                        {group.options.every((o) => selectedIds.has(o.id)) ? '取消全选' : '全选合并'}
                      </button>
                    )}
                  </div>

                  <div className="p-2.5 space-y-1.5">
                    {group.options.map((opt) => {
                      const checked = selectedIds.has(opt.id);
                      const isRadio =
                        group.selectType === 'single' || group.selectType === 'optional-single';
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => toggleOption(group, opt.id)}
                          className={`w-full text-left rounded-xl px-3.5 py-2.5 border flex items-start gap-3 transition-colors cursor-pointer ${
                            checked
                              ? 'bg-[#FAFAFB] border-[#0D0D0D]/40'
                              : 'bg-white border-transparent hover:bg-[#F7F7F8]'
                          }`}
                        >
                          <span
                            className={`mt-0.5 w-4 h-4 shrink-0 flex items-center justify-center border transition-colors ${
                              isRadio ? 'rounded-full' : 'rounded-md'
                            } ${
                              checked
                                ? 'bg-[#0D0D0D] border-[#0D0D0D] text-white'
                                : 'bg-white border-[#D4D4D8]'
                            }`}
                          >
                            {checked && <Check className="w-2.5 h-2.5 stroke-[3]" />}
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-[13px] font-semibold text-[#0D0D0D] truncate">
                                {opt.name}
                              </span>
                              {opt.fileCount > 0 && (
                                <span className="font-mono-data text-[10.5px] text-[#71717A] shrink-0">
                                  {opt.fileCount} 文件
                                </span>
                              )}
                            </div>
                            {opt.description && (
                              <p className="mt-0.5 text-[11.5px] text-[#52525B] leading-relaxed line-clamp-2">
                                {opt.description}
                              </p>
                            )}
                            {opt.sampleFiles.length > 0 && (
                              <div className="mt-1 font-mono-data text-[10.5px] text-[#9CA3AF] truncate">
                                {opt.sampleFiles.join(' · ')}
                              </div>
                            )}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-[#EAECEF] bg-white flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onOpenFolder(prompt.extractedDir)}
              className="btn-tactile h-9 px-3.5 rounded-full bg-white hover:bg-[#F4F4F5] border border-[#E4E4E7] text-[12px] font-medium text-[#52525B] flex items-center gap-1.5 cursor-pointer"
            >
              <FolderOpen className="w-3.5 h-3.5" />
              <span>查看解压目录</span>
            </button>
            {isInstaller && (
              <button
                type="button"
                onClick={handleForceDirect}
                disabled={busy}
                className="btn-tactile h-9 px-3.5 rounded-full bg-white hover:bg-[#F4F4F5] border border-[#E4E4E7] text-[12px] font-medium text-[#52525B] cursor-pointer disabled:opacity-50"
              >
                按普通 Mod 强行入库
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleClose}
              disabled={busy}
              className="btn-tactile h-9 px-4 rounded-full bg-[#F4F4F5] hover:bg-[#E4E4E7] text-[12.5px] font-medium text-[#18181B] cursor-pointer disabled:opacity-50"
            >
              取消
            </button>
            {isInstaller ? (
              <button
                type="button"
                onClick={handleLaunch}
                disabled={busy}
                className="btn-tactile h-9 px-5 rounded-full bg-[#0D0D0D] hover:bg-[#27272A] text-white text-[12.5px] font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {busy ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Play className="w-3.5 h-3.5 fill-current" />
                )}
                <span>立即运行官方安装程序</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={handleConfirmOptions}
                disabled={busy || selectedIds.size === 0}
                className="btn-tactile h-9 px-5 rounded-full bg-[#0D0D0D] hover:bg-[#27272A] text-white text-[12.5px] font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {busy ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Check className="w-3.5 h-3.5" />
                )}
                <span>确认选项并自动安装 ({selectedIds.size})</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </OverlayDialog>
  );
};
