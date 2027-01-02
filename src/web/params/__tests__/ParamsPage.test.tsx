import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ParamsPage } from '../ParamsPage.tsx';
import { DevPanel } from '../DevPanel.tsx';
import { DEFAULT_DEV } from '../defaults.ts';
import { coreLoadParams, coreSaveParams } from '../coreParams.ts';
import { getHostProxyAccounting } from '../../hostLlm.ts';
import { getKernelStorage, resetKernelForTests } from '../../kernel.ts';

describe('ParamsPage (P5-T4 编排)', () => {
  it('挂载渲染三区块', async () => {
    render(<ParamsPage />);
    expect(screen.getByTestId('params-page')).toBeInTheDocument();
    expect(screen.getByTestId('normal-config')).toBeInTheDocument();
    expect(screen.getByTestId('kb-table')).toBeInTheDocument();
    expect(screen.getByTestId('dev-panel')).toBeInTheDocument();
    // 默认值（规格表：中/数月/开/重要）——等挂载回填（无快照 → 默认）稳定后断言
    await waitFor(() => expect(screen.getByTestId('speed-mid')).toBeChecked());
    expect(screen.getByTestId('retention-months')).toBeChecked();
    expect(screen.getByTestId('auto-organize')).toBeChecked();
    expect(screen.getByTestId('importance-important')).toBeChecked();
    // 2026-11-21：LLM 精炼引擎已整块迁到「模型与成本 → 引擎」，参数页不再挂载
    expect(screen.queryByTestId('llm-engine-card')).toBeNull();
  });

  it('回显与闭环组：标题含「回声 / 生命周期自动」入口词（2027-01-01 可发现性）', async () => {
    render(<ParamsPage />);
    const head = screen.getByTestId('param-group-echo-loop');
    expect(head).toHaveTextContent('回显与闭环（回声 / 生命周期自动）');
  });

  it('反思独立页签：反思卡只挂在「反思」页签内', async () => {
    render(<ParamsPage />);
    expect(screen.getByTestId('params-tab-2')).toHaveTextContent('反思');
    expect(screen.getByTestId('params-pane-2')).toHaveAttribute('hidden');
    expect(screen.getByTestId('param-group-reflect').closest('[data-testid="params-pane-2"]')).not.toBeNull();

    fireEvent.click(screen.getByTestId('params-tab-2'));
    expect(screen.getByTestId('params-pane-2')).not.toHaveAttribute('hidden');
  });

  it('改档位 → 待保存列表 + 保存 toast（G6 request_id，内核回执驱动）', async () => {
    render(<ParamsPage />);
    await waitFor(() => expect(screen.getByTestId('speed-mid')).toBeChecked());
    fireEvent.click(screen.getByTestId('speed-fast'));
    expect(screen.getByTestId('changed-list')).toHaveTextContent(/遗忘速度=快/);
    fireEvent.click(screen.getByTestId('save-btn'));
    await waitFor(() => expect(screen.getByTestId('toast')).toHaveTextContent('已保存全局参数'));
  });

  it('权重和≠1 时保存被拦截', async () => {
    render(<ParamsPage />);
    await waitFor(() => expect(screen.getByTestId('speed-mid')).toBeChecked());
    fireEvent.change(screen.getByTestId('w-w_f'), { target: { value: '0.5' } });
    expect(screen.getByTestId('w-sum')).toHaveTextContent(/须为 1.0|和 1.35/);
    fireEvent.click(screen.getByTestId('save-btn'));
    await waitFor(() => expect(screen.getByTestId('toast')).toHaveTextContent(/拦截/));
  });

  it('关自动整理出现提醒但允许保存', async () => {
    render(<ParamsPage />);
    await waitFor(() => expect(screen.getByTestId('speed-mid')).toBeChecked());
    fireEvent.click(screen.getByTestId('auto-organize'));
    expect(screen.getByTestId('save-warnings')).toHaveTextContent(/自动整理/);
    expect(screen.queryByTestId('save-errors')).toBeNull();
    fireEvent.click(screen.getByTestId('save-btn'));
    await waitFor(() => expect(screen.getByTestId('toast')).toHaveTextContent(/已保存全局参数/));
  });

  it('T6：hybrid 缺省开 / MMR 缺省关；关语义召回只提醒、不拦截', async () => {
    render(<ParamsPage />);
    await waitFor(() => expect(screen.getByTestId('speed-mid')).toBeChecked());
    expect(screen.getByTestId('hybrid-enabled')).toBeChecked();
    expect(screen.getByTestId('hybrid-mmr')).not.toBeChecked();
    fireEvent.click(screen.getByTestId('hybrid-enabled'));
    expect(screen.getByTestId('hybrid-enabled')).not.toBeChecked();
    expect(screen.getByTestId('save-warnings')).toHaveTextContent(/语义召回/);
    expect(screen.queryByTestId('save-errors')).toBeNull();
    fireEvent.click(screen.getByTestId('hybrid-enabled'));
    expect(screen.getByTestId('hybrid-mmr')).toBeInTheDocument();
  });

  it('跟随壳层深色主题：挂载即设置 html[data-theme="dark"]', () => {
    // 批次55：深色主题适配正向断言
    localStorage.setItem('memdesk.shell.theme.v1', 'dark');
    try {
      render(<ParamsPage />);
      expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    } finally {
      localStorage.setItem('memdesk.shell.theme.v1', 'light');
      document.documentElement.removeAttribute('data-theme');
    }
  });
});

