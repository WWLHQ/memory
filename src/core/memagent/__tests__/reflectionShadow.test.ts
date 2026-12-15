import { describe, expect, it } from 'vitest';
import { InMemoryStorage } from '../storage.ts';
import { DEFAULT_REFLECT_FLAGS } from '../reflectionFlags.ts';
import { ReflectError } from '../reflectTypes.ts';
import { runReflectShadowTick, shadowSampled } from '../reflectionShadow.ts';
import type { AuditRecord } from '../types.ts';

const NOW = 1_700_000_000_000;

function recallAudit(id: string, query: string, ts = NOW - 1_000, client?: string): AuditRecord {
  return {
    request_id: id, action: 'recall', form: 'desktop', project_id: 'P1', ts,
    user_id: 'u1', team_id: 't1', enterprise_id: 'e1',
    detail: { query, hits: 1, ...(client ? { client } : {}) },
  };
}

function shadowAudit(id: string, recallId: string): AuditRecord {
  return {
    request_id: id, action: 'reflect_shadow', form: 'desktop', project_id: 'P1', ts: NOW - 500,
    detail: { ok: true, shadow_recall_id: recallId },
  };
}

describe('S4-4 shadow 抽样', () => {
  it('确定性抽样：0 恒 false、100 恒 true、同输入同结果', () => {
    expect(shadowSampled(0, 'r1')).toBe(false);
    expect(shadowSampled(100, 'r1')).toBe(true);
    expect(shadowSampled(37, 'r1')).toBe(shadowSampled(37, 'r1'));
    const hits = Array.from({ length: 200 }, (_, i) => shadowSampled(50, `req_${i}`)).filter(Boolean).length;
    // 50% 抽样在 200 条上应落在 70–130；偏离说明分桶坏了
    expect(hits).toBeGreaterThan(70);
    expect(hits).toBeLessThan(130);
  });

  it('不抽样 shadow 自己发的召回与只剩问号的损坏查询（防 40s 自放大循环）', async () => {
    const storage = new InMemoryStorage();
    await storage.appendAudit(recallAudit('real', '真实用户查询'));
    await storage.appendAudit(recallAudit('shadow', '内部影子查询', NOW - 1_000, 'reflect_shadow'));
    await storage.appendAudit(recallAudit('broken', '??? ???? ??????'));
    const seen: string[] = [];
    const result = await runReflectShadowTick({
      storage,
      flags: () => ({ ...DEFAULT_REFLECT_FLAGS, shadowSample: 100 }),
      run: async (input) => { seen.push(input.query); return { ok: true }; },
      now: () => NOW,
    });
    expect(seen).toEqual(['真实用户查询']);
    expect(result.candidates).toBe(1);
  });

  it('抽样关闭时零读取、零调用（默认 0 不产生后台成本）', async () => {
    const storage = new InMemoryStorage();
    await storage.appendAudit(recallAudit('r1', '项目如何存储？'));
    let calls = 0;
    const result = await runReflectShadowTick({
      storage,
      flags: () => ({ ...DEFAULT_REFLECT_FLAGS, shadowSample: 0 }),
      run: async () => { calls += 1; return { ok: true }; },
      now: () => NOW,
    });
    expect(result).toMatchObject({ sampled: 0, ran: 0, failed: 0, skipped_reason: 'disabled' });
    expect(calls).toBe(0);
  });

  it('命中后只跑一次、写 reflect_shadow 审计并带来源召回号', async () => {
    const storage = new InMemoryStorage();
    await storage.appendAudit(recallAudit('r1', '项目如何存储？'));
    await storage.appendAudit(recallAudit('r2', '审计文件叫什么？'));
    const seen: string[] = [];
    const result = await runReflectShadowTick({
      storage,
      flags: () => ({ ...DEFAULT_REFLECT_FLAGS, shadowSample: 100 }),
      run: async (input) => { seen.push(input.shadow_recall_id); return { ok: true }; },
      now: () => NOW,
      maxPerTick: 1,
    });
    expect(result).toMatchObject({ sampled: 1, ran: 1, failed: 0, skipped_reason: null });
    expect(seen).toHaveLength(1);
    // maxPerTick=1：只跑一条（后台任务不抢前台）
    expect(['r1', 'r2']).toContain(seen[0]);
  });

  it('已经 shadow 过的召回不重复跑（按 shadow_recall_id 去重）', async () => {
    const storage = new InMemoryStorage();
    await storage.appendAudit(recallAudit('r1', '项目如何存储？'));
    await storage.appendAudit(shadowAudit('s1', 'r1'));
    let calls = 0;
    const result = await runReflectShadowTick({
      storage,
      flags: () => ({ ...DEFAULT_REFLECT_FLAGS, shadowSample: 100 }),
      run: async () => { calls += 1; return { ok: true }; },
      now: () => NOW,
    });
    expect(result).toMatchObject({ sampled: 0, ran: 0, skipped_reason: 'all_done' });
    expect(calls).toBe(0);
  });

  it('非 ReflectError 的异常：计数失败并补一条失败审计，不向上抛', async () => {
    const storage = new InMemoryStorage();
    await storage.appendAudit(recallAudit('r1', '项目如何存储？'));
    const result = await runReflectShadowTick({
      storage,
      flags: () => ({ ...DEFAULT_REFLECT_FLAGS, shadowSample: 100 }),
      run: async () => { throw new Error('装配失败'); },
      now: () => NOW,
    });
    expect(result).toMatchObject({ sampled: 1, ran: 0, failed: 1 });
    const rows = await storage.queryAudit({ action: 'reflect_shadow' });
    expect(rows).toHaveLength(1);
    expect(rows[0].detail).toMatchObject({ ok: false, code: 'SHADOW_RUN_FAILED', shadow_recall_id: 'r1' });
  });

  it('ReflectError 已由内核写审计：不重复补账', async () => {
    const storage = new InMemoryStorage();
    await storage.appendAudit(recallAudit('r1', '项目如何存储？'));
    const result = await runReflectShadowTick({
      storage,
      flags: () => ({ ...DEFAULT_REFLECT_FLAGS, shadowSample: 100 }),
      run: async () => { throw new ReflectError('NO_EVIDENCE', '没有证据'); },
      now: () => NOW,
    });
    expect(result).toMatchObject({ sampled: 1, ran: 0, failed: 1 });
    expect(await storage.queryAudit({ action: 'reflect_shadow' })).toHaveLength(0);
  });

  it('ring=off 或总开关关闭时后台不跑（灰度停用即成本归零）', async () => {
    const storage = new InMemoryStorage();
    await storage.appendAudit(recallAudit('r1', '项目如何存储？'));
    let calls = 0;
    for (const makeFlags of [
      () => ({ ...DEFAULT_REFLECT_FLAGS, shadowSample: 100, ring: 'off' as const }),
      () => ({ ...DEFAULT_REFLECT_FLAGS, shadowSample: 100, enabled: false }),
    ]) {
      const result = await runReflectShadowTick({
        storage, flags: makeFlags, run: async () => { calls += 1; return { ok: true }; }, now: () => NOW,
      });
      expect(result.skipped_reason).toBe('disabled');
    }
    expect(calls).toBe(0);
  });

  it('只看 lookback 窗口内的召回；过期请求不再抽', async () => {
    const storage = new InMemoryStorage();
    await storage.appendAudit(recallAudit('old', '旧问题', NOW - 60 * 60_000));
    const result = await runReflectShadowTick({
      storage,
      flags: () => ({ ...DEFAULT_REFLECT_FLAGS, shadowSample: 100 }),
      run: async () => ({ ok: true }),
      now: () => NOW,
      lookbackMs: 10 * 60_000,
    });
    expect(result).toMatchObject({ sampled: 0, skipped_reason: 'no_candidates' });
  });
});
