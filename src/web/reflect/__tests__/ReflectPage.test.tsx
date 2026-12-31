import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReflectHistory, ReflectPayload } from '../reflectApi.ts';

const m = vi.hoisted(() => ({
  loadReflectHistory: vi.fn(), runReflect: vi.fn(), sendReflectFeedback: vi.fn(),
  loadReflectProposals: vi.fn(), approveReflect: vi.fn(), executeReflectWriteback: vi.fn(),
  persistReflectDraft: vi.fn(), searchReflections: vi.fn(), loadReflectSlo: vi.fn(),
}));
vi.mock('../reflectApi.ts', () => m);
vi.mock('../../shared/actionLog.ts', () => ({ uiLog: vi.fn() }));
// S2-4：审批入口按角色可见——只替换 useSessionContext，其余导出口保持真实（避免连带破坏 hostBridge 读会话号）
const session = vi.hoisted(() => ({ useSessionContext: vi.fn() }));
vi.mock('../../shared/session.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useSessionContext: session.useSessionContext,
}));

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
  session.useSessionContext.mockReturnValue({ sid: null, context: null, role: null, loading: false } as never);
  m.loadReflectHistory.mockResolvedValue({ reflect: [], feedback: [], runs: null });
  m.runReflect.mockResolvedValue(result);
  m.sendReflectFeedback.mockResolvedValue({ status: 'accepted' });
  m.loadReflectProposals.mockResolvedValue({ ok: true, approvals: [] });
  m.persistReflectDraft.mockResolvedValue({
    reflection_id: 'rfl_new', version: 1, kind: 'insight', status: 'draft', evidence_count: 1,
    evidence_strength: 'single', topic_key: 'k1', created: true, content_hash: 'h1',
  });
  m.searchReflections.mockResolvedValue({ scanned: 0, matched: 0, hits: [], method: 'local_lexical_v1' });
  m.loadReflectSlo.mockResolvedValue({
    ok: true,
    window: { days: 7, since: 0, until: 1 },
    sample: { attempts: 3, successes: 3, runs: 3, approvals: 0 },
    observation: { required_days: 7, days_observed: 2.5, since: 1, state: 'observing' },
    indicators: [{
      key: 'availability', label: '可用性', value: 1, unit: 'ratio', target: '≥99.5%', alert_when: '<95%',
      status: 'ok', samples: 3, basis: '测试口径',
    }],
    alerts: [],
    verdict: 'observe',
  });
});

async function openQuery() {
  render(<ReflectPage />);
  await waitFor(() => expect(m.loadReflectHistory).toHaveBeenCalled());
  fireEvent.change(screen.getByLabelText(/希望记忆反思回答什么/), { target: { value: '总结项目' } });
}

