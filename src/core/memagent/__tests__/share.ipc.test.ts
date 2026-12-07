// 桌面 IPC 权限锁（2026-12-07）。
// 变异锚点：把 ADMIN_ONLY 判断删掉 → member 用例红灯。
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { StorageBackend } from '../types.ts';
import { runShareIpc, type ShareIpcDeps } from '../../../electron/shareIpc.ts';

let dir = '';
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'share-ipc-')); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

const deps = (role: 'admin' | 'member'): ShareIpcDeps => ({
  root: dir,
  storage: { listMemories: async () => [], listProjects: async () => [], appendAudit: async () => undefined } as unknown as StorageBackend,
  getSessionContext: () => (role === 'admin' ? { user_id: 'u1', role: 'admin' } : { user_id: 'u2', role: 'member' }),
  write: async () => ({ mem_id: 'm' }),
});

describe('share IPC 权限', () => {
  it('未登录 → E_SESSION_REQUIRED', async () => {
    const r = await runShareIpc({ ...deps('member'), getSessionContext: () => null }, 'status', {}, null);
    expect(r.ok).toBe(false);
    expect(r.code).toBe('E_SESSION_REQUIRED');
  });

  it('member 调 rules_apply / export → E_ADMIN_REQUIRED', async () => {
    expect((await runShareIpc(deps('member'), 'rules_apply', {}, 's')).code).toBe('E_ADMIN_REQUIRED');
    expect((await runShareIpc(deps('member'), 'export', {}, 's')).code).toBe('E_ADMIN_REQUIRED');
  });

  it('member 可读 status（只读不受限）', async () => {
    const r = await runShareIpc(deps('member'), 'status', {}, 's');
    expect(r.ok).toBe(true);
  });
});
