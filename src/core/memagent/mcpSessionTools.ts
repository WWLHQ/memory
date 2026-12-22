// 会话共享 MCP 工具（Phase 2）：HTTP 8204 与 TCP 8202 共用这一份实现，避免两端漂移。
//
// 工具：list_sessions / get_session / handoff_context / share_session
// 红线：
//   · 任何返回都不含 L0 密文；team 可见性只给摘要，不给逐轮正文；
//   · private 会话只对 owner/admin 可见；
//   · handoff_context 是召回等价入口：同时写一条 source='handoff' 的 recall 审计 + session_handoff 审计；
//   · 审计只记 id/计数/哈希，不记正文。
import { ulid } from './ulid.ts';
import { estTokens } from './recallInsight.ts';
import { McpToolError } from './mcpRecall.ts';
import {
  projectInScope,
  sessionInAccountScope,
  sessionTurnsReadable,
  type ScopeAccount,
} from './mcpAuth.ts';
import {
  isSessionStatus,
  isSessionVisibility,
  type SessionRecord,
  type SessionStatus,
  type SessionSummary,
  type SessionTurn,
} from './sessionTypes.ts';
import type { SessionStore } from './sessionStore.ts';
import type { SessionSummaryAuditEvent } from './sessionSummary.ts';
import { parseStoredSummary, summarizeSession, summaryExcerpt } from './sessionSummary.ts';
import { buildHandoffPack, type HandoffPack } from './sessionHandoff.ts';
import { takeoverFingerprint } from './takeoverCommand.ts';
import type { StorageBackend } from './types.ts';

export interface SessionToolDeps {
  /** 摘要审计回调（handoff 即时补摘要时用） */
  onSummaryAudit?: (event: SessionSummaryAuditEvent) => void | Promise<void>;
}

export interface SessionPublicView {
  session_id: string;
  project_id: string;
  source_agent: string;
  title: string;
  status: string;
  visibility: string;
  turn_count: number;
  user_turn_count: number;
  assistant_turn_count: number;
  last_activity_at: number;
  started_at?: number;
  ended_at?: number;
  summary_source: string;
  summary_confidence?: number;
  summary_at?: number;
  summary_excerpt: string;
  decision_count: number;
  open_task_count: number;
  pinned: boolean;
}

function requireStore(store: SessionStore | null | undefined): SessionStore {
  if (!store) throw new McpToolError('会话存储未装配：请确认桌面端已启动且 session store 初始化成功');
  return store;
}

function publicView(s: SessionRecord): SessionPublicView {
  const summary = parseStoredSummary(s.summary_json);
  return {
    session_id: s.session_id,
    project_id: s.project_id,
    source_agent: s.source_agent,
    title: s.title,
    status: s.status,
    visibility: s.visibility,
    turn_count: s.turn_count,
    user_turn_count: s.user_turn_count,
    assistant_turn_count: s.assistant_turn_count,
    last_activity_at: s.last_activity_at,
    ...(s.started_at !== undefined ? { started_at: s.started_at } : {}),
    ...(s.ended_at !== undefined ? { ended_at: s.ended_at } : {}),
    summary_source: s.summary_source,
    ...(typeof s.summary_confidence === 'number' ? { summary_confidence: s.summary_confidence } : {}),
    ...(s.summary_at !== undefined ? { summary_at: s.summary_at } : {}),
    summary_excerpt: summaryExcerpt(s, 180),
    decision_count: summary?.decisions.length ?? 0,
    open_task_count: summary?.next_actions.length ?? 0,
    pinned: s.pinned === true,
  };
}

function publicTurn(t: SessionTurn): { turn_id: string; seq: number; role: string; content: string; ts?: number } {
  return {
    turn_id: t.turn_id,
    seq: t.seq,
    role: t.role,
    content: t.content,
    ...(t.ts !== undefined ? { ts: t.ts } : {}),
  };
}

function parseSince(v: unknown): number | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  if (typeof v === 'number' && Number.isFinite(v)) return Math.trunc(v);
  if (typeof v === 'string') {
    // 兼容 JSON 客户端把毫秒时间戳序列化成字符串
    if (/^\d{10,16}$/.test(v.trim())) {
      const n = Number(v.trim());
      if (Number.isFinite(n)) return Math.trunc(n);
    }
    const t = Date.parse(v);
    if (Number.isFinite(t)) return t;
  }
  throw new McpToolError('list_sessions.since 须为毫秒时间戳或 ISO/YYYY-MM-DD 日期字符串');
}

