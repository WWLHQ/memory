// MCP 共享工具回归锁（2026-12-07）。
// 变异锚点：share_status 不写审计 / share_read 写入 recall 审计 / 去掉 import 管理员判定 → 对应用例红灯。
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Memory, StorageBackend } from '../types.ts';
import type { ScopeAccount } from '../mcpAuth.ts';
import { dispatchShareTool } from '../share/mcp.ts';
import { exportShare } from '../share/index.ts';
import { defaultShareConfig, saveShareConfig } from '../share/config.ts';

let root = '';
const audits: Array<{ action: string; detail?: Record<string, unknown> }> = [];

const seed = {
  mem_id: 'm1', content: '发布前必须跑全量回归', category: 'fact', project_id: 'P1',
  layer: 'L3', stability_days: 365, created_at: 1_700_000_000_000, created_by_agent: 'local',
  sensitivity: 'team',
} as unknown as Memory;

const storage = {
  listMemories: async () => [seed],
  listProjects: async () => [],
  appendAudit: async (e: { action: string; detail?: Record<string, unknown> }) => { audits.push(e); },
  putMemory: async () => undefined,
} as unknown as StorageBackend;

const admin = { user_id: 'u1', is_admin: true, scope_project_ids: [] } as unknown as ScopeAccount;
const member = { user_id: 'u2', is_admin: false, scope_project_ids: ['P1'] } as unknown as ScopeAccount;

const deps = (account: ScopeAccount) => ({
  root, storage, account, write: async () => ({ mem_id: 'w1', status: 'ok' }),
});

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'share-mcp-'));
  audits.length = 0;
  const cfg = defaultShareConfig();
  saveShareConfig(root, { ...cfg, enabled: true, import: { enabled: true, require_checksums: true } });
});
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

describe('MCP 共享工具', () => {
  it('share_status 写 share_read 审计（带 rev/files）', async () => {
    await exportShare({ root, storage, account: admin }, { mode: 'full' });
    const st = await dispatchShareTool('share_status', {}, deps(admin)) as { enabled: boolean; rev: number };
    expect(st.enabled).toBe(true);
    const row = audits.find((a) => a.action === 'share_read');
    expect(row?.detail?.source).toBe('status');
    expect(row?.detail?.rev).toBe(st.rev);
  });

  it('share_read 只写 share_read，绝不写 recall', async () => {
    await exportShare({ root, storage, account: admin }, { mode: 'full' });
    audits.length = 0;
    const r = await dispatchShareTool('share_read', { query: '回归' }, deps(admin)) as { ok: boolean; markdown: string };
    expect(r.ok).toBe(true);
    expect(r.markdown).toContain('发布前必须跑全量回归');
    expect(audits.map((a) => a.action)).toContain('share_read');
    expect(audits.map((a) => a.action)).not.toContain('recall');
  });

  it('share_import 非管理员一律拒绝', async () => {
    const r = await dispatchShareTool('share_import', { bundle: join(root, 'x') }, deps(member)) as { ok: boolean; error?: { code: string } };
    expect(r.ok).toBe(false);
    expect(r.error?.code).toBe('E_SHARE_SCOPE_DENIED');
  });

  it('member 可用 share_write 并落 share_write 审计', async () => {
    const r = await dispatchShareTool('share_write', {
      content: '新增约定：先备份再迁移', project_id: 'P1', scope: 'decision', action: 'apply',
    }, deps(member)) as { ok: boolean };
    expect(r.ok).toBe(true);
    expect(audits.some((a) => a.action === 'share_write')).toBe(true);
  });
});
