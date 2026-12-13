// StorageBackend 接口实现（§5.3）：InMemoryStorage 用于测试/演示；
// FileStorage（fileStorage.ts，桌面/CLI 本地库 = P0 主源）/ ServerStorage / SystemStorage 为各端实现（接口同构）。
import type { AuditDigest, AuditDigestOpts, AuditQueryFilter, AuditRecord, CreateProjectInput, Filter, ListProjectsFilter, Memory, MemoryLeanMode, ProjectRecord, StorageBackend } from './types.ts';
import type { HomeDigest } from './homeDigest.ts';
import { buildHomeDigest } from './homeDigest.ts';
import { IpcStorageBackend, StorageReadCache } from '../../desktop/ipcStorage.ts';
import { hostCall, hostCapability } from '../../desktop/hostBridge.ts';
import { auditAgentOf } from './auditLog.ts';
import { digestAuditRows, projectAuditRows, projectMemoryRowsConflict, projectMemoryRowsLean } from './ledgerView.ts';
import {
  filterReflections, filterReflectRuns,
  type ReflectionBundle, type ReflectionDerivedStore, type ReflectionEvidenceRecord,
  type ReflectionLinkRecord, type ReflectionQueryFilter, type ReflectionRecord, type ReflectionStatus,
  type ReflectionVersionRecord, type ReflectRunFilter, type ReflectRunRecord,
} from './reflectionStore.ts';
import { buildStaleEvent, type ReflectOutboxStore, type StaleOutboxEvent } from './reflectionOutbox.ts';
import type { ReflectApprovalStore, ReflectApprovalRecord, ReflectWriteLedgerRecord } from './reflectionApproval.ts';

/** 经宿主桥（原生 preload 或 iframe 消息桥）转发到主进程的存储后端 */
class HostBridgeStorage implements StorageBackend {
  // 2026-12-06 卡顿根修：中心区页面跑在 iframe 里，走的就是这条桥；全量审计/记忆读口
  // 每次要搬 35MB / 50MB，卡片同屏挂载与轮询会反复占满线程 → 与 IpcStorageBackend 同一套
  // 并发合流 + 1.2s 读缓存 + 写后失效（口径见 desktop/ipcStorage.ts#StorageReadCache）。
  private readonly cache = new StorageReadCache();
  putMemory(m: Memory): Promise<void> { this.cache.invalidate(); return hostCall<void>('storage:putMemory', [m]); }
  getMemory(mem_id: string): Promise<Memory | null> { return hostCall<Memory | null>('storage:getMemory', [mem_id]); }
  listMemories(filter: Filter): Promise<Memory[]> {
    return this.cache.read('listMemories', JSON.stringify(filter ?? {}),
      () => hostCall<Memory[]>('storage:listMemories', [filter]), (v) => v.slice());
  }
  deleteMemory(mem_id: string): Promise<void> { this.cache.invalidate(); return hostCall<void>('storage:deleteMemory', [mem_id]); }
  appendAudit(a: AuditRecord): Promise<void> { this.cache.invalidate(); return hostCall<void>('storage:appendAudit', [a]); }
  queryAudit(filter: AuditQueryFilter): Promise<AuditRecord[]> {
    return this.cache.read('queryAudit', JSON.stringify(filter ?? {}),
      () => hostCall<AuditRecord[]>('storage:queryAudit', [filter]), (v) => v.slice());
  }
  countAudit(filter: AuditQueryFilter): Promise<number> {
    return this.cache.read('countAudit', JSON.stringify(filter ?? {}),
      () => hostCall<number>('storage:countAudit', [filter]), (v) => v);
  }
  // ── 批次81：只读投影 / 聚合（同一条桥，同缓存；明细页仍走 queryAudit 取全量）──
  queryAuditLite(filter: AuditQueryFilter): Promise<AuditRecord[]> {
    return this.cache.read('queryAuditLite', JSON.stringify(filter ?? {}),
      () => hostCall<AuditRecord[]>('storage:queryAuditLite', [filter]), (v) => v.slice());
  }
  queryAuditDigest(opts: AuditDigestOpts): Promise<AuditDigest> {
    // digest 体积只有几十个数字，不需要缓存合流（每次都是账本当前真值）
    return hostCall<AuditDigest>('storage:auditDigest', [opts]);
  }
  listMemoriesLean(filter: Filter, mode?: MemoryLeanMode): Promise<Memory[]> {
    // 缓存键必须带 mode：同一 filter 的 list / conflict 投影体积与内容都不同，混用会让冲突页拿到截断正文
    return this.cache.read('listMemoriesLean', `${JSON.stringify(filter ?? {})}|${mode ?? 'list'}`,
      () => hostCall<Memory[]>('storage:listMemoriesLean', [filter, mode]), (v) => v.slice());
  }
  queryHomeDigest(opts: { sinceMs?: number; now?: number; topN?: number }): Promise<HomeDigest> {
    // 整页聚合：主进程一次算好，跨进程只下发数字与图谱节点（不缓存——账本当前真值才有意义）
    return hostCall<HomeDigest>('storage:homeDigest', [opts]);
  }
  // ── 批次46-D6：项目注册表（渲染→主进程转发）──
  createProject(input: CreateProjectInput): Promise<ProjectRecord> { return hostCall<ProjectRecord>('storage:createProject', [input]); }
  getProject(project_id: string): Promise<ProjectRecord | null> { return hostCall<ProjectRecord | null>('storage:getProject', [project_id]); }
  listProjects(filter?: ListProjectsFilter): Promise<ProjectRecord[]> { return hostCall<ProjectRecord[]>('storage:listProjects', [filter]); }
}

