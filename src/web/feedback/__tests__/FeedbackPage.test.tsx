import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { FeedbackPage } from '../FeedbackPage.tsx';
import { bindTenant, getTenant, getKernelStorage, resetKernelForTests } from '../../kernel.ts';
import { seedFeedbackMemories } from './fixtures.ts';

/** 下拉候选从真实账本异步加载 → 等到目标 memory 出现 */
async function waitOption(id: string) {
  await waitFor(() =>
    expect(screen.getByTestId('f-memory').querySelector(`option[value="${id}"]`)).toBeTruthy(),
  );
}

describe('FeedbackPage (P9-T4 编排)', () => {
  beforeEach(async () => {
    resetKernelForTests();
    bindTenant({ user_id: 'user_001', team_id: 'team_001', enterprise_id: 'ent_001' });
    await seedFeedbackMemories();
  });

  it('挂载渲染表单与统计卡；R1 注入只读（租户来自真实登录绑定）', async () => {
    render(<FeedbackPage />);
    expect(screen.getByTestId('feedback-page')).toBeInTheDocument();
    expect(screen.getByTestId('feedback-form')).toBeInTheDocument();
    expect(screen.getByTestId('stat-cards')).toBeInTheDocument();
    // 批次54：页面整合「反馈（表单）+ 回显反馈（审计读回）」两块；批次55 改名「反馈」
    expect(screen.getByTestId('feedback-form').textContent).toContain('反馈');
    expect(screen.getByTestId('feedback-history-card').textContent).toContain('反馈记录');
    expect(getTenant().user_id).toBe('user_001');
    expect(screen.getByTestId('ctx-user')).toHaveTextContent('user_001');
    // 评分默认未选（0 = 未评分），不再替用户预填 3 星
    expect(screen.getByTestId('rating-text')).toHaveTextContent('未评分');
  });

  it('memory_id 必填拦截', () => {
    render(<FeedbackPage />);
    fireEvent.click(screen.getByTestId('fb-submit'));
    expect(screen.getByTestId('toast')).toHaveTextContent('必填');
  });

  it('不许默认 3 星、不许空评论：未选星与空原因都被拦截', async () => {
    render(<FeedbackPage />);
    await waitOption('mem_001');
    fireEvent.change(screen.getByTestId('f-memory'), { target: { value: 'mem_001' } });
    fireEvent.click(screen.getByTestId('fb-submit'));
    expect(screen.getByTestId('toast')).toHaveTextContent(/选择 1–5 星/);
    fireEvent.click(screen.getByTestId('star-2'));
    fireEvent.click(screen.getByTestId('fb-submit'));
    expect(screen.getByTestId('toast')).toHaveTextContent(/不允许空评论/);
  });

  it('选中 memory_id 带出摘要 + confirm 提交 toast trust_delta（内核 17.4）', async () => {
    render(<FeedbackPage />);
    await waitOption('mem_001');
    fireEvent.change(screen.getByTestId('f-memory'), { target: { value: 'mem_001' } });
    expect(screen.getByTestId('memory-summary')).toHaveTextContent(/项目技术栈/);
    fireEvent.click(screen.getByTestId('star-4'));
    fireEvent.change(screen.getByTestId('f-comment'), { target: { value: '确认可用' } });
    fireEvent.click(screen.getByTestId('fb-submit'));
    await waitFor(() => expect(screen.getByTestId('toast')).toHaveTextContent('+0.1'));
  });

  it('disputed 提交 → 提示转冲突裁决（内核挂 conflict_id）', async () => {
    render(<FeedbackPage />);
    await waitOption('mem_020');
    fireEvent.change(screen.getByTestId('f-memory'), { target: { value: 'mem_020' } });
    fireEvent.click(screen.getByTestId('action-disputed'));
    expect(screen.getByTestId('disputed-hint')).toHaveTextContent('冲突裁决');
    fireEvent.click(screen.getByTestId('star-3'));
    fireEvent.change(screen.getByTestId('f-comment'), { target: { value: '两份资料冲突待裁决' } });
    fireEvent.click(screen.getByTestId('fb-submit'));
    await waitFor(() => expect(screen.getByTestId('toast')).toHaveTextContent('冲突裁决'));
  });

  it('星级可点调整', () => {
    render(<FeedbackPage />);
    fireEvent.click(screen.getByTestId('star-5'));
    expect(screen.getByText('5/5')).toBeInTheDocument();
  });

  it('批次63 召回归显：内核审计 action=recall 真实渲染（新记录在前；缺失 client 显示 —，不造假行）', async () => {
    // 直接向内核审计账本写真实 recall 条目（字段口径同 src/core/memagent/agent.ts 两处 audit('recall') 写入点）
    await getKernelStorage().appendAudit({
      request_id: 'req_recall_1', action: 'recall', ts: 1729000000000,
      detail: { query: '端口约定是什么', hits: 2, mode: 'auto', client: 'Qoder/9.9.9', injected_tokens: 320, saved_tokens: 1200, mems: ['mem_001', 'mem_002'] },
    });
    await getKernelStorage().appendAudit({
      request_id: 'req_recall_2', action: 'recall', ts: 1729000000005,
      detail: { query: '没有 client 字段的召回', hits: 0, mode: 'minimal', injected_tokens: 40, saved_tokens: 0, mems: [] },
    });
    render(<FeedbackPage />);
    await waitFor(() => expect(screen.getByTestId('recall-echo-table')).toBeInTheDocument());
    expect(screen.getAllByTestId(/^recall-echo-row-/).length).toBe(2);
    // 新记录在前
    expect(screen.getByTestId('recall-echo-row-0')).toHaveTextContent('没有 client 字段的召回');
    expect(screen.getByTestId('recall-echo-row-0')).toHaveTextContent('极简轻量');
    expect(screen.getByTestId('recall-echo-row-1')).toHaveTextContent('端口约定是什么');
    expect(screen.getByTestId('recall-echo-row-1')).toHaveTextContent('Qoder/9.9.9');
    expect(screen.getByTestId('recall-echo-row-1')).toHaveTextContent('自动分流');
    expect(screen.getByTestId('recall-echo-row-1')).toHaveTextContent('注入 320t');
    // memory_op 反馈审计不混进召回回显；无伪造的第 3 行
    expect(screen.queryByTestId('recall-echo-row-2')).toBeNull();
  });

  it('召回回显列宽：时间 92 / 命中缩半 64 / 用量加倍 256，其余列不写死', async () => {
    await getKernelStorage().appendAudit({
      request_id: 'req_recall_w', action: 'recall', ts: 1729000000100,
      detail: { query: '列宽口径', hits: 1, mode: 'auto', injected_tokens: 10, saved_tokens: 0, mems: [] },
    });
    render(<FeedbackPage />);
    await waitFor(() => expect(screen.getByTestId('recall-echo-table')).toBeInTheDocument());
    const ths = Array.from(screen.getByTestId('recall-echo-table').querySelectorAll('thead th'));
    expect(ths.map((th) => th.textContent)).toEqual(['时间', '查询', '命中', '模式', '用量', '客户端', '链路']);
    // 2026-12-11 用户要求：命中列缩 1/2（约 125→64px），用量列增加一倍（约 125→256px）。
    // 其余列仍不写死，保持 table-layout:fixed 自动均分，避免整体挤压。
    expect((ths[0] as HTMLElement).style.width).toBe('92px');
    expect((ths[2] as HTMLElement).style.width).toBe('64px');
    expect((ths[4] as HTMLElement).style.width).toBe('256px');
    for (const i of [1, 3, 5, 6]) expect((ths[i] as HTMLElement).style.width).toBe('');
  });

  it('批次63 召回归显空态诚实：账本无 recall 审计 → 空态文案 + 不渲染表格（绝不伪造行）', async () => {
    render(<FeedbackPage />);
    await waitFor(() => expect(screen.getByTestId('recall-echo-empty')).toBeInTheDocument());
    expect(screen.getByTestId('recall-echo-empty')).toHaveTextContent('暂无召回审计');
    expect(screen.queryByTestId('recall-echo-table')).toBeNull();
    expect(screen.queryByTestId(/^recall-echo-row-/)).toBeNull();
  });

  it('2027-01-01 召回回显分页：默认每页 10 条，第 2 页显示余下 2 条；切每页 20 条回第 1 页', async () => {
    for (let i = 0; i < 12; i += 1) {
      await getKernelStorage().appendAudit({
        request_id: `req_pg_${i}`, action: 'recall', ts: 1729100000000 + i,
        detail: { query: `分页查询 ${i}`, hits: 1, mode: 'auto', injected_tokens: 10, saved_tokens: 0, mems: [] },
      });
    }
    render(<FeedbackPage />);
    await waitFor(() => expect(screen.getByTestId('recall-echo-table')).toBeInTheDocument());
    expect(screen.getAllByTestId(/^recall-echo-row-/).length).toBe(10);
    expect(screen.getByTestId('recall-echo-foot')).toHaveTextContent('显示 1–10 / 共 12 条');
    fireEvent.click(screen.getByTestId('pg-page-2'));
    expect(screen.getAllByTestId(/^recall-echo-row-/).length).toBe(2);
    expect(screen.getByTestId('recall-echo-foot')).toHaveTextContent('显示 11–12 / 共 12 条');
    fireEvent.change(screen.getByTestId('pg-size'), { target: { value: '20' } });
    expect(screen.getAllByTestId(/^recall-echo-row-/).length).toBe(12);
    expect(screen.getByTestId('recall-echo-foot')).toHaveTextContent('显示 1–12 / 共 12 条');
  });

  it('reject 无原因显示 warning', async () => {
    render(<FeedbackPage />);
    await waitOption('mem_012');
    fireEvent.change(screen.getByTestId('f-memory'), { target: { value: 'mem_012' } });
    fireEvent.click(screen.getByTestId('action-reject'));
    expect(screen.getByTestId('fb-warning')).toHaveTextContent(/自生长/);
  });

  it('评分真实落账本：星级 + 原因写进 memory_op 审计，统计卡按真实分布（批次48 A13）', async () => {
    render(<FeedbackPage />);
    await waitOption('mem_001');
    fireEvent.change(screen.getByTestId('f-memory'), { target: { value: 'mem_001' } });
    fireEvent.click(screen.getByTestId('star-4'));
    fireEvent.change(screen.getByTestId('f-comment'), { target: { value: '结论可直接复用' } });
    fireEvent.click(screen.getByTestId('fb-submit'));
    await waitFor(() => expect(screen.getByTestId('toast')).toHaveTextContent('+0.1'));

    const audits = await getKernelStorage().queryAudit({ action: 'memory_op' });
    const last = audits[audits.length - 1].detail as { rating?: number; comment?: string; mem_id?: string };
    expect(last.mem_id).toBe('mem_001');
    expect(last.rating).toBe(4);                          // 真实评分，不是默认 3
    expect(last.comment).toBe('结论可直接复用');
    // 统计卡读真实记录：4★×1（不是 3★×1）
    expect(screen.getByTestId('dist-4')).toHaveTextContent('4★×1');
    expect(screen.getByTestId('dist-3')).toHaveTextContent('3★×0');
    // 提交后从审计读回原文：原因与星级都能在历史表看到
    expect(screen.getByTestId('fb-comment-0')).toHaveTextContent('结论可直接复用');
    expect(screen.getByTestId('fb-row-0')).toHaveTextContent('4★');
  });

  it('反馈页提交带调用方，并自动归因到最近召回（M1-3）', async () => {
    await getKernelStorage().appendAudit({
      request_id: 'rec_for_feedback', action: 'recall', ts: Date.now(),
      detail: { query: '项目技术栈', hits: 1, mode: 'auto', mems: ['mem_001'] },
    });
    render(<FeedbackPage />);
    await waitOption('mem_001');
    fireEvent.change(screen.getByTestId('f-memory'), { target: { value: 'mem_001' } });
    fireEvent.click(screen.getByTestId('star-5'));
    fireEvent.change(screen.getByTestId('f-comment'), { target: { value: '归因测试' } });
    fireEvent.click(screen.getByTestId('fb-submit'));
    await waitFor(() => expect(screen.getByTestId('toast')).toHaveTextContent('+0.1'));

    const ops = await getKernelStorage().queryAudit({ action: 'memory_op' });
    expect((ops[ops.length - 1].detail as { client?: string }).client).toBe('feedback-page');
    const links = await getKernelStorage().queryAudit({ action: 'recall_feedback' });
    expect(links[links.length - 1].detail).toMatchObject({ recall_id: 'rec_for_feedback', mem_id: 'mem_001', verdict: 'confirm' });
  });

  it('页面挂载读历史真实评分：账本里 rating=5 的记录直接出现在分布与均分（批次48 A13）', async () => {
    await getKernelStorage().appendAudit({
      request_id: 'req_seed_rating', action: 'memory_op', ts: Date.now(),
      detail: { op: 'confirm', mem_id: 'mem_001', trust_delta: 0.1, rating: 5, comment: '真实历史评分' },
    });
    render(<FeedbackPage />);
    await waitFor(() => expect(screen.getByTestId('dist-5')).toHaveTextContent('5★×1'));
    expect(screen.getByTestId('dist-3')).toHaveTextContent('3★×0'); // 不是默认 3 星
    expect(screen.getByTestId('stat-avg')).toHaveTextContent('均分 5');
    // 历史记录读回：审计里的评论原文直接展示
    expect(screen.getByTestId('fb-comment-0')).toHaveTextContent('真实历史评分');
  });
});
