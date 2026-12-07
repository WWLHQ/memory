// MCP 账户作用域存储视图（2026-12-05 审核修复）：
// 在真实读取点过滤，而不是只在工具返回前裁剪。非 admin 的 list/get/queryAudit 均经此视图；
// put/delete 等写方法仍由内核与工具层负责，不在此隐式放行或伪造成功。
import type { AuditRecord, Memory, StorageBackend } from './types.ts';
import { auditInAccountScope, memoryInAccountScope, type McpAccount, type ScopeAccount } from './mcpAuth.ts';

/** 仅覆盖 MCP 用到的读取面；其余方法通过 bind 保留原后端实现。 */
export function scopedStorageForAccount(base: StorageBackend, account: ScopeAccount): StorageBackend {
  if (account.is_admin === true) return base;
  const listMemories = base.listMemories.bind(base);
  const getMemory = base.getMemory.bind(base);
  const queryAudit = base.queryAudit.bind(base);
  return new Proxy(base, {
    get(target, prop) {
      if (prop === 'listMemories') {
        return async (filter: Parameters<StorageBackend['listMemories']>[0]) => {
          const rows = await listMemories(filter);
          return rows.filter((m) => memoryInAccountScope(m, account));
        };
      }
      if (prop === 'getMemory') {
        return async (id: string) => {
          const row = await getMemory(id);
          return row && memoryInAccountScope(row, account) ? row : null;
        };
      }
      if (prop === 'queryAudit') {
        return async (filter: Parameters<StorageBackend['queryAudit']>[0]) => {
          const rows = await queryAudit(filter);
          return rows.filter((a) => auditInAccountScope(a, account));
        };
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  }) as StorageBackend;
}

/**
 * 本地 IPC 与 MCP 共用的唯一 scope 入口：admin 走原始库，其余走租户/用户过滤视图。
 * 不要在任一路径上手写 `is_admin ? storage : ...`，否则两条入口会再次分叉。
 */
export function storageForAccount(base: StorageBackend, account: ScopeAccount): StorageBackend {
  return account.is_admin === true ? base : scopedStorageForAccount(base, account);
}

export function canAccessMemoryRow(row: Memory | null | undefined, account: McpAccount): boolean {
  return !row || memoryInAccountScope(row, account);
}

export function filterAuditsForAccount(rows: AuditRecord[], account: McpAccount): AuditRecord[] {
  return account.is_admin === true ? rows : rows.filter((a) => auditInAccountScope(a, account));
}