function clampInt(v: unknown, min: number, max: number, fallback: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(v)));
}

async function collectVisible(
  store: SessionStore,
  account: ScopeAccount,
  filter: { project_id?: string; agent?: string; status?: SessionStatus; since?: number; query?: string },
): Promise<SessionRecord[]> {
  const out: SessionRecord[] = [];
  let offset = 0;
  for (let page = 0; page < 12; page++) {
    const p = store.listSessions({
      ...filter,
      // B-22：租户/可见性谓词下推 SQL，不可见记录不再占据分页窗口；total 用数据库真值。
      account,
      limit: 200,
      offset,
    });
    for (const s of p.items) if (sessionInAccountScope(s, account)) out.push(s);
    if (!p.hasMore) break;
    offset += p.items.length;
  }
  return out;
}

/** list_sessions：只列可见会话摘要，不含原文/轮次。 */
export async function runListSessionsTool(
  store: SessionStore | null | undefined,
  args: Record<string, unknown>,
  account: ScopeAccount,
): Promise<Record<string, unknown>> {
  const s = requireStore(store);
  const projectId = typeof args.project_id === 'string' && args.project_id.trim() ? args.project_id.trim() : undefined;
  if (projectId && !projectInScope(account, projectId)) {
    throw new McpToolError(`当前 MCP 令牌作用域不含项目 ${projectId}（会话列表权限校验）`);
  }
  const agent = typeof args.agent === 'string' && args.agent.trim() ? args.agent.trim() : undefined;
  const statusRaw = typeof args.status === 'string' ? args.status.trim() || undefined : undefined;
  if (statusRaw !== undefined && !isSessionStatus(statusRaw)) {
    throw new McpToolError('list_sessions.status 须为 active/idle/closed/error');
  }
  const since = parseSince(args.since);
  const query = typeof args.query === 'string' && args.query.trim() ? args.query.trim() : undefined;
  const limit = clampInt(args.limit, 1, 100, 20);
  const offset = clampInt(args.offset, 0, Number.MAX_SAFE_INTEGER, 0);
  const rows = await collectVisible(s, account, {
    ...(projectId ? { project_id: projectId } : {}),
    ...(agent ? { agent } : {}),
    ...(statusRaw ? { status: statusRaw } : {}),
    ...(since !== undefined ? { since } : {}),
    ...(query ? { query } : {}),
  });
  rows.sort((a, b) => b.last_activity_at - a.last_activity_at || b.created_at - a.created_at);
  const page = rows.slice(offset, offset + limit);
  return {
    ok: true,
    project_id: projectId ?? null,
    total: rows.length,
    limit,
    offset,
    has_more: offset + page.length < rows.length,
    items: page.map(publicView),
  };
}

/** get_session：摘要 + 脱敏轮次（team 只给摘要）。 */
export async function runGetSessionTool(
  store: SessionStore | null | undefined,
  storage: StorageBackend,
  args: Record<string, unknown>,
  account: ScopeAccount,
  deps: SessionToolDeps = {},
): Promise<Record<string, unknown>> {
  const s = requireStore(store);
  const sid = typeof args.session_id === 'string' ? args.session_id.trim() : '';
  if (!sid) throw new McpToolError('get_session.session_id 必填');
  const base = s.getSession(sid, { includeTurns: false });
  if (!base) throw new McpToolError(`会话不存在或已删除：${sid}`);
  if (!sessionInAccountScope(base.session, account)) {
    throw new McpToolError('当前 MCP 令牌无权访问该会话（可见性/租户边界）');
  }
  let session = base.session;
  let summary = parseStoredSummary(session.summary_json);
  const summaryWarnings: string[] = [];
  if (!summary || session.summary_source === 'none') {
    const r = await summarizeSession(s, sid, { useLlm: false, onAudit: deps.onSummaryAudit });
    if (r) {
      summary = r.summary;
      summaryWarnings.push(...r.warnings);
      session = s.getSession(sid, { includeTurns: false })?.session ?? session;
    }
  }
  const includeTurns = args.include_turns !== false;
  const canReadTurns = sessionTurnsReadable(session, account);
  const turnLimit = clampInt(args.turn_limit, 1, 100, 80);
  const turnStart = typeof args.turn_start === 'number' && Number.isFinite(args.turn_start)
    ? Math.max(0, Math.trunc(args.turn_start))
    : undefined;
  const detail = includeTurns && canReadTurns
    ? s.getSession(sid, { includeTurns: true, turnLimit, ...(turnStart !== undefined ? { turnStart } : {}) })
    : null;
  const turns = detail?.turns.map(publicTurn) ?? [];
  const warnings: string[] = [...summaryWarnings];
  if (!canReadTurns) warnings.push('team_summary_only: team 可见性只返回摘要，不返回逐轮正文');
  if (!summary) warnings.push('no_summary: 该会话暂无可解析摘要');
  try {
    await storage.appendAudit({
      request_id: `req_session_read_${ulid()}`,
      action: 'session_read',
      ts: Date.now(),
      project_id: session.project_id,
      enterprise_id: account.enterprise_id,
      team_id: account.team_id,
      user_id: account.user_id,
      detail: { session_id: sid, scope: 'mcp', turns_returned: turns.length, include_turns: includeTurns },
    });
  } catch { /* 审计失败不阻断读取 */ }
  return {
    ok: true,
    session: publicView(session),
    summary,
    turns,
    total_turns: base.total_turns,
    turn_limit: turnLimit,
    warnings,
  };
}

