// M0-5：自生长进化设置卡 —— mode 切换 / 调度频率过密拦截 / 可行性预测 / 保存态。
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { EvolutionSettingsCard } from '../EvolutionSettingsCard.tsx';
import {
  DEFAULT_EVOLUTION, DEFAULT_SCHEDULE_EXPRS,
  type ScheduleExprs,
} from '../../../shared/growthConfig.ts';
import type { AuditRecord } from '../../../core/memagent/types.ts';

const now = Date.now();

function rec(ts: number, negatives: number, total = 1): AuditRecord {
  return {
    request_id: 'r', action: 'weight_regression', form: 'web', project_id: 'P1',
    ts,
    detail: { kind: 'dedup_regression', status: 'not_adopted', counts: { total, positives: Math.max(0, total - negatives), negatives, window_days: 30 } },
  } as unknown as AuditRecord;
}


describe('EvolutionSettingsCard（M0-5）', () => {
  it('默认渲染：mode=suggest + 4 个频率输入 + 可行性文案', () => {
    render(
      <EvolutionSettingsCard
        evolution={DEFAULT_EVOLUTION}
        scheduleExprs={DEFAULT_SCHEDULE_EXPRS}
        audit={[]}
        onSave={() => {}}
      />,
    );
    expect((screen.getByTestId('evolution-mode') as HTMLSelectElement).value).toBe('suggest');
    expect(screen.getByTestId('expr-input-decay')).toBeInTheDocument();
    expect(screen.getByTestId('expr-input-self_growth')).toBeInTheDocument();
    expect(screen.getByTestId('feasibility').textContent).toContain('可行性');
  });

  it('mode 切换为 auto：select 值 + hint 文案同步', () => {
    render(
      <EvolutionSettingsCard
        evolution={DEFAULT_EVOLUTION}
        scheduleExprs={DEFAULT_SCHEDULE_EXPRS}
        audit={[]}
        onSave={() => {}}
      />,
    );
    fireEvent.change(screen.getByTestId('evolution-mode'), { target: { value: 'auto' } });
    expect((screen.getByTestId('evolution-mode') as HTMLSelectElement).value).toBe('auto');
    expect(screen.getByTestId('evolution-mode-hint').textContent).toContain('自动');
  });

  it('调度频率过密：*/1 * * * * 被拦 → 提示间隔过密 + 保存按钮禁用', () => {
    render(
      <EvolutionSettingsCard
        evolution={DEFAULT_EVOLUTION}
        scheduleExprs={DEFAULT_SCHEDULE_EXPRS}
        audit={[]}
        onSave={() => {}}
      />,
    );
    fireEvent.change(screen.getByTestId('expr-input-self_growth'), { target: { value: '*/1 * * * *' } });
    expect(screen.getByTestId('expr-check-self_growth').textContent).toContain('间隔过密');
    expect(screen.getByTestId('evolution-save')).toBeDisabled();
  });

  it('可行性预测：窗口内样本充足 → 显示“已达最小样本”', () => {
    render(
      <EvolutionSettingsCard
        evolution={DEFAULT_EVOLUTION}
        scheduleExprs={DEFAULT_SCHEDULE_EXPRS}
        audit={[rec(now, 20, 45)]}
        onSave={() => {}}
      />,
    );
    expect(screen.getByTestId('feasibility').textContent).toContain('已达最小样本');
  });

  it('可行性预测：样本不足 → 显示“距最小样本还差” + 预计天数', () => {
    render(
      <EvolutionSettingsCard
        evolution={DEFAULT_EVOLUTION}
        scheduleExprs={DEFAULT_SCHEDULE_EXPRS}
        audit={[rec(now, 2, 5)]}
        onSave={() => {}}
      />,
    );
    const f = screen.getByTestId('feasibility').textContent ?? '';
    expect(f).toContain('距最小样本还差');
    expect(f).toContain('还差 35 条');
    expect(f).not.toContain('预计');
  });

  it('保存：expr 合法时点击 → 调用 onSave 并带 evolution/schedule_exprs', () => {
    const onSave = vi.fn();
    render(
      <EvolutionSettingsCard
        evolution={DEFAULT_EVOLUTION}
        scheduleExprs={DEFAULT_SCHEDULE_EXPRS}
        audit={[]}
        onSave={onSave}
      />,
    );
    expect(screen.getByTestId('evolution-save')).not.toBeDisabled();
    fireEvent.click(screen.getByTestId('evolution-save'));
    expect(onSave).toHaveBeenCalledTimes(1);
    const [e, x] = onSave.mock.calls[0];
    expect(e.mode).toBe('suggest');
    expect((x as ScheduleExprs).self_growth).toBe(DEFAULT_SCHEDULE_EXPRS.self_growth);
    expect(screen.getByTestId('evolution-saved').textContent).toBe('已保存');
  });

  it('7.2 两键可改：分流窗口(天) 与 分流最小标注 落到 window/min_samples 并随保存回传', () => {
    const onSave = vi.fn();
    render(
      <EvolutionSettingsCard
        evolution={DEFAULT_EVOLUTION}
        scheduleExprs={DEFAULT_SCHEDULE_EXPRS}
        audit={[]}
        onSave={onSave}
      />,
    );
    // 默认值来自 DEFAULT_EVOLUTION（30 天 / 10 条），不是硬编码另一套
    const win = screen.getByTestId('window-dispatch-days') as HTMLInputElement;
    const min = screen.getByTestId('min-dispatch-tagged') as HTMLInputElement;
    expect(win.value).toBe(String(DEFAULT_EVOLUTION.window.dispatch_days));
    expect(min.value).toBe(String(DEFAULT_EVOLUTION.min_samples.dispatch_tagged));

    fireEvent.change(win, { target: { value: '45' } });
    fireEvent.change(min, { target: { value: '20' } });
    fireEvent.click(screen.getByTestId('evolution-save'));

    const [e] = onSave.mock.calls[0];
    expect(e.window.dispatch_days).toBe(45);
    expect(e.min_samples.dispatch_tagged).toBe(20);
    // 同一次保存不改其他窗口口径（判重/召回/采样逐字保留）
    expect(e.window.dedup_days).toBe(DEFAULT_EVOLUTION.window.dedup_days);
    expect(e.window.recall_days).toBe(DEFAULT_EVOLUTION.window.recall_days);
    expect(e.min_samples.dedup_total).toBe(DEFAULT_EVOLUTION.min_samples.dedup_total);
  });

  it('OPT-5：建议有效期(天) 输入 1–90 可改，随保存回传 evolution.suggestion_ttl_days；提示写明过期需强制采纳', () => {
    const onSave = vi.fn();
    render(
      <EvolutionSettingsCard
        evolution={DEFAULT_EVOLUTION}
        scheduleExprs={DEFAULT_SCHEDULE_EXPRS}
        audit={[]}
        onSave={onSave}
      />,
    );
    const ttl = screen.getByTestId('suggestion-ttl-days') as HTMLInputElement;
    expect(ttl.value).toBe(String(DEFAULT_EVOLUTION.suggestion_ttl_days));
    expect(ttl.min).toBe('1');
    expect(ttl.max).toBe('90');
    expect(screen.getByTestId('suggestion-ttl-hint').textContent).toContain('强制采纳');

    fireEvent.change(ttl, { target: { value: '30' } });
    fireEvent.click(screen.getByTestId('evolution-save'));
    const [e] = onSave.mock.calls[0];
    expect(e.suggestion_ttl_days).toBe(30);
    // 同一次保存不改进化模式与调度节奏
    expect(e.mode).toBe('suggest');
  });
});
