// 批次47 P0-3：存储数据面四条「读写/审计」通道统一走登录会话闸门。
// 此前 putMemory/getMemory/listMemories/queryAudit 匿名可调，渲染层（或任何能发 IPC 的注入代码）
// 可以绕过 home server 直接读全量账本、写覆盖任意记忆。
//
// 这里抽成纯工厂而不是写在 main.ts 里：main 依赖 electron 运行时、无法进单测，
// 抽出来后可用真实 StorageBackend + 真实拒绝语义跑通「无会话被拒 / 有会话可用」的端到端路径。
//
// 批次48 A7：putMemory 追加归属校验（与 home server HTTP 数据面同一判据）。
import { IPC } from './ipcChannels.ts';
import type { AuditRecord, Memory, StorageBackend } from '../core/memagent/types.ts';
import {
  displayVisibleToSession, findExistingMemoryRow, memoryVisibleToSession, type SessionTenant,
} from '../shared/memoryOwnership.ts';
import { authorizeStorageMutation } from '../shared/storageMutationAuth.ts';
import { digestAuditRows, projectAuditRows, projectMemoryRowsConflict, projectMemoryRowsLean, type AuditDigest } from '../core/memagent/ledgerView.ts';
import { buildHomeDigest, type HomeDigest } from '../core/memagent/homeDigest.ts';

export interface StorageIpcDeps {
  storage: Pick<StorageBackend, 'putMemory' | 'getMemory' | 'listMemories' | 'queryAudit' | 'getProject'>;
  /**
   * 会话闸门：缺会话/过期必须 throw（调用方按 StorageBackend 约定把 reject 当失败，
   * 页面才能如实显示「需要登录」，而不是把错误对象当成功）。
   */
  requireSession: (sessionId: unknown, channel: string) => void;
  /**
   * 会话真源（同一份 home server 会话）：putMemory 归属校验要按真实租户/角色判定，
   * 不接受渲染层自报身份。缺会话返回 null（此时 requireSession 已先行拒绝）。
   */
  getSessionContext: (sessionId: unknown) => SessionTenant | null;
}

export interface StorageReadWriteHandlers {
  putMemory: (m: unknown, sessionId?: unknown) => ReturnType<StorageBackend['putMemory']>;
  getMemory: (id: unknown, sessionId?: unknown) => ReturnType<StorageBackend['getMemory']>;
  listMemories: (f: unknown, sessionId?: unknown) => ReturnType<StorageBackend['listMemories']>;
  queryAudit: (f: unknown, sessionId?: unknown) => ReturnType<StorageBackend['queryAudit']>;
  countAudit: (f: unknown, sessionId?: unknown) => Promise<number>;
  /** 批次81：列表页只读投影（同一过滤语义，detail 只带白名单字段并截断标注） */
  queryAuditLite: (f: unknown, sessionId?: unknown) => Promise<AuditRecord[]>;
  /** 批次81：审计聚合摘要（主进程一次算好；会话可见性过滤后才计入） */
  auditDigest: (opts: unknown, sessionId?: unknown) => Promise<AuditDigest>;
  /** 批次81：记忆精简投影（正文只留一句摘要；内部配置行保留全文）；mode='conflict' 时正文全文保留 */
  listMemoriesLean: (f: unknown, mode?: unknown, sessionId?: unknown) => Promise<Memory[]>;
  /** 2026-12-12：首页整页聚合（主进程一次算好；渲染层不再拉全量记忆） */
  homeDigest: (opts: unknown, sessionId?: unknown) => Promise<HomeDigest>;
}

