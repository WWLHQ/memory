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
    recall_rounds: 1, rounds: [{ round: 1, query_hash: 'h', query_len: 4, hits: 3, new_evidence: 1, ms: 2 }],
    candidates: 3, evidence_used: 1, llm_calls: 1, budget_level: 'medium', truncated: false, answer_truncated: false,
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
  reflect: [{ request_id: result.request_id, action: 'reflect', ts: recordedAt, project_id: 'P1', detail: { ok: true, query: '总结项目', usage: result.usage, evidence: ['E1'], conflicts: 0, llm_calls: 1 } }],
  feedback: [],
  runs: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  m.loadReflectHistory.mockResolvedValue({ reflect: [], feedback: [], runs: null });
  m.runReflect.mockResolvedValue(result);
  m.sendReflectFeedback.mockResolvedValue({ status: 'accepted' });
});

async function openQuery() {
  render(<ReflectPage />);
  await waitFor(() => expect(m.loadReflectHistory).toHaveBeenCalled());
  fireEvent.change(screen.getByLabelText(/希望记忆反思回答什么/), { target: { value: '总结项目' } });
}

describe('记忆反思工作台页面', () => {
  it('使用上方页头、横向三页签，未开放能力明确标注', async () => {
    render(<ReflectPage />);
    await waitFor(() => expect(m.loadReflectHistory).toHaveBeenCalled());
    expect(screen.getByTestId('reflect-head')).toBeTruthy();
    expect(screen.getByRole('heading', { name: '记忆反思', level: 1 })).toBeTruthy();
    expect(screen.getByRole('navigation', { name: '反思子页面' })).toBeTruthy();
    for (const name of ['反思', '记录', '状态']) {
      expect(screen.getByRole('button', { name: new RegExp(`^${name}`) })).toBeTruthy();
    }
    expect(screen.queryByRole('button', { name: '导出结果' })).toBeNull();
    expect(screen.getByText('自动写回')).toBeTruthy();
    expect(screen.getAllByText('未开放').length).toBeGreaterThan(0);
  });

  it('状态页保留四张真实状态卡片、质量图例和角色边界', async () => {
    render(<ReflectPage />);
    await waitFor(() => expect(m.loadReflectHistory).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: '状态' }));
    const view = screen.getByTestId('reflect-status-view');
    expect(view.querySelectorAll('.reflect-grid-equal > .reflect-card')).toHaveLength(4);
    for (const title of ['数据质量口径', '角色与开放范围', '运行状态', '相关页面']) {
      expect(within(view).getByText(title)).toBeTruthy();
    }
    for (const quality of ['实读', '模型上报', '推导', '估算', '不可用']) {
      expect(within(view).getByText(quality, { exact: true })).toBeTruthy();
    }
    expect(within(view).getByText('审批 / 执行').closest('tr')).toHaveTextContent('未开放');
    expect(within(view).queryByText('LLM_UNAVAILABLE')).toBeNull();
    expect(within(view).getByText(/失败与空结果分开呈现/)).toBeTruthy();
  });

  it('查询只发真实只读参数，证据反馈写事件且结果时间来自审计', async () => {
    m.loadReflectHistory.mockResolvedValue(recordedHistory);
    await openQuery();
    fireEvent.change(screen.getByLabelText(/^项目$/), { target: { value: 'P1' } });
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
    expect(await screen.findByRole('alert')).toHaveTextContent('模型不可用');
    expect(screen.queryByTestId('reflect-result')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '状态' }));
    expect(screen.getByTestId('reflect-status-view')).toHaveTextContent('本次反思失败');
    expect(screen.getByTestId('reflect-status-view')).toHaveTextContent('模型不可用');
    expect(screen.queryByText('真实账本不可读')).toBeNull();
  });

  it('真实失败审计与空账本分开呈现', async () => {
    m.loadReflectHistory.mockResolvedValue({ reflect: [{ request_id: 'req_failed', action: 'reflect', ts: recordedAt, project_id: 'P1', detail: { ok: false, code: 'LLM_UNAVAILABLE', error: '未配置真实模型' } }], feedback: [] });
    render(<ReflectPage />);
    await waitFor(() => expect(m.loadReflectHistory).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: '状态' }));
    const view = screen.getByTestId('reflect-status-view');
    expect(within(view).getByText('模型不可用', { exact: true })).toBeTruthy();
    expect(view).toHaveTextContent('失败与空结果分开呈现');
    expect(view).toHaveTextContent('最近 1 条');
  });

  it('账本读取失败不把缺失统计冒充为零', async () => {
    m.loadReflectHistory.mockRejectedValueOnce(new Error('需要登录'));
    render(<ReflectPage />);
    expect(await screen.findByRole('alert')).toHaveTextContent('需要登录');
    const kpiValues = document.querySelectorAll('.kpis .kpi .v');
    expect(kpiValues).toHaveLength(4);
    kpiValues.forEach((node) => expect(node).toHaveTextContent('不可用'));
    expect(screen.queryByRole('img')).toBeNull();
    expect(screen.queryByText('0', { exact: true })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^记录/ }));
    expect(screen.getByRole('tab', { name: /反馈事件 不可用/ })).toBeTruthy();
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

  it('审计问题显示在最近反思与记录表，不用模板标题顶替', async () => {
    m.loadReflectHistory.mockResolvedValue(recordedHistory);
    render(<ReflectPage />);
    await waitFor(() => expect(screen.getByText('总结项目', { exact: true })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /^记录/ }));
    const table = screen.getByRole('table');
    expect(within(table).getByText('总结项目')).toBeTruthy();
    fireEvent.click(within(table).getByRole('button', { name: '查看' }));
    const modal = screen.getByTestId('reflect-detail');
    expect(within(modal).getByText('总结项目')).toBeTruthy();
    expect(within(modal).getByText(/审计不持久化完整回答/)).toBeTruthy();
  });

  it('记录表新增「客户端」列：有审计字段的显示调用方，旧行显示未记录', async () => {
    m.loadReflectHistory.mockResolvedValue({
      reflect: [
        { ...recordedHistory.reflect[0]!, detail: { ...recordedHistory.reflect[0]!.detail, client: 'workbuddy/1.4.2' } },
        { request_id: 'req_no_client', action: 'reflect', ts: recordedAt - 1000, project_id: 'P1', detail: { ok: true } },
      ],
      feedback: [],
    });
    render(<ReflectPage />);
    await waitFor(() => expect(m.loadReflectHistory).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: /^记录/ }));
    const table = screen.getByRole('table');
    expect(within(table).getByText('客户端')).toBeTruthy();
    expect(screen.getByTestId(`reflect-client-${result.request_id}`)).toHaveTextContent('workbuddy');
    expect(screen.getByTestId('reflect-client-req_no_client')).toHaveTextContent('未记录');
  });

  it('审计缺少证据、冲突或调用字段时显示未记录，不补零', async () => {    m.loadReflectHistory.mockResolvedValue({
      reflect: [{ request_id: 'req_legacy', action: 'reflect', ts: recordedAt, project_id: 'P1', detail: { ok: true } }],
      feedback: [],
    });
    render(<ReflectPage />);
    await waitFor(() => expect(screen.getByText('综合完成', { exact: true })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /^记录/ }));
    const table = screen.getByRole('table');
    expect(within(table).getByText('未记录 / 未记录')).toBeTruthy();
    expect(within(table).getAllByText('未记录', { exact: true }).length).toBeGreaterThanOrEqual(2);
    expect(table).not.toHaveTextContent('0 / 0');
  });

  it('历史中存在失败审计时，状态页不会因最新一条成功而漏报', async () => {
    m.loadReflectHistory.mockResolvedValue({
      reflect: [
        recordedHistory.reflect[0],
        { request_id: 'req_failed', action: 'reflect', ts: recordedAt - 1, project_id: 'P1', detail: { ok: false, code: 'LLM_UNAVAILABLE', error: '未配置真实模型' } },
      ],
      feedback: [],
    });
    render(<ReflectPage />);
    await waitFor(() => expect(m.loadReflectHistory).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: '状态' }));
    const view = screen.getByTestId('reflect-status-view');
    expect(within(view).getByText('模型不可用', { exact: true })).toBeTruthy();
    const latestFailure = within(view).getByText('最近失败').closest('dt')?.nextElementSibling;
    expect(latestFailure).toHaveTextContent('模型不可用');
    const modelCall = within(view).getByText('模型调用').closest('dt')?.nextElementSibling;
    expect(modelCall).toHaveTextContent('最近成功');
  });

  it('反馈审计加载中不把条数显示为零', async () => {
    let finish!: (value: ReflectHistory) => void;
    m.loadReflectHistory.mockReturnValueOnce(new Promise<ReflectHistory>((resolve) => { finish = resolve; }));
    render(<ReflectPage />);
    const scopeCard = screen.getByText('本次范围', { exact: true }).closest('.card') as HTMLElement;
    expect(within(scopeCard).getByText('读取中', { exact: true })).toBeTruthy();
    expect(within(scopeCard).queryByText('执行中', { exact: true })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^记录/ }));
    expect(screen.getAllByText('读取中', { exact: true }).length).toBeGreaterThan(0);
    expect(screen.queryByRole('tab', { name: /反馈事件 0/ })).toBeNull();
    finish({ reflect: [], feedback: [], runs: null });
    expect(await screen.findByRole('tab', { name: /反馈事件 0/ })).toBeTruthy();
  });

  it('结果存在但审计回读失败时明确显示审计时间不可用', async () => {
    m.loadReflectHistory.mockResolvedValueOnce({ reflect: [], feedback: [], runs: null }).mockRejectedValueOnce(new Error('审计读取失败'));
    await openQuery();
    fireEvent.click(screen.getByRole('button', { name: '开始只读反思' }));
    const view = await screen.findByTestId('reflect-result');
    expect(view).toHaveTextContent('审计时间不可用');
    expect(view).toHaveTextContent('真实模型返回的综合结论。');
  });
});

