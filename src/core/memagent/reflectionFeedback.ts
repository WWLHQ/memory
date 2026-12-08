import { sha256hex } from './sync.ts';
import { McpToolError } from './mcpRecall.ts';
import type { AuditRecord, FeedbackKind, StorageBackend } from './types.ts';

export const FEEDBACK_POLICY_VERSION = 'reflection-feedback-v1';
export type FeedbackSource = 'recall_card' | 'reflect_card' | 'cli' | 'ui' | 'stop_hook';
/** S3-1：撤销/改判走 supersede 事件。'withdraw' 只用于撤销（必须携带 supersedes_event_id），
 *  投影时不计入任何 verdict 标签——被撤销的目标回到「无有效反馈」状态，历史保留。 */
export type FeedbackVerdict = FeedbackKind | 'withdraw';

export interface ReflectionFeedbackEvent {
  event_id: string;
  recall_id: string;
  reflection_id: string | null;
  evidence_ref: string | null;
  mem_id: string;
  target_version: number;
  target_content_hash: string;
  verdict: FeedbackVerdict;
  signal: 'explicit' | 'implicit';
  actor: string;
  source: FeedbackSource;
  idempotency_key: string;
  supersedes_event_id: string | null;
  policy_version: string;
  created_at: number;
  note?: string;
}

export interface FeedbackEventInput {
  /** 召回请求号（非反思卡反馈必填；反思卡反馈由 evidence 行反查，可省略） */
  recall_id?: string;
  reflection_id?: string;
  evidence_ref?: string;
  mem_id: string;
  verdict: FeedbackVerdict;
  signal: 'explicit' | 'implicit';
  actor: string;
  source: FeedbackSource;
  supersedes_event_id?: string;
  note?: string;
}

export type RecordFeedbackResult =
  | { status: 'accepted' | 'duplicate'; event: ReflectionFeedbackEvent }
  | { status: 'stale'; reason: string };

function targetKey(event: Pick<ReflectionFeedbackEvent, 'recall_id' | 'reflection_id' | 'evidence_ref' | 'mem_id' | 'target_version' | 'target_content_hash'>): string {
  return [event.recall_id, event.reflection_id, event.evidence_ref, event.mem_id,
    event.target_version, event.target_content_hash].join('|');
}

