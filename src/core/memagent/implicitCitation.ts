// T3（2026-11-29）：隐式采信自动提交 —— 把「回答引用了 [n]」变成不可变弱信号事件。
//
// 边界（与 docs 一致）：
//   · 只写 reflection_feedback 事件（signal='implicit'），不改 trust / 温度 / 生命周期 / 强化计数；
//   · 必须能归因到具体召回（recall_id 内的 evidence_objects 必须含该 mem_id 与当时版本）；
//   · 同一召回 + 记忆 + 版本幂等去重（recordFeedbackEvent 自带），重复调用不增长计数；
//   · 编号越界、无引用、召回已失配一律跳过并如实回 reason，不伪造。
import type { StorageBackend } from './types.ts';
import { recordFeedbackEvent } from './reflectionFeedback.ts';

export interface CitedHit {
  /** 回显卡里的 1-based 编号 */
  index: number;
  mem_id: string;
}

/**
 * 从回答文本里抽取 `[n]` 引用编号（1-based，去重，按首次出现排序）。
 * 只认方括号内纯数字：`[1]`、`[1,2]` 拆成 1 和 2；`[n]`、`[abc]` 一律忽略。
 */
export function extractCitedIndices(answer: string, hitCount: number): number[] {
  const out: number[] = [];
  const seen = new Set<number>();
  const re = /\[(\d{1,3}(?:\s*[,，]\s*\d{1,3})*)\]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(answer)) !== null) {
    for (const part of m[1].split(/[,，]/)) {
      const n = Number(part.trim());
      if (!Number.isInteger(n) || n < 1 || n > hitCount || seen.has(n)) continue;
      seen.add(n);
      out.push(n);
    }
  }
  return out.sort((a, b) => a - b);
}

/** 把编号映射到本次召回的 mem_id；越界编号直接剔除（不猜、不补位）。 */
export function citedHits(answer: string, hits: Array<{ mem_id: string }>): CitedHit[] {
  return extractCitedIndices(answer, hits.length).map((index) => ({
    index,
    mem_id: hits[index - 1].mem_id,
  }));
}

export interface ImplicitSubmitResult {
  submitted: string[];
  duplicates: string[];
  skipped: Array<{ mem_id: string; reason: string }>;
}

/**
 * 为回答里引用的每条命中提交一次 implicit 弱信号。
 * 幂等：同一召回 + 记忆 + 版本重复提交返回 duplicate，不重复计数。
 */
export async function submitCitedImplicitFeedback(
  storage: StorageBackend,
  input: {
    recallId: string;
    answer: string;
    hits: Array<{ mem_id: string }>;
    actor: string;
    /** 调用方身份（写进事件 actor 之外的可读来源），缺省 stop_hook */
    client?: string;
  },
): Promise<ImplicitSubmitResult> {
  const result: ImplicitSubmitResult = { submitted: [], duplicates: [], skipped: [] };
  for (const hit of citedHits(input.answer, input.hits)) {
    const r = await recordFeedbackEvent(storage, {
      recall_id: input.recallId,
      mem_id: hit.mem_id,
      verdict: 'confirm',
      signal: 'implicit',
      actor: input.actor,
      source: 'stop_hook',
      note: input.client ? `cited:${clientTag(input.client)}` : 'cited',
    });
    if (r.status === 'accepted') result.submitted.push(hit.mem_id);
    else if (r.status === 'duplicate') result.duplicates.push(hit.mem_id);
    else result.skipped.push({ mem_id: hit.mem_id, reason: r.status === 'stale' ? r.reason : 'unknown' });
  }
  return result;
}

function clientTag(client: string): string {
  return client.trim().slice(0, 40) || 'unknown';
}
