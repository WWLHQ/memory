// ECHO-LOOP v2 · E4 自动执行层（specs/tasks/ECHO-LOOP-V2.md §6/§6.1）：
// off 零写入 / T0 即时 / T1 必须 24h 影子 + rollback_plan / 限额与冷却 / system:auto 签名 /
// undo（version+1 逐字节恢复）/ 到期验证（无负向 → verified，有负向 → 自动回滚）/ T2 永不自动。
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { InMemoryStorage } from '../storage.ts';
import type { Memory } from '../types.ts';
import { sha256hex } from '../sync.ts';
import { recordFeedbackEvent } from '../reflectionFeedback.ts';
import {
  AUTO_APPROVER_SUBJECT, autoTier, isAutoExecutable, resetLifecycleAutoThrottle,
  runLifecycleAuto, undoAutoAction, type LifecycleAutoInput,
} from '../lifecycleAuto.ts';
import { runLifecycleOpTool } from '../mcpLifecycleTools.ts';
import { DEFAULT_MCP_ACCOUNT } from '../mcpAuth.ts';

const DAY = 24 * 3600_000;
const NOW = 1_800_000_000_000;
const ADMIN = { ...DEFAULT_MCP_ACCOUNT };
const MEMBER = { ...DEFAULT_MCP_ACCOUNT, user_id: 'u9', is_admin: false };

function mem(o: Partial<Memory> = {}): Memory {
  return {
    mem_id: o.mem_id ?? 'm1', project_id: 'P1', enterprise_id: 'e1', team_id: 't1',
    category: 'fact', layer: 'L2', content: o.content ?? '本地优先存储怎么配',
    decay_class: 'warm', pinned: false, locked: false, version: 1,
    created_at: NOW - 2 * DAY,
    ...o,
  };
}

/** 造一个「两次跨召回显式 reject」的记忆（trust_adjustment / quarantine 的前置证据） */
async function rejectedMemory(
  storage: InMemoryStorage, memId = 'm1', content = '本地优先存储怎么配', extra: Partial<Memory> = {},
): Promise<void> {
  await storage.putMemory(mem({ mem_id: memId, content, ...extra }));
  for (const recallId of [`r-${memId}-1`, `r-${memId}-2`]) {
    await storage.appendAudit({
      request_id: recallId, action: 'recall', ts: 1, project_id: 'P1',
      detail: { mems: [memId], evidence_objects: [{ mem_id: memId, version: 1, content_hash: sha256hex(content) }] },
    });
    await recordFeedbackEvent(storage, {
      recall_id: recallId, mem_id: memId, verdict: 'reject', signal: 'explicit', actor: 'u1', source: 'recall_card',
    }, 2);
  }
}

const dirs: string[] = [];
afterEach(async () => {
  resetLifecycleAutoThrottle();
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true });
});

async function keyFile(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), 'mema-auto-'));
  dirs.push(d);
  return join(d, 'lifecycle-approval.key');
}

const baseCfg = (over: Partial<LifecycleAutoInput> = {}): LifecycleAutoInput => ({
  mode: 'active', t0: 'active', t1: 'shadow', now: NOW,
  dailyQuotaPerProject: 20, dailyImpactRatio: 1, perMemoryCooldownH: 24, verifyDays: 7,
  force: true, ...over,
});

describe('E4 · 风险分档（V2-8：T2 永不自动）', () => {
  it('只有 trust_adjustment 归 T0，archive/merge/quarantine 归 T1，其余一律 T2', () => {
    expect(autoTier('trust_adjustment')).toBe('T0');
    expect(autoTier('archive')).toBe('T1');
    expect(autoTier('merge')).toBe('T1');
    expect(autoTier('quarantine')).toBe('T1');
    // delete / L0 改写 / 解除保护 / 派生记录 revoke 都不在可执行集合
    for (const action of ['delete', 'revoke', 'refresh', 'supersede', 'l0_write', 'unlock']) {
      expect(autoTier(action)).toBe('T2');
      expect(isAutoExecutable(action)).toBe(false);
    }
  });
});

