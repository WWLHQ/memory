// ECHO-LOOP v2 · E5 睡眠闭环（specs/tasks/ECHO-LOOP-V2.md §7.1/§7.3）：
// 八步真账本路径 + 三总闸全 off 零写入 + 回执补偿幂等 + 冲突只出候选 +
// 复活门槛（sim/词面/保护状态）+ 抖动冷却 + GC 只演算。
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { InMemoryStorage } from '../storage.ts';
import type { Memory } from '../types.ts';
import type { EchoLifecycleAuto } from '../../../shared/growthConfig.ts';
import {
  decideResurrection, detectResurrectionCandidates, lexicalOverlap, runSleepCycle,
  type SleepCycleInput,
} from '../sleepCycle.ts';

const DAY = 24 * 3600_000;
const NOW = 1_800_000_000_000;

function mem(o: Partial<Memory> = {}): Memory {
  return {
    mem_id: o.mem_id ?? 'm1', project_id: 'P1', enterprise_id: 'e1', team_id: 't1',
    category: 'fact', layer: 'L2', content: o.content ?? '本地优先存储怎么配',
    decay_class: 'warm', pinned: false, locked: false, version: 1,
    created_at: NOW - 2 * DAY,
    ...o,
  };
}

const lifecycle = (over: Partial<EchoLifecycleAuto> = {}): EchoLifecycleAuto => ({
  mode: 'active', t0: 'active', t1: 'active', t2: 'manual',
  daily_quota_per_project: 20, daily_impact_ratio: 1,
  per_memory_cooldown_h: 24, verify_days: 7, ...over,
});

const input = (over: Partial<SleepCycleInput> = {}): SleepCycleInput => ({
  now: NOW, receiptMode: 'off', projection: 'off', lifecycle: lifecycle({ mode: 'off' }), force: true, ...over,
});

const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true });
});

async function keyFile(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), 'mema-sleep-'));
  dirs.push(d);
  return join(d, 'lifecycle-approval.key');
}

describe('E5 · 三总闸全 off：整轮零写入', () => {
  it('记忆与审计逐字节不变，报告为 off', async () => {
    const storage = new InMemoryStorage();
    await storage.putMemory(mem());
    await storage.appendAudit({
      request_id: 'r1', action: 'recall', ts: NOW - 3 * 3600_000, project_id: 'P1',
      detail: { mems: ['m1'] },
    });
    const beforeMem = await storage.getMemory('m1');
    const beforeAudits = (await storage.queryAudit({})).length;
    const report = await runSleepCycle(storage, input());
    expect(report.mode).toBe('off');
    expect(report.receipts.compensated).toBe(0);
    expect(report.lifecycle).toBeNull();
    expect(report.gc).toBeNull();
    expect(report.profile).toBeNull();
    expect(await storage.getMemory('m1')).toEqual(beforeMem);
    expect((await storage.queryAudit({})).length).toBe(beforeAudits);
  });
});

describe('E5 · ⑨ 画像派生接入（默认关，开启后一周一次）', () => {
  it('profileDerive=true 时报告 profile 且落 echo_profile_card；仅开画像也视为 non-off', async () => {
    const storage = new InMemoryStorage();
    await storage.putMemory(mem({
      mem_id: 'm-pref', category: 'preference', content: '偏好在早上做代码评审',
    }));
    await storage.appendAudit({
      request_id: 'w1', action: 'write', ts: NOW - 3600_000, project_id: 'P1',
      detail: { graft_to: 'm-pref' },
    });
    await storage.appendAudit({
      request_id: 'w2', action: 'write', ts: NOW - 2 * 3600_000, project_id: 'P1',
      detail: { graft_to: 'm-pref' },
    });
    await storage.appendAudit({
      request_id: 'w3', action: 'write', ts: NOW - 3 * 3600_000, project_id: 'P1',
      detail: { graft_to: 'm-pref' },
    });
    const report = await runSleepCycle(storage, input({ profileDerive: true }));
    expect(report.mode).toBe('mixed');
    expect(report.profile?.status).toBe('written');
    expect(report.profile?.cards).toBe(1);
    expect((await storage.queryAudit({ action: 'echo_profile_card' })).length).toBe(1);
  });
});

