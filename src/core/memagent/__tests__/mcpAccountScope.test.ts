// 2026-12-05 审核修复：MCP 行级租户/用户边界与全局工具门禁反向用例。
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { memoryInAccountScope, sessionInAccountScope, DEFAULT_MCP_ACCOUNT, type McpAccount } from '../mcpAuth.ts';
import { scopedStorageForAccount } from '../mcpAccountStorage.ts';
import { runGetMemoryTool, runListMemoriesTool } from '../mcpReadTools.ts';
import { runGrowthEvolveTool } from '../mcpGrowthTools.ts';
import { runLifecycleOpTool } from '../mcpLifecycleTools.ts';
import { LifecycleOutbox, createFileOutboxIo } from '../lifecycleOutbox.ts';
import { InMemoryStorage } from '../storage.ts';
import type { Memory } from '../types.ts';

const MEMBER: McpAccount = {
  user_id: 'bob', enterprise_id: 'e1', team_id: 't1', scope_project_ids: ['*'], is_admin: false,
  kernel_user_id: 'u1',
};
const ADMIN: McpAccount = { ...MEMBER, is_admin: true };
const OTHER_TENANT: McpAccount = { ...MEMBER, enterprise_id: 'e2', team_id: 't2' };

async function tempDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'mma-scope-'));
}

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

  it('lifecycle outbox 对成员可读（只给计数/动作，不返跨项目记忆编号），plan 仍按作用域过滤', async () => {
    const storage = new InMemoryStorage();
    await storage.putMemory(row({ mem_id: 'p1', project_id: 'P1', user_id: 'bob' }));
    await storage.putMemory(row({ mem_id: 'p2', project_id: 'P2', user_id: 'bob' }));
    const dir = await tempDir();
    const outbox = new LifecycleOutbox(createFileOutboxIo(join(dir, 'ob-member.jsonl')));
    await outbox.enqueue({ proposal_id: 'p1', mem_id: 'm-secret', project_id: 'P2', action: 'archive', request_id: 'r1' });
    const asMember = await runLifecycleOpTool(storage, { action: 'outbox' }, MEMBER, { outbox }) as {
      available: boolean; summary: Record<string, number>; pending: Array<{ mem_id: string | null; action: string }>;
    };
    // 统计放开：成员能读到真实数字（不再抛「仅管理员」）
    expect(asMember.available).toBe(true);
    expect(asMember.summary.pending).toBe(1);
    expect(asMember.pending[0].action).toBe('archive');
    // 边界：非管理员看不到跨项目记忆编号
    expect(asMember.pending[0].mem_id).toBeNull();
    const asAdmin = await runLifecycleOpTool(storage, { action: 'outbox' }, ADMIN, { outbox }) as {
      pending: Array<{ mem_id: string | null }>;
    };
    expect(asAdmin.pending[0].mem_id).toBe('m-secret');
    const plan = await runLifecycleOpTool(storage, { action: 'plan', project_id: 'P1' }, MEMBER, {}) as { writes: number };
    expect(plan.writes).toBe(0);
    await rm(dir, { recursive: true, force: true });
    await expect(runLifecycleOpTool(storage, { action: 'plan', project_id: 'P2' }, { ...MEMBER, scope_project_ids: ['P1'] }, {}))
      .rejects.toThrow(/作用域不含/);
  });
});

describe('R-09：会话可见性白名单（未知/空 visibility 一律拒绝）', () => {
  const ACCOUNT = { user_id: 'u1', kernel_user_id: 'k1', enterprise_id: 'e1', team_id: 't1', is_admin: false, scope_project_ids: ['P1'] } as never;
  const base = { project_id: 'P1', enterprise_id: 'e1', team_id: 't1', owner_user_id: 'u1' };
  const row = (extra: Record<string, unknown>) => ({ ...base, ...extra });

  it('显式 project 放行；private/team 保持原判定', () => {
    expect(sessionInAccountScope(row({ visibility: 'project' }), ACCOUNT)).toBe(true);
    expect(sessionInAccountScope(row({ visibility: 'private' }), ACCOUNT)).toBe(true);
    expect(sessionInAccountScope(row({ visibility: 'team' }), ACCOUNT)).toBe(true);
    expect(sessionInAccountScope(row({ visibility: 'private', owner_user_id: 'u2' }), ACCOUNT)).toBe(false);
  });

  it('空值/未知枚举/损坏数据 fail-closed（旧行为按项目共享放行 = 黑名单漏报）', () => {
    expect(sessionInAccountScope(row({ visibility: undefined }), ACCOUNT)).toBe(false);
    expect(sessionInAccountScope(row({ visibility: '' }), ACCOUNT)).toBe(false);
    expect(sessionInAccountScope(row({ visibility: 'future_enum' }), ACCOUNT)).toBe(false);
    expect(sessionInAccountScope(row({ visibility: 42 }), ACCOUNT)).toBe(false);
  });
});