export function createStorageReadWriteHandlers(deps: StorageIpcDeps): StorageReadWriteHandlers {
  const { storage } = deps;
  return {
    // async 包裹：会话校验失败必须变成 Promise reject（而非同步 throw），
    // 否则调用方 await 拿不到错误，页面会把「未登录」当崩溃或直接漏掉。
    putMemory: async (m, sessionId) => {
      deps.requireSession(sessionId, IPC.storagePutMemory);
      const session = deps.getSessionContext(sessionId);
      if (!session) throw new Error('需要登录后操作（会话已过期或未登录）');
      const existing = await findExistingMemoryRow(storage, m);
      const incoming = asRecord(m);
      const existingRow = asRecord(existing);
      const projectId = typeof incoming?.project_id === 'string' ? incoming.project_id : null;
      const existingProjectId = typeof existingRow?.project_id === 'string' ? existingRow.project_id : null;
      const [project, existingProject] = await Promise.all([
        projectId ? storage.getProject(projectId) : Promise.resolve(null),
        existingProjectId ? storage.getProject(existingProjectId) : Promise.resolve(null),
      ]);
      const verdict = authorizeStorageMutation({
        mutation: 'putMemory', incoming: m, existing, project, existingProject, session,
      });
      if (!verdict.ok) throw new Error(verdict.reason);
      const record = verdict.patch ? { ...(m as Record<string, unknown>), ...verdict.patch } : m;
      return storage.putMemory(record as Parameters<StorageBackend['putMemory']>[0]);
    },
    getMemory: async (id, sessionId) => {
      deps.requireSession(sessionId, IPC.storageGetMemory);
      const session = deps.getSessionContext(sessionId);
      if (!session) throw new Error('需要登录后操作（会话已过期或未登录）');
      const row = await storage.getMemory(id as Parameters<StorageBackend['getMemory']>[0]);
      if (row && !memoryVisibleToSession(row, session)) {
        throw new Error('禁止读取其它租户/用户的记忆');
      }
      return row;
    },
    listMemories: async (f, sessionId) => {
      deps.requireSession(sessionId, IPC.storageListMemories);
      const session = deps.getSessionContext(sessionId);
      if (!session) throw new Error('需要登录后操作（会话已过期或未登录）');
      const rows = await storage.listMemories(f as Parameters<StorageBackend['listMemories']>[0]);
      // 批次85：展示层列表共享——成员/管理员同一份团队全量；私人池（kind=user / P_SYSTEM 之外）不在此列。
      return rows.filter((m) => displayVisibleToSession(m, session));
    },
    queryAudit: async (f, sessionId) => {
      deps.requireSession(sessionId, IPC.storageQueryAudit);
      const session = deps.getSessionContext(sessionId);
      if (!session) throw new Error('需要登录后操作（会话已过期或未登录）');
      const filter = (f ?? {}) as Parameters<StorageBackend['queryAudit']>[0];
      const { limit, offset, ...base } = filter;
      const rows = await storage.queryAudit(base);
      // 批次85：展示层审计共享——换尺 + 去脱敏；原 auditVisibleToSession/sanitize 保留给非展示层。
      const visible = rows.filter((a) => displayVisibleToSession(a, session));
      if (limit === undefined && offset === undefined) return visible;
      // 先在可见集合上倒序，再切片：分页不能先于租户过滤，否则成员会看到空洞页码。
      visible.sort((a, b) => b.ts - a.ts);
      const start = Math.max(0, Math.floor(offset ?? 0));
      const size = limit === undefined ? visible.length : Math.max(0, Math.floor(limit));
      return visible.slice(start, start + size);
    },
    /**
     * 批次81：列表页只读投影。
     * 批次85：口径与 queryAudit 完全一致（同过滤、同展示尺、不脱敏），只是 detail 走白名单 + 截断，
     * 明细抽屉必须按 request_id 走 queryAudit 重取全量——绝不拿投影冒充原文。
     */
    queryAuditLite: async (f, sessionId) => {
      deps.requireSession(sessionId, IPC.storageQueryAuditLite);
      const session = deps.getSessionContext(sessionId);
      if (!session) throw new Error('需要登录后操作（会话已过期或未登录）');
      const filter = (f ?? {}) as Parameters<StorageBackend['queryAudit']>[0];
      const { limit, offset, ...base } = filter;
      const rows = await storage.queryAudit(base);
      const visible = rows.filter((a) => displayVisibleToSession(a, session));
      const paged = limit !== undefined || offset !== undefined
        ? (() => {
            visible.sort((a, b) => b.ts - a.ts);
            const start = Math.max(0, Math.floor(offset ?? 0));
            const size = limit === undefined ? visible.length : Math.max(0, Math.floor(limit));
            return visible.slice(start, start + size);
          })()
        : visible;
      return projectAuditRows(paged);
    },
    auditDigest: async (opts, sessionId) => {
      deps.requireSession(sessionId, IPC.storageAuditDigest);
      const session = deps.getSessionContext(sessionId);
      if (!session) throw new Error('需要登录后操作（会话已过期或未登录）');
      const o = (opts ?? {}) as { since?: unknown; dayStart?: unknown; topN?: unknown; recentLimit?: unknown };
      const since = typeof o.since === 'number' && Number.isFinite(o.since) ? o.since : Date.now() - 3_600_000;
      const dayStart = typeof o.dayStart === 'number' && Number.isFinite(o.dayStart) ? o.dayStart : 0;
      const topN = typeof o.topN === 'number' && Number.isFinite(o.topN) ? o.topN : 3;
      const recentLimit = typeof o.recentLimit === 'number' && Number.isFinite(o.recentLimit) ? o.recentLimit : 0;
      const rows = (await storage.queryAudit({})).filter((a) => displayVisibleToSession(a, session));
      return digestAuditRows(rows, { since, dayStart, topN, recentLimit });
    },
    homeDigest: async (opts, sessionId) => {
      deps.requireSession(sessionId, IPC.storageHomeDigest);
      const session = deps.getSessionContext(sessionId);
      if (!session) throw new Error('需要登录后操作（会话已过期或未登录）');
      const o = (opts ?? {}) as { sinceMs?: unknown; now?: unknown; topN?: unknown };
      const now = typeof o.now === 'number' && Number.isFinite(o.now) ? o.now : Date.now();
      const sinceMs = typeof o.sinceMs === 'number' && Number.isFinite(o.sinceMs) ? o.sinceMs : 3_600_000;
      const topN = typeof o.topN === 'number' && Number.isFinite(o.topN) ? o.topN : 3;
      // 一次全量读、一次可见性过滤：记忆与审计共用同一会话口径，避免两侧数字互相矛盾。
      const [memories, audits] = await Promise.all([
        storage.listMemories({}),
        storage.queryAudit({}),
      ]);
      return buildHomeDigest({
        memories: memories.filter((m) => displayVisibleToSession(m, session)),
        audits: audits.filter((a) => displayVisibleToSession(a, session)),
        now,
        sinceMs,
        topN,
      });
    },
    listMemoriesLean: async (f, mode, sessionId) => {
      deps.requireSession(sessionId, IPC.storageListMemoriesLean);
      const session = deps.getSessionContext(sessionId);
      if (!session) throw new Error('需要登录后操作（会话已过期或未登录）');
      const rows = await storage.listMemories(f as Parameters<StorageBackend['listMemories']>[0]);
      const visible = rows.filter((m) => displayVisibleToSession(m, session));
      // 冲突检测按正文算极性与 Jaccard，只能用「正文全文」投影（体积仍比全量小一个量级）
      return mode === 'conflict' ? projectMemoryRowsConflict(visible) : projectMemoryRowsLean(visible);
    },
    countAudit: async (f, sessionId) => {
      deps.requireSession(sessionId, IPC.storageCountAudit);
      const session = deps.getSessionContext(sessionId);
      if (!session) throw new Error('需要登录后操作（会话已过期或未登录）');
      const filter = (f ?? {}) as Parameters<StorageBackend['queryAudit']>[0];
      const { limit: _limit, offset: _offset, ...base } = filter;
      const rows = await storage.queryAudit(base);
      return rows.filter((a) => displayVisibleToSession(a, session)).length;
    },
  };
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}
