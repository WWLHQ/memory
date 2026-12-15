// 回执协议 ERP-1（ECHO-LOOP v2 · E0）：召回签发确定性回执 → 宿主/桥接/明细页回传 → 幂等消费。
//
// 设计要点（specs/tasks/ECHO-LOOP-V2.md §3）：
//  · 回执 = recall 审计的**函数**（receipt_id 由 recall_id 哈希得出，hits_digest 由本次命中的
//    mem_id@version 列表哈希得出）——服务端不另建一张「已签发回执表」，重启后仍可验证、不可伪造。
//  · 幂等键 = (receipt_id, kind, payload_hash)；重复上报返回 duplicate 且不重复计分。
//  · 过期与跨项目一律拒绝写入，但都回 200 + 明确状态（沿用明细页过期口径，不抛 404）。
//  · 隐私红线：只落哈希与编号。报告里即使带了 answer 原文也**不会**进审计（白名单取字段），
//    审计只记 receipt_id / kind / cited(mem_id) / accepted / reason / idem_key / payload_hash。
import { createHash } from 'node:crypto';
import type { AuditRecord, StorageBackend } from './types.ts';

export const ECHO_RECEIPT_SCHEMA = 'memagent.echo-receipt.v1' as const;

/** 回执有效期（2h）：与明细页票据 TTL 独立，不混用（§3.1） */
export const ECHO_RECEIPT_TTL_MS = 2 * 60 * 60 * 1000;

export const ECHO_RECEIPT_KINDS = [
  'cited',            // S1：回答正文引用了 [n]
  'turn_continued',   // S9 前半：桥接看到召回后同会话继续调用
  'detail_view',      // S5：明细页被真实打开
  'text_feedback',    // S6：文字口令「N 有用/没用」
  'session_end',      // S11：会话结束且窗口内无重问
  'downstream_overlap', // S13：同一实体被更新写入且未嫁接（事实被覆盖）
  'correction',       // S10（E1）：用户 3 轮内说「不对/不是/已经改了」，cited 指明被纠正的命中
] as const;
export type EchoReceiptKind = (typeof ECHO_RECEIPT_KINDS)[number];

export type EchoSignalPolicy = 'auto' | 'ask' | 'silent';

export interface EchoReceipt {
  schema: typeof ECHO_RECEIPT_SCHEMA;
  receipt_id: string;
  recall_id: string;
  project_id: string;
  session_id: string | null;
  turn_id: number | null;
  issued_at: number;
  expires_at: number;
  hits_digest: string;
  signal_policy: EchoSignalPolicy;
}

/** 确定性回执 id：同一 recall_id 重放永远同值（§3.1） */
export function makeReceiptId(recallId: string): string {
  return `rcp_${createHash('sha256').update(String(recallId), 'utf8').digest('hex').slice(0, 32)}`;
}

export function isReceiptId(v: unknown): v is string {
  return typeof v === 'string' && /^rcp_[0-9a-f]{32}$/.test(v);
}

/** 命中摘要：sha256(project_id|mem_id@version 排序列表)，防张冠李戴 */
export function hitsDigest(projectId: string, hits: Array<{ mem_id: string; version?: number }>): string {
  const rows = hits
    .filter((h) => typeof h.mem_id === 'string' && h.mem_id)
    .map((h) => `${h.mem_id}@${typeof h.version === 'number' ? h.version : 0}`)
    .sort();
  return createHash('sha256').update(`${projectId}|${rows.join(',')}`, 'utf8').digest('hex');
}

/** 稳定 JSON 哈希（键排序；只用于幂等键，不做内容比对） */
export function stablePayloadHash(value: unknown): string {
  const canon = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(canon);
    if (v && typeof v === 'object') {
      const out: Record<string, unknown> = {};
      for (const k of Object.keys(v as Record<string, unknown>).sort()) out[k] = canon((v as Record<string, unknown>)[k]);
      return out;
    }
    return v;
  };
  return createHash('sha256').update(JSON.stringify(canon(value ?? null)), 'utf8').digest('hex');
}

/** 回执信号策略：命中且非证据稀薄 → auto；证据稀薄 → ask；未命中 → silent（§4.1 的 E0 子集） */
export function signalPolicyOf(hits: number, evidenceThin: boolean): EchoSignalPolicy {
  if (hits <= 0) return 'silent';
  return evidenceThin ? 'ask' : 'auto';
}

/** 签发：召回成功后由 mcpRecall 调用；与 recall_id 一对一，重放同值 */
export function issueEchoReceipt(input: {
  recallId: string;
  projectId: string;
  hits: Array<{ mem_id: string; version?: number }>;
  sessionId?: string | null;
  turnId?: number | null;
  evidenceThin?: boolean;
  now: number;
}): EchoReceipt {
  return {
    schema: ECHO_RECEIPT_SCHEMA,
    receipt_id: makeReceiptId(input.recallId),
    recall_id: input.recallId,
    project_id: input.projectId,
    session_id: typeof input.sessionId === 'string' && input.sessionId ? input.sessionId : null,
    turn_id: typeof input.turnId === 'number' && Number.isFinite(input.turnId) ? input.turnId : null,
    issued_at: input.now,
    expires_at: input.now + ECHO_RECEIPT_TTL_MS,
    hits_digest: hitsDigest(input.projectId, input.hits),
    signal_policy: signalPolicyOf(input.hits.length, input.evidenceThin === true),
  };
}

