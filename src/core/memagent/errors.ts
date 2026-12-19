// memagent-core 错误码（§6，各端统一处理）
import type { ErrorCode } from './types.ts';

export class MemAgentError extends Error {
  readonly code: ErrorCode;
  readonly detail: Record<string, unknown>;

  constructor(code: ErrorCode, msg: string, detail: Record<string, unknown> = {}) {
    super(`[${code}] ${msg}`);
    this.name = 'MemAgentError';
    this.code = code;
    this.detail = detail;
  }
}

/**
 * 批次41-W：这条错误是不是「L0 写密钥没解锁」？
 * 必须同时认 code 与文本——内核在主进程/渲染进程两侧抛出，跨 IPC 与审计后只剩
 * `[E_L0_LOCKED] …` 这句消息字符串（采集器就是把 message 写进审计 detail.error），
 * 只看 code 会把这类失败误判成普通写失败。
 * 这是唯一判据，采集器 / 端壳 / 首页异常派生都调它，不允许各处再各写一份正则。
 *
 * 批次149（BUG-05）：「写密钥在内存但加密失败」**不是**未解锁。
 * 旧实现在 memories.ts 里把它重包成 E_L0_LOCKED，于是 pending 重放按「仍锁定」处理，
 * 不计 attempts、不留 last_error → 条目既不暴露病因也永不进死信。现在 coreWrite 直接抛
 * E_L0_SEAL_FAILED，code 分支天然判否；**文本分支必须显式排除**：旧版本写进审计与
 * pending.last_error 的是 `[E_L0_LOCKED] L0 加密失败：…`（升级前的持久化残档），
 * 只按 code 判会把这类历史条目继续当「仍锁定」静默重试。
 */
export function isL0LockedError(e: unknown): boolean {
  if (e instanceof MemAgentError) return e.code === 'E_L0_LOCKED';
  return isL0LockedText(`${String((e as Error | null)?.message ?? '')} ${String((e as { code?: unknown } | null)?.code ?? '')}`);
}

/** 批次41-W：已经只剩字符串时（审计 detail.error、日志行）的同一条判据 */
export function isL0LockedText(text: string): boolean {
  // 先排除「加密失败」这一类：它带着 E_L0_SEAL_FAILED 标记或固定的失败前缀
  if (text.includes('E_L0_SEAL_FAILED') || text.includes('L0 加密失败')) return false;
  return text.includes('E_L0_LOCKED');
}
