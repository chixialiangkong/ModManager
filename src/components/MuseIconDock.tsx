import React from 'react';
import type { NavTab } from './LauncherSidebar';

interface MuseIconDockProps {
  activeTab: NavTab;
  conflictCount: number;
  hasCrashAlert?: boolean;
  onSelectTab: (tab: NavTab) => void;
}

interface DockItem {
  id: NavTab;
  label: string;
  hint: string;
  dotColor?: 'amber' | 'rose';
  renderIcon: () => React.ReactNode;
}

export const MuseIconDock: React.FC<MuseIconDockProps> = ({
  activeTab,
  conflictCount,
  hasCrashAlert,
  onSelectTab,
}) => {
  const items: DockItem[] = [
    {
      id: 'installed',
      label: '已安装 Mod',
      hint: '管理、开关与部署当前游戏的 Mod',
      renderIcon: () => (
        <svg viewBox="0 0 24 24" fill="none" className="w-[23px] h-[23px]" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round">
          <path pathLength={64} className="muse-trace" d="M12 3L20 7.5V16.5L12 21L4 16.5V7.5L12 3Z" />
          <path className="muse-layer-top" d="M4 7.5L12 12L20 7.5" />
          <path pathLength={64} className="muse-trace" d="M12 12V21" />
        </svg>
      ),
    },
    {
      id: 'discover',
      label: '在线模组库',
      hint: '浏览 Thunderstore / Nexus 一键下载',
      renderIcon: () => (
        <svg viewBox="0 0 24 24" fill="none" className="w-[23px] h-[23px]" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round">
          <circle pathLength={64} className="muse-trace" cx="12" cy="12" r="9" />
          <polygon className="muse-needle" points="15.8 8.2 13.7 13.7 8.2 15.8 10.3 10.3 15.8 8.2" />
        </svg>
      ),
    },
    {
      id: 'conflicts',
      label: '冲突与顺序',
      hint: conflictCount > 0 ? `检测到 ${conflictCount} 处文件覆盖冲突` : '调整 Mod 覆盖顺序与冲突诊断',
      dotColor: conflictCount > 0 ? 'amber' : undefined,
      renderIcon: () => (
        <svg viewBox="0 0 24 24" fill="none" className="w-[23px] h-[23px]" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round">
          <path pathLength={64} className="muse-trace" d="M10.3 4.3L2.8 17.5A2 2 0 0 0 4.5 20.5H19.5A2 2 0 0 0 21.2 17.5L13.7 4.3A2 2 0 0 0 10.3 4.3Z" />
          <path className="muse-layer-top" d="M12 9.5V13.5" />
          <circle cx="12" cy="16.8" r="0.7" fill="currentColor" stroke="none" />
        </svg>
      ),
    },
    {
      id: 'diagnostics',
      label: '崩溃诊断',
      hint: '启动体检、崩溃日志分析与 50/50 排查',
      dotColor: hasCrashAlert ? 'rose' : undefined,
      renderIcon: () => (
        <svg viewBox="0 0 24 24" fill="none" className="w-[23px] h-[23px]" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round">
          <path pathLength={64} className="muse-trace" d="M3 12H6.5L9.2 5.5L13.2 18.5L16.2 12H21" />
        </svg>
      ),
    },
    {
      id: 'profiles',
      label: '配置方案',
      hint: '切换、复制或导出多套 Mod 组合方案',
      renderIcon: () => (
        <svg viewBox="0 0 24 24" fill="none" className="w-[23px] h-[23px]" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round">
          <path className="muse-layer-top" d="M12 4L3 8.5L12 13L21 8.5L12 4Z" />
          <path pathLength={64} className="muse-trace" d="M3 12.5L12 17L21 12.5" />
          <path className="muse-layer-bottom" d="M3 16.5L12 21L21 16.5" />
        </svg>
      ),
    },
    {
      id: 'settings',
      label: '系统与接口',
      hint: '部署策略、暂存目录与 Nexus API 设置',
      renderIcon: () => (
        <svg viewBox="0 0 24 24" fill="none" className="w-[23px] h-[23px]" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round">
          <path pathLength={64} className="muse-trace" d="M4 7H20" />
          <circle className="muse-knob-left" cx="9" cy="7" r="2.2" fill="white" />
          <path pathLength={64} className="muse-trace" d="M4 12H20" />
          <circle className="muse-knob-right" cx="15" cy="12" r="2.2" fill="white" />
          <path pathLength={64} className="muse-trace" d="M4 17H20" />
          <circle className="muse-knob-left" cx="10" cy="17" r="2.2" fill="white" />
        </svg>
      ),
    },
  ];

  return (
    <nav
      aria-label="工作台导航"
      className="w-[64px] shrink-0 h-full bg-[#F7F7F8] border-r border-[#EAECEF] py-4 flex flex-col items-center gap-2.5 relative z-30 select-none"
    >
      {items.map((item) => {
        const active = activeTab === item.id;
        return (
          <div key={item.id} className="relative flex items-center justify-center">
            <button
              type="button"
              data-active={active ? 'true' : 'false'}
              aria-label={item.label}
              onClick={() => onSelectTab(item.id)}
              className={`muse-icon-btn btn-tactile relative z-20 w-[44px] h-[44px] rounded-2xl flex items-center justify-center cursor-pointer ${
                active
                  ? 'bg-white text-[#0D0D0D] shadow-[0_2px_10px_-2px_rgba(15,23,42,0.12)] border border-[#E4E4E7]'
                  : 'bg-[#F7F7F8] text-[#6E6E80] hover:text-[#0D0D0D] hover:bg-[#ECEEF1] border border-transparent'
              }`}
            >
              {item.renderIcon()}

              {/* Animated Muse bottom hairline trace */}
              <span
                className={`muse-line-bar absolute bottom-1.5 w-4 h-[1.8px] rounded-full ${
                  active ? 'bg-[#0D0D0D]' : 'bg-[#71717A]'
                }`}
              />

              {/* Minimal status dot for active conflict or crash alert */}
              {item.dotColor && (
                <span
                  className={`absolute top-2 right-2 w-2 h-2 rounded-full ring-2 ring-[#F7F7F8] ${
                    item.dotColor === 'rose' ? 'bg-[#E11D48]' : 'bg-[#D97706]'
                  }`}
                />
              )}
            </button>

            {/* Spring-ejecting tooltip launching from behind the button left-to-right */}
            <div
              role="tooltip"
              className="muse-tooltip absolute left-[calc(100%+14px)] top-1/2 z-10 px-3 py-1.5 rounded-xl bg-[#18181B] text-white shadow-[0_10px_24px_-6px_rgba(15,23,42,0.3)] whitespace-nowrap text-left"
            >
              <div className="text-[12.5px] font-semibold leading-tight">{item.label}</div>
              <div className="text-[10.5px] text-white/80 mt-0.5 leading-tight">{item.hint}</div>
              {/* Crisp caret */}
              <span className="absolute -left-1 top-1/2 -translate-y-1/2 w-2 h-2 rotate-45 bg-[#18181B]" />
            </div>
          </div>
        );
      })}
    </nav>
  );
};