describe('E5 · ① 回执补偿（只补过期且无回执的召回）', () => {
  it('过期未回执 → coverage_gap（expired）；已回执/零命中/未过期各自归类', async () => {
    const storage = new InMemoryStorage();
    await storage.putMemory(mem());
    const mk = (id: string, ago: number, mems: string[]): Promise<void> => storage.appendAudit({
      request_id: id, action: 'recall', ts: NOW - ago, project_id: 'P1',
      detail: { mems, query: '本地优先存储' },
    });
    await mk('r-old', 3 * 3600_000, ['m1']);
    await mk('r-new', 3600_000, ['m1']);
    await mk('r-zero', 3 * 3600_000, []);
    await mk('r-covered', 3 * 3600_000, ['m1']);
    await storage.appendAudit({
      request_id: 'r-covered', action: 'echo_receipt', ts: NOW - 2 * 3600_000, project_id: 'P1',
      detail: { kind: 'cited', cited: ['m1'] },
    });
    const report = await runSleepCycle(storage, input({ receiptMode: 'active' }));
    expect(report.receipts).toMatchObject({
      scanned: 4, compensated: 1, covered: 1, silent: 1, pending: 1, capped: false,
    });
    const gaps = await storage.queryAudit({ action: 'coverage_gap' });
    expect(gaps).toHaveLength(1);
    expect(gaps[0].detail).toMatchObject({ reason: 'expired', recall_id: 'r-old', client_id: 'unknown' });

    // 幂等：同一召回不再补第二条；r-new 到点后补一条
    const later = await runSleepCycle(storage, input({ receiptMode: 'active', now: NOW + 2 * 3600_000 }));
    expect(later.receipts.compensated).toBe(1);
    expect(await storage.queryAudit({ action: 'coverage_gap' })).toHaveLength(2);
  });
});

describe('E5 · ③⑧ T1 归档走 24h 影子 + 到期验证（复用 E4）', () => {
  it('less than 24h only shadow; 25h later archived; summary audit written', async () => {
    const storage = new InMemoryStorage();
    await storage.putMemory(mem({
      mem_id: 'm-cold', decay_class: 'cold', content: '冷归档候选正文', created_at: NOW - 400 * DAY,
    }));
    const approvalKeyFile = await keyFile();
    const first = await runSleepCycle(storage, input({ lifecycle: lifecycle(), approvalKeyFile }));
    expect(first.lifecycle).toMatchObject({ mode: 'active', shadow: 1, applied: 0 });
    expect((await storage.getMemory('m-cold'))!.decay_class).toBe('cold');

    const second = await runSleepCycle(storage, input({
      lifecycle: lifecycle(), approvalKeyFile, now: NOW + 25 * 3600_000,
    }));
    expect(second.lifecycle!.applied).toBe(1);
    const after = (await storage.getMemory('m-cold'))!;
    expect(after).toMatchObject({ decay_class: 'archived', version: 2, content: '冷归档候选正文' });
    const summary = (await storage.queryAudit({ action: 'sleep_cycle' })).at(-1)!;
    expect(summary.detail).toMatchObject({ mode: 'mixed' });
    expect((summary.detail.lifecycle as { applied: number }).applied).toBe(1);
  });
});

