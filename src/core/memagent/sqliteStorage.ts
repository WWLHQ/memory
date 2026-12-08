// SqliteStorage（§5.3）：桌面/CLI 本地库 = P0 主源（需求规格书 §2 端壳注入、§5.3 存储端点表）。
// 基于 node:sqlite（Node ≥22.13 内置，零依赖），与 InMemoryStorage 接口同构：
// memories/audit 两表，领域列冗余建索引供 Filter 下推，完整对象以 JSON doc 保真存取。
import { DatabaseSync } from 'node:sqlite';
import { auditAgentOf } from './auditLog.ts';
import { isSealedL0, type L0BlobMeta, type L0BlobStore } from './l0Store.ts';
import type { AuditQueryFilter, AuditRecord, CreateProjectInput, Filter, ListProjectsFilter, Memory, ProjectRecord, StorageBackend } from './types.ts';
import type { ReflectRunFilter, ReflectRunRecord } from './reflectionStore.ts';
import type { ReflectionDerivedStore } from './reflectionStore.ts';
import { REFLECTION_DERIVED_DDL, SqliteReflectionDerivedStore } from './reflectionDerivedSqlite.ts';
import { buildStaleEvent, REFLECT_STALE_OUTBOX_DDL, type ReflectOutboxStore, type StaleOutboxEvent } from './reflectionOutbox.ts';
import { REFLECT_APPROVAL_DDL, type ReflectApprovalStore } from './reflectionApproval.ts';
import { SqliteReflectApprovalStore } from './reflectionApprovalSqlite.ts';
import { extractEntities, MEMORY_ENTITY_MAX, type MemoryLinkStore, type MemoryNeighbor } from './entityGraph.ts';

/** FileStorage 的审计回显同构（主进程设置页读 auditStats；SQLite 审计在库内，归档/损坏均为 0，如实写 0） */
export interface SqliteAuditStats {
  path: string;
  archive_dir: string;
  rows: number;
  bytes: number;
  archive_files: number;
  archive_bytes: number;
  archived_rows: number;
  skipped_lines: number;
  readonly: boolean;
  migrated_rows: number;
  legacy_rows_in_ledger: number;
  corruption: null;
}

/**
 * A 方案（2026-12-05）：dense 索引映射钩子。
 * 存储层只负责「账本这一行的正文变了就通知一声」，具体怎么建映射（内存矩阵 / sqlite 索引表）
 * 由装配层实现；存储层不认识向量、不认识 sqlite 索引表，更不能在这里算 embedding。
 * 三条纪律：同步调用、失败不得影响账本提交、未接入时行为逐字不变。
 */
export interface DenseIndexHook {
  /** 正文已落库：建立 mem_id → 正文 的映射（正文不变时应幂等，只更新 hash） */
  ensure(mem_id: string, text: string): void;
  /** 记忆已删除：清掉映射（矩阵行留空洞，由索引层自己决定） */
  drop(mem_id: string): void;
}

/** drop-in 选项：与 FileStorage 的常用装配选项同构（L0 原数据库钩子；其余为兼容占位） */
export interface SqliteStorageOptions {
  l0?: L0BlobStore;
  auditPath?: string;
  journal?: boolean;
  /** dense 索引映射钩子（构造后可用 `attachDenseIndex` 补注：hybrid 装配晚于 storage 构造） */
  denseIndex?: DenseIndexHook;
}

export class SqliteStorage implements StorageBackend {
  private db: DatabaseSync;
  private open = true; // node:sqlite（22.x）无稳定 isOpen 属性，自管幂等关闭
  private readonly opts: SqliteStorageOptions;
  /** CAS 批量语义：SQLite 每条 run 已原子落盘；begin/commit 仅需事务分组，缺省 no-op 不破坏语义 */
  private batching = false;
  /** 待删旧 L0 密文：新密文与账本行先落，成功后才删旧信封（与 FileStorage commitBatch 同口径） */
  private pendingL0Deletes = new Set<string>();
  /** A 方案：dense 索引映射钩子（装配层补注；null = 未接入，行为与改造前逐字一致） */
  private denseIndex: DenseIndexHook | null;
  /**
   * 进程内召回候选缓存（2026-12-06）：listMemories 每次读 48MB doc + JSON.parse ≈500ms，
   * 命中缓存 ≈0ms。按 project 维护 `mem_id → Memory` 有序表（插入顺序 = rowid 顺序），
   * 写回 access_count 时只局部打补丁，绝不整批清空——否则每次召回后的 writeback 都会
   * 让下一次召回重新付 500ms。无 project_id 的全库读口明确绕过，避免同一批对象再驻留一份。
   */
  private listCache = new Map<string, Map<string, Memory>>();
  private listCacheVersion = -1;
  private listCacheHits = 0;
  private listCacheMisses = 0;
  private listCacheEnabled = true;
  /**
   * 登录假死优化（2026-12-06）：登录后多块面板同时挂载，各自全量拉 queryAudit({}) /
   * listMemories({})——每笔全表 JSON.parse ≈180/280ms，在主进程事件循环上串成数秒，
   * 整窗假死。两条进程内缓存让同屏 burst 只付一次全表成本：
   *  · audit 全表缓存：审计只追加（无 DELETE/UPDATE），键 = (count, max_seq)，
   *    新增一行即失效，绝不拿旧账本冒充；2026-12-06 起改为**增量续读**：
   *    键变了只补 `seq > 已缓存末号` 的新行（实测全表 8.8 万行/35MB，每次全扫 ~280ms，
   *    而账本每写一条都会让缓存失效 → 读口几乎每次都全扫，主线程被反复占住）。
   *  · 全库记忆缓存：记忆会变更，键 = PRAGMA data_version（任何写都失效），保守但正确。
   * 返回时都做浅拷贝（调用方可能就地 sort），对象仍共享——与 InMemoryStorage 同语义。
   */
  private auditFullCache: { key: string; rows: AuditRecord[]; lastSeq: number } | null = null;
  private fullListCache: { key: number; rows: Memory[] } | null = null;

