// 批次46-3：内核冲突裁决原子 API（方案 §3 / §9.7 + P7 hold）
//
// 红线（不得突破）：
// ① 用户显式给 verdict 才落定；绝不默认 auto_override；resolve_conflicts 只是「是否处理已排队裁决」开关。
// ② dry_run=true 全程零写入：不 putMemory、不 appendAudit、不 vector、不写合并记忆，audit=null。
// ③ 裁决只归档不删除（restore 可回温），不触碰 L0 密文，不回显 content_l0_enc / content_orig / has_l0。
// ④ conflicts_resolved 只数本周期真实落定的冲突对；历史 conflict_resolve 审计不得回放计数。
// ⑤ 单次裁决必须写成对审计（detail 带 old_id + new_id）。
// ⑥ 内核没有 detect_conflicts 检测引擎 → 不伪造 conflict_score / conflict_type，如实为 null。
import { ulid } from './ulid.ts';
import { checkL0ToL1Quality, QUALITY_GATE_VERSION } from './qualityGate.ts';
import { layerSpecOf } from './layerRules.ts';
import { sha256hex } from './sync.ts';
import { DEFAULT_VECTOR_DIM, embedSync } from './vector.ts';
import type {
  AuditAction, AuditRef, ConflictPair, ConflictResolveReq, ConflictResolveResult,
  ConflictVerdict, DecayClass, Memory, StorageBackend,
} from './types.ts';

/** 诚实口径：没有检测引擎，就不输出分数与类型 */
export const CONFLICT_NOTE =
  '冲突来源三种：共享 conflict_id、pending=true 的 conflict_resolve 审计、以及确定性启发式检测'
  + '（同项目/同类别 + 否定极性相反 + 词面 Jaccard≥0.55，类型固定 polarity_mismatch，分数即 Jaccard）。'
  + '启发式只报可解释对，不调用模型、不写库；裁决仍只归档不删除，且绝无自动裁决。';

export const CONFLICT_VERDICTS: readonly ConflictVerdict[] = [
  'auto_override', 'user_confirm', 'merge', 'hold',
];

/** 否定极性检测：只认显式否定词，不做语义推断 */
const NEGATION = /(不|没|无|未|非|禁止|不能|不要|无需|缺省)/g;

function polarity(text: string): 0 | 1 {
  return ((text.match(NEGATION)?.length ?? 0) % 2) as 0 | 1;
}

function tokens(text: string): Set<string> {
  const out = new Set<string>();
  const s = text.toLowerCase().replace(/\s+/g, ' ');
  for (const w of s.match(/[a-z0-9_]{2,}/g) ?? []) out.add(w);
  const cjk = s.replace(/[^\u4e00-\u9fff]/g, '');
  for (let i = 0; i + 1 < cjk.length; i += 1) out.add(cjk.slice(i, i + 2));
  return out;
}

/**
 * 确定性冲突检测（2026-12-10，替代「未实现」）：
 * 只报可解释的一种冲突——**同项目、同类别、内容词面高度重叠但否定极性相反**。
 * 不调用模型、不猜语义；分数是 Jaccard 相似度，类型固定 `polarity_mismatch`。
 * 阈值/上限写死为常量，宁可漏报也不制造假冲突；不写记忆、不自行裁决。
 */
export const CONFLICT_DETECT_MIN_SCORE = 0.55;
/**
 * 词面比较的**全局工作量上限**（token 检查次数）。
 * 为什么必须有：候选对是 O(n²) 的，本机账本 8k+ 条、单组 5k+ 条时会产生上千万对，
 * 旧实现还在内层循环里逐对跑正则 + Set 展开，等于把渲染进程主线程钉死（实测 90%+ CPU、
 * 界面不重绘、鼠标完全无响应）。这里给一个硬预算，超了就停：宁可漏报（本启发式本就
 * 「宁可漏报也不制造假冲突」），也不能让页面卡死。
 */
