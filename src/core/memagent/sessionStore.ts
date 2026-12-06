// SessionStore（跨 Agent 会话共享 Phase 1）：与 memories/audit 同库的 sessions + session_turns。
//
// 设计口径：
//   · 复用 SqliteStorage 的同一个 DatabaseSync 连接（单写者、单备份），不另开第二个库；
//   · sessions 的 session_key 唯一，保证重复扫描不重复建会话；
//   · session_turns 按 (session_id, seq) 唯一，重复扫描 INSERT OR IGNORE，不重复写；
//   · content 落库前强制 sanitizeL1 + 剥离插件注入 + 20k 上限；这里存的是脱敏 L1，不是 L0；
//   · 默认 private，不在更新路径自动升级可见性；共享必须显式改（Phase 2 share_session）。
//   · 没有摘要就是 none，不伪造 summary_text；没有源时由采集器诚实 skip。
import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { sanitizeL1 } from './layerRules.ts';
import { sessionInAccountScope, type ScopeAccount } from './mcpAuth.ts';
import { stripPluginInjection } from './sessionCollector.ts';
import { ulid } from './ulid.ts';
import {
  SESSION_TURN_MAX_CHARS,
  type SessionAgentCoverage,
  isSessionSummarySource,
  isSessionStatus,
  isSessionVisibility,
  normalizeSessionTitle,
  type SessionAppendResult,
  type SessionHealth,
  type SessionListFilter,
  type SessionListPage,
  type SessionRecord,
  type SessionSharePatch,
  type SessionStatus,
  type SessionSummarySource,
  type SessionTurn,
  type SessionTurnInput,
  type SessionVisibility,
} from './sessionTypes.ts';

/** 存储层只需要这两个方法；不把整个 DatabaseSync 暴露给会话业务。 */
export type SessionDb = Pick<DatabaseSync, 'exec' | 'prepare'>;

/** 列表额外接受账号上下文：本地 UI 与 MCP 都必须按同一租户/可见性矩阵过滤。 */
export interface SessionListOptions extends SessionListFilter {
  account?: ScopeAccount;
}

export interface SessionStoreOptions {
  /** 注入时钟（测试用；缺省 Date.now） */
  now?: () => number;
  /** 注入 ID 工厂（测试用；缺省 ulid，返回 26 字符） */
  idFactory?: (now: number) => string;
}

interface SessionRow {
  session_id: string;
  session_key: string;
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

interface TurnRow {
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

const DEFAULT_LIST_LIMIT = 30;
const MAX_LIST_LIMIT = 200;
const DEFAULT_TURN_LIMIT = 200;
const MAX_TURN_LIMIT = 500;
const FALLBACK_TITLE = '（未命名会话）';

function sha256(s: string): string {
  return createHash('sha256').update(s, 'utf8').digest('hex');
}

function finiteNumber(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

function clampInt(v: unknown, min: number, max: number, fallback: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(v)));
}

function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (m) => `\\${m}`);
}