function eventId(key: string): string {
  return `evt_${sha256hex(key).slice(0, 32)}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function feedbackEventFromAudit(audit: AuditRecord): ReflectionFeedbackEvent | null {
  if (audit.action !== 'reflection_feedback' || !isRecord(audit.detail.event)) return null;
  const e = audit.detail.event;
  if (typeof e.event_id !== 'string' || typeof e.mem_id !== 'string' || typeof e.recall_id !== 'string'
    || typeof e.actor !== 'string' || typeof e.idempotency_key !== 'string') return null;
  if (e.verdict !== 'confirm' && e.verdict !== 'reject' && e.verdict !== 'disputed' && e.verdict !== 'withdraw') return null;
  if (e.signal !== 'explicit' && e.signal !== 'implicit') return null;
  if (e.signal === 'implicit' && e.verdict !== 'confirm') return null;
  if (e.verdict === 'withdraw' && e.signal !== 'explicit') return null;
  return e as unknown as ReflectionFeedbackEvent;
}

export function projectFeedbackEvents(audits: AuditRecord[]): ReflectionFeedbackEvent[] {
  const events = audits.map(feedbackEventFromAudit).filter((e): e is ReflectionFeedbackEvent => e !== null)
    .sort((a, b) => a.created_at - b.created_at || a.event_id.localeCompare(b.event_id));
  const byId = new Map(events.map((e) => [e.event_id, e]));
  const superseded = new Set(events.map((e) => e.supersedes_event_id).filter((id): id is string => Boolean(id)));
  const explicitTargets = new Set(events.filter((e) => e.signal === 'explicit').map(targetKey));
  const effective = events.filter((e) => byId.has(e.event_id) && !superseded.has(e.event_id)
    && !(e.signal === 'implicit' && explicitTargets.has(targetKey(e))));
  const active = new Map<string, ReflectionFeedbackEvent>();
  for (const event of effective) active.set(targetKey(event), event);
  return [...active.values()];
}

export interface FeedbackProjection {
  strong: Record<string, number>;
  weak: Record<string, number>;
  counts: { explicit: number; implicit: number; confirm: number; reject: number; disputed: number };
}

export function projectFeedback(audits: AuditRecord[], recallId: string): FeedbackProjection {
  const strong: Record<string, number> = {};
  const weak: Record<string, number> = {};
  const counts = { explicit: 0, implicit: 0, confirm: 0, reject: 0, disputed: 0 };
  for (const event of projectFeedbackEvents(audits)) {
    if (event.recall_id !== recallId) continue;
    // S3-1：withdraw 是撤销动作，不是 verdict——不进强弱标签、不计入 verdict 计数
    if (event.verdict === 'withdraw') { counts[event.signal] += 1; continue; }
    const bucket = event.signal === 'implicit' ? weak : strong;
    bucket[event.mem_id] = event.verdict === 'confirm' ? 1 : event.verdict === 'reject' ? 0 : 0;
    counts[event.signal] += 1;
    counts[event.verdict] += 1;
  }
  return { strong, weak, counts };
}

export async function recordFeedbackEvent(
  storage: StorageBackend, input: FeedbackEventInput, now = Date.now(),
): Promise<RecordFeedbackResult> {
  const memory = await storage.getMemory(input.mem_id);
  if (!memory || memory.deleted) return { status: 'stale', reason: 'memory_missing_or_deleted' };
  let reflectionId: string | null = null;
  let sourceRecallId: string | null = null;
  let evidenceVersion: number | undefined;
  let evidenceHash: string | undefined;
  if (input.reflection_id) {
    // S0-4：反思卡反馈的 join 键是「证据行所属的 recall」，不是 reflect 请求号。
    const reflect = (await storage.queryAudit({ request_id: input.reflection_id, action: 'reflect' }))[0];
    if (!reflect || reflect.project_id !== memory.project_id) {
      return { status: 'stale', reason: 'reflection_unavailable' };
    }
    const rows = reflect.detail.evidence_objects;
    const match = Array.isArray(rows) ? rows.find((row) => isRecord(row) && row.mem_id === memory.mem_id
      && (!input.evidence_ref || row.ref === input.evidence_ref)) : null;
    if (!isRecord(match) || typeof match.version !== 'number' || typeof match.content_hash !== 'string') {
      return { status: 'stale', reason: 'evidence_not_in_reflection' };
    }
    const lineage = typeof match.recall_request_id === 'string' && match.recall_request_id
      ? match.recall_request_id
      : (typeof reflect.detail.recall_request_id === 'string' ? reflect.detail.recall_request_id : null);
    if (!lineage) return { status: 'stale', reason: 'evidence_recall_unavailable' };
    const recall = (await storage.queryAudit({ request_id: lineage, action: 'recall' }))[0];
    if (!recall) return { status: 'stale', reason: 'evidence_recall_unavailable' };
    sourceRecallId = lineage;
    evidenceVersion = match.version;
    evidenceHash = match.content_hash;
    reflectionId = input.reflection_id;
  } else {
    if (!input.recall_id) return { status: 'stale', reason: 'recall_id_required' };
    const recall = (await storage.queryAudit({ request_id: input.recall_id, action: 'recall' }))[0];
    if (!recall || recall.project_id !== memory.project_id
      || !Array.isArray(recall.detail.mems) || !recall.detail.mems.includes(memory.mem_id)) {
      return { status: 'stale', reason: 'evidence_not_in_recall' };
    }
    const evidence = recall.detail.evidence_objects;
    const match = Array.isArray(evidence) ? evidence.find((row) => isRecord(row) && row.mem_id === memory.mem_id) : null;
    if (!isRecord(match) || typeof match.version !== 'number' || typeof match.content_hash !== 'string') {
      return { status: 'stale', reason: 'evidence_snapshot_missing' };
    }
    sourceRecallId = input.recall_id;
    evidenceVersion = match.version;
    evidenceHash = match.content_hash;
  }
  if ((evidenceVersion !== undefined && memory.version !== evidenceVersion)
    || (evidenceHash !== undefined && sha256hex(memory.content) !== evidenceHash)) {
    return { status: 'stale', reason: 'target_version_changed' };
  }
  if (!sourceRecallId) return { status: 'stale', reason: 'evidence_recall_unavailable' };
  // S3-1：撤销必须有被撤销的对象——裸 withdraw 不允许，防止「撤销不存在的历史」
  if (input.verdict === 'withdraw' && !input.supersedes_event_id) {
    throw new McpToolError('withdraw 撤销必须携带 supersedes_event_id（指向要撤销的原反馈事件）');
  }
  const eventBase = {
    recall_id: sourceRecallId,
    reflection_id: reflectionId,
    evidence_ref: input.evidence_ref ?? null,
    mem_id: memory.mem_id,
    target_version: memory.version,
    target_content_hash: sha256hex(memory.content),
    verdict: input.verdict,
    signal: input.signal,
    actor: input.actor,
    source: input.source,
  };
  const key = sha256hex(JSON.stringify({ ...eventBase, supersedes_event_id: input.supersedes_event_id ?? null, policy_version: FEEDBACK_POLICY_VERSION }));
  const id = eventId(key);
  const past = (await storage.queryAudit({ action: 'reflection_feedback' }))
    .map(feedbackEventFromAudit).find((e) => e?.event_id === id);
  if (past) return { status: 'duplicate', event: past };
  if (input.supersedes_event_id) {
    const original = (await storage.queryAudit({ action: 'reflection_feedback' }))
      .map(feedbackEventFromAudit).find((e) => e?.event_id === input.supersedes_event_id);
    if (!original || original.actor !== input.actor || targetKey(original) !== targetKey({
      ...eventBase, target_version: memory.version, target_content_hash: eventBase.target_content_hash,
    })) throw new McpToolError('supersedes_event_id 不存在、不属于当前反馈主体或目标版本不一致');
  }
  const event: ReflectionFeedbackEvent = {
    ...eventBase, event_id: id, idempotency_key: key, supersedes_event_id: input.supersedes_event_id ?? null,
    policy_version: FEEDBACK_POLICY_VERSION, created_at: now,
    ...(input.note ? { note: input.note.slice(0, 2_000) } : {}),
  };
  await storage.appendAudit({
    request_id: sourceRecallId, action: 'reflection_feedback', ts: now,
    project_id: memory.project_id, user_id: input.actor, detail: { event },
  });
  return { status: 'accepted', event };
}