/** handoff_context：生成交接包；同时写 recall(source=handoff) + session_handoff 审计。 */
export async function runHandoffContextTool(
  store: SessionStore | null | undefined,
  storage: StorageBackend,
  args: Record<string, unknown>,
  account: ScopeAccount,
  deps: SessionToolDeps & { client?: string; now?: number } = {},
): Promise<{ pack: HandoffPack; text: string }> {
  const s = requireStore(store);
  const requestedProject = typeof args.project_id === 'string' && args.project_id.trim()
    ? args.project_id.trim()
    : undefined;
  if (requestedProject && !projectInScope(account, requestedProject)) {
    throw new McpToolError(`当前 MCP 令牌作用域不含项目 ${requestedProject}（交接包权限校验）`);
  }
  if (args.session_ids !== undefined && !Array.isArray(args.session_ids)) {
    throw new McpToolError('handoff_context.session_ids 须为字符串数组');
  }
  if (args.session_ids !== undefined && (args.session_ids as unknown[]).some((x) => typeof x !== 'string')) {
    throw new McpToolError('handoff_context.session_ids 只能包含字符串');
  }
  if (args.budget_tokens !== undefined && (typeof args.budget_tokens !== 'number' || !Number.isFinite(args.budget_tokens))) {
    throw new McpToolError('handoff_context.budget_tokens 须为数字');
  }
  if (args.include_evidence !== undefined && typeof args.include_evidence !== 'boolean') {
    throw new McpToolError('handoff_context.include_evidence 须为布尔值');
  }
  if (args.expected_fingerprint !== undefined && typeof args.expected_fingerprint !== 'string') {
    throw new McpToolError('handoff_context.expected_fingerprint 须为字符串（口令里的 12 位指纹）');
  }
  const expectedFingerprint = typeof args.expected_fingerprint === 'string'
    ? args.expected_fingerprint.trim().toLowerCase()
    : undefined;
  // 第①关（定位唯一）：带指纹 = 精确接手，project_id 与 session_ids 必须显式提供。
  // 禁止 sessionHandoff.ts:514-515「默认取第一个项目」与 :617-632「query 打分兜底」接错任务。
  if (expectedFingerprint !== undefined && !requestedProject) {
    throw new McpToolError('精确接手须显式传 project_id（不会默认取第一个项目）');
  }
  const requestedSessionIds = Array.isArray(args.session_ids) ? (args.session_ids as string[]) : [];
  if (expectedFingerprint !== undefined && requestedSessionIds.length === 0) {
    throw new McpToolError('精确接手须显式传 session_ids（不会用 query 打分兜底）');
  }
  // 第③关（定位一致）：回包的定位指纹必须与口令一致。指纹取 project+session 而非 pack_id，
  // 因为 pack_id 每次 buildHandoffPack 重新生成，用它会拒收所有合法接手。
  if (expectedFingerprint !== undefined) {
    let actual: string;
    try {
      actual = takeoverFingerprint(requestedProject!, requestedSessionIds);
    } catch (e) {
      throw new McpToolError(`指纹校验失败：${(e as Error).message}`);
    }
    if (actual !== expectedFingerprint) {
      throw new McpToolError('交接指纹不符：口令里的项目/会话与本次请求不一致，已拒绝接手；请重新生成接手串');
    }
  }
  const now = deps.now ?? Date.now();
  const pack = await buildHandoffPack(s, storage, account, {
    ...(requestedProject ? { project_id: requestedProject } : {}),
    ...(typeof args.target_agent === 'string' && args.target_agent.trim() ? { target_agent: args.target_agent.trim() } : {}),
    ...(typeof args.query === 'string' ? { query: args.query } : {}),
    ...(Array.isArray(args.session_ids) ? { session_ids: args.session_ids as string[] } : {}),
    ...(typeof args.budget_tokens === 'number' ? { budget_tokens: args.budget_tokens } : {}),
    ...(typeof args.include_evidence === 'boolean' ? { include_evidence: args.include_evidence } : {}),
  }, {
    now,
    ...(deps.onSummaryAudit ? { onSummaryAudit: deps.onSummaryAudit } : {}),
  });

  const mems = pack.project_snapshot.background.map((x) => x.mem_id);
  const projectId = pack.project_id;
  try {
    // 召回等价审计：严格首步门禁/召回统计把 handoff 视为一次真实召回，source 明确标 handoff。
    await storage.appendAudit({
      request_id: `req_handoff_${ulid()}`,
      action: 'recall',
      ts: now,
      project_id: projectId,
      enterprise_id: account.enterprise_id,
      team_id: account.team_id,
      user_id: account.user_id,
      agent: deps.client,
      detail: {
        query: typeof args.query === 'string' ? args.query : '',
        hits: mems.length,
        payload_tokens: estTokens(pack.markdown),
        scene: 'history_query',
        mode: 'auto',
        source: 'handoff',
        scope: 'handoff',
        mems,
        evidence_thin: false,
        latency_ms: 0,
        pipeline_llm_tokens: 0,
        ...(deps.client ? { client: deps.client } : {}),
      },
    });
  } catch { /* 审计失败不阻断交接包 */ }
  try {
    await storage.appendAudit({
      request_id: `req_session_handoff_${ulid()}`,
      action: 'session_handoff',
      ts: now,
      project_id: projectId,
      enterprise_id: account.enterprise_id,
      team_id: account.team_id,
      user_id: account.user_id,
      detail: {
        pack_id: pack.pack_id,
        session_ids: pack.sessions.map((x) => x.session_id),
        target_agent: pack.target_agent,
        tokens: pack.token_estimate,
        warnings_count: pack.warnings.length,
        omitted_count: pack.omitted.length,
      },
    });
  } catch { /* 审计失败不阻断交接包 */ }

  return { pack, text: pack.markdown };
}

