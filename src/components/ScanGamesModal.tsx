import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  CheckSquare,
  HardDrive,
  Loader2,
  Radar,
  RefreshCw,
  Search,
  Square,
  X,
} from 'lucide-react';
import type { DetectedGameItem } from '@shared/types';
import { ENGINE_PRESETS } from '@shared/types';
import { formatBytes } from '@shared/conflicts';
import { starApi } from '@/lib/api';
import { resolvePosterUrl } from '@/lib/posters';

interface ScanGamesModalProps {
  onClose: () => void;
  onImported: (count: number, firstGameId?: string) => Promise<void>;
}

const STORE_LABELS: Record<DetectedGameItem['storeSource'], string> = {
  steam: 'Steam',
  epic: 'Epic Games',
  xbox: 'Xbox / PCGP',
  gog: 'GOG Galaxy',
  manual: '本地目录',
};

export const ScanGamesModal: React.FC<ScanGamesModalProps> = ({ onClose, onImported }) => {
  const [scanning, setScanning] = useState(true);
  const [importing, setImporting] = useState(false);
  const [games, setGames] = useState<DetectedGameItem[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState('');
  const [error, setError] = useState<string | null>(null);

  const runScan = useCallback(async () => {
    setScanning(true);
    setError(null);
    try {
      const found = await starApi.scanInstalledGames();
      setGames(found);
      const initial = new Set(found.filter((g) => !g.alreadyAdded).map((g) => g.id));
      setSelectedIds(initial);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setScanning(false);
    }
  }, []);

  useEffect(() => {
    runScan();
  }, [runScan]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return games;
    return games.filter(
      (g) =>
        g.name.toLowerCase().includes(q) ||
        g.installPath.toLowerCase().includes(q) ||
        g.storeSource.toLowerCase().includes(q)
    );
  }, [games, search]);

  const toggleOne = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleAllFiltered = () => {
    const allSelected =
      filtered.length > 0 && filtered.every((g) => selectedIds.has(g.id));
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allSelected) {
        for (const g of filtered) next.delete(g.id);
      } else {
        for (const g of filtered) next.add(g.id);
      }
      return next;
    });
  };

  const handleImport = async () => {
    const chosen = games.filter((g) => selectedIds.has(g.id));
    if (chosen.length === 0) return;
    setImporting(true);
    try {
      const imported = await starApi.importDetectedGames(chosen);
      await onImported(imported.length, imported[0]?.id);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setImporting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/30 backdrop-blur-[3px] flex items-center justify-center p-4 animate-fade-in"
      onClick={onClose}
    >
      <div
        className="animate-panel-pop w-full max-w-[780px] max-h-[86vh] rounded-3xl bg-white border border-[#EAECEF] shadow-[0_24px_64px_-16px_rgba(15,23,42,0.22)] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-6 py-4 border-b border-[#EAECEF] flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-2xl bg-[#0D0D0D] text-white flex items-center justify-center">
              <Radar className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-[16px] font-bold text-[#0D0D0D]">自动扫描本机已安装游戏</h2>
              <p className="text-[12px] text-[#71717A]">
                自动扫描 Steam（含全部库盘符）、Epic Games、Xbox / PCGP 与 GOG，并匹配官方原版海报与引擎目录
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="关闭扫描弹窗"
            className="p-1.5 rounded-full text-[#71717A] hover:text-[#0D0D0D] hover:bg-[#F4F4F5] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-6 py-3 border-b border-[#EAECEF] flex items-center justify-between gap-3 flex-wrap bg-[#FAFAFB]">
          <div className="relative flex-1 min-w-[200px] max-w-[320px]">
            <Search className="w-4 h-4 text-[#9CA3AF] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="筛选扫描到的游戏..."
              className="w-full h-8 pl-9 pr-3 rounded-full bg-white border border-[#E4E4E7] focus:border-[#0D0D0D]/40 text-[12.5px] text-[#0D0D0D] placeholder:text-[#9CA3AF]"
            />
          </div>

          <div className="flex items-center gap-2">
            {!scanning && games.length > 0 && (
              <button
                type="button"
                onClick={toggleAllFiltered}
                className="btn-tactile h-8 px-3 rounded-full bg-white hover:bg-[#F4F4F5] border border-[#E4E4E7] text-[12px] font-medium text-[#18181B] flex items-center gap-1.5 cursor-pointer"
              >
                {filtered.length > 0 && filtered.every((g) => selectedIds.has(g.id)) ? (
                  <CheckSquare className="w-3.5 h-3.5 text-[#0D0D0D]" />
                ) : (
                  <Square className="w-3.5 h-3.5 text-[#71717A]" />
                )}
                <span>全选 ({filtered.length})</span>
              </button>
            )}

            <button
              type="button"
              onClick={runScan}
              disabled={scanning}
              className="btn-tactile h-8 px-3 rounded-full bg-white hover:bg-[#F4F4F5] border border-[#E4E4E7] text-[12px] font-medium text-[#18181B] flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${scanning ? 'animate-spin' : ''}`} />
              <span>重新扫描</span>
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-4 bg-white">
          {scanning ? (
            <div className="py-16 flex flex-col items-center justify-center gap-3 text-[#71717A]">
              <Loader2 className="w-7 h-7 text-[#0D0D0D] animate-spin" />
              <div className="text-[13.5px] font-medium">正在读取本机注册表与游戏库目录...</div>
            </div>
          ) : error ? (
            <div className="py-10 text-center text-[13px] text-[#E11D48]">{error}</div>
          ) : filtered.length === 0 ? (
            <div className="py-14 text-center space-y-2">
              <HardDrive className="w-8 h-8 text-[#9CA3AF] mx-auto" />
              <div className="text-[14px] font-semibold text-[#0D0D0D]">
                {games.length === 0 ? '未检测到 Steam / Epic / Xbox / GOG 已安装游戏' : '没有匹配的筛选结果'}
              </div>
              <p className="text-[12.5px] text-[#71717A]">
                如果你将游戏安装在自定义文件夹，可在主界面点击「+ 添加」手动指定目录并自动匹配官方海报。
              </p>
            </div>
          ) : (
            <div className="space-y-2">
              {filtered.map((item) => {
                const checked = selectedIds.has(item.id);
                const engineLabel = ENGINE_PRESETS[item.engine]?.label ?? '通用';
                return (
                  <div
                    key={item.id}
                    onClick={() => toggleOne(item.id)}
                    className={`rounded-2xl p-2.5 border flex items-center gap-3.5 cursor-pointer transition-all ${
                      checked
                        ? 'bg-[#FAFAFB] border-[#0D0D0D]/40 shadow-xs'
                        : 'bg-white border-[#EAECEF] hover:bg-[#FAFAFB] hover:border-[#D4D7DD]'
                    }`}
                  >
                    <div
                      className={`w-5 h-5 rounded-md border flex items-center justify-center shrink-0 transition-colors ${
                        checked
                          ? 'bg-[#0D0D0D] border-[#0D0D0D] text-white'
                          : 'border-[#D4D4D8] bg-white'
                      }`}
                    >
                      {checked && <Check className="w-3.5 h-3.5 stroke-[3]" />}
                    </div>

                    <div className="w-[104px] h-[48px] rounded-xl overflow-hidden shrink-0 bg-[#E5E7EB] border border-black/[0.06]">
                      <img
                        src={resolvePosterUrl(item.thumbImage || item.coverImage, item.steamAppId, 'header')}
                        alt={item.name}
                        loading="lazy"
                        onError={(e) => {
                          const img = e.currentTarget;
                          if (!img.dataset.fallback) {
                            img.dataset.fallback = '1';
                            img.src = './covers/star-voyager.jpg';
                          }
                        }}
                        className="w-full h-full object-cover"
                      />
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-[14px] font-bold text-[#0D0D0D] truncate">
                          {item.name}
                        </span>
                        <span className="text-[10.5px] px-2 py-0.5 rounded-full bg-[#F4F4F5] text-[#52525B] font-medium">
                          {STORE_LABELS[item.storeSource]}
                        </span>
                        <span className="text-[10.5px] px-2 py-0.5 rounded-full bg-[#EFF6FF] text-[#1D4ED8] font-medium">
                          {engineLabel}
                        </span>
                        {item.alreadyAdded && (
                          <span className="text-[10.5px] px-2 py-0.5 rounded-full bg-[#ECFDF5] text-[#047857] font-medium">
                            已在游戏库
                          </span>
                        )}
                      </div>
                      <div className="mt-1 flex items-center gap-2 text-[11.5px] text-[#71717A] font-mono-data truncate">
                        <span className="truncate" title={item.installPath}>
                          {item.installPath}
                        </span>
                        {item.sizeBytes ? (
                          <span className="shrink-0 text-[#52525B]">
                            · {formatBytes(item.sizeBytes)}
                          </span>
                        ) : null}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="px-6 py-4 border-t border-[#EAECEF] flex items-center justify-between gap-3 bg-[#FAFAFB]">
          <span className="text-[12.5px] text-[#71717A] tabular-nums">
            共发现 {games.length} 款本机游戏 · 已选中 {selectedIds.size} 款
          </span>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="btn-tactile h-9 px-4 rounded-full bg-white hover:bg-[#F4F4F5] border border-[#E4E4E7] text-[13px] font-medium text-[#52525B] cursor-pointer"
            >
              取消
            </button>
            <button
              type="button"
              disabled={importing || selectedIds.size === 0}
              onClick={handleImport}
              className="btn-tactile h-9 px-5 rounded-full bg-[#0D0D0D] hover:bg-[#27272A] text-white font-semibold text-[13px] flex items-center gap-1.5 cursor-pointer disabled:opacity-45"
            >
              {importing && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>
                {importing ? '正在导入...' : `导入选中的 ${selectedIds.size} 款游戏`}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
