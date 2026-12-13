// 桌面端存储桥接（Electron 渲染进程侧）：把内核 StorageBackend 接口经 preload 暴露的
// window.api.storage 转发到主进程真正的 SqliteStorage（§5.3 桌面 P0 主源）。
// 本文件只依赖类型，无任何 node 引入，可安全打进浏览器包（浏览器实际不会走到 IpcStorageBackend）。
import type {
  AuditDigest,
  AuditDigestOpts,
  AuditQueryFilter,
  AuditRecord,
  CreateProjectInput,
  Filter,
  ListProjectsFilter,
  Memory,
  MemoryLeanMode,
  ProjectRecord,
  StorageBackend,
} from '../core/memagent/types.ts';
import type { HomeDigest } from '../core/memagent/homeDigest.ts';
import type { HostScanResult } from './hostScan.ts';

/** 主进程经 contextBridge 暴露的存储 IPC 面（与 StorageBackend 同构，6 方法） */
export interface StorageIpc {
  putMemory(m: Memory): Promise<void>;
  getMemory(mem_id: string): Promise<Memory | null>;
  listMemories(filter: Filter): Promise<Memory[]>;
  deleteMemory(mem_id: string): Promise<void>;
  appendAudit(a: AuditRecord): Promise<void>;
  queryAudit(filter: AuditQueryFilter): Promise<AuditRecord[]>;
  countAudit?(filter: AuditQueryFilter): Promise<number>;
  /** 批次81：列表页只读投影 / 聚合摘要 / 记忆精简投影（明细页仍用 queryAudit 取全量） */
  queryAuditLite?(filter: AuditQueryFilter): Promise<AuditRecord[]>;
  queryAuditDigest?(opts: AuditDigestOpts): Promise<AuditDigest>;
  listMemoriesLean?(filter: Filter, mode?: MemoryLeanMode): Promise<Memory[]>;
  /** 2026-12-12：首页整页聚合（主进程一次算好；渲染层不再拉全量记忆） */
  queryHomeDigest?(opts: { sinceMs?: number; now?: number; topN?: number }): Promise<HomeDigest>;
  /** 批次46-D6：项目注册表（多用户三池基础） */
  createProject(input: CreateProjectInput): Promise<ProjectRecord>;
  getProject(project_id: string): Promise<ProjectRecord | null>;
  listProjects(filter?: ListProjectsFilter): Promise<ProjectRecord[]>;
  /** 账本位置（真实路径），供渲染层展示「记忆存储在哪」；桌面专属，浏览器无此能力 */
  location?: () => Promise<{ path: string; source: string }>;
  /** 打开单条记忆文件：导出为 .json 并在默认查看器中打开；桌面专属 */
  openMemoryFile?: (memId: string) => Promise<{ ok: boolean; path?: string; error?: string }>;
}

/**
 * 渲染侧 StorageBackend 实现：纯转发 + 一层「同屏并发合并 + 1.2s 读缓存」。
 *
 * 2026-12-06 卡顿根修（实测：本机账本 87.9k 条审计 35MB、8.9k 条记忆 50MB；
 * `queryAudit({})` / `listMemories({})` 每次跨进程要结构化克隆几十 MB，
 * 多个卡片同时挂载/轮询时主线程被反复占满，界面表现为「打字卡、点不动」）：
 *  · 同一 filter 的并发调用只发一次 IPC，其余等同一个 promise（挂载 burst 从 N 次降到 1 次）；
 *  · 结果缓存 1.2s：轮询间隔内的重复读不再重复跨进程搬账本；
 *  · 本实例的任何写（putMemory/deleteMemory/appendAudit）立即清空缓存 —— 写完再读必然读到新账本。
 * 缓存只在这一个渲染进程内有效，跨窗口的写入最多滞后 1.2s，且写后首个读一定会重新取。
 */
const READ_CACHE_TTL_MS = 1200;

interface CacheEntry {
  at: number;
  value: unknown;
}

/**
 * 读缓存 + 并发合流（两个存储桥共用：顶层 preload 直连 / iframe 内的宿主消息桥）。
 * 为什么必须是独立类：中心区页面跑在 iframe 里，走的是 HostBridgeStorage，
 * 只给 IpcStorageBackend 加缓存救不到真正在刷的页面（2026-12-06 实测）。
 */
export class StorageReadCache {
  private readonly inflight = new Map<string, Promise<unknown>>();
  private readonly recent = new Map<string, CacheEntry>();

  /** `copy` 返回浅拷贝（通常是 slice），调用方可就地 sort 而不污染缓存里的那份 */
  read<T>(channel: string, key: string, run: () => Promise<T>, copy: (v: T) => T): Promise<T> {
    const k = `${channel}|${key}`;
    const hit = this.recent.get(k);
    if (hit && Date.now() - hit.at < READ_CACHE_TTL_MS) return Promise.resolve(copy(hit.value as T));
    // 2026-12-12 内存治理：过期条目原先只“读不到”却一直留在 Map 里，
    // 全量 listMemories/queryAudit 的几十 MB 副本会永久挂在渲染进程（每个 iframe 一份）。
    if (hit) this.recent.delete(k);
    const pending = this.inflight.get(k);
    if (pending) return pending.then((v) => copy(v as T));
    const p = run().then((v) => {
      const entry = { at: Date.now(), value: v };
      this.recent.set(k, entry);
      // TTL 一到就删：即使之后没人再读同一 filter，也不让全量账本副本常驻。
      setTimeout(() => {
        if (this.recent.get(k) === entry) this.recent.delete(k);
      }, READ_CACHE_TTL_MS);
      this.inflight.delete(k);
      return v;
    }, (e) => {
      this.inflight.delete(k);
      throw e;
    });
    this.inflight.set(k, p);
    return p.then((v) => copy(v));
  }