function rowToSession(r: SessionRow): SessionRecord {
  return {
    session_id: r.session_id,
    session_key: r.session_key,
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

function rowToTurn(r: TurnRow): SessionTurn {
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

/**
 * 会话存储。构造函数只建表/索引，不发网络、不读会话源、不碰 L0。
 * 失败（磁盘/权限/迁移）直接抛出，由主进程如实记录启动失败，不静默降级成内存假数据。
 */
export class SessionStore {
  private readonly db: SessionDb;
  private readonly now: () => number;
  private readonly idFactory: (now: number) => string;

  constructor(db: SessionDb, opts: SessionStoreOptions = {}) {
    this.db = db;
    this.now = opts.now ?? Date.now;
    this.idFactory = opts.idFactory ?? ((ts) => ulid(ts));
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS sessions (
        session_id        TEXT PRIMARY KEY,
        session_key       TEXT NOT NULL UNIQUE,
        project_id        TEXT NOT NULL,
        owner_user_id     TEXT,
        team_id           TEXT,
        enterprise_id     TEXT,
        source_agent      TEXT NOT NULL,
        native_session_id TEXT,
        source_locator    TEXT,
        title             TEXT NOT NULL,
        status            TEXT NOT NULL,
        visibility        TEXT NOT NULL,
        started_at        INTEGER,
        ended_at          INTEGER,
        last_activity_at  INTEGER NOT NULL,
        turn_count        INTEGER NOT NULL DEFAULT 0,
        user_turn_count   INTEGER NOT NULL DEFAULT 0,
        assistant_turn_count INTEGER NOT NULL DEFAULT 0,
        legacy            INTEGER NOT NULL DEFAULT 0,
        pinned            INTEGER NOT NULL DEFAULT 0,
        archived_at       INTEGER,
        summary_json      TEXT,
        summary_text      TEXT,
        summary_version   INTEGER,
        summary_source    TEXT,
        summary_model     TEXT,
        summary_at        INTEGER,
        summary_confidence REAL,
        deleted_at        INTEGER,
        created_at        INTEGER NOT NULL,
        updated_at        INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_sessions_project_time
        ON sessions(project_id, last_activity_at DESC);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_sessions_key ON sessions(session_key);

      CREATE TABLE IF NOT EXISTS session_turns (
        turn_id       TEXT PRIMARY KEY,
        session_id    TEXT NOT NULL,
        seq           INTEGER NOT NULL,
        role          TEXT NOT NULL,
        content       TEXT NOT NULL,
        content_sha   TEXT NOT NULL,
        ts            INTEGER,
        chars         INTEGER NOT NULL,
        mem_id        TEXT,
        meta_json     TEXT,
        UNIQUE (session_id, seq)
      );
      CREATE INDEX IF NOT EXISTS idx_session_turns_session_seq
        ON session_turns(session_id, seq);
    `);
    // Phase 2 迁移：旧库没有 pinned/archived_at，就地补列（只加元数据，不动正文）。
    const cols = this.db.prepare('PRAGMA table_info(sessions)').all() as unknown as Array<{ name: string }>;
    const names = new Set(cols.map((c) => c.name));
    if (!names.has('pinned')) {
      this.db.exec('ALTER TABLE sessions ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0');
    }
    if (!names.has('archived_at')) {
      this.db.exec('ALTER TABLE sessions ADD COLUMN archived_at INTEGER');
    }
  }

  /**
   * 追加采集轮次。同步执行（node:sqlite 为同步 API），整批包在一个事务里：
   * 任何一步抛错都回滚，绝不出现“会话建了、轮次只写一半”的半成品。
   */
  appendTurns(turns: readonly SessionTurnInput[]): SessionAppendResult {
    const groups = new Map<string, SessionTurnInput[]>();
    for (const t of turns) {
      if (!t || typeof t.session_key !== 'string' || t.session_key.trim() === '') continue;
      if (typeof t.project_id !== 'string' || t.project_id.trim() === '') continue;
      if (typeof t.source_agent !== 'string' || t.source_agent.trim() === '') continue;
      if (typeof t.source_locator !== 'string') continue;
      if (t.role !== 'user' && t.role !== 'assistant') continue;
      if (typeof t.seq !== 'number' || !Number.isFinite(t.seq)) continue;
      if (typeof t.content !== 'string' || t.content.trim() === '') continue;
      const list = groups.get(t.session_key);
      if (list) list.push(t);
      else groups.set(t.session_key, [t]);
    }

    const result: SessionAppendResult = {
      sessionsCreated: 0,
      sessionsUpdated: 0,
      turnsInserted: 0,
      turnsSkipped: 0,
      session_ids: [],
    };
    if (groups.size === 0) return result;

    const now = this.now();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const [sessionKey, group] of groups) {
        group.sort((a, b) => a.seq - b.seq);
        const existing = this.db
          .prepare('SELECT * FROM sessions WHERE session_key = ?')
          .get(sessionKey) as SessionRow | undefined;
        const first = group[0];
        // 标题只认首条 user；只有 assistant 的会话用来源文件名兜底，不能拿“我先看一下”当标题。
        const titleSource = group.find((t) => t.role === 'user');
        const incomingTitle = titleSource
          ? normalizeSessionTitle(sanitizeL1(stripPluginInjection(
            String(titleSource.title ?? '') || String(titleSource.content ?? ''),
          )))
          : '';
        const fallback = normalizeSessionTitle(
          String(first.source_locator ?? '').split('/').filter(Boolean).pop() ?? '',
        ) || FALLBACK_TITLE;
        const title = incomingTitle || fallback;

        let sessionId: string;
        if (!existing) {
          sessionId = `ses_${this.idFactory(now)}`;
          const visibility: SessionVisibility = isSessionVisibility(first.visibility)
            ? first.visibility
            : 'private';
          const startedAt = finiteNumber(first.ts);
          this.db.prepare(`
            INSERT INTO sessions (
              session_id, session_key, project_id, owner_user_id, team_id, enterprise_id,
              source_agent, native_session_id, source_locator, title, status, visibility,
              started_at, ended_at, last_activity_at, turn_count, user_turn_count, assistant_turn_count,
              legacy, summary_json, summary_text, summary_version, summary_source, summary_model,
              summary_at, summary_confidence, deleted_at, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, 0, 0, 0, 0, NULL, NULL, NULL, 'none', NULL, NULL, NULL, NULL, ?, ?)
          `).run(
            sessionId, sessionKey, first.project_id,
            first.owner_user_id ?? null, first.team_id ?? null, first.enterprise_id ?? null,
            first.source_agent, first.native_session_id ?? null, first.source_locator ?? null,
            title, visibility,
            startedAt ?? null, startedAt ?? null, startedAt ?? now,
            now, now,
          );
          result.sessionsCreated++;
        } else {
          sessionId = existing.session_id;
          // 不覆盖用户已改的标题/可见性；只在旧标题仍是“空/文件名兜底”时补首条用户标题。
          const canImproveTitle = existing.title === '' || existing.title === FALLBACK_TITLE
            || existing.title === normalizeSessionTitle(String(existing.source_locator ?? '').split('/').filter(Boolean).pop() ?? '');
          if (incomingTitle && canImproveTitle) {
            this.db.prepare('UPDATE sessions SET title = ?, updated_at = ? WHERE session_id = ?')
              .run(incomingTitle, now, sessionId);
          }
          result.sessionsUpdated++;
        }

        const insertTurn = this.db.prepare(`
          INSERT OR IGNORE INTO session_turns
            (turn_id, session_id, seq, role, content, content_sha, ts, chars, mem_id, meta_json)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const t of group) {
          const clean = sanitizeL1(stripPluginInjection(String(t.content ?? ''))).trim().slice(0, SESSION_TURN_MAX_CHARS);
          if (clean === '') {
            result.turnsSkipped++;
            continue;
          }
          const seq = Math.trunc(t.seq);
          const turnId = `${sessionId}_t${seq}`;
          const info = insertTurn.run(
            turnId, sessionId, seq, t.role, clean, sha256(clean),
            finiteNumber(t.ts) ?? null, clean.length, t.mem_id ?? null, null,
          );
          const changes = Number(info.changes ?? 0);
          if (changes > 0) result.turnsInserted++;
          else result.turnsSkipped++;
        }

        // 聚合列从 session_turns 真算，避免增量/重扫时计数漂移。
        const agg = this.db.prepare(`
          SELECT
            COUNT(*) AS n,
            SUM(CASE WHEN role = 'user' THEN 1 ELSE 0 END) AS users,
            SUM(CASE WHEN role = 'assistant' THEN 1 ELSE 0 END) AS assistants,
            MIN(ts) AS min_ts,
            MAX(ts) AS max_ts
          FROM session_turns WHERE session_id = ?
        `).get(sessionId) as { n: number; users: number | null; assistants: number | null; min_ts: number | null; max_ts: number | null };
        this.db.prepare(`
          UPDATE sessions SET
            turn_count = ?,
            user_turn_count = ?,
            assistant_turn_count = ?,
            started_at = CASE
              WHEN ? IS NULL THEN started_at
              WHEN started_at IS NULL OR ? < started_at THEN ?
              ELSE started_at END,
            ended_at = CASE
              WHEN ? IS NULL THEN ended_at
              WHEN ended_at IS NULL OR ? > ended_at THEN ?
              ELSE ended_at END,
            last_activity_at = CASE
              WHEN ? IS NULL THEN last_activity_at
              WHEN ? > last_activity_at THEN ?
              ELSE last_activity_at END,
            updated_at = ?
          WHERE session_id = ?
        `).run(
          agg.n, agg.users ?? 0, agg.assistants ?? 0,
          agg.min_ts, agg.min_ts, agg.min_ts,
          agg.max_ts, agg.max_ts, agg.max_ts,
          agg.max_ts, agg.max_ts, agg.max_ts,
          now, sessionId,
        );
        result.session_ids.push(sessionId);
      }
      this.db.exec('COMMIT');
    } catch (e) {
      try { this.db.exec('ROLLBACK'); } catch { /* 保留原错误 */ }
      throw e;
    }
    return result;
  }

  /** 按 session_key 找会话（采集器重复扫描时用于对齐，不直接暴露给 UI）。 */
  getSessionByKey(sessionKey: string): SessionRecord | null {
    const row = this.db.prepare('SELECT * FROM sessions WHERE session_key = ?').get(sessionKey) as SessionRow | undefined;
    return row ? rowToSession(row) : null;
  }

  getSession(
    sessionId: string,
    opts: { includeTurns?: boolean; turnLimit?: number; turnStart?: number; includeDeleted?: boolean; account?: ScopeAccount } = {},
  ): { session: SessionRecord; turns: SessionTurn[]; total_turns: number } | null {
    const row = this.db.prepare('SELECT * FROM sessions WHERE session_id = ?').get(sessionId) as SessionRow | undefined;
    if (!row) return null;
    if (row.deleted_at !== null && !opts.includeDeleted) return null;
    const session = rowToSession(row);
    if (opts.account && !sessionInAccountScope(session, opts.account)) return null;
    const total = (this.db.prepare('SELECT COUNT(*) AS n FROM session_turns WHERE session_id = ?')
      .get(sessionId) as { n: number }).n;
    if (opts.includeTurns === false) return { session, turns: [], total_turns: total };
    const limit = clampInt(opts.turnLimit, 1, MAX_TURN_LIMIT, DEFAULT_TURN_LIMIT);
    const start = typeof opts.turnStart === 'number' && Number.isFinite(opts.turnStart)
      ? Math.trunc(opts.turnStart)
      : null;
    const rows = (start === null
      ? this.db.prepare('SELECT * FROM session_turns WHERE session_id = ? ORDER BY seq ASC LIMIT ?')
        .all(sessionId, limit)
      : this.db.prepare('SELECT * FROM session_turns WHERE session_id = ? AND seq >= ? ORDER BY seq ASC LIMIT ?')
        .all(sessionId, start, limit)) as unknown as TurnRow[];
    return { session, turns: rows.map(rowToTurn), total_turns: total };
  }

  listSessions(filter: SessionListOptions = {}): SessionListPage {
    const where: string[] = [];
    const params: Array<string | number> = [];
    if (!filter.includeDeleted) where.push('deleted_at IS NULL');
    if (!filter.includeArchived) where.push('archived_at IS NULL');
    if (filter.project_id) { where.push('project_id = ?'); params.push(filter.project_id); }
    if (filter.agent) { where.push('source_agent = ?'); params.push(filter.agent); }
    if (filter.status) { where.push('status = ?'); params.push(filter.status); }
    if (filter.visibility) { where.push('visibility = ?'); params.push(filter.visibility); }
    if (typeof filter.since === 'number' && Number.isFinite(filter.since)) {
      where.push('last_activity_at >= ?'); params.push(Math.trunc(filter.since));
    }
    const q = typeof filter.query === 'string' ? filter.query.trim() : '';
    if (q) {
      const like = `%${escapeLike(q)}%`;
      where.push(`(title LIKE ? ESCAPE '\\' OR source_locator LIKE ? ESCAPE '\\' OR native_session_id LIKE ? ESCAPE '\\')`);
      params.push(like, like, like);
    }
    const clause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const limit = clampInt(filter.limit, 1, MAX_LIST_LIMIT, DEFAULT_LIST_LIMIT);
    const offset = clampInt(filter.offset, 0, Number.MAX_SAFE_INTEGER, 0);
    // 非管理员：先按租户/项目/可见性过滤再分页，避免「先分页后过滤」把总数与 hasMore 算错。
    // 管理员保留 SQL 分页快路径；本机会话表规模有限，非管理员全量扫描可以接受。
    if (filter.account && filter.account.is_admin !== true) {
      const rows = this.db.prepare(`
        SELECT * FROM sessions ${clause}
        ORDER BY last_activity_at DESC, created_at DESC
      `).all(...params) as unknown as SessionRow[];
      const visible = rows.map(rowToSession).filter((s) => sessionInAccountScope(s, filter.account!));
      const items = visible.slice(offset, offset + limit);
      return {
        items,
        total: visible.length,
        limit,
        offset,
        hasMore: offset + items.length < visible.length,
      };
    }
    const total = (this.db.prepare(`SELECT COUNT(*) AS n FROM sessions ${clause}`)
      .get(...params) as { n: number }).n;
    const rows = this.db.prepare(`
      SELECT * FROM sessions ${clause}
      ORDER BY last_activity_at DESC, created_at DESC
      LIMIT ? OFFSET ?
    `).all(...params, limit, offset) as unknown as SessionRow[];
    return {
      items: rows.map(rowToSession),
      total,
      limit,
      offset,
      hasMore: offset + rows.length < total,
    };
  }

  /** 按来源 Agent 聚合真实覆盖读数；只读计数，不返回正文/来源路径。 */
  coverage(account?: ScopeAccount): SessionAgentCoverage[] {
    if (account && account.is_admin !== true) {
      const rows = this.db.prepare(`
        SELECT * FROM sessions
        WHERE deleted_at IS NULL AND archived_at IS NULL
      `).all() as unknown as SessionRow[];
      const byAgent = new Map<string, SessionAgentCoverage>();
      for (const s of rows.map(rowToSession).filter((x) => sessionInAccountScope(x, account))) {
        const cur = byAgent.get(s.source_agent) ?? { agent: s.source_agent, sessions: 0, turns: 0 };
        cur.sessions += 1;
        cur.turns += s.turn_count;
        if (cur.last_activity_at === undefined || s.last_activity_at > cur.last_activity_at) cur.last_activity_at = s.last_activity_at;
        byAgent.set(s.source_agent, cur);
      }
      return [...byAgent.values()].sort((a, b) => (b.last_activity_at ?? 0) - (a.last_activity_at ?? 0));
    }
    const rows = this.db.prepare(`
      SELECT source_agent AS agent, COUNT(*) AS sessions, SUM(turn_count) AS turns,
             MAX(last_activity_at) AS last_activity_at
      FROM sessions
      WHERE deleted_at IS NULL AND archived_at IS NULL
      GROUP BY source_agent
      ORDER BY last_activity_at DESC
    `).all() as unknown as Array<{ agent: string; sessions: number; turns: number | null; last_activity_at: number | null }>;
    return rows.map((r) => ({
      agent: r.agent,
      sessions: r.sessions,
      turns: r.turns ?? 0,
      ...(r.last_activity_at !== null ? { last_activity_at: r.last_activity_at } : {}),
    }));
  }

  /** 当前账号可见的项目聚合（项目筛选器的真实来源）。 */
  projects(account?: ScopeAccount): Array<{ project_id: string; sessions: number }> {
    if (account && account.is_admin !== true) {
      const rows = this.db.prepare('SELECT * FROM sessions WHERE deleted_at IS NULL AND archived_at IS NULL')
        .all() as unknown as SessionRow[];
      const byProject = new Map<string, number>();
      for (const s of rows.map(rowToSession).filter((x) => sessionInAccountScope(x, account))) {
        byProject.set(s.project_id, (byProject.get(s.project_id) ?? 0) + 1);
      }
      return [...byProject.entries()]
        .map(([project_id, sessions]) => ({ project_id, sessions }))
        .sort((a, b) => b.sessions - a.sessions || a.project_id.localeCompare(b.project_id));
    }
    const rows = this.db.prepare(`
      SELECT project_id, COUNT(*) AS sessions FROM sessions
      WHERE deleted_at IS NULL AND archived_at IS NULL
      GROUP BY project_id ORDER BY sessions DESC, project_id ASC
    `).all() as unknown as Array<{ project_id: string; sessions: number }>;
    return rows.map((r) => ({ project_id: r.project_id, sessions: r.sessions }));
  }

  /** SQLite 主库占用（sessions 与记忆同库；只报文件页大小，不冒充会话独占体积）。 */
  storageBytes(): number {
    try {
      const page = this.db.prepare('PRAGMA page_count').get() as { page_count?: number } | undefined;
      const size = this.db.prepare('PRAGMA page_size').get() as { page_size?: number } | undefined;
      return Math.max(0, Number(page?.page_count ?? 0) * Number(size?.page_size ?? 0));
    } catch {
      return 0;
    }
  }

  health(account?: ScopeAccount): SessionHealth {
    const isPending = (x: SessionRecord): boolean => x.summary_source === 'none' || !x.summary_json;
    if (account && account.is_admin !== true) {
      const rows = this.db.prepare('SELECT * FROM sessions WHERE deleted_at IS NULL').all() as unknown as SessionRow[];
      const visible = rows.map(rowToSession).filter((x) => sessionInAccountScope(x, account));
      const active = visible.filter((x) => x.archived_at === undefined || x.archived_at === null);
      const sessions = visible.length;
      const turns = visible.reduce((n, x) => n + x.turn_count, 0);
      const times = visible.map((x) => x.last_activity_at).filter((n) => Number.isFinite(n));
      return {
        sessions,
        turns,
        deleted: 0,
        pending_summary: active.filter(isPending).length,
        failed: active.filter((x) => x.status === 'error').length,
        storage_bytes: this.storageBytes(),
        ...(times.length > 0 ? { earliest_activity_at: Math.min(...times), latest_activity_at: Math.max(...times) } : {}),
      };
    }
    const s = this.db.prepare(`
      SELECT COUNT(*) AS n,
             SUM(CASE WHEN deleted_at IS NOT NULL THEN 1 ELSE 0 END) AS deleted,
             MIN(last_activity_at) AS min_ts,
             MAX(last_activity_at) AS max_ts
      FROM sessions
    `).get() as { n: number; deleted: number | null; min_ts: number | null; max_ts: number | null };
    const t = this.db.prepare('SELECT COUNT(*) AS n FROM session_turns').get() as { n: number };
    const pending = this.db.prepare(`
      SELECT COUNT(*) AS n FROM sessions
      WHERE deleted_at IS NULL AND archived_at IS NULL
        AND (summary_source = 'none' OR summary_json IS NULL OR summary_json = '')
    `).get() as { n: number };
    const failed = this.db.prepare(`
      SELECT COUNT(*) AS n FROM sessions
      WHERE deleted_at IS NULL AND archived_at IS NULL AND status = 'error'
    `).get() as { n: number };
    return {
      sessions: s.n,
      turns: t.n,
      deleted: s.deleted ?? 0,
      pending_summary: pending.n,
      failed: failed.n,
      storage_bytes: this.storageBytes(),
      ...(s.min_ts !== null ? { earliest_activity_at: s.min_ts } : {}),
      ...(s.max_ts !== null ? { latest_activity_at: s.max_ts } : {}),
    };
  }

  /** 供 Phase 2 摘要任务使用：只更新摘要字段，不动正文/可见性。 */
  setSummary(sessionId: string, summary: {
    summary_json: string;
    summary_text: string;
    summary_version: number;
    summary_source: SessionSummarySource;
    summary_model?: string;
    summary_confidence?: number;
  }): boolean {
    if (!isSessionSummarySource(summary.summary_source)) return false;
    const now = this.now();
    const info = this.db.prepare(`
      UPDATE sessions SET
        summary_json = ?, summary_text = ?, summary_version = ?, summary_source = ?,
        summary_model = ?, summary_at = ?, summary_confidence = ?, updated_at = ?
      WHERE session_id = ? AND deleted_at IS NULL
    `).run(
      summary.summary_json, summary.summary_text, summary.summary_version, summary.summary_source,
      summary.summary_model ?? null, now, summary.summary_confidence ?? null, now, sessionId,
    );
    return Number(info.changes ?? 0) > 0;
  }

  /** 列出需要（重新）生成摘要的会话：有轮次、已空闲、摘要缺失或落后于更新时间。 */
  listSummaryCandidates(opts: { limit?: number; minIdleMs?: number; projectId?: string } = {}): SessionRecord[] {
    const now = this.now();
    const minIdle = typeof opts.minIdleMs === 'number' && Number.isFinite(opts.minIdleMs) ? Math.max(0, opts.minIdleMs) : 5 * 60_000;
    const limit = clampInt(opts.limit, 1, 50, 5);
    const cutoff = now - minIdle;
    const params: Array<string | number> = [cutoff];
    let projectClause = '';
    if (opts.projectId) {
      projectClause = ' AND project_id = ?';
      params.push(opts.projectId);
    }
    params.push(limit);
    const rows = this.db.prepare(`
      SELECT * FROM sessions
      WHERE deleted_at IS NULL AND archived_at IS NULL
        AND turn_count >= 2
        AND last_activity_at <= ?${projectClause}
        AND (summary_at IS NULL OR summary_source = 'none' OR summary_at < last_activity_at)
      ORDER BY last_activity_at DESC
      LIMIT ?
    `).all(...params) as unknown as SessionRow[];
    return rows.map(rowToSession);
  }

  /** share_session：只改可见性/置顶/归档，不触正文；不自动升降可见性由调用方显式传值决定。 */
  updateSharing(sessionId: string, patch: SessionSharePatch): SessionRecord | null {
    const existing = this.db.prepare('SELECT * FROM sessions WHERE session_id = ?').get(sessionId) as SessionRow | undefined;
    if (!existing || existing.deleted_at !== null) return null;
    const now = this.now();
    const visibility = patch.visibility !== undefined
      ? (isSessionVisibility(patch.visibility) ? patch.visibility : existing.visibility)
      : existing.visibility;
    const pinned = patch.pinned !== undefined ? (patch.pinned ? 1 : 0) : existing.pinned;
    const archivedAt = patch.archived === true
      ? (existing.archived_at ?? now)
      : patch.archived === false
        ? null
        : existing.archived_at;
    this.db.prepare(`
      UPDATE sessions SET visibility = ?, pinned = ?, archived_at = ?, updated_at = ?
      WHERE session_id = ? AND deleted_at IS NULL
    `).run(visibility, pinned, archivedAt, now, sessionId);
    const row = this.db.prepare('SELECT * FROM sessions WHERE session_id = ?').get(sessionId) as SessionRow | undefined;
    return row ? rowToSession(row) : null;
  }
}

/** 状态归一：采集器新建默认 active；Phase 2 可按空闲时间改 idle。 */
export function sessionStatusOf(lastActivityAt: number, now = Date.now()): SessionStatus {
  if (lastActivityAt >= now - 5 * 60_000) return 'active';
  if (lastActivityAt >= now - 24 * 60 * 60_000) return 'idle';
  return 'closed';
}