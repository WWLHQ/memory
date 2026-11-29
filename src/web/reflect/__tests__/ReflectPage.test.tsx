import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReflectHistory, ReflectPayload } from '../reflectApi.ts';

const m = vi.hoisted(() => ({ loadReflectHistory: vi.fn(), runReflect: vi.fn(), sendReflectFeedback: vi.fn() }));
vi.mock('../reflectApi.ts', () => m);
vi.mock('../../shared/actionLog.ts', () => ({ uiLog: vi.fn() }));

import { ReflectPage } from '../ReflectPage.tsx';

const result: ReflectPayload = {
  ok: true, request_id: 'req_reflect_ui', audit_id: 'req_reflect_ui', project_id: 'P1', resolved_from: 'single_project',
  answer: '真实模型返回的综合结论。',
  conclusions: [{ text: '密钥留在本机。', support: { kind: 'single_source', method: 'evidence_coverage_v1', evidence_count: 1, contradiction_count: 0, calibrated_probability: null }, evidence_refs: ['E1'] }],
  uncertainties: ['模型未验证部署环境。'], conflicts: [], based_on: [{
    ref: 'E1', mem_id: 'm1', layer: 'L2', version: 1, content_hash: 'abc123',
    excerpt: '项目使用本地优先存储。', recall_request_id: 'req_recall_ui', score: 0.9, matched_terms: ['本地'],
  }],
  usage: {
    recall_rounds: 1, candidates: 3, evidence_used: 1, llm_calls: 1, budget_level: 'medium', truncated: false,
    tokens: {
      prompt: { value: 100, quality: 'provider_reported', source: 'provider' },
      completion: { value: 50, quality: 'provider_reported', source: 'provider' },
      total: { value: 150, quality: 'provider_reported', source: 'provider' },
    },
    cost: { amount_cny: { value: 0.01, quality: 'estimated', source: 'local-price' }, currency: 'CNY' },
  },
  writeback: { status: 'not_requested', proposal_ids: [], reflection_ids: [], approval_id: null, audit_id: null },
};
const recordedAt = Date.UTC(2026, 10, 29, 1, 20);
const recordedHistory: ReflectHistory = {
  reflect: [{ request_id: result.request_id, action: 'reflect', ts: recordedAt, project_id: 'P1', detail: { ok: true, usage: result.usage, evidence: ['E1'], conflicts: 0, llm_calls: 1 } }],
  feedback: [],
};

beforeEach(() => {
  vi.clearAllMocks();
  m.loadReflectHistory.mockResolvedValue({ reflect: [], feedback: [] });
  m.runReflect.mockResolvedValue(result);
  m.sendReflectFeedback.mockResolvedValue({ status: 'accepted' });
});

async function openQuery() {
  render(<ReflectPage />);
  await waitFor(() => expect(m.loadReflectHistory).toHaveBeenCalled());
  fireEvent.click(screen.getByRole('button', { name: '查询与预览' }));
  fireEvent.change(screen.getByLabelText(/希望记忆反思回答什么/), { target: { value: '总结项目' } });
}

