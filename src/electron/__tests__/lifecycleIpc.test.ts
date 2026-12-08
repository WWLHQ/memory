import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createLifecycleIpcHandler } from '../lifecycleIpc.ts';
import { InMemoryStorage } from '../../core/memagent/storage.ts';
import { sha256hex } from '../../core/memagent/sync.ts';
import { recordFeedbackEvent } from '../../core/memagent/reflectionFeedback.ts';
import type { Memory } from '../../core/memagent/types.ts';
import type { SessionTenant } from '../../shared/memoryOwnership.ts';

const ADMIN: SessionTenant = { user_id: 'u1', team_id: 't1', enterprise_id: 'e1', role: 'admin' } as SessionTenant;
const MEMBER: SessionTenant = { user_id: 'u9', team_id: 't1', enterprise_id: 'e1', role: 'member' } as SessionTenant;

const dirs: string[] = [];
afterEach(async () => { while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true }); });

function memory(content = '生命周期测试记忆'): Memory {
  return {
    mem_id: 'm1', project_id: 'P1', category: 'fact', layer: 'L1', content,
    decay_class: 'hot', pinned: false, locked: false, version: 1,
    confidence: 0.5, created_at: 1, updated_at: 1,
  } as Memory;
}

async function seedRejected(storage: InMemoryStorage) {
  await storage.putMemory(memory());
  for (const recall_id of ['r1', 'r2']) {
    await storage.appendAudit({ request_id: recall_id, action: 'recall', ts: 1, project_id: 'P1',
      detail: { mems: ['m1'], evidence_objects: [{ mem_id: 'm1', version: 1, content_hash: sha256hex(memory().content) }] } });
    await recordFeedbackEvent(storage, { recall_id, mem_id: 'm1', verdict: 'reject', signal: 'explicit', actor: 'u1', source: 'recall_card' });
  }
}

function handler(storage: InMemoryStorage, ctx: SessionTenant, opts: { outboxFile?: string; approvalKeyFile?: string } = {}) {
  return createLifecycleIpcHandler({
    storage,
    requireSession: () => ({ ok: true, ctx }),
    ...opts,
  });
}

describe('lifecycle:op 页面入口', () => {
  it('未登录会话直接拒绝，不抛内核细节', async () => {
    const storage = new InMemoryStorage();
    const fn = createLifecycleIpcHandler({
      storage,
      requireSession: () => ({ ok: false, error: '需要登录会话' }),
    });
    await expect(fn({ action: 'plan' }, undefined)).rejects.toThrow('需要登录会话');
  });

  it('非法 action 直接拒绝；plan 零写入', async () => {
    const storage = new InMemoryStorage();
    await seedRejected(storage);
    const before = await storage.getMemory('m1');
    const audits = (await storage.queryAudit({})).length;
    const fn = handler(storage, ADMIN);
    await expect(fn({ action: 'drop_everything' }, 'sid')).rejects.toThrow(/action 非法/);
    const plan = await fn({ action: 'plan' }, 'sid') as { count: number; writes: number };
    expect(plan.count).toBe(1);
    expect(plan.writes).toBe(0);
    expect(await storage.getMemory('m1')).toEqual(before);
    expect((await storage.queryAudit({})).length).toBe(audits);
  });

  it('member 能 plan 但不能 approve/apply', async () => {
    const storage = new InMemoryStorage();
    await seedRejected(storage);
    const admin = handler(storage, ADMIN);
    const member = handler(storage, MEMBER);
    const plan = await admin({ action: 'plan' }, 'sid') as { candidates: Array<{ proposal_id: string }> };
    const pid = plan.candidates[0].proposal_id;
    // S3-6 门序：作用域门禁先于 owner/管理员判定（member 的 IPC 会话不含 P1 作用域 → 作用域拒绝）
    await expect(member({ action: 'approve', proposal_id: pid }, 'sid')).rejects.toThrow(/作用域不含项目/);
    await expect(member({
      action: 'apply', proposal_id: pid,
      approval: { subject: 'u9', approved_at: 1, proposal_hash: 'x' },
    }, 'sid')).rejects.toThrow(/作用域不含项目/);
  });

  it('admin approve → apply 全链路：签名、生效、outbox 终态', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mema-lifecycle-ipc-'));
    dirs.push(dir);
    const storage = new InMemoryStorage();
    await seedRejected(storage);
    const fn = handler(storage, ADMIN, {
      outboxFile: join(dir, 'lifecycle-outbox.jsonl'),
      approvalKeyFile: join(dir, 'lifecycle-approval.key'),
    });
    const plan = await fn({ action: 'plan' }, 'sid') as { candidates: Array<{ proposal_id: string }> };
    const pid = plan.candidates[0].proposal_id;
    const approved = await fn({ action: 'approve', proposal_id: pid }, 'sid') as {
      signature_status: string; approval: { subject: string; approved_at: number; proposal_hash: string; signature: string };
    };
    expect(approved.signature_status).toBe('signed');
    const applied = await fn({ action: 'apply', proposal_id: pid, approval: approved.approval }, 'sid') as { status: string };
    expect(applied.status).toBe('applied');
    expect(await storage.getMemory('m1')).toMatchObject({ version: 2, confidence: 0.45 });
    const box = await fn({ action: 'outbox' }, 'sid') as { available: boolean; summary: Record<string, number> };
    expect(box.available).toBe(true);
    expect(box.summary.applied).toBe(1);
  });
});