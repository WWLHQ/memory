// StorageBackend 接口实现（§5.3）：InMemoryStorage 用于测试/演示；
// FileStorage（fileStorage.ts，桌面/CLI 本地库 = P0 主源）/ ServerStorage / SystemStorage 为各端实现（接口同构）。
import type { AuditDigest, AuditQueryFilter, AuditRecord, CreateProjectInput, Filter, ListProjectsFilter, Memory, ProjectRecord, StorageBackend } from './types.ts';
import { IpcStorageBackend, StorageReadCache } from '../../desktop/ipcStorage.ts';
import { hostCall, hostCapability } from '../../desktop/hostBridge.ts';
import { auditAgentOf } from './auditLog.ts';
import { digestAuditRows, projectAuditRows, projectMemoryRowsLean } from './ledgerView.ts';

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
  queryAuditDigest(opts: { since: number; dayStart: number; topN?: number }): Promise<AuditDigest> {
    // digest 体积只有几十个数字，不需要缓存合流（每次都是账本当前真值）
    return hostCall<AuditDigest>('storage:auditDigest', [opts]);
  }
  listMemoriesLean(filter: Filter): Promise<Memory[]> {
    return this.cache.read('listMemoriesLean', JSON.stringify(filter ?? {}),
      () => hostCall<Memory[]>('storage:listMemoriesLean', [filter]), (v) => v.slice());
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

export class InMemoryStorage implements StorageBackend {
  private mems = new Map<string, Memory>();
  private audits: AuditRecord[] = [];
  private projects = new Map<string, ProjectRecord>();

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
    this.mems.set(m.mem_id, { ...m });
  }

  async compareAndSwapMemory(expected: Memory, next: Memory): Promise<boolean> {
    const current = this.mems.get(expected.mem_id);
    if (!current || current.version !== expected.version || current.content !== expected.content) return false;
    this.mems.set(next.mem_id, { ...next });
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
    this.mems.delete(mem_id);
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

  // ── 批次81：列表页只读投影与聚合（内存后端就地算，供测试走与桌面同一条路径）──
  async queryAuditLite(filter: AuditQueryFilter): Promise<AuditRecord[]> {
    return projectAuditRows(await this.queryAudit(filter));
  }

  async queryAuditDigest(opts: { since: number; dayStart: number; topN?: number }): Promise<AuditDigest> {
    return digestAuditRows(this.audits, opts);
  }

  async listMemoriesLean(filter: Filter): Promise<Memory[]> {
    return projectMemoryRowsLean(await this.listMemories(filter));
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
