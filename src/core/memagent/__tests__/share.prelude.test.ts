// 二期 S7 通道④：共享摘要召回前注入的锁。
// 变异锚点：
//   · 去掉 enabled 判断 → 「禁用后不再注入」必须红灯；
//   · 去掉 manifest 提交点判断 → 「未导出不注入」必须红灯；
//   · 把 appendSharePrelude 改成覆盖 prelude → 追加用例必须红灯。
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Memory, ProjectRecord, StorageBackend } from '../types.ts';
import { defaultShareConfig, saveShareConfig } from '../share/config.ts';
import { exportShare, type ShareDeps } from '../share/index.ts';
import { readSharePrelude, renderSharePrelude, SHARE_PRELUDE_MAX_CHARS } from '../share/prelude.ts';
import { appendSharePrelude, MAX_PRELUDE_CHARS } from '../recallPrelude.ts';

let dir = '';

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'share-prelude-')); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

const mem = (over: Partial<Memory>): Memory => ({
  mem_id: `m_${Math.random().toString(36).slice(2)}`,
  project_id: 'P1',
  enterprise_id: 'e1',
  team_id: 't1',
  category: 'fact',
  layer: 'L3',
  content: '默认内容',
  decay_class: 'warm',
  pinned: false,
  locked: false,
  version: 1,
  created_at: 1_700_000_000_000,
  ...over,
});

function deps(memories: Memory[]): ShareDeps {
  const storage = {
    listMemories: async () => memories,
    listProjects: async (): Promise<ProjectRecord[]> => [
      { project_id: 'P1', kind: 'general', created_at: 1, created_by: 'system', display_name: '项目一' },
    ],
    appendAudit: async () => {},
  } as unknown as StorageBackend;
  return {
    root: dir,
    storage,
    config: { ...defaultShareConfig(), enabled: true },
    personal: [],
    now: () => 1_800_000_000_000,
  };
}

async function exported(): Promise<void> {
  const r = await exportShare(deps([
    mem({ mem_id: 'f1', content: '发布前必须跑全量回归' }),
    mem({ mem_id: 'd1', category: 'decision', content: '决策：先关端再打包' }),
  ]), { mode: 'full' });
  expect(r.ok).toBe(true);
  saveShareConfig(dir, { ...defaultShareConfig(), enabled: true });
}

describe('renderSharePrelude', () => {
  it('空数据返回 null，不注入空块', () => {
    expect(renderSharePrelude({ rev: 1, facts: [], projects: [] })).toBeNull();
  });

  it('同输入同字节，含 rev / 项目计数 / 事实正文，且不超预算', () => {
    const input = {
      rev: 7,
      facts: [{ mem_id: 'f1', project_id: 'P1', text: '事实A', observed_at: 1, source: 's', confidence: 0.9 }],
      projects: [{
        project_id: 'P1', name: '项目一', description: '', memory_count: 3, decision_count: 1,
        pinned_count: 0, last_activity: 1,
      }],
    };
    const a = renderSharePrelude(input);
    const b = renderSharePrelude(input);
    expect(a).toBe(b);
    expect(a).toContain('rev 7');
    expect(a).toContain('项目一：3 条记忆 / 1 条决策');
    expect(a).toContain('事实A');
    expect(a).toContain('share_write');
    expect((a ?? '').length).toBeLessThanOrEqual(SHARE_PRELUDE_MAX_CHARS);
  });

  it('超长事实被压成一行并截断', () => {
    const text = renderSharePrelude({
      rev: 1,
      facts: [{
        mem_id: 'f', project_id: 'P1', text: `多行\n${'字'.repeat(500)}`, observed_at: 1,
        source: 's', confidence: 1,
      }],
      projects: [],
    });
    expect(text).not.toContain('\n字');
    expect(text?.split('\n').length).toBeLessThan(6);
  });
});

describe('readSharePrelude', () => {
  it('未启用共享：即使有投影也不注入', async () => {
    await exported();
    saveShareConfig(dir, { ...defaultShareConfig(), enabled: false });
    expect(readSharePrelude(dir)).toBeNull();
  });

  it('未导出（无 manifest）：不注入', () => {
    saveShareConfig(dir, { ...defaultShareConfig(), enabled: true });
    expect(readSharePrelude(dir)).toBeNull();
  });

  it('已导出：读到事实与项目，且不含绝对路径', async () => {
    await exported();
    const text = readSharePrelude(dir);
    expect(text).toContain('跨 Agent 共享记忆');
    expect(text).toContain('发布前必须跑全量回归');
    expect(text).toContain('项目一');
    expect(text).not.toContain(dir);
    expect(text).not.toContain('C:\\Users\\');
  });

  it('structured 损坏：fail-open 跳过坏文件，不抛', async () => {
    await exported();
    const p = join(dir, 'exports', 'agent-memory-share', 'structured', 'facts.json');
    writeFileSync(p, '{bad json', 'utf8');
    const text = readSharePrelude(dir);
    expect(text).toContain('跨 Agent 共享记忆');
    expect(text).not.toContain('发布前必须跑全量回归');
  });
});

describe('appendSharePrelude', () => {
  it('把共享摘要追加到召回块之后，不覆盖', () => {
    const out = appendSharePrelude('[RECALL_PRELUDE_V1]\nA\n[/RECALL_PRELUDE_V1]', '【共享】B');
    expect(out).toContain('A');
    expect(out?.endsWith('【共享】B')).toBe(true);
  });

  it('无共享摘要时原样返回；总长不超上限', () => {
    expect(appendSharePrelude('X', null)).toBe('X');
    const out = appendSharePrelude('A'.repeat(5900), 'B'.repeat(500));
    expect(out?.length).toBeLessThanOrEqual(MAX_PRELUDE_CHARS);
  });

  it('预算不足时不硬塞半截', () => {
    const out = appendSharePrelude('A'.repeat(MAX_PRELUDE_CHARS - 10), 'B'.repeat(300));
    expect(out).toBe('A'.repeat(MAX_PRELUDE_CHARS - 10));
  });
});