describe('E5 · ④ 冲突只出候选（T2 人工，不改记忆）', () => {
  it('极性相反且词面重叠 → 写 candidate 审计；记忆不变；7 天内不重复', async () => {
    const storage = new InMemoryStorage();
    await storage.putMemory(mem({
      mem_id: 'm-a', content: '生产环境禁止开启调试模式', created_at: NOW - 10 * DAY,
    }));
    await storage.putMemory(mem({
      mem_id: 'm-b', content: '生产环境必须开启调试模式', created_at: NOW - 5 * DAY,
    }));
    const report = await runSleepCycle(storage, input({ lifecycle: lifecycle({ mode: 'shadow' }) }));
    expect(report.conflicts.detected).toBeGreaterThanOrEqual(1);
    expect(report.conflicts.candidates_written).toBeGreaterThanOrEqual(1);
    const candidate = (await storage.queryAudit({ action: 'echo_action' }))
      .find((r) => r.detail.status === 'candidate')!;
    expect(candidate.detail).toMatchObject({ action: 'supersede', tier: 'T2', status: 'candidate' });
    expect((await storage.getMemory('m-a'))!.version).toBe(1);
    expect((await storage.getMemory('m-b'))!.version).toBe(1);

    const again = await runSleepCycle(storage, input({
      lifecycle: lifecycle({ mode: 'shadow' }), now: NOW + 3600_000,
    }));
    expect(again.conflicts.candidates_written).toBe(0);
  });
});

describe('E5 · ⑥ 复活（sim ≥0.8 + 词面 ≥2；可逆、可 shadow）', () => {
  const archived = (): Memory => mem({
    mem_id: 'm-arch', decay_class: 'archived', content: '本地优先存储配置方案要点', version: 3,
  });

  async function seed(storage: InMemoryStorage, sim = 0.91, at = NOW - 3600_000): Promise<void> {
    await storage.putMemory(archived());
    await storage.appendAudit({
      request_id: `r-cold-${at}`, action: 'recall', ts: at, project_id: 'P1',
      detail: { query: '本地优先存储配置', mems: ['m-arch'], cold_backfill: [{ mem_id: 'm-arch', sim }] },
    });
  }

  it('active 时真实回温：decay_class=warm、version+1、正文不变、审计带观察窗口', async () => {
    const storage = new InMemoryStorage();
    await seed(storage);
    const report = await runSleepCycle(storage, input({ lifecycle: lifecycle() }));
    expect(report.revival).toMatchObject({ candidates: 1, warmed: 1, shadowed: 0 });
    const after = (await storage.getMemory('m-arch'))!;
    expect(after).toMatchObject({ decay_class: 'warm', version: 4, content: '本地优先存储配置方案要点' });
    const row = (await storage.queryAudit({ action: 'echo_action' })).find((r) => r.detail.status === 'resurrect')!;
    expect(row.detail).toMatchObject({
      action: 'resurrect', tier: 'T0', sim: 0.91, before_decay_class: 'archived', after_decay_class: 'warm',
    });
    expect(row.detail.observe_until).toBe(NOW + 7 * DAY);
  });

  it('shadow 时只写影子行，记忆不动', async () => {
    const storage = new InMemoryStorage();
    await seed(storage);
    const report = await runSleepCycle(storage, input({ lifecycle: lifecycle({ mode: 'shadow' }) }));
    expect(report.revival).toMatchObject({ candidates: 1, warmed: 0, shadowed: 1 });
    expect((await storage.getMemory('m-arch'))!.decay_class).toBe('archived');
    expect((await storage.getMemory('m-arch'))!.version).toBe(3);
    expect((await storage.queryAudit({ action: 'echo_action' })).some((r) => r.detail.status === 'resurrect_shadow')).toBe(true);
  });

  it('30 天内复活 2 次仍无独立信号 → 不再回温并冷却 30 天', async () => {
    const storage = new InMemoryStorage();
    await seed(storage);
    for (const ago of [10 * DAY, 5 * DAY]) {
      await storage.appendAudit({
        request_id: `r-res-${ago}`, action: 'echo_action', ts: NOW - ago, project_id: 'P1',
        detail: { status: 'resurrect', action: 'resurrect', tier: 'T0', mem_id: 'm-arch' },
      });
    }
    const report = await runSleepCycle(storage, input({ lifecycle: lifecycle() }));
    expect(report.revival).toMatchObject({ candidates: 1, warmed: 0, rearchived: 1 });
    expect((await storage.getMemory('m-arch'))!.decay_class).toBe('archived');
    const row = (await storage.queryAudit({ action: 'echo_action' }))
      .find((r) => r.detail.status === 'resurrect_rearchived')!;
    expect(row.detail).toMatchObject({ reason: 'flap_no_independent_signal' });
    expect(row.detail.cooldown_until).toBe(NOW + 30 * DAY);

    // 冷却期内再被命中 → hold，不重复写 rearchive
    await seed(storage, 0.92, NOW + DAY - 3600_000);
    const later = await runSleepCycle(storage, input({ lifecycle: lifecycle(), now: NOW + DAY }));
    expect(later.revival).toMatchObject({ candidates: 1, held: 1, rearchived: 0 });
    expect((await storage.queryAudit({ action: 'echo_action' }))
      .filter((r) => r.detail.status === 'resurrect_rearchived')).toHaveLength(1);
  });
});

