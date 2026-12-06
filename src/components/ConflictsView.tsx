import React, { useMemo } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Crown,
  FileWarning,
  Rocket,
} from 'lucide-react';
import type { ConflictEntry, GameConfig, InstalledMod } from '@shared/types';

interface ConflictsViewProps {
  game: GameConfig;
  mods: InstalledMod[];
  conflicts: ConflictEntry[];
  onReorderLoadOrder: (orderedModIds: string[]) => void;
  onDeployGame: () => void;
}

export const ConflictsView: React.FC<ConflictsViewProps> = ({
  game,
  mods,
  conflicts,
  onReorderLoadOrder,
  onDeployGame,
}) => {
  const activeProfile =
    game.profiles.find((p) => p.id === game.activeProfileId) ?? game.profiles[0];

  const modMap = useMemo(() => new Map(mods.map((m) => [m.id, m])), [mods]);
  const enabledSet = useMemo(
    () => new Set(activeProfile?.enabledModIds ?? []),
    [activeProfile]
  );

  const orderedIds = useMemo(() => {
    const existing = (activeProfile?.loadOrder ?? []).filter((id) => modMap.has(id));
    for (const m of mods) {
      if (!existing.includes(m.id)) existing.push(m.id);
    }
    return existing;
  }, [activeProfile, mods, modMap]);

  const moveMod = (index: number, delta: number) => {
    const next = [...orderedIds];
    const target = index + delta;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target], next[index]];
    onReorderLoadOrder(next);
  };

  const makeModWin = (modId: string) => {
    const next = orderedIds.filter((id) => id !== modId);
    next.push(modId);
    onReorderLoadOrder(next);
  };

  return (
    <div className="flex-1 overflow-y-auto px-7 py-5 bg-white">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Left: Load Order Priority List */}
        <div className="lg:col-span-5 rounded-3xl bg-[#FAFAFB] border border-[#EAECEF] overflow-hidden">
          <div className="px-5 py-4 border-b border-[#EAECEF]">
            <h2 className="text-[15px] font-bold text-[#0D0D0D]">加载顺序与覆盖优先级</h2>
            <p className="mt-1 text-[12px] text-[#71717A]">
              列表由上至下依次部署，越靠底部的 Mod 优先级越高（冲突时覆盖上方文件）。
            </p>
          </div>

          {orderedIds.length === 0 ? (
            <div className="p-8 text-center text-[13px] text-[#71717A]">
              当前游戏暂无已安装 Mod
            </div>
          ) : (
            <div className="p-3 space-y-1.5">
              {orderedIds.map((id, idx) => {
                const mod = modMap.get(id);
                if (!mod) return null;
                const enabled = enabledSet.has(id);
                const touchesConflict = conflicts.some((c) => c.modIds.includes(id));

                return (
                  <div
                    key={id}
                    className={`rounded-2xl px-3.5 py-2.5 border flex items-center justify-between gap-2 ${
                      enabled
                        ? 'bg-white border-[#EAECEF]'
                        : 'bg-[#F7F7F8] border-[#F0F1F4] opacity-60'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="font-mono-data text-[11px] w-6 text-center text-[#9CA3AF]">
                        {idx + 1}
                      </span>
                      <div className="min-w-0">
                        <div className="text-[13px] font-semibold text-[#0D0D0D] truncate flex items-center gap-1.5">
                          <span className="truncate">{mod.name}</span>
                          {touchesConflict && (
                            <AlertTriangle className="w-3.5 h-3.5 text-[#D97706] shrink-0" />
                          )}
                        </div>
                        <div className="text-[11px] text-[#71717A]">
                          {enabled ? '已启用' : '未启用'} · {mod.files.length} 文件
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        disabled={idx === 0}
                        onClick={() => moveMod(idx, -1)}
                        title="上移（降低优先级）"
                        className="p-1.5 rounded-lg hover:bg-black/[0.06] text-[#71717A] hover:text-[#0D0D0D] disabled:opacity-25 cursor-pointer"
                      >
                        <ArrowUp className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={idx === orderedIds.length - 1}
                        onClick={() => moveMod(idx, 1)}
                        title="下移（提高优先级）"
                        className="p-1.5 rounded-lg hover:bg-black/[0.06] text-[#71717A] hover:text-[#0D0D0D] disabled:opacity-25 cursor-pointer"
                      >
                        <ArrowDown className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Right: File Conflict Inspector */}
        <div className="lg:col-span-7 rounded-3xl bg-[#FAFAFB] border border-[#EAECEF] overflow-hidden">
          <div className="px-5 py-4 border-b border-[#EAECEF] flex items-center justify-between gap-3">
            <div>
              <h2 className="text-[15px] font-bold text-[#0D0D0D]">
                文件级冲突诊断 ({conflicts.length})
              </h2>
              <p className="mt-1 text-[12px] text-[#71717A]">
                自动扫描所有已启用 Mod 的目标部署路径，精准定位同名文件覆盖关系。
              </p>
            </div>
            {game.hasPendingChanges && (
              <button
                type="button"
                onClick={onDeployGame}
                className="btn-tactile h-8 px-3.5 rounded-full bg-[#0D0D0D] hover:bg-[#27272A] text-white text-[12px] font-semibold flex items-center gap-1.5 cursor-pointer shrink-0"
              >
                <Rocket className="w-3.5 h-3.5" />
                <span>应用新顺序</span>
              </button>
            )}
          </div>

          {conflicts.length === 0 ? (
            <div className="p-10 text-center">
              <div className="w-11 h-11 rounded-2xl bg-[#ECFDF5] text-[#059669] flex items-center justify-center mx-auto">
                <CheckCircle2 className="w-5 h-5" />
              </div>
              <div className="mt-3 text-[14.5px] font-bold text-[#0D0D0D]">
                当前启用组合无任何文件冲突
              </div>
              <p className="mt-1 text-[12.5px] text-[#71717A]">
                所有已启用 Mod 的文件路径彼此独立，可安全部署启动。
              </p>
            </div>
          ) : (
            <div className="p-4 space-y-3">
              {conflicts.map((entry) => (
                <div
                  key={entry.filePath}
                  className="rounded-2xl bg-white border border-[#FDE68A] p-4 space-y-2.5"
                >
                  <div className="flex items-center gap-2 text-[12.5px] font-mono-data text-[#92400E] font-semibold">
                    <FileWarning className="w-4 h-4 text-[#D97706] shrink-0" />
                    <span className="break-all">{entry.filePath}</span>
                  </div>

                  <div className="space-y-1.5">
                    {entry.modIds.map((modId) => {
                      const m = modMap.get(modId);
                      const isWinner = modId === entry.winnerModId;
                      return (
                        <div
                          key={modId}
                          className={`rounded-xl px-3 py-2 flex items-center justify-between gap-2 text-[12.5px] ${
                            isWinner
                              ? 'bg-[#ECFDF5] border border-[#A7F3D0] text-[#065F46]'
                              : 'bg-[#F7F7F8] border border-[#EAECEF] text-[#52525B]'
                          }`}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            {isWinner ? (
                              <Crown className="w-3.5 h-3.5 text-[#059669] shrink-0" />
                            ) : (
                              <span className="w-3.5 h-3.5 shrink-0" />
                            )}
                            <span className="font-semibold truncate">
                              {m?.name ?? modId}
                            </span>
                            <span
                              className={`text-[10.5px] px-2 py-0.5 rounded-full font-semibold ${
                                isWinner
                                  ? 'bg-white text-[#047857]'
                                  : 'bg-white text-[#71717A]'
                              }`}
                            >
                              {isWinner ? '最终生效' : '被覆盖'}
                            </span>
                          </div>

                          {!isWinner && (
                            <button
                              type="button"
                              onClick={() => makeModWin(modId)}
                              className="btn-tactile px-3 py-1 rounded-full bg-[#0D0D0D] hover:bg-[#27272A] text-white text-[11.5px] font-semibold cursor-pointer shrink-0"
                            >
                              设为优先覆盖
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
