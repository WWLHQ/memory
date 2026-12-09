import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { LifecyclePage } from '../LifecyclePage.tsx';
import { resetKernelForTests } from '../../kernel.ts';
import { seedLifecycleLedger } from './fixtures.ts';

describe('LifecyclePage 集成（T5）', () => {
  beforeEach(async () => {
    resetKernelForTests();
    await seedLifecycleLedger();
  });

  it('渲染列表 + 选中联动卡片/调参面板', async () => {
    render(<LifecyclePage />);
    expect(screen.getByTestId('lifecycle-page')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('lifecycle-table')).toBeInTheDocument());
    expect(screen.getByTestId('status-card')).toBeInTheDocument();
    expect(screen.getByTestId('param-panel')).toBeInTheDocument();
    // 真实账本 7 条（默认每页 5 → 切 20/页 全量可见）
    fireEvent.change(screen.getByTestId('filter-pagesize'), { target: { value: '20' } });
    await waitFor(() => expect(screen.getAllByTestId(/^lrow-mem_/)).toHaveLength(7));
  });

  it('点击行切换选中', async () => {
    render(<LifecyclePage />);
    await waitFor(() => expect(screen.getByTestId('lrow-mem_011')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('lrow-mem_011'));
    expect(screen.getByTestId('status-card')).toHaveTextContent('mem_011');
  });

  it('单选迁移：active→hibernating 生效 + toast（经内核 migrate）', async () => {
    render(<LifecyclePage />);
    // 默认选中 mem_001（active）
    await waitFor(() => expect(screen.getByTestId('mig-hibernating')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('mig-hibernating'));
    await waitFor(() => expect(screen.getByTestId('toast')).toHaveTextContent('已迁移 mem_001 → 降温'));
    expect(screen.getByTestId('status-chip')).toHaveTextContent('hibernating');
  });

  it('锁定记忆调参被拒（G4）', async () => {
    render(<LifecyclePage />);
    await waitFor(() => expect(screen.getByTestId('lifecycle-table')).toBeInTheDocument());
    fireEvent.change(screen.getByTestId('filter-pagesize'), { target: { value: '20' } });
    await waitFor(() => expect(screen.getByTestId('lrow-mem_016')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('lrow-mem_016')); // locked dormant
    expect(screen.getByTestId('param-panel').className).toContain('locked');
    // 滑杆禁用
    expect((screen.getByTestId('sl-confidence') as HTMLInputElement).disabled).toBe(true);
  });

  it('批量迁移：勾选 stale→archived 生效（锁定/已目标态内核跳过）', async () => {
    render(<LifecyclePage />);
    // 勾选 mem_015（冷态可→archived）与 mem_016（locked 内核拒绝）
    await waitFor(() => expect(screen.getByTestId('lifecycle-table')).toBeInTheDocument());
    fireEvent.change(screen.getByTestId('filter-pagesize'), { target: { value: '20' } });
    await waitFor(() => expect(screen.getByTestId('chk-mem_015')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('chk-mem_015'));
    fireEvent.click(screen.getByTestId('chk-mem_016'));
    const target = screen.getByTestId('batch-target');
    fireEvent.change(target, { target: { value: 'archived' } });
    fireEvent.click(screen.getByTestId('batch-run'));
    await waitFor(() => expect(screen.getByTestId('toast')).toHaveTextContent('批量迁移 1 条 → 归档'));
  });
  it('概览/治理/明细/衰减四个面板互斥显示', async () => {
    render(<LifecyclePage />);
    await waitFor(() => expect(screen.getByTestId('lifecycle-table')).toBeInTheDocument());
    expect(screen.getByTestId('lifecycle-overview')).not.toHaveAttribute('hidden');
    expect(screen.getByTestId('lifecycle-memory-panel')).toHaveAttribute('hidden');

    fireEvent.click(screen.getByTestId('lifecycle-tab-memory'));
    expect(screen.getByTestId('lifecycle-overview')).toHaveAttribute('hidden');
    expect(screen.getByTestId('lifecycle-memory-panel')).not.toHaveAttribute('hidden');
    expect(screen.getByTestId('lifecycle-filter-all')).toHaveTextContent('全部');

    fireEvent.click(screen.getByTestId('lifecycle-tab-decay'));
    expect(screen.getByTestId('lifecycle-decay')).not.toHaveAttribute('hidden');
    expect(screen.getByTestId('decay-thresholds')).toHaveTextContent('90');
    expect(screen.getByTestId('decay-freshness-note')).toHaveTextContent('每过一个半衰期就减半');
    expect(screen.getByTestId('decay-freshness-note')).toHaveTextContent('不会改动记忆内容');
  });

  it('筛选/搜索只作用于真实记录', async () => {
    render(<LifecyclePage />);
    await waitFor(() => expect(screen.getByTestId('lifecycle-table')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('lifecycle-tab-memory'));
    fireEvent.click(screen.getByTestId('lifecycle-filter-active'));
    expect(screen.getByTestId('lifecycle-table').textContent).not.toContain('mem_011');
    expect(screen.getByTestId('lifecycle-table').textContent).toContain('mem_001');

    fireEvent.click(screen.getByTestId('lifecycle-filter-all'));
    fireEvent.change(screen.getByTestId('lifecycle-search'), { target: { value: 'mem_011' } });
    expect(screen.getByTestId('lifecycle-table').textContent).toContain('mem_011');
    expect(screen.getByTestId('lifecycle-table').textContent).not.toContain('mem_001');
  });

  it('读取失败 → 错误态，不伪装空账本', async () => {
    const mod = await import('../coreLifecycle.ts');
    vi.spyOn(mod, 'coreListLifecycle').mockRejectedValueOnce(new Error('内核不可达'));
    render(<LifecyclePage />);
    await waitFor(() => expect(screen.getByTestId('lifecycle-error')).toBeInTheDocument());
    expect(screen.getByTestId('lifecycle-error')).toHaveTextContent('内核不可达');
    expect(screen.queryByTestId('lifecycle-empty')).toBeNull();
    expect(screen.getByTestId('lifecycle-page')).toHaveTextContent('账本读取失败');
  });

  it('缺失字段显示未记录，不用 0.5/0 冒充真实值', async () => {
    render(<LifecyclePage />);
    await waitFor(() => expect(screen.getByTestId('status-card')).toBeInTheDocument());
    expect(screen.getByTestId('status-card')).toHaveTextContent('半衰期未记录');
    expect(screen.getByTestId('status-card')).toHaveTextContent('重要度未记录');
    expect(screen.getByTestId('status-card')).toHaveTextContent('访问未记录');
  });

  it('切换选中项后回执按记忆分别保存', async () => {
    render(<LifecyclePage />);
    await waitFor(() => expect(screen.getByTestId('mig-hibernating')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('mig-hibernating'));
    await waitFor(() => expect(screen.getByTestId('receipt')).toHaveTextContent('req_'));
    fireEvent.change(screen.getByTestId('filter-pagesize'), { target: { value: '20' } });
    await waitFor(() => expect(screen.getByTestId('lrow-mem_011')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('lrow-mem_011'));
    expect(screen.getByTestId('receipt')).toHaveTextContent('尚无回执');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('request_id 只由内核回填：操作前不展示客户端合成 id（批次48 A20）', async () => {
    render(<LifecyclePage />);
    await waitFor(() => expect(screen.getByTestId('lifecycle-table')).toBeInTheDocument());
    // 未操作前没有任何预生成 request_id（旧实现是客户端 newRequestId('req_lc') 假 id）
    expect(screen.queryByText(/req_[0-9A-Z]/)).toBeNull();
    expect(screen.getByTestId('lifecycle-page')).toHaveTextContent('回执 尚无');

    fireEvent.click(screen.getByTestId('mig-hibernating'));
    await waitFor(() => expect(screen.getAllByText(/req_[0-9A-Z]/).length).toBeGreaterThanOrEqual(1));
  });

  it('批量 0 条改动：内核 ok 但实际跳过 → 显示「未生效」，不报成功', async () => {
    const mod = await import('../coreLifecycle.ts');
    vi.spyOn(mod, 'coreLifeOp').mockResolvedValue({
      ok: true, affected: [], audit: 'lifecycle_change', request_id: 'req_skip_001', message: '',
    });
    render(<LifecyclePage />);
    await waitFor(() => expect(screen.getByTestId('lifecycle-table')).toBeInTheDocument());
    fireEvent.change(screen.getByTestId('filter-pagesize'), { target: { value: '20' } });
    await waitFor(() => expect(screen.getByTestId('chk-mem_015')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('chk-mem_015'));
    fireEvent.click(screen.getByTestId('batch-run'));
    await waitFor(() => expect(screen.getByTestId('toast')).toHaveTextContent('批量迁移未生效'));
    expect(screen.getByTestId('toast')).not.toHaveTextContent('批量迁移 0 条');
  });

  it('迁移失败：错误 toast 不被成功 toast 覆盖（批次48 A20）', async () => {
    const mod = await import('../coreLifecycle.ts');
    vi.spyOn(mod, 'coreLifeOp').mockResolvedValue({
      ok: false, affected: [], audit: 'lifecycle_change', request_id: '', message: '已锁定（G4）：仅可解锁',
    });
    render(<LifecyclePage />);
    await waitFor(() => expect(screen.getByTestId('mig-hibernating')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('mig-hibernating'));
    await waitFor(() => expect(screen.getByTestId('toast')).toHaveTextContent('已锁定（G4）：仅可解锁'));
    expect(screen.getByTestId('toast')).not.toHaveTextContent('已迁移');
  });

  it('跟随壳层深色主题：挂载即设置 html[data-theme="dark"]', () => {
    // 批次55：深色主题适配正向断言
    localStorage.setItem('memdesk.shell.theme.v1', 'dark');
    try {
      render(<LifecyclePage />);
      expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    } finally {
      localStorage.setItem('memdesk.shell.theme.v1', 'light');
      document.documentElement.removeAttribute('data-theme');
    }
  });
});
