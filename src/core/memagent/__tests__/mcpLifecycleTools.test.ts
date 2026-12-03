import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { InMemoryStorage } from '../storage.ts';
import { reflectMemoryRow } from './reflectionFixtures.ts';
import { sha256hex } from '../sync.ts';
import { recordFeedbackEvent } from '../reflectionFeedback.ts';
import { runLifecycleOpTool } from '../mcpLifecycleTools.ts';
import { LifecycleOutbox, createFileOutboxIo } from '../lifecycleOutbox.ts';
import { DEFAULT_MCP_ACCOUNT } from '../mcpAuth.ts';

const ADMIN = { ...DEFAULT_MCP_ACCOUNT };
const MEMBER = { ...DEFAULT_MCP_ACCOUNT, user_id: 'u9', is_admin: false };

const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true });
});

async function tempDir(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), 'mema-lifecycle-'));
  dirs.push(d);
  return d;
}

async function rejectedMemory(storage: InMemoryStorage): Promise<void> {
  await storage.putMemory(reflectMemoryRow({ confidence: 0.5 }));
  for (const recall_id of ['r1', 'r2']) {
    await storage.appendAudit({ request_id: recall_id, action: 'recall', ts: 1, project_id: 'P1',
      detail: { mems: ['m1'], evidence_objects: [{ mem_id: 'm1', version: 1, content_hash: sha256hex(reflectMemoryRow().content) }] } });
    await recordFeedbackEvent(storage, { recall_id, mem_id: 'm1', verdict: 'reject', signal: 'explicit', actor: 'u1', source: 'recall_card' });
  }
}

async function planOf(storage: InMemoryStorage) {
  const plan = await runLifecycleOpTool(storage, { action: 'plan' }, ADMIN) as {
    count: number; dry_run: boolean; writes: number;
    candidates: Array<{ proposal_id: string; mem_id: string; stage: string; target_version: number }>;
  };
  return plan;
}

