// OPT-5：召回权重建议卡的有效期态 —— 未过期直采 / 过期需强制采纳（二次确认）/ TTL 缺省 14。
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { RecallWeightCard } from '../GrowthPanels.tsx';
import { DEFAULT_RECALL_WEIGHTS, type RecallWeights } from '../../../shared/growthConfig.ts';

const DAY = 24 * 3600_000;
const NOW = Date.now();

const TO: RecallWeights = { w_f: 0.38, w_i: 0.30, w_c: 0.13, w_a: 0.19 };

function suggestion(at: number) {
  return {
    at,
    requestId: 'sug_1',
    from: { ...DEFAULT_RECALL_WEIGHTS },
    to: { ...TO },
    reason: 'NDCG 提升',
    recalls: 42,
  };
}

describe('RecallWeightCard（OPT-5 建议有效期态）', () => {
  it('未过期：显示剩余天数，按钮仍是「采纳建议」，点击回传建议权重', () => {
    const onApply = vi.fn();
    render(
      <RecallWeightCard
        current={{ ...DEFAULT_RECALL_WEIGHTS }}
        suggestion={suggestion(NOW - DAY)}
        ttlDays={14}
        onApply={onApply}
      />,
    );
    const foot = screen.getByTestId('recall-weight-suggestion').textContent ?? '';
    expect(foot).toContain('有效期 14 天');
    expect(foot).toContain('剩余');
    expect(foot).not.toContain('已过期');
    expect(screen.getByTestId('recall-weight-apply')).toBeTruthy();
    expect(screen.queryByTestId('recall-weight-force-arm')).toBeNull();
    fireEvent.click(screen.getByTestId('recall-weight-apply'));
    expect(onApply).toHaveBeenCalledWith(TO);
  });

  it('已过期：显示「已过期」+ 警示文案，按钮变「需强制采纳」，须二次确认才落库', () => {
    const onApply = vi.fn();
    render(
      <RecallWeightCard
        current={{ ...DEFAULT_RECALL_WEIGHTS }}
        suggestion={suggestion(NOW - 20 * DAY)}
        ttlDays={14}
        onApply={onApply}
      />,
    );
    const foot = screen.getByTestId('recall-weight-suggestion').textContent ?? '';
    expect(foot).toContain('已过期');
    expect(screen.getByTestId('recall-weight-expired').textContent).toContain('强制');
    // 过期后直接采纳按钮消失，先武装
    expect(screen.queryByTestId('recall-weight-apply')).toBeNull();
    expect(screen.getByTestId('recall-weight-force-arm').textContent).toContain('需强制采纳');
    // 第一次点不落库
    fireEvent.click(screen.getByTestId('recall-weight-force-arm'));
    expect(onApply).not.toHaveBeenCalled();
    // 二次确认才落库；可取消
    fireEvent.click(screen.getByTestId('recall-weight-force-cancel'));
    expect(screen.queryByTestId('recall-weight-force')).toBeNull();
    fireEvent.click(screen.getByTestId('recall-weight-force-arm'));
    fireEvent.click(screen.getByTestId('recall-weight-force'));
    expect(onApply).toHaveBeenCalledTimes(1);
    expect(onApply).toHaveBeenCalledWith(TO);
  });

  it('ttlDays 缺省 → 按默认 14 天判定（15 天前的建议视为过期），不冒充「永不过期」', () => {
    render(
      <RecallWeightCard
        current={{ ...DEFAULT_RECALL_WEIGHTS }}
        suggestion={suggestion(NOW - 15 * DAY)}
        onApply={() => {}}
      />,
    );
    expect(screen.getByTestId('recall-weight-expired')).toBeTruthy();
    expect(screen.getByTestId('recall-weight-force-arm')).toBeTruthy();
  });
});