/** 从 recall 审计行还原回执；缺 project_id 或结构不可解析 → null（不猜） */
export function receiptFromRecallAudit(
  audit: AuditRecord,
  extra?: { sessionId?: string | null; turnId?: number | null; now?: number },
): EchoReceipt | null {
  if (!audit || audit.action !== 'recall') return null;
  const projectId = typeof audit.project_id === 'string' && audit.project_id ? audit.project_id : '';
  if (!projectId) return null;
  const detail = (audit.detail ?? {}) as Record<string, unknown>;
  const mems = Array.isArray(detail.mems) ? detail.mems.filter((x): x is string => typeof x === 'string') : [];
  const evidence = Array.isArray(detail.evidence_objects)
    ? (detail.evidence_objects as Array<Record<string, unknown>>)
    : [];
  const versionOf = new Map<string, number>();
  for (const row of evidence) {
    const id = typeof row.mem_id === 'string' ? row.mem_id : '';
    if (id && typeof row.version === 'number') versionOf.set(id, row.version);
  }
  const issuedAt = typeof audit.ts === 'number' ? audit.ts : 0;
  if (issuedAt <= 0) return null;
  return {
    schema: ECHO_RECEIPT_SCHEMA,
    receipt_id: makeReceiptId(audit.request_id),
    recall_id: audit.request_id,
    project_id: projectId,
    session_id: typeof extra?.sessionId === 'string' && extra.sessionId ? extra.sessionId : null,
    turn_id: typeof extra?.turnId === 'number' && Number.isFinite(extra.turnId) ? extra.turnId : null,
    issued_at: issuedAt,
    expires_at: issuedAt + ECHO_RECEIPT_TTL_MS,
    hits_digest: hitsDigest(projectId, mems.map((id) => ({ mem_id: id, version: versionOf.get(id) }))),
    signal_policy: signalPolicyOf(mems.length, detail.evidence_thin === true),
  };
}

/** 报告体（外部输入）：只认白名单字段，其余原样忽略 */
export interface EchoReceiptReport {
  receipt_id?: unknown;
  recall_id?: unknown;
  kind?: unknown;
  project_id?: unknown;
  cited?: unknown;
  session_id?: unknown;
  turn_id?: unknown;
  payload?: unknown;
}

export type ReceiptConsumeStatus =
  | 'accepted'
  | 'duplicate'
  | 'expired'
  | 'cross_project'
  | 'unknown_receipt'
  | 'invalid';

export interface ReceiptConsumeResult {
  status: ReceiptConsumeStatus;
  receipt: EchoReceipt | null;
  /** 规范化后的 mem_id 列表（序号已按本次命中映射；空数组 = 未引用具体条目） */
  cited: string[];
  idem_key: string | null;
  reason: string;
}

/** 载荷白名单：只允许哈希/位图/分数，**永远不接收回答原文** */
const PAYLOAD_WHITELIST = new Set(['answer_hash', 'overlap_bits', 'score']);

function sanitizePayload(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!PAYLOAD_WHITELIST.has(k)) continue;
    if (k === 'answer_hash') {
      if (typeof v === 'string' && /^[0-9a-f]{16,64}$/i.test(v)) out[k] = v.toLowerCase();
    } else if (k === 'overlap_bits') {
      if (typeof v === 'number' && Number.isInteger(v) && v >= 0) out[k] = v;
    } else if (typeof v === 'number' && Number.isFinite(v)) {
      out[k] = v;
    }
  }
  return out;
}

/** cited 规范化：接受 1-based 序号（number 或数字串）或 mem_id；不认识的条目如实拒绝，不猜 */
function normalizeCited(raw: unknown, memIds: string[]): { ok: boolean; cited: string[] } {
  if (raw === undefined || raw === null) return { ok: true, cited: [] };
  if (!Array.isArray(raw)) return { ok: false, cited: [] };
  const out: string[] = [];
  for (const item of raw) {
    let memId: string | null = null;
    if (typeof item === 'number' && Number.isInteger(item)) {
      memId = item >= 1 && item <= memIds.length ? memIds[item - 1] : null;
    } else if (typeof item === 'string') {
      const t = item.trim();
      if (/^\d+$/.test(t)) {
        const idx = Number(t);
        memId = idx >= 1 && idx <= memIds.length ? memIds[idx - 1] : null;
      } else if (memIds.includes(t)) {
        memId = t;
      }
    }
    if (!memId) return { ok: false, cited: [] };
    if (!out.includes(memId)) out.push(memId);
  }
  return { ok: true, cited: out };
}

/**
 * 消费一条回执。所有写盘都在这里完成：
 *  · 成功/重复都会落 `echo_receipt` 审计（重复带 duplicate:true，便于核对上报风暴）；
 *  · 过期/跨项目/未知回执**零写入**（不制造噪声账本，调用方拿到状态自己处理）。
 */