/** 同一渲染窗口共享的存储桥实例（读缓存与并发合流都挂在它上面；无 preload 时保持 null） */
let sharedIpcBridge: IpcStorageBackend | null = null;
/** iframe 内共享的宿主消息桥（同一 iframe 里多个 agent 共用一个读缓存，写后统一失效） */
let sharedHostBridge: HostBridgeStorage | null = null;

/**
 * S1-4：stale outbox 的内存实现（语义对齐 SQLite：幂等标记、只取未处理、按入队序）。
 * 与派生知识端口一样，只为让用例走同一条接口；桌面端以 SqliteStorage.reflectOutbox 为准。
 */
class InMemoryReflectOutbox implements ReflectOutboxStore {
  private events: StaleOutboxEvent[] = [];

  async enqueueStaleEvent(event: StaleOutboxEvent): Promise<void> {
    if (this.events.some((e) => e.event_id === event.event_id)) return; // 主键去重
    this.events.push({ ...event });
  }

  async listPendingStaleEvents(limit: number): Promise<StaleOutboxEvent[]> {
    return this.events
      .filter((e) => e.processed_at === null)
      .slice(0, Math.max(1, Math.floor(limit)))
      .map((e) => ({ ...e }));
  }

  async markStaleEventProcessed(event_id: string, processed_at: number, result: string): Promise<void> {
    const event = this.events.find((e) => e.event_id === event_id);
    if (!event || event.processed_at !== null) return; // 幂等：首次处理结果不被覆盖
    event.processed_at = processed_at;
    event.result = result;
  }
}

/**
 * S1-B：派生知识端口的内存实现。
 * 只为让服务层/读路径的用例能走与桌面端同一条接口（真读、真写、真迁状态），
 * 它不跨进程，不代表持久化——桌面端以 SqliteStorage.reflections 为准。
 * 写入语义逐条对齐 SQLite：整包替换该版本的证据集合、状态迁移只在 from 匹配时生效。
 */
class InMemoryReflectionDerivedStore implements ReflectionDerivedStore {
  private rows = new Map<string, ReflectionRecord>();
  private versions = new Map<string, ReflectionVersionRecord>();
  private evidence = new Map<string, ReflectionEvidenceRecord>();
  private links = new Map<string, ReflectionLinkRecord>();

  async saveReflection(bundle: ReflectionBundle): Promise<void> {
    const { reflection: r, version: v, evidence, links } = bundle;
    // 证据按 (id, version) 先清后写：重放少写引用时，旧引用不得残留
    for (const key of this.evidence.keys()) {
      if (key.startsWith(`${r.reflection_id}|${v.version}|`)) this.evidence.delete(key);
    }
    for (const e of evidence) {
      this.evidence.set(`${e.reflection_id}|${e.version}|${e.ref}`, structuredClone(e));
    }
    this.versions.set(`${v.reflection_id}|${v.version}`, structuredClone(v));
    for (const link of links) {
      this.links.set(`${link.from_id}|${link.to_id}|${link.relation}`, structuredClone(link));
    }
    this.rows.set(r.reflection_id, structuredClone(r));
  }