  /** 写入后立即清空：账本已变，绝不再回旧读 */
  invalidate(): void { this.recent.clear(); }
}

export class IpcStorageBackend implements StorageBackend {
  private readonly cache = new StorageReadCache();

  constructor(private readonly ipc: StorageIpc) {}

  private read<T>(channel: string, key: string, run: () => Promise<T>, copy: (v: T) => T): Promise<T> {
    return this.cache.read(channel, key, run, copy);
  }

  private invalidateReads(): void {
    this.cache.invalidate();
  }

  putMemory(m: Memory): Promise<void> {
    this.invalidateReads();
    return this.ipc.putMemory(m);
  }

  getMemory(mem_id: string): Promise<Memory | null> {
    return this.ipc.getMemory(mem_id);
  }

  listMemories(filter: Filter): Promise<Memory[]> {
    return this.read('listMemories', JSON.stringify(filter ?? {}),
      () => this.ipc.listMemories(filter), (v) => v.slice());
  }

  deleteMemory(mem_id: string): Promise<void> {
    this.invalidateReads();
    return this.ipc.deleteMemory(mem_id);
  }

  appendAudit(a: AuditRecord): Promise<void> {
    this.invalidateReads();
    return this.ipc.appendAudit(a);
  }

  queryAudit(filter: AuditQueryFilter): Promise<AuditRecord[]> {
    return this.read('queryAudit', JSON.stringify(filter ?? {}),
      () => this.ipc.queryAudit(filter), (v) => v.slice());
  }

  queryAuditLite(filter: AuditQueryFilter): Promise<AuditRecord[]> {
    if (!this.ipc.queryAuditLite) return Promise.reject(new Error('桌面存储桥未提供审计投影'));
    const run = this.ipc.queryAuditLite.bind(this.ipc);
    return this.read('queryAuditLite', JSON.stringify(filter ?? {}), () => run(filter), (v) => v.slice());
  }

  queryAuditDigest(opts: AuditDigestOpts): Promise<AuditDigest> {
    if (!this.ipc.queryAuditDigest) return Promise.reject(new Error('桌面存储桥未提供审计聚合'));
    return this.ipc.queryAuditDigest(opts);
  }

  queryHomeDigest(opts: { sinceMs?: number; now?: number; topN?: number }): Promise<HomeDigest> {
    if (!this.ipc.queryHomeDigest) return Promise.reject(new Error('桌面存储桥未提供首页聚合'));
    return this.ipc.queryHomeDigest(opts);
  }

  listMemoriesLean(filter: Filter, mode?: MemoryLeanMode): Promise<Memory[]> {
    if (!this.ipc.listMemoriesLean) return Promise.reject(new Error('桌面存储桥未提供记忆精简投影'));
    const run = this.ipc.listMemoriesLean.bind(this.ipc);
    return this.read('listMemoriesLean', `${JSON.stringify(filter ?? {})}|${mode ?? 'list'}`,
      () => run(filter, mode), (v) => v.slice());
  }

  countAudit(filter: AuditQueryFilter): Promise<number> {
    if (!this.ipc.countAudit) return Promise.reject(new Error('桌面存储桥未提供审计计数'));
    const count = this.ipc.countAudit.bind(this.ipc);
    return this.read('countAudit', JSON.stringify(filter ?? {}), () => count(filter), (v) => v);
  }

  // ── 批次46-D6：项目注册表（渲染→主进程转发）──
  createProject(input: CreateProjectInput): Promise<ProjectRecord> {
    return this.ipc.createProject(input);
  }

  getProject(project_id: string): Promise<ProjectRecord | null> {
    return this.ipc.getProject(project_id);
  }

  listProjects(filter?: ListProjectsFilter): Promise<ProjectRecord[]> {
    return this.ipc.listProjects(filter);
  }

  /** 批量写入模式：渲染侧转发（主进程 FileStorage 才真正延迟写盘；渲染无本地状态，no-op 兜底）。 */
  beginBatch(): void { /* 渲染侧无本地状态，no-op */ }
  commitBatch(): void { /* no-op */ }
}

/** 渲染进程全局契约（preload 注入），供 storage.ts 注入点判定 */
declare global {
  interface Window {
    /** preload 置 true，标识运行在 Electron 渲染进程 */
    __ELECTRON__?: boolean;
    /** preload 经 contextBridge 暴露的桥接面 */
    api?: {
      storage?: StorageIpc;
      /** 宿主真扫（discover 真实化）：主进程读真实进程表/MCP */
      hostScan?: { run: () => Promise<HostScanResult> };
      /** 租户身份（批次26-B P1-3）：主进程按会话下发三元组 */
      tenant?: { get: (sessionId?: string | null) => Promise<{ ok: boolean; tenant?: { user_id: string; team_id: string; enterprise_id: string }; error?: string }> };
      /** 动作日志桥（批次7）：一行一条写入 <数据根>/actions.log */
      log?: {
        write: (
          scope: string,
          action: string,
          detail?: unknown,
          opts?: { level?: 'info' | 'warn' | 'error'; requestId?: string },
        ) => void;
      };
    };
  }
}
