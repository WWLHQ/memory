import { describe, expect, it, vi } from 'vitest';
import { InMemoryStorage } from '../../core/memagent/storage.ts';
import { sha256hex } from '../../core/memagent/sync.ts';
import { reflectMemoryRow } from '../../core/memagent/__tests__/reflectionFixtures.ts';
import { createReflectIpcHandlers } from '../reflectIpc.ts';

const admin = { user_id: 'u1', team_id: 't1', enterprise_id: 'e1', role: 'admin' };
const member = { ...admin, role: 'member' };

async function setup() {
  const storage = new InMemoryStorage();
  const memory = reflectMemoryRow();
  await storage.putMemory(memory);
  await storage.appendAudit({
    request_id: 'req_recall', action: 'recall', ts: 1, project_id: 'P1',
    detail: { mems: ['m1'], evidence_objects: [{ mem_id: memory.mem_id, version: 1, content_hash: sha256hex(memory.content) }] },
  });
  await storage.appendAudit({
    request_id: 'req_reflect', action: 'reflect', ts: 2, project_id: 'P1',
    user_id: 'u1', team_id: 't1', enterprise_id: 'e1',
    detail: {
      ok: true, recall_request_id: 'req_recall',
      evidence_objects: [{
        ref: 'E1', mem_id: memory.mem_id, version: 1, content_hash: sha256hex(memory.content),
        recall_request_id: 'req_recall',
      }],
    },
  });
  return storage;
}

function handlers(storage: InMemoryStorage, ctx = admin) {
  const runReflect = vi.fn(async () => ({ ok: true }));
  const requireSession = vi.fn((sessionId: unknown) => sessionId === 'sid'
    ? { ok: true as const, ctx }
    : { ok: false as const, error: '需要登录' });
  return { api: createReflectIpcHandlers({ storage, requireSession, runReflect }), runReflect, requireSession };
}

describe('Reflect 工作台 IPC', () => {
  it('无会话拒绝；写回策略交给内核拒绝并审计，不静默降级', async () => {
    const storage = await setup();
    const { api, runReflect } = handlers(storage);
    await expect(api.run({ query: 'q' })).rejects.toThrow('需要登录');
    await api.run({ query: 'q', write_policy: 'persist_observation' }, 'sid');
    expect(runReflect).toHaveBeenCalledWith(
      { query: 'q', write_policy: 'persist_observation' },
      expect.objectContaining({ user_id: 'u1' }), 'sid',
    );
  });

  it('不篡改调用方 write_policy，并把会话号传进审计身份', async () => {
    const storage = await setup();
    const { api, runReflect } = handlers(storage);
    await api.run({ query: 'q', actor: '伪造身份' }, 'sid');
    expect(runReflect).toHaveBeenCalledWith(
      { query: 'q', actor: '伪造身份' },
      expect.objectContaining({ user_id: 'u1', is_admin: true, scope_project_ids: ['*'] }),
      'sid',
    );
  });

  it('反馈写不可变事件且重复幂等，不改记忆版本与信任分', async () => {
    const storage = await setup();
    const { api } = handlers(storage);
    const before = await storage.getMemory('m1');
    const input = { recall_id: 'req_reflect', evidence_ref: 'E1', mem_id: 'm1', verdict: 'confirm' };
    expect((await api.feedback(input, 'sid')).status).toBe('accepted');
    expect((await api.feedback(input, 'sid')).status).toBe('duplicate');
    expect(await storage.getMemory('m1')).toEqual(before);
    const audits = await storage.queryAudit({ action: 'reflection_feedback' });
    expect(audits).toHaveLength(1);
    expect(audits[0].detail.event).toMatchObject({
      signal: 'explicit', source: 'ui', actor: 'u1', reflection_id: 'req_reflect', recall_id: 'req_recall',
    });
  });

  it('证据版本变化后拒绝反馈，审计不增加', async () => {
    const storage = await setup();
    const { api } = handlers(storage);
    await storage.putMemory(reflectMemoryRow({ version: 2 }));
    const count = (await storage.queryAudit({})).length;
    expect(await api.feedback({ recall_id: 'req_reflect', evidence_ref: 'E1', mem_id: 'm1', verdict: 'confirm' }, 'sid'))
      .toMatchObject({ status: 'stale', reason: 'target_version_changed' });
    expect(await storage.queryAudit({})).toHaveLength(count);
  });

  it('历史按租户/用户边界过滤：成员能看到本机 P1 的反思记录，跨租户行仍不可见', async () => {
    const storage = await setup();
    await storage.appendAudit({
      request_id: 'req_mine', action: 'reflect', ts: 3, project_id: 'P-u1',
      user_id: 'u1', team_id: 't1', enterprise_id: 'e1', detail: { ok: true },
    });
    await storage.appendAudit({
      request_id: 'req_other_tenant', action: 'reflect', ts: 4, project_id: 'P1',
      user_id: 'u2', enterprise_id: 'e2', team_id: 't9', detail: { ok: true },
    });
    // S0-1：缺 user_id 的历史反思行不再按“共享”放行；admin 仍可运维查看。
    await storage.appendAudit({
      request_id: 'req_legacy', action: 'reflect', ts: 5, project_id: 'P1',
      enterprise_id: 'e1', team_id: 't1', detail: { ok: true },
    });
    const adminApi = handlers(storage).api;
    expect((await adminApi.history({}, 'sid')).reflect.map((x) => x.request_id)).toEqual(['req_legacy', 'req_other_tenant', 'req_mine', 'req_reflect']);
    // 成员：P1（general 池）不再是空白原因，但仍不能读其它企业/团队的行
    const memberApi = handlers(storage, member).api;
    expect((await memberApi.history({}, 'sid')).reflect.map((x) => x.request_id)).toEqual(['req_mine', 'req_reflect']);
    await expect(memberApi.history({ limit: 0 }, 'sid')).rejects.toThrow('1–500');
  });
});