describe('ParamsPage × 内核持久化（preference 快照）', () => {
  it('保存 → 快照落内核（version 单调）；重挂载回填保存值', async () => {
    const first = render(<ParamsPage />);
    await waitFor(() => expect(screen.getByTestId('speed-mid')).toBeChecked());
    fireEvent.click(screen.getByTestId('speed-fast'));
    fireEvent.click(screen.getByTestId('save-btn'));
    await waitFor(() => expect(screen.getByTestId('toast')).toHaveTextContent('已保存全局参数'));
    first.unmount();

    // 快照真写内核（getPrefs 口径：preference + user_id=system）
    const saved = await coreLoadParams();
    expect(saved).not.toBeNull();
    expect(saved!.cfg.forget_speed).toBe('fast');
    // 再保存一次 → 版本单调（快照可反复更新）
    const again = await coreSaveParams(saved!.cfg, saved!.kbs, saved!.dev, 'req_px');
    expect(again.version).toBeGreaterThanOrEqual(2);

    // 重挂载 → 回填快照值（speed-fast 选中而非默认 mid）
    render(<ParamsPage />);
    await waitFor(() => expect((screen.getByTestId('speed-fast') as HTMLInputElement).checked).toBe(true));
  });
});

describe('ParamsPage × 反代理单价/配额（批次48 A16）', () => {
  it('填写 → 保存快照 → 重挂载回填；未填写如实「未设置」，内核 provider 同口径', async () => {
    resetKernelForTests();
    const first = render(<ParamsPage />);
    await waitFor(() => expect(screen.getByTestId('speed-mid')).toBeChecked());
    expect(screen.getByTestId('proxy-price')).toHaveValue(null);
    expect(screen.getByTestId('proxy-quota')).toHaveValue(null);

    fireEvent.change(screen.getByTestId('proxy-price'), { target: { value: '0.02' } });
    fireEvent.change(screen.getByTestId('proxy-quota'), { target: { value: '5000' } });
    expect(screen.getByTestId('changed-list')).toHaveTextContent(/中转单价/);
    expect(screen.getByTestId('changed-list')).toHaveTextContent(/中转每日上限/);
    fireEvent.click(screen.getByTestId('save-btn'));
    await waitFor(() => expect(screen.getByTestId('toast')).toHaveTextContent('已保存全局参数'));
    // 保存即刻把新值交给内核 provider（不依赖后续 reload；写路径 routeProxy 同口径）
    expect(getHostProxyAccounting()).toEqual({ price_cny_per_kcall: 0.02, daily_quota: 5000 });
    first.unmount();

    // 真落账本（刷新/重启回读同一路径）
    const saved = await coreLoadParams();
    expect(saved!.cfg.proxy_price_cny_per_kcall).toBe(0.02);
    expect(saved!.cfg.proxy_daily_quota).toBe(5000);
    // 渲染层内核 provider 收到同一份值（写路径 routeProxy 口径）
    expect(getHostProxyAccounting()).toEqual({ price_cny_per_kcall: 0.02, daily_quota: 5000 });

    render(<ParamsPage />);
    await waitFor(() => expect((screen.getByTestId('proxy-price') as HTMLInputElement).value).toBe('0.02'));
    expect((screen.getByTestId('proxy-quota') as HTMLInputElement).value).toBe('5000');
  });
});