/**
 * handoff_offer（零粘贴·A 端一句话登记）：把「待接手任务」登记到与 sessions 同库的队列。
 * 只登记定位字段 + 12 位定位指纹，不写正文、不生成口令——B 端不需要复制任何东西。
 * 权限：project 须在令牌 scope；session_ids 必须可见，否则拒绝（不静默入队）。
 */
export async function runHandoffOfferTool(
  store: SessionStore | null | undefined,
  args: Record<string, unknown>,
  account: ScopeAccount,
  deps: SessionToolDeps & { client?: string; now?: number } = {},
): Promise<{ ok: true; offer: Record<string, unknown> }> {
  const s = requireStore(store);
  const projectId = typeof args.project_id === 'string' && args.project_id.trim()
    ? args.project_id.trim()
    : (account.scope_project_ids?.[0] ?? 'P1');
  if (!projectInScope(account, projectId)) {
    throw new McpToolError(`当前 MCP 令牌作用域不含项目 ${projectId}（交接登记权限校验）`);
  }
  const objective = typeof args.objective === 'string' ? args.objective.trim() : '';
  if (!objective) throw new McpToolError('handoff_offer.objective 不能为空（一句话说清要接手什么）');

  let sessionIds: string[] = Array.isArray(args.session_ids)
    ? (args.session_ids as unknown[]).filter((x): x is string => typeof x === 'string')
    : [];
  if (!sessionIds.length) {
    // 未指定会话：取该项目下最近 1 个可见会话（FIFO 对齐队列，不打分猜主题）。
    const recent = s.listSessions({ project_id: projectId, limit: 20, account });
    const visible = recent.items.filter((x) => sessionInAccountScope(x, account));
    sessionIds = visible.slice(0, 1).map((x) => x.session_id);
  } else {
    const known = s.listSessions({ project_id: projectId, limit: 100, account });
    const byId = new Map(known.items.map((x) => [x.session_id, x]));
    for (const id of sessionIds) {
      const row = byId.get(id);
      if (!row || !sessionInAccountScope(row, account)) {
        throw new McpToolError(`会话 ${id} 不存在或当前身份不可见，拒绝登记（不静默入队）`);
      }
    }
  }
  if (!sessionIds.length) throw new McpToolError('该项目下没有可见会话可交接，请先落盘会话');

  const fingerprint = takeoverFingerprint(projectId, sessionIds);
  const targetAgent = typeof args.target_agent === 'string' ? args.target_agent.trim() : undefined;
  const sourceAgent = typeof args.source_agent === 'string' ? args.source_agent.trim() : (deps.client ?? undefined);
  const offer = s.createHandoffOffer({
    project_id: projectId,
    session_ids: sessionIds,
    fingerprint,
    objective,
    ...(targetAgent ? { target_agent: targetAgent } : {}),
    ...(sourceAgent ? { source_agent: sourceAgent } : {}),
  }, { now: deps.now });
  return { ok: true, offer: { ...offer, next: '让另一个 Agent 说「接手」即可，无需复制任何口令' } };
}