describe('E5 · ⑦ GC 只演算（dry_run=true）', () => {
  it('hot 超 3 天 → would_decay ≥1，但记忆仍为 hot', async () => {
    const storage = new InMemoryStorage();
    await storage.putMemory(mem({ mem_id: 'm-hot', decay_class: 'hot', created_at: NOW - 5 * DAY }));
    const report = await runSleepCycle(storage, input({ lifecycle: lifecycle({ mode: 'shadow' }) }));
    expect(report.gc!.would_decay).toBeGreaterThanOrEqual(1);
    expect((await storage.getMemory('m-hot'))!.decay_class).toBe('hot');
  });
});

describe('E5 · 纯函数边界', () => {
  it('lexicalOverlap 与分词同源；0 文本不炸', () => {
    expect(lexicalOverlap('本地优先存储', '本地优先存储配置')).toBeGreaterThanOrEqual(2);
    expect(lexicalOverlap('', 'x')).toBe(0);
  });

  it('detectResurrectionCandidates：sim/重合/保护状态三门槛', () => {
    const memories: Memory[] = [
      mem({ mem_id: 'a', decay_class: 'archived', content: '本地优先存储配置方案' }),
      mem({ mem_id: 'b', decay_class: 'archived', content: '本地优先存储配置方案', locked: true }),
    ];
    const audits = [{
      request_id: 'r', action: 'recall' as const, ts: NOW - 3600_000, project_id: 'P1',
      detail: {
        query: '本地优先存储配置',
        cold_backfill: [
          { mem_id: 'a', sim: 0.9 },
          { mem_id: 'b', sim: 0.95 },
        ],
      },
    }];
    expect(detectResurrectionCandidates(memories, audits, NOW).map((c) => c.mem_id)).toEqual(['a']);
    const lowSim = [{ ...audits[0], detail: { ...audits[0].detail, cold_backfill: [{ mem_id: 'a', sim: 0.5 }] } }];
    expect(detectResurrectionCandidates(memories, lowSim, NOW)).toHaveLength(0);
    const lowOverlap = [{ ...audits[0], detail: { ...audits[0].detail, query: '完全无关的查询词' } }];
    expect(detectResurrectionCandidates(memories, lowOverlap, NOW)).toHaveLength(0);
  });

  it('decideResurrection：冷却 hold / 抖动 rearchive / 其余 warm', () => {
    expect(decideResurrection({ priorResurrections: 0, independentSignals: 0, rearchivedAt: null, now: NOW })).toBe('warm');
    expect(decideResurrection({
      priorResurrections: 2, independentSignals: 2, rearchivedAt: null, now: NOW,
    })).toBe('rearchive');
    expect(decideResurrection({
      priorResurrections: 2, independentSignals: 5, rearchivedAt: null, now: NOW,
    })).toBe('warm');
    expect(decideResurrection({
      priorResurrections: 0, independentSignals: 0, rearchivedAt: NOW - DAY, now: NOW,
    })).toBe('hold');
  });
});
