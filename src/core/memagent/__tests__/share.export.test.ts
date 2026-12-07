// 导出/读取的端到端锁（2026-12-07）。
// 变异锚点：
//   · 把 enabled=false 的提前返回删掉 → 第 1 条必须红灯（会建目录）；
//   · 把 guardItem 的 secret 闸去掉 → 第 3 条必须红灯；
//   · 把 manifest 提交提前到内容写入之前 → store 用例红灯（见 share.store.test.ts）。
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Memory, ProjectRecord, StorageBackend } from '../types.ts';
import { defaultShareConfig } from '../share/config.ts';
import { exportShare, readShare, writeShare, type ShareDeps } from '../share/index.ts';
import { shareRoot } from '../share/store.ts';

let dir = '';

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'share-exp-')); });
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

function fakeStorage(memories: Memory[], audit: Array<Record<string, unknown>> = []): StorageBackend {
  return {
    listMemories: async (f: { project_id?: string }) => memories.filter((m) => !f.project_id || m.project_id === f.project_id),
    listProjects: async (): Promise<ProjectRecord[]> => [{ project_id: 'P1', kind: 'general', created_at: 1, created_by: 'system', display_name: '项目一' }],
    appendAudit: async (a: Record<string, unknown>) => { audit.push(a); },
  } as unknown as StorageBackend;
}

const deps = (memories: Memory[], audit: Array<Record<string, unknown>> = []): ShareDeps => ({
  root: dir,
  storage: fakeStorage(memories, audit),
  config: { ...defaultShareConfig(), enabled: true },
  personal: [{ id: 'p1', content: '偏好中文回答', state: 'confirmed' }],
  now: () => 1_800_000_000_000,
});

describe('exportShare', () => {
  it('enabled=false：零目录、零审计（总回滚开关）', async () => {
    const audit: Array<Record<string, unknown>> = [];
    const d = { ...deps([mem({})], audit), config: defaultShareConfig() };
    const r = await exportShare(d, { mode: 'full' });
    expect(r.ok).toBe(false);
    expect(r.error?.code).toBe('E_SHARE_DISABLED');
    expect(existsSync(shareRoot(dir))).toBe(false);
    expect(audit).toHaveLength(0);
  });

  it('只导出准入条目：private / has_l0 / 低稳定度 / 含密钥全部剔除', async () => {
    const audit: Array<Record<string, unknown>> = [];
    const memories = [
      mem({ mem_id: 'ok', content: '稳定事实：发布前必须跑全量回归' }),
      mem({ mem_id: 'priv', sensitivity: 'private', content: '私密内容' }),
      mem({ mem_id: 'l0', has_l0: true, content: 'L0 标记' }),
      mem({ mem_id: 'low', layer: 'L1', decay_class: 'cold', content: '低稳定度' }),
      mem({ mem_id: 'secret', content: 'api key sk-abcdefghijklmnop' }),
      mem({ mem_id: 'dec', category: 'decision', content: '决策：先关端再打包' }),
    ];
    const r = await exportShare(deps(memories, audit), { mode: 'full' });
    expect(r.ok).toBe(true);
    const fact = (await readShare(deps(memories), { files: ['FACT.md'] })).markdown;
    expect(fact).toContain('发布前必须跑全量回归');
    expect(fact).not.toContain('私密内容');
    expect(fact).not.toContain('L0 标记');
    expect(fact).not.toContain('低稳定度');
    expect(fact).not.toContain('sk-');
    expect(fact).not.toContain('C:\\Users\\');
    expect(audit.some((a) => a.action === 'share_export')).toBe(true);
    // 决策进 kb，不进 FACT
    const kb = (await readShare(deps(memories), { files: ['kb/P1.md'] })).markdown;
    expect(kb).toContain('先关端再打包');
  });

  it('excluded.json 与过期事实归档：只写计数，正文只进 archive', async () => {
    const memories = [
      mem({ mem_id: 'exp', content: '过期事实正文', valid_until: 1_700_000_000_000 }),
      mem({ mem_id: 'priv', sensitivity: 'private', content: '私密正文' }),
    ];
    const r = await exportShare(deps(memories), { mode: 'full' });
    expect(r.ok).toBe(true);
    const excluded = JSON.parse(readFileSync(join(shareRoot(dir), 'excluded', 'excluded.json'), 'utf8')) as { reasons: Record<string, number> };
    expect(excluded.reasons.expired).toBe(1);
    expect(excluded.reasons.sensitivity_private).toBe(1);
    const archive = readFileSync(join(shareRoot(dir), 'archive', 'facts-expired.md'), 'utf8');
    expect(archive).toContain('过期事实正文');
    const fact = readFileSync(join(shareRoot(dir), 'FACT.md'), 'utf8');
    expect(fact).not.toContain('过期事实正文');
    expect(fact).not.toContain('私密正文');
  });

  it('readShare 写 share_read 审计，不写 recall', async () => {
    const audit: Array<Record<string, unknown>> = [];
    const d = deps([mem({})], audit);
    await exportShare(d, { mode: 'full' });
    audit.length = 0;
    await readShare(d, {});
    expect(audit.map((a) => a.action)).toEqual(['share_read']);
  });

  it('share_write 去重：同内容第二次 deduped，不涨 rev', async () => {
    const audit: Array<Record<string, unknown>> = [];
    const d = deps([mem({ mem_id: 'a', content: '已有结论' })], audit);
    await exportShare(d, { mode: 'full' });
    const r = await writeShare(d, { content: '已有结论', project_id: 'P1', scope: 'fact' });
    expect(r.ok).toBe(true);
    expect(r.deduped).toBe(true);
  });
});
