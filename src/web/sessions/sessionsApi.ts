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
  /** 服务端按当前账号判定：所有者或管理员才能共享/重新总结。 */
  can_edit?: boolean;
  error?: string;
}

export interface SessionCoverageResp {
  ok: boolean;
  health?: {
    sessions: number; turns: number; deleted: number;
    latest_activity_at?: number; earliest_activity_at?: number;
    pending_summary?: number; failed?: number; storage_bytes?: number;
  };
  agents?: SessionAgentCoverage[];
  /** 已安装但没有可读会话文件的 Agent（真实路径 + 原因，不硬扫）。 */
  unsupported?: Array<{ agent: string; path: string; reason: string }>;
  /** 当前账号可见项目（项目筛选器的真实来源）。 */
  projects?: Array<{ project_id: string; sessions: number }>;
  /** P1 源健康度：只报告数/时间/原因，不含正文。 */
  source_health?: Array<{
    agent: string; last_scan_at?: number; last_nonzero_at?: number; zero_streak_days: number;
    files_seen: number; files_changed: number; turns_new: number; sessions_new: number;
    reason?: string; updated_at: number;
  }>;
  /** 采集源：enabled=目录存在，total=当前默认源总数。 */
  sources?: { enabled: number; total: number };
  collector?: {
    running: boolean;
    intervalMs: number;
    last?: { written: number; filtered: number; failed: number; ts: number };
  };
  error?: string;
}

export interface SessionBackfillStatus {
  running: boolean;
  done: boolean;
  rounds: number;
  turns: number;
  sessionsCreated: number;
  sessionsUpdated: number;
  skipped: string[];
  startedAt?: number;
  finishedAt?: number;
  error?: string;
  note?: string;
}

export interface SessionBackfillResp {
  ok: boolean;
  started?: boolean;
  status?: SessionBackfillStatus;
  error?: string;
}

export interface SessionHandoffResp {
  ok: boolean;
  pack?: HandoffPack;
  /** 服务端用定位字段算好的接手串（含 12 位指纹）；浏览器不重复实现 SHA-256。 */
  takeover_command?: string;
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

export interface SessionExportResp {
  ok: boolean;
  filename?: string;
  json?: string;
  bytes?: number;
  sessions?: number;
  turns?: number;
  error?: string;
}

export interface SessionImportResp {
  ok: boolean;
  imported?: number;
  merged?: number;
  skipped?: number;
  turns_imported?: number;
  warnings?: string[];
  error?: string;
}

/** 宿主未连接时 hostCall 会抛错；页面统一接成可展示文案。 */
export function hostErrorMessage(e: unknown): string {
  const msg = String((e as Error)?.message ?? e);
  if (/宿主能力不可用|宿主能力缺失|Host bridge|ECONNREFUSED/i.test(msg)) {
    return '桌面端未连接：请从客户端打开本页。';
  }
  if (/需要登录|会话已过期|未登录|session.*expired/i.test(msg)) {
    return '请先登录后再查看会话交接。';
  }
  return msg;
}

export function listSessions(filter: SessionListFilter = {}): Promise<SessionListResp> {
  return hostCall<SessionListResp>('session:list', [filter]);
}

export function getSession(sessionId: string, opts: { include_turns?: boolean; turn_limit?: number } = {}): Promise<SessionDetailResp> {
  // preload 契约为 get(sessionId, opts)；iframe 桥透传时必须保持两个位置参数，
  // 否则 sessionId 会被当成对象，主进程判「缺少 session_id」。
  return hostCall<SessionDetailResp>('session:get', [sessionId, opts]);
}

export function getCoverage(): Promise<SessionCoverageResp> {
  return hostCall<SessionCoverageResp>('session:coverage', []);
}

/** 只补历史会话轮次，不动记忆库；独立游标可断点续跑。 */
export function startSessionBackfill(): Promise<SessionBackfillResp> {
  return hostCall<SessionBackfillResp>('session:backfill', []);
}

export function getSessionBackfillStatus(): Promise<{ ok: boolean; status?: SessionBackfillStatus; error?: string }> {
  return hostCall('session:backfillStatus', []);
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

/** P1：遗忘会话（墓碑 + 删除轮次/摘要）；仅 owner/admin。 */
export function forgetSession(sessionId: string, reason = ''): Promise<{ ok: boolean; turns_deleted?: number; already_forgotten?: boolean; error?: string }> {
  return hostCall('session:forget', [{ session_id: sessionId, reason }]);
}

/** P2：导出加密会话包；只含摘要 + 脱敏 L1 轮次。 */
export function exportSessionPack(args: {
  project_id?: string;
  session_ids?: string[];
  password: string;
}): Promise<SessionExportResp> {
  return hostCall<SessionExportResp>('session:exportPack', [args]);
}

/** P2：导入加密会话包；按 session_key 合并，不覆盖本地已有轮次。 */
export function importSessionPack(json: string, password: string): Promise<SessionImportResp> {
  return hostCall<SessionImportResp>('session:importPack', [{ json, password }]);
}