  async getReflection(reflection_id: string): Promise<ReflectionRecord | null> {
    const row = this.rows.get(reflection_id);
    return row ? structuredClone(row) : null;
  }

  async listReflections(filter: ReflectionQueryFilter): Promise<ReflectionRecord[]> {
    return filterReflections([...this.rows.values()], filter).map((row) => structuredClone(row));
  }

  async listReflectionVersions(reflection_id: string): Promise<ReflectionVersionRecord[]> {
    return [...this.versions.values()]
      .filter((row) => row.reflection_id === reflection_id)
      .sort((a, b) => a.version - b.version)
      .map((row) => structuredClone(row));
  }

  async listReflectionEvidence(reflection_id: string, version?: number): Promise<ReflectionEvidenceRecord[]> {
    return [...this.evidence.values()]
      .filter((row) => row.reflection_id === reflection_id && (version === undefined || row.version === version))
      .sort((a, b) => a.version - b.version || (a.ref < b.ref ? -1 : 1))
      .map((row) => structuredClone(row));
  }

  async listReflectionLinks(reflection_id: string): Promise<ReflectionLinkRecord[]> {
    return [...this.links.values()]
      .filter((row) => row.from_id === reflection_id)
      .sort((a, b) => a.created_at - b.created_at || (a.to_id < b.to_id ? -1 : 1))
      .map((row) => structuredClone(row));
  }

  async setReflectionStatus(
    reflection_id: string,
    status: ReflectionStatus,
    opts: { now: number; from?: ReflectionStatus; superseded_by?: string | null; verified_at?: number },
  ): Promise<boolean> {
    const row = this.rows.get(reflection_id);
    if (!row) return false;
    if (opts.from !== undefined && row.status !== opts.from) return false;
    row.status = status;
    row.updated_at = opts.now;
    if (opts.superseded_by !== undefined) row.superseded_by = opts.superseded_by;
    // 与 SQLite 后端同口径：只有状态真的推进了才写复核时间
    if (opts.verified_at !== undefined) row.last_verified_at = opts.verified_at;
    return true;
  }

  async findReflectionsByEvidence(
    mem_id: string,
    opts?: { content_hash?: string },
  ): Promise<Array<{ reflection_id: string; version: number; mem_id: string; content_hash: string }>> {
    return [...this.evidence.values()]
      .filter((row) => row.mem_id === mem_id && (opts?.content_hash === undefined || row.content_hash === opts.content_hash))
      .sort((a, b) => (a.reflection_id < b.reflection_id ? -1 : a.reflection_id > b.reflection_id ? 1 : a.version - b.version))
      .map((row) => ({
        reflection_id: row.reflection_id,
        version: row.version,
        mem_id: row.mem_id,
        content_hash: row.content_hash,
      }));
  }
}

/**
 * S2-2：Reflect 写回审批与幂等账本的内存实现（语义对齐 SQLite：
 * 原子占用 = 仅 consumed_at 为 null 时占位成功；同 idem_key 不覆盖首次结果）。
 * 仅为让服务层/读路径用例能走与桌面端同一条接口，不跨进程，不代表持久化——
 * 桌面端以 SqliteStorage.reflectApprovals 为准。
 */
export class InMemoryReflectApprovalStore implements ReflectApprovalStore {
  private approvals = new Map<string, ReflectApprovalRecord>();
  private ledger = new Map<string, ReflectWriteLedgerRecord>();

  async issueApproval(a: ReflectApprovalRecord): Promise<void> {
    // ON CONFLICT(approval_id) DO NOTHING：同 id 已存在不覆盖
    if (!this.approvals.has(a.approval_id)) this.approvals.set(a.approval_id, { ...a });
  }

  async getApproval(approval_id: string): Promise<ReflectApprovalRecord | null> {
    const row = this.approvals.get(approval_id);
    return row ? structuredClone(row) : null;
  }