describe('ParamsPage × 成本单价（批次11）', () => {
  it('设置单价 → 保存快照 → 重挂载回填；清空 = 未设置', async () => {
    resetKernelForTests();
    const first = render(<ParamsPage />);
    await waitFor(() => expect(screen.getByTestId('speed-mid')).toBeChecked());
    expect(screen.getByTestId('cost-price')).toHaveValue(null); // 默认未设置（空）

    fireEvent.change(screen.getByTestId('cost-price'), { target: { value: '10' } });
    expect(screen.getByTestId('changed-list')).toHaveTextContent(/成本单价/);
    fireEvent.click(screen.getByTestId('save-btn'));
    await waitFor(() => expect(screen.getByTestId('toast')).toHaveTextContent('已保存全局参数'));
    first.unmount();

    expect((await coreLoadParams())!.cfg.cost_cny_per_mtok).toBe(10);

    render(<ParamsPage />);
    await waitFor(() => expect(screen.getByTestId('cost-price')).toHaveValue(10));
    fireEvent.change(screen.getByTestId('cost-price'), { target: { value: '' } });
    fireEvent.click(screen.getByTestId('save-btn'));
    await waitFor(() => expect(screen.getByTestId('toast')).toHaveTextContent('已保存全局参数'));
    expect((await coreLoadParams())!.cfg.cost_cny_per_mtok).toBeNull();
  });

  it('负单价 → 保存被拦截', async () => {
    resetKernelForTests();
    render(<ParamsPage />);
    await waitFor(() => expect(screen.getByTestId('speed-mid')).toBeChecked());
    fireEvent.change(screen.getByTestId('cost-price'), { target: { value: '-1' } });
    expect(screen.getByTestId('save-errors')).toHaveTextContent(/成本单价不可为负/);
    fireEvent.click(screen.getByTestId('save-btn'));
    await waitFor(() => expect(screen.getByTestId('toast')).toHaveTextContent(/拦截/));
  });

  it('旧快照（无 cost 字段）→ 加载归一为 null', async () => {
    resetKernelForTests();
    await getKernelStorage().putMemory({
      mem_id: 'mem_legacy_params', project_id: 'P_SYSTEM', user_id: 'system',
      enterprise_id: 'e1', team_id: 't1', category: 'preference', layer: 'L2',
      content: 'params:v1:{"cfg":{"auto_organize":true},"kbs":[],"dev":{}}',
      decay_class: 'hot', pinned: true, locked: false, version: 1, created_at: 1,
    });
    const loaded = await coreLoadParams();
    expect(loaded).not.toBeNull();
    expect(loaded!.cfg.cost_cny_per_mtok).toBeNull();
  });

  it('T6：旧快照（无 hybrid 字段）→ 加载归一为「开 / MMR 关」（与主进程同口径）', async () => {
    resetKernelForTests();
    await getKernelStorage().putMemory({
      mem_id: 'mem_legacy_params_hybrid', project_id: 'P_SYSTEM', user_id: 'system',
      enterprise_id: 'e1', team_id: 't1', category: 'preference', layer: 'L2',
      content: 'params:v1:{"cfg":{"auto_organize":true},"kbs":[],"dev":{}}',
      decay_class: 'hot', pinned: true, locked: false, version: 1, created_at: 1,
    });
    const loaded = await coreLoadParams();
    expect(loaded).not.toBeNull();
    expect(loaded!.cfg.hybrid_enabled).toBe(true);
    expect(loaded!.cfg.hybrid_mmr).toBe(false);
  });
});