describe('S1-5 记录签改读运行记录（reflect_runs）', () => {
  const run = {
    request_id: 'req_run_ui', audit_id: 'req_run_ui', project_id: 'P1', user_id: 'u1',
    query: '总结项目存储方案', answer: '项目采用本地优先存储，密钥不离开本机。',
    conclusions: [{ text: '密钥留在本机。', support: { kind: 'single_source' as const, method: 'evidence_coverage_v1', evidence_count: 1, contradiction_count: 0, calibrated_probability: null }, evidence_refs: ['E1'] }],
    uncertainties: ['模型未验证部署环境。'],
    conflicts: [],
    based_on: [{ ref: 'E1', mem_id: 'm1', layer: 'L2', version: 1, content_hash: 'h1', excerpt: '本地优先', recall_request_id: 'r1', score: 0.9, matched_terms: ['本地'] }],
    usage: result.usage, budget_level: 'medium' as const,
    prompt_version: 'reflect.prompt.v1', policy_version: 'reflect.policy.v1',
    model: { model: 'reflect-test', tier: 'free' as const },
    status: 'ok' as const, error_code: null, echo_pre_hash: null, echo_final_hash: null,
    created_at: recordedAt, expires_at: recordedAt + 30 * 24 * 3600 * 1000,
  };

  it('有运行记录：表格列出真记录，详情展示完整回答与结论（不再只有审计流水）', async () => {
    m.loadReflectHistory.mockResolvedValue({ reflect: [], feedback: [], runs: [run] });
    render(<ReflectPage />);
    await waitFor(() => expect(m.loadReflectHistory).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: /^记录/ }));

    const table = await screen.findByTestId('reflect-runs-table');
    expect(table).toHaveTextContent('总结项目存储方案');
    expect(table).toHaveTextContent('reflect-test');
    expect(table).toHaveTextContent('保留至');

    fireEvent.click(screen.getByTestId('reflect-run-req_run_ui'));
    const detail = await screen.findByTestId('reflect-run-detail');
    expect(detail).toHaveTextContent('项目采用本地优先存储，密钥不离开本机。');
    expect(detail).toHaveTextContent('密钥留在本机。');
    expect(detail).toHaveTextContent('E1·m1·v1');
  });

  it('后端没有运行记录端口 → 如实说明并用审计流水兜底（不拿审计冒充运行记录）', async () => {
    m.loadReflectHistory.mockResolvedValue(recordedHistory); // runs: null
    render(<ReflectPage />);
    await waitFor(() => expect(m.loadReflectHistory).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: /^记录/ }));

    expect(await screen.findByTestId('reflect-runs-unsupported')).toHaveTextContent('没有运行记录端口');
    expect(screen.queryByTestId('reflect-runs-table')).toBeNull();
    expect(screen.getByText('总结项目', { exact: false })).toBeTruthy();
  });

  it('运行记录为空 → 空态写清原因（开关可能未开），不显示伪造记录', async () => {
    m.loadReflectHistory.mockResolvedValue({ reflect: [], feedback: [], runs: [] });
    render(<ReflectPage />);
    await waitFor(() => expect(m.loadReflectHistory).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: /^记录/ }));

    expect(await screen.findByText('本机还没有运行记录')).toBeTruthy();
    expect(screen.getByText(/「运行记录」开关未打开/)).toBeTruthy();
    expect(screen.queryByTestId('reflect-runs-table')).toBeNull();
  });
});