/**
 * handoff_take（零粘贴·B 端一句话领取）：原子领取一条 pending，再用其定位字段+指纹
 * 走 runHandoffContextTool 的精确接手路径（同一套三道校验与审计，不复制逻辑）。
 * 领取失败/无待接手 → 明确报错或 ok:false，绝不降级成"默认项目/打分兜底"。
 */
export async function runHandoffTakeTool(
  store: SessionStore | null | undefined,
  storage: StorageBackend,
  args: Record<string, unknown>,
  account: ScopeAccount,
  deps: SessionToolDeps & { client?: string; now?: number } = {},
): Promise<{ ok: true; pack: HandoffPack; text: string }> {
  const s = requireStore(store);
  const projectId = typeof args.project_id === 'string' && args.project_id.trim()
    ? args.project_id.trim()
    : (account.scope_project_ids?.[0] ?? 'P1');
  if (!projectInScope(account, projectId)) {
    throw new McpToolError(`当前 MCP 令牌作用域不含项目 ${projectId}（接手领取权限校验）`);
  }
  const selfAgent = typeof args.agent === 'string' ? args.agent.trim() : (deps.client ?? undefined);
  const offer = s.takeHandoffOffer({
    project_id: projectId,
    ...(selfAgent ? { target_agent: selfAgent } : {}),
    now: deps.now,
  });
  if (!offer) {
    throw new McpToolError('当前项目没有可领取的待接手任务（或目标 Agent 不匹配）；请让交出方先说「交接」');
  }
  // B-20：先原子领取、再生成交接包。生成失败（会话失效/存储异常/指纹不匹配）必须把
  // offer 回滚为 pending，否则任务永久消失且调用方拿不到内容。
  try {
    const out = await runHandoffContextTool(s, storage, {
      project_id: offer.project_id,
      session_ids: offer.session_ids,
      expected_fingerprint: offer.fingerprint,
      ...(offer.objective ? { query: offer.objective } : {}),
      ...(selfAgent ? { target_agent: selfAgent } : {}),
    }, account, deps);
    return { ok: true, pack: out.pack, text: out.text };
  } catch (e) {
    s.releaseHandoffOffer(offer.offer_id, offer.taken_by ?? null);
    throw e;
  }
}