  /** S2-4：与 SQLite 同口径的读侧列表（issued_at 倒序 + project_id/unconsumed 过滤） */
  async listApprovals(filter: { project_id?: string; unconsumed?: boolean; limit?: number } = {}): Promise<ReflectApprovalRecord[]> {
    let rows = [...this.approvals.values()];
    if (filter.project_id !== undefined) rows = rows.filter((r) => r.project_id === filter.project_id);
    if (filter.unconsumed) rows = rows.filter((r) => r.consumed_at === null);
    rows.sort((a, b) => b.issued_at - a.issued_at || (a.approval_id < b.approval_id ? -1 : 1));
    const limit = Math.max(0, Math.floor(filter.limit ?? 50));
    return rows.slice(0, limit).map((row) => structuredClone(row));
  }

  async claimApproval(approval_id: string, consumed_by: string, now: number): Promise<boolean> {
    const row = this.approvals.get(approval_id);
    // 与 SQLite 的 `UPDATE ... WHERE consumed_at IS NULL` 同语义：并发只有一个赢家
    if (!row || row.consumed_at !== null) return false;
    row.consumed_at = now;
    row.consumed_by = consumed_by;
    return true;
  }

  async getWriteResult(idem_key: string): Promise<ReflectWriteLedgerRecord | null> {
    const row = this.ledger.get(idem_key);
    return row ? structuredClone(row) : null;
  }

  async recordWrite(rec: ReflectWriteLedgerRecord): Promise<void> {
    // ON CONFLICT(idem_key) DO NOTHING：保首次结果，重放零新增
    if (!this.ledger.has(rec.idem_key)) this.ledger.set(rec.idem_key, { ...rec });
  }

  /** 验收 12.2：与 SQLite 同口径按审批号查账本 */
  async listWriteResultsByApproval(approval_id: string): Promise<ReflectWriteLedgerRecord[]> {
    return [...this.ledger.values()]
      .filter((r) => r.approval_id === approval_id)
      .sort((a, b) => b.created_at - a.created_at)
      .slice(0, 5)
      .map((r) => structuredClone(r));
  }

  async unclaimApproval(approval_id: string, holder: string, _now: number): Promise<boolean> {
    // 与 SQLite 同语义：仅当「本 holder 持有占用」时释放，避免误释放他人已消费的审批
    const row = this.approvals.get(approval_id);
    if (!row || row.consumed_at === null || row.consumed_by !== holder) return false;
    row.consumed_at = null;
    row.consumed_by = null;
    return true;
  }
}

export class InMemoryStorage implements StorageBackend {
  private mems = new Map<string, Memory>();
  private audits: AuditRecord[] = [];
  private projects = new Map<string, ProjectRecord>();
  private reflectRuns = new Map<string, ReflectRunRecord>();
  /** S1-B：派生知识端口（内存实现，语义与 SQLite 对齐） */
  readonly reflections: ReflectionDerivedStore = new InMemoryReflectionDerivedStore();
  /** S1-4：stale outbox（内存实现；写路径的 putMemory/CAS/delete 会往里登记） */
  readonly reflectOutbox: ReflectOutboxStore = new InMemoryReflectOutbox();
  /** S2-2：Reflect 写回审批 + 幂等账本（内存实现，语义对齐 SQLite） */
  readonly reflectApprovals: ReflectApprovalStore = new InMemoryReflectApprovalStore();
  private staleSeq = 0;

  /** 与 SQLite 后端同口径：新插入不登记；正文没变（只改访问计数等）不登记 */
  private enqueueStaleChange(prev: Memory | undefined, next: Memory | null): void {
    if (!prev) return;
    const prevContent = typeof prev.content === 'string' ? prev.content : '';
    const nextContent = next ? (typeof next.content === 'string' ? next.content : '') : null;
    if (nextContent !== null && nextContent === prevContent) return;
    const event = buildStaleEvent({
      mem_id: prev.mem_id, content: nextContent, now: Date.now(), seq: (this.staleSeq += 1),
    });
    void this.reflectOutbox.enqueueStaleEvent(event);
  }