export const CONFLICT_DETECT_TOKEN_BUDGET = 12_000_000;
export function detectConflicts(
  memories: Memory[],
  opts: { projectId?: string; minScore?: number; limit?: number } = {},
): ConflictPair[] {
  const minScore = opts.minScore ?? CONFLICT_DETECT_MIN_SCORE;
  const limit = opts.limit ?? 50;
  const live = memories.filter((m) => isLive(m) && (!opts.projectId || m.project_id === opts.projectId)
    && (m.content ?? '').trim().length >= 12);
  const byKey = new Map<string, Memory[]>();
  for (const m of live) {
    const key = `${m.project_id}\u0000${m.category}`;
    const arr = byKey.get(key);
    if (arr) arr.push(m); else byKey.set(key, [m]);
  }
  const out: ConflictPair[] = [];
  let budget = CONFLICT_DETECT_TOKEN_BUDGET;
  for (const group of byKey.values()) {
    if (group.length < 2) continue;
    // 极性与词面集合都**按条预计算**：原先在内层 O(n²) 里逐对重算，
    // 单对正文最长可达几十 KB，几百万对正则足以让主线程几分钟不返回。
    const pols = group.map((m) => polarity(m.content));
    // 极性全同 → 一对都不可能成立，连分词都不用做（大账本上这是最省的一步）
    if (!pols.includes(0) || !pols.includes(1)) continue;
    const vecs = group.map((m) => tokens(m.content));
    const sizes = vecs.map((v) => v.size);
    for (let i = 0; i < group.length && out.length < limit; i += 1) {
      for (let j = i + 1; j < group.length && out.length < limit; j += 1) {
        const a = group[i]; const b = group[j];
        if (pols[i] === pols[j]) continue;
        // Jaccard = |A∩B| / |A∪B| ≤ min(|A|,|B|) / max(|A|,|B|)：
        // 比值不够时数学上不可能达标，O(1) 剪枝，不改变任何结果。
        const minSize = sizes[i] <= sizes[j] ? sizes[i] : sizes[j];
        const maxSize = sizes[i] <= sizes[j] ? sizes[j] : sizes[i];
        if (maxSize > 0 && minSize / maxSize < minScore) continue;
        const smaller = sizes[i] <= sizes[j] ? vecs[i] : vecs[j];
        const bigger = smaller === vecs[i] ? vecs[j] : vecs[i];
        // 必要下界：|A∩B| ≥ minScore·|A∪B| ≥ minScore·maxSize
        const need = minScore * maxSize;
        let inter = 0; let checked = 0; let hopeless = false;
        for (const tk of smaller) {
          checked += 1;
          if (bigger.has(tk)) inter += 1;
          // 剩下的 token 全命中也不够 → 提前放弃（同样不改变结果）
          if (inter + (minSize - checked) < need) { hopeless = true; break; }
        }
        budget -= checked;
        if (budget <= 0) return out;
        if (hopeless) continue;
        const union = sizes[i] + sizes[j] - inter;
        const score = union === 0 ? 0 : inter / union;
        if (score < minScore) continue;
        const [oldM, newM] = a.created_at <= b.created_at ? [a, b] : [b, a];
        const id = `auto_cf_${sha256hex(`${oldM.mem_id}|${newM.mem_id}`).slice(0, 16)}`;
        out.push({
          conflict_id: id, old_id: oldM.mem_id, new_id: newM.mem_id, project_id: oldM.project_id,
          conflict_score: Math.round(score * 1000) / 1000, conflict_type: 'polarity_mismatch',
          first_seen_at: Math.max(oldM.created_at, newM.created_at),
          note: '确定性启发式：同项目/同类别且否定极性相反；仅在词面 Jaccard ≥ 阈值时报告，不调用模型',
        });
      }
    }
  }
  return out;
}

const CLAMP_CONFIDENCE = { min: 0.05, max: 1 } as const;
const clampConfidence = (v: number): number =>
  Math.min(CLAMP_CONFIDENCE.max, Math.max(CLAMP_CONFIDENCE.min, v));

function isLive(m: Memory): boolean {
  return !m.deleted
    && m.decay_class !== 'archived'
    && m.decay_class !== 'dormant';
}

/**
 * 真实冲突配对。两种**唯一**数据来源：
 * ① 两条记忆共享非空 conflict_id 且均非 archived/dormant/deleted；
 * ② action='conflict_resolve' 审计中 detail.pending=true 且 old/new 两条记忆仍存在。
 * 对手缺失 / 三条共享同一 conflict_id（歧义）/ 跨项目 → 一律不入队，不伪造对。
 * 历史已落定（pending=false）审计不得回放。
 */
