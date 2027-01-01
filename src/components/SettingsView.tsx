import React, { useEffect, useState } from 'react';
import {
  Activity,
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  FolderOpen,
  Globe,
  HardDrive,
  KeyRound,
  Link,
  Loader2,
  ShieldCheck,
  Terminal,
  XCircle,
  Zap,
} from 'lucide-react';
import type {
  ActivityLogEntry,
  AppSettings,
  CloudflareNodeResult,
  CloudflareTestProgress,
  DeployMethod,
  DohProviderId,
} from '@shared/types';
import { starApi } from '@/lib/api';
import { DropdownSelect } from '@/components/DropdownSelect';
import { VersionUpdateCard } from '@/components/VersionUpdateCard';

interface SettingsViewProps {
  settings: AppSettings;
  logs: ActivityLogEntry[];
  appVersion?: string;
  onUpdateSettings: (patch: Partial<AppSettings>) => Promise<void>;
  onRegisterNxm: (register: boolean) => Promise<void>;
  onOpenExternal: (url: string) => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  settings,
  logs,
  appVersion = '1.0.0',
  onUpdateSettings,
  onRegisterNxm,
  onOpenExternal,
}) => {
  const [nexusKey, setNexusKey] = useState(settings.nexusApiKey);
  const [verifying, setVerifying] = useState(false);
  const [verifyMsg, setVerifyMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // Cloudflare Preferred IP Optimizer states
  const [cfIpInput, setCfIpInput] = useState(settings.cfPreferredIp || '');
  const [cfTesting, setCfTesting] = useState(false);
  const [cfProgress, setCfProgress] = useState<CloudflareTestProgress | null>(null);
  const [cfNodes, setCfNodes] = useState<CloudflareNodeResult[]>([]);
  const [cfPingBusy, setCfPingBusy] = useState(false);
  const [cfPingMsg, setCfPingMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [copiedHosts, setCopiedHosts] = useState(false);

  // DoH (DNS-over-HTTPS) states
  const [dohCustomInput, setDohCustomInput] = useState(settings.dohCustomUrl || '');
  const [dohTesting, setDohTesting] = useState(false);
  const [dohTestMsg, setDohTestMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // Multi-thread Chunked Downloader benchmark state
  const [dlTesting, setDlTesting] = useState(false);
  const [dlTestMsg, setDlTestMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    setCfIpInput(settings.cfPreferredIp || '');
  }, [settings.cfPreferredIp]);

  useEffect(() => {
    setDohCustomInput(settings.dohCustomUrl || '');
  }, [settings.dohCustomUrl]);

  useEffect(() => {
    return starApi.onCfTestProgress((p) => setCfProgress(p));
  }, []);

  const handleApplyCfNode = async (node: CloudflareNodeResult) => {
    setCfIpInput(node.ip);
    await onUpdateSettings({
      cfPreferredEnabled: true,
      cfPreferredIp: node.ip,
      cfPreferredColo: node.coloLabel,
      cfPreferredLatencyMs: node.latencyMs,
      cfPreferredSpeedMBps: node.speedMBps,
    });
  };

  const handleRunCfSpeedTest = async () => {
    setCfTesting(true);
    setCfPingMsg(null);
    setCfProgress({
      phase: 'latency',
      completed: 0,
      total: 44,
      message: '正在初始化 Cloudflare 节点并发测速...',
    });
    try {
      const list = await starApi.runCloudflareSpeedTest();
      setCfNodes(list);
      if (list[0]) {
        await handleApplyCfNode(list[0]);
      }
    } finally {
      setCfTesting(false);
    }
  };

  const handleSaveManualCfIp = async () => {
    const clean = cfIpInput.trim();
    if (!clean) {
      await onUpdateSettings({
        cfPreferredEnabled: false,
        cfPreferredIp: '',
        cfPreferredColo: '',
        cfPreferredLatencyMs: undefined,
        cfPreferredSpeedMBps: undefined,
      });
      return;
    }
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(clean)) {
      setCfPingMsg({ ok: false, text: '请输入有效的 IPv4 地址，例如 104.18.32.10' });
      return;
    }
    setCfPingBusy(true);
    setCfPingMsg(null);
    try {
      const check = await starApi.testCloudflareNexus(clean);
      setCfPingMsg({ ok: check.ok, text: check.message });
      if (check.ok) {
        await onUpdateSettings({
          cfPreferredEnabled: true,
          cfPreferredIp: clean,
          cfPreferredColo: check.coloLabel || 'Cloudflare 节点',
          cfPreferredLatencyMs: check.latencyMs,
        });
      }
    } finally {
      setCfPingBusy(false);
    }
  };

  const handleTestNexusNow = async () => {
    setCfPingBusy(true);
    setCfPingMsg(null);
    try {
      const targetIp = settings.cfPreferredEnabled ? cfIpInput.trim() || settings.cfPreferredIp : undefined;
      const check = await starApi.testCloudflareNexus(targetIp);
      setCfPingMsg({ ok: check.ok, text: check.message });
    } finally {
      setCfPingBusy(false);
    }
  };

  const handleCopyHosts = async () => {
    const targetIp = (cfIpInput.trim() || settings.cfPreferredIp || cfNodes[0]?.ip || '').trim();
    if (!targetIp) return;
    const text = await starApi.getCloudflareHostsText(targetIp);
    try {
      await navigator.clipboard.writeText(text);
      setCopiedHosts(true);
      setTimeout(() => setCopiedHosts(false), 2200);
    } catch {
      // ignore clipboard restrictions
    }
  };

  const handleToggleDoh = async () => {
    const nextEnabled = !settings.dohEnabled;
    await onUpdateSettings({
      dohEnabled: nextEnabled,
      dohProvider: settings.dohProvider || 'alidns',
    });
  };

  const handleChangeDohProvider = async (val: string) => {
    setDohTestMsg(null);
    await onUpdateSettings({
      dohProvider: val as DohProviderId,
    });
  };

  const handleSaveCustomDohUrl = async () => {
    const clean = dohCustomInput.trim();
    await onUpdateSettings({
      dohProvider: 'custom',
      dohCustomUrl: clean,
    });
    if (clean) {
      await handleTestDoh('custom', clean);
    }
  };

  const handleTestDoh = async (
    overrideProvider?: DohProviderId,
    overrideCustomUrl?: string
  ) => {
    const provider = overrideProvider || settings.dohProvider || 'alidns';
    const customUrl = overrideCustomUrl ?? dohCustomInput.trim();
    setDohTesting(true);
    setDohTestMsg(null);
    try {
      const res = await starApi.testDohResolution(provider, customUrl);
      setDohTestMsg({ ok: res.ok, text: res.message });
    } finally {
      setDohTesting(false);
    }
  };

  const handleTestDownloadEngine = async () => {
    setDlTesting(true);
    setDlTestMsg(null);
    try {
      const res = await starApi.testDownloadEngine();
      setDlTestMsg({ ok: res.ok, text: res.message });
    } finally {
      setDlTesting(false);
    }
  };

  const handleSaveNexus = async () => {
    await onUpdateSettings({ nexusApiKey: nexusKey.trim() });
    setVerifying(true);
    setVerifyMsg(null);
    try {
      const res = await starApi.verifyNexusApiKey(nexusKey.trim());
      setVerifyMsg({ ok: res.valid, text: res.message });
    } finally {
      setVerifying(false);
    }
  };

  const handlePickStaging = async () => {
    const dir = await starApi.pickDirectory('选择 Mod 暂存仓库根目录');
    if (dir) {
      await onUpdateSettings({ stagingRoot: dir });
    }
  };

  return (
    <div className="flex-1 overflow-y-auto px-7 py-6 bg-white">
      <div className="max-w-[880px] space-y-5">
        <div className="pb-1">
          <h1 className="text-[22px] font-extrabold tracking-[-0.02em] text-[#0D0D0D]">
            系统与接口设置
          </h1>
          <p className="mt-1 text-[13px] text-[#71717A]">
            管理文件部署策略、暂存仓库位置、Nexus Mods 个人 API 与浏览器协议关联。
          </p>
        </div>

        {/* Deployment & Storage */}
        <section className="rounded-3xl bg-[#FAFAFB] border border-[#EAECEF] p-6 space-y-5">
          <div className="flex items-center gap-2.5">
            <HardDrive className="w-4 h-4 text-[#0D0D0D]" />
            <h2 className="text-[15.5px] font-bold text-[#0D0D0D]">部署策略与暂存仓库</h2>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-[12px] font-semibold text-[#52525B] mb-1.5">
                默认文件部署方式
              </label>
              <DropdownSelect
                ariaLabel="默认文件部署方式"
                size="md"
                className="w-full"
                value={settings.defaultDeployMethod}
                onChange={(val) =>
                  onUpdateSettings({ defaultDeployMethod: val as DeployMethod })
                }
                options={[
                  { value: 'hardlink', label: '硬链接（推荐 · 同盘零空间占用）' },
                  { value: 'symlink', label: '符号链接（支持跨盘符）' },
                  { value: 'copy', label: '安全备份复制（兼容性最高）' },
                ]}
              />
            </div>

            <div>
              <label className="block text-[12px] font-semibold text-[#52525B] mb-1.5">
                安装后自动部署到游戏目录
              </label>
              <button
                type="button"
                onClick={() =>
                  onUpdateSettings({ autoDeployOnInstall: !settings.autoDeployOnInstall })
                }
                className="w-full h-10 px-4 rounded-full bg-white border border-[#E4E4E7] flex items-center justify-between text-[13px] text-[#18181B] cursor-pointer"
              >
                <span>一键安装完成后立即生效</span>
                <span
                  className={`w-9 h-5 rounded-full transition-colors flex items-center px-0.5 ${
                    settings.autoDeployOnInstall ? 'bg-[#10B981]' : 'bg-[#D4D4D8]'
                  }`}
                >
                  <span
                    className={`w-4 h-4 rounded-full bg-white shadow-xs transition-transform ${
                      settings.autoDeployOnInstall ? 'translate-x-4' : 'translate-x-0'
                    }`}
                  />
                </span>
              </button>
            </div>
          </div>

          <div>
            <label className="block text-[12px] font-semibold text-[#52525B] mb-1.5">
              安装完成后自动删除下载缓存压缩包
            </label>
            <button
              type="button"
              onClick={() =>
                onUpdateSettings({
                  autoDeleteDownloadedArchive:
                    settings.autoDeleteDownloadedArchive === false ? true : false,
                })
              }
              className="w-full h-10 px-4 rounded-full bg-white border border-[#E4E4E7] flex items-center justify-between text-[13px] text-[#18181B] cursor-pointer"
            >
              <span>自动清理在线下载的 .zip / .7z / .rar 临时包（绝不删本地拖入的原文件）</span>
              <span
                className={`w-9 h-5 rounded-full transition-colors flex items-center px-0.5 shrink-0 ${
                  settings.autoDeleteDownloadedArchive !== false ? 'bg-[#10B981]' : 'bg-[#D4D4D8]'
                }`}
              >
                <span
                  className={`w-4 h-4 rounded-full bg-white shadow-xs transition-transform ${
                    settings.autoDeleteDownloadedArchive !== false ? 'translate-x-4' : 'translate-x-0'
                  }`}
                />
              </span>
            </button>
          </div>

          <div>
            <label className="block text-[12px] font-semibold text-[#52525B] mb-1.5">
              新安装 Mod 的暂存目录（已安装的 Mod 保留在原仓库）
            </label>
            <div className="flex items-center gap-2">
              <input
                type="text"
                readOnly
                value={settings.stagingRoot}
                className="flex-1 h-10 px-4 rounded-full bg-white border border-[#E4E4E7] font-mono-data text-[12px] text-[#52525B]"
              />
              <button
                type="button"
                onClick={handlePickStaging}
                className="btn-tactile h-10 px-4 rounded-full bg-white hover:bg-[#F4F4F5] border border-[#E4E4E7] text-[12.5px] font-medium text-[#18181B] cursor-pointer"
              >
                更改目录
              </button>
              <button
                type="button"
                onClick={() => starApi.openPath(settings.stagingRoot)}
                title="打开暂存目录"
                className="btn-tactile h-10 w-10 rounded-full bg-white hover:bg-[#F4F4F5] border border-[#E4E4E7] text-[#52525B] flex items-center justify-center cursor-pointer"
              >
                <FolderOpen className="w-4 h-4" />
              </button>
            </div>
          </div>
        </section>

        {/* Cloudflare Preferred IP Accelerator */}
        <section className="rounded-3xl bg-[#FAFAFB] border border-[#EAECEF] p-6 space-y-4">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-2.5">
              <Zap className="w-4 h-4 text-[#0D0D0D]" />
              <h2 className="text-[15.5px] font-bold text-[#0D0D0D]">
                网络加速与多线程下载引擎（Cloudflare 优选 / DoH / 分片续传）
              </h2>
            </div>

            <button
              type="button"
              onClick={() =>
                onUpdateSettings({
                  cfPreferredEnabled: !settings.cfPreferredEnabled,
                })
              }
              disabled={!settings.cfPreferredIp && !settings.cfPreferredEnabled}
              className="btn-tactile h-8 px-3.5 rounded-full bg-white border border-[#E4E4E7] flex items-center gap-2.5 text-[12px] font-semibold text-[#18181B] cursor-pointer disabled:opacity-50"
            >
              <span>{settings.cfPreferredEnabled ? '优选加速已启用' : '优选加速未启用'}</span>
              <span
                className={`w-8 h-[18px] rounded-full transition-colors flex items-center px-0.5 ${
                  settings.cfPreferredEnabled ? 'bg-[#10B981]' : 'bg-[#D4D4D8]'
                }`}
              >
                <span
                  className={`w-3.5 h-3.5 rounded-full bg-white shadow-xs transition-transform ${
                    settings.cfPreferredEnabled ? 'translate-x-3.5' : 'translate-x-0'
                  }`}
                />
              </span>
            </button>
          </div>

          <p className="text-[12.5px] text-[#52525B] leading-relaxed">
            参考 CloudflareSpeedTest 思路，自动测速并发探测 Cloudflare 全球 Anycast 边缘节点，筛出对当前网络延迟最低、下载最快且支持 Nexus SNI 的节点 IP。
            应用内直连生效，无需管理员权限或修改系统 Hosts；若节点不可用将自动回退系统代理/默认线路。
          </p>

          {/* Active Node Summary + Actions */}
          <div className="flex items-center gap-2 flex-wrap">
            <input
              type="text"
              value={cfIpInput}
              onChange={(e) => setCfIpInput(e.target.value)}
              placeholder="点击右侧「一键测速优选」自动寻找，或手填优选 IPv4..."
              className="flex-1 min-w-[210px] h-10 px-4 rounded-full bg-white border border-[#E4E4E7] focus:border-[#0D0D0D]/45 font-mono-data text-[12.5px] text-[#0D0D0D] placeholder:text-[#9CA3AF]"
            />

            <button
              type="button"
              onClick={handleRunCfSpeedTest}
              disabled={cfTesting}
              className="btn-tactile h-10 px-5 rounded-full bg-[#0D0D0D] hover:bg-[#27272A] text-white font-semibold text-[12.5px] flex items-center gap-1.5 cursor-pointer disabled:opacity-55 shrink-0"
            >
              {cfTesting ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Zap className="w-3.5 h-3.5" />
              )}
              <span>{cfTesting ? '测速优选中...' : '一键测速优选'}</span>
            </button>

            <button
              type="button"
              onClick={handleSaveManualCfIp}
              disabled={cfPingBusy || cfTesting}
              className="btn-tactile h-10 px-4 rounded-full bg-white hover:bg-[#F4F4F5] border border-[#E4E4E7] text-[12.5px] font-medium text-[#18181B] cursor-pointer disabled:opacity-50 shrink-0"
            >
              应用 IP
            </button>

            <button
              type="button"
              onClick={handleTestNexusNow}
              disabled={cfPingBusy || cfTesting}
              className="btn-tactile h-10 px-4 rounded-full bg-white hover:bg-[#F4F4F5] border border-[#E4E4E7] text-[12.5px] font-medium text-[#18181B] flex items-center gap-1.5 cursor-pointer disabled:opacity-50 shrink-0"
            >
              {cfPingBusy ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Activity className="w-3.5 h-3.5 text-[#52525B]" />
              )}
              <span>测 Nexus 连通</span>
            </button>

            {(cfIpInput.trim() || settings.cfPreferredIp) && (
              <button
                type="button"
                onClick={handleCopyHosts}
                title="复制 Hosts 规则，可粘贴到系统 Hosts 让外部浏览器同步享受优选 IP"
                className="btn-tactile h-10 px-3.5 rounded-full bg-white hover:bg-[#F4F4F5] border border-[#E4E4E7] text-[12px] font-medium text-[#52525B] hover:text-[#0D0D0D] flex items-center gap-1.5 cursor-pointer shrink-0"
              >
                {copiedHosts ? (
                  <Check className="w-3.5 h-3.5 text-[#059669]" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                <span>{copiedHosts ? '已复制 Hosts' : '复制 Hosts'}</span>
              </button>
            )}
          </div>

          {/* Current Applied Node Status Pill */}
          {settings.cfPreferredEnabled && settings.cfPreferredIp && (
            <div className="rounded-2xl bg-[#ECFDF5] border border-[#A7F3D0] px-4 py-2.5 flex items-center justify-between gap-3 flex-wrap text-[12px]">
              <div className="flex items-center gap-2 text-[#065F46] font-medium">
                <CheckCircle2 className="w-4 h-4 text-[#059669] shrink-0" />
                <span>当前加速节点：</span>
                <span className="font-mono-data font-bold">{settings.cfPreferredIp}</span>
                {settings.cfPreferredColo && (
                  <span className="px-2 py-0.5 rounded-full bg-white/80 text-[#047857] text-[11px] font-semibold">
                    {settings.cfPreferredColo}
                  </span>
                )}
                {settings.cfPreferredLatencyMs !== undefined && (
                  <span className="font-mono-data text-[#047857]">
                    {settings.cfPreferredLatencyMs} ms
                  </span>
                )}
                {settings.cfPreferredSpeedMBps !== undefined && settings.cfPreferredSpeedMBps > 0 && (
                  <span className="font-mono-data text-[#047857]">
                    · {settings.cfPreferredSpeedMBps} MB/s
                  </span>
                )}
              </div>
              <span className="text-[11px] text-[#047857]/80">
                桌面端重启后缩略图也会自动走该节点
              </span>
            </div>
          )}

          {/* Live Progress Bar during speed test */}
          {cfTesting && cfProgress && (
            <div className="rounded-2xl bg-white border border-[#EAECEF] p-4 space-y-2">
              <div className="flex items-center justify-between gap-2 text-[12px]">
                <span className="font-medium text-[#18181B]">{cfProgress.message}</span>
                <span className="font-mono-data text-[#71717A] shrink-0">
                  {cfProgress.completed}/{cfProgress.total}
                </span>
              </div>
              <div className="h-1.5 rounded-full bg-[#F4F4F5] overflow-hidden">
                <div
                  className="h-full rounded-full bg-[#0D0D0D] transition-transform duration-200 origin-left"
                  style={{
                    transform: `scaleX(${Math.max(0.04, Math.min(1, cfProgress.completed / Math.max(1, cfProgress.total)))})`,
                  }}
                />
              </div>
            </div>
          )}

          {/* Ping Result Message */}
          {cfPingMsg && (
            <div
              className={`text-[12.5px] flex items-center gap-1.5 font-medium ${
                cfPingMsg.ok ? 'text-[#059669]' : 'text-[#E11D48]'
              }`}
            >
              {cfPingMsg.ok ? (
                <CheckCircle2 className="w-4 h-4 shrink-0" />
              ) : (
                <XCircle className="w-4 h-4 shrink-0" />
              )}
              <span>{cfPingMsg.text}</span>
            </div>
          )}

          {/* Ranked Speed Test Nodes Table */}
          {cfNodes.length > 0 && (
            <div className="rounded-2xl bg-white border border-[#EAECEF] overflow-hidden">
              <div className="grid grid-cols-12 px-4 py-2 bg-[#F7F7F8] border-b border-[#EAECEF] text-[11px] font-semibold text-[#71717A]">
                <span className="col-span-3">优选 IP</span>
                <span className="col-span-3">边缘机房</span>
                <span className="col-span-2 text-right">延迟</span>
                <span className="col-span-2 text-right">下载速度</span>
                <span className="col-span-2 text-right">操作</span>
              </div>
              <div className="divide-y divide-[#F0F1F4]">
                {cfNodes.map((node, idx) => {
                  const isCurrent =
                    settings.cfPreferredEnabled && settings.cfPreferredIp === node.ip;
                  return (
                    <div
                      key={node.ip}
                      className="grid grid-cols-12 items-center px-4 py-2.5 text-[12.5px]"
                    >
                      <div className="col-span-3 flex items-center gap-1.5 min-w-0">
                        <span className="font-mono-data font-semibold text-[#0D0D0D] truncate">
                          {node.ip}
                        </span>
                        {idx === 0 && (
                          <span className="px-1.5 py-0.2 rounded-full bg-[#EFF6FF] text-[#1D4ED8] text-[10px] font-semibold shrink-0">
                            推荐
                          </span>
                        )}
                      </div>
                      <span className="col-span-3 text-[#52525B] truncate">{node.coloLabel}</span>
                      <span className="col-span-2 text-right font-mono-data text-[#18181B]">
                        {node.latencyMs} ms
                      </span>
                      <span className="col-span-2 text-right font-mono-data font-semibold text-[#059669]">
                        {node.speedMBps > 0 ? `${node.speedMBps} MB/s` : '—'}
                      </span>
                      <div className="col-span-2 flex justify-end">
                        {isCurrent ? (
                          <span className="text-[11.5px] font-semibold text-[#059669]">
                            使用中
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => handleApplyCfNode(node)}
                            className="btn-tactile px-2.5 py-1 rounded-full bg-[#F4F4F5] hover:bg-[#0D0D0D] hover:text-white text-[11.5px] font-medium text-[#18181B] cursor-pointer"
                          >
                            选用
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* DoH (DNS-over-HTTPS) Encrypted DNS Subsection */}
          <div className="pt-4 border-t border-[#EAECEF] space-y-3.5">
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <div className="flex items-center gap-2">
                <Globe className="w-4 h-4 text-[#2563EB]" />
                <h3 className="text-[14px] font-bold text-[#0D0D0D]">
                  DoH 加密解析辅助（DNS-over-HTTPS）
                </h3>
              </div>

              <button
                type="button"
                onClick={handleToggleDoh}
                className="btn-tactile h-8 px-3.5 rounded-full bg-white border border-[#E4E4E7] flex items-center gap-2.5 text-[12px] font-semibold text-[#18181B] cursor-pointer"
              >
                <span>{settings.dohEnabled ? 'DoH 已启用' : 'DoH 未启用'}</span>
                <span
                  className={`w-8 h-[18px] rounded-full transition-colors flex items-center px-0.5 ${
                    settings.dohEnabled ? 'bg-[#10B981]' : 'bg-[#D4D4D8]'
                  }`}
                >
                  <span
                    className={`w-3.5 h-3.5 rounded-full bg-white shadow-xs transition-transform ${
                      settings.dohEnabled ? 'translate-x-3.5' : 'translate-x-0'
                    }`}
                  />
                </span>
              </button>
            </div>

            <p className="text-[12.5px] text-[#52525B] leading-relaxed">
              通过 HTTPS 加密查询 DNS，防止运营商 DNS 污染与劫持；配合 Cloudflare 优选 IP 一起使用，为 Nexus 文件下载 CDN、GitHub 框架发布源、Steam 海报节点等非 CF 域名提供稳定直连解析（桌面端同步启用 Chromium 内置安全 DNS）。
            </p>

            <div className="flex items-center gap-2 flex-wrap">
              <DropdownSelect
                ariaLabel="选择 DoH 加密解析服务器"
                size="md"
                className="flex-1 min-w-[230px]"
                value={settings.dohProvider || 'alidns'}
                onChange={handleChangeDohProvider}
                options={[
                  { value: 'alidns', label: '阿里公共 DNS DoH（223.5.5.5 · 国内推荐）' },
                  { value: 'dnspod', label: '腾讯 DNSPod DoH（1.12.12.12 · 国内高速）' },
                  { value: 'cloudflare', label: 'Cloudflare DoH（1.1.1.1 · 可配合优选 IP）' },
                  { value: 'google', label: 'Google DoH（8.8.8.8 · 海外）' },
                  { value: 'custom', label: '自定义 DoH 接口 URL' },
                ]}
              />

              <button
                type="button"
                onClick={() => handleTestDoh()}
                disabled={dohTesting}
                className="btn-tactile h-10 px-4 rounded-full bg-white hover:bg-[#F4F4F5] border border-[#E4E4E7] text-[12.5px] font-medium text-[#18181B] flex items-center gap-1.5 cursor-pointer disabled:opacity-50 shrink-0"
              >
                {dohTesting ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Activity className="w-3.5 h-3.5 text-[#52525B]" />
                )}
                <span>{dohTesting ? '测试中...' : '测试 DoH 解析'}</span>
              </button>
            </div>

            {(settings.dohProvider || 'alidns') === 'custom' && (
              <div className="flex items-center gap-2">
                <input
                  type="url"
                  value={dohCustomInput}
                  onChange={(e) => setDohCustomInput(e.target.value)}
                  placeholder="粘贴兼容 JSON 的 DoH 地址，例如 https://dns.alidns.com/resolve"
                  className="flex-1 h-10 px-4 rounded-full bg-white border border-[#E4E4E7] focus:border-[#0D0D0D]/45 font-mono-data text-[12.5px] text-[#0D0D0D] placeholder:text-[#9CA3AF]"
                />
                <button
                  type="button"
                  onClick={handleSaveCustomDohUrl}
                  disabled={dohTesting}
                  className="btn-tactile h-10 px-4 rounded-full bg-[#0D0D0D] hover:bg-[#27272A] text-white font-semibold text-[12.5px] cursor-pointer disabled:opacity-50 shrink-0"
                >
                  保存并测试
                </button>
              </div>
            )}

            {dohTestMsg && (
              <div
                className={`text-[12.5px] flex items-center gap-1.5 font-medium ${
                  dohTestMsg.ok ? 'text-[#059669]' : 'text-[#E11D48]'
                }`}
              >
                {dohTestMsg.ok ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                ) : (
                  <XCircle className="w-4 h-4 shrink-0" />
                )}
                <span>{dohTestMsg.text}</span>
              </div>
            )}
          </div>

          {/* Multi-Thread Chunked Downloader + Resume + CDN Race */}
          <div className="pt-4 border-t border-[#EAECEF] space-y-3.5">
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <div className="flex items-center gap-2">
                <Download className="w-4 h-4 text-[#059669]" />
                <h3 className="text-[14px] font-bold text-[#0D0D0D]">
                  多线程分片下载 + 断点续传 + CDN 优选（原生 aria2 思路）
                </h3>
              </div>

              <button
                type="button"
                onClick={() =>
                  onUpdateSettings({
                    downloadMultiThreadEnabled:
                      settings.downloadMultiThreadEnabled === false ? true : false,
                  })
                }
                className="btn-tactile h-8 px-3.5 rounded-full bg-white border border-[#E4E4E7] flex items-center gap-2.5 text-[12px] font-semibold text-[#18181B] cursor-pointer"
              >
                <span>
                  {settings.downloadMultiThreadEnabled !== false ? '多线程已启用' : '单线程模式'}
                </span>
                <span
                  className={`w-8 h-[18px] rounded-full transition-colors flex items-center px-0.5 ${
                    settings.downloadMultiThreadEnabled !== false ? 'bg-[#10B981]' : 'bg-[#D4D4D8]'
                  }`}
                >
                  <span
                    className={`w-3.5 h-3.5 rounded-full bg-white shadow-xs transition-transform ${
                      settings.downloadMultiThreadEnabled !== false
                        ? 'translate-x-3.5'
                        : 'translate-x-0'
                    }`}
                  />
                </span>
              </button>
            </div>

            <p className="text-[12.5px] text-[#52525B] leading-relaxed">
              应用内原生支持 HTTP 206 Range 并发分片下载与磁盘断点续传（暂停、断网或超时失败时自动保留分片进度，下次无缝续传）；当 Nexus 返回多个 CDN 镜像节点时，自动并发 64KB 竞速挑最快节点并支持备用节点自动故障转移。
            </p>

            <div className="flex items-center gap-2 flex-wrap">
              <DropdownSelect
                ariaLabel="并发下载线程数"
                size="md"
                className="flex-1 min-w-[210px]"
                value={String(settings.downloadThreads ?? 8)}
                onChange={(val) =>
                  onUpdateSettings({
                    downloadThreads: Number(val),
                    downloadMultiThreadEnabled: Number(val) > 1,
                  })
                }
                options={[
                  { value: '4', label: '4 线程分片（稳健省带宽）' },
                  { value: '8', label: '8 线程分片（推荐 · 均衡满速）' },
                  { value: '12', label: '12 线程分片（高速并发）' },
                  { value: '16', label: '16 线程分片（极限带宽）' },
                  { value: '1', label: '1 线程（仅单流断点续传）' },
                ]}
              />

              <button
                type="button"
                onClick={() =>
                  onUpdateSettings({
                    downloadCdnRaceEnabled:
                      settings.downloadCdnRaceEnabled === false ? true : false,
                  })
                }
                className={`btn-tactile h-10 px-4 rounded-full border text-[12.5px] font-medium flex items-center gap-2 cursor-pointer shrink-0 ${
                  settings.downloadCdnRaceEnabled !== false
                    ? 'bg-[#ECFDF5] border-[#A7F3D0] text-[#047857]'
                    : 'bg-white border-[#E4E4E7] text-[#52525B] hover:bg-[#F4F4F5]'
                }`}
              >
                <Zap className="w-3.5 h-3.5" />
                <span>
                  {settings.downloadCdnRaceEnabled !== false
                    ? 'CDN 镜像自动优选：开'
                    : 'CDN 镜像自动优选：关'}
                </span>
              </button>

              <button
                type="button"
                onClick={handleTestDownloadEngine}
                disabled={dlTesting}
                className="btn-tactile h-10 px-4 rounded-full bg-white hover:bg-[#F4F4F5] border border-[#E4E4E7] text-[12.5px] font-medium text-[#18181B] flex items-center gap-1.5 cursor-pointer disabled:opacity-50 shrink-0"
              >
                {dlTesting ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Activity className="w-3.5 h-3.5 text-[#52525B]" />
                )}
                <span>{dlTesting ? '分片测速中...' : '测试多线程下载'}</span>
              </button>
            </div>

            {dlTestMsg && (
              <div
                className={`text-[12.5px] flex items-center gap-1.5 font-medium ${
                  dlTestMsg.ok ? 'text-[#059669]' : 'text-[#E11D48]'
                }`}
              >
                {dlTestMsg.ok ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                ) : (
                  <XCircle className="w-4 h-4 shrink-0" />
                )}
                <span>{dlTestMsg.text}</span>
              </div>
            )}
          </div>
        </section>

        {/* App version & hot update */}
        <VersionUpdateCard
          appVersion={appVersion}
          settings={settings}
          onUpdateSettings={onUpdateSettings}
          onOpenExternal={onOpenExternal}
        />

        {/* Nexus Mods & Protocol */}
        <section className="rounded-3xl bg-[#FAFAFB] border border-[#EAECEF] p-6 space-y-5">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2.5">
              <KeyRound className="w-4 h-4 text-[#0D0D0D]" />
              <h2 className="text-[15.5px] font-bold text-[#0D0D0D]">Nexus Mods 接口与协议关联</h2>
            </div>
            <button
              type="button"
              onClick={() => onOpenExternal('https://next.nexusmods.com/settings/api-keys')}
              className="text-[12px] text-[#2563EB] hover:underline font-medium flex items-center gap-1 cursor-pointer"
            >
              <span>前往 Nexus 获取 Personal API Key</span>
              <ExternalLink className="w-3 h-3" />
            </button>
          </div>

          <div className="space-y-2.5">
            <label className="block text-[12px] font-semibold text-[#52525B]">
              Personal API Key（打开上方链接后一直滑到页面最底部找 “Personal API Key”，不要选上方第三方软件 Key；仅保存在本机）
            </label>
            <div className="flex items-center gap-2">
              <input
                type="password"
                value={nexusKey}
                onChange={(e) => setNexusKey(e.target.value)}
                placeholder="粘贴你的 Nexus Mods API Key..."
                className="flex-1 h-10 px-4 rounded-full bg-white border border-[#E4E4E7] focus:border-[#0D0D0D]/45 font-mono-data text-[12.5px] text-[#0D0D0D] placeholder:text-[#9CA3AF]"
              />
              <button
                type="button"
                onClick={handleSaveNexus}
                disabled={verifying}
                className="btn-tactile h-10 px-5 rounded-full bg-[#0D0D0D] hover:bg-[#27272A] text-white font-semibold text-[12.5px] flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {verifying ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <ShieldCheck className="w-4 h-4" />
                )}
                <span>保存并验证</span>
              </button>
            </div>
            {verifyMsg && (
              <div
                className={`text-[12.5px] flex items-center gap-1.5 font-medium ${
                  verifyMsg.ok ? 'text-[#059669]' : 'text-[#E11D48]'
                }`}
              >
                {verifyMsg.ok ? (
                  <CheckCircle2 className="w-4 h-4" />
                ) : (
                  <XCircle className="w-4 h-4" />
                )}
                <span>{verifyMsg.text}</span>
              </div>
            )}
          </div>

          <div className="pt-4 border-t border-[#EAECEF] flex items-center justify-between gap-4 flex-wrap">
            <div>
              <div className="text-[13.5px] font-semibold text-[#0D0D0D] flex items-center gap-1.5">
                <Link className="w-4 h-4 text-[#2563EB]" />
                <span>nxm:// 自动协议注册与浏览器一键唤起</span>
              </div>
              <p className="mt-1 text-[12px] text-[#71717A]">
                桌面端启动时已自动注册 nxm:// 协议；在 Chrome / Edge 打开 Nexus 官方页点击 “Slow Download / Mod Manager Download” 时自动唤起 Star_Modmanager 并走内置多线程分片 + CDN 优选下载安装。
              </p>
            </div>
            <button
              type="button"
              onClick={() => onRegisterNxm(!settings.nxmProtocolRegistered)}
              className={`btn-tactile h-9 px-4 rounded-full text-[12.5px] font-semibold cursor-pointer border ${
                settings.nxmProtocolRegistered
                  ? 'bg-[#ECFDF5] border-[#A7F3D0] text-[#047857]'
                  : 'bg-white border-[#E4E4E7] text-[#18181B] hover:bg-[#F4F4F5]'
              }`}
            >
              {settings.nxmProtocolRegistered ? '已注册 nxm://（点击取消）' : '注册 nxm:// 协议'}
            </button>
          </div>
        </section>

        {/* Activity Log */}
        <section className="rounded-3xl bg-[#FAFAFB] border border-[#EAECEF] p-6 space-y-3">
          <div className="flex items-center gap-2.5">
            <Terminal className="w-4 h-4 text-[#52525B]" />
            <h2 className="text-[15.5px] font-bold text-[#0D0D0D]">操作与部署日志</h2>
          </div>
          <div className="rounded-2xl bg-white border border-[#EAECEF] p-3.5 max-h-[260px] overflow-y-auto space-y-2">
            {logs.map((entry) => (
              <div
                key={entry.id}
                className="flex items-start gap-2.5 text-[12px] leading-relaxed"
              >
                <span className="font-mono-data text-[11px] text-[#9CA3AF] shrink-0 pt-0.5">
                  {new Date(entry.timestamp).toLocaleTimeString('zh-CN', { hour12: false })}
                </span>
                <span
                  className={`w-1.5 h-1.5 rounded-full mt-2 shrink-0 ${
                    entry.level === 'success'
                      ? 'bg-[#059669]'
                      : entry.level === 'warn'
                        ? 'bg-[#D97706]'
                        : entry.level === 'error'
                          ? 'bg-[#E11D48]'
                          : 'bg-[#2563EB]'
                  }`}
                />
                <div className="min-w-0">
                  <span className="text-[#0D0D0D] font-medium">{entry.title}</span>
                  {entry.detail && (
                    <span className="text-[#71717A] ml-2 break-all">{entry.detail}</span>
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
};
