// S1-B（2026-12-07）：派生知识四表的 SQLite 实现（规格 REFLECT-HINDSIGHT-ALIGN §6.2 §6.3）。
//
// 为什么单独成文件而不塞进 sqliteStorage.ts：四张表 + 版本链 + 事务的读写规则自成一套，
// 与「记忆主表 / 审计」没有交集；SqliteStorage 只负责建表并挂上端口（storage.reflections）。
//
// 三条纪律（后果都有测试钉住）：
// 1) saveReflection 的「记录 + 版本 + 证据 + 链接」在同一事务里，失败整体回滚，绝不留半条；
// 2) setReflectionStatus 只在当前状态等于 from 时生效（`WHERE status = ?`），不覆盖别处写入；
// 3) 列 → 对象时空值只能是 null / 缺省，不补 0、不补空串、不把 JSON 坏了当空数组。
import type { DatabaseSync } from 'node:sqlite';
import type {
  ReflectionBundle, ReflectionDerivedStore, ReflectionEvidenceRecord, ReflectionLinkRecord,
  ReflectionQueryFilter, ReflectionRecord, ReflectionStatus, ReflectionVersionRecord,
} from './reflectionStore.ts';

/**
 * 建表语句。reviewer 注意：全部 `IF NOT EXISTS`——旧库启动即补齐，不需要迁移脚本；
 * 新增表不影响旧版本代码读取（回滚只回滚代码，不回滚数据表，见规格 §6.5 迁移段）。
 */
export const REFLECTION_DERIVED_DDL = `
  CREATE TABLE IF NOT EXISTS reflections (
    reflection_id     TEXT PRIMARY KEY,
    project_id        TEXT NOT NULL,
    kind              TEXT NOT NULL,
    status            TEXT NOT NULL,
    title             TEXT,
    content           TEXT NOT NULL,
    scope_json        TEXT,
    topic_key         TEXT,
    conclusions_json  TEXT,
    uncertainties_json TEXT,
    conflicts_json    TEXT,
    source_run_id     TEXT NOT NULL,
    model_json        TEXT NOT NULL,
    prompt_version    TEXT NOT NULL,
    policy_version    TEXT NOT NULL,
    version           INTEGER NOT NULL,
    content_hash      TEXT NOT NULL,
    superseded_by     TEXT,
    expires_at        INTEGER,
    last_verified_at  INTEGER,
    created_at        INTEGER NOT NULL,
    updated_at        INTEGER NOT NULL,
    user_id           TEXT,
    team_id           TEXT,
    enterprise_id     TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_reflections_lookup
    ON reflections (project_id, kind, status, updated_at DESC);
  CREATE INDEX IF NOT EXISTS idx_reflections_topic
    ON reflections (project_id, topic_key, version DESC);

  CREATE TABLE IF NOT EXISTS reflection_versions (
    reflection_id     TEXT NOT NULL,
    version           INTEGER NOT NULL,
    content           TEXT NOT NULL,
    content_hash      TEXT NOT NULL,
    status            TEXT NOT NULL,
    actor             TEXT NOT NULL,
    reason            TEXT NOT NULL,
    created_at        INTEGER NOT NULL,
    PRIMARY KEY (reflection_id, version)
  );

  CREATE TABLE IF NOT EXISTS reflection_evidence (
    reflection_id     TEXT NOT NULL,
    version           INTEGER NOT NULL,
    ref               TEXT NOT NULL,
    mem_id            TEXT NOT NULL,
    layer             TEXT NOT NULL,
    mem_version       INTEGER NOT NULL,
    content_hash      TEXT NOT NULL,
    excerpt_hash      TEXT NOT NULL,
    score             REAL,
    recall_request_id TEXT,
    PRIMARY KEY (reflection_id, version, ref)
  );
  CREATE INDEX IF NOT EXISTS idx_reflection_evidence_mem
    ON reflection_evidence (mem_id, content_hash);

  CREATE TABLE IF NOT EXISTS reflection_links (
    from_id           TEXT NOT NULL,
    to_id             TEXT NOT NULL,
    relation          TEXT NOT NULL,
    created_at        INTEGER NOT NULL,
    PRIMARY KEY (from_id, to_id, relation)
  );
`;

