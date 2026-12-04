// Token 节省率显示口径：先保留两位小数，四舍五入后若变成 100% 但真实值仍小于 100%，
// 显示「<100%」而不是把 99.965% 说成 100%。100% 只在省量真的等于分母时出现。
export function computeSavedPct(saved: number, injected: number): number | null {
  const denom = saved + injected;
  if (!Number.isFinite(saved) || !Number.isFinite(injected) || saved < 0 || injected < 0 || denom <= 0) return null;
  const exact = (saved / denom) * 100;
  if (!Number.isFinite(exact)) return null;
  return Math.min(100, Math.max(0, exact));
}

/** 数字 → 人读百分比（不带 % 号）；调用方自行补 %。 */
export function formatSavedPct(pct: number | null): string {
  if (pct == null) return '未采样';
  if (pct <= 0) return '0';
  if (pct >= 100) return '100';
  const rounded = Math.round(pct * 100) / 100;
  if (rounded >= 100) return '<100';
  // 整数不补 .00；有小数最多保留两位（99.965 → 99.97，62.5 → 62.5）。
  return String(rounded);
}
