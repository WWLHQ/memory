// SessionStore 的行类型与行→领域对象映射（批次159 QUAL-07：从 sessionStore.ts 抽出，纯函数无副作用）
import {
  isSessionStatus,
  isSessionSummarySource,
  isSessionVisibility,
  type HandoffOffer,
  type SessionRecord,
  type SessionTurn,
} from './sessionTypes.ts';

export interface SessionRow {
  session_id: string;
  session_key: string;
  legacy_key: string | null;
  project_id: string;
  owner_user_id: string | null;
  team_id: string | null;
  enterprise_id: string | null;
  source_agent: string;
  native_session_id: string | null;
  source_locator: string | null;
  title: string;
  status: string;
  visibility: string;
  started_at: number | null;
  ended_at: number | null;
  last_activity_at: number;
  turn_count: number;
  user_turn_count: number;
  assistant_turn_count: number;
  legacy: number;
  pinned: number;
  archived_at: number | null;
  summary_json: string | null;
  summary_text: string | null;
  summary_version: number | null;
  summary_source: string | null;
  summary_model: string | null;
  summary_at: number | null;
  summary_confidence: number | null;
  deleted_at: number | null;
  created_at: number;
  updated_at: number;
}

export interface TurnRow {
  turn_id: string;
  session_id: string;
  seq: number;
  role: string;
  content: string;
  content_sha: string;
  ts: number | null;
  chars: number;
  mem_id: string | null;
  meta_json: string | null;
}

export const FALLBACK_TITLE = '（未命名会话）';

export function finiteNumber(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

export function clampInt(v: unknown, min: number, max: number, fallback: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(v)));
}

export function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (m) => `\\${m}`);
}

export function rowToSession(r: SessionRow): SessionRecord {
  return {
    session_id: r.session_id,
    session_key: r.session_key,
    ...(r.legacy_key ? { legacy_key: r.legacy_key } : {}),
    project_id: r.project_id,
    ...(r.owner_user_id ? { owner_user_id: r.owner_user_id } : {}),
    ...(r.team_id ? { team_id: r.team_id } : {}),
    ...(r.enterprise_id ? { enterprise_id: r.enterprise_id } : {}),
    source_agent: r.source_agent,
    ...(r.native_session_id ? { native_session_id: r.native_session_id } : {}),
    ...(r.source_locator ? { source_locator: r.source_locator } : {}),
    title: r.title,
    status: isSessionStatus(r.status) ? r.status : 'active',
    visibility: isSessionVisibility(r.visibility) ? r.visibility : 'private',
    ...(r.started_at !== null ? { started_at: r.started_at } : {}),
    ...(r.ended_at !== null ? { ended_at: r.ended_at } : {}),
    last_activity_at: r.last_activity_at,
    turn_count: r.turn_count,
    user_turn_count: r.user_turn_count ?? 0,
    assistant_turn_count: r.assistant_turn_count ?? 0,
    legacy: r.legacy,
    pinned: Number(r.pinned ?? 0) === 1,
    ...(r.archived_at !== null ? { archived_at: r.archived_at } : {}),
    ...(r.summary_json ? { summary_json: r.summary_json } : {}),
    ...(r.summary_text ? { summary_text: r.summary_text } : {}),
    ...(r.summary_version !== null ? { summary_version: r.summary_version } : {}),
    summary_source: isSessionSummarySource(r.summary_source) ? r.summary_source : 'none',
    ...(r.summary_model ? { summary_model: r.summary_model } : {}),
    ...(r.summary_at !== null ? { summary_at: r.summary_at } : {}),
    ...(r.summary_confidence !== null ? { summary_confidence: r.summary_confidence } : {}),
    ...(r.deleted_at !== null ? { deleted_at: r.deleted_at } : {}),
    created_at: r.created_at,
    updated_at: r.updated_at,
  };
}

export function rowToTurn(r: TurnRow): SessionTurn {
  return {
    turn_id: r.turn_id,
    session_id: r.session_id,
    seq: r.seq,
    role: r.role === 'assistant' ? 'assistant' : 'user',
    content: r.content,
    content_sha: r.content_sha,
    ...(r.ts !== null ? { ts: r.ts } : {}),
    chars: r.chars,
    ...(r.mem_id ? { mem_id: r.mem_id } : {}),
    ...(r.meta_json ? { meta_json: r.meta_json } : {}),
  };
}

export interface HandoffOfferRow {
  offer_id: string;
  project_id: string;
  session_ids: string;
  fingerprint: string;
  objective: string;
  target_agent: string | null;
  source_agent: string | null;
  status: string;
  created_at: number;
  taken_at: number | null;
  taken_by: string | null;
}

export function rowToHandoffOffer(r: HandoffOfferRow): HandoffOffer {
  let ids: string[] = [];
  try { const v: unknown = JSON.parse(r.session_ids); if (Array.isArray(v)) ids = v.filter((x): x is string => typeof x === 'string'); } catch { /* 脏行不抛，空数组 */ }
  return {
    offer_id: r.offer_id,
    project_id: r.project_id,
    session_ids: ids,
    fingerprint: r.fingerprint,
    objective: r.objective,
    target_agent: r.target_agent,
    source_agent: r.source_agent,
    status: r.status === 'taken' ? 'taken' : 'pending',
    created_at: r.created_at,
    taken_at: r.taken_at,
    taken_by: r.taken_by,
  };
}