export async function coreListConflicts(
  storage: StorageBackend,
  opts: { projectId?: string } = {},
): Promise<ConflictPair[]> {
  const [mems, audits, memoryOps] = await Promise.all([
    // 2026-12-13：冲突检测要读正文全文（极性与词面 Jaccard），但不需要 embedding/深层原文。
    // 走 conflict 投影：detectConflicts 结果逐字不变，跨进程体积从 76MB 降到 ~17MB。
    storage.listMemoriesLean
      ? storage.listMemoriesLean({}, 'conflict')
      : storage.listMemories({}),
    storage.queryAudit({ action: 'conflict_resolve' }),
    // 冲突首次落账时间只从真实审计推导：feedback disputed 的 memory_op.conflict_pair，
    // 或保持 pending 的 conflict_resolve。没有审计 → null，绝不用记忆 created_at 冒充。
    storage.queryAudit({ action: 'memory_op' }),
  ]);
  const pairs: ConflictPair[] = [];
  const seen = new Set<string>();
  const pairKeys = new Set<string>();
  const pairKey = (a: string, b: string): string => [a, b].sort().join('|');
  const firstSeen = new Map<string, number>();
  const markSeen = (cid: string, ts: number): void => {
    if (!cid || !Number.isFinite(ts)) return;
    const prev = firstSeen.get(cid);
    if (prev === undefined || ts < prev) firstSeen.set(cid, ts);
  };
  for (const a of memoryOps) {
    const d = a.detail as Record<string, unknown>;
    const pair = d.conflict_pair;
    if (!pair || typeof pair !== 'object') continue;
    const cid = (pair as Record<string, unknown>).conflict_id;
    if (typeof cid === 'string' && cid) markSeen(cid, a.ts);
  }
  for (const a of audits) {
    const d = a.detail as Record<string, unknown>;
    if (d.pending !== true) continue;
    const cid = typeof d.conflict_id === 'string' ? d.conflict_id : '';
    if (cid) markSeen(cid, a.ts);
  }

  const push = (cid: string, oldM: Memory, newM: Memory, auditSeenAt: number | null = null): void => {
    if (seen.has(cid)) return;                                   // 路径 1 / 2 同源去重
    if (!isLive(oldM) || !isLive(newM)) return;
    if (oldM.project_id !== newM.project_id) return;            // 跨项目拒绝
    if (opts.projectId && oldM.project_id !== opts.projectId) return; // 项目隔离 / 作用域
    seen.add(cid);
    pairKeys.add(pairKey(oldM.mem_id, newM.mem_id));
    pairs.push({
      conflict_id: cid,
      old_id: oldM.mem_id,
      new_id: newM.mem_id,
      project_id: oldM.project_id,
      conflict_score: null,
      conflict_type: null,
      first_seen_at: firstSeen.get(cid) ?? auditSeenAt,
      note: CONFLICT_NOTE,
    });
  };

  // 路径 1：conflict_id 分组。恰好两条才成一对；一条 = 对手缺失，三条 = 歧义，都不伪造。
  const byCid = new Map<string, Memory[]>();
  for (const m of mems) {
    if (!m.conflict_id || !isLive(m)) continue;
    byCid.set(m.conflict_id, [...(byCid.get(m.conflict_id) ?? []), m]);
  }
  for (const [cid, group] of byCid) {
    if (group.length !== 2) continue;
    const [a, b] = group;
    const aIsOld = a.created_at <= b.created_at;
    push(cid, aIsOld ? a : b, aIsOld ? b : a);
  }

  // 路径 2：转人工 / 保持 pending 的裁决审计
  for (const a of audits) {
    const d = a.detail as Record<string, unknown>;
    if (d.pending !== true) continue;
    if (typeof d.old_id !== 'string' || typeof d.new_id !== 'string') continue;
    const oldM = mems.find((m) => m.mem_id === d.old_id);
    const newM = mems.find((m) => m.mem_id === d.new_id);
    if (!oldM || !newM) continue;
    const cid = typeof d.conflict_id === 'string' && d.conflict_id
      ? d.conflict_id
      : `audit_${a.request_id}`;
    push(cid, oldM, newM, a.ts);
  }

  // 路径 3：确定性检测（2026-12-10）。只追加不覆盖路径 1/2，且不写库；
  // 同一对已有 conflict_id 时由 seen 去重，不会重复入队。
  for (const pair of detectConflicts(mems, { projectId: opts.projectId })) {
    if (seen.has(pair.conflict_id) || pairKeys.has(pairKey(pair.old_id, pair.new_id))) continue;
    seen.add(pair.conflict_id);
    pairKeys.add(pairKey(pair.old_id, pair.new_id));
    pairs.push(pair);
  }

  return pairs;
}