describe('lifecycle_op：执行器对外暴露', () => {
  it('plan 只演算：列候选但零写入、零审计', async () => {
    const storage = new InMemoryStorage();
    await rejectedMemory(storage);
    const beforeMemory = await storage.getMemory('m1');
    const beforeAudits = (await storage.queryAudit({})).length;
    const plan = await planOf(storage);
    expect(plan).toMatchObject({ count: 1, dry_run: true, writes: 0 });
    expect(plan.candidates[0]).toMatchObject({ mem_id: 'm1', stage: 'candidate', target_version: 1 });
    expect(await storage.getMemory('m1')).toEqual(beforeMemory);
    expect((await storage.queryAudit({})).length).toBe(beforeAudits);
  });

  it('非管理员不能 approve/apply（与 create_project/mint_token 同一门禁）', async () => {
    const storage = new InMemoryStorage();
    await rejectedMemory(storage);
    const plan = await planOf(storage);
    await expect(runLifecycleOpTool(storage, { action: 'approve', proposal_id: plan.candidates[0].proposal_id }, MEMBER))
      .rejects.toThrow(/仅管理员/);
    await expect(runLifecycleOpTool(storage, {
      action: 'apply', proposal_id: plan.candidates[0].proposal_id,
      approval: { subject: 'u9', approved_at: 1, proposal_hash: 'x' },
    }, MEMBER)).rejects.toThrow(/仅管理员/);
  });

  it('approve → apply 全链路：签名审批、CAS 生效、outbox 落终态', async () => {
    const dir = await tempDir();
    const storage = new InMemoryStorage();
    await rejectedMemory(storage);
    const outbox = new LifecycleOutbox(createFileOutboxIo(join(dir, 'lifecycle-outbox.jsonl')));
    const opts = { outbox, approvalKeyFile: join(dir, 'lifecycle-approval.key') };
    const plan = await planOf(storage);
    const pid = plan.candidates[0].proposal_id;

    const approved = await runLifecycleOpTool(storage, { action: 'approve', proposal_id: pid }, ADMIN, opts) as {
      signature_status: string; approval: { subject: string; approved_at: number; proposal_hash: string; signature: string };
    };
    expect(approved.signature_status).toBe('signed');
    expect(approved.approval.subject).toBe(ADMIN.user_id);
    expect(approved.approval.signature).toMatch(/^[0-9a-f]{64}$/);
    // approve 本身不落盘、不改记忆
    expect(await storage.getMemory('m1')).toMatchObject({ version: 1, confidence: 0.5 });

    const applied = await runLifecycleOpTool(storage, {
      action: 'apply', proposal_id: pid, approval: approved.approval,
    }, ADMIN, opts) as { status: string; version: { before: number; after: number }; outbox_id: string | null };
    expect(applied.status).toBe('applied');
    expect(applied.version).toEqual({ before: 1, after: 2 });
    expect(applied.outbox_id).toBeTruthy();
    expect(await storage.getMemory('m1')).toMatchObject({ version: 2, confidence: 0.45 });
    expect(await outbox.summary()).toMatchObject({ pending: 0, applied: 1 });
  });

  it('载荷被篡改 → 提案哈希不符被拒；目标版本已变 → 提案失效，绝不错改新版本', async () => {
    const dir = await tempDir();
    const storage = new InMemoryStorage();
    await rejectedMemory(storage);
    const opts = { approvalKeyFile: join(dir, 'lifecycle-approval.key') };
    const plan = await planOf(storage);
    const pid = plan.candidates[0].proposal_id;
    const approved = await runLifecycleOpTool(storage, { action: 'approve', proposal_id: pid }, ADMIN, opts) as {
      approval: { subject: string; approved_at: number; proposal_hash: string; signature: string };
    };

    await expect(runLifecycleOpTool(storage, {
      action: 'apply', proposal_id: pid,
      approval: { ...approved.approval, proposal_hash: 'deadbeef' },
    }, ADMIN, opts)).rejects.toThrow(/不一致/);

    await storage.putMemory(reflectMemoryRow({ version: 2, confidence: 0.8 }));
    await expect(runLifecycleOpTool(storage, { action: 'apply', proposal_id: pid, approval: approved.approval }, ADMIN, opts))
      .rejects.toThrow(/提案不存在或已失效/);
    expect(await storage.getMemory('m1')).toMatchObject({ version: 2, confidence: 0.8 });
  });

  it('未装配密钥：approve/apply 一律 fail-closed，不生成不可验签的审批', async () => {
    const storage = new InMemoryStorage();
    await rejectedMemory(storage);
    const plan = await planOf(storage);
    const pid = plan.candidates[0].proposal_id;
    await expect(runLifecycleOpTool(storage, { action: 'approve', proposal_id: pid }, ADMIN))
      .rejects.toThrow(/审批密钥未配置/);
    await expect(runLifecycleOpTool(storage, {
      action: 'apply', proposal_id: pid,
      approval: { subject: ADMIN.user_id, approved_at: 1, proposal_hash: 'x' },
    }, ADMIN)).rejects.toThrow(/审批密钥未配置/);
    expect(await storage.getMemory('m1')).toMatchObject({ version: 1, confidence: 0.5 });
  });

  it('outbox 未装配时如实回 available:false；装配后能看到 pending', async () => {
    const storage = new InMemoryStorage();
    const bare = await runLifecycleOpTool(storage, { action: 'outbox' }, ADMIN) as { available: boolean; reason?: string };
    expect(bare.available).toBe(false);
    expect(bare.reason).toContain('未装配');

    const dir = await tempDir();
    const outbox = new LifecycleOutbox(createFileOutboxIo(join(dir, 'ob.jsonl')));
    await outbox.enqueue({ proposal_id: 'p1', mem_id: 'm1', project_id: 'P1', action: 'trust_adjustment', request_id: 'r1' });
    const withBox = await runLifecycleOpTool(storage, { action: 'outbox' }, ADMIN, { outbox }) as {
      available: boolean; summary: Record<string, number>; pending: Array<{ proposal_id: string }>;
    };
    expect(withBox.available).toBe(true);
    expect(withBox.summary.pending).toBe(1);
    expect(withBox.pending[0].proposal_id).toBe('p1');
  });
});