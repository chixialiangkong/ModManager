/** 版本号工具：热更新与日志里共用，纯函数无依赖，方便单测。 */

export function normalizeVersion(raw: string): string {
  return (raw || '').trim().replace(/^v/i, '').split(/[+\s]/)[0];
}

export function versionParts(raw: string): number[] {
  const clean = normalizeVersion(raw);
  const main = clean.split('-')[0];
  return main.split('.').map((n) => {
    const parsed = Number.parseInt(n.replace(/[^0-9]/g, ''), 10);
    return Number.isFinite(parsed) ? parsed : 0;
  });
}

/** 返回 >0 表示 a 比 b 新 */
export function compareVersions(a: string, b: string): number {
  const pa = versionParts(a);
  const pb = versionParts(b);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}