async function auditWrite(
  storage: StorageBackend,
  request_id: string,
  action: AuditAction,
  detail: Record<string, unknown>,
  now: number,
  project_id: string,
): Promise<void> {
  await storage.appendAudit({ request_id, action, ts: now, project_id, detail });
}

/**
 * 原子裁决：一次只处理一对。四条 verdict 语义见方案 §3.1。
 * `dryRun=true` 只演算，不改任何记忆、不写任何审计、不生成合并记忆。
 */
export async function coreResolveConflict(
  req: ConflictResolveReq,
  ctx: { storage: StorageBackend; now: number },
): Promise<ConflictResolveResult> {
  const { storage, now } = ctx;
  const request_id = `req_${ulid(now)}`;
  const dryRun = req.dry_run === true;
  const verdict = req.verdict;

  if (!CONFLICT_VERDICTS.includes(verdict)) {
    throw new Error(`coreResolveConflict.verdict 非法：须为 ${CONFLICT_VERDICTS.join('/')}（禁止默认 auto_override）`);
  }

  const base = {
    verdict, conflict_id: req.conflict_id, old_id: req.old_id, new_id: req.new_id,
    project_id: req.project_id, dry_run: dryRun, request_id,
    note: CONFLICT_NOTE,
  };
  const refused = (reason: string, extra: Record<string, unknown> = {}): ConflictResolveResult => ({
    ...base, ok: false, resolved: false, conflicts_resolved: 0, audit: null,
    reason, ...extra,
  });

  // 先查对手：缺失时如实空态返回（不抛错），也避免端壳用夹具 ID 调用时炸页
  const [oldM, newM] = await Promise.all([
    storage.getMemory(req.old_id),
    storage.getMemory(req.new_id),
  ]);
  if (!oldM || !newM) return refused('对手缺失或记忆已删除：不入队、不伪造对');

  const projectId = (req.project_id ?? '').trim();
  if (!projectId || oldM.project_id !== newM.project_id || oldM.project_id !== projectId) {
    return refused('跨项目 / 越界：两条必须同项目且落在作用域内');
  }
  if (oldM.locked || newM.locked) {
    if (!dryRun) {
      await auditWrite(storage, request_id, 'memory_op', {
        op: 'conflict_resolve', blocked: 'locked', old_id: req.old_id, new_id: req.new_id,
      }, now, projectId);
    }
    return refused('locked 记忆仅 unlock 放行（G4），不计入 resolved', { blocked_locked: true });
  }

  const audit: AuditRef | null = dryRun ? null : { request_id, action: 'conflict_resolve' };
  const pairDetail = {
    conflict_id: req.conflict_id, verdict, old_id: req.old_id, new_id: req.new_id,
  };

  // user_confirm / hold：不改任何记忆状态，保持 pending，只写一条成对审计（非 dry_run）
  if (verdict === 'user_confirm' || verdict === 'hold') {
    if (!dryRun) {
      await auditWrite(storage, request_id, 'conflict_resolve', {
        ...pairDetail, pending: true, resolved: false,
      }, now, projectId);
    }
    return { ...base, ok: true, resolved: false, conflicts_resolved: 0, audit };
  }

  // merge：两条正文各自过 L0→L1 质量门，失败则整组回滚、保持 pending（零记忆写入）。
  // 不用「拼接后再判」：两条各自合法的正文拼成一段后，顿号列举会被段级口径误判为
  // 「助手能力清单段」（qualityGate.ts metaReplyReason），导致合法冲突永远合不掉。
  // 任一不过：dry_run 仍零写入；非 dry_run 留一条可追溯审计，让 UI 的回执能查到账。
  let merged: Memory | undefined;
  if (verdict === 'merge') {
    const oldGate = checkL0ToL1Quality(oldM.content ?? '');
    const newGate = checkL0ToL1Quality(newM.content ?? '');
    if (!oldGate.ok || !newGate.ok) {
      const parts: string[] = [];
      const codes: string[] = [];
      if (!oldGate.ok) { parts.push(`旧值 ${oldGate.reason ?? '未通过'}`); codes.push(`old:${oldGate.code ?? 'unspecified'}`); }
      if (!newGate.ok) { parts.push(`新值 ${newGate.reason ?? '未通过'}`); codes.push(`new:${newGate.code ?? 'unspecified'}`); }
      const reason = `合并内容未通过 L0→L1 质量门（逐条校验）：${parts.join('；')}`;
      if (!dryRun) {
        await auditWrite(storage, request_id, 'memory_op', {
          op: 'conflict_resolve', blocked: 'quality_gate',
          ...pairDetail, reason, quality_gate_codes: codes,
        }, now, projectId);
      }
      return refused(reason, {
        quality_gate_blocked: true,
        quality_gate_codes: codes,
      });
    }
    const contentL1 = `【合并】${oldGate.content} ⟷ ${newGate.content}`;
    merged = {
      mem_id: `merge_${ulid(now)}`,
      project_id: oldM.project_id,
      enterprise_id: oldM.enterprise_id,
      team_id: oldM.team_id,
      category: oldM.category,
      layer: 'L1',
      content: contentL1,
      content_l1: contentL1,
      layer_specs: { L1: `v1:${layerSpecOf('L1').name}` },
      refined_by: 'stub',
      decay_class: 'warm',
      pinned: false,
      locked: false,
      importance: Math.max(oldM.importance ?? 0.5, newM.importance ?? 0.5),
      confidence: 0.6,
      merged_from: [oldM.mem_id, newM.mem_id],
      layers_generated_at: now,
      quality_gate_v: QUALITY_GATE_VERSION,
      sha256: sha256hex(contentL1),
      embedding: embedSync(contentL1, DEFAULT_VECTOR_DIM),
      version: 1,
      created_at: now,
    };
  }

  // 真实落定（两种 verdict 都只归档，不删除；新值在 auto_override 下提升 confidence）
  const archived: DecayClass = 'archived';
  const nextOld: Memory = {
    ...oldM, decay_class: archived, conflict_id: undefined,
    version: oldM.version + 1, updated_at: now,
    ...(merged ? { merged_into: merged.mem_id } : {}),
  };
  const nextNew: Memory = {
    ...newM,
    ...(verdict === 'auto_override'
      ? { confidence: clampConfidence((newM.confidence ?? 0.5) + 0.1) }
      : { decay_class: archived }),
    conflict_id: undefined,
    version: newM.version + 1,
    updated_at: now,
    ...(merged ? { merged_into: merged.mem_id } : {}),
  };

  if (!dryRun) {
    // RISK-08（批次157）：多条 putMemory 任一步失败时补偿回滚已写行，
    // 不允许留下「旧值已归档、新值未归档、conflict_id 已清」的半态；回滚失败保留原错上抛。
    let wroteOld = false;
    let wroteNew = false;
    let wroteMerged = false;
    try {
      await storage.putMemory(nextOld);
      wroteOld = true;
      await storage.putMemory(nextNew);
      wroteNew = true;
      if (merged) {
        await storage.putMemory(merged);
        wroteMerged = true;
        await auditWrite(storage, request_id, 'merge', {
          ...pairDetail, merged_mem_id: merged.mem_id, pending: false,
        }, now, projectId);
      }
      await auditWrite(storage, request_id, 'conflict_resolve', {
        ...pairDetail,
        ...(merged ? { merged_mem_id: merged.mem_id } : {}),
        pending: false, resolved: true,
      }, now, projectId);
    } catch (e) {
      if (wroteMerged && merged) {
        try { await storage.deleteMemory(merged.mem_id); } catch { /* 保留原始错误 */ }
      }
      if (wroteNew) {
        try { await storage.putMemory(newM); } catch { /* 保留原始错误 */ }
      }
      if (wroteOld) {
        try { await storage.putMemory(oldM); } catch { /* 保留原始错误 */ }
      }
      throw e;
    }
  }

  return {
    ...base,
    ok: true,
    resolved: !dryRun,
    conflicts_resolved: dryRun ? 0 : 1,
    audit,
    ...(merged && !dryRun ? { merged_mem_id: merged.mem_id } : {}),
  };
}