/** share_session：改可见性/置顶/归档；仅 owner 或 admin。 */
export async function runShareSessionTool(
  store: SessionStore | null | undefined,
  storage: StorageBackend,
  args: Record<string, unknown>,
  account: ScopeAccount,
): Promise<Record<string, unknown>> {
  const s = requireStore(store);
  const sid = typeof args.session_id === 'string' ? args.session_id.trim() : '';
  if (!sid) throw new McpToolError('share_session.session_id 必填');
  const found = s.getSession(sid, { includeTurns: false, includeDeleted: false });
  if (!found) throw new McpToolError(`会话不存在或已删除：${sid}`);
  const session = found.session;
  const isOwner = Boolean(session.owner_user_id) && (session.owner_user_id === account.user_id || session.owner_user_id === account.kernel_user_id);
  if (!sessionInAccountScope(session, account)) {
    throw new McpToolError(session.visibility === 'private' && !isOwner
      ? '只有会话所有者或管理员可以修改共享范围/置顶/归档'
      : '当前 MCP 令牌无权访问该会话（可见性/租户边界）');
  }
  if (account.is_admin !== true && !isOwner) {
    throw new McpToolError('只有会话所有者或管理员可以修改共享范围/置顶/归档');
  }
  if (args.visibility !== undefined && !isSessionVisibility(args.visibility)) {
    throw new McpToolError('share_session.visibility 须为 private/project/team');
  }
  if (args.pinned !== undefined && typeof args.pinned !== 'boolean') {
    throw new McpToolError('share_session.pinned 须为布尔值');
  }
  if (args.archived !== undefined && typeof args.archived !== 'boolean') {
    throw new McpToolError('share_session.archived 须为布尔值');
  }
  if (args.visibility === undefined && args.pinned === undefined && args.archived === undefined) {
    throw new McpToolError('share_session 至少提供一个变更：visibility / pinned / archived');
  }
  if (args.visibility === 'team' && (!session.team_id || !session.enterprise_id)) {
    throw new McpToolError('该会话缺少团队/企业归属，不能设为 team 可见');
  }
  const updated = s.updateSharing(sid, {
    ...(args.visibility !== undefined ? { visibility: args.visibility } : {}),
    ...(args.pinned !== undefined ? { pinned: args.pinned as boolean } : {}),
    ...(args.archived !== undefined ? { archived: args.archived as boolean } : {}),
  });
  if (!updated) throw new McpToolError(`会话更新失败（不存在或已删除）：${sid}`);
  try {
    await storage.appendAudit({
      request_id: `req_session_share_${ulid()}`,
      action: 'session_share',
      ts: Date.now(),
      project_id: updated.project_id,
      enterprise_id: account.enterprise_id,
      team_id: account.team_id,
      user_id: account.user_id,
      detail: {
        session_id: sid,
        from: session.visibility,
        to: updated.visibility,
        pinned: updated.pinned,
        archived: updated.archived_at !== undefined,
      },
    });
  } catch { /* 审计失败不阻断更新 */ }
  return {
    ok: true,
    session_id: updated.session_id,
    visibility: updated.visibility,
    pinned: updated.pinned,
    archived: updated.archived_at !== undefined,
    updated_at: updated.updated_at,
  };
}

/**
 * forget_session（P1）：墓碑 + 删除该会话的脱敏轮次与摘要。
 * 只允许 owner/admin；只删会话表，不删 memories 里的历史记忆，也不碰 L0。
 */
export async function runForgetSessionTool(
  store: SessionStore | null | undefined,
  storage: StorageBackend,
  args: Record<string, unknown>,
  account: ScopeAccount,
): Promise<Record<string, unknown>> {
  const s = requireStore(store);
  const sid = typeof args.session_id === 'string' ? args.session_id.trim() : '';
  if (!sid) throw new McpToolError('forget_session.session_id 必填');
  const found = s.getSession(sid, { includeTurns: false, includeDeleted: true });
  if (!found) throw new McpToolError(`会话不存在：${sid}`);
  const session = found.session;
  if (!sessionInAccountScope(session, account)) {
    throw new McpToolError('当前 MCP 令牌无权访问该会话（可见性/租户边界）');
  }
  const isOwner = Boolean(session.owner_user_id)
    && (session.owner_user_id === account.user_id || session.owner_user_id === account.kernel_user_id);
  if (account.is_admin !== true && !isOwner) {
    throw new McpToolError('只有会话所有者或管理员可以遗忘会话');
  }
  const reason = typeof args.reason === 'string' ? args.reason.trim().slice(0, 120) : '';
  const result = s.forgetSession(sid);
  if (!result) throw new McpToolError(`会话不存在：${sid}`);
  if (!result.already_forgotten) {
    try {
      await storage.appendAudit({
        request_id: `req_session_forget_${ulid()}`,
        action: 'session_forget',
        ts: Date.now(),
        project_id: session.project_id,
        enterprise_id: account.enterprise_id,
        team_id: account.team_id,
        user_id: account.user_id,
        detail: {
          session_id: result.session_id,
          turns_deleted: result.turns_deleted,
          ...(reason ? { reason } : {}),
        },
      });
    } catch { /* 审计失败不阻断遗忘 */ }
  }
  return {
    ok: true,
    session_id: result.session_id,
    turns_deleted: result.turns_deleted,
    forgotten_at: result.forgotten_at,
    already_forgotten: result.already_forgotten,
  };
}

/** 摘要对象对外投影：只给结构化摘要，不泄露内部列。 */
export function buildSessionSummaryView(summary: SessionSummary | null): SessionSummary | null {
  return summary;
}