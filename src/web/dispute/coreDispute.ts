// 冲突裁决页（REQ-006 / P7）接真内核：队列与裁决**全部下沉到内核原子 API**（批次46-3）。
// - 配对：coreListConflicts() 只读真实账本（共享 conflict_id / pending=true 审计 / detectConflicts 确定性启发式），
//   对手缺失、歧义、跨项目一律不入队；未命中启发式时 score/type 仍如实为 null。
// - 裁决：coreResolveConflict() 负责四 verdict + 成对审计 + 作用域 / locked 门禁。
//   端壳不再自行 _memoryOp / write，也不再硬编码 project_id:'P1' 与 conflict_score:0.8。
// 页面数据真相 = 内核账本；空账本 → 诚实空态，绝不注入演示/种子冲突。
import type { StorageBackend } from '../../core/memagent/types.ts';
import { coreListConflicts, coreResolveConflict } from '../../core/memagent/conflict.ts';
import { getKernelStorage } from '../kernel.ts';
import type { ConflictRecord, Verdict } from './types.ts';

const DAY = 24 * 3600 * 1000;

/** 测试可注入自己的 storage，避免污染全局 kernel 单例；页面缺省用真实内核账本 */
export interface DisputeCtx {
  storage: StorageBackend;
}

function getCtx(): DisputeCtx {
  return { storage: getKernelStorage() };
}

/** 内核真实配对 → UI 模型（正文/confidence 仍从账本读，不回显 L0 密文） */
export async function coreConflicts(ctx: DisputeCtx = getCtx()): Promise<ConflictRecord[]> {
  const { storage } = ctx;
  const [pairs, mems] = await Promise.all([
    coreListConflicts(storage),
    // 2026-12-13：这里只需要正文与分类/置信度（展示 + 配对回溯），同样走冲突投影（正文全文、去向量）
    storage.listMemoriesLean
      ? storage.listMemoriesLean({}, 'conflict')
      : storage.listMemories({}),
  ]);
  const out: ConflictRecord[] = [];
  for (const pair of pairs) {
    const oldM = mems.find((m) => m.mem_id === pair.old_id);
    const newM = mems.find((m) => m.mem_id === pair.new_id);
    if (!oldM || !newM) continue; // 对手缺失 → 不伪造对
    // 冲突首次记录时间只认内核审计；没有就如实 null，不回退旧记忆 created_at
    const createdAt = pair.first_seen_at ?? null;
    out.push({
      id: pair.conflict_id,
      old_id: oldM.mem_id,
      new_id: newM.mem_id,
      old_content: oldM.content ?? '',
      new_content: newM.content ?? '',
      old_confidence: oldM.confidence ?? null,
      new_confidence: newM.confidence ?? null,
      // 内核无 detect_conflicts 检测引擎：如实 null，不再硬编码 0.8 / 按正文猜类型
      conflict_type: pair.conflict_type as ConflictRecord['conflict_type'],
      conflict_score: pair.conflict_score,
      dispute_flag: true,
      overdue_days: createdAt === null ? null : Math.max(0, Math.floor((Date.now() - createdAt) / DAY)),
      created_at: createdAt === null ? null : new Date(createdAt).toISOString(),
    });
  }
  return out.sort((x, y) => (y.overdue_days ?? -1) - (x.overdue_days ?? -1));
}

/** 裁决历史行（参考稿底部「裁决历史」表）：全部来自账本 conflict_resolve 成对审计 */
export interface ConflictHistoryRow {
  request_id: string;
  verdict: Verdict;
  /** 内核写审计时的真实态：pending=true 表示未落定（user_confirm/hold） */
  pending: boolean;
  resolved: boolean;
  merged_mem_id?: string;
  old_id: string;
  new_id: string;
  conflict_id?: string;
  ts: number;
  /** 如实描述审计内容，供表格 note 列展示 */
  note: string;
}

/** 表格「说明」列统一用设计稿短句，不把 pending/deprecated 等内部词暴露给用户 */
export function verdictNote(v: Verdict, merged?: string): string {
  const notes: Record<Verdict, string> = {
    auto_override: '旧值归档，新值置信 +0.1',
    user_confirm: '保留旧值，新值挂争议',
    merge: '两条归档，生成合并记忆',
    hold: '维持争议，等待后续处理',
  };
  if (v === 'merge' && merged) return `两条归档，合并为 ${merged}`;
  return notes[v];
}

/** 读账本里真实的裁决历史（最新在前）；不补演示行，空账本返回空数组 */
export async function coreConflictHistory(ctx: DisputeCtx = getCtx()): Promise<ConflictHistoryRow[]> {
  const audits = await ctx.storage.queryAudit({ action: 'conflict_resolve' });
  const out: ConflictHistoryRow[] = [];
  for (const a of audits) {
    const d = (a.detail ?? {}) as Record<string, unknown>;
    const verdict = d.verdict;
    if (verdict !== 'auto_override' && verdict !== 'user_confirm' && verdict !== 'merge' && verdict !== 'hold') continue;
    const pending = d.pending === true;
    const resolved = d.resolved === true;
    const merged = typeof d.merged_mem_id === 'string' ? d.merged_mem_id : undefined;
    out.push({
      request_id: a.request_id,
      verdict,
      pending,
      resolved,
      merged_mem_id: merged,
      old_id: typeof d.old_id === 'string' ? d.old_id : '',
      new_id: typeof d.new_id === 'string' ? d.new_id : '',
      conflict_id: typeof d.conflict_id === 'string' ? d.conflict_id : undefined,
      ts: a.ts,
      note: verdictNote(verdict, merged),
    });
  }
  return out.sort((x, y) => y.ts - x.ts);
}

export interface VerdictOutcome {
  kernel_request_ids: string[];
  merged_mem_id?: string;
  /** 内核是否接受本次裁决（对手缺失/作用域不符/locked 等会被拒绝） */
  ok: boolean;
  /** 是否真实落定（user_confirm/hold 与拒绝均为 false，不得当作已解决） */
  resolved: boolean;
  /** 内核拒绝/未落定的真实原因（原样展示，不编造成功） */
  reason?: string;
  note: string;
}

/** 单次裁决 = 一次内核原子调用；project_id 取两条记忆的真实归属，不硬编码 */
export async function coreVerdict(
  rec: ConflictRecord,
  v: Verdict,
  ctx: DisputeCtx = getCtx(),
): Promise<VerdictOutcome> {
  const { storage } = ctx;
  const stripV = (id: string) => id.split('@')[0];
  const oldId = stripV(rec.old_id);
  const newId = stripV(rec.new_id);
  const oldM = await storage.getMemory(oldId);
  const r = await coreResolveConflict({
    old_id: oldId,
    new_id: newId,
    conflict_id: rec.id,
    // 对手缺失时传空串：内核会先如实返回「对手缺失」而不抛错（保住页面 toast 行为）
    project_id: oldM?.project_id ?? '',
    verdict: v,
  }, { storage, now: Date.now() });
  return {
    kernel_request_ids: [r.request_id],
    merged_mem_id: r.merged_mem_id,
    ok: r.ok,
    resolved: r.resolved,
    reason: r.reason,
    note: r.note,
  };
}
