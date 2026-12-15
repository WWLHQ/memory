// E6 收尾 · 画像注入召回（profile_inject，默认关）：
// 只作背景、不参与排序/命中/[n]，硬上限 200t；关闭时与未注入形态逐字一致。
import { describe, expect, it } from 'vitest';
import { createMemAgent } from '../agent.ts';
import { FakeLlmProvider } from '../llm.ts';
import { JsVectorBackend } from '../vector.ts';
import { InMemoryStorage } from '../storage.ts';
import { PROFILE_INJECT_MAX_TOKENS } from '../echoProfileCard.ts';
import type { Memory } from '../types.ts';

const ACCOUNT = { user_id: 'u1', team_id: 't1', enterprise_id: 'e1' };
const NOW = 1_800_000_000_000;

async function seedProfile(storage: InMemoryStorage, projectId = 'P1'): Promise<void> {
  await storage.appendAudit({
    request_id: 'prof_seed', action: 'echo_profile_card', ts: NOW - 3600_000, project_id: 'P_SYSTEM',
    detail: {
      schema: 'memagent.user-profile.v1', generated_at: NOW - 3600_000, window_days: 90, min_utility: 0.6,
      cards: [{
        project_id: projectId, title: `${projectId} · 偏好与决策`, generated_at: NOW - 3600_000,
        statements: [
          { text: '偏好在早上做复杂代码评审', mem_id: 'm-pref', category: 'preference', utility: 0.9, adopted: 3, corrected: 0, last_recalled_at: null },
          { text: '决策是本地优先、不引入云依赖', mem_id: 'm-dec', category: 'decision', utility: 0.8, adopted: 2, corrected: 1, last_recalled_at: null },
        ],
      }],
      evidence_rule: 'S3_adopt / S10_correct',
    },
  });
}

async function seedGrowth(storage: InMemoryStorage, inject: boolean): Promise<string> {
  const memId = 'growth_seed';
  const existing = await storage.getMemory(memId);
  const content = `growth:v1:${JSON.stringify({ echo: { profile_inject: inject } })}`;
  if (existing) {
    await storage.putMemory({ ...existing, content, updated_at: NOW });
    return memId;
  }
  await storage.putMemory({
    mem_id: memId, project_id: 'P_SYSTEM', enterprise_id: 'e1', team_id: 't1',
    category: 'preference', layer: 'L2', content, decay_class: 'hot',
    pinned: true, locked: false, version: 1, user_id: 'system',
    created_at: NOW - 1000, updated_at: NOW - 1000,
  } as Memory);
  return memId;
}

describe('E6 · profile_inject：只作背景、可开关、有硬上限', () => {
  it('开关打开 → 背景多一条 profile:P1 且审计带 profile_inject；关闭 → 不出现', async () => {
    const storage = new InMemoryStorage();
    const ma = createMemAgent({ form: 'desktop', account: ACCOUNT, llm: new FakeLlmProvider(), vector: new JsVectorBackend(), storage });
    await ma._seedMemory({ content: 'api gateway retry with exponential backoff', category: 'pitfall', project_id: 'P1' });
    await seedProfile(storage);
    await seedGrowth(storage, true);

    const on = await ma.recall({ query: 'api gateway retry exponential backoff', project_id: 'P1' });
    const injected = on.background.items.find((i) => i.mem_id === 'profile:P1');
    expect(injected).toBeTruthy();
    expect(injected!.category).toBe('context');
    expect(injected!.content).toContain('派生画像（只读、非证据）');
    expect(injected!.tokens).toBeLessThanOrEqual(PROFILE_INJECT_MAX_TOKENS);
    // 只作背景：命中里不得出现派生画像伪命中
    expect(on.hits.some((h) => h.mem_id === 'profile:P1')).toBe(false);
    const audit = (await storage.queryAudit({ action: 'recall' })).at(-1)!;
    expect(audit.detail.profile_inject).toMatchObject({ project_id: 'P1', statements: 2 });

    await seedGrowth(storage, false);
    const off = await ma.recall({ query: 'api gateway retry exponential backoff', project_id: 'P1' });
    expect(off.background.items.some((i) => i.mem_id === 'profile:P1')).toBe(false);
    const audit2 = (await storage.queryAudit({ action: 'recall' })).at(-1)!;
    expect(audit2.detail.profile_inject).toBeUndefined();
  });

  it('没有画像卡 / 项目不匹配 → 不注入（不伪造空画像）', async () => {
    const storage = new InMemoryStorage();
    const ma = createMemAgent({ form: 'desktop', account: ACCOUNT, llm: new FakeLlmProvider(), vector: new JsVectorBackend(), storage });
    await ma._seedMemory({ content: 'api gateway retry with exponential backoff', category: 'pitfall', project_id: 'P1' });
    await seedGrowth(storage, true);
    const none = await ma.recall({ query: 'api gateway retry', project_id: 'P1' });
    expect(none.background.items.some((i) => i.mem_id.startsWith('profile:'))).toBe(false);

    await seedProfile(storage, 'P_OTHER');
    const mismatch = await ma.recall({ query: 'api gateway retry', project_id: 'P1' });
    expect(mismatch.background.items.some((i) => i.mem_id.startsWith('profile:'))).toBe(false);
  });
});
