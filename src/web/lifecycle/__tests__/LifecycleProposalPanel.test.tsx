import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { LifecycleProposalPanel } from '../LifecycleProposalPanel.tsx';
import {
  planLifecycle, loadLifecycleOutbox, approveLifecycle, type LifecyclePlan,
} from '../lifecycleOpApi.ts';

vi.mock('../lifecycleOpApi.ts', () => ({
  planLifecycle: vi.fn(),
  loadLifecycleOutbox: vi.fn(),
  approveLifecycle: vi.fn(),
  applyLifecycle: vi.fn(),
}));

const planMock = vi.mocked(planLifecycle);
const outboxMock = vi.mocked(loadLifecycleOutbox);
const approveMock = vi.mocked(approveLifecycle);
const RAW_ADMIN_ERROR = "Error invoking remote method 'lifecycle:op': Error: lifecycle_op(action=outbox) 仅管理员可用（当前令牌非 admin）";

function fakePlan(n: number): LifecyclePlan {
  return {
    action: 'plan', project_id: 'P1', dry_run: true, writes: 0, count: n,
    candidates: Array.from({ length: n }, (_, i) => ({
      proposal_id: `prop_${i + 1}`,
      mem_id: `mem_${i + 1}`,
      project_id: 'P1',
      stage: 'candidate',
      action: i === 0 ? 'trust_adjustment' : 'archive',
      risk: 'low',
      reason: `候选 ${i + 1}`,
      target_version: 1,
      target_content_hash: `hash_${i + 1}`,
      proposed_patch: i === 0 ? { confidence: 0.41 } : { decay_class: 'archived' },
      evidence_count: 0,
    })),
  };
}

describe('LifecycleProposalPanel 治理队列分页', () => {
  beforeEach(() => {
    planMock.mockResolvedValue(fakePlan(12));
    outboxMock.mockResolvedValue({
      action: 'outbox', available: true, summary: { applied: 0, rolled_back: 0, pending: 0 }, pending: [],
    });
    approveMock.mockResolvedValue({
      action: 'approve', signature_status: 'signed', proposal_id: 'prop_1', mem_id: 'mem_1',
      target_version: 1, proposed_patch: { confidence: 0.41 },
      approval: { subject: 'member', approved_at: 1, proposal_hash: 'h', signature: 's' },
      next: 'apply',
    });
  });

  it('默认每页 5 条，可翻页与切换每页条数', async () => {
    const { container } = render(<LifecycleProposalPanel />);
    await waitFor(() => expect(screen.getByTestId('lp-pagination')).toBeInTheDocument());

    const rows = () => container.querySelectorAll('tbody tr');
    expect(rows()).toHaveLength(5);
    expect(screen.getByTestId('lp-pagination')).toHaveTextContent('1–5 / 12');
    expect(screen.getByTestId('lp-pagination')).toHaveTextContent('第 1 / 3 页');

    fireEvent.click(screen.getByTestId('lp-pg-next'));
    expect(rows()).toHaveLength(5);
    expect(screen.getByTestId('lp-pagination')).toHaveTextContent('6–10 / 12');
    expect(screen.getByTestId('lp-pagination')).toHaveTextContent('第 2 / 3 页');

    fireEvent.change(screen.getByTestId('lp-pagesize'), { target: { value: '10' } });
    expect(rows()).toHaveLength(10);
    expect(screen.getByTestId('lp-pagination')).toHaveTextContent('第 1 / 2 页');

    fireEvent.change(screen.getByTestId('lp-pg-goto'), { target: { value: '2' } });
    expect(rows()).toHaveLength(2);
    expect(screen.getByTestId('lp-pagination')).toHaveTextContent('11–12 / 12');
  });

  it('队列读取被拒（未登录/会话失效）：显示人话原因，不铺英文异常、不显示「未装配」', async () => {
    outboxMock.mockRejectedValue(new Error(RAW_ADMIN_ERROR));
    render(<LifecycleProposalPanel />);
    await waitFor(() => expect(screen.getByTestId('lp-outbox-denied')).toBeInTheDocument());

    const page = document.body.textContent ?? '';
    expect(page).not.toContain('Error invoking');
    expect(page).not.toContain('未装配');
    expect(page).not.toContain('操作失败');
    // 2026-12-13 用户口径：治理统计对所有人可读，读不到只可能是没登录 —— 不再说「需管理员」
    expect(page).toContain('需登录');
    expect(page).not.toContain('只有管理员能查看');
    expect(page).toContain('读取治理队列需要登录');
    expect(page).toContain('当前账号没有这项操作的权限');
  });

  it('审批前先弹确认，取消不调用内核', async () => {
    render(<LifecycleProposalPanel />);
    await waitFor(() => expect(screen.getAllByRole('button', { name: '审批' }).length).toBeGreaterThan(0));

    fireEvent.click(screen.getAllByRole('button', { name: '审批' })[0]);
    expect(screen.getByTestId('lp-confirm')).toBeInTheDocument();
    expect(screen.getByTestId('lp-confirm')).toHaveTextContent('确认审批这条调整？');
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(screen.queryByTestId('lp-confirm')).not.toBeInTheDocument();
    expect(approveMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getAllByRole('button', { name: '审批' })[0]);
    fireEvent.click(screen.getByTestId('lp-confirm-yes'));
    await waitFor(() => expect(approveMock).toHaveBeenCalledTimes(1));
  });

  it('界面不铺英文代号与原始小数', async () => {
    render(<LifecycleProposalPanel />);
    await waitFor(() => expect(screen.getByTestId('lp-pagination')).toBeInTheDocument());

    const page = document.body.textContent ?? '';
    expect(page).not.toContain('trust_adjustment');
    expect(page).not.toContain('archived');
    expect(page).not.toContain('mem_1');
    expect(page).toContain('调整信任度');
    expect(page).toContain('信任度 41%');
    expect(page).toContain('生命周期：已归档');
    expect(page).toContain('记忆 #1');
  });

  it('审批失败也只显示人话，不输出英文异常', async () => {
    approveMock.mockRejectedValue(new Error(RAW_ADMIN_ERROR));
    render(<LifecycleProposalPanel />);
    await waitFor(() => expect(screen.getAllByRole('button', { name: '审批' }).length).toBeGreaterThan(0));

    fireEvent.click(screen.getAllByRole('button', { name: '审批' })[0]);
    fireEvent.click(screen.getByTestId('lp-confirm-yes'));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('这次操作没有完成'));
    expect(screen.getByRole('alert')).toHaveTextContent('当前账号没有这项操作的权限');
    expect(screen.getByRole('alert').textContent).not.toContain('Error invoking');
  });
});
