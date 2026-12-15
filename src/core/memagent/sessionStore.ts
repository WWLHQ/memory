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
import { displayVisibleToSession } from '../../shared/memoryOwnership.ts';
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
  type SessionForgetResult,
  type HandoffOffer,
  type HandoffOfferInput,
  type SessionHealth,
  type SessionLegacyBackfillResult,
  type SessionListFilter,
  type SessionListPage,
  type SessionRecord,
  type SessionRef,
  type SessionRetentionResult,
  type SessionSharePatch,
  type SessionSourceHealth,
  type SessionSourceScanStat,
  type SessionStatus,
  type SessionSummarySource,
  type SessionTurn,
  type SessionTurnInput,
  type SessionTurnLinkResult,
  type SessionVisibility,
  SESSION_RETENTION_DEFAULTS,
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
  /** 状态刷新节流：列表/覆盖页高频读，最多每分钟落一次 idle/closed。 */
  private lastStatusRefresh = 0;

  constructor(db: SessionDb, opts: SessionStoreOptions = {}) {
    this.db = db;
    this.now = opts.now ?? Date.now;
    this.idFactory = opts.idFactory ?? ((ts) => ulid(ts));
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS sessions (
        session_id        TEXT PRIMARY KEY,
        session_key       TEXT NOT NULL UNIQUE,
        legacy_key        TEXT,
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

      -- P1 源健康度：每个采集源一行；只存计数/时间/原因码，不存正文。
      CREATE TABLE IF NOT EXISTS session_source_health (
        agent           TEXT PRIMARY KEY,
        last_scan_at    INTEGER,
        last_nonzero_at INTEGER,
        zero_streak_days INTEGER NOT NULL DEFAULT 0,
        files_seen      INTEGER NOT NULL DEFAULT 0,
        files_changed   INTEGER NOT NULL DEFAULT 0,
        turns_new       INTEGER NOT NULL DEFAULT 0,
        sessions_new    INTEGER NOT NULL DEFAULT 0,
        reason          TEXT,
        updated_at      INTEGER NOT NULL
      );
      -- 零粘贴交接队列（2026-12-15）：A 一句话登记、B 一句话原子领取。
      -- 与 sessions 同库（单一真源），只存定位字段+指纹，不存正文/凭据。
      CREATE TABLE IF NOT EXISTS handoff_offers (
        offer_id       TEXT PRIMARY KEY,
        project_id     TEXT NOT NULL,
        session_ids    TEXT NOT NULL,
        fingerprint    TEXT NOT NULL,
        objective      TEXT NOT NULL,
        target_agent   TEXT,
        source_agent   TEXT,
        status         TEXT NOT NULL DEFAULT 'pending',
        created_at     INTEGER NOT NULL,
        taken_at       INTEGER,
        taken_by       TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_handoff_offers_pending
        ON handoff_offers(project_id, status, created_at DESC);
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
    if (!names.has('legacy_key')) {
      this.db.exec('ALTER TABLE sessions ADD COLUMN legacy_key TEXT');
    }
    this.db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_sessions_legacy_key
      ON sessions(legacy_key) WHERE legacy_key IS NOT NULL`);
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
        // 已遗忘的墓碑不能因重新扫描而复活：session_key 仍保留，但轮次/摘要不再写回。
        if (existing && existing.deleted_at !== null) {
          result.turnsSkipped += group.length;
          continue;
        }
        const first = group[0];
        // 标题只认首条 user；只有 assistant 的会话用来源文件名兜底，不能拿“我先看一下”当标题。
        // 标题来源：优先带显式 title 的轮次；否则取首个「非注入块」的用户消息；
        // 都没有才退回首个用户消息。Trae 这类源的首页就是 <system-reminder>/<uploaded_files>，
        // 拿它当标题会让整张会话列表变成系统噪音。
        const isInjected = (text: unknown): boolean =>
          /^\s*<(system-reminder|uploaded_files|environment)\b/i.test(String(text ?? ''));
        const titleSource = group.find((t) => typeof t.title === 'string' && t.title.trim() !== '')
          ?? group.find((t) => t.role === 'user' && !isInjected(t.content))
          ?? group.find((t) => t.role === 'user');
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
          // 归属自愈：历史导入（如 Trae 首批）可能没带账号，行落成 visibility='private' +
          // owner_user_id=NULL —— 成员视角判据（private 必须有 owner）会直接判不可见，
          // 于是库里明明有会话、覆盖卡却显示 0。这里只在字段为空时补，绝不覆盖已有归属
          // （团队/他人写入的行不能被本机采集改归属）。
          const heal: Array<[string, string]> = [];
          if (!existing.owner_user_id && first.owner_user_id) heal.push(['owner_user_id', first.owner_user_id]);
          if (!existing.enterprise_id && first.enterprise_id) heal.push(['enterprise_id', first.enterprise_id]);
          if (!existing.team_id && first.team_id) heal.push(['team_id', first.team_id]);
          if (heal.length > 0) {
            this.db.prepare(
              `UPDATE sessions SET ${heal.map(([col]) => `${col} = ?`).join(', ')}, updated_at = ? WHERE session_id = ?`,
            ).run(...heal.map(([, value]) => value), now, sessionId);
          }
          // 不覆盖用户已改的标题/可见性；只在旧标题仍是“空/文件名兜底”时补首条用户标题。
          // 另：旧版把插件注入块（<system-reminder> / <uploaded_files> / <environment>）当成了
          // 标题，那是系统噪音不是会话名，允许用真实标题覆盖（否则这些会话永远显示乱码标题）。
          const looksInjected = /^\s*<(system-reminder|uploaded_files|environment)\b/i.test(String(existing.title ?? ''));
          const canImproveTitle = looksInjected || existing.title === '' || existing.title === FALLBACK_TITLE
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
            status = CASE WHEN status = 'error' THEN status ELSE ? END,
            updated_at = ?
          WHERE session_id = ?
        `).run(
          agg.n, agg.users ?? 0, agg.assistants ?? 0,
          agg.min_ts, agg.min_ts, agg.min_ts,
          agg.max_ts, agg.max_ts, agg.max_ts,
          agg.max_ts, agg.max_ts, agg.max_ts,
          sessionStatusOf(Math.max(agg.max_ts ?? now, existing?.last_activity_at ?? now), now),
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

  /**
   * 旧版 `memories.session_id`（agent:file）→ canonical sessions/session_turns 的一次性回填。
   * 直接读同库 `memories.doc` 的 JSON 字段；按 legacy_key 幂等，重复启动不会重复插入。
   * 旧记忆行不原地改写：`Memory.session_id` 保留旧值，由 sessions.legacy_key 做映射。
   */
  backfillLegacyFromMemories(opts: {
    ownerUserId?: string;
    teamId?: string;
    enterpriseId?: string;
  } = {}): SessionLegacyBackfillResult {
    const empty: SessionLegacyBackfillResult = {
      sessions_created: 0, turns_inserted: 0, skipped_existing: 0, skipped_empty: 0,
    };
    let missing: { n: number };
    try {
      missing = this.db.prepare(`
        SELECT COUNT(*) AS n FROM (
          SELECT DISTINCT json_extract(doc, '$.session_id') AS sid, project_id AS pid
          FROM memories
          WHERE json_extract(doc, '$.session_id') IS NOT NULL
            AND json_extract(doc, '$.session_id') <> ''
            AND instr(json_extract(doc, '$.session_id'), ':') > 0
        ) x
        LEFT JOIN sessions s ON s.legacy_key = x.sid
        WHERE s.session_id IS NULL
      `).get() as { n: number };
    } catch {
      return empty; // 测试/纯会话库没有 memories 表：如实 0 回填，不伪造
    }
    if (Number(missing?.n ?? 0) === 0) return empty;

    const rows = this.db.prepare(`
      SELECT mem_id, project_id,
             json_extract(doc, '$.session_id') AS sid,
             COALESCE(json_extract(doc, '$.content'), json_extract(doc, '$.content_l1'), '') AS content,
             COALESCE(json_extract(doc, '$.created_at'), json_extract(doc, '$.updated_at'), 0) AS ts,
             COALESCE(json_extract(doc, '$.role'), 'user') AS role
      FROM memories
      WHERE json_extract(doc, '$.session_id') IS NOT NULL
        AND json_extract(doc, '$.session_id') <> ''
        AND instr(json_extract(doc, '$.session_id'), ':') > 0
      ORDER BY sid, ts, mem_id
    `).all() as unknown as Array<{
      mem_id: string; project_id: string; sid: string; content: string; ts: number; role: string;
    }>;

    const groups = new Map<string, typeof rows>();
    for (const r of rows) {
      const sid = String(r.sid ?? '').trim();
      if (!sid) continue;
      const list = groups.get(sid);
      if (list) list.push(r);
      else groups.set(sid, [r]);
    }

    const now = this.now();
    const result: SessionLegacyBackfillResult = { ...empty };
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const insertSession = this.db.prepare(`
        INSERT OR IGNORE INTO sessions (
          session_id, session_key, legacy_key, project_id, owner_user_id, team_id, enterprise_id,
          source_agent, native_session_id, source_locator, title, status, visibility,
          started_at, ended_at, last_activity_at, turn_count, user_turn_count, assistant_turn_count,
          legacy, summary_json, summary_text, summary_version, summary_source, summary_model,
          summary_at, summary_confidence, deleted_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, 'private', ?, ?, ?, 0, 0, 0,
                  1, NULL, NULL, NULL, 'none', NULL, NULL, NULL, NULL, ?, ?)
      `);
      const insertTurn = this.db.prepare(`
        INSERT OR IGNORE INTO session_turns
          (turn_id, session_id, seq, role, content, content_sha, ts, chars, mem_id, meta_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
      `);
      const updateAgg = this.db.prepare(`
        UPDATE sessions SET turn_count = ?, user_turn_count = ?, assistant_turn_count = ?,
          started_at = ?, ended_at = ?, last_activity_at = ?, updated_at = ?
        WHERE session_id = ?
      `);

      for (const [sid, list] of groups) {
        const first = list[0];
        if (!first) continue;
        const projectId = String(first.project_id || 'P1');
        const colon = sid.indexOf(':');
        const sourceAgent = colon > 0 ? sid.slice(0, colon) : 'legacy';
        const sourceLocator = colon >= 0 && colon + 1 < sid.length ? sid.slice(colon + 1) : sid;
        const firstContent = String(list.find((x) => String(x.content ?? '').trim() !== '')?.content ?? '');
        const title = normalizeSessionTitle(firstContent) || FALLBACK_TITLE;
        const times = list.map((x) => Number(x.ts)).filter((n) => Number.isFinite(n) && n > 0);
        const startedAt = times.length > 0 ? Math.min(...times) : now;
        const endedAt = times.length > 0 ? Math.max(...times) : now;
        const lastActivity = Math.max(startedAt, endedAt);
        const status = sessionStatusOf(lastActivity, now);
        const sessionId = `ses_${this.idFactory(now)}`;
        const info = insertSession.run(
          sessionId, sha256(`legacy\n${sid}\n${projectId}`), sid, projectId,
          opts.ownerUserId ?? null, opts.teamId ?? null, opts.enterpriseId ?? null,
          sourceAgent, sourceLocator, title, status,
          startedAt, endedAt, lastActivity, now, now,
        );
        if (Number(info.changes ?? 0) === 0) {
          result.skipped_existing++;
          continue;
        }
        result.sessions_created++;
        let seq = 0;
        let userTurns = 0;
        let assistantTurns = 0;
        for (const r of list) {
          const clean = sanitizeL1(stripPluginInjection(String(r.content ?? ''))).trim().slice(0, SESSION_TURN_MAX_CHARS);
          if (clean === '') {
            result.skipped_empty++;
            continue;
          }
          const role = r.role === 'assistant' ? 'assistant' : 'user';
          const turnId = `${sessionId}_t${seq}`;
          const turnInfo = insertTurn.run(
            turnId, sessionId, seq, role, clean, sha256(clean),
            Number.isFinite(Number(r.ts)) && Number(r.ts) > 0 ? Number(r.ts) : null,
            clean.length, r.mem_id ?? null,
          );
          if (Number(turnInfo.changes ?? 0) > 0) result.turns_inserted++;
          if (role === 'assistant') assistantTurns++; else userTurns++;
          seq++;
        }
        updateAgg.run(userTurns + assistantTurns, userTurns, assistantTurns, startedAt, endedAt, lastActivity, now, sessionId);
      }
      this.db.exec('COMMIT');
    } catch (e) {
      try { this.db.exec('ROLLBACK'); } catch { /* 保留原错误 */ }
      throw e;
    }
    return result;
  }

  /**
   * 用现有 content_sha ↔ memories.doc.sha256 回链 session_turns.mem_id。
   * 不新增采集器字段，也不复制正文；精确同文才链，链不上如实留在 unlinked。
   */
  linkTurnMemories(sessionIds?: readonly string[]): SessionTurnLinkResult {
    const ids = Array.isArray(sessionIds)
      ? [...new Set(sessionIds.filter((x): x is string => typeof x === 'string' && x.trim() !== ''))]
      : [];
    const whereIds = ids.length > 0 ? ` AND session_turns.session_id IN (${ids.map(() => '?').join(',')})` : '';
    const count = (): number => {
      const row = this.db.prepare(`
        SELECT COUNT(*) AS n FROM session_turns
        WHERE mem_id IS NULL AND role = 'user'${whereIds}
      `).get(...ids) as { n: number };
      return Number(row?.n ?? 0);
    };
    let temp = false;
    try {
      const before = count();
      // 先用一次 json_extract 建临时映射，再按索引 UPDATE；避免 42k 轮次对 9k 大 doc
      // 逐行做 json_extract 的相关子查询（真实库实测会从秒级退化到分钟级）。
      this.db.exec('DROP TABLE IF EXISTS temp.tmp_mem_link');
      this.db.exec(`
        CREATE TEMP TABLE tmp_mem_link AS
        SELECT json_extract(doc, '$.session_id') AS session_id,
               json_extract(doc, '$.sha256') AS content_sha,
               MIN(mem_id) AS mem_id
        FROM memories
        WHERE json_extract(doc, '$.session_id') IS NOT NULL
          AND json_extract(doc, '$.sha256') IS NOT NULL
        GROUP BY session_id, content_sha
      `);
      temp = true;
      this.db.exec('CREATE INDEX temp.idx_tmp_mem_link ON tmp_mem_link(session_id, content_sha)');
      this.db.prepare(`
        UPDATE session_turns SET mem_id = (
          SELECT l.mem_id FROM tmp_mem_link l
          WHERE l.session_id = session_turns.session_id
            AND l.content_sha = session_turns.content_sha
          LIMIT 1
        )
        WHERE session_turns.mem_id IS NULL AND session_turns.role = 'user'${whereIds}
          AND EXISTS (
            SELECT 1 FROM tmp_mem_link l
            WHERE l.session_id = session_turns.session_id
              AND l.content_sha = session_turns.content_sha
          )
      `).run(...ids);
      const after = count();
      return { linked: Math.max(0, before - after), unlinked: after };
    } catch {
      return { linked: 0, unlinked: 0 };
    } finally {
      if (temp) {
        try { this.db.exec('DROP TABLE IF EXISTS temp.tmp_mem_link'); } catch { /* 保留原错误 */ }
      }
    }
  }

  /**
   * 先建会话实体，返回 `session_key -> canonical session_id`。
   * 复用 appendTurns 的 upsert/标题/租户逻辑：每个 key 先写首轮占位，随后 appendTurns
   * 再补齐全量轮次（INSERT OR IGNORE 幂等），避免再写一套建会话 SQL。
   */
  ensureSessions(turns: readonly SessionTurnInput[]): Map<string, string> {
    const firstByKey = new Map<string, SessionTurnInput>();
    for (const t of turns) {
      if (!t || typeof t.session_key !== 'string' || t.session_key.trim() === '') continue;
      if (!firstByKey.has(t.session_key)) firstByKey.set(t.session_key, t);
    }
    const out = new Map<string, string>();
    if (firstByKey.size === 0) return out;
    this.appendTurns([...firstByKey.values()]);
    for (const key of firstByKey.keys()) {
      const row = this.getSessionByKey(key);
      if (row) out.set(key, row.session_id);
    }
    return out;
  }

  /** 统一解析 canonical `ses_` 或旧版 `agent:file`；找不到如实返回 null。 */
  resolveSessionRef(ref: string): SessionRef | null {
    const key = typeof ref === 'string' ? ref.trim() : '';
    if (!key) return null;
    const row = this.findSessionRow(key);
    if (!row || row.deleted_at !== null) return null;
    return {
      session_id: row.session_id,
      project_id: row.project_id,
      ...(row.legacy_key ? { legacy_key: row.legacy_key } : {}),
    };
  }

  private findSessionRow(ref: string): SessionRow | undefined {
    const byId = this.db.prepare('SELECT * FROM sessions WHERE session_id = ?').get(ref) as SessionRow | undefined;
    if (byId) return byId;
    return this.db.prepare('SELECT * FROM sessions WHERE legacy_key = ?').get(ref) as SessionRow | undefined;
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
    this.refreshStatuses();
    const row = this.findSessionRow(sessionId);
    if (!row) return null;
    if (row.deleted_at !== null && !opts.includeDeleted) return null;
    const session = rowToSession(row);
    if (opts.account && !sessionInAccountScope(session, opts.account)) return null;
    const canonicalId = row.session_id;
    const total = (this.db.prepare('SELECT COUNT(*) AS n FROM session_turns WHERE session_id = ?')
      .get(canonicalId) as { n: number }).n;
    if (opts.includeTurns === false) return { session, turns: [], total_turns: total };
    const limit = clampInt(opts.turnLimit, 1, MAX_TURN_LIMIT, DEFAULT_TURN_LIMIT);
    const start = typeof opts.turnStart === 'number' && Number.isFinite(opts.turnStart)
      ? Math.trunc(opts.turnStart)
      : null;
    const rows = (start === null
      ? this.db.prepare('SELECT * FROM session_turns WHERE session_id = ? ORDER BY seq ASC LIMIT ?')
        .all(canonicalId, limit)
      : this.db.prepare('SELECT * FROM session_turns WHERE session_id = ? AND seq >= ? ORDER BY seq ASC LIMIT ?')
        .all(canonicalId, start, limit)) as unknown as TurnRow[];
    return { session, turns: rows.map(rowToTurn), total_turns: total };
  }

  listSessions(filter: SessionListOptions = {}): SessionListPage {
    this.refreshStatuses();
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
  /**
   * 归属自愈（启动期一次性迁移，幂等）：把「visibility=private 且 owner 为空」的未删会话
   * 补成本机账号。这类行在成员视角下谁都读不到（sessionInAccountScope：private 必须有 owner），
   * 库里明明有会话、覆盖卡却显示 0 会话——历史导入器（Trae 首批）漏写归属就是这个状态。
   * 只补真正读不到的死行：project/team 行不碰、已有 owner 不碰。
   * 返回补齐行数；0 表示无需修复。
   */
  healUnownedSessions(ownerUserId: string): number {
    const owner = typeof ownerUserId === 'string' ? ownerUserId.trim() : '';
    if (!owner) return 0;
    const info = this.db.prepare(`
      UPDATE sessions SET owner_user_id = ?, updated_at = ?
      WHERE owner_user_id IS NULL AND visibility = 'private' AND deleted_at IS NULL
    `).run(owner, this.now());
    return Number(info.changes ?? 0);
  }

  coverage(account?: ScopeAccount): SessionAgentCoverage[] {
    this.refreshStatuses();
    if (account && account.is_admin !== true) {
      const rows = this.db.prepare(`
        SELECT * FROM sessions
        WHERE deleted_at IS NULL AND archived_at IS NULL
      `).all() as unknown as SessionRow[];
      const byAgent = new Map<string, SessionAgentCoverage>();
      // 批次85：覆盖卡是展示层聚合，成员/管理员同集合；仍守租户边界 + 私人池隔离。
      // 会话正文（turns / list）数据面继续走 sessionInAccountScope，不共享私人会话内容。
      for (const s of rows.map(rowToSession).filter((x) => displayVisibleToSession(x, account))) {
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
    this.refreshStatuses();
    if (account && account.is_admin !== true) {
      const rows = this.db.prepare('SELECT * FROM sessions WHERE deleted_at IS NULL AND archived_at IS NULL')
        .all() as unknown as SessionRow[];
      const byProject = new Map<string, number>();
      for (const s of rows.map(rowToSession).filter((x) => displayVisibleToSession(x, account))) {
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
    this.refreshStatuses();
    const isPending = (x: SessionRecord): boolean => x.summary_source === 'none' || !x.summary_json;
    if (account && account.is_admin !== true) {
      const rows = this.db.prepare('SELECT * FROM sessions WHERE deleted_at IS NULL').all() as unknown as SessionRow[];
      const visible = rows.map(rowToSession).filter((x) => displayVisibleToSession(x, account));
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

  /**
   * 状态刷新：active（5 分钟内）/idle（24 小时内）/closed（更早）。
   * error 保留人工/采集失败态，不被按时间冲掉。节流 60s，避免列表页每次读都写库。
   */
  refreshStatuses(now = this.now(), force = false): number {
    if (!force && now - this.lastStatusRefresh < 60_000) return 0;
    this.lastStatusRefresh = now;
    let changes = 0;
    const run = (sql: string, params: Array<string | number>): void => {
      const info = this.db.prepare(sql).run(...params);
      changes += Number(info.changes ?? 0);
    };
    run(`UPDATE sessions SET status = 'active'
      WHERE deleted_at IS NULL AND status <> 'error'
        AND status <> 'active' AND last_activity_at >= ?`, [now - 5 * 60_000]);
    run(`UPDATE sessions SET status = 'idle'
      WHERE deleted_at IS NULL AND status <> 'error'
        AND status <> 'idle' AND last_activity_at < ? AND last_activity_at >= ?`, [now - 5 * 60_000, now - 24 * 60 * 60_000]);
    run(`UPDATE sessions SET status = 'closed'
      WHERE deleted_at IS NULL AND status <> 'error'
        AND status <> 'closed' AND last_activity_at < ?`, [now - 24 * 60 * 60_000]);
    return changes;
  }

  /**
   * 遗忘一个会话（P1）：保留 session_id/session_key 墓碑防止重扫复活，
   * 删除全部脱敏轮次与摘要，并清空标题/来源定位；不触碰 memories 表里的历史记忆。
   */
  forgetSession(sessionId: string, opts: { now?: number } = {}): SessionForgetResult | null {
    const row = this.findSessionRow(sessionId);
    if (!row) return null;
    const now = opts.now ?? this.now();
    if (row.deleted_at !== null) {
      return { session_id: row.session_id, turns_deleted: 0, forgotten_at: row.deleted_at, already_forgotten: true };
    }
    let turnsDeleted = 0;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const turnInfo = this.db.prepare('DELETE FROM session_turns WHERE session_id = ?').run(row.session_id);
      turnsDeleted = Number(turnInfo.changes ?? 0);
      this.db.prepare(`
        UPDATE sessions SET
          deleted_at = ?, archived_at = COALESCE(archived_at, ?), status = 'closed',
          title = '（已遗忘）', source_locator = NULL, native_session_id = NULL,
          summary_json = NULL, summary_text = NULL, summary_version = NULL,
          summary_source = 'none', summary_model = NULL, summary_at = NULL, summary_confidence = NULL,
          turn_count = 0, user_turn_count = 0, assistant_turn_count = 0, updated_at = ?
        WHERE session_id = ? AND deleted_at IS NULL
      `).run(now, now, now, row.session_id);
      this.db.exec('COMMIT');
    } catch (e) {
      try { this.db.exec('ROLLBACK'); } catch { /* 保留原错误 */ }
      throw e;
    }
    return { session_id: row.session_id, turns_deleted: turnsDeleted, forgotten_at: now, already_forgotten: false };
  }

  /**
   * 保留期（P1）：摘要 180 天、原文轮次 90 天、总库 1GB；超容量先清最旧原文，摘要保留。
   * 只删 session_turns / 摘要列，不删 sessions 元数据；墓碑不受影响。
   */
  purgeSessionRetention(opts: {
    now?: number;
    summaryDays?: number;
    rawDays?: number;
    maxBytes?: number;
  } = {}): SessionRetentionResult {
    const now = opts.now ?? this.now();
    const summaryDays = clampInt(opts.summaryDays, 1, 3650, SESSION_RETENTION_DEFAULTS.summaryDays);
    const rawDays = clampInt(opts.rawDays, 1, 3650, SESSION_RETENTION_DEFAULTS.rawDays);
    const maxBytes = typeof opts.maxBytes === 'number' && Number.isFinite(opts.maxBytes)
      ? Math.max(16 * 1024 * 1024, Math.trunc(opts.maxBytes))
      : SESSION_RETENTION_DEFAULTS.maxBytes;
    const summaryCutoff = now - summaryDays * 86_400_000;
    const rawCutoff = now - rawDays * 86_400_000;
    const bytesBefore = this.storageBytes();
    let summariesCleared = 0;
    let turnsDeleted = 0;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const summaryInfo = this.db.prepare(`
        UPDATE sessions SET
          summary_json = NULL, summary_text = NULL, summary_version = NULL,
          summary_source = 'none', summary_model = NULL, summary_at = NULL, summary_confidence = NULL
        WHERE deleted_at IS NULL AND summary_at IS NOT NULL AND summary_at < ?
      `).run(summaryCutoff);
      summariesCleared = Number(summaryInfo.changes ?? 0);
      const turnInfo = this.db.prepare(`
        DELETE FROM session_turns
        WHERE (ts IS NOT NULL AND ts < ?)
           OR (ts IS NULL AND session_id IN (
             SELECT session_id FROM sessions WHERE last_activity_at < ?
           ))
      `).run(rawCutoff, rawCutoff);
      turnsDeleted += Number(turnInfo.changes ?? 0);
      // 按总容量上限继续清最旧轮次（每批 500，最多 40 批；不删除摘要）。
      let sizeTrimmed = false;
      for (let i = 0; i < 40; i++) {
        if (this.storageBytes() <= maxBytes) break;
        sizeTrimmed = true;
        const batch = this.db.prepare(`
          DELETE FROM session_turns WHERE turn_id IN (
            SELECT turn_id FROM session_turns ORDER BY COALESCE(ts, 0) ASC, turn_id ASC LIMIT 500
          )
        `).run();
        const n = Number(batch.changes ?? 0);
        turnsDeleted += n;
        if (n === 0) break;
      }
      // 轮次删除后重算元数据计数；摘要与可见性不动。
      this.db.exec(`
        UPDATE sessions SET
          turn_count = (SELECT COUNT(*) FROM session_turns t WHERE t.session_id = sessions.session_id),
          user_turn_count = (SELECT COUNT(*) FROM session_turns t WHERE t.session_id = sessions.session_id AND t.role = 'user'),
          assistant_turn_count = (SELECT COUNT(*) FROM session_turns t WHERE t.session_id = sessions.session_id AND t.role = 'assistant')
      `);
      this.db.exec('COMMIT');
      // 文件页不会因 DELETE 自动缩小；确实超容量时做一次 VACUUM（放在事务外）。
      if (sizeTrimmed) {
        try { this.db.exec('VACUUM'); } catch { /* 后台任务失败不阻塞；下次再试 */ }
      }
      return {
        summaries_cleared: summariesCleared,
        turns_deleted: turnsDeleted,
        bytes_before: bytesBefore,
        bytes_after: this.storageBytes(),
        max_bytes: maxBytes,
        summary_days: summaryDays,
        raw_days: rawDays,
        size_trimmed: sizeTrimmed,
        ran_at: now,
      };
    } catch (e) {
      try { this.db.exec('ROLLBACK'); } catch { /* 保留原错误 */ }
      throw e;
    }
  }

  /** 记录本轮采集源健康度；无新增时按最近一次有新增时间累计 0 新增天数。 */
  recordSourceHealth(stats: readonly SessionSourceScanStat[], now = this.now()): SessionSourceHealth[] {
    const out: SessionSourceHealth[] = [];
    for (const stat of stats) {
      const agent = String(stat.agent ?? '').trim();
      if (!agent) continue;
      const prev = this.db.prepare('SELECT * FROM session_source_health WHERE agent = ?')
        .get(agent) as unknown as {
          agent: string; last_scan_at: number | null; last_nonzero_at: number | null;
          zero_streak_days: number; files_seen: number; files_changed: number;
          turns_new: number; sessions_new: number; reason: string | null; updated_at: number;
        } | undefined;
      const nonzero = Number(stat.turns_new ?? 0) > 0 || Number(stat.sessions_new ?? 0) > 0;
      const lastNonzero = nonzero ? now : (prev?.last_nonzero_at ?? null);
      const zeroStreak = nonzero
        ? 0
        : lastNonzero === null
          ? 1
          : Math.max(1, Math.floor((now - lastNonzero) / 86_400_000));
      const reason = typeof stat.reason === 'string' && stat.reason.trim() !== '' ? stat.reason.trim() : null;
      this.db.prepare(`
        INSERT INTO session_source_health
          (agent, last_scan_at, last_nonzero_at, zero_streak_days, files_seen, files_changed, turns_new, sessions_new, reason, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(agent) DO UPDATE SET
          last_scan_at = excluded.last_scan_at,
          last_nonzero_at = excluded.last_nonzero_at,
          zero_streak_days = excluded.zero_streak_days,
          files_seen = excluded.files_seen,
          files_changed = excluded.files_changed,
          turns_new = excluded.turns_new,
          sessions_new = excluded.sessions_new,
          reason = excluded.reason,
          updated_at = excluded.updated_at
      `).run(
        agent, now, lastNonzero, zeroStreak,
        Math.max(0, Math.trunc(Number(stat.files_seen ?? 0))),
        Math.max(0, Math.trunc(Number(stat.files_changed ?? 0))),
        Math.max(0, Math.trunc(Number(stat.turns_new ?? 0))),
        Math.max(0, Math.trunc(Number(stat.sessions_new ?? 0))),
        reason, now,
      );
      out.push({
        agent, last_scan_at: now,
        ...(lastNonzero !== null ? { last_nonzero_at: lastNonzero } : {}),
        zero_streak_days: zeroStreak,
        files_seen: Math.max(0, Math.trunc(Number(stat.files_seen ?? 0))),
        files_changed: Math.max(0, Math.trunc(Number(stat.files_changed ?? 0))),
        turns_new: Math.max(0, Math.trunc(Number(stat.turns_new ?? 0))),
        sessions_new: Math.max(0, Math.trunc(Number(stat.sessions_new ?? 0))),
        ...(reason ? { reason } : {}),
        updated_at: now,
      });
    }
    return out;
  }

  /** 全部源健康度（按最近扫描倒序）；未扫描过的源不会伪造 0。 */
  sourceHealth(): SessionSourceHealth[] {
    const rows = this.db.prepare(`
      SELECT * FROM session_source_health ORDER BY last_scan_at DESC, agent ASC
    `).all() as unknown as Array<{
      agent: string; last_scan_at: number | null; last_nonzero_at: number | null;
      zero_streak_days: number; files_seen: number; files_changed: number;
      turns_new: number; sessions_new: number; reason: string | null; updated_at: number;
    }>;
    return rows.map((r) => ({
      agent: r.agent,
      ...(r.last_scan_at !== null ? { last_scan_at: r.last_scan_at } : {}),
      ...(r.last_nonzero_at !== null ? { last_nonzero_at: r.last_nonzero_at } : {}),
      zero_streak_days: Number(r.zero_streak_days ?? 0),
      files_seen: Number(r.files_seen ?? 0),
      files_changed: Number(r.files_changed ?? 0),
      turns_new: Number(r.turns_new ?? 0),
      sessions_new: Number(r.sessions_new ?? 0),
      ...(r.reason ? { reason: r.reason } : {}),
      updated_at: r.updated_at,
    }));
  }

  /** share_session：只改可见性/置顶/归档，不触正文；不自动升降可见性由调用方显式传值决定。 */
  updateSharing(sessionId: string, patch: SessionSharePatch): SessionRecord | null {
    const existing = this.findSessionRow(sessionId);
    if (!existing || existing.deleted_at !== null) return null;
    const canonicalId = existing.session_id;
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
    `).run(visibility, pinned, archivedAt, now, canonicalId);
    const row = this.db.prepare('SELECT * FROM sessions WHERE session_id = ?').get(canonicalId) as SessionRow | undefined;
    return row ? rowToSession(row) : null;
  }

  // ── 零粘贴交接队列（2026-12-15）────────────────────────────
  // 单一真源：与 sessions 同库；只存定位字段+指纹，不存正文/凭据/L0。
  // 幂等：同一 (project_id, session_ids, fingerprint, objective, pending) 只登记一次。

  /** A 端登记待接手项；重复登记同一任务返回既有 pending 行（幂等）。 */
  createHandoffOffer(input: HandoffOfferInput, opts: { now?: number } = {}): HandoffOffer {
    const now = opts.now ?? this.now();
    const projectId = String(input.project_id ?? '').trim();
    const sessionIds = Array.isArray(input.session_ids) ? [...input.session_ids].sort() : [];
    const fingerprint = String(input.fingerprint ?? '').trim();
    const objective = String(input.objective ?? '').trim();
    if (!projectId || !sessionIds.length || !fingerprint || !objective) {
      throw new Error('createHandoffOffer 需要 project_id / session_ids / fingerprint / objective');
    }
    const key = JSON.stringify(sessionIds);
    const dup = this.db.prepare(`
      SELECT * FROM handoff_offers
      WHERE project_id = ? AND session_ids = ? AND fingerprint = ? AND status = 'pending'
      ORDER BY created_at DESC LIMIT 1
    `).get(projectId, key, fingerprint) as unknown as HandoffOfferRow | undefined;
    if (dup) {
      // objective 变了就更新人读的标题；定位键与指纹不变，offer_id 不变（幂等）。
      if (dup.objective !== objective) {
        this.db.prepare('UPDATE handoff_offers SET objective = ? WHERE offer_id = ?').run(objective, dup.offer_id);
        dup.objective = objective;
      }
      return rowToHandoffOffer(dup);
    }
    const offerId = this.idFactory(now);
    this.db.prepare(`
      INSERT INTO handoff_offers
        (offer_id, project_id, session_ids, fingerprint, objective, target_agent, source_agent, status, created_at, taken_at, taken_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, NULL, NULL)
    `).run(
      offerId, projectId, key, fingerprint, objective,
      input.target_agent?.trim() || null, input.source_agent?.trim() || null, now,
    );
    const row = this.db.prepare('SELECT * FROM handoff_offers WHERE offer_id = ?').get(offerId) as unknown as HandoffOfferRow;
    return rowToHandoffOffer(row);
  }

  /**
   * B 端原子领取：按项目取最早一条 pending，UPDATE ... WHERE status='pending' 判 changes。
   * 并发两个 B 只有一个拿到（单写者 + 条件更新）。未领到返回 null，不生成假包。
   */
  takeHandoffOffer(opts: { project_id: string; target_agent?: string; now?: number }): HandoffOffer | null {
    const now = opts.now ?? this.now();
    const projectId = String(opts.project_id ?? '').trim();
    if (!projectId) return null;
    const candidate = this.db.prepare(`
      SELECT * FROM handoff_offers
      WHERE project_id = ? AND status = 'pending'
      ORDER BY created_at ASC, offer_id ASC LIMIT 1
    `).get(projectId) as unknown as HandoffOfferRow | undefined;
    if (!candidate) return null;
    // 指定 target_agent 时只领给自己的（空 target_agent 视为广播，谁都可领）。
    if (candidate.target_agent && opts.target_agent && candidate.target_agent !== opts.target_agent) return null;
    const changed = this.db.prepare(`
      UPDATE handoff_offers SET status = 'taken', taken_at = ?, taken_by = ?
      WHERE offer_id = ? AND status = 'pending'
    `).run(now, opts.target_agent?.trim() || null, candidate.offer_id);
    if (Number(changed.changes) !== 1) return null;
    const row = this.db.prepare('SELECT * FROM handoff_offers WHERE offer_id = ?').get(candidate.offer_id) as unknown as HandoffOfferRow;
    return rowToHandoffOffer(row);
  }

  /** 查看待接手队列（只读；MCP 侧按令牌 scope 过滤项目）。 */
  listHandoffOffers(opts: { project_id?: string; status?: 'pending' | 'taken'; limit?: number } = {}): HandoffOffer[] {
    const where: string[] = [];
    const params: Array<string | number> = [];
    if (opts.project_id) { where.push('project_id = ?'); params.push(opts.project_id); }
    if (opts.status) { where.push('status = ?'); params.push(opts.status); }
    const limit = Math.min(Math.max(Number(opts.limit) || 20, 1), 100);
    const sql = `SELECT * FROM handoff_offers${where.length ? ` WHERE ${where.join(' AND ')}` : ''}
      ORDER BY created_at DESC LIMIT ?`;
    const rows = this.db.prepare(sql).all(...params, limit) as unknown as HandoffOfferRow[];
    return rows.map(rowToHandoffOffer);
  }
}

interface HandoffOfferRow {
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

function rowToHandoffOffer(r: HandoffOfferRow): HandoffOffer {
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

/** 状态归一：采集器新建默认 active；Phase 2 可按空闲时间改 idle。 */
export function sessionStatusOf(lastActivityAt: number, now = Date.now()): SessionStatus {
  if (lastActivityAt >= now - 5 * 60_000) return 'active';
  if (lastActivityAt >= now - 24 * 60 * 60_000) return 'idle';
  return 'closed';
}