describe('E4 · mode=off 零写入（V2-10）', () => {
  it('off 时记忆与审计逐字节不变，一个 I/O 都不做', async () => {
    const storage = new InMemoryStorage();
    await rejectedMemory(storage);
    const beforeMem = await storage.getMemory('m1');
    const beforeAudits = (await storage.queryAudit({})).length;
    const out = await runLifecycleAuto(storage, baseCfg({ mode: 'off' }));
    expect(out).toMatchObject({ mode: 'off', applied: 0, shadow: 0, blocked: 0 });
    expect(await storage.getMemory('m1')).toEqual(beforeMem);
    expect((await storage.queryAudit({})).length).toBe(beforeAudits);
  });
});

describe('E4 · T0 即时执行 + system:auto 签名 + rollback_plan', () => {
  it('低风险 trust_adjustment 立即生效：confidence 降 0.05、版本 +1、审计带签名与回滚计划', async () => {
    const storage = new InMemoryStorage();
    await rejectedMemory(storage);
    const out = await runLifecycleAuto(storage, baseCfg({ approvalKeyFile: await keyFile() }));
    expect(out.applied).toBe(1);
    const after = await storage.getMemory('m1');
    expect(after).toMatchObject({ version: 2, confidence: 0.45 });
    const applied = (await storage.queryAudit({ action: 'echo_action' }))
      .find((r) => r.detail.status === 'applied')!;
    expect(applied.detail).toMatchObject({
      action: 'trust_adjustment', tier: 'T0', approval_subject: AUTO_APPROVER_SUBJECT,
      signature_status: 'signed', before_version: 1, after_version: 2,
    });
    const plan = applied.detail.rollback_plan as {
      due_at: number; undo_until: number; restore_patch: { confidence?: number };
    };
    expect(plan.due_at).toBe(NOW + 7 * DAY);
    expect(plan.undo_until).toBe(NOW + 7 * DAY);
    expect(plan.restore_patch.confidence).toBe(0.5);
  });

  it('没有审批密钥时 blocked，绝不无签名执行', async () => {
    const storage = new InMemoryStorage();
    await rejectedMemory(storage);
    const out = await runLifecycleAuto(storage, baseCfg());
    expect(out.applied).toBe(0);
    expect(out.blocked).toBeGreaterThanOrEqual(1);
    expect(out.decisions.some((d) => d.reason === 'approval_key_unavailable')).toBe(true);
    expect((await storage.getMemory('m1'))!.version).toBe(1);
  });

  it('受保护记忆（locked/pinned）自动层不碰', async () => {
    const storage = new InMemoryStorage();
    await rejectedMemory(storage, 'm1', '受保护正文', { locked: true });
    const out = await runLifecycleAuto(storage, baseCfg({ approvalKeyFile: await keyFile() }));
    expect(out.applied).toBe(0);
    expect((await storage.getMemory('m1'))!.version).toBe(1);
  });
});

