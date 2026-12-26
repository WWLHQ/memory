// LLM 精炼引擎「自动拨测」的节奏常量（主进程定时器与页面说明共用同一真源）。
// 只拨测启用且前提齐备（有模型名、需密钥的已有密钥）的引擎；高峰时段限用的引擎在高峰时段不自动拨测。
export const LLM_AUTO_PROBE_INTERVAL_MS = 10 * 60_000;
export const LLM_AUTO_PROBE_FIRST_DELAY_MS = 30_000;
export const LLM_AUTO_PROBE_INTERVAL_MINUTES = LLM_AUTO_PROBE_INTERVAL_MS / 60_000;