function nullableString(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null;
}

function nullableNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** JSON 列：能解析就返回，坏数据按 null 返回（不冒充空数组，避免「有内容被读成没有」） */
function nullableJson<T>(value: unknown): T | null {
  if (typeof value !== 'string' || !value) return null;
  try {
    return JSON.parse(value) as T;
  } catch {
    return null;
  }
}

export class SqliteReflectionDerivedStore implements ReflectionDerivedStore {
  constructor(private db: DatabaseSync) {}

  async saveReflection(bundle: ReflectionBundle): Promise<void> {
    const { reflection: r, version: v, evidence, links } = bundle;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      // 记录行：同 reflection_id 覆盖（新版本推进），但 created_at 不重写（首发时间不可变）
      this.db.prepare(`
        INSERT INTO reflections (
          reflection_id, project_id, kind, status, title, content, scope_json, topic_key,
          conclusions_json, uncertainties_json, conflicts_json, source_run_id, model_json,
          prompt_version, policy_version, version, content_hash, superseded_by, expires_at,
          last_verified_at, created_at, updated_at, user_id, team_id, enterprise_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(reflection_id) DO UPDATE SET
          project_id = excluded.project_id,
          kind = excluded.kind,
          status = excluded.status,
          title = excluded.title,
          content = excluded.content,
          scope_json = excluded.scope_json,
          topic_key = excluded.topic_key,
          conclusions_json = excluded.conclusions_json,
          uncertainties_json = excluded.uncertainties_json,
          conflicts_json = excluded.conflicts_json,
          source_run_id = excluded.source_run_id,
          model_json = excluded.model_json,
          prompt_version = excluded.prompt_version,
          policy_version = excluded.policy_version,
          version = excluded.version,
          content_hash = excluded.content_hash,
          superseded_by = excluded.superseded_by,
          expires_at = excluded.expires_at,
          last_verified_at = excluded.last_verified_at,
          updated_at = excluded.updated_at,
          user_id = excluded.user_id,
          team_id = excluded.team_id,
          enterprise_id = excluded.enterprise_id
      `).run(
        r.reflection_id, r.project_id, r.kind, r.status, r.title, r.content,
        r.scope === null ? null : JSON.stringify(r.scope), r.topic_key,
        r.conclusions === null ? null : JSON.stringify(r.conclusions),
        r.uncertainties === null ? null : JSON.stringify(r.uncertainties),
        r.conflicts === null ? null : JSON.stringify(r.conflicts),
        r.source_run_id, JSON.stringify(r.model), r.prompt_version, r.policy_version,
        r.version, r.content_hash, r.superseded_by, r.expires_at, r.last_verified_at,
        r.created_at, r.updated_at,
        r.user_id ?? null, r.team_id ?? null, r.enterprise_id ?? null,
      );

      // 版本行：不可变（同版本重放按覆盖，保证「重试一次」不炸但不新增版本号）
      this.db.prepare(`
        INSERT INTO reflection_versions (
          reflection_id, version, content, content_hash, status, actor, reason, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(reflection_id, version) DO UPDATE SET
          content = excluded.content,
          content_hash = excluded.content_hash,
          status = excluded.status,
          actor = excluded.actor,
          reason = excluded.reason,
          created_at = excluded.created_at
      `).run(v.reflection_id, v.version, v.content, v.content_hash, v.status, v.actor, v.reason, v.created_at);

      // 证据：先按 (id, version) 清掉再整批写——重放时证据集合可能少了几条，
      // 只 UPSERT 会残留旧引用，导致「已失效的证据仍能被追到」。
      this.db.prepare('DELETE FROM reflection_evidence WHERE reflection_id = ? AND version = ?')
        .run(r.reflection_id, v.version);
      const insEvidence = this.db.prepare(`
        INSERT OR REPLACE INTO reflection_evidence (
          reflection_id, version, ref, mem_id, layer, mem_version, content_hash, excerpt_hash, score, recall_request_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const e of evidence) {
        insEvidence.run(
          e.reflection_id, e.version, e.ref, e.mem_id, e.layer, e.mem_version,
          e.content_hash, e.excerpt_hash, e.score, e.recall_request_id,
        );
      }

      const insLink = this.db.prepare(`
        INSERT OR REPLACE INTO reflection_links (from_id, to_id, relation, created_at) VALUES (?, ?, ?, ?)
      `);
      for (const link of links) insLink.run(link.from_id, link.to_id, link.relation, link.created_at);

      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  async getReflection(reflection_id: string): Promise<ReflectionRecord | null> {
    const row = this.db.prepare('SELECT * FROM reflections WHERE reflection_id = ?')
      .get(reflection_id) as Record<string, unknown> | undefined;
    return row ? this.rowToReflection(row) : null;
  }

  async listReflections(filter: ReflectionQueryFilter): Promise<ReflectionRecord[]> {
    const conds: string[] = [];
    const params: (string | number)[] = [];
    if (filter.project_id) { conds.push('project_id = ?'); params.push(filter.project_id); }
    if (filter.kind) { conds.push('kind = ?'); params.push(filter.kind); }
    if (filter.status) { conds.push('status = ?'); params.push(filter.status); }
    if (filter.topic_key) { conds.push('topic_key = ?'); params.push(filter.topic_key); }
    if (filter.since !== undefined) { conds.push('updated_at >= ?'); params.push(filter.since); }
    if (filter.until !== undefined) { conds.push('updated_at <= ?'); params.push(filter.until); }
    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const offset = Math.max(0, Math.floor(filter.offset ?? 0));
    const limit = filter.limit === undefined ? -1 : Math.max(0, Math.floor(filter.limit));
    const rows = this.db
      .prepare(`SELECT * FROM reflections ${where} ORDER BY updated_at DESC, reflection_id ASC LIMIT ? OFFSET ?`)
      .all(...params, limit, offset) as Record<string, unknown>[];
    return rows.map((row) => this.rowToReflection(row));
  }

  async listReflectionVersions(reflection_id: string): Promise<ReflectionVersionRecord[]> {
    const rows = this.db
      .prepare('SELECT * FROM reflection_versions WHERE reflection_id = ? ORDER BY version ASC')
      .all(reflection_id) as Record<string, unknown>[];
    return rows.map((row) => ({
      reflection_id: row.reflection_id as string,
      version: row.version as number,
      content: row.content as string,
      content_hash: row.content_hash as string,
      status: row.status as ReflectionStatus,
      actor: row.actor as string,
      reason: row.reason as string,
      created_at: row.created_at as number,
    }));
  }

  async listReflectionEvidence(reflection_id: string, version?: number): Promise<ReflectionEvidenceRecord[]> {
    const rows = (version === undefined
      ? this.db.prepare('SELECT * FROM reflection_evidence WHERE reflection_id = ? ORDER BY version ASC, ref ASC').all(reflection_id)
      : this.db.prepare('SELECT * FROM reflection_evidence WHERE reflection_id = ? AND version = ? ORDER BY ref ASC').all(reflection_id, version)) as Record<string, unknown>[];
    return rows.map((row) => ({
      reflection_id: row.reflection_id as string,
      version: row.version as number,
      ref: row.ref as string,
      mem_id: row.mem_id as string,
      layer: row.layer as string,
      mem_version: row.mem_version as number,
      content_hash: row.content_hash as string,
      excerpt_hash: row.excerpt_hash as string,
      score: nullableNumber(row.score),
      recall_request_id: nullableString(row.recall_request_id),
    }));
  }

  async listReflectionLinks(reflection_id: string): Promise<ReflectionLinkRecord[]> {
    const rows = this.db
      .prepare('SELECT * FROM reflection_links WHERE from_id = ? ORDER BY created_at ASC, to_id ASC')
      .all(reflection_id) as Record<string, unknown>[];
    return rows.map((row) => ({
      from_id: row.from_id as string,
      to_id: row.to_id as string,
      relation: row.relation as ReflectionLinkRecord['relation'],
      created_at: row.created_at as number,
    }));
  }

  async setReflectionStatus(
    reflection_id: string,
    status: ReflectionStatus,
    opts: { now: number; from?: ReflectionStatus; superseded_by?: string | null; verified_at?: number },
  ): Promise<boolean> {
    const sets = ['status = ?', 'updated_at = ?'];
    const params: (string | number | null)[] = [status, opts.now];
    if (opts.superseded_by !== undefined) { sets.push('superseded_by = ?'); params.push(opts.superseded_by); }
    // 只有真的推进了状态才会写 last_verified_at（同一句 UPDATE，from 不匹配就不改）
    if (opts.verified_at !== undefined) { sets.push('last_verified_at = ?'); params.push(opts.verified_at); }
    const where = ['reflection_id = ?'];
    params.push(reflection_id);
    if (opts.from !== undefined) { where.push('status = ?'); params.push(opts.from); }
    const result = this.db.prepare(`UPDATE reflections SET ${sets.join(', ')} WHERE ${where.join(' AND ')}`).run(...params);
    return Number(result.changes) > 0;
  }

  async findReflectionsByEvidence(
    mem_id: string,
    opts?: { content_hash?: string },
  ): Promise<Array<{ reflection_id: string; version: number; mem_id: string; content_hash: string }>> {
    const rows = (opts?.content_hash === undefined
      ? this.db.prepare('SELECT reflection_id, version, mem_id, content_hash FROM reflection_evidence WHERE mem_id = ? ORDER BY reflection_id ASC, version ASC').all(mem_id)
      : this.db.prepare('SELECT reflection_id, version, mem_id, content_hash FROM reflection_evidence WHERE mem_id = ? AND content_hash = ? ORDER BY reflection_id ASC, version ASC').all(mem_id, opts.content_hash)) as Record<string, unknown>[];
    return rows.map((row) => ({
      reflection_id: row.reflection_id as string,
      version: row.version as number,
      mem_id: row.mem_id as string,
      content_hash: row.content_hash as string,
    }));
  }

  /** 列 → 对象：空值只给 null / 缺省；JSON 列坏了返回 null（不冒充空数组） */
  private rowToReflection(row: Record<string, unknown>): ReflectionRecord {
    const str = (key: string): string | undefined => (typeof row[key] === 'string' && row[key] ? row[key] as string : undefined);
    return {
      reflection_id: row.reflection_id as string,
      project_id: row.project_id as string,
      kind: row.kind as ReflectionRecord['kind'],
      status: row.status as ReflectionStatus,
      title: nullableString(row.title),
      content: row.content as string,
      scope: nullableJson<ReflectionRecord['scope']>(row.scope_json),
      topic_key: nullableString(row.topic_key),
      conclusions: nullableJson<ReflectionRecord['conclusions']>(row.conclusions_json),
      uncertainties: nullableJson<string[]>(row.uncertainties_json),
      conflicts: nullableJson<ReflectionRecord['conflicts']>(row.conflicts_json),
      source_run_id: row.source_run_id as string,
      model: nullableJson<ReflectionRecord['model']>(row.model_json) ?? { model: '', tier: 'free' },
      prompt_version: row.prompt_version as string,
      policy_version: row.policy_version as string,
      version: row.version as number,
      content_hash: row.content_hash as string,
      superseded_by: nullableString(row.superseded_by),
      expires_at: nullableNumber(row.expires_at),
      last_verified_at: nullableNumber(row.last_verified_at),
      created_at: row.created_at as number,
      updated_at: row.updated_at as number,
      ...(str('user_id') ? { user_id: str('user_id') } : {}),
      ...(str('team_id') ? { team_id: str('team_id') } : {}),
      ...(str('enterprise_id') ? { enterprise_id: str('enterprise_id') } : {}),
    };
  }
}
