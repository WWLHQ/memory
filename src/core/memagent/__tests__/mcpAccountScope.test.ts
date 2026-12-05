// 2026-12-05 审核修复：MCP 行级租户/用户边界与全局工具门禁反向用例。
import { describe, expect, it } from 'vitest';
import { memoryInAccountScope, DEFAULT_MCP_ACCOUNT, type McpAccount } from '../mcpAuth.ts';
import { scopedStorageForAccount } from '../mcpAccountStorage.ts';
import { runGetMemoryTool, runListMemoriesTool } from '../mcpReadTools.ts';
import { runGrowthEvolveTool } from '../mcpGrowthTools.ts';
import { runLifecycleOpTool } from '../mcpLifecycleTools.ts';
import { InMemoryStorage } from '../storage.ts';
import type { Memory } from '../types.ts';

const MEMBER: McpAccount = {
  user_id: 'bob', enterprise_id: 'e1', team_id: 't1', scope_project_ids: ['*'], is_admin: false,
  kernel_user_id: 'u1',
};
const OTHER_TENANT: McpAccount = { ...MEMBER, enterprise_id: 'e2', team_id: 't2' };

function row(patch: Partial<Memory> = {}): Memory {
  const now = 1_700_000_000_000;
  return {
    mem_id: 'm1', project_id: 'P1', user_id: 'alice', enterprise_id: 'e1', team_id: 't1',
    category: 'fact', layer: 'L1', content: 'secret', content_l1: 'secret',
    content_l0_enc: '', content_orig: 'secret', decay_class: 'hot', pinned: false,
    locked: false, version: 1, created_at: now, updated_at: now, ...patch,
  };
}

describe('MCP account row scope', () => {
  it('rejects other user, other tenant, half tenant and unknown non-default legacy rows', () => {
    expect(memoryInAccountScope(row(), MEMBER)).toBe(false);
    expect(memoryInAccountScope(row({ user_id: 'bob' }), MEMBER)).toBe(true);
    expect(memoryInAccountScope(row({ user_id: 'u1' }), MEMBER)).toBe(true);
    expect(memoryInAccountScope(row({ user_id: undefined }), MEMBER)).toBe(true);
    expect(memoryInAccountScope(row({ enterprise_id: 'e2', team_id: 't2' }), MEMBER)).toBe(false);
    expect(memoryInAccountScope(row({ team_id: 't2' }), MEMBER)).toBe(false);
    expect(memoryInAccountScope(row({ enterprise_id: undefined, team_id: undefined }), OTHER_TENANT)).toBe(false);
    expect(memoryInAccountScope(row(), { ...DEFAULT_MCP_ACCOUNT, is_admin: true })).toBe(true);
  });

  it('filters list/get/audit at storage boundary, not only response mapping', async () => {
    const base = new InMemoryStorage();
    await base.putMemory(row({ mem_id: 'own', user_id: 'bob' }));
    await base.putMemory(row({ mem_id: 'other', user_id: 'alice' }));
    await base.putMemory(row({ mem_id: 'tenant', user_id: 'bob', enterprise_id: 'e2', team_id: 't2' }));
    await base.appendAudit({ request_id: 'a1', action: 'recall', ts: 1, user_id: 'alice', enterprise_id: 'e1', team_id: 't1', detail: {} });
    const scoped = scopedStorageForAccount(base, MEMBER);
    expect((await scoped.listMemories({})).map((m) => m.mem_id).sort()).toEqual(['own']);
    expect(await scoped.getMemory('other')).toBeNull();
    expect(await scoped.queryAudit({})).toHaveLength(0);
    const listed = await runListMemoriesTool(scoped, { limit: 50 }, MEMBER);
    expect(listed.items.map((m) => m.mem_id)).toEqual(['own']);
    const got = await runGetMemoryTool(scoped, { mem_id: 'other' }, MEMBER);
    expect(got.ok).toBe(false);
  });
});

describe('global MCP tools require admin or narrow data', () => {
  it('growth policy/adopt/rollback rejects non-admin but status/profile still work', async () => {
    const storage = new InMemoryStorage();
    await expect(runGrowthEvolveTool(storage, { action: 'policy', enabled: true }, { form: 'desktop', account: MEMBER }))
      .rejects.toThrow(/仅管理员/);
    await expect(runGrowthEvolveTool(storage, { action: 'adopt', family: 'mode_dispatch' }, { form: 'desktop', account: MEMBER }))
      .rejects.toThrow(/仅管理员/);
    const status = await runGrowthEvolveTool(storage, { action: 'status' }, { form: 'desktop', account: MEMBER });
    expect(status.action).toBe('status');
  });

  it('lifecycle outbox is admin-only and plan filters projects/tenants', async () => {
    const storage = new InMemoryStorage();
    await storage.putMemory(row({ mem_id: 'p1', project_id: 'P1', user_id: 'bob' }));
    await storage.putMemory(row({ mem_id: 'p2', project_id: 'P2', user_id: 'bob' }));
    await expect(runLifecycleOpTool(storage, { action: 'outbox' }, MEMBER, {})).rejects.toThrow(/管理员/);
    const plan = await runLifecycleOpTool(storage, { action: 'plan', project_id: 'P1' }, MEMBER, {}) as { writes: number };
    expect(plan.writes).toBe(0);
    await expect(runLifecycleOpTool(storage, { action: 'plan', project_id: 'P2' }, { ...MEMBER, scope_project_ids: ['P1'] }, {}))
      .rejects.toThrow(/作用域不含/);
  });
});