describe('ParamsPage × 内核加载三态（批次25 P0-7）', () => {
  afterEach(() => vi.restoreAllMocks());

  it('内核不可达 → 显示内核原因与重试，绝不把默认值冒充成已保存参数', async () => {
    vi.spyOn(await import('../coreParams.ts'), 'coreLoadParams')
      .mockRejectedValue(new Error('E_IPC_TIMEOUT 宿主桥 3s 未回话'));
    render(<ParamsPage />);
    await waitFor(() => expect(screen.getByTestId('kernel-error')).toBeInTheDocument());
    expect(screen.getByTestId('kernel-error-reason')).toHaveTextContent('本机服务响应超时，请重试');
    expect(screen.getByTestId('kernel-error-reason').textContent).not.toContain('E_IPC_TIMEOUT');
    expect(screen.queryByTestId('params-default')).not.toBeInTheDocument();
    expect(screen.queryByTestId('params-from-kernel')).not.toBeInTheDocument();
  });

  it('真空账本（读到但无快照）→ 诚实标注「默认值」，不显示错误卡', async () => {
    resetKernelForTests();
    render(<ParamsPage />);
    await waitFor(() => expect(screen.getByTestId('params-default')).toBeInTheDocument());
    expect(screen.getByTestId('params-default')).toHaveTextContent('默认值');
    expect(screen.queryByTestId('kernel-error')).not.toBeInTheDocument();
  });
});

describe('ParamsPage × 场景分组与摘要（批次63）', () => {
  it('五组真实场景 + 摘要读数（参数量/最近保存/生效范围/未保存）+ 默认与来源说明', async () => {
    resetKernelForTests();
    render(<ParamsPage />);
    await waitFor(() => expect(screen.getByTestId('speed-mid')).toBeChecked());

    expect(screen.getByTestId('sum-param-count')).toHaveTextContent('26');
    for (const g of ['recall', 'growth', 'sync', 'audit', 'cost', 'data', 'backup', 'shell', 'reflect']) {
      expect(screen.getByTestId(`param-group-${g}`)).toBeInTheDocument();
    }
    // 分组写明来源/默认值，不是平铺字段
    expect(screen.getByTestId('param-group-recall').textContent).toContain('宿主配置');
    // 2026-12-16 用户要求：界面只用人话，不得出现 growth:v1 / param_save / L0 这类内部名
    expect(screen.getByTestId('param-group-growth').textContent).toContain('每 6 小时自动整理');
    expect(screen.getByTestId('param-group-sync').textContent).toContain('原文库不同步');
    expect(screen.getByTestId('param-group-cost').textContent).toContain('与成本页共用同一份设置');
    expect(screen.getByTestId('sum-dirty')).toHaveTextContent('与已保存设置一致');
    // 整页可见文本不得含内部参数名 / 命名空间 / IPC 包装
    const txt = document.body.textContent ?? '';
    for (const bad of ['growth:v1', 'params:v1', 'param_save', 'share_write', 'policyFor', 'Error invoking remote method']) {
      expect(txt).not.toContain(bad);
    }

    fireEvent.click(screen.getByTestId('speed-fast'));
    expect(screen.getByTestId('sum-dirty')).toHaveTextContent('已修改未保存');
    expect(screen.getByTestId('sum-dirty')).toHaveTextContent('1');
    // LLM 精炼引擎只在大模型页，参数页不重复
    expect(screen.queryByTestId('llm-engine-card')).toBeNull();
  });

  it('保存成功 → 摘要持久显示已保存版本与时间，未保存归零', async () => {
    resetKernelForTests();
    render(<ParamsPage />);
    await waitFor(() => expect(screen.getByTestId('speed-mid')).toBeChecked());
    fireEvent.click(screen.getByTestId('speed-fast'));
    fireEvent.click(screen.getByTestId('save-btn'));
    await waitFor(() => expect(screen.getByTestId('params-receipt')).toHaveTextContent(/已保存 · 第 \d+ 版/));
    const receipt = screen.getByTestId('params-receipt').textContent ?? '';
    expect(receipt).not.toMatch(/req_/);
    expect(screen.getByTestId('sum-dirty')).toHaveTextContent('与已保存设置一致');
  });

  it('保存失败 → 只说人话原因（不带 E_XXX 错误码），不伪造成已保存', async () => {
    resetKernelForTests();
    render(<ParamsPage />);
    await waitFor(() => expect(screen.getByTestId('speed-mid')).toBeChecked());
    vi.spyOn(await import('../coreParams.ts'), 'coreSaveParams')
      .mockRejectedValue(Object.assign(new Error('账本已锁'), { code: 'E_LEDGER_LOCKED' }));
    fireEvent.click(screen.getByTestId('save-btn'));
    await waitFor(() => expect(screen.getByTestId('params-save-error')).toHaveTextContent('账本暂时被占用，请稍后重试'));
    expect(screen.getByTestId('params-save-error').textContent).not.toContain('E_LEDGER_LOCKED');
    expect(screen.getByTestId('params-receipt').textContent).toContain('保存失败');
  });
});