describe('记忆反思工作台页面', () => {
  it('使用上方页头、横向八页签，未开放动作明确禁用', async () => {
    render(<ReflectPage />);
    await waitFor(() => expect(m.loadReflectHistory).toHaveBeenCalled());
    expect(screen.getByText('MEMORY INTELLIGENCE')).toBeTruthy();
    expect(screen.getByRole('heading', { name: '记忆反思', level: 1 })).toBeTruthy();
    expect(screen.getByRole('navigation', { name: '反思子页面' })).toBeTruthy();
    for (const name of ['看板', '查询与预览', '结果详情', '反馈事件', '净化生长', '生命周期', '历史与审计', '状态与权限']) {
      expect(screen.getByRole('button', { name })).toBeTruthy();
    }
    expect(screen.getByRole('button', { name: '导出结果' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '净化生长' }));
    expect(screen.getByRole('button', { name: '生成净化提案' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '提交审批' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '生命周期' }));
    expect(screen.getByRole('button', { name: '审批并执行' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '回滚' })).toBeDisabled();
  });

  it('状态页保留确认稿的四张卡片、质量图例和角色边界', async () => {
    render(<ReflectPage />);
    await waitFor(() => expect(m.loadReflectHistory).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: '状态与权限' }));
    const view = screen.getByTestId('reflect-status-view');
    expect(view.querySelectorAll('.reflect-grid-equal > .reflect-card')).toHaveLength(4);
    for (const title of ['加载与空状态', '错误与不可用', '数据质量图例', '角色与开放范围']) {
      expect(within(view).getByText(title)).toBeTruthy();
    }
    for (const quality of ['actual', 'provider_reported', 'derived', 'estimated', 'unavailable']) {
      expect(within(view).getByText(quality, { exact: true })).toBeTruthy();
    }
    expect(within(view).getByText('审批 / 执行').closest('tr')).toHaveTextContent('未开放');
    expect(within(view).queryByText('LLM_UNAVAILABLE')).toBeNull();
    expect(within(view).getByText(/这不代表模型一定可用/)).toBeTruthy();
  });

  it('查询只发真实只读参数，证据反馈写事件且结果时间来自审计', async () => {
    m.loadReflectHistory.mockResolvedValue(recordedHistory);
    await openQuery();
    fireEvent.change(screen.getByLabelText(/^项目 ID/), { target: { value: 'P1' } });
    fireEvent.click(screen.getByRole('button', { name: '开始只读反思' }));
    expect(await screen.findByTestId('reflect-result')).toHaveTextContent('真实模型返回的综合结论。');
    expect(m.runReflect).toHaveBeenCalledWith(expect.objectContaining({ query: '总结项目', project_id: 'P1', budget: 'medium' }));
    const expectedTime = new Date(recordedAt).toLocaleString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' });
    expect(screen.getByTestId('reflect-result')).toHaveTextContent(expectedTime);
    expect(screen.getByTestId('reflect-result')).toHaveTextContent('项目使用本地优先存储。');
    fireEvent.click(screen.getByRole('button', { name: '证据有用' }));
    await waitFor(() => expect(m.sendReflectFeedback).toHaveBeenCalledWith(expect.objectContaining({ recall_id: 'req_reflect_ui', evidence_ref: 'E1', mem_id: 'm1', verdict: 'confirm' })));
    expect(await screen.findByRole('status')).toHaveTextContent('不可变审计');
  });

  it('模型不可用时只显示真实错误，不显示演示结果或伪造状态失败', async () => {
    m.runReflect.mockRejectedValueOnce(new Error('LLM_UNAVAILABLE：未配置真实模型'));
    await openQuery();
    fireEvent.click(screen.getByRole('button', { name: '开始只读反思' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('LLM_UNAVAILABLE');
    expect(screen.queryByTestId('reflect-result')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '状态与权限' }));
    expect(screen.getByTestId('reflect-status-view')).toHaveTextContent('本次反思失败');
    expect(screen.getByTestId('reflect-status-view')).toHaveTextContent('LLM_UNAVAILABLE');
    expect(screen.queryByText('真实账本不可读')).toBeNull();
  });

  it('真实失败审计与空账本分开呈现', async () => {
    m.loadReflectHistory.mockResolvedValue({ reflect: [{ request_id: 'req_failed', action: 'reflect', ts: recordedAt, project_id: 'P1', detail: { ok: false, error_code: 'LLM_UNAVAILABLE', error: '未配置真实模型' } }], feedback: [] });
    render(<ReflectPage />);
    await waitFor(() => expect(m.loadReflectHistory).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: '状态与权限' }));
    const view = screen.getByTestId('reflect-status-view');
    expect(within(view).getByText('LLM_UNAVAILABLE', { exact: true })).toBeTruthy();
    expect(view).toHaveTextContent('记忆反思不会用模板或 stub 冒充综合');
    expect(within(view).getByText('已读取 1 条反思审计')).toBeTruthy();
  });

  it('账本读取失败不把缺失统计冒充为零', async () => {
    m.loadReflectHistory.mockRejectedValueOnce(new Error('需要登录'));
    render(<ReflectPage />);
    expect(await screen.findByRole('alert')).toHaveTextContent('需要登录');
    expect(screen.getAllByText('不可用', { exact: true })).toHaveLength(4);
    expect(screen.queryByRole('img')).toBeNull();
    expect(screen.queryByText('0', { exact: true })).toBeNull();
  });

  it('缺失 usage 显示不可用，不补零', async () => {
    m.runReflect.mockResolvedValueOnce({ ...result, usage: { ...result.usage, tokens: { ...result.usage.tokens, total: { value: null, quality: 'unavailable', source: 'provider' } } } });
    await openQuery();
    fireEvent.click(screen.getByRole('button', { name: '开始只读反思' }));
    const view = await screen.findByTestId('reflect-result');
    const token = within(view).getByText('Token 总量').closest('dt')?.nextElementSibling;
    expect(token).toHaveTextContent('不可用');
    expect(token).not.toHaveTextContent('0 tokens');
  });

  it('看板遇到部分 usage 缺失时不得汇总成零或部分真实值', async () => {
    m.loadReflectHistory.mockResolvedValue({
      reflect: [
        recordedHistory.reflect[0],
        { request_id: 'req_missing_usage', action: 'reflect', ts: recordedAt, project_id: 'P1', detail: { ok: true } },
      ],
      feedback: [],
    });
    render(<ReflectPage />);
    await waitFor(() => expect(screen.getByText('Token 用量', { exact: true }).closest('article')).toHaveTextContent('不可用'));
    for (const label of ['Token 用量', '估算费用']) {
      const metric = screen.getByText(label, { exact: true }).closest('article');
      expect(metric).toHaveTextContent('不可用');
      expect(metric).not.toHaveTextContent('150');
      expect(metric).not.toHaveTextContent('¥0.0100');
    }
  });

  it('审计缺少证据、冲突或调用字段时显示未记录，不补零', async () => {
    m.loadReflectHistory.mockResolvedValue({
      reflect: [{ request_id: 'req_legacy', action: 'reflect', ts: recordedAt, project_id: 'P1', detail: { ok: true } }],
      feedback: [],
    });
    render(<ReflectPage />);
    await waitFor(() => expect(screen.getByText('综合完成', { exact: true })).toBeTruthy());
    expect(screen.getByText(/证据 未记录 · 冲突 未记录/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '历史与审计' }));
    const table = screen.getByRole('table');
    expect(within(table).getByText('未记录 / 未记录')).toBeTruthy();
    expect(within(table).getByText('未记录', { exact: true })).toBeTruthy();
    expect(table).not.toHaveTextContent('0 / 0');
  });

  it('历史中存在失败审计时，状态页不会因最新一条成功而漏报', async () => {
    m.loadReflectHistory.mockResolvedValue({
      reflect: [
        recordedHistory.reflect[0],
        { request_id: 'req_failed', action: 'reflect', ts: recordedAt - 1, project_id: 'P1', detail: { ok: false, error_code: 'LLM_UNAVAILABLE', error: '未配置真实模型' } },
      ],
      feedback: [],
    });
    render(<ReflectPage />);
    await waitFor(() => expect(m.loadReflectHistory).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: '状态与权限' }));
    const view = screen.getByTestId('reflect-status-view');
    expect(within(view).getByText('LLM_UNAVAILABLE', { exact: true })).toBeTruthy();
    expect(within(view).getByText('失败审计').closest('dt')?.nextElementSibling).toHaveTextContent('已记录');
    expect(within(view).getByText('模型调用').closest('dt')?.nextElementSibling).toHaveTextContent('未调用');
  });

  it('反馈审计加载中不把条数显示为零', async () => {
    let finish!: (value: ReflectHistory) => void;
    m.loadReflectHistory.mockReturnValueOnce(new Promise<ReflectHistory>((resolve) => { finish = resolve; }));
    render(<ReflectPage />);
    fireEvent.click(screen.getByRole('button', { name: '反馈事件' }));
    expect(screen.getByText('读取中', { exact: true })).toBeTruthy();
    expect(screen.queryByText('0 条', { exact: true })).toBeNull();
    finish({ reflect: [], feedback: [] });
    expect(await screen.findByText('0 条', { exact: true })).toBeTruthy();
  });

  it('结果存在但审计回读失败时明确显示审计时间不可用', async () => {
    m.loadReflectHistory.mockResolvedValueOnce({ reflect: [], feedback: [] }).mockRejectedValueOnce(new Error('审计读取失败'));
    await openQuery();
    fireEvent.click(screen.getByRole('button', { name: '开始只读反思' }));
    const view = await screen.findByTestId('reflect-result');
    expect(view).toHaveTextContent('审计时间不可用');
    expect(view).toHaveTextContent('真实模型返回的综合结论。');
  });
});
