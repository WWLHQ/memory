// E6 收尾实测回归：growth:v1 多行残留时，读必须取最新、写必须清干净。
// 2026-12-16 生产实测：3 行现行配置，find 取到最旧 → glance-v2 开启后不生效。
import { describe, expect, it } from 'vitest';
import { InMemoryStorage } from '../storage.ts';
import type { Memory } from '../types.ts';
import {
  findGrowthMemory, growthConfigFromLedger, saveGrowthConfigToLedger,
} from '../paramsSnapshot.ts';
import { normalizeGrowthConfig } from '../../../shared/growthConfig.ts';

const NOW = 1_800_000_000_000;

function growthRow(over: Partial<Memory> & { content: string }): Memory {
  return {
    mem_id: `growth_${over.content.length}_${over.updated_at ?? NOW}`,
    project_id: 'P_SYSTEM', user_id: 'system', enterprise_id: 'e1', team_id: 't1',
    category: 'preference', layer: 'L1', decay_class: 'hot',
    pinned: true, locked: false, version: 1, created_at: NOW, updated_at: NOW,
    ...over,
  } as Memory;
}

const base = normalizeGrowthConfig(null);
const cfg = (style: 'classic' | 'glance-v2') => `growth:v1:${JSON.stringify({
  ...base, echo: { ...base.echo, echo_style: style },
})}`;

describe('E6 · growth:v1 多行残留', () => {
  it('读出取最新一行（updated_at 优先），不按数组顺序取第一行', async () => {
    const storage = new InMemoryStorage();
    await storage.putMemory(growthRow({ content: cfg('classic'), updated_at: NOW - 10_000, version: 5 }));
    await storage.putMemory(growthRow({ content: cfg('glance-v2'), updated_at: NOW, version: 2 }));
    const mems = await storage.listMemories({});
    expect(growthConfigFromLedger(mems).echo.echo_style).toBe('glance-v2');
    expect(findGrowthMemory(mems)!.version).toBe(2);
  });

  it('保存一次清掉所有现行行，只留一行；历史行不动；版本=最新行+1', async () => {
    const storage = new InMemoryStorage();
    await storage.putMemory(growthRow({ mem_id: 'growth_old', content: cfg('classic'), updated_at: NOW - 20_000, version: 5 }));
    await storage.putMemory(growthRow({ mem_id: 'growth_new', content: cfg('glance-v2'), updated_at: NOW - 1_000, version: 2 }));
    await storage.putMemory(growthRow({
      mem_id: 'growth_hist', content: `growth:v1:history:01ABC`, updated_at: NOW - 30_000, version: 1,
    }));
    const saved = await saveGrowthConfigToLedger(storage, base, {
      requestId: 'req_dedup', form: 'desktop',
    });
    const mems = await storage.listMemories({});
    const primaries = mems.filter((m) => m.content.startsWith('growth:v1:') && !m.content.startsWith('growth:v1:history:'));
    expect(primaries).toHaveLength(1);
    expect(primaries[0].mem_id).toBe(saved.mem_id);
    expect(saved.version).toBe(3);
    expect(mems.some((m) => m.mem_id === 'growth_hist')).toBe(true);
    expect((await storage.queryAudit({ action: 'param_save' })).length).toBe(1);
  });
});