describe('记忆反思工作台页面', () => {
  it('使用上方页头、横向三页签，写回能力按审批口径标注', async () => {
    render(<ReflectPage />);
    await waitFor(() => expect(m.loadReflectHistory).toHaveBeenCalled());
    expect(screen.getByTestId('reflect-head')).toBeTruthy();
    expect(screen.getByRole('heading', { name: '记忆反思', level: 1 })).toBeTruthy();
    expect(screen.getByRole('navigation', { name: '反思子页面' })).toBeTruthy();
    for (const name of ['反思', '记录', '状态']) {
      expect(screen.getByRole('button', { name: new RegExp(`^${name}`) })).toBeTruthy();
    }
    expect(screen.queryByRole('button', { name: '导出结果' })).toBeNull();
    // 2026-12-31（4B）：默认档是「审批后写回」（出候选 → 签发审批 → 执行写回）；免人工审批的自动写回仍可选
    expect((screen.getByTestId('reflect-write-policy') as HTMLSelectElement).value).toBe('suggest_observation');
    expect(screen.getAllByText(/审批后写回/).length).toBeGreaterThan(0);
    expect(screen.getAllByText('免人工审批').length).toBeGreaterThan(0);
    expect(screen.getByText('提案审批与执行')).toBeTruthy();
    expect(screen.getAllByText('需登录').length).toBeGreaterThan(0);
  });

  it('状态页保留真实状态卡片（含 SLO 观察）、质量图例和角色边界', async () => {
    render(<ReflectPage />);
    await waitFor(() => expect(m.loadReflectHistory).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: '状态' }));
    const view = screen.getByTestId('reflect-status-view');
    expect(view.querySelectorAll('.reflect-grid-equal > .reflect-card')).toHaveLength(5);
    for (const title of ['数据质量口径', '角色与开放范围', '运行状态', '相关页面', 'SLO 观察（7 天窗口）']) {
      expect(within(view).getByText(title)).toBeTruthy();
    }
    // S6：SLO 面板真读；观察不足 7 天时判定必须是「观察中」，不能显示达标
    const sloHead = within(view).getByTestId('reflect-slo-head');
    expect(sloHead).toHaveTextContent('观察中');
    expect(sloHead).toHaveTextContent('2.5/7 天');
    expect(within(view).getByTestId('reflect-slo-table')).toHaveTextContent('可用性');
    expect(within(view).getByTestId('reflect-slo-alerts')).toHaveTextContent('不宣称 SLO 通过');
    for (const quality of ['实读', '模型上报', '推导', '估算', '不可用']) {
      expect(within(view).getByText(quality, { exact: true })).toBeTruthy();
    }
    // F3：派生记录队列已是自动过期/到期巡检，不再标「未开放」
    const approveRow = within(view).getByText('审批 / 执行').closest('tr');
    expect(approveRow).toHaveTextContent('需登录');
    expect(approveRow).toHaveTextContent('可用');
    expect(within(view).getByText('派生记录过期 / 到期巡检').closest('tr')).toHaveTextContent('自动');
    expect(within(view).getByTestId('reflect-role-note')).toHaveTextContent('共享项目审批需管理员');
    expect(within(view).queryByText('LLM_UNAVAILABLE')).toBeNull();
    expect(within(view).getByText(/失败与空结果分开呈现/)).toBeTruthy();
  });

  it('默认审批后写回，也保留自动落库与只读档；模型不可用时常驻提示', async () => {
    m.loadReflectHistory.mockResolvedValue(recordedHistory);
    await openQuery();
    // 2026-12-31（4B）：默认写策略 = suggest_observation（审批后写回：出候选 → 签发审批 → 执行写回）
    fireEvent.click(screen.getByTestId('reflect-run'));
    await waitFor(() => expect(m.runReflect).toHaveBeenCalledWith(expect.objectContaining({ write_policy: 'suggest_observation' })));
    // 自动落库（免审批）档仍可选，发 persist_observation
    m.runReflect.mockClear();
    fireEvent.change(screen.getByTestId('reflect-write-policy'), { target: { value: 'persist_observation' } });
    fireEvent.click(screen.getByTestId('reflect-run'));
    await waitFor(() => expect(m.runReflect).toHaveBeenCalledWith(expect.objectContaining({ write_policy: 'persist_observation' })));
    // 切回只读档后必须发 read_only，不许偷偷落库
    m.runReflect.mockClear();
    fireEvent.change(screen.getByTestId('reflect-write-policy'), { target: { value: 'read_only' } });
    fireEvent.click(screen.getByTestId('reflect-run'));
    await waitFor(() => expect(m.runReflect).toHaveBeenCalledWith(expect.objectContaining({ write_policy: 'read_only' })));
  });

  it('模型没接通 → 页面常驻提示「反思模型没有接通」，并指向参数页引擎', async () => {
    m.loadReflectHistory.mockResolvedValue({
      reflect: [{ request_id: 'req_model_down', action: 'reflect', ts: recordedAt, project_id: 'P1',
        detail: { ok: false, code: 'LLM_UNAVAILABLE', error: '未配置真实模型' } }],
      feedback: [], runs: [],
    });
    render(<ReflectPage />);
    const banner = await screen.findByTestId('reflect-model-down');
    expect(banner).toHaveTextContent('反思模型没有接通');
    expect(banner).toHaveTextContent('参数 → 模型引擎');
    expect(banner).toHaveTextContent('不会用模板或旧结论冒充');
  });

  it('查询只发真实只读参数，证据反馈写事件且结果时间来自审计', async () => {
    m.loadReflectHistory.mockResolvedValue(recordedHistory);
    await openQuery();
    fireEvent.change(screen.getByLabelText(/^项目$/), { target: { value: 'P1' } });
    fireEvent.click(screen.getByRole('button', { name: '开始反思' }));
    expect(await screen.findByTestId('reflect-result')).toHaveTextContent('真实模型返回的综合结论。');
    expect(m.runReflect).toHaveBeenCalledWith(expect.objectContaining({ query: '总结项目', project_id: 'P1', budget: 'medium' }));
    const expectedTime = new Date(recordedAt).toLocaleString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' });
    expect(screen.getByTestId('reflect-result')).toHaveTextContent(expectedTime);
    expect(screen.getByTestId('reflect-result')).toHaveTextContent('项目使用本地优先存储。');
    // S3-1 后按钮文案为 VERDICT_LABEL（confirm='有用'），逐证据一组
    fireEvent.click(screen.getByRole('button', { name: '有用' }));
    await waitFor(() => expect(m.sendReflectFeedback).toHaveBeenCalledWith(expect.objectContaining({ recall_id: 'req_reflect_ui', evidence_ref: 'E1', mem_id: 'm1', verdict: 'confirm' })));
    expect(await screen.findByRole('status')).toHaveTextContent('不可变审计');
  });

  it('模型不可用时只显示真实错误，不显示演示结果或伪造状态失败', async () => {
    m.runReflect.mockRejectedValueOnce(new Error('LLM_UNAVAILABLE：未配置真实模型'));
    await openQuery();
    fireEvent.click(screen.getByRole('button', { name: '开始反思' }));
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
    fireEvent.click(screen.getByRole('button', { name: '开始反思' }));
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

  it('失败审计带原因与耗时时如实显示，不用「失败原因未记录」糊过去', async () => {
    m.loadReflectHistory.mockResolvedValue({
      reflect: [{
        request_id: 'req_timeout', action: 'reflect', ts: recordedAt, project_id: 'P1',
        detail: {
          ok: false, code: 'TIMEOUT', latency_ms: 60_078,
          error: '模型调用超过 60000ms（模型 deepseek-v4，已调用 0 次）',
        },
      }],
      feedback: [],
    });
    render(<ReflectPage />);
    await waitFor(() => expect(m.loadReflectHistory).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: '状态' }));
    const view = screen.getByTestId('reflect-status-view');
    expect(within(view).getByText('模型调用超时', { exact: true })).toBeTruthy();
    // 毫秒译成人话；模型名与调用次数原样保留
    expect(view).toHaveTextContent('模型调用超过 60 秒（模型 deepseek-v4，已调用 0 次）');
    expect(view).toHaveTextContent('耗时 60.1 秒');
    expect(view).not.toHaveTextContent('失败原因未记录');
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
    fireEvent.click(screen.getByRole('button', { name: '开始反思' }));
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

  it('运行记录分页：默认每页 10 条，可翻页与切换每页条数', async () => {
    const many = Array.from({ length: 23 }, (_, i) => ({ ...run, request_id: `req_run_p${i}`, query: `问题 ${i + 1}` }));
    m.loadReflectHistory.mockResolvedValue({ reflect: [], feedback: [], runs: many });
    render(<ReflectPage />);
    await waitFor(() => expect(m.loadReflectHistory).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: /^记录/ }));

    const table = await screen.findByTestId('reflect-runs-table');
    expect(within(table).getAllByRole('row')).toHaveLength(11); // 表头 + 10 行
    expect(screen.getByTestId('pg-info')).toHaveTextContent('第 1 / 3 页');
    expect(screen.getByTestId('pg-size')).toHaveValue('10');
    expect(screen.getByTestId('reflect-runs-foot')).toHaveTextContent('显示 1–10 / 共 23 条');

    fireEvent.click(screen.getByTestId('pg-next'));
    expect(screen.getByTestId('pg-info')).toHaveTextContent('第 2 / 3 页');
    const page2 = within(screen.getByTestId('reflect-runs-table')).getAllByRole('row');
    expect(page2).toHaveLength(11);
    expect(page2[1]).toHaveTextContent('问题 11');

    fireEvent.click(screen.getByTestId('pg-page-3'));
    expect(screen.getByTestId('reflect-runs-foot')).toHaveTextContent('显示 21–23 / 共 23 条');
    expect(within(screen.getByTestId('reflect-runs-table')).getAllByRole('row')).toHaveLength(4);

    fireEvent.change(screen.getByTestId('pg-size'), { target: { value: '20' } });
    expect(screen.getByTestId('pg-info')).toHaveTextContent('第 1 / 2 页');
    expect(within(screen.getByTestId('reflect-runs-table')).getAllByRole('row')).toHaveLength(21);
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

  it('F3：运行记录为空但审计有历史 → 审计兜底 + 明示「不回填」，不伪造完整回答', async () => {
    m.loadReflectHistory.mockResolvedValue({ reflect: recordedHistory.reflect, feedback: [], runs: [] });
    render(<ReflectPage />);
    await waitFor(() => expect(m.loadReflectHistory).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: /^记录/ }));

    const note = await screen.findByTestId('reflect-runs-audit-fallback');
    expect(note).toHaveTextContent('不会回填');
    expect(screen.getByText('总结项目', { exact: false })).toBeTruthy();
    // 审计不是运行记录：不得出现可回放记录表格，也不得出现伪造的完整回答
    expect(screen.queryByTestId('reflect-runs-table')).toBeNull();
    expect(screen.queryByText('本机还没有运行记录')).toBeNull();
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

// ── S2-4：页面建议 / 审批（角色可见 + 越权禁用 + 签发→执行链路）───────────────
const suggested: ReflectPayload = {
  ...result,
  writeback: { status: 'suggested', proposal_ids: ['rp_req_reflect_ui'], reflection_ids: [], approval_id: null, audit_id: null },
};
const privateSuggested: ReflectPayload = { ...suggested, project_id: 'P-u1' };
const issued = {
  ok: true as const, approval_id: 'apv_ui_1', proposal_id: 'rp_req_reflect_ui', proposal_hash: 'a'.repeat(64),
  project_id: 'P1', subject: 'user:u1', risk: 'low' as const, inference_marked: false, evidence_count: 2,
  issued_at: 1000, expires_at: 1000 + 15 * 60 * 1000,
};

function signedInAs(role: 'admin' | 'member', user_id = 'u1') {
  session.useSessionContext.mockReturnValue({ sid: 'sid', context: { user_id }, role, loading: false } as never);
}

async function runSuggested(payload: ReflectPayload = suggested) {
  m.runReflect.mockResolvedValue(payload);
  await openQuery();
  fireEvent.click(screen.getByRole('button', { name: '开始反思' }));
  return screen.findByTestId('reflect-writeback-suggested');
}

describe('记忆反思页面 · 建议与审批（S2-4）', () => {
  it('管理员可签发：签发→执行两步都真调用，通知区分首写与重放', async () => {
    signedInAs('admin');
    m.approveReflect.mockResolvedValue(issued);
    m.executeReflectWriteback.mockResolvedValue({
      ok: true, status: 'persisted', approval_id: 'apv_ui_1', reflection_id: 'refl_abcd1234',
      replayed: false, project_id: 'P1', source_run_id: 'req_reflect_ui',
    });
    const panel = await runSuggested();
    const button = within(panel).getByTestId('reflect-approve') as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    expect(button.textContent).toContain('签发审批并执行写回');
    expect(panel).toHaveTextContent('管理员可签发');

    fireEvent.click(button);
    await waitFor(() => expect(m.approveReflect).toHaveBeenCalledWith({ run_id: 'req_reflect_ui' }));
    await waitFor(() => expect(m.executeReflectWriteback).toHaveBeenCalledWith({ approval_id: 'apv_ui_1' }));
    expect(await screen.findByRole('status')).toHaveTextContent('已单次消费');
  });

  it('重放同一审批时通知写明同键重放零新增，不假装又写了一条', async () => {
    signedInAs('admin');
    m.approveReflect.mockResolvedValue(issued);
    m.executeReflectWriteback.mockResolvedValue({
      ok: true, status: 'persisted', approval_id: 'apv_ui_1', reflection_id: 'refl_abcd1234',
      replayed: true, project_id: 'P1', source_run_id: 'req_reflect_ui',
    });
    const panel = await runSuggested();
    fireEvent.click(within(panel).getByTestId('reflect-approve'));
    expect(await screen.findByRole('status')).toHaveTextContent('同键重放零新增');
  });

  it('成员对共享项目：签发按钮禁用并写明需管理员，不发越权请求', async () => {
    signedInAs('member');
    const panel = await runSuggested();
    const button = within(panel).getByTestId('reflect-approve') as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.textContent).toContain('需管理员 / 私有项目 owner');
    expect(panel).toHaveTextContent('共享项目需管理员；私有项目需 owner');
    fireEvent.click(button);
    expect(m.approveReflect).not.toHaveBeenCalled();
  });

  it('成员对本人私有项目：签发按钮可用（owner 口径）', async () => {
    signedInAs('member', 'u1');
    const panel = await runSuggested(privateSuggested);
    expect((within(panel).getByTestId('reflect-approve') as HTMLButtonElement).disabled).toBe(false);
  });

  it('未登录：签发按钮禁用且写明未登录不可签发', async () => {
    const panel = await runSuggested();
    expect((within(panel).getByTestId('reflect-approve') as HTMLButtonElement).disabled).toBe(true);
    expect(panel).toHaveTextContent('未登录不可签发');
  });

  it('签发被服务端拒绝时如实显示错误码，不留「已写回」假状态', async () => {
    signedInAs('admin');
    m.approveReflect.mockRejectedValue(new Error('APPROVAL_FORBIDDEN：共享项目需管理员签发审批'));
    const panel = await runSuggested();
    fireEvent.click(within(panel).getByTestId('reflect-approve'));
    expect(await screen.findByRole('alert')).toHaveTextContent('共享项目需管理员签发审批');
    expect(m.executeReflectWriteback).not.toHaveBeenCalled();
    expect(screen.queryByTestId('reflect-writeback-persisted')).toBeNull();
  });

  it('已签发待执行清单按角色标注可见范围，并给出 hash 前 12 位、证据、风险与到期时间', async () => {
    signedInAs('member');
    m.loadReflectProposals.mockResolvedValue({
      ok: true,
      approvals: [{
        approval_id: 'apv_ui_1', project_id: 'P-u1', proposal_hash: 'abcdef123456' + 'f'.repeat(52),
        policy_version: 'reflect.policy.v1', action: 'persist_observation', subject: 'user:u1',
        source_run_id: 'req_reflect_ui', issued_at: 1000, expires_at: 1000 + 15 * 60 * 1000,
        consumed_at: null, consumed_by: null,
        risk: 'high', evidence_count: 3, inference_marked: true, orphan_write: false,
      }],
    });
    render(<ReflectPage />);
    await waitFor(() => expect(m.loadReflectProposals).toHaveBeenCalled());
    const card = await screen.findByTestId('reflect-approvals-card');
    expect(card).toHaveTextContent('本人签发');
    const row = await screen.findByTestId('reflect-approval-apv_ui_1');
    expect(row).toHaveTextContent('abcdef123456');
    expect(row).not.toHaveTextContent('f'.repeat(52)); // 只给前 12 位，不铺全量 hash
    expect(row).toHaveTextContent('P-u1');
    // G15：证据与风险必须可见，且推断类要标出来
    expect(row).toHaveTextContent('3 条证据');
    expect(row).toHaveTextContent('风险高');
    expect(row).toHaveTextContent('含推断');
  });

  it('G15 缺源运行时如实说「风险未知 / 证据未知」，不冒充低风险', async () => {
    signedInAs('admin');
    m.loadReflectProposals.mockResolvedValue({
      ok: true,
      approvals: [{
        approval_id: 'apv_ui_2', project_id: 'P1', proposal_hash: 'a'.repeat(64),
        policy_version: 'reflect.policy.v1', action: 'persist_observation', subject: 'user:u1',
        source_run_id: null, issued_at: 1000, expires_at: 2000,
        consumed_at: null, consumed_by: null,
        risk: null, evidence_count: null, inference_marked: null, orphan_write: null,
      }],
    });
    render(<ReflectPage />);
    await waitFor(() => expect(m.loadReflectProposals).toHaveBeenCalled());
    const row = await screen.findByTestId('reflect-approval-apv_ui_2');
    expect(row).toHaveTextContent('风险未知');
    expect(row).toHaveTextContent('证据未知');
    expect(row).not.toHaveTextContent('风险低');
  });
});

// ── OPT-4：页面层接线（存为草稿 / 反思库检索 / 草稿与弱证据标签）───────────────
describe('OPT-4 反思库页面', () => {
  const libraryRun = {
    request_id: 'req_lib', audit_id: 'req_lib', project_id: 'P1', user_id: 'u1',
    query: '总结权重建议', answer: '建议把召回权重微调后观察一周。',
    conclusions: [], uncertainties: [], conflicts: [],
    based_on: [{ ref: 'E1', mem_id: 'm1', layer: 'L2', version: 1, content_hash: 'h', excerpt: '权重', recall_request_id: 'r1', score: 0.9, matched_terms: ['权重'] }],
    usage: result.usage, budget_level: 'medium' as const,
    prompt_version: 'reflect.prompt.v1', policy_version: 'reflect.policy.v1',
    model: { model: 'reflect-test', tier: 'free' as const },
    status: 'ok' as const, error_code: null, echo_pre_hash: null, echo_final_hash: null,
    created_at: recordedAt, expires_at: null,
  };

  async function openRunDetail() {
    m.loadReflectHistory.mockResolvedValue({ reflect: [], feedback: [], runs: [libraryRun] });
    render(<ReflectPage />);
    await waitFor(() => expect(m.loadReflectHistory).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: /^记录/ }));
    fireEvent.click(await screen.findByTestId('reflect-run-req_lib'));
    return screen.findByTestId('reflect-run-detail');
  }

  it('OPT-4：未登录时「存为草稿」禁用并写明原因，不静默失败', async () => {
    const detail = await openRunDetail();
    const btn = within(detail).getByTestId('reflect-draft-persist') as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    expect(within(detail).getByTestId('reflect-draft-hint')).toHaveTextContent('仅管理员可落稿');
    fireEvent.click(btn);
    expect(m.persistReflectDraft).not.toHaveBeenCalled();
  });

  it('OPT-4：管理员点击存草稿 → 调 reflect:persist（run_id + 类型），成功显示草稿号与证据数', async () => {
    signedInAs('admin');
    const detail = await openRunDetail();
    fireEvent.change(within(detail).getByTestId('reflect-draft-kind'), { target: { value: 'pitfall' } });
    fireEvent.click(within(detail).getByTestId('reflect-draft-persist'));
    expect(m.persistReflectDraft).toHaveBeenCalledWith({ run_id: 'req_lib', kind: 'pitfall' });
    const ok = await within(detail).findByTestId('reflect-draft-ok');
    expect(ok).toHaveTextContent('已新建草稿');
    expect(ok).toHaveTextContent('rfl_new');
    expect(ok).toHaveTextContent('1 条证据');
  });

  it('OPT-4：服务端拒绝（如 writeback=off）→ 原样显示原因，不冒充成功', async () => {
    signedInAs('admin');
    m.persistReflectDraft.mockRejectedValue(new Error('E_WRITEBACK_OFF：反思写回策略为 off（只读），不允许落稿'));
    const detail = await openRunDetail();
    fireEvent.click(within(detail).getByTestId('reflect-draft-persist'));
    await waitFor(() => expect(within(detail).queryByTestId('reflect-draft-ok')).toBeNull());
    expect(detail).toHaveTextContent('不允许落稿');
  });

  it('OPT-4：反思库检索默认不含草稿；结果行显示草稿/弱证据标签与证据数徽标', async () => {
    m.searchReflections.mockResolvedValue({
      scanned: 12, matched: 1, method: 'local_lexical_v1',
      hits: [{
        reflection_id: 'rfl_hit', version: 2, kind: 'insight', status: 'draft', title: '召回权重建议',
        excerpt: '建议把召回权重微调后观察一周。', truncated: false, score: 0.83,
        match_terms: ['召回', '权重'], evidence_refs: ['E1'], evidence_count: 1,
        evidence_strength: 'single', topic_key: 'k1', updated_at: recordedAt,
      }],
    });
    render(<ReflectPage />);
    await waitFor(() => expect(m.loadReflectHistory).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: /^记录/ }));
    fireEvent.click(screen.getByRole('tab', { name: '反思库' }));
    fireEvent.change(screen.getByTestId('reflect-library-project'), { target: { value: 'P1' } });
    fireEvent.change(screen.getByTestId('reflect-library-query'), { target: { value: '召回 权重' } });
    fireEvent.click(screen.getByTestId('reflect-library-search'));
    expect(m.searchReflections).toHaveBeenCalledWith({ project_id: 'P1', query: '召回 权重', limit: 20, include_drafts: false });
    const row = await screen.findByTestId('reflect-library-hit-rfl_hit');
    expect(row).toHaveTextContent('召回权重建议');
    expect(row).toHaveTextContent('草稿');
    expect(row).toHaveTextContent('弱证据');
    expect(row).toHaveTextContent('1 条');
    expect(row).toHaveTextContent('召回、权重');
    expect(screen.getByText(/扫描 12 条 · 命中 1 条/)).toBeTruthy();
  });

  it('OPT-4：空关键词不检索并提示；零命中如实写扫描/命中数', async () => {
    render(<ReflectPage />);
    await waitFor(() => expect(m.loadReflectHistory).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: /^记录/ }));
    fireEvent.click(screen.getByRole('tab', { name: '反思库' }));
    fireEvent.click(screen.getByTestId('reflect-library-search'));
    expect(m.searchReflections).not.toHaveBeenCalled();
    expect(screen.getByText('请输入检索关键词')).toBeTruthy();

    m.searchReflections.mockResolvedValue({ scanned: 9, matched: 0, hits: [], method: 'local_lexical_v1' });
    fireEvent.change(screen.getByTestId('reflect-library-query'), { target: { value: '不存在的词' } });
    fireEvent.click(screen.getByTestId('reflect-library-search'));
    expect(await screen.findByText('没有匹配「不存在的词」的反思')).toBeTruthy();
    expect(screen.getByText(/扫描 9 条、词法命中 0 条/)).toBeTruthy();
  });
});