  /**
   * S1-B：派生知识端口（reflections / 版本 / 证据 / 链接）。
   * 与记忆主表共用同一个 DatabaseSync 连接（单写者、同一 WAL），因此 `saveReflection`
   * 可以用真正的事务保证「记录 + 版本 + 证据 + 链接」一起成、一起败。
   */
  readonly reflections: ReflectionDerivedStore;
  /** S1-4：stale outbox 端口（写路径同事务登记；消费侧按事件反查派生记录） */
  readonly reflectOutbox: ReflectOutboxStore;
  /** S2：Reflect 写回审批与幂等账本（规格 §6.4） */
  readonly reflectApprovals: ReflectApprovalStore;
  /** S5-H12：实体图（记忆 ↔ 实体倒排）；写入与 putMemory 同事务维护 */
  readonly memoryLinks: MemoryLinkStore;
  /** outbox 事件号尾序：同一毫秒内多次写同一 mem_id 也不撞主键 */
  private staleSeq = 0;

  constructor(dbPath: string, opts: SqliteStorageOptions = {}) {
    this.opts = opts;
    this.denseIndex = opts.denseIndex ?? null;
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS memories (
        mem_id      TEXT PRIMARY KEY,
        project_id  TEXT NOT NULL,
        layer       TEXT NOT NULL,
        decay_class TEXT NOT NULL,
        doc         TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_memories_filter
        ON memories (project_id, layer, decay_class);
      CREATE TABLE IF NOT EXISTS audit (
        seq        INTEGER PRIMARY KEY AUTOINCREMENT,
        request_id TEXT NOT NULL,
        action     TEXT NOT NULL,
        ts         INTEGER NOT NULL,
        doc        TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_audit_query
        ON audit (request_id, action, ts);
      -- OPT-6（2026-12-08）：窗口化查询索引。
      -- idx_audit_action_ts 服务「某几类 action + 时间窗」（看板/生长/反思：最左列等值 + 第二列范围）；
      -- idx_audit_ts 服务全量按时间倒序（审计页/digest：避免全表排序）。
      -- 两者 IF NOT EXISTS + 同步 DDL，旧库启动自动补；idx_audit_query 保留给按 request_id 精确取明细。
      CREATE INDEX IF NOT EXISTS idx_audit_action_ts
        ON audit (action, ts DESC);
      CREATE INDEX IF NOT EXISTS idx_audit_ts
        ON audit (ts DESC);
      CREATE TABLE IF NOT EXISTS projects (
        project_id   TEXT PRIMARY KEY,
        kind         TEXT NOT NULL,
        owner_user_id TEXT,
        display_name TEXT,
        created_at   INTEGER NOT NULL,
        created_by   TEXT NOT NULL,
        doc          TEXT NOT NULL
      );
      -- S1-A（2026-12-07）：Reflect 运行记录（规格 REFLECT-HINDSIGHT-ALIGN §6.1）。
      -- 列冗余出来是为了按项目/用户/时间走索引，正文类字段一律 JSON 保真。
      CREATE TABLE IF NOT EXISTS reflect_runs (
        request_id         TEXT PRIMARY KEY,
        audit_id           TEXT NOT NULL,
        project_id         TEXT NOT NULL,
        user_id            TEXT,
        team_id            TEXT,
        enterprise_id      TEXT,
        session_id         TEXT,
        client             TEXT,
        query              TEXT NOT NULL,
        answer             TEXT NOT NULL,
        conclusions_json   TEXT NOT NULL,
        uncertainties_json TEXT NOT NULL,
        conflicts_json     TEXT NOT NULL,
        based_on_json      TEXT NOT NULL,
        usage_json         TEXT NOT NULL,
        budget_level       TEXT NOT NULL,
        prompt_version     TEXT NOT NULL,
        policy_version     TEXT NOT NULL,
        model_json         TEXT NOT NULL,
        -- S1-B2.1：注入清单（derived_used），未注入为 NULL，不补空数组
        derived_used_json  TEXT,
        status             TEXT NOT NULL,
        error_code         TEXT,
        echo_pre_hash      TEXT,
        echo_final_hash    TEXT,
        created_at         INTEGER NOT NULL,
        expires_at         INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_reflect_runs_project
        ON reflect_runs (project_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_reflect_runs_user
        ON reflect_runs (user_id, created_at DESC);
      -- S5-H12（2026-12-08）：实体图倒排（记忆 ↔ 实体）。旧库启动即补齐，无需迁移脚本。
      -- 只存实体键与权重，不复制正文；图扩展召回按 (project_id, entity) 反查同项目邻居。
      CREATE TABLE IF NOT EXISTS memory_links (
        mem_id     TEXT NOT NULL,
        project_id TEXT NOT NULL,
        entity     TEXT NOT NULL,
        weight     REAL NOT NULL DEFAULT 1,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (mem_id, entity)
      );
      CREATE INDEX IF NOT EXISTS idx_memory_links_entity
        ON memory_links (project_id, entity);
    `);
    // S1-B2.1 补列：CREATE TABLE IF NOT EXISTS 对已存在的旧表不生效，加列必须单独 ALTER。
    // 只加一列派生注入清单，不动正文列（旧行该列保持 NULL = 当时没有注入概念，不补空数组）。
    const runCols = this.db.prepare('PRAGMA table_info(reflect_runs)').all() as unknown as Array<{ name: string }>;
    if (!runCols.some((c) => c.name === 'derived_used_json')) {
      this.db.exec('ALTER TABLE reflect_runs ADD COLUMN derived_used_json TEXT');
    }
    // S1-B：派生知识四表（规格 §6.2 §6.3）。旧库启动即补齐，不需要迁移脚本。
    this.db.exec(REFLECTION_DERIVED_DDL);
    this.reflections = new SqliteReflectionDerivedStore(this.db);
    // S1-4：stale outbox（规格 §6.4）。写路径与记忆写入同事务登记，后台 60s 消费。
    this.db.exec(REFLECT_STALE_OUTBOX_DDL);
    this.reflectOutbox = this.createOutboxStore();
    // S2：Reflect 写回审批 + 幂等账本（规格 §6.4）。旧库启动即补齐两张表。
    this.db.exec(REFLECT_APPROVAL_DDL);
    this.reflectApprovals = new SqliteReflectApprovalStore(this.db);
    // S5-H12：图扩展只读口（写入见 replaceMemoryLinks，与 putMemory 同事务）
    this.memoryLinks = {
      neighbors: async (projectId: string, memIds: readonly string[], limit: number) => {
        const ids = [...new Set(memIds.filter((id) => typeof id === 'string' && id))];
        if (ids.length === 0 || !projectId) return [];
        const cap = Math.max(1, Math.min(Math.floor(limit) || 0, 20));
        const marks = ids.map(() => '?').join(',');
        const rows = this.db.prepare(
          `SELECT l.mem_id AS mem_id, MIN(l.entity) AS via, COUNT(*) AS shared
             FROM memory_links l
            WHERE l.project_id = ?
              AND l.mem_id NOT IN (${marks})
              AND l.entity IN (SELECT entity FROM memory_links WHERE mem_id IN (${marks}))
            GROUP BY l.mem_id
            ORDER BY shared DESC, l.mem_id ASC
            LIMIT ?`,
        ).all(projectId, ...ids, ...ids, cap) as unknown as Array<{ mem_id: string; via: string; shared: number }>;
        return rows.map((r): MemoryNeighbor => ({ mem_id: r.mem_id, via: r.via, shared: Number(r.shared) }));
      },
    };
  }

  /** L0 拆分：与 FileStorage.splitL0FromRow 同口径——合法信封先落 L0 库，行只留 has_l0；
   *  旧密文等本次账本提交后再删（pendingL0Deletes），失败保留孤儿不丢唯一原文。 */
  private async splitL0FromRow(m: Memory, l0Meta?: L0BlobMeta): Promise<Memory> {
    const l0 = this.opts.l0;
    if (!l0) return m;
    const envelope = m.content_l0_enc;
    if (envelope) {
      if (!isSealedL0(envelope)) return m; // 非法信封不搬不删，交给上层显式处理
      await l0.put(m.mem_id, { envelope, sealed_at: m.updated_at ?? m.created_at, ...l0Meta });
      this.pendingL0Deletes.delete(m.mem_id);
      return { ...m, content_l0_enc: undefined, has_l0: true };
    }
    if (m.has_l0) {
      this.pendingL0Deletes.delete(m.mem_id);
      return m;
    }
    const stale = await l0.get(m.mem_id);
    if (stale) this.pendingL0Deletes.add(m.mem_id);
    return m;
  }

  /**
   * A 方案（2026-12-05）：补注 dense 索引钩子。hybrid 装配晚于 storage 构造，只能事后挂上；
   * 传 null 可摘掉（开关关闭 / 降级时停止维护索引）。重复调用以最后一次为准。
   */
  attachDenseIndex(hook: DenseIndexHook | null): void {
    this.denseIndex = hook;
  }

  /** 账本已落盘 → 通知索引；索引失败只丢一条映射（下次 reload 会从 dense_mem 表重建），不阻断写入 */
  private notifyDenseEnsure(mem_id: string, content: string | undefined): void {
    if (!this.denseIndex || !content) return;
    try { this.denseIndex.ensure(mem_id, content); } catch { /* 同上 */ }
  }

  private notifyDenseDrop(mem_id: string): void {
    if (!this.denseIndex) return;
    try { this.denseIndex.drop(mem_id); } catch { /* 同上 */ }
  }

  /**
   * S1-4：写路径与 outbox 同事务。node:sqlite 的 run() 单条已原子，但「记忆行 + 事件行」
   * 两条必须一起成或一起败——否则会出现「正文改了、没人知道要标失效」。
   */
  private withTx<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      try { this.db.exec('ROLLBACK'); } catch { /* 回滚失败保持原错抛出 */ }
      throw error;
    }
  }

  /** 读一行正文（只读 content，用于判断「这次写有没有改正文」；不存在返回 null） */
  private readDocContent(mem_id: string): { mem_id: string; content: string } | null {
    const row = this.db.prepare('SELECT doc FROM memories WHERE mem_id = ?').get(mem_id) as { doc: string } | undefined;
    if (!row) return null;
    try {
      const m = JSON.parse(row.doc) as Memory;
      return { mem_id, content: typeof m.content === 'string' ? m.content : '' };
    } catch {
      return { mem_id, content: '' };
    }
  }

  /**
   * 正文真变了才登记事件：新插入没有引用者（无需事件）；正文相同（只改 access_count 等）
   * 也不该让派生知识失效——否则每次召回回写都把观点层打成 stale。
   */
  private enqueueStaleChange(
    prev: { mem_id: string; content: string } | null,
    next: { mem_id: string; content: string } | null,
    now: number,
  ): void {
    if (!prev) return;
    if (next && next.content === prev.content) return;
    const event = buildStaleEvent({
      mem_id: prev.mem_id,
      content: next ? next.content : null,
      now,
      seq: (this.staleSeq += 1),
    });
    this.insertStaleEvent(event);
  }

  private insertStaleEvent(event: StaleOutboxEvent): void {
    this.db.prepare(`
      INSERT INTO reflect_stale_outbox (event_id, mem_id, new_content_hash, deleted, enqueued_at, processed_at, result)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(event_id) DO NOTHING
    `).run(
      event.event_id, event.mem_id, event.new_content_hash, event.deleted ? 1 : 0,
      event.enqueued_at, event.processed_at, event.result,
    );
  }

  private createOutboxStore(): ReflectOutboxStore {
    return {
      enqueueStaleEvent: async (event: StaleOutboxEvent) => { this.insertStaleEvent(event); },
      listPendingStaleEvents: async (limit: number) => {
        const n = Math.max(1, Math.floor(limit));
        const rows = this.db.prepare(
          'SELECT * FROM reflect_stale_outbox WHERE processed_at IS NULL ORDER BY enqueued_at ASC, event_id ASC LIMIT ?',
        ).all(n) as Record<string, unknown>[];
        return rows.map((row) => ({
          event_id: row.event_id as string,
          mem_id: row.mem_id as string,
          new_content_hash: typeof row.new_content_hash === 'string' ? row.new_content_hash : null,
          deleted: Number(row.deleted) === 1,
          enqueued_at: Number(row.enqueued_at),
          processed_at: typeof row.processed_at === 'number' ? row.processed_at : null,
          result: typeof row.result === 'string' ? row.result : null,
        }));
      },
      markStaleEventProcessed: async (event_id: string, processed_at: number, result: string) => {
        // 幂等：首次处理时间与结果都不被后来的重复消费改写
        this.db.prepare(
          `UPDATE reflect_stale_outbox
              SET processed_at = COALESCE(processed_at, ?), result = COALESCE(result, ?)
            WHERE event_id = ?`,
        ).run(processed_at, result, event_id);
      },
    };
  }

  async putMemory(m: Memory, l0Meta?: L0BlobMeta): Promise<void> {
    const row = await this.splitL0FromRow(m, l0Meta);
    const prev = this.readDocContent(row.mem_id);
    const now = Date.now();
    this.withTx(() => {
      this.db
        .prepare(
          `INSERT INTO memories (mem_id, project_id, layer, decay_class, doc)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(mem_id) DO UPDATE SET
             project_id = excluded.project_id,
             layer = excluded.layer,
             decay_class = excluded.decay_class,
             doc = excluded.doc`,
        )
        .run(row.mem_id, row.project_id, row.layer, row.decay_class, JSON.stringify(row));
      // S1-4：正文变化同事务登记；新插入 / 正文未变不登记
      this.enqueueStaleChange(prev, { mem_id: row.mem_id, content: typeof row.content === 'string' ? row.content : '' }, now);
      // S5-H12：实体倒排同事务维护（删旧 + 写新）；失败会让整个 put 回滚，不留半套边
      this.replaceMemoryLinks(row, now);
    });
    this.patchListCache(row); // 本连接写不改变 data_version → 按 mem_id 局部打补丁
    // 账本提交之后才通知索引：先建映射再落库，会留下「索引有这条、账本没有」的幽灵条目
    this.notifyDenseEnsure(row.mem_id, row.content);
    await this.flushPendingL0Deletes();
  }

  /** S5-H12：把一条记忆的实体倒排重写（调用方保证在事务内）；固定 ≤12 条，不复制正文。 */
  private replaceMemoryLinks(m: Memory, now: number): void {
    this.db.prepare('DELETE FROM memory_links WHERE mem_id = ?').run(m.mem_id);
    const entities = extractEntities(m).slice(0, MEMORY_ENTITY_MAX);
    if (entities.length === 0) return;
    const insert = this.db.prepare(
      `INSERT INTO memory_links (mem_id, project_id, entity, weight, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(mem_id, entity) DO UPDATE SET
         project_id = excluded.project_id,
         weight = excluded.weight,
         updated_at = excluded.updated_at`,
    );
    for (const entity of entities) insert.run(m.mem_id, m.project_id, entity, 1, now);
  }

  /** 账本已落盘 → 删旧密文；删除失败显式告警但不回滚账本（与 FileStorage.deleteL0Now 同口径） */
  private async flushPendingL0Deletes(): Promise<void> {
    if (this.pendingL0Deletes.size === 0) return;
    const l0 = this.opts.l0;
    if (!l0) return;
    const failed: string[] = [];
    for (const id of this.pendingL0Deletes) {
      try { await l0.delete(id); this.pendingL0Deletes.delete(id); }
      catch { failed.push(id); }
    }
    if (failed.length > 0) {
      throw new Error(`账本已提交，但 L0 密文清理失败（保留为待核对孤儿）：${failed.join(', ')}`);
    }
  }

  async getMemory(mem_id: string): Promise<Memory | null> {
    const row = this.db.prepare('SELECT doc FROM memories WHERE mem_id = ?').get(mem_id) as
      | { doc: string }
      | undefined;
    const m = row ? (JSON.parse(row.doc) as Memory) : null;
    return m && !m.deleted ? m : null; // 墓碑对常规读取不可见
  }

  /**
   * 只缓存「单 project、无墓碑/层/衰减额外过滤」的读口——这正是召回 P1/P_SYSTEM 的形状。
   * 其它形状仍走库，避免为一个罕见 filter 再驻留一份 8500 条对象。
   */
  private listCacheProject(filter: Filter): string | null {
    if (!filter.project_id || filter.layer || filter.decay_class || filter.include_deleted) return null;
    return filter.project_id;
  }

  /** 跨连接写检测：SQLite 的 data_version 对本连接自己的写不变，对外部连接写 +1。 */
  private currentDataVersion(): number {
    try {
      const row = this.db.prepare('PRAGMA data_version').get() as { data_version?: number } | undefined;
      return Number(row?.data_version ?? 0);
    } catch {
      return 0; // 探测失败就退化成「版本未知」：下次读仍走库，绝不拿旧缓存冒充
    }
  }

  /** 外部连接写过 → 整批作废；本连接的写走下面的 patch，不调这里。 */
  private invalidateListCache(): void {
    this.listCache.clear();
    this.fullListCache = null; // 关闭/清空时一并释放全库快照（几十 MB 常驻）
  }

  /** 本连接写：按 mem_id 局部打补丁，writeback 改 access_count 不再让下次召回重付 500ms。 */
  private patchListCache(row: Memory): void {
    // 全库缓存同样局部打补丁：新行追加（rowid 递增）、旧行原位替换，排序与扫库结果一致
    if (this.fullListCache) {
      const idx = this.fullListCache.rows.findIndex((m) => m.mem_id === row.mem_id);
      const clone = JSON.parse(JSON.stringify(row)) as Memory;
      if (idx >= 0) this.fullListCache.rows[idx] = clone;
      else this.fullListCache.rows.push(clone);
    }
    for (const [pid, map] of this.listCache) {
      if (pid !== row.project_id && map.has(row.mem_id)) map.delete(row.mem_id); // project 迁移
    }
    const map = this.listCache.get(row.project_id);
    if (!map) return; // 该 project 尚未缓存 → 按需从库装载，无需提前占内存
    map.set(row.mem_id, JSON.parse(JSON.stringify(row)) as Memory); // 与落库 doc 同构（undefined 字段不残留）
  }

  private dropFromListCache(mem_id: string): void {
    if (this.fullListCache) {
      const idx = this.fullListCache.rows.findIndex((m) => m.mem_id === mem_id);
      if (idx >= 0) this.fullListCache.rows.splice(idx, 1);
    }
    for (const map of this.listCache.values()) map.delete(mem_id);
  }

  /** 启动空闲预热：把指定 project 的候选集读一次进缓存；失败只影响命中率，不改账本。 */
  async warmListCache(filter: Filter = { project_id: 'P1' }): Promise<number> {
    return (await this.listMemories(filter)).length;
  }

  /** 逃生阀/测试钩子：关闭后所有读口走库，结果口径不变（C 变异验证用）。 */
  setListCacheEnabled(enabled: boolean): void {
    this.listCacheEnabled = enabled;
    if (!enabled) this.invalidateListCache();
  }

  clearListCache(): void { this.invalidateListCache(); }

  listCacheStats(): { enabled: boolean; entries: number; hits: number; misses: number } {
    return {
      enabled: this.listCacheEnabled,
      entries: this.listCache.size,
      hits: this.listCacheHits,
      misses: this.listCacheMisses,
    };
  }

  async listMemories(filter: Filter): Promise<Memory[]> {
    const projectId = this.listCacheProject(filter);
    // 登录假死优化：**仅当 filter 为空（{} 或只带 include_deleted）**才走全库缓存——
    // listCacheProject 对「带 project 但带 layer/decay」的读口也返回 null（不可按项目缓存），
    // 那些必须照常走 SQL 过滤，绝不能被全库分支吞掉过滤条件。
    const isUnfilteredScan = !filter.project_id && !filter.layer && !filter.decay_class;
    if (!projectId && isUnfilteredScan) {
      const includeDeleted = filter.include_deleted === true;
      const dv = this.listCacheEnabled ? this.currentDataVersion() : -2;
      if (this.fullListCache?.key === dv) {
        const rows = this.fullListCache.rows;
        return includeDeleted ? rows.slice() : rows.filter((m) => !m.deleted);
      }
      const parsed = this.scanMemoriesAll();
      if (this.listCacheEnabled && parsed.length <= 50_000) {
        // 读期间的外部写也要计入版本（与 per-project 缓存同口径）；本连接写走 patchListCache
        this.fullListCache = { key: this.currentDataVersion(), rows: parsed };
      }
      return includeDeleted ? parsed.slice() : parsed.filter((m) => !m.deleted);
    }
    if (this.listCacheEnabled) {
      const dv = this.currentDataVersion();
      if (dv !== this.listCacheVersion) {
        this.listCache.clear(); // 外部连接改过账本 → 整批缓存作废
        this.listCacheVersion = dv;
      }
      const cached = this.listCache.get(projectId!);
      if (cached) {
        this.listCacheHits += 1;
        return [...cached.values()].filter((m) => !m.deleted); // 墓碑默认隐藏（D2），缓存内保留供 patch 用
      }
    }
    this.listCacheMisses += 1;
    const conds: string[] = [];
    const params: string[] = [];
    if (filter.project_id) {
      conds.push('project_id = ?');
      params.push(filter.project_id);
    }
    if (filter.layer) {
      conds.push('layer = ?');
      params.push(filter.layer);
    }
    if (filter.decay_class) {
      conds.push('decay_class = ?');
      params.push(filter.decay_class);
    }
    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const rows = this.db
      .prepare(`SELECT doc FROM memories ${where} ORDER BY rowid`)
      .all(...params) as { doc: string }[];
    const parsed = rows.map((r) => JSON.parse(r.doc) as Memory);
    const result = parsed.filter((m) => filter.include_deleted || !m.deleted); // 墓碑默认隐藏（D2）
    if (projectId && this.listCacheEnabled) {
      // parsed 含墓碑、按 rowid 顺序——正好是缓存要保的「项目全量快照」
      this.listCache.set(projectId, new Map(parsed.map((m) => [m.mem_id, m] as const)));
      this.listCacheVersion = this.currentDataVersion(); // 读期间的外部写也要计入版本
    }
    return result;
  }

  /** 全库扫描（无 project 过滤）：登录假死优化的回填路径，与 listMemories 主路径同一 rowid 顺序。 */
  private scanMemoriesAll(): Memory[] {
    const rows = this.db.prepare('SELECT doc FROM memories ORDER BY rowid').all() as { doc: string }[];
    return rows.map((r) => JSON.parse(r.doc) as Memory);
  }

  /**
   * P2（2026-12-05）：dense 预热用的轻量遍历——只取 mem_id 与正文。
   * 不走 `listMemories`：那会为 8400 条全量构造 Memory（含 1024 维 embedding），
   * 峰值上百 MB；预热只需要正文。
   *
   * keyset 分页：`after` 传上一页最后一条 mem_id（首页空串），按 mem_id 升序返回游标之后的
   * `limit` 条。不用 offset：预热期间用户仍在写入，offset 会因插入而错位（重复/漏扫）。
   * 排除墓碑与已合并条目——它们不参与召回，编码了也是白算。
   */
  listWarmupTexts(after = '', limit = 200): { mem_id: string; content: string }[] {
    const rows = this.db.prepare(
      `SELECT mem_id, json_extract(doc, '$.content') AS content FROM memories
       WHERE mem_id > ?
         AND COALESCE(json_extract(doc, '$.deleted'), 0) = 0
         AND json_extract(doc, '$.merged_into') IS NULL
       ORDER BY mem_id
       LIMIT ?`,
    ).all(after, Math.max(1, limit)) as { mem_id: string; content?: string | null }[];
    return rows.map((r) => ({
      mem_id: r.mem_id,
      content: typeof r.content === 'string' ? r.content : '',
    }));
  }

  /**
   * P2.5（2026-12-05）：预热进度条的**分母**——与 `listWarmupTexts` 同一条 WHERE，
   * 只算 COUNT(*)。单独成方法是因为分母必须是「启动那一刻的真实可召回条目数」，
   * 拿缓存行数（唯一正文数）当分母会把进度条算到超过 100%。
   *
   * 只读一次（启动时），走 json_extract 全表扫约 20–40ms，不参与召回路径。
   */
  countWarmupTexts(): number {
    try {
      const row = this.db.prepare(
        `SELECT COUNT(*) AS c FROM memories
         WHERE COALESCE(json_extract(doc, '$.deleted'), 0) = 0
           AND json_extract(doc, '$.merged_into') IS NULL`,
      ).get() as { c?: number } | undefined;
      return Number(row?.c ?? 0);
    } catch {
      // 分母不可核算时如实回 0：UI 显示不确定进度，绝不编一个数字凑 100%
      return 0;
    }
  }

  async deleteMemory(mem_id: string): Promise<void> {
    const prev = await this.getMemory(mem_id);
    const prevDoc = this.readDocContent(mem_id);
    const now = Date.now();
    this.withTx(() => {
      this.db.prepare('DELETE FROM memories WHERE mem_id = ?').run(mem_id);
      // S1-4：删除也要登记（引用它的派生记录必须失效）；本来就没有这行 → 不登记
      this.enqueueStaleChange(prevDoc, null, now);
      // S5-H12：实体边同步清除，避免图扩展把已删记忆当邻居补回
      this.db.prepare('DELETE FROM memory_links WHERE mem_id = ?').run(mem_id);
    });
    this.dropFromListCache(mem_id);
    // 账本删除已提交 → 索引同步清映射（否则矩阵里会留下一条永远召不到、却占扫描位的行）
    this.notifyDenseDrop(mem_id);
    // 账本删除已提交 → 清 L0 密文；失败显式抛，绝不谎报「记忆未删」（与 FileStorage 同口径）
    if (prev && this.opts.l0) {
      try { await this.opts.l0.delete(mem_id); }
      catch (e) { throw new Error(`记忆账本已提交，但 L0 密文清理失败（已保留为待核对孤儿）：${String((e as Error)?.message ?? e)}`); }
    }
    this.pendingL0Deletes.delete(mem_id);
  }

  /** 可选 CAS：version + content 双匹配才写；与 FileStorage 同口径，不满足返回 false 不盲写 */
  async compareAndSwapMemory(expected: Memory, next: Memory): Promise<boolean> {
    const current = await this.getMemory(expected.mem_id);
    if (!current || current.deleted || current.version !== expected.version || current.content !== expected.content) return false;
    const row = await this.splitL0FromRow(next);
    const latest = await this.getMemory(expected.mem_id);
    if (!latest || latest.deleted || latest.version !== expected.version || latest.content !== expected.content) return false;
    const prevDoc = this.readDocContent(row.mem_id);
    const now = Date.now();
    this.withTx(() => {
      this.db.prepare(
        `UPDATE memories SET project_id = ?, layer = ?, decay_class = ?, doc = ? WHERE mem_id = ?`,
      ).run(row.project_id, row.layer, row.decay_class, JSON.stringify(row), row.mem_id);
      // S1-4：CAS 改了正文也要登记（版本变了但正文没变则不登记）
      this.enqueueStaleChange(prevDoc, { mem_id: row.mem_id, content: typeof row.content === 'string' ? row.content : '' }, now);
    });
    this.patchListCache(row);
    // 正文可能已改 → 映射 hash 必须跟着变（正文没变时 ensure 内部只是幂等 UPDATE）
    this.notifyDenseEnsure(row.mem_id, row.content);
    await this.flushPendingL0Deletes();
    return true;
  }

  /** 批量模式：SQLite 每条 run 已原子落盘；分组仅为接口兼容，commit 时统一清理旧 L0 */
  beginBatch(): void { this.batching = true; }
  commitBatch(): void {
    if (!this.batching && this.pendingL0Deletes.size === 0) return;
    this.batching = false;
    // L0 删除是异步端口；此处触发后不 await（commitBatch 接口是同步的），失败留孤儿由后续审计核对。
    void this.flushPendingL0Deletes().catch(() => {});
  }

  /** journal 兼容：SQLite WAL 自身即增量日志；无 FileStorage 式 journal 可压，空实现保持调用方不炸 */
  flushJournal(): void { /* WAL 自管，无需压缩 */ }

  /** 设置页审计回显：SQLite 审计存库内，归档/损坏计数如实为 0，不伪造 */
  get auditStats(): SqliteAuditStats {
    const n = (this.db.prepare('SELECT COUNT(*) AS n FROM audit').get() as { n: number }).n;
    return {
      path: this.opts.auditPath ?? '(sqlite:audit table)',
      archive_dir: '', rows: n, bytes: 0, archive_files: 0, archive_bytes: 0,
      archived_rows: 0, skipped_lines: 0, readonly: false,
      migrated_rows: 0, legacy_rows_in_ledger: 0, corruption: null,
    };
  }

  /** SQLite WAL 自管并发，无 FileStorage 式写锁降级只读；恒可写（构造失败直接抛错，不静默开空库） */
  get readOnly(): boolean { return false; }

  /** SQLite 库结构损坏由 DatabaseSync 构造时抛错（调用方已捕获），无「启动后才发现」的隔离通知 */
  takeCorruptionNotice(): { db_path: string; backup_path: string | null; error: string; ts: string } | null { return null; }
  /** SQLite 库无 FileStorage 式旧库内嵌审计，无需迁移 */
  migrateLegacyAudit(): number { return 0; }

  // ── 批次46-D6：项目注册表（多用户三池基础）──
  async createProject(input: CreateProjectInput): Promise<ProjectRecord> {
    const project_id = input.project_id.trim();
    if (!project_id) throw new Error('createProject.project_id 不能为空');
    const existing = this.db.prepare('SELECT 1 FROM projects WHERE project_id = ?').get(project_id);
    if (existing) throw new Error(`项目已存在：${project_id}`);
    const rec: ProjectRecord = {
      project_id,
      kind: input.kind ?? 'general',
      ...(input.enterprise_id ? { enterprise_id: input.enterprise_id } : {}),
      ...(input.team_id ? { team_id: input.team_id } : {}),
      owner_user_id: input.owner_user_id,
      display_name: input.display_name,
      created_at: Date.now(),
      created_by: input.created_by,
    };
    this.db
      .prepare('INSERT INTO projects (project_id, kind, owner_user_id, display_name, created_at, created_by, doc) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(rec.project_id, rec.kind, rec.owner_user_id ?? null, rec.display_name ?? null, rec.created_at, rec.created_by, JSON.stringify(rec));
    return rec;
  }

  async getProject(project_id: string): Promise<ProjectRecord | null> {
    const row = this.db.prepare('SELECT doc FROM projects WHERE project_id = ?').get(project_id) as { doc: string } | undefined;
    if (!row) return null;
    const rec = JSON.parse(row.doc) as ProjectRecord;
    // 落库时 undefined 以 null 存储，回读归一化为 undefined（与接口类型 ProjectRecord 一致）
    if (rec.owner_user_id === null) delete (rec as Partial<ProjectRecord>).owner_user_id;
    if (rec.display_name === null) delete (rec as Partial<ProjectRecord>).display_name;
    return rec;
  }

  async listProjects(filter?: ListProjectsFilter): Promise<ProjectRecord[]> {
    const conds: string[] = [];
    const params: (string | null)[] = [];
    if (filter?.kind) { conds.push('kind = ?'); params.push(filter.kind); }
    if (filter?.enterprise_id) { conds.push("json_extract(doc, '$.enterprise_id') = ?"); params.push(filter.enterprise_id); }
    if (filter?.team_id) { conds.push("json_extract(doc, '$.team_id') = ?"); params.push(filter.team_id); }
    if (filter?.owner_user_id) { conds.push('owner_user_id = ?'); params.push(filter.owner_user_id); }
    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const rows = this.db.prepare(`SELECT doc FROM projects ${where} ORDER BY project_id`).all(...params) as { doc: string }[];
    return rows.map((r) => {
      const rec = JSON.parse(r.doc) as ProjectRecord;
      if (rec.owner_user_id === null) delete (rec as Partial<ProjectRecord>).owner_user_id;
      if (rec.display_name === null) delete (rec as Partial<ProjectRecord>).display_name;
      return rec;
    });
  }

  async appendAudit(a: AuditRecord): Promise<void> {
    this.db
      .prepare('INSERT INTO audit (request_id, action, ts, doc) VALUES (?, ?, ?, ?)')
      .run(a.request_id, a.action, a.ts, JSON.stringify(a)); // append-only（4.3）
  }

  private auditWhere(filter: AuditQueryFilter): { where: string; params: (string | number)[] } {
    const conds: string[] = [];
    const params: (string | number)[] = [];
    if (filter.request_id) {
      conds.push('request_id = ?');
      params.push(filter.request_id);
    }
    if (filter.action) {
      conds.push('action = ?');
      params.push(filter.action);
    }
    if (filter.since !== undefined) {
      conds.push('ts >= ?');
      params.push(filter.since);
    }
    if (filter.until !== undefined) {
      conds.push('ts <= ?');
      params.push(filter.until);
    }
    return { where: conds.length ? `WHERE ${conds.join(' AND ')}` : '', params };
  }

  private recordMatches(a: AuditRecord, filter: AuditQueryFilter): boolean {
    if (filter.agent && auditAgentOf(a) !== filter.agent) return false;
    if (filter.display_action) {
      const shown = (a.detail as Record<string, unknown> | undefined)?.action;
      if ((typeof shown === 'string' && shown ? shown : a.action) !== filter.display_action) return false;
    }
    return true;
  }

  async queryAudit(filter: AuditQueryFilter): Promise<AuditRecord[]> {
    const { where, params } = this.auditWhere(filter);
    const paged = filter.limit !== undefined || filter.offset !== undefined;
    // 登录假死优化：无条件全量读（多面板聚合口径）走只追加缓存，键=(count,max_seq)——
    // 审计行只追加不可变，账本一动键就变，绝不返回旧账本。
    if (!where && !paged && !filter.agent && !filter.display_action) {
      const { n, s, key } = this.auditLedgerKeyParts();
      const cached = this.auditFullCache;
      if (cached?.key === key) return cached.rows.slice();
      // 增量续读：账本只追加，键变了通常只是尾部多了几行——补读差量即可，不必再扫全表。
      // 行数对不上（历史被删/被外部重写）就退回全表扫描，绝不拿拼接结果冒充完整账本。
      if (cached && s > cached.lastSeq && n - cached.rows.length > 0) {
        const added = this.db
          .prepare('SELECT seq, doc FROM audit WHERE seq > ? ORDER BY seq')
          .all(cached.lastSeq) as { seq: number; doc: string }[];
        if (added.length === n - cached.rows.length) {
          for (const r of added) cached.rows.push(JSON.parse(r.doc) as AuditRecord);
          cached.key = key;
          cached.lastSeq = s;
          return cached.rows.slice();
        }
      }
      const rows = this.scanAuditAll();
      this.auditFullCache = { key, rows, lastSeq: s };
      return rows.slice();
    }
    // 分页查询最新在前；无分页的旧调用保持 seq 顺序。
    const order = paged ? 'ORDER BY ts DESC, seq DESC' : 'ORDER BY seq';
    // agent / display_action 不在冗余列上，需要回读 doc 再过滤；此时先拉过滤后的行，分页在内存里做，保证不漏行。
    const needsDocFilter = !!filter.agent || !!filter.display_action;
    const sql = needsDocFilter
      ? `SELECT doc FROM audit ${where} ${order}`
      : `SELECT doc FROM audit ${where} ${order} LIMIT ? OFFSET ?`;
    const offset = Math.max(0, Math.floor(filter.offset ?? 0));
    const limit = filter.limit === undefined ? -1 : Math.max(0, Math.floor(filter.limit));
    const rows = (needsDocFilter
      ? this.db.prepare(sql).all(...params)
      : this.db.prepare(sql).all(...params, limit, offset)) as { doc: string }[];
    const records = rows.map((r) => JSON.parse(r.doc) as AuditRecord);
    if (!needsDocFilter) return records;
    const matched = records.filter((a) => this.recordMatches(a, filter));
    return matched.slice(offset, limit < 0 ? undefined : offset + limit);
  }

  private auditLedgerKeyParts(): { n: number; s: number; key: string } {
    const row = this.db.prepare('SELECT COUNT(*) AS n, COALESCE(MAX(seq), 0) AS s FROM audit').get() as { n: number; s: number };
    return { n: row.n, s: row.s, key: `${row.n}:${row.s}` };
  }

  private scanAuditAll(): AuditRecord[] {
    const rows = this.db.prepare('SELECT doc FROM audit ORDER BY seq').all() as { doc: string }[];
    return rows.map((r) => JSON.parse(r.doc) as AuditRecord);
  }

  async countAudit(filter: AuditQueryFilter): Promise<number> {
    const { where, params } = this.auditWhere(filter);
    if (!filter.agent && !filter.display_action) {
      const row = this.db.prepare(`SELECT COUNT(*) AS n FROM audit ${where}`).get(...params) as { n: number };
      return row.n;
    }
    const rows = this.db.prepare(`SELECT doc FROM audit ${where}`).all(...params) as { doc: string }[];
    return rows.reduce((n, r) => n + (this.recordMatches(JSON.parse(r.doc) as AuditRecord, filter) ? 1 : 0), 0);
  }

  // ── S1-A：Reflect 运行记录（reflect_runs，规格 §6.1）──
  // 同一 request_id 重复提交按更新处理（重放幂等），绝不产生两行；JSON 列保真存取，不做二次改写。
  async saveReflectRun(run: ReflectRunRecord): Promise<void> {
    this.db.prepare(`
      INSERT INTO reflect_runs (
        request_id, audit_id, project_id, user_id, team_id, enterprise_id, session_id, client,
        query, answer, conclusions_json, uncertainties_json, conflicts_json, based_on_json,
        usage_json, budget_level, prompt_version, policy_version, model_json, derived_used_json, status,
        error_code, echo_pre_hash, echo_final_hash, created_at, expires_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(request_id) DO UPDATE SET
        audit_id = excluded.audit_id,
        project_id = excluded.project_id,
        user_id = excluded.user_id,
        team_id = excluded.team_id,
        enterprise_id = excluded.enterprise_id,
        session_id = excluded.session_id,
        client = excluded.client,
        query = excluded.query,
        answer = excluded.answer,
        conclusions_json = excluded.conclusions_json,
        uncertainties_json = excluded.uncertainties_json,
        conflicts_json = excluded.conflicts_json,
        based_on_json = excluded.based_on_json,
        usage_json = excluded.usage_json,
        budget_level = excluded.budget_level,
        prompt_version = excluded.prompt_version,
        policy_version = excluded.policy_version,
        model_json = excluded.model_json,
        derived_used_json = excluded.derived_used_json,
        status = excluded.status,
        error_code = excluded.error_code,
        echo_pre_hash = excluded.echo_pre_hash,
        echo_final_hash = excluded.echo_final_hash,
        created_at = excluded.created_at,
        expires_at = excluded.expires_at
    `).run(
      run.request_id, run.audit_id, run.project_id,
      run.user_id ?? null, run.team_id ?? null, run.enterprise_id ?? null,
      run.session_id ?? null, run.client ?? null,
      run.query, run.answer,
      JSON.stringify(run.conclusions), JSON.stringify(run.uncertainties),
      JSON.stringify(run.conflicts), JSON.stringify(run.based_on),
      JSON.stringify(run.usage), run.budget_level,
      run.prompt_version, run.policy_version, JSON.stringify(run.model),
      run.derived_used && run.derived_used.length ? JSON.stringify(run.derived_used) : null,
      run.status, run.error_code, run.echo_pre_hash, run.echo_final_hash,
      run.created_at, run.expires_at,
    );
  }

  /** S1-1：TTL 清理；返回真实删除条数（`changes`），不吞失败也不虚报 */
  async purgeExpiredReflectRuns(now: number): Promise<number> {
    const result = this.db.prepare('DELETE FROM reflect_runs WHERE expires_at < ?').run(now);
    const changes = Number(result.changes ?? 0);
    return Number.isFinite(changes) ? changes : 0;
  }

  async getReflectRun(request_id: string): Promise<ReflectRunRecord | null> {
    const row = this.db.prepare('SELECT * FROM reflect_runs WHERE request_id = ?').get(request_id) as Record<string, unknown> | undefined;
    return row ? this.rowToReflectRun(row) : null;
  }

  async listReflectRuns(filter: ReflectRunFilter): Promise<ReflectRunRecord[]> {
    const conds: string[] = [];
    const params: (string | number)[] = [];
    if (filter.project_id) { conds.push('project_id = ?'); params.push(filter.project_id); }
    if (filter.user_id) { conds.push('user_id = ?'); params.push(filter.user_id); }
    if (filter.status) { conds.push('status = ?'); params.push(filter.status); }
    if (filter.since !== undefined) { conds.push('created_at >= ?'); params.push(filter.since); }
    if (filter.until !== undefined) { conds.push('created_at <= ?'); params.push(filter.until); }
    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const offset = Math.max(0, Math.floor(filter.offset ?? 0));
    const limit = filter.limit === undefined ? -1 : Math.max(0, Math.floor(filter.limit));
    const rows = this.db
      .prepare(`SELECT * FROM reflect_runs ${where} ORDER BY created_at DESC, request_id DESC LIMIT ? OFFSET ?`)
      .all(...params, limit, offset) as Record<string, unknown>[];
    return rows.map((row) => this.rowToReflectRun(row));
  }

  /** 列 → 记录：空值只能是 null/缺省（不补 0、不补空串），JSON 列按写入时的结构原样解析 */
  private rowToReflectRun(row: Record<string, unknown>): ReflectRunRecord {
    const str = (key: string): string | undefined => (typeof row[key] === 'string' && row[key] ? row[key] as string : undefined);
    const json = <T>(key: string, fallback: T): T => {
      const raw = row[key];
      return typeof raw === 'string' ? JSON.parse(raw) as T : fallback;
    };
    return {
      request_id: row.request_id as string,
      audit_id: row.audit_id as string,
      project_id: row.project_id as string,
      ...(str('user_id') ? { user_id: str('user_id') } : {}),
      ...(str('team_id') ? { team_id: str('team_id') } : {}),
      ...(str('enterprise_id') ? { enterprise_id: str('enterprise_id') } : {}),
      ...(str('session_id') ? { session_id: str('session_id') } : {}),
      ...(str('client') ? { client: str('client') } : {}),
      query: row.query as string,
      answer: row.answer as string,
      conclusions: json('conclusions_json', []),
      uncertainties: json('uncertainties_json', []),
      conflicts: json('conflicts_json', []),
      based_on: json('based_on_json', []),
      usage: json('usage_json', {} as ReflectRunRecord['usage']),
      budget_level: row.budget_level as ReflectRunRecord['budget_level'],
      prompt_version: row.prompt_version as string,
      policy_version: row.policy_version as string,
      model: json('model_json', { model: '', tier: 'free' as const }),
      ...(typeof row.derived_used_json === 'string'
        ? { derived_used: json('derived_used_json', [] as NonNullable<ReflectRunRecord['derived_used']>) }
        : {}),
      status: row.status as ReflectRunRecord['status'],
      error_code: typeof row.error_code === 'string' ? row.error_code : null,
      echo_pre_hash: typeof row.echo_pre_hash === 'string' ? row.echo_pre_hash : null,
      echo_final_hash: typeof row.echo_final_hash === 'string' ? row.echo_final_hash : null,
      created_at: row.created_at as number,
      expires_at: typeof row.expires_at === 'number' ? row.expires_at : null,
    };
  }

  /**
   * 会话层窄句柄：SessionStore 与 memories/audit 共用同一个 DatabaseSync 连接，
   * 保证单写者、单备份、同一个 WAL；只暴露 exec/prepare，不把整个存储实现交出去。
   */
  getSessionDb(): Pick<DatabaseSync, 'exec' | 'prepare'> {
    if (!this.open) throw new Error('SqliteStorage 已关闭，不能继续读写会话表');
    return this.db;
  }

  /** 优雅关闭（测试/进程退出前调用，确保 WAL 落盘）；幂等，重复调用无害 */
  close(): void {
    if (!this.open) return;
    this.open = false;
    this.invalidateListCache(); // 释放常驻的 Memory[]，避免关闭后仍占几十 MB
    this.db.close();
  }

  /** 测试辅助：与 InMemoryStorage.size 语义一致 */
  get size(): number {
    const row = this.db.prepare('SELECT COUNT(*) AS n FROM memories').get() as { n: number };
    return row.n;
  }
}
