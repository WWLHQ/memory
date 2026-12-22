// GrowthPage 接真内核验收：动作审计真写账本 + 挂载回放 + mirror 上抛钩子存在
import { describe, expect, it, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { GrowthPage } from '../GrowthPage.tsx';
import { coreGrowthAudit, coreLoadGrowthAudit } from '../coreGrowth.ts';
import { useGrowthMirror } from '../useGrowthMirror.ts';
import { resetKernelForTests } from '../../kernel.ts';
import { auditOptimization } from '../logic.ts';
import { ShortCircuitFlow } from '../DedupCards.tsx';
import { ScheduleTimeline } from '../GrowthPanels.tsx';
import type { ScheduleItem } from '../types.ts';

async function renderLoaded() {
  const utils = render(<GrowthPage />);
  await waitFor(() => expect(screen.getByTestId('growth-page')).toBeInTheDocument());
  // 6 页签：生长效果在 gtab-2
  await waitFor(() => expect(screen.getByTestId('gtab-2')).toBeInTheDocument());
  fireEvent.click(screen.getByTestId('gtab-2'));
  await waitFor(() => expect(screen.getByTestId('manual-trigger')).toBeInTheDocument());
  return utils;
}

describe('GrowthPage × 内核审计账本', () => {
  beforeEach(() => resetKernelForTests());

  it('冷启动手动触发 → 真实回归 no-op：toast/状态显示「样本不足 · 积累样本」，不伪造 weight_tuned', async () => {
    await renderLoaded();
    fireEvent.click(screen.getByTestId('manual-trigger'));
    await waitFor(() => expect(screen.getByTestId('toast')).toHaveTextContent(/样本不足/));
    await waitFor(() => expect(screen.getByTestId('regression-status')).toHaveTextContent(/样本不足/));
    expect(screen.getByTestId('regression-status')).toHaveTextContent(/积累样本，非故障/);
    // 空账本没有样本 → 不会产生任何 weight_tuned 点，也不会手写假配置
    expect(screen.queryAllByTestId('tuned-point')).toHaveLength(0);
    const audits = await coreLoadGrowthAudit();
    expect(audits.some((e) => e.event === 'weight_tuned')).toBe(false);
  });

  it('冷启动无基线 → Δ 不显示「改善」，而是明说无基线（2026-11-14 假改善修复）', async () => {
    await renderLoaded();
    // 空账本既无 weight_tuned 也无采纳记录 → 不存在「调前」，Δ 必须为空口径
    const v = screen.getByTestId('delta-value');
    expect(v.getAttribute('data-dir')).toBe('none');
    expect(v.textContent).toContain('无基线');
    const verdict = screen.getByTestId('delta-verdict');
    expect(verdict).toHaveTextContent('无基线');
    expect(verdict).not.toHaveTextContent('改善');
  });

  it('调度停用 → schedule_changed 审计真写内核', async () => {
    await renderLoaded();
    fireEvent.click(screen.getByTestId('gtab-4'));
    fireEvent.click(screen.getByTestId('sched-check-verdict_reminder')); // 非 required 项可停
    await waitFor(async () => {
      const entries = await coreLoadGrowthAudit();
      expect(entries.some((e) => e.event === 'schedule_changed')).toBe(true);
    });
  });

  it('重挂载 → 内核账本历史回放（growth-audit 区可见中文事件名，不出原始 JSON）', async () => {
    // 先由真实链路写一条 weight_tuned（不经 UI），再验证页面回放
    const entry = auditOptimization(
      { auditName: 'weight_tuned', action: 'regress_mode_weights', key: 'regress_weights' },
      { trigger: 'manual', delta_before: 0.42 },
      true,
    );
    await coreGrowthAudit(entry, 'req_test_growth');

    const first = await renderLoaded();
    first.unmount();
    render(<GrowthPage />);
    await waitFor(() => expect(screen.getByTestId('gtab-2')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('gtab-2'));
    // 2026-11-14：整页人话 → 出中文事件名；英文事件名与 payload 原文都不许上屏
    await waitFor(() => expect(screen.getByTestId('growth-audit')).toHaveTextContent(/权重调优已采纳/));
    expect(screen.getByTestId('growth-audit').textContent).not.toContain('weight_tuned');
    expect(screen.getByTestId('growth-audit').textContent).not.toContain('delta_before');
  });

  it('useGrowthMirror 暴露上抛回调（fire-and-forget）', () => {
    expect(typeof useGrowthMirror).toBe('function');
  });
  it('平均查重耗时只认真实采样：无采样显示「—/账本未采样」，有采样才显示 ms（批次48 A12）', () => {
    const { rerender } = render(
      <ShortCircuitFlow steps={[]} stats={{ short_circuit_hits: 0, merged: 0, avg_cost_ms: 0, avg_cost_samples: 0 }} />,
    );
    const row = screen.getByTestId('stats-24h');
    expect(row).toHaveTextContent('平均查重');
    expect(row).toHaveTextContent('未采样');
    expect(row).toHaveTextContent('账本未采样');

    rerender(
      <ShortCircuitFlow steps={[]} stats={{ short_circuit_hits: 1, merged: 1, avg_cost_ms: 12.5, avg_cost_samples: 4 }} />,
    );
    expect(row).toHaveTextContent('13');
    expect(row).toHaveTextContent('4 条写入');
  });

  it('跟随壳层深色主题：挂载即设置 html[data-theme="dark"]', () => {
    // 批次55：深色主题适配正向断言
    localStorage.setItem('memdesk.shell.theme.v1', 'dark');
    try {
      render(<GrowthPage />);
      expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    } finally {
      localStorage.setItem('memdesk.shell.theme.v1', 'light');
      document.documentElement.removeAttribute('data-theme');
    }
  });

  it('概览：四收益卡 + 运行状态 + 下一步；空账本写未采样，不伪造命中率', async () => {
    render(<GrowthPage />);
    await waitFor(() => expect(screen.getByTestId('growth-gain-hit')).toBeInTheDocument());
    expect(screen.getByTestId('growth-gain-hit')).toHaveTextContent('未采样');
    expect(screen.getByTestId('growth-run-status')).toHaveTextContent('判重样本');
    expect(screen.getByTestId('growth-next-steps')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('growth-jump-dedup'));
    await waitFor(() => expect(screen.getByTestId('dedup-card')).toBeInTheDocument());
  });

  it('B-07：跳页定时器在卸载后清理，目标缺少 scrollIntoView 时不抛错', async () => {
    const target = document.createElement('div');
    target.setAttribute('data-testid', 'dedup-card');
    Object.defineProperty(target, 'scrollIntoView', { configurable: true, value: undefined });
    document.body.appendChild(target);
    const errors: unknown[] = [];
    const onError = (e: ErrorEvent) => errors.push(e.error ?? e.message);
    window.addEventListener('error', onError);
    try {
      const utils = render(<GrowthPage />);
      await waitFor(() => expect(screen.getByTestId('growth-jump-dedup')).toBeInTheDocument());
      fireEvent.click(screen.getByTestId('growth-jump-dedup'));
      utils.unmount();
      await new Promise((resolve) => setTimeout(resolve, 120));
      expect(errors).toEqual([]);
    } finally {
      window.removeEventListener('error', onError);
      target.remove();
    }
  });
});

/** 批次48 A23.4：调度时间轴三件事必须可见（宿主 / 最近 schedule_run / 下次到期），
 *  Web 端只能说明「调度由桌面端执行」，不得出现任何「已调度」状态。 */
describe('ScheduleTimeline × 调度架构与未调度标注（A23.4）', () => {
  const item = (run?: ScheduleItem['run']): ScheduleItem => ({
    key: 'self_growth', label: '自生长（权重回归）', cron: '周日 03:00', required: false, enabled: true, run,
  });

  it('无记录 → 三处如实标注「尚无运行 / 无记录」，并说明调度由桌面端执行', () => {
    render(<ScheduleTimeline schedule={[item(null)]} onToggle={() => {}} hostKind="none" />);
    expect(screen.getByTestId('sched-arch')).toHaveTextContent('调度由桌面端');
    expect(screen.getByTestId('sched-arch')).toHaveTextContent('本页不调度');
    expect(screen.getByTestId('sched-run-self_growth')).toHaveTextContent('尚无运行记录');
    expect(screen.getByTestId('sched-next-self_growth')).toHaveTextContent('无记录');
    expect(screen.getByTestId('sched-host-self_growth')).toHaveTextContent('Web 端不调度');
    expect(screen.getByTestId('schedule-timeline')).not.toHaveTextContent('已调度');
  });

  it('有真实审计 → 显示审计时间/下次到期/审计宿主，不按 cron 推算', () => {
    const ts = new Date(2026, 10, 1, 3, 0).getTime();
    const next = new Date(2026, 10, 8, 3, 0).getTime();
    render(
      <ScheduleTimeline
        schedule={[item({
          task: 'self_growth', ts, next_due_at: next, host: 'electron-main',
          status: 'ok', duration_ms: 42, error: null, result: {},
        })]}
        onToggle={() => {}}
        hostKind="none"
      />,
    );
    expect(screen.getByTestId('sched-run-self_growth')).toHaveTextContent('2026-11-01 03:00');
    expect(screen.getByTestId('sched-run-self_growth')).toHaveTextContent('42ms');
    expect(screen.getByTestId('sched-next-self_growth')).toHaveTextContent('2026-11-08 03:00');
    // 宿主取自审计真实 host，而非当前浏览器端能力
    expect(screen.getByTestId('sched-host-self_growth')).toHaveTextContent('主进程（Electron）');
    expect(screen.getByTestId('schedule-timeline')).not.toHaveTextContent('已调度');
  });
});

describe('GrowthPage 旧账本兼容', () => {
  beforeEach(() => resetKernelForTests());

  it('growth_op 条目缺 action 时不白屏（2026-12-09 startsWith 崩溃回归）', async () => {
    // 旧账本真实存在只有 event/at、没有 action 的 growth_op 条目
    await coreGrowthAudit(
      { event: 'weight_tuned', at: Date.now() } as unknown as Parameters<typeof coreGrowthAudit>[0],
      'req_no_action',
    );
    render(<GrowthPage />);
    await waitFor(() => expect(screen.getByTestId('gtab-2')).toBeInTheDocument());
    expect(screen.getByTestId('growth-page')).toBeInTheDocument();
  });
});

describe('GrowthPage 缺失时间兼容', () => {
  beforeEach(() => resetKernelForTests());

  it('旧条目缺 at 时不显示 NaN，改为「时间未记录」', async () => {
    await coreGrowthAudit(
      { event: 'weight_tuned' } as unknown as Parameters<typeof coreGrowthAudit>[0],
      'req_no_at',
    );
    render(<GrowthPage />);
    await waitFor(() => expect(screen.getByTestId('gtab-2')).toBeInTheDocument());
    const page = document.body.textContent ?? '';
    expect(page).not.toContain('NaN');
    expect(page).toContain('时间未记录');
  });
});
