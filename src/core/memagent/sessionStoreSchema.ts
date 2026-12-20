// SessionStore 的表结构与就地迁移（批次160 QUAL-07 第二批：从 sessionStore.ts 构造函数抽出）
//
// 幂等：CREATE ... IF NOT EXISTS 建表建索引 + PRAGMA table_info 补列（只加元数据列，不动正文）。
// 与 SessionStore 共用同一个 DatabaseSync 连接；不持有业务状态，不读写任何数据行。
import type { DatabaseSync } from 'node:sqlite';

export type SessionSchemaDb = Pick<DatabaseSync, 'exec' | 'prepare'>;

/** sessions / session_turns / session_source_health / handoff_offers 四张表与索引的真源。 */
export const SESSION_SCHEMA_SQL = `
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
    `;

/**
 * 建表 + Phase 2 就地补列（pinned / archived_at / legacy_key）。
 * 每次构造 SessionStore 都会调用；重复调用安全（表已存在则跳过，列已存在则不加）。
 */
export function ensureSessionSchema(db: SessionSchemaDb): void {
  db.exec(SESSION_SCHEMA_SQL);
    // Phase 2 迁移：旧库没有 pinned/archived_at，就地补列（只加元数据，不动正文）。
    const cols = db.prepare('PRAGMA table_info(sessions)').all() as unknown as Array<{ name: string }>;
    const names = new Set(cols.map((c) => c.name));
    if (!names.has('pinned')) {
      db.exec('ALTER TABLE sessions ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0');
    }
    if (!names.has('archived_at')) {
      db.exec('ALTER TABLE sessions ADD COLUMN archived_at INTEGER');
    }
    if (!names.has('legacy_key')) {
      db.exec('ALTER TABLE sessions ADD COLUMN legacy_key TEXT');
    }
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_sessions_legacy_key
      ON sessions(legacy_key) WHERE legacy_key IS NOT NULL`);
}
