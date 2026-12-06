// 会话交接页 → 本机 IPC 的薄封装。
// 全部走 hostCall：浏览器直开时诚实抛「宿主能力不可用」，不伪造本地数据。
import { hostCall } from '../../desktop/hostBridge.ts';
import type { HandoffPack } from '../../core/memagent/sessionHandoff.ts';
import type {
  SessionAgentCoverage, SessionListFilter, SessionListPage, SessionRecord, SessionSummary, SessionTurn,
} from '../../core/memagent/sessionTypes.ts';

export interface SessionListResp extends Partial<SessionListPage> {
  ok: boolean;
  error?: string;
}

export interface SessionDetailResp {
  ok: boolean;
  session?: SessionRecord;
  turns?: SessionTurn[];
  total_turns?: number;
  turns_hidden?: boolean;
  error?: string;
}

export interface SessionCoverageResp {
  ok: boolean;
  health?: { sessions: number; turns: number; deleted: number; latest_activity_at?: number; earliest_activity_at?: number };
  agents?: SessionAgentCoverage[];
  collector?: {
    running: boolean;
    intervalMs: number;
    last?: { written: number; filtered: number; failed: number; ts: number };
  };
  error?: string;
}

export interface SessionHandoffResp {
  ok: boolean;
  pack?: HandoffPack;
  error?: string;
}

export interface SessionShareResp {
  ok: boolean;
  session?: SessionRecord;
  error?: string;
}

export interface SessionSummarizeResp {
  ok: boolean;
  result?: { source: string; summary?: SessionSummary; warnings?: string[] };
  error?: string;
}

/** 宿主未连接时 hostCall 会抛错；页面统一接成可展示文案。 */
export function hostErrorMessage(e: unknown): string {
  const msg = String((e as Error)?.message ?? e);
  if (/宿主能力不可用|宿主能力缺失|Host bridge|ECONNREFUSED/i.test(msg)) {
    return '桌面端未连接：请从记忆助手客户端打开本页（浏览器直开只能看代码，拿不到会话数据）。';
  }
  return msg;
}

export function listSessions(filter: SessionListFilter = {}): Promise<SessionListResp> {
  return hostCall<SessionListResp>('session:list', [filter]);
}

export function getSession(sessionId: string, opts: { include_turns?: boolean; turn_limit?: number } = {}): Promise<SessionDetailResp> {
  return hostCall<SessionDetailResp>('session:get', [{ session_id: sessionId, ...opts }]);
}

export function getCoverage(): Promise<SessionCoverageResp> {
  return hostCall<SessionCoverageResp>('session:coverage', []);
}

export function getHandoff(args: {
  project_id?: string;
  target_agent?: string;
  query?: string;
  session_ids?: string[];
  budget_tokens?: number;
  include_evidence?: boolean;
}): Promise<SessionHandoffResp> {
  return hostCall<SessionHandoffResp>('session:handoff', [args]);
}

export function shareSession(sessionId: string, patch: { visibility?: string; pinned?: boolean; archived?: boolean }): Promise<SessionShareResp> {
  return hostCall<SessionShareResp>('session:share', [{ session_id: sessionId, ...patch }]);
}

export function summarizeSession(sessionId: string, useLlm = true): Promise<SessionSummarizeResp> {
  return hostCall<SessionSummarizeResp>('session:summarize', [{ session_id: sessionId, use_llm: useLlm }]);
}