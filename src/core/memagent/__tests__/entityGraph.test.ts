// S5-H12（2026-12-08）：实体图 —— 抽取、memory_links 维护、1 跳扩展与独立开关。
// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createMemAgent } from '../agent.ts';
import { extractEntities, MEMORY_ENTITY_MAX } from '../entityGraph.ts';
import { FakeLlmProvider } from '../llm.ts';
import { SqliteStorage } from '../sqliteStorage.ts';
import { JsVectorBackend } from '../vector.ts';
import type { Memory } from '../types.ts';

const ACCOUNT = { user_id: 'u1', team_id: 't1', enterprise_id: 'e1' };

function mem(overrides: Partial<Memory> & Pick<Memory, 'mem_id' | 'content'>): Memory {
  return {
    project_id: 'P1', enterprise_id: 'e1', team_id: 't1',
    category: 'fact', layer: 'L3', decay_class: 'hot', pinned: false, locked: false,
    version: 1, created_at: 100, ...overrides,
  };
}

describe('S5-H12 extractEntities', () => {
  it('标签 / L6 关键词 / 拉丁词 / 蒸馏层中文二元组都进，统一小写并去重', () => {
    const entities = extractEntities({
      tags: ['Docker', 'deploy', 'docker'],
      content: 'Use Docker Compose to deploy the gateway service',
      content_l4: '网关重试风暴的根因是连接池耗尽',
      content_l6: JSON.stringify({ keywords: ['Gateway', 'retry storm'] }),
    });
    expect(entities).toContain('docker');
    expect(entities).toContain('gateway');
    expect(entities).toContain('retry storm');
    expect(entities).toContain('网关');
    expect(entities.filter((e) => e === 'docker')).toHaveLength(1);
    expect(entities.length).toBeLessThanOrEqual(MEMORY_ENTITY_MAX);
  });

  it('坏 L6 JSON / 空内容不抛错，返回空或少量实体', () => {
    expect(extractEntities({ tags: [], content: 'a', content_l6: '{bad-json' })).toEqual([]);
  });
});

describe('S5-H12 memory_links 与图扩展', () => {
  let dbPath: string;
  let storage: SqliteStorage;

  beforeEach(() => {
    dbPath = join(tmpdir(), `memagent-links-${randomUUID()}.db`);
    storage = new SqliteStorage(dbPath);
  });

  afterEach(() => {
    storage.close();
    try { rmSync(dbPath, { force: true }); } catch { /* Windows 句柄占用时留给系统清理 */ }
  });

  it('同项目共享实体才成边；删除记忆同步删边', async () => {
    await storage.putMemory(mem({ mem_id: 'm1', content: 'gateway retry', tags: ['net', 'gateway'] }));
    await storage.putMemory(mem({ mem_id: 'm2', content: 'other', tags: ['NET'] }));
    await storage.putMemory(mem({ mem_id: 'm3', content: 'other project', project_id: 'P2', tags: ['net'] }));

    const links = await storage.memoryLinks.neighbors('P1', ['m1'], 5);
    expect(links.map((l) => l.mem_id)).toEqual(['m2']);
    expect(links[0].via).toBe('net');

    await storage.deleteMemory('m2');
    expect(await storage.memoryLinks.neighbors('P1', ['m1'], 5)).toEqual([]);
  });

  it('agent：显式 graph_expand=true 时补 1 跳邻居并标注来源；默认关不补', async () => {
    const ma = createMemAgent({
      form: 'desktop', account: ACCOUNT, llm: new FakeLlmProvider(), vector: new JsVectorBackend(), storage,
    });
    const parent = await ma._seedMemory({ content: 'gateway retry storm 复盘', category: 'fact', project_id: 'P1', layer: 'L3' });
    const neighbor = await ma._seedMemory({ content: 'connection pool sizing note', category: 'fact', project_id: 'P1', layer: 'L3' });
    await storage.putMemory({ ...parent, tags: ['gateway'] });
    await storage.putMemory({ ...neighbor, tags: ['gateway'] });

    const off = await ma.recall({ project_id: 'P1', query: 'gateway', top_k: 1 });
    expect(off.hits.every((h) => h.graph_expanded_from === undefined)).toBe(true);
    expect(off.graph_expansion).toBeUndefined();

    const on = await ma.recall({ project_id: 'P1', query: 'gateway', top_k: 1, graph_expand: true });
    expect(on.graph_expansion).toMatchObject({ expanded: 1, ids: [neighbor.mem_id], via: ['gateway'] });
    const expanded = on.hits.find((h) => h.mem_id === neighbor.mem_id);
    expect(expanded?.graph_expanded_from).toBe(parent.mem_id);
    expect(expanded?.graph_via).toBe('gateway');
    expect(expanded!.score).toBeLessThan(on.hits[0].score);
    const audit = (await storage.queryAudit({ action: 'recall' })).at(-1);
    expect(audit?.detail).toMatchObject({ graph_expand: { expanded: 1 } });
  });
});
