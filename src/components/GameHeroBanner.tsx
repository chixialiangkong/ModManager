import React, { useEffect, useRef, useState } from 'react';
import {
  Play,
  Rocket,
  FolderPlus,
  FolderOpen,
  SlidersHorizontal,
  FlaskConical,
  RotateCcw,
  Loader2,
  MoreHorizontal,
} from 'lucide-react';
import type { GameConfig } from '@shared/types';
import { DropdownSelect } from '@/components/DropdownSelect';
import { resolvePosterUrl } from '@/lib/posters';

interface GameHeroBannerProps {
  game: GameConfig;
  deployedCount: number;
  isDeploying: boolean;
  onLaunchGame: () => void;
  onDeployGame: () => void;
  onPurgeGame: () => void;
  onImportLocalMod: () => void;
  onOpenGameDir: () => void;
  onQuickPickGameDir: () => void;
  onEditGame: () => void;
  onCreateSandbox: () => void;
  onSwitchProfile: (profileId: string) => void;
}

export const GameHeroBanner: React.FC<GameHeroBannerProps> = ({
  game,
  deployedCount,
  isDeploying,
  onLaunchGame,
  onDeployGame,
  onPurgeGame,
  onImportLocalMod,
  onOpenGameDir,
  onQuickPickGameDir,
  onEditGame,
  onCreateSandbox,
  onSwitchProfile,
}) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  const activeProfile =
    game.profiles.find((p) => p.id === game.activeProfileId) ?? game.profiles[0];
  const hasDir = Boolean(game.installPath);
  const heroSrc = resolvePosterUrl(game.coverImage, game.steamAppId, 'hero');
  const headerFallbackSrc = resolvePosterUrl(
    game.thumbImage || game.coverImage,
    game.steamAppId,
    'header'
  );

  useEffect(() => {
    if (!menuOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [menuOpen]);

  return (
    <section className="shrink-0 bg-white border-b border-[#EAECEF] select-none z-20">
      <div className="px-7 pt-5 pb-4 space-y-3.5">
        {/* Enlarged Uncluttered Official Game Poster Showcase */}
        <div className="relative h-[236px] rounded-3xl overflow-hidden bg-[#18181B] shadow-[0_14px_34px_-16px_rgba(15,23,42,0.34)]">
          <img
            key={game.id + heroSrc}
            src={heroSrc}
            alt={game.name}
            referrerPolicy="no-referrer"
            onError={(e) => {
              const img = e.currentTarget;
              if (!img.dataset.fallbackStage) {
                img.dataset.fallbackStage = '1';
                if (headerFallbackSrc && headerFallbackSrc !== heroSrc) {
                  img.src = headerFallbackSrc;
                  return;
                }
              }
              if (img.dataset.fallbackStage !== '2') {
                img.dataset.fallbackStage = '2';
                img.src = './covers/star-voyager.jpg';
              }
            }}
            className="absolute inset-0 w-full h-full object-cover object-center"
          />

          {/* Subtle bottom-left scrim so the official artwork stays vivid and title stays crisp */}
          <div
            className="absolute inset-0"
            style={{
              background:
                'linear-gradient(0deg, rgba(15,23,42,0.74) 0%, rgba(15,23,42,0.22) 42%, rgba(15,23,42,0.04) 100%)',
            }}
          />

          {/* Clean overlay: Top-right icon settings + Bottom-left Game Title only */}
          <div className="relative z-10 h-full px-6 py-5 flex flex-col justify-between">
            <div className="flex items-start justify-end">
              <button
                type="button"
                onClick={onEditGame}
                title="游戏配置（路径、主程序、海报与在线源）"
                aria-label="游戏配置"
                className="btn-tactile poster-glass-pill h-9 w-9 rounded-full hover:bg-white flex items-center justify-center cursor-pointer shadow-xs"
              >
                <SlidersHorizontal className="w-4 h-4" />
              </button>
            </div>

            <div className="flex items-end justify-between gap-4 flex-wrap">
              <h1 className="text-[30px] font-extrabold tracking-[-0.028em] text-white leading-none drop-shadow-sm">
                {game.name}
              </h1>

              {!hasDir && (
                <button
                  type="button"
                  onClick={onQuickPickGameDir}
                  className="btn-tactile poster-glass-pill h-8 px-3.5 rounded-full hover:bg-white text-[12px] font-semibold flex items-center gap-1.5 cursor-pointer shadow-xs"
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  <span>绑定游戏目录</span>
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Minimal Action Bar */}
        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={onLaunchGame}
            className="btn-tactile h-9 px-5 rounded-full bg-[#0D0D0D] hover:bg-[#27272A] text-white font-semibold text-[13px] flex items-center gap-2 shadow-[0_2px_10px_-2px_rgba(13,13,13,0.28)] cursor-pointer"
          >
            <Play className="w-3.5 h-3.5 fill-current" />
            <span>启动游戏</span>
          </button>

          {(game.hasPendingChanges || isDeploying) && (
            <button
              type="button"
              onClick={onDeployGame}
              disabled={isDeploying}
              className="btn-tactile h-9 px-4 rounded-full bg-[#ECFDF5] hover:bg-[#D1FAE5] border border-[#6EE7B7] text-[#047857] text-[13px] font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              {isDeploying ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Rocket className="w-3.5 h-3.5" />
              )}
              <span>{isDeploying ? '部署中...' : '部署生效'}</span>
              {!isDeploying && <span className="w-2 h-2 rounded-full bg-[#059669]" />}
            </button>
          )}

          <button
            type="button"
            onClick={onImportLocalMod}
            className="btn-tactile h-9 px-4 rounded-full bg-[#F4F4F5] hover:bg-[#E4E4E7] text-[#18181B] text-[13px] font-medium flex items-center gap-1.5 cursor-pointer"
          >
            <FolderPlus className="w-3.5 h-3.5 text-[#52525B]" />
            <span>导入 Mod</span>
          </button>

          {activeProfile && (
            <DropdownSelect
              ariaLabel="切换配置方案"
              variant="surface"
              size="sm"
              prefix="方案："
              value={activeProfile.id}
              onChange={onSwitchProfile}
              options={game.profiles.map((p) => ({ value: p.id, label: p.name }))}
            />
          )}

          {/* Overflow actions menu (...) */}
          <div ref={menuRef} className="relative">
            <button
              type="button"
              onClick={() => setMenuOpen((v) => !v)}
              aria-label="更多操作"
              aria-expanded={menuOpen}
              title="更多操作"
              className={`btn-tactile h-9 w-9 rounded-full flex items-center justify-center cursor-pointer border ${
                menuOpen
                  ? 'bg-[#EAECEF] border-[#D4D7DD] text-[#0D0D0D]'
                  : 'bg-[#F4F4F5] hover:bg-[#E4E4E7] border-transparent text-[#3F3F46]'
              }`}
            >
              <MoreHorizontal className="w-4 h-4" />
            </button>

            {menuOpen && (
              <div
                role="menu"
                className="animate-panel-pop origin-top-left absolute left-0 top-[calc(100%+6px)] z-50 w-48 rounded-2xl bg-white border border-[#EAECEF] shadow-[0_14px_34px_-10px_rgba(15,23,42,0.18)] p-1.5 space-y-0.5"
              >
                <button
                  type="button"
                  role="menuitem"
                  disabled={isDeploying}
                  onClick={() => {
                    setMenuOpen(false);
                    onDeployGame();
                  }}
                  className="w-full px-3 py-2 rounded-xl text-left text-[12.5px] font-medium text-[#18181B] hover:bg-[#F4F4F5] flex items-center gap-2.5 cursor-pointer disabled:opacity-50"
                >
                  <Rocket className="w-3.5 h-3.5 text-[#52525B]" />
                  <span>重新部署 Mod</span>
                </button>

                {hasDir && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMenuOpen(false);
                      onOpenGameDir();
                    }}
                    className="w-full px-3 py-2 rounded-xl text-left text-[12.5px] font-medium text-[#18181B] hover:bg-[#F4F4F5] flex items-center gap-2.5 cursor-pointer"
                  >
                    <FolderOpen className="w-3.5 h-3.5 text-[#52525B]" />
                    <span>打开游戏目录</span>
                  </button>
                )}

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMenuOpen(false);
                    onEditGame();
                  }}
                  className="w-full px-3 py-2 rounded-xl text-left text-[12.5px] font-medium text-[#18181B] hover:bg-[#F4F4F5] flex items-center gap-2.5 cursor-pointer"
                >
                  <SlidersHorizontal className="w-3.5 h-3.5 text-[#52525B]" />
                  <span>编辑游戏配置</span>
                </button>

                {!game.isSandbox && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMenuOpen(false);
                      onCreateSandbox();
                    }}
                    className="w-full px-3 py-2 rounded-xl text-left text-[12.5px] font-medium text-[#18181B] hover:bg-[#F4F4F5] flex items-center gap-2.5 cursor-pointer"
                  >
                    <FlaskConical className="w-3.5 h-3.5 text-[#52525B]" />
                    <span>创建本地测试沙盒</span>
                  </button>
                )}

                {deployedCount > 0 && (
                  <>
                    <div className="my-1 border-t border-[#F0F1F4]" />
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenuOpen(false);
                        onPurgeGame();
                      }}
                      className="w-full px-3 py-2 rounded-xl text-left text-[12.5px] font-medium text-[#E11D48] hover:bg-[#FFF1F2] flex items-center gap-2.5 cursor-pointer"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>纯净还原游戏目录</span>
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
};
