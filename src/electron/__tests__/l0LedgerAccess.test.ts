// 职责：L0 IPC 不信任渲染层 project/owner 的回归测试（生产 helper 与 main IPC 共用）。
import { describe, expect, it, vi } from 'vitest';
import {
  authoritativeL0DecryptRequest, decryptLedgerEnvelope, visibleL0Envelopes,
} from '../l0LedgerAccess.ts';
import { MemAgentError } from '../../core/memagent/errors.ts';
import type { Memory, StorageBackend } from '../../core/memagent/types.ts';
import type { SessionTenant } from '../../shared/memoryOwnership.ts';

const ctx: SessionTenant = { enterprise_id: 'e1', team_id: 't1', user_id: 'alice', role: 'member' };

function mem(overrides: Partial<Memory> = {}): Memory {
  return {
    mem_id: 'm_alice', project_id: 'P_real', user_id: 'alice',
    enterprise_id: 'e1', team_id: 't1', category: 'preference', layer: 'L1',
    content: '原文摘要', content_l1: '原文摘要', decay_class: 'hot', pinned: false, locked: false,
    version: 1, created_at: 1, last_access_time: 1, updated_at: 1, sha256: 'a'.repeat(64),
    ...overrides,
  } as Memory;
}

function storageReturning(row: Memory | null): Pick<StorageBackend, 'getMemory'> {
  return { getMemory: vi.fn(async () => row) } as unknown as Pick<StorageBackend, 'getMemory'>;
}

describe('L0 账本权威归属（2026-12-05 P0）', () => {
  it('伪造 project/省略 owner 不影响授权参数：始终使用账本真实 project/user', async () => {
    const vault = { decrypt: vi.fn(async () => '解密正文') };
    const out = await decryptLedgerEnvelope({
      storage: storageReturning(mem()), vault, ctx,
      l0_session_id: 'l0s_1', mem_id: 'm_alice', envelope: 'v2:secret',
    });
    expect(out).toBe('解密正文');
    expect(vault.decrypt).toHaveBeenCalledWith({
      l0_session_id: 'l0s_1', mem_id: 'm_alice', project_id: 'P_real',
      owner_user_id: 'alice', envelope: 'v2:secret',
    });
  });

  it('他用户、跨租户、半租户行一律拒绝，且 vault 不被调用', async () => {
    for (const row of [
      mem({ user_id: 'bob' }),
      mem({ user_id: 'alice', enterprise_id: 'e2' }),
      mem({ user_id: 'alice', team_id: undefined }),
    ]) {
      const vault = { decrypt: vi.fn() };
      await expect(decryptLedgerEnvelope({
        storage: storageReturning(row), vault, ctx,
        l0_session_id: 'l0s_1', mem_id: row.mem_id, envelope: 'v2:secret',
      })).rejects.toMatchObject({ code: 'E_AUTH_L0' } satisfies Partial<MemAgentError>);
      expect(vault.decrypt).not.toHaveBeenCalled();
    }
  });

  it('账本不存在时 fail-closed，不按渲染层 mem_id 解密', async () => {
    const vault = { decrypt: vi.fn() };
    await expect(decryptLedgerEnvelope({
      storage: storageReturning(null), vault, ctx,
      l0_session_id: 'l0s_1', mem_id: 'missing', envelope: 'v2:secret',
    })).rejects.toMatchObject({ code: 'E_L0_MISSING_BLOB' } satisfies Partial<MemAgentError>);
    expect(vault.decrypt).not.toHaveBeenCalled();
  });

  it('l0Blobs 只返回本会话可见信封；管理员保留全局运维视图', async () => {
    const found = new Map([
      ['m_alice', 'env_a'], ['m_bob', 'env_b'], ['m_e2', 'env_e2'], ['missing', 'env_missing'],
    ]);
    const rows = new Map([
      ['m_alice', mem()],
      ['m_bob', mem({ mem_id: 'm_bob', user_id: 'bob' })],
      ['m_e2', mem({ mem_id: 'm_e2', enterprise_id: 'e2', team_id: 't2' })],
    ]);
    const storage = { getMemory: vi.fn(async (id: string) => rows.get(id) ?? null) };
    await expect(visibleL0Envelopes({ storage, found, ctx })).resolves.toEqual(new Map([['m_alice', 'env_a']]));
    await expect(visibleL0Envelopes({
      storage, found, ctx: { ...ctx, role: 'admin' },
    })).resolves.toEqual(new Map([
      ['m_alice', 'env_a'], ['m_bob', 'env_b'], ['m_e2', 'env_e2'],
    ])); // 缺失账本的 id 仍因 mem=null 被过滤
  });

  it('共享/内核行可见；历史无租户行不向非默认租户开放', () => {
    expect(() => authoritativeL0DecryptRequest(mem({ user_id: undefined }), ctx, {
      l0_session_id: 's', envelope: 'e',
    })).not.toThrow();
    expect(() => authoritativeL0DecryptRequest(mem({
      user_id: 'kernel',
    }), { ...ctx, kernel_user_id: 'kernel' }, { l0_session_id: 's', envelope: 'e' })).not.toThrow();
    expect(() => authoritativeL0DecryptRequest(mem({
      user_id: 'alice', enterprise_id: undefined, team_id: undefined,
    }), { ...ctx, enterprise_id: 'e2', team_id: 't2' }, { l0_session_id: 's', envelope: 'e' }))
      .toThrow(MemAgentError);
  });
});