export async function consumeEchoReceipt(
  storage: StorageBackend,
  report: EchoReceiptReport,
  now: number = Date.now(),
): Promise<ReceiptConsumeResult> {
  const kind = report.kind;
  if (typeof kind !== 'string' || !(ECHO_RECEIPT_KINDS as readonly string[]).includes(kind)) {
    return { status: 'invalid', receipt: null, cited: [], idem_key: null, reason: 'kind_invalid' };
  }
  if (!isReceiptId(report.receipt_id)) {
    return { status: 'invalid', receipt: null, cited: [], idem_key: null, reason: 'receipt_id_invalid' };
  }
  const recallId = typeof report.recall_id === 'string' && report.recall_id.trim() ? report.recall_id.trim() : '';
  if (!recallId) {
    // 回执 id 是 recall_id 的单向哈希，无法反推；缺 recall_id 一律判未知，不猜。
    return { status: 'unknown_receipt', receipt: null, cited: [], idem_key: null, reason: 'recall_id_missing' };
  }
  if (makeReceiptId(recallId) !== report.receipt_id) {
    return { status: 'unknown_receipt', receipt: null, cited: [], idem_key: null, reason: 'receipt_not_derivable' };
  }
  let audit: AuditRecord | null = null;
  try {
    const rows = await storage.queryAudit({ action: 'recall', request_id: recallId });
    audit = rows.length ? rows[0] : null;
  } catch {
    audit = null;
  }
  if (!audit) {
    return { status: 'unknown_receipt', receipt: null, cited: [], idem_key: null, reason: 'recall_audit_missing' };
  }
  const receipt = receiptFromRecallAudit(audit, {
    sessionId: typeof report.session_id === 'string' ? report.session_id : null,
    turnId: typeof report.turn_id === 'number' ? report.turn_id : null,
    now,
  });
  if (!receipt) {
    return { status: 'unknown_receipt', receipt: null, cited: [], idem_key: null, reason: 'receipt_unresolvable' };
  }
  const projectId = typeof report.project_id === 'string' ? report.project_id : '';
  if (projectId && projectId !== receipt.project_id) {
    return { status: 'cross_project', receipt, cited: [], idem_key: null, reason: 'project_mismatch' };
  }
  if (now > receipt.expires_at) {
    return { status: 'expired', receipt, cited: [], idem_key: null, reason: 'ttl_exceeded' };
  }
  const detail = (audit.detail ?? {}) as Record<string, unknown>;
  const memIds = Array.isArray(detail.mems) ? detail.mems.filter((x): x is string => typeof x === 'string') : [];
  const cited = normalizeCited(report.cited, memIds);
  if (!cited.ok) {
    return { status: 'invalid', receipt, cited: [], idem_key: null, reason: 'cited_unknown' };
  }
  const payload = sanitizePayload(report.payload);
  const payloadHash = stablePayloadHash(payload);
  const idemKey = `${receipt.receipt_id}:${kind}:${payloadHash}`;
  let existing: AuditRecord[] = [];
  try {
    existing = await storage.queryAudit({ action: 'echo_receipt', request_id: receipt.recall_id });
  } catch {
    existing = [];
  }
  const dup = existing.find((a) => (a.detail as { idem_key?: unknown }).idem_key === idemKey);
  if (dup) {
    return { status: 'duplicate', receipt, cited: cited.cited, idem_key: idemKey, reason: 'idem_key_exists' };
  }
  try {
    await storage.appendAudit({
      request_id: receipt.recall_id,
      action: 'echo_receipt',
      project_id: receipt.project_id,
      ts: now,
      detail: {
        receipt_id: receipt.receipt_id,
        kind,
        cited: cited.cited,
        accepted: true,
        reason: 'ok',
        idem_key: idemKey,
        payload_hash: payloadHash,
        session_id: receipt.session_id,
        turn_id: receipt.turn_id,
        signal_policy: receipt.signal_policy,
      },
    });
  } catch {
    // 审计落盘失败 = 回执没有被记录；如实返回，不宣称 accepted。
    return { status: 'invalid', receipt, cited: cited.cited, idem_key: idemKey, reason: 'audit_write_failed' };
  }
  return { status: 'accepted', receipt, cited: cited.cited, idem_key: idemKey, reason: 'ok' };
}

/** 回执缺口（覆盖率分母用）：只记客户端与原因，不记正文 */
export async function recordCoverageGap(
  storage: StorageBackend,
  input: { client_id: string; reason: 'no_hook' | 'no_bridge' | 'expired' | 'cross_project' | 'unknown_receipt' | 'invalid'; recall_id?: string },
  now: number = Date.now(),
): Promise<void> {
  try {
    await storage.appendAudit({
      request_id: `gap_${now}_${stablePayloadHash(input).slice(0, 8)}`,
      action: 'coverage_gap',
      ts: now,
      detail: {
        client_id: input.client_id || 'unknown',
        reason: input.reason,
        ...(input.recall_id ? { recall_id: input.recall_id } : {}),
      },
    });
  } catch {
    /* 缺口统计是旁路，失败不影响召回 */
  }
}
