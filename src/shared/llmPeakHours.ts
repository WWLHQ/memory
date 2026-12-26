// 云端 LLM「高峰时段限用」口径（用户 2026-12-26：DeepSeek 高峰时段限用，默认选中「限用」）。
// 一律北京时间（UTC+08:00）；前后端与测试共用同一判据，不各自写表。

/** 高峰窗口（北京时间小时段，左闭右开）：午间 + 晚间 */
export const PEAK_WINDOWS_BJT: readonly (readonly [number, number])[] = [
  [9, 12],
  [18, 23],
];

export const PEAK_HOURS_LABEL = '北京时间 09:00–12:00、18:00–23:00';

/** 给定时刻是否落在高峰时段；按 UTC+8 换算，不依赖宿主机时区 */
export function isPeakHours(now: number = Date.now()): boolean {
  const bjt = new Date(now + 8 * 60 * 60 * 1000);
  const hour = bjt.getUTCHours();
  return PEAK_WINDOWS_BJT.some(([start, end]) => hour >= start && hour < end);
}

/** 北京时间当天 HH:mm（用于提示/审计，不写死本地时区） */
export function bjtClock(now: number = Date.now()): string {
  const bjt = new Date(now + 8 * 60 * 60 * 1000);
  return `${String(bjt.getUTCHours()).padStart(2, '0')}:${String(bjt.getUTCMinutes()).padStart(2, '0')}`;
}