describe('DevPanel (T3)', () => {
  it('默认展开，直接可见高级选项', () => {
    render(<DevPanel dev={DEFAULT_DEV} onChange={() => {}} />);
    expect(screen.getByTestId('dev-panel')).toHaveAttribute('open');
    expect(screen.getByText(/高级选项/)).toBeInTheDocument();
    expect(screen.getByTestId('w-w_f')).toHaveValue(0.35);
    expect(screen.getByTestId('payload-soft')).toHaveValue(1500);
    expect(screen.getByTestId('n-days')).toHaveValue(90);
    expect(screen.getByTestId('level-mapping')).toHaveTextContent(/等级 5 永不清除/);
  });
});

// 2027-01-01（用户事故）：全局保存此前不落回显卡改动——T1 切了下拉点全局保存只落快照。
// 钉住：有回显未保存改动时全局保存一并冲刷，toast 明示；无改动时文案不变。
describe('ParamsPage · 全局保存冲刷回显闭环（2027-01-01）', () => {
  beforeEach(() => { vi.restoreAllMocks(); resetKernelForTests(); });

  it('无回显改动：全局保存 toast 仍为「已保存全局参数」', async () => {
    render(<ParamsPage />);
    await waitFor(() => expect(screen.getByTestId('speed-mid')).toBeChecked());
    fireEvent.click(screen.getByTestId('speed-fast'));
    fireEvent.click(screen.getByTestId('save-btn'));
    await waitFor(() => expect(screen.getByTestId('toast')).toHaveTextContent('已保存全局参数'));
  });

  it('有回显未保存改动：全局保存冲刷后 toast 为「已保存全局参数（含回显闭环开关）」', async () => {
    render(<ParamsPage />);
    await waitFor(() => expect(screen.getByTestId('speed-mid')).toBeChecked());
    // 直接在回显卡里改 T1（真实冒烟路径：切下拉 → 点页头保存）
    fireEvent.change(screen.getByTestId('echo-t1'), { target: { value: 'active' } });
    expect(screen.getByTestId('echo-dirty')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('speed-fast'));
    fireEvent.click(screen.getByTestId('save-btn'));
    await waitFor(() => expect(screen.getByTestId('toast')).toHaveTextContent('已保存全局参数（含回显闭环开关）'));
    // 冲刷后 dirty 提示消失（改动已落 growth 账本）
    await waitFor(() => expect(screen.queryByTestId('echo-dirty')).toBeNull());
  });

  it('冲刷失败：toast 明示「回显闭环开关保存失败」+ 原因', async () => {
    render(<ParamsPage />);
    await waitFor(() => expect(screen.getByTestId('speed-mid')).toBeChecked());
    // 不经过页面：模拟卡保存失败场景——先注册一个必然失败的 flush
    const mod = await import('../echoLoopPendingSave.ts');
    mod.registerEchoLoopFlush(async () => ({ ok: false, error: '需要登录后操作（会话已过期）' }));
    fireEvent.click(screen.getByTestId('speed-fast'));
    fireEvent.click(screen.getByTestId('save-btn'));
    await waitFor(() => expect(screen.getByTestId('toast')).toHaveTextContent(/回显闭环开关保存失败/));
    mod.registerEchoLoopFlush(null);
  });
});
