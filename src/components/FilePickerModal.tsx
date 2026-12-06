import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowUp,
  Check,
  ChevronRight,
  Cpu,
  FileArchive,
  FileCode,
  FileText,
  Folder,
  FolderOpen,
  Gamepad2,
  HardDrive,
  Home,
  Loader2,
  Monitor,
  Search,
  X,
} from 'lucide-react';
import type { FsBrowseEntry, FsBrowseResult } from '@shared/types';
import { formatBytes } from '@shared/conflicts';
import { starApi } from '@/lib/api';
import { subscribeInAppPicker, type InAppPickerRequest } from '@/lib/pickerBridge';

function splitPathBreadcrumbs(currentPath: string): Array<{ label: string; path: string }> {
  if (!currentPath || currentPath === '__DRIVES__') return [];
  const normalized = currentPath.replace(/\//g, '\\').replace(/\\+$/, '');
  const parts = normalized.split('\\').filter(Boolean);
  const crumbs: Array<{ label: string; path: string }> = [];
  let acc = '';
  parts.forEach((part, idx) => {
    if (idx === 0 && /^[a-zA-Z]:$/.test(part)) {
      acc = `${part}\\`;
      crumbs.push({ label: part, path: acc });
    } else {
      acc = acc.endsWith('\\') ? `${acc}${part}` : `${acc}\\${part}`;
      crumbs.push({ label: part, path: acc });
    }
  });
  return crumbs;
}

export const FilePickerModal: React.FC = () => {
  const [req, setReq] = useState<InAppPickerRequest | null>(null);
  const [listing, setListing] = useState<FsBrowseResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [pathInput, setPathInput] = useState('');
  const [editingPath, setEditingPath] = useState(false);
  const [filterText, setFilterText] = useState('');
  const [selectedPaths, setSelectedPaths] = useState<string[]>([]);

  useEffect(() => {
    return subscribeInAppPicker((next) => {
      setReq(next);
      setSelectedPaths([]);
      setFilterText('');
      setEditingPath(false);
    });
  }, []);

  const loadDirectory = useCallback(
    async (targetPath?: string) => {
      if (!req) return;
      setLoading(true);
      try {
        const res = await starApi.browseLocalFs(
          targetPath,
          req.mode === 'directory' ? ['exe'] : req.extensions
        );
        setListing(res);
        setPathInput(res.currentPath === '__DRIVES__' ? '' : res.currentPath);
        setSelectedPaths([]);
        setFilterText('');
      } finally {
        setLoading(false);
      }
    },
    [req]
  );

  useEffect(() => {
    if (req) {
      loadDirectory(req.initialPath);
    } else {
      setListing(null);
    }
  }, [req, loadDirectory]);

  useEffect(() => {
    if (!req) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        req.resolve(null);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [req]);

  const visibleEntries = useMemo(() => {
    if (!listing) return [];
    const q = filterText.trim().toLowerCase();
    return listing.entries.filter((entry) => {
      if (req?.mode === 'directory' && !entry.isDirectory) return false;
      if (!q) return true;
      return entry.name.toLowerCase().includes(q);
    });
  }, [listing, filterText, req?.mode]);

  if (!req) return null;

  const isDrivesRoot = listing?.currentPath === '__DRIVES__';
  const breadcrumbs = splitPathBreadcrumbs(listing?.currentPath ?? '');

  const handleEntryClick = (entry: FsBrowseEntry) => {
    if (req.mode === 'directory') {
      if (entry.isDirectory) {
        setSelectedPaths([entry.path]);
      }
      return;
    }

    if (entry.isDirectory) {
      setSelectedPaths([]);
      return;
    }

    if (req.multi) {
      setSelectedPaths((prev) =>
        prev.includes(entry.path) ? prev.filter((p) => p !== entry.path) : [...prev, entry.path]
      );
    } else {
      setSelectedPaths([entry.path]);
    }
  };

  const handleEntryDoubleClick = (entry: FsBrowseEntry) => {
    if (entry.isDirectory) {
      loadDirectory(entry.path);
    } else if (req.mode === 'file') {
      req.resolve([entry.path]);
    }
  };

  const handleConfirm = () => {
    if (req.mode === 'directory') {
      if (selectedPaths[0]) {
        req.resolve([selectedPaths[0]]);
        return;
      }
      if (listing && listing.currentPath && listing.currentPath !== '__DRIVES__') {
        req.resolve([listing.currentPath]);
      }
      return;
    }

    if (selectedPaths.length > 0) {
      req.resolve(selectedPaths);
    }
  };

  const canConfirm =
    req.mode === 'directory'
      ? Boolean(selectedPaths[0] || (listing && listing.currentPath !== '__DRIVES__'))
      : selectedPaths.length > 0;

  const confirmLabel =
    req.mode === 'directory'
      ? selectedPaths[0]
        ? `选择「${selectedPaths[0].replace(/\\+$/, '').split('\\').pop()}」`
        : '选择当前文件夹'
      : selectedPaths.length > 1
        ? `选择 ${selectedPaths.length} 个文件`
        : '选择此文件';

  const renderFileIcon = (entry: FsBrowseEntry) => {
    if (entry.isDirectory) {
      return isDrivesRoot ? (
        <HardDrive className="w-4 h-4 text-[#52525B] shrink-0" />
      ) : (
        <Folder className="w-4 h-4 text-[#D97706] fill-[#FEF3C7] shrink-0" />
      );
    }
    if (entry.ext === 'exe' || entry.ext === 'bat' || entry.ext === 'cmd') {
      return <FileCode className="w-4 h-4 text-[#2563EB] shrink-0" />;
    }
    if (entry.ext === 'zip' || entry.ext === '7z' || entry.ext === 'rar' || entry.ext === 'pak') {
      return <FileArchive className="w-4 h-4 text-[#059669] shrink-0" />;
    }
    return <FileText className="w-4 h-4 text-[#71717A] shrink-0" />;
  };

  return (
    <div
      className="fixed inset-0 z-[70] bg-black/35 backdrop-blur-[3px] flex items-center justify-center p-4 animate-fade-in"
      onClick={() => req.resolve(null)}
    >
      <div
        className="animate-panel-pop w-full max-w-[820px] h-[580px] max-h-[88vh] rounded-3xl bg-white border border-[#EAECEF] shadow-[0_28px_72px_-16px_rgba(15,23,42,0.28)] flex flex-col overflow-hidden select-none"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-[#EAECEF] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-[#F4F4F5] text-[#0D0D0D] flex items-center justify-center shrink-0">
              {req.mode === 'directory' ? (
                <FolderOpen className="w-4 h-4" />
              ) : (
                <FileCode className="w-4 h-4" />
              )}
            </div>
            <div className="min-w-0">
              <h3 className="text-[14.5px] font-bold text-[#0D0D0D] truncate">{req.title}</h3>
              <p className="text-[11.5px] text-[#71717A] truncate">
                {req.mode === 'directory'
                  ? '双击文件夹进入，单击选中或直接点右下角“选择当前文件夹”'
                  : '双击文件夹进入，单击或双击目标文件确认选择'}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => req.resolve(null)}
            aria-label="关闭文件选择器"
            className="p-1.5 rounded-full text-[#71717A] hover:text-[#0D0D0D] hover:bg-[#F4F4F5] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Navigation & Breadcrumbs Bar */}
        <div className="px-4 py-2.5 border-b border-[#EAECEF] bg-[#FAFAFB] flex items-center gap-2">
          <button
            type="button"
            disabled={!listing?.parentPath}
            onClick={() => listing?.parentPath && loadDirectory(listing.parentPath)}
            title="返回上级目录"
            className="btn-tactile h-8 w-8 rounded-full bg-white hover:bg-[#F4F4F5] border border-[#E4E4E7] text-[#3F3F46] flex items-center justify-center shrink-0 cursor-pointer disabled:opacity-35"
          >
            <ArrowUp className="w-3.5 h-3.5" />
          </button>

          {editingPath ? (
            <form
              className="flex-1 flex items-center gap-1.5"
              onSubmit={(e) => {
                e.preventDefault();
                setEditingPath(false);
                if (pathInput.trim()) loadDirectory(pathInput.trim());
              }}
            >
              <input
                type="text"
                autoFocus
                value={pathInput}
                onChange={(e) => setPathInput(e.target.value)}
                onBlur={() => setEditingPath(false)}
                placeholder="输入或粘贴本地路径，按回车跳转..."
                className="flex-1 h-8 px-3 rounded-full bg-white border border-[#0D0D0D]/40 font-mono-data text-[12px] text-[#0D0D0D]"
              />
            </form>
          ) : (
            <div
              onClick={() => setEditingPath(true)}
              title="点击可直接输入或粘贴路径"
              className="flex-1 h-8 px-3 rounded-full bg-white border border-[#E4E4E7] hover:border-[#D4D7DD] flex items-center gap-1 overflow-x-auto cursor-text text-[12px]"
            >
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  loadDirectory('__DRIVES__');
                }}
                className="text-[#52525B] hover:text-[#0D0D0D] font-medium shrink-0 cursor-pointer"
              >
                此电脑
              </button>
              {breadcrumbs.map((crumb) => (
                <React.Fragment key={crumb.path}>
                  <ChevronRight className="w-3 h-3 text-[#A1A1AA] shrink-0" />
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      loadDirectory(crumb.path);
                    }}
                    className="text-[#18181B] hover:text-[#0D0D0D] hover:underline font-mono-data shrink-0 cursor-pointer"
                  >
                    {crumb.label}
                  </button>
                </React.Fragment>
              ))}
            </div>
          )}

          <div className="relative w-[176px] shrink-0">
            <Search className="w-3.5 h-3.5 text-[#9CA3AF] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
              placeholder="筛选名称..."
              className="w-full h-8 pl-8 pr-3 rounded-full bg-white border border-[#E4E4E7] focus:border-[#0D0D0D]/40 text-[12px] text-[#0D0D0D] placeholder:text-[#9CA3AF]"
            />
          </div>
        </div>

        {/* Body: Quick Access Sidebar + Directory Entries */}
        <div className="flex-1 flex min-h-0 overflow-hidden">
          <aside className="w-[196px] shrink-0 bg-[#FAFAFB] border-r border-[#EAECEF] p-2.5 overflow-y-auto space-y-1">
            <button
              type="button"
              onClick={() => loadDirectory('__DRIVES__')}
              className={`w-full px-2.5 py-2 rounded-xl text-left text-[12px] font-medium flex items-center gap-2 cursor-pointer transition-colors ${
                isDrivesRoot
                  ? 'bg-white text-[#0D0D0D] font-semibold shadow-xs border border-[#E4E4E7]'
                  : 'text-[#3F3F46] hover:bg-[#ECEEF1]/75 border border-transparent'
              }`}
            >
              <Monitor className="w-3.5 h-3.5 text-[#52525B] shrink-0" />
              <span className="truncate">此电脑（磁盘）</span>
            </button>

            {(listing?.quickAccess ?? []).map((item) => {
              const active =
                listing?.currentPath?.toLowerCase() === item.path.toLowerCase();
              return (
                <button
                  key={item.path}
                  type="button"
                  onClick={() => loadDirectory(item.path)}
                  title={item.path}
                  className={`w-full px-2.5 py-2 rounded-xl text-left text-[12px] font-medium flex items-center gap-2 cursor-pointer transition-colors ${
                    active
                      ? 'bg-white text-[#0D0D0D] font-semibold shadow-xs border border-[#E4E4E7]'
                      : 'text-[#3F3F46] hover:bg-[#ECEEF1]/75 border border-transparent'
                  }`}
                >
                  {item.kind === 'steam' || item.kind === 'games' ? (
                    <Gamepad2 className="w-3.5 h-3.5 text-[#2563EB] shrink-0" />
                  ) : item.kind === 'drive' ? (
                    <HardDrive className="w-3.5 h-3.5 text-[#52525B] shrink-0" />
                  ) : (
                    <Home className="w-3.5 h-3.5 text-[#71717A] shrink-0" />
                  )}
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })}
          </aside>

          <div className="flex-1 flex flex-col min-w-0 bg-white">
            {/* Instant hint when current directory contains game executables */}
            {req.mode === 'directory' && listing && listing.detectedExes.length > 0 && (
              <div className="px-4 py-2 bg-[#ECFDF5] border-b border-[#A7F3D0] flex items-center gap-2 text-[12px] text-[#047857] shrink-0">
                <Cpu className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">
                  此目录内发现启动程序：
                  <span className="font-mono-data font-semibold ml-1">
                    {listing.detectedExes.slice(0, 3).join('、')}
                  </span>
                </span>
              </div>
            )}

            <div className="flex-1 overflow-y-auto p-2.5">
              {loading ? (
                <div className="h-full flex items-center justify-center gap-2 text-[13px] text-[#71717A]">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>正在读取本地目录...</span>
                </div>
              ) : visibleEntries.length === 0 ? (
                <div className="h-full flex flex-col items-center justify-center text-center px-6 text-[13px] text-[#71717A]">
                  <p>
                    {req.mode === 'directory'
                      ? '当前目录没有更多子文件夹'
                      : '当前目录没有匹配后缀的文件'}
                  </p>
                  {req.mode === 'directory' && !isDrivesRoot && (
                    <p className="mt-1 text-[12px] text-[#9CA3AF]">
                      可直接点击右下角「选择当前文件夹」绑定此目录
                    </p>
                  )}
                </div>
              ) : (
                <div className="space-y-0.5">
                  {visibleEntries.map((entry) => {
                    const isSelected = selectedPaths.includes(entry.path);
                    return (
                      <div
                        key={entry.path}
                        onClick={() => handleEntryClick(entry)}
                        onDoubleClick={() => handleEntryDoubleClick(entry)}
                        className={`px-3 py-2 rounded-xl flex items-center justify-between gap-3 cursor-pointer transition-colors ${
                          isSelected
                            ? 'bg-[#0D0D0D] text-white'
                            : 'hover:bg-[#F4F4F5] text-[#18181B]'
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          {renderFileIcon(entry)}
                          <span className="text-[13px] font-medium truncate">
                            {entry.name}
                          </span>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          {!entry.isDirectory && entry.sizeBytes !== undefined && (
                            <span
                              className={`font-mono-data text-[11px] ${
                                isSelected ? 'text-white/75' : 'text-[#9CA3AF]'
                              }`}
                            >
                              {formatBytes(entry.sizeBytes)}
                            </span>
                          )}
                          {entry.isDirectory && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                loadDirectory(entry.path);
                              }}
                              className={`text-[11px] px-2 py-0.5 rounded-full cursor-pointer ${
                                isSelected
                                  ? 'bg-white/20 text-white hover:bg-white/30'
                                  : 'bg-black/[0.04] text-[#52525B] hover:bg-black/[0.08]'
                              }`}
                            >
                              打开
                            </button>
                          )}
                          {isSelected && <Check className="w-3.5 h-3.5 shrink-0" />}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-[#EAECEF] bg-[#FAFAFB] flex items-center justify-between gap-3">
          <div className="text-[11.5px] font-mono-data text-[#71717A] truncate flex-1">
            {selectedPaths[0] || (isDrivesRoot ? '请选择磁盘或文件夹' : listing?.currentPath)}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => req.resolve(null)}
              className="btn-tactile h-9 px-4 rounded-full bg-white hover:bg-[#F4F4F5] border border-[#E4E4E7] text-[12.5px] font-medium text-[#3F3F46] cursor-pointer"
            >
              取消
            </button>
            <button
              type="button"
              disabled={!canConfirm}
              onClick={handleConfirm}
              className="btn-tactile h-9 px-5 rounded-full bg-[#0D0D0D] hover:bg-[#27272A] text-white text-[12.5px] font-semibold cursor-pointer disabled:opacity-40"
            >
              {confirmLabel}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
