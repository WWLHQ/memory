import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { DedupCard } from '../DedupCard.tsx';
import { DEDUP_THRESHOLDS } from '../../../core/memagent/layerRules.ts';
import type { DedupResult } from '../types.ts';

const make = (over: Partial<DedupResult> = {}): DedupResult => ({
  score: 0.86,
  threshold: DEDUP_THRESHOLDS.L1,
  layer: 'L1',
  is_duplicate: true,
  ...over,
});

describe('DedupCard（批次25 P0-3 诚实化）', () => {
  it('只画一条真实词面分，不再画五条假刻度', () => {
    render(<DedupCard result={make({})} />);
    expect(screen.getAllByTestId('dedup-bar')).toHaveLength(1);
    expect(screen.getByTestId('dedup-score')).toHaveTextContent('0.86');
    expect((screen.getByTestId('dedup-bar').querySelector('i') as HTMLElement).style.width).toBe('86%');
  });

  it('不出现 semantic/keyword/entity/structure/llm_judge 这些没实算过的维度名', () => {
    render(<DedupCard result={make({})} />);
    for (const dim of ['semantic', 'keyword', 'entity', 'structure', 'llm_judge']) {
      expect(screen.queryByText(new RegExp(dim))).not.toBeInTheDocument();
    }
  });

  it('命中 → hit 高亮 + 说明是预览而非入库判定', () => {
    render(<DedupCard result={make({ is_duplicate: true })} />);
    expect(screen.getByTestId('dedup-card').className).toContain('hit');
    expect(screen.getByTestId('dedup-verdict')).toHaveTextContent('词面 0.86 / 阈值 0.70');
    expect(screen.getByTestId('dedup-verdict')).toHaveTextContent('预览提示可能重复');
  });

  it('未命中 → 不高亮', () => {
    render(<DedupCard result={make({ is_duplicate: false, score: 0.2 })} />);
    expect(screen.getByTestId('dedup-card').className).toBe('card');
    expect(screen.getByTestId('dedup-verdict')).toHaveTextContent('预览未见重复');
  });

  it('说明当前分是本地词面预览、提交时由内核判重', () => {
    render(<DedupCard result={make({})} />);
    expect(screen.getByTestId('dedup-note')).toHaveTextContent('内核');
    expect(screen.getByTestId('dedup-note')).toHaveTextContent('本地词面预览');
    expect(screen.getByTestId('dedup-note')).not.toHaveTextContent('四维');
  });

  it('命中既有记忆 → 展示跳转链接', () => {
    render(<DedupCard result={make({ matched: { id: 'mem_001', content: 'x' } })} />);
    expect(screen.getByTestId('matched-link')).toHaveAttribute('href', '/memory.html?memory_id=mem_001');
  });

  it('不再提供点了不生效的「合并/覆盖/保留」三模式按钮', () => {
    render(<DedupCard result={make({})} />);
    for (const id of ['op-merge', 'op-overwrite', 'op-keep']) {
      expect(screen.queryByTestId(id)).not.toBeInTheDocument();
    }
  });

  it('修复轮：空内容 → 诚实空态（不画 0.00 预览分冒充「查过无重复」，note 不写阈值结论）', () => {
    render(<DedupCard result={make({ is_duplicate: false, score: 0 })} hasContent={false} />);
    expect(screen.getByTestId('dedup-empty')).toHaveTextContent('输入内容后按当前候选实算词面相似度');
    expect(screen.queryByTestId('dedup-score')).not.toBeInTheDocument();
    expect(screen.queryByTestId('dedup-bar')).not.toBeInTheDocument();
    expect(screen.queryByTestId('dedup-verdict')).not.toBeInTheDocument();
    expect(screen.getByTestId('dedup-card').className).toBe('card');
    expect(screen.getByTestId('dedup-note').textContent).not.toContain('低于阈值');
    expect(screen.getByTestId('dedup-note')).toHaveTextContent('本地词面预览');
  });
});