  /** 批量写入模式：内存后端本就零 IO，no-op（接口对齐，FileStorage 才真正延迟写盘）。 */
  beginBatch(): void { /* no-op */ }
  commitBatch(): void { /* no-op */ }

  // 桌面注入点（§5.3）：Electron 渲染进程下，本构造返回转发到主进程 FileStorage 的桥接后端，
  // 页面 createMemAgent({ storage: new InMemoryStorage() }) 无感知；浏览器/测试仍走原生内存实现。
  // 桥接覆盖两种形态：顶层窗口走原生 preload IPC；概览页 iframe 内走宿主消息桥
  // （Electron preload 只在主 frame 执行，iframe 内无 window.api —— 见 desktop/hostBridge.ts）。
  constructor() {
    if (typeof window !== 'undefined') {
      if (window.__ELECTRON__ === true && window.api?.storage) {
        // 2026-12-06：同一窗口内共用一个桥接实例（读缓存/并发合流才跨页面生效；
        // 每个 InMemoryStorage 新建一份缓存时，同屏两个 agent 仍会各拉一遍 35MB 账本）。
        return (sharedIpcBridge ??= new IpcStorageBackend(window.api.storage)) as unknown as InMemoryStorage;
      }
      // 仅父窗口确有原生 preload 时才走桥；纯浏览器通览页的 iframe 无桥可依，
      // 直接落进程内内存账本（诚实空态），避免每次读都等 3s 桥超时。
      if (window.parent !== window && hostCapability() === 'bridge') {
        return (sharedHostBridge ??= new HostBridgeStorage()) as unknown as InMemoryStorage;
      }
    }
  }

  async putMemory(m: Memory): Promise<void> {
    const prev = this.mems.get(m.mem_id);
    this.mems.set(m.mem_id, { ...m });
    // S1-4：与 SQLite 后端同口径——新插入无引用者不登记；正文没变（只改 access_count 等）不登记
    this.enqueueStaleChange(prev, m);
  }

  async compareAndSwapMemory(expected: Memory, next: Memory): Promise<boolean> {
    const current = this.mems.get(expected.mem_id);
    if (!current || current.version !== expected.version || current.content !== expected.content) return false;
    this.mems.set(next.mem_id, { ...next });
    this.enqueueStaleChange(current, next);
    return true;
  }

  async getMemory(mem_id: string): Promise<Memory | null> {
    const m = this.mems.get(mem_id);
    return m && !m.deleted ? m : null; // 墓碑对常规读取不可见
  }

  async listMemories(filter: Filter): Promise<Memory[]> {
    return [...this.mems.values()].filter((m) => {
      if (m.deleted && !filter.include_deleted) return false; // 墓碑默认隐藏（D2）
      if (filter.project_id && m.project_id !== filter.project_id) return false;
      if (filter.layer && m.layer !== filter.layer) return false;
      if (filter.decay_class && m.decay_class !== filter.decay_class) return false;
      return true;
    });
  }

  async deleteMemory(mem_id: string): Promise<void> {
    const prev = this.mems.get(mem_id);
    this.mems.delete(mem_id);
    // S1-4：删除同样让引用它的派生知识失效（不存在的 mem_id 不登记）
    this.enqueueStaleChange(prev, null);
  }

  // ── 批次46-D6：项目注册表（内存实现）──
  async createProject(input: CreateProjectInput): Promise<ProjectRecord> {
    const project_id = input.project_id.trim();
    if (!project_id) throw new Error('createProject.project_id 不能为空');
    if (this.projects.has(project_id)) throw new Error(`项目已存在：${project_id}`);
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
    this.projects.set(project_id, rec);
    return rec;
  }

  async getProject(project_id: string): Promise<ProjectRecord | null> {
    return this.projects.get(project_id) ?? null;
  }

  async listProjects(filter?: ListProjectsFilter): Promise<ProjectRecord[]> {
    let recs = [...this.projects.values()];
    if (filter?.kind) recs = recs.filter((p) => p.kind === filter.kind);
    if (filter?.enterprise_id) recs = recs.filter((p) => p.enterprise_id === filter.enterprise_id);
    if (filter?.team_id) recs = recs.filter((p) => p.team_id === filter.team_id);
    if (filter?.owner_user_id) recs = recs.filter((p) => p.owner_user_id === filter.owner_user_id);
    return recs;
  }

