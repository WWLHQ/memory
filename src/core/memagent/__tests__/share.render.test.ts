// 渲染确定性与降级（2026-12-07）。
// 变异锚点：把排序改成 created_at 单键 → 确定性用例红灯；statsOnly 分支删掉 → 降级用例红灯。
import { describe, expect, it } from 'vitest';
import type { RenderInput } from '../share/render.ts';
import { renderBootstrapMd, renderFactMd, renderProjectsMd, renderUserMd } from '../share/render.ts';

const input = (): RenderInput => ({
  rev: 7,
  generatedAt: 1_800_000_000_000,
  facts: [
    { mem_id: 'm2', project_id: 'P2', text: '第二条', observed_at: 2, source: 'local', confidence: 0.8 },
    { mem_id: 'm1', project_id: 'P1', text: '第一条', observed_at: 1, source: 'local', confidence: 0.5 },
  ],
  projects: [{ project_id: 'P1', name: '项目一', description: '', memory_count: 1, decision_count: 0, pinned_count: 0, last_activity: 1 }],
  prefs: [{ id: 'p', topic: 'style', text: '中文回答' }],
  episodes: [],
  kb: new Map(),
  tools: [],
  excluded: { l0: 2 },
});

describe('render', () => {
  it('同输入必得同字节（确定性）', () => {
    expect(renderFactMd(input())).toBe(renderFactMd(input()));
    expect(renderProjectsMd(input())).toBe(renderProjectsMd(input()));
    expect(renderUserMd(input())).toBe(renderUserMd(input()));
  });

  it('BOOTSTRAP 不写用户绝对路径（只写「本文件所在目录」）', () => {
    const md = renderBootstrapMd(7);
    expect(md).not.toMatch(/[A-Za-z]:\\/);
    expect(md).toContain('本文件所在目录即共享根');
  });

  it('stats-only 只写条目数，不写正文', () => {
    const md = renderFactMd({ ...input(), statsOnly: new Set(['FACT.md']) });
    expect(md).toContain('已降级为统计视图');
    expect(md).not.toContain('第一条');
  });
});
