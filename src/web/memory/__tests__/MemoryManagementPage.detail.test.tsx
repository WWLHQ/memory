// 记忆库详情：缺字段不补默认值；标签/精炼/锁定真实展示；详情动作走内核。
import { beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryManagementPage } from '../MemoryManagementPage.tsx';
import { getStorage } from '../coreMemoryOps.ts';
import type { Memory } from '../../../core/memagent/types.ts';

const NOW = Date.now();

function mem(over: Partial<Memory> & Pick<Memory, 'mem_id' | 'content'>): Memory {
  return {
    project_id: 'P1',
    enterprise_id: 'e_demo',
    team_id: 't_demo',
    category: 'fact',
    layer: 'L2',
    decay_class: 'hot',
    pinned: false,
    locked: false,
    version: 1,
    created_at: NOW,
    updated_at: NOW,
    importance: 0.8,
    confidence: 0.9,
    access_count: 3,
    reinforce_count: 1,
    half_life_days: 30,
    tags: ['test'],
    ...over,
  } as Memory;
}

beforeEach(async () => {
  window.history.replaceState(null, '', '/');
  const storage = getStorage();
  for (const m of await storage.listMemories({})) {
    await storage.deleteMemory(m.mem_id);
  }
});

async function openDetail(id: string) {
  render(<MemoryManagementPage />);
  const row = await waitFor(() => screen.getByTestId(`memory-row-${id}`));
  fireEvent.click(row);
  return waitFor(() => screen.getByTestId('mm-inspector'));
}

describe('MemoryManagementPage 详情真实字段', () => {
  it('缺 importance/confidence/access/halfLife/tags/updated_at → 显示未记录，不补默认值', async () => {
    const storage = getStorage();
    await storage.putMemory(mem({
      mem_id: 'detail_missing',
      content: '缺字段的历史记忆',
      importance: undefined,
      confidence: undefined,
      access_count: undefined,
      reinforce_count: undefined,
      half_life_days: undefined,
      updated_at: undefined,
      tags: undefined,
    }));

    const inspector = await openDetail('detail_missing');
    const box = within(inspector);
    expect(box.getByTestId('mm-detail-content').textContent).toContain('缺字段的历史记忆');
    expect(box.getByTestId('mm-detail-tags').textContent).toContain('未记录');
    const facts = inspector.querySelector('.mm-ins-facts')?.textContent ?? '';
    expect(facts).toContain('半衰期未记录');
    expect(facts).toContain('访问 / 强化未记录 / 未记录');
    const meta = inspector.querySelector('.mm-ins-meta')?.textContent ?? '';
    expect(meta).toContain('置信度未记录');
    expect(box.queryByText('0.50')).toBeNull();
  });

  it('展示标签/精炼/锁定；置顶与锁定走真实内核', async () => {
    const storage = getStorage();
    await storage.putMemory(mem({
      mem_id: 'detail_ops',
      content: '详情动作验证',
      tags: ['redis', '生产'],
      refined_by: 'llm',
    }));

    const inspector = await openDetail('detail_ops');
    const box = within(inspector);
    expect(box.getByTestId('mm-detail-tags').textContent).toContain('redis');
    const meta = inspector.querySelector('.mm-ins-meta')?.textContent ?? '';
    expect(meta).toContain('精炼LLM');
    expect(meta).toContain('锁定未锁定');

    fireEvent.click(box.getByTestId('mm-pin-btn'));
    await waitFor(() => expect(screen.getByTestId('mm-pin-btn').textContent).toContain('取消置顶'));
    expect((await storage.getMemory('detail_ops'))?.pinned).toBe(true);

    fireEvent.click(screen.getByTestId('mm-lock-btn'));
    await waitFor(() => expect(screen.getByTestId('mm-lock-btn').textContent).toContain('解锁'));
    expect((await storage.getMemory('detail_ops'))?.locked).toBe(true);
  });
});
