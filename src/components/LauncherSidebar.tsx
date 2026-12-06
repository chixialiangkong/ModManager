import React, { useMemo, useState } from 'react';
import { Plus, Radar, Search } from 'lucide-react';
import type { GameConfig, InstalledMod } from '@shared/types';
import { resolvePosterUrl } from '@/lib/posters';
import { MuseIconDock } from './MuseIconDock';

export type NavTab =
  | 'installed'
  | 'discover'
  | 'conflicts'
  | 'diagnostics'
  | 'profiles'
  | 'settings';

interface LauncherSidebarProps {
  games: GameConfig[];
  modsByGame: Record<string, InstalledMod[]>;
  activeGameId: string;
  activeTab: NavTab;
  conflictCount: number;
  hasCrashAlert?: boolean;
  onSelectGame: (gameId: string) => void;
  onSelectTab: (tab: NavTab) => void;
  onAddGame: () => void;
  onScanGames: () => void;
}

export const LauncherSidebar: React.FC<LauncherSidebarProps> = ({
  games,
  modsByGame,
  activeGameId,
  activeTab,
  conflictCount,
  hasCrashAlert,
  onSelectGame,
  onSelectTab,
  onAddGame,
  onScanGames,
}) => {
  const [gameQuery, setGameQuery] = useState('');

  const filteredGames = useMemo(() => {
    const q = gameQuery.trim().toLowerCase();
    if (!q) return games;
    return games.filter((g) => g.name.toLowerCase().includes(q));
  }, [games, gameQuery]);

  return (
    <div className="flex h-full shrink-0 select-none">
      {/* Far-left Muse-inspired icon-only animated line-art dock */}
      <MuseIconDock
        activeTab={activeTab}
        conflictCount={conflictCount}
        hasCrashAlert={hasCrashAlert}
        onSelectTab={onSelectTab}
      />

      {/* Pure Full-Height Game Library Rail */}
      <aside className="w-[232px] shrink-0 h-full bg-[#FAFAFB] border-r border-[#EAECEF] flex flex-col relative z-10">
        <div className="px-3.5 pt-3.5 pb-2.5 flex items-center justify-between gap-1.5">
          <span className="text-[12px] font-semibold text-[#71717A]">
            我的游戏库
          </span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={onScanGames}
              title="自动扫描电脑已安装游戏"
              className="btn-tactile h-6 px-2 rounded-full bg-white hover:bg-[#ECEEF1] border border-[#E4E4E7] text-[#18181B] text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
            >
              <Radar className="w-3 h-3" />
              <span>扫描</span>
            </button>
            <button
              type="button"
              onClick={onAddGame}
              title="添加本地游戏"
              className="btn-tactile h-6 w-6 rounded-full bg-white hover:bg-[#ECEEF1] border border-[#E4E4E7] text-[#3F3F46] flex items-center justify-center cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {games.length > 5 && (
          <div className="px-3 pb-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[#9CA3AF] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={gameQuery}
                onChange={(e) => setGameQuery(e.target.value)}
                placeholder="查找游戏..."
                className="w-full h-8 pl-8 pr-2.5 rounded-full bg-white border border-[#E5E7EB] focus:border-[#0D0D0D]/35 text-[12px] text-[#0D0D0D] placeholder:text-[#9CA3AF]"
              />
            </div>
          </div>
        )}

        <div className="px-2.5 space-y-1 flex-1 min-h-0 overflow-y-auto pb-3">
          {filteredGames.map((game) => {
            const isSelected = game.id === activeGameId;
            const profile =
              game.profiles.find((p) => p.id === game.activeProfileId) ?? game.profiles[0];
            const enabledCount = profile?.enabledModIds.length ?? 0;
            const totalCount = (modsByGame[game.id] ?? []).length;

            return (
              <button
                key={game.id}
                type="button"
                onClick={() => onSelectGame(game.id)}
                className={`btn-tactile w-full group rounded-xl p-1.5 pr-2.5 flex items-center gap-2.5 text-left cursor-pointer border ${
                  isSelected
                    ? 'bg-white border-[#E4E4E7] shadow-[0_1px_4px_rgba(15,23,42,0.06)] text-[#0D0D0D]'
                    : 'bg-transparent border-transparent hover:bg-[#ECEEF1]/75 text-[#3F3F46]'
                }`}
              >
                <div className="relative w-[50px] h-[32px] rounded-lg overflow-hidden shrink-0 bg-[#E5E7EB] border border-black/[0.06]">
                  <img
                    src={resolvePosterUrl(
                      game.thumbImage || game.coverImage,
                      game.steamAppId,
                      'header'
                    )}
                    alt={game.name}
                    loading="lazy"
                    referrerPolicy="no-referrer"
                    onError={(e) => {
                      const img = e.currentTarget;
                      if (!img.dataset.fallback) {
                        img.dataset.fallback = '1';
                        img.src = './covers/star-voyager.jpg';
                      }
                    }}
                    className="w-full h-full object-cover object-center transition-transform duration-300 group-hover:scale-105"
                  />
                  {game.hasPendingChanges && (
                    <span
                      title="有未部署的变更"
                      className="absolute top-1 right-1 w-2 h-2 rounded-full bg-[#D97706] ring-2 ring-white"
                    />
                  )}
                </div>

                <div className="min-w-0 flex-1">
                  <div
                    className={`text-[12.5px] truncate leading-snug ${
                      isSelected ? 'font-bold text-[#0D0D0D]' : 'font-medium text-[#27272A]'
                    }`}
                  >
                    {game.name}
                  </div>
                  {totalCount > 0 && (
                    <div className="mt-0.5 text-[11px] text-[#71717A] tabular-nums">
                      {enabledCount}/{totalCount} 模组
                    </div>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      </aside>
    </div>
  );
};