  async appendAudit(a: AuditRecord): Promise<void> {
    this.audits.push({ ...a }); // append-only（4.3）
  }

  private filterAudits(filter: AuditQueryFilter): AuditRecord[] {
    return this.audits.filter((a) => {
      if (filter.request_id && a.request_id !== filter.request_id) return false;
      if (filter.action && a.action !== filter.action) return false;
      if (filter.display_action) {
        const shown = (a.detail as Record<string, unknown> | undefined)?.action;
        if ((typeof shown === 'string' && shown ? shown : a.action) !== filter.display_action) return false;
      }
      if (filter.since !== undefined && a.ts < filter.since) return false;
      if (filter.until !== undefined && a.ts > filter.until) return false;
      if (filter.agent && auditAgentOf(a) !== filter.agent) return false;
      return true;
    });
  }

  async queryAudit(filter: AuditQueryFilter): Promise<AuditRecord[]> {
    const rows = this.filterAudits(filter);
    if (filter.limit === undefined && filter.offset === undefined) return rows;
    rows.sort((a, b) => b.ts - a.ts);
    const offset = Math.max(0, Math.floor(filter.offset ?? 0));
    const limit = filter.limit === undefined ? rows.length : Math.max(0, Math.floor(filter.limit));
    return rows.slice(offset, offset + limit);
  }

  async countAudit(filter: AuditQueryFilter): Promise<number> {
    return this.filterAudits(filter).length;
  }

  // ── S1-A：Reflect 运行记录（reflect_runs）——
  // 内存实现只为让同一套服务/编排用例能验证「有落盘口时真的写、读得回」；
  // 它不跨进程，不代表持久化，桌面端以 SqliteStorage 为准。
  async saveReflectRun(run: ReflectRunRecord): Promise<void> {
    this.reflectRuns.set(run.request_id, structuredClone(run)); // 同 request_id 覆盖 = 重放幂等
  }

  async getReflectRun(request_id: string): Promise<ReflectRunRecord | null> {
    const row = this.reflectRuns.get(request_id);
    return row ? structuredClone(row) : null;
  }

  async listReflectRuns(filter: ReflectRunFilter): Promise<ReflectRunRecord[]> {
    return filterReflectRuns([...this.reflectRuns.values()], filter).map((row) => structuredClone(row));
  }

  /** S1-1：TTL 清理（内存后端同样按 expires_at 真删，便于测试同一口径） */
  async purgeExpiredReflectRuns(now: number): Promise<number> {
    let deleted = 0;
    for (const [id, row] of this.reflectRuns) {
      if (row.expires_at !== null && row.expires_at < now) {
        this.reflectRuns.delete(id);
        deleted += 1;
      }
    }
    return deleted;
  }

  // ── 批次81：列表页只读投影与聚合（内存后端就地算，供测试走与桌面同一条路径）──
  async queryAuditLite(filter: AuditQueryFilter): Promise<AuditRecord[]> {
    return projectAuditRows(await this.queryAudit(filter));
  }

  async queryAuditDigest(opts: AuditDigestOpts): Promise<AuditDigest> {
    return digestAuditRows(this.audits, opts);
  }

  async listMemoriesLean(filter: Filter, mode?: MemoryLeanMode): Promise<Memory[]> {
    const rows = await this.listMemories(filter);
    return mode === 'conflict' ? projectMemoryRowsConflict(rows) : projectMemoryRowsLean(rows);
  }

  /** 首页整页聚合：内存后端就地算，供测试与 CLI 走与桌面主进程同一条路径 */
  async queryHomeDigest(opts: { sinceMs?: number; now?: number; topN?: number } = {}): Promise<HomeDigest> {
    return buildHomeDigest({
      memories: await this.listMemories({}),
      audits: this.audits.slice(),
      now: opts.now,
      sinceMs: opts.sinceMs,
      topN: opts.topN,
    });
  }

  /** 测试辅助 */
  get size(): number {
    return this.mems.size;
  }

  /** 测试辅助：清空内存账本（记忆 + 审计），用例间隔离 */
  clearForTests(): void {
    this.mems.clear();
    this.audits = [];
  }
}
