import React, { useState } from 'react';
import {
  Check,
  Copy,
  Download,
  Layers,
  Plus,
  Trash2,
} from 'lucide-react';
import type { GameConfig, InstalledMod } from '@shared/types';
import { DropdownSelect } from '@/components/DropdownSelect';

interface ProfilesViewProps {
  game: GameConfig;
  mods: InstalledMod[];
  onCreateProfile: (name: string, cloneFromId?: string) => Promise<void>;
  onSwitchProfile: (profileId: string) => Promise<void>;
  onDeleteProfile: (profileId: string) => Promise<void>;
  onExportProfile: (profileId: string) => Promise<void>;
}

export const ProfilesView: React.FC<ProfilesViewProps> = ({
  game,
  mods,
  onCreateProfile,
  onSwitchProfile,
  onDeleteProfile,
  onExportProfile,
}) => {
  const [newName, setNewName] = useState('');
  const [cloneSourceId, setCloneSourceId] = useState<string>(game.activeProfileId);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    await onCreateProfile(newName.trim(), cloneSourceId || undefined);
    setNewName('');
  };

  return (
    <div className="flex-1 overflow-y-auto px-7 py-5 space-y-5 bg-white">
      <form
        onSubmit={handleCreate}
        className="rounded-3xl bg-[#FAFAFB] border border-[#EAECEF] p-5 flex items-end gap-3 flex-wrap"
      >
        <div className="flex-1 min-w-[200px]">
          <label className="block text-[12px] font-semibold text-[#52525B] mb-1.5">
            新建配置方案名称
          </label>
          <input
            type="text"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="例如：高画质单人 / 好友联机轻量版"
            className="w-full h-9 px-3.5 rounded-full bg-white border border-[#E4E4E7] focus:border-[#0D0D0D]/40 text-[13px] text-[#0D0D0D] placeholder:text-[#9CA3AF]"
          />
        </div>

        <div className="w-[230px]">
          <label className="block text-[12px] font-semibold text-[#52525B] mb-1.5">
            初始 Mod 组合
          </label>
          <DropdownSelect
            ariaLabel="初始 Mod 组合"
            size="sm"
            className="w-full"
            value={cloneSourceId}
            onChange={setCloneSourceId}
            options={[
              { value: '', label: '空白纯净方案' },
              ...game.profiles.map((p) => ({ value: p.id, label: `复制自：${p.name}` })),
            ]}
          />
        </div>

        <button
          type="submit"
          disabled={!newName.trim()}
          className="btn-tactile h-9 px-5 rounded-full bg-[#0D0D0D] hover:bg-[#27272A] text-white font-semibold text-[13px] flex items-center gap-1.5 cursor-pointer disabled:opacity-45"
        >
          <Plus className="w-4 h-4" />
          <span>创建方案</span>
        </button>
      </form>

      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
        {game.profiles.map((profile) => {
          const isActive = profile.id === game.activeProfileId;
          return (
            <div
              key={profile.id}
              className={`rounded-3xl p-5 border flex flex-col justify-between gap-4 transition-all ${
                isActive
                  ? 'bg-[#FAFAFB] border-[#0D0D0D]/30 shadow-[0_6px_20px_-10px_rgba(15,23,42,0.12)]'
                  : 'bg-white border-[#EAECEF] hover:border-[#D4D7DD]'
              }`}
            >
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div
                      className={`w-9 h-9 rounded-2xl flex items-center justify-center shrink-0 ${
                        isActive
                          ? 'bg-[#0D0D0D] text-white'
                          : 'bg-[#F4F4F5] text-[#52525B]'
                      }`}
                    >
                      <Layers className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <h3 className="text-[15px] font-bold text-[#0D0D0D] truncate">
                        {profile.name}
                      </h3>
                      <div className="text-[12px] text-[#71717A] tabular-nums">
                        启用 {profile.enabledModIds.length} / {mods.length} 个 Mod
                      </div>
                    </div>
                  </div>
                  {isActive && (
                    <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-[#ECFDF5] text-[#047857] shrink-0">
                      当前使用
                    </span>
                  )}
                </div>

                {profile.description && (
                  <p className="mt-3 text-[12.5px] text-[#52525B] leading-relaxed">
                    {profile.description}
                  </p>
                )}
              </div>

              <div className="pt-3 border-t border-[#F0F1F4] flex items-center justify-between gap-2">
                {isActive ? (
                  <span className="text-[12px] text-[#059669] flex items-center gap-1 font-semibold">
                    <Check className="w-3.5 h-3.5" />
                    已激活
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => onSwitchProfile(profile.id)}
                    className="btn-tactile h-8 px-3.5 rounded-full bg-[#F4F4F5] hover:bg-[#0D0D0D] hover:text-white text-[12px] font-semibold text-[#18181B] cursor-pointer"
                  >
                    切换为此方案
                  </button>
                )}

                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => onCreateProfile(`${profile.name} 副本`, profile.id)}
                    title="克隆此方案"
                    className="p-1.5 rounded-lg text-[#71717A] hover:text-[#0D0D0D] hover:bg-black/[0.06] cursor-pointer"
                  >
                    <Copy className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onExportProfile(profile.id)}
                    title="导出方案 JSON 清单"
                    className="p-1.5 rounded-lg text-[#71717A] hover:text-[#0D0D0D] hover:bg-black/[0.06] cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                  </button>
                  {game.profiles.length > 1 && (
                    <button
                      type="button"
                      onClick={() => onDeleteProfile(profile.id)}
                      title="删除方案"
                      className="p-1.5 rounded-lg text-[#71717A] hover:text-[#E11D48] hover:bg-[#FFF1F2] cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
