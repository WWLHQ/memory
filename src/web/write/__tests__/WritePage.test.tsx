import { beforeEach, describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { WritePage } from '../WritePage.tsx';
import { getKernelStorage, resetKernelForTests, setKernelL0ForTests } from '../../kernel.ts';
import { createTestVault, TEST_ADMIN_ID } from '../../../core/memagent/__tests__/l0Kit.ts';
import { SESSION_STORAGE_KEY } from '../../../shared/sessionKey.ts';

describe('WritePage 集成（T5）', () => {
  // 写入必须先有 L0 写密钥（§4.4.4）：注入真 L0Vault（管理密码设置即解锁写密钥）
  beforeEach(async () => {
    resetKernelForTests();
    const { vault } = await createTestVault();
    setKernelL0ForTests({ l0: vault, l0Admin: vault });
  });
  it('渲染表单与标题', () => {
    render(<WritePage />);
    expect(screen.getByTestId('write-page')).toBeInTheDocument();
    expect(screen.getByTestId('write-form')).toBeInTheDocument();
  });

  it('写入契约：category 走 spec 统一映射、source 进 source_kind 不污染 source_agent、标签落库', async () => {
    render(<WritePage />);
    fireEvent.change(screen.getByTestId('f-category'), { target: { value: 'project' } });
    fireEvent.change(screen.getByTestId('f-source'), { target: { value: 'mcp' } });
    const text = '项目规则：发布必须使用 Node 22 LTS，部署窗口每周二 10:00';
    fireEvent.change(screen.getByTestId('write-content'), { target: { value: text } });
    await waitFor(() => expect(screen.getByTestId('suggest-Node')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('suggest-Node'));
    fireEvent.click(screen.getByTestId('submit'));
    await waitFor(() => expect(screen.getByTestId('receipt')).toBeInTheDocument());

    const storage = getKernelStorage();
    const mems = await storage.listMemories({ project_id: 'P1' });
    const mem = mems.find((m) => m.content.includes('Node 22 LTS'));
    expect(mem?.category).toBe('insight');
    expect(mem?.tags).toContain('Node');
    const audits = await storage.queryAudit({ action: 'write' });
    const row = audits.find((a) => (a.detail as Record<string, unknown> | undefined)?.mem_id === mem?.mem_id);
    const detail = (row?.detail ?? {}) as Record<string, unknown>;
    expect(detail.source_kind).toBe('mcp');
    expect(detail.source_agent).toBeUndefined();
  });

  it('最近写入：真实落库行显示中文结果与层名，不把审计原始 dedup 漏上屏', async () => {
    render(<WritePage />);
    fireEvent.change(screen.getByTestId('write-content'), { target: { value: '最近写入校验：发布前必须跑完整回归，保留 10 分钟超时' } });
    fireEvent.click(screen.getByTestId('submit'));
    await waitFor(() => expect(screen.getByTestId('receipt')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('write-tab-recent'));
    await waitFor(() => expect(screen.getByTestId('recent-writes')).toBeInTheDocument());
    const table = screen.getByTestId('recent-writes');
    expect(table.textContent).toContain('新建条目');
    expect(table.textContent).toContain('L1');
    expect(table.textContent).not.toContain('new');
    // 2026-12-06：新增「客户端」列——本机写入页真实写出的行必须标「本机页面」并落进审计 detail.client
    expect(table.textContent).toContain('客户端');
    expect(table.textContent).toContain('本机页面');
    const audits = await getKernelStorage().queryAudit({ action: 'write' });
    const saved = audits.find((a) => (a.detail as Record<string, unknown> | undefined)?.client === 'desktop');
    expect(saved).toBeTruthy();
  });

  it('修复轮3：项目用户可修改（必填保留，清空后提交被校验拦下）', () => {
    render(<WritePage />);
    const proj = screen.getByTestId('f-project') as HTMLInputElement;
    expect(proj.readOnly).toBe(false);
    expect(proj.value).toBe('P1');
    fireEvent.change(proj, { target: { value: 'P9-自定义项目' } });
    expect((screen.getByTestId('f-project') as HTMLInputElement).value).toBe('P9-自定义项目');
    fireEvent.change(screen.getByTestId('write-content'), { target: { value: '项目可改后照常提交' } });
    expect(screen.getByTestId('submit')).not.toBeDisabled();
    fireEvent.change(proj, { target: { value: '   ' } });
    fireEvent.click(screen.getByTestId('submit'));
    expect(screen.getByTestId('form-errors').textContent).toContain('项目不能为空');
  });

  it('修复轮4：质量门拦截不是写入——最近写入通栏不统计 filtered 行（mem_id 未写入、层未产生）', async () => {
    render(<WritePage />);
    // 短且无硬事实 → 内核质量门拦截（filtered，出回执但不落库）
    fireEvent.change(screen.getByTestId('write-content'), { target: { value: '嗯' } });
    fireEvent.click(screen.getByTestId('submit'));
    await waitFor(() => expect(screen.getByTestId('receipt')).toBeInTheDocument());
    expect(screen.getByTestId('receipt').textContent).toContain('质量门拦截');
    // 设计稿：写入与最近写入分页签；审计里有 filtered 行，但「最近写入」按真实落库口径 → 空
    fireEvent.click(screen.getByTestId('write-tab-recent'));
    await waitFor(() => expect(screen.getByTestId('recent-writes-empty')).toBeInTheDocument());
    expect(screen.getByTestId('recent-writes-empty').textContent).toContain('质量门拦截不是写入，不计入');
  });

  it('批次47 STRATUM 1:1：af-head 页头（h1+sub 实算质量门版本）+ 单页无 tab（p0/wf 版式清零）', () => {
    render(<WritePage />);
    const page = screen.getByTestId('write-page');
    const head = page.querySelector('[data-testid="write-head"]')!;
    expect(head.className).toBe('page-head');
    expect(head.querySelector('h1')!.textContent).toBe('写入记忆');
    expect(head.querySelector('.page-sub')!.textContent).toMatch(/正在读取账本|已连接本机账本/);
    expect(head.querySelector('.page-sub')!.textContent).toContain('只写当前租户');
    // 设计稿双页签 + 双栏；旧 p0 页头不再渲染
    expect(screen.getByTestId('write-tab-compose')).toBeInTheDocument();
    expect(screen.getByTestId('write-tab-recent')).toBeInTheDocument();
    expect(page.querySelector('.p0-pagehead')).toBeNull();
    expect(page.querySelector('.split')).not.toBeNull();
    // 设计稿回执默认隐藏，不额外渲染“回执 · 待生成”占位卡
    expect(screen.queryByTestId('receipt-placeholder')).toBeNull();
  });

  it('修复轮3：卡片英文缀标全部取消（WRITE/INGEST/FORM/RECEIPT/DEDUP/RECENT WRITES/L0 UNLOCK）', () => {
    render(<WritePage />);
    const text = screen.getByTestId('write-page').textContent;
    for (const word of ['WRITE', 'INGEST', 'FORM', 'RECEIPT', 'RECENT WRITES', 'L0 UNLOCK']) {
      expect(text).not.toContain(word);
    }
    fireEvent.change(screen.getByTestId('write-content'), { target: { value: '英文缀标取消验证：Node 22 LTS' } });
    expect(screen.getByTestId('dedup-card').textContent).not.toContain('DEDUP');
  });

  it('空内容提交 → 显示错误且不出回执；填内容后可提交并出回执', async () => {
    render(<WritePage />);
    const submit = screen.getByTestId('submit') as HTMLButtonElement;
    fireEvent.click(submit);
    expect(screen.getByTestId('form-errors')).toHaveTextContent('内容不能为空');
    expect(screen.queryByTestId('receipt')).toBeNull();
    fireEvent.change(screen.getByTestId('write-content'), { target: { value: '部署流水线构建失败：Node 版本不匹配需统一为 22 LTS' } });
    fireEvent.click(submit);
    // 提交走内核 ma.write（async），用 waitFor 等回执
    await waitFor(() => expect(screen.getByTestId('receipt')).toBeInTheDocument());
    expect(screen.getByTestId('receipt-id')).toHaveTextContent(/^mem_/);
    expect(screen.getByTestId('toast')).toHaveTextContent('已写入记忆');
  });

  it('内容与既有记忆重复 → 查重卡标记命中（真实账本：先写后查）', async () => {
    render(<WritePage />);
    // 第一步：写入一条真实记忆（进账本）
    fireEvent.change(screen.getByTestId('write-content'), {
      target: { value: '项目技术栈约束：后端 Node 22 + React 19 strict' },
    });
    fireEvent.click(screen.getByTestId('submit'));
    await waitFor(() => expect(screen.getByTestId('receipt')).toBeInTheDocument());
    // 第二步：重新输入相同内容 → 查重卡应标记命中（候选来自真实账本）
    fireEvent.change(screen.getByTestId('write-content'), {
      target: { value: '项目技术栈约束：后端 Node 22 + React 19 strict' },
    });
    expect(screen.getByTestId('dedup-card').className).toContain('hit');
    expect(screen.getByTestId('dedup-verdict')).toHaveTextContent('预览提示可能重复');
  });

  it('查重卡诚实化（批次25 P0-3）：页面不再声称六维、不再留无后端的三模式按钮', () => {
    render(<WritePage />);
    expect(screen.getByTestId('write-page').textContent).not.toMatch(/六维查重/);
    fireEvent.change(screen.getByTestId('write-content'), {
      target: { value: '本地词面查重预览：CI 缓存键需带 Node 主版本' },
    });
    expect(screen.getByTestId('dedup-card')).toBeInTheDocument();
    for (const id of ['op-merge', 'op-overwrite', 'op-keep']) {
      expect(screen.queryByTestId(id)).not.toBeInTheDocument();
    }
  });

  it('修复轮：查重卡常驻右栏——空内容也渲染（诚实空态，不画预览分）', () => {
    render(<WritePage />);
    expect(screen.getByTestId('dedup-card')).toBeInTheDocument();
    expect(screen.getByTestId('dedup-empty')).toHaveTextContent('输入内容后按当前候选实算词面相似度');
    expect(screen.queryByTestId('dedup-score')).not.toBeInTheDocument();
    // 输入内容后同一张卡切换为实算预览
    fireEvent.change(screen.getByTestId('write-content'), { target: { value: '修复轮常驻验证：写入前先看相似度' } });
    expect(screen.getByTestId('dedup-score')).toBeInTheDocument();
    expect(screen.queryByTestId('dedup-empty')).not.toBeInTheDocument();
  });

  it('修复轮4：回执不再逐层展示 L1–L6（只显示当前这条的回执字段）；精炼口径保留', async () => {
    render(<WritePage />);
    fireEvent.change(screen.getByTestId('write-content'), { target: { value: '部署脚本需固定 Node 22 LTS，避免 CI 版本漂移' } });
    fireEvent.click(screen.getByTestId('submit'));
    await waitFor(() => expect(screen.getByTestId('receipt')).toBeInTheDocument());
    expect(screen.getByTestId('receipt-id')).toHaveTextContent(/^mem_/);
    // 修复轮4 契约：界面不再渲染任何 layer-* 分层块
    for (const ln of ['L1', 'L2', 'L3', 'L4', 'L5', 'L6']) {
      expect(screen.queryByTestId(`layer-${ln}`)).not.toBeInTheDocument();
    }
    expect(screen.getByTestId('receipt').textContent).toContain('字段来自内核');
    expect(screen.getByTestId('receipt').textContent).toContain('未精炼（未接入 LLM）');
  });

  it('内核不可达 → 查重候选如实报错（不冒充「无候选」），错误态不画查重卡', async () => {
    render(<WritePage load={() => Promise.reject(new Error('E_IPC_TIMEOUT 宿主桥 3s 未回话'))} />);
    fireEvent.change(screen.getByTestId('write-content'), {
      target: { value: '内核不可达时查重候选读取失败' },
    });
    await waitFor(() => expect(screen.getByTestId('kernel-error')).toBeInTheDocument());
    expect(screen.getByTestId('kernel-error-reason')).toHaveTextContent('本机服务响应超时，请重试');
    expect(screen.getByTestId('kernel-error-reason').textContent).not.toContain('E_IPC_TIMEOUT');
    expect(screen.queryByTestId('dedup-card')).not.toBeInTheDocument();
  });

  it('修复轮2：登录态实时跟随（免刷新）——storage 事件后查重候选重载、解锁卡「未登录」转管理员密码框', async () => {
    resetKernelForTests();
    const { vault } = await createTestVault();
    setKernelL0ForTests({ l0: vault, l0Admin: vault });
    await vault.lockWrite({ admin_user_id: TEST_ADMIN_ID }); // 锁写密钥，解锁卡才走 need-admin/密码框分支
    const load = vi.fn(async () => []);
    render(<WritePage load={load} />);
    await waitFor(() => expect(screen.getByTestId('l0-lock-banner')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('l0-unlock-inline'));
    await waitFor(() => expect(screen.getByTestId('l0-unlock-need-admin')).toHaveTextContent('未登录'));
    const callsBefore = load.mock.calls.length;
    // 模拟壳层登录：登录发生在壳层文档，写 localStorage + 本 iframe 收 storage 事件
    vi.stubGlobal('fetch', vi.fn(async () => new Response(
      JSON.stringify({
        context: {
          enterprise_id: 'e1', team_id: 't1', user_id: TEST_ADMIN_ID,
          perspective: 'team', session_id: 'sid_e2e_admin', role: 'admin',
        },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )));
    localStorage.setItem(SESSION_STORAGE_KEY, 'sid_e2e_admin');
    window.dispatchEvent(new StorageEvent('storage', { key: SESSION_STORAGE_KEY }));
    // 免刷新：解锁卡直接转管理员分支（出密码框），不再停留在「未登录」
    await waitFor(() => expect(screen.getByTestId('l0-unlock-password')).toBeInTheDocument());
    // 三个数据源随 sid 变化整体重载（这里以查重候选的重新拉取为准）
    await waitFor(() => expect(load.mock.calls.length).toBeGreaterThan(callsBefore));
    vi.unstubAllGlobals();
    localStorage.removeItem(SESSION_STORAGE_KEY);
  });
});