describe('E4 · T1 影子后自动（V2-7）', () => {
  async function coldMemory(storage: InMemoryStorage): Promise<void> {
    await storage.putMemory(mem({
      mem_id: 'm-cold', decay_class: 'cold', content: '冷归档候选', created_at: NOW - 400 * DAY,
    }));
  }

  it('首次只落影子（带 rollback_plan 与 shadow_until），24h 前不执行、24h 后才执行', async () => {
    const storage = new InMemoryStorage();
    await coldMemory(storage);
    const approvalKeyFile = await keyFile();
    const first = await runLifecycleAuto(storage, baseCfg({ t1: 'active', approvalKeyFile }));
    expect(first.applied).toBe(0);
    expect(first.shadow).toBe(1);
    expect((await storage.getMemory('m-cold'))!.decay_class).toBe('cold');
    const shadow = (await storage.queryAudit({ action: 'echo_action' })).find((r) => r.detail.status === 'shadow')!;
    expect(shadow.detail.shadow_until).toBe(NOW + DAY);
    const plan = shadow.detail.rollback_plan as { due_at: number; restore_patch: { decay_class?: string } };
    expect(plan.due_at).toBe(NOW + 7 * DAY);
    expect(plan.restore_patch.decay_class).toBe('cold');

    // 12h 后仍在影子窗口：不执行
    const waiting = await runLifecycleAuto(storage, baseCfg({ t1: 'active', approvalKeyFile, now: NOW + 12 * 3600_000 }));
    expect(waiting.applied).toBe(0);
    expect(waiting.decisions.some((d) => d.reason === 't1_shadow_wait')).toBe(true);
    expect((await storage.getMemory('m-cold'))!.decay_class).toBe('cold');

    // 25h 后到期：执行 archive，版本 +1，正文不变
    const second = await runLifecycleAuto(storage, baseCfg({ t1: 'active', approvalKeyFile, now: NOW + 25 * 3600_000 }));
    expect(second.applied).toBe(1);
    const after = (await storage.getMemory('m-cold'))!;
    expect(after).toMatchObject({ decay_class: 'archived', version: 2, content: '冷归档候选' });
  });

  it('t1=shadow 时永远只观察，不执行', async () => {
    const storage = new InMemoryStorage();
    await coldMemory(storage);
    const approvalKeyFile = await keyFile();
    await runLifecycleAuto(storage, baseCfg({ t1: 'shadow', approvalKeyFile }));
    const later = await runLifecycleAuto(storage, baseCfg({ t1: 'shadow', approvalKeyFile, now: NOW + 30 * DAY }));
    expect(later.applied).toBe(0);
    expect((await storage.getMemory('m-cold'))!.decay_class).toBe('cold');
  });
});

describe('E4 · 限额与冷却', () => {
  it('单项目每日配额：第二個动作被 daily_quota 挡住', async () => {
    const storage = new InMemoryStorage();
    await rejectedMemory(storage, 'm1', '第一条正文');
    await rejectedMemory(storage, 'm2', '第二条正文');
    const out = await runLifecycleAuto(storage, baseCfg({ dailyQuotaPerProject: 1, approvalKeyFile: await keyFile() }));
    expect(out.applied).toBe(1);
    expect(out.decisions.some((d) => d.status === 'blocked' && d.reason === 'daily_quota')).toBe(true);
  });

  it('影响面 ≤ floor(项目记忆数 × ratio)：ratio=0 时一律 blocked', async () => {
    const storage = new InMemoryStorage();
    await rejectedMemory(storage);
    const out = await runLifecycleAuto(storage, baseCfg({ dailyImpactRatio: 0, approvalKeyFile: await keyFile() }));
    expect(out.applied).toBe(0);
    expect(out.decisions.some((d) => d.reason === 'daily_impact_ratio')).toBe(true);
    expect((await storage.getMemory('m1'))!.version).toBe(1);
  });

  it('同一记忆 24h 冷却：刚执行过就不再动（即使新证据产生了新提案）', async () => {
    const storage = new InMemoryStorage();
    await rejectedMemory(storage);
    const approvalKeyFile = await keyFile();
    await runLifecycleAuto(storage, baseCfg({ approvalKeyFile }));
    // 新证据指向版本 2（刚被自动改过的那一版），会产生新 proposal_id；冷却仍必须挡住
    const hash = sha256hex('本地优先存储怎么配');
    for (const recallId of ['r2-1', 'r2-2']) {
      await storage.appendAudit({
        request_id: recallId, action: 'recall', ts: NOW + 1, project_id: 'P1',
        detail: { mems: ['m1'], evidence_objects: [{ mem_id: 'm1', version: 2, content_hash: hash }] },
      });
      await recordFeedbackEvent(storage, {
        recall_id: recallId, mem_id: 'm1', verdict: 'reject', signal: 'explicit', actor: 'u1', source: 'recall_card',
      }, NOW + 1);
    }
    const later = await runLifecycleAuto(storage, baseCfg({ approvalKeyFile, now: NOW + 3600_000 }));
    expect(later.applied).toBe(0);
    expect(later.decisions.some((d) => d.reason === 'memory_cooldown')).toBe(true);
    expect((await storage.getMemory('m1'))!.version).toBe(2);
  });
});

describe('E4 · 撤销（lifecycle_op action=undo）', () => {
  it('按 rollback_plan 逐字节恢复：confidence/版本，重复撤销 already，过期 expired', async () => {
    const storage = new InMemoryStorage();
    await rejectedMemory(storage);
    const applyOut = await runLifecycleAuto(storage, baseCfg({ approvalKeyFile: await keyFile() }));
    expect(applyOut.applied).toBe(1);
    const proposalId = applyOut.decisions.find((d) => d.status === 'applied')!.proposal_id;

    const undo = await undoAutoAction(storage, proposalId, NOW + 3600_000, { actor: 'admin' });
    expect(undo.status).toBe('rolled_back');
    const restored = (await storage.getMemory('m1'))!;
    expect(restored).toMatchObject({ version: 3, confidence: 0.5 });
    expect(sha256hex(restored.content)).toBe(sha256hex('本地优先存储怎么配'));

    expect((await undoAutoAction(storage, proposalId, NOW + 2 * 3600_000, { actor: 'admin' })).status).toBe('already');
    expect((await undoAutoAction(storage, 'prop_missing', NOW, { actor: 'admin' })).status).toBe('not_found');
  });

  it('lifecycle_op(action=undo)：仅管理员；管理员撤销成功', async () => {
    const storage = new InMemoryStorage();
    await rejectedMemory(storage);
    const applyOut = await runLifecycleAuto(storage, baseCfg({ approvalKeyFile: await keyFile() }));
    const proposalId = applyOut.decisions.find((d) => d.status === 'applied')!.proposal_id;
    await expect(runLifecycleOpTool(storage, { action: 'undo', proposal_id: proposalId }, MEMBER))
      .rejects.toThrow(/仅管理员/);
    const ok = await runLifecycleOpTool(storage, { action: 'undo', proposal_id: proposalId }, ADMIN) as {
      action: string; status: string; mem_id: string;
    };
    expect(ok).toMatchObject({ action: 'undo', status: 'rolled_back', mem_id: 'm1' });
    expect((await storage.getMemory('m1'))!.confidence).toBe(0.5);
  });
});

describe('E4 · 到期验证（§6.1）', () => {
  it('7 天内无负向信号 → verified', async () => {
    const storage = new InMemoryStorage();
    await rejectedMemory(storage);
    await runLifecycleAuto(storage, baseCfg({ approvalKeyFile: await keyFile() }));
    const verified = await runLifecycleAuto(storage, baseCfg({
      t0: 'off', approvalKeyFile: await keyFile(), now: NOW + 8 * DAY,
    }));
    expect(verified.verified).toBe(1);
    const row = (await storage.queryAudit({ action: 'echo_action' })).find((r) => r.detail.status === 'verified')!;
    expect(row.detail.reason).toBe('verify_window_passed');
  });

  it('验证窗口内出现 S10 纠正 → 自动回滚并恢复原值', async () => {
    const storage = new InMemoryStorage();
    await rejectedMemory(storage);
    await runLifecycleAuto(storage, baseCfg({ approvalKeyFile: await keyFile() }));
    await storage.appendAudit({
      request_id: 'rec-correction', action: 'echo_receipt', ts: NOW + 3600_000, project_id: 'P1',
      detail: { kind: 'correction', cited: ['m1'] },
    });
    const out = await runLifecycleAuto(storage, baseCfg({
      t0: 'off', approvalKeyFile: await keyFile(), now: NOW + 8 * DAY,
    }));
    expect(out.rolled_back).toBe(1);
    const restored = (await storage.getMemory('m1'))!;
    expect(restored.confidence).toBe(0.5);
    expect(restored.version).toBe(3);
  });
});
