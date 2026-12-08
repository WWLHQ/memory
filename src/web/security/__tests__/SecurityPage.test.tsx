import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { SecurityPage } from '../SecurityPage.tsx';
import { coreLoadSecurityAudit } from '../coreSecurity.ts';
import { resetKernelForTests, setKernelL0ForTests, setKernelStorageForTests } from '../../kernel.ts';
import { InMemoryStorage } from '../../../core/memagent/storage.ts';
import { InMemoryMemberStore } from '../../../core/memagent/memberStore.ts';
import { createTestVault } from '../../../core/memagent/__tests__/l0Kit.ts';
import { createServer } from '../../../home/server.ts';
import { clearStoredSessionId, storeSessionId } from '../../Home/crossTabAuth.ts';

// 批次7：页面按登录角色做门禁。单测不连后端，直接注入会话角色（真实校验在 home server / IPC）。
const session = vi.hoisted(() => ({ role: 'admin' as 'admin' | 'member' | null }));
vi.mock('../../shared/session.ts', () => ({
  currentSessionId: () => (session.role ? 's_test' : null),
  useSessionContext: () => ({
    sid: session.role ? 's_test' : null,
    context: session.role ? { user_id: 'u_test', role: session.role } : null,
    role: session.role,
    loading: false,
  }),
}));

const ACCOUNTS = [
  { account: 'admin', role: 'admin', team_id: 'T0', enterprise_id: 'E1', perspective: 'enterprise' },
  { account: 'user_001', role: 'member', team_id: 'T1', enterprise_id: 'E1', perspective: 'team' },
];
// 时间戳与服务端一致：毫秒数字（不是 ISO 字符串）
const KEYS = [
  { key_id: 'key_aaaaaa', owner_member_id: 'm1', scope_project_ids: ['P1'], label: 'coder', created_at: Date.parse('2026-11-01T00:00:00.000Z') },
  { key_id: 'key_bbbbbb', owner_member_id: 'm1', scope_project_ids: ['P1'], label: 'old', created_at: Date.parse('2026-08-01T00:00:00.000Z'), revoked_at: Date.parse('2026-10-01T00:00:00.000Z') },
];

interface Req { url: string; method: string; sid: string | undefined; body: string | undefined }

function jsonResponse(body: unknown, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

/**
 * 只 mock 安全页真实用到的后端端点（有状态：吊销/新建会改动返回列表）；
 * 未覆盖的请求一律失败 —— 避免「假后端全通过」掩盖页面发错请求。
 */
function mockHomeBackend(): Req[] {
  const reqs: Req[] = [];
  let keys = KEYS.map((k) => ({ ...k }));
  let policy = {
    min_len: 8, max_len: 64, upper: true, lower: true, digit: true, special: true, history_count: 5,
  };
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const body = typeof init?.body === 'string' ? init.body : undefined;
    reqs.push({ url, method: (init?.method ?? 'GET').toUpperCase(), sid: headers['x-session-id'], body });

    // 批次48 A10：策略读写真实后端（POST 有状态，下次 GET 返回已保存值）
    if (url.includes('/api/policy')) {
      if ((init?.method ?? 'GET').toUpperCase() === 'POST') {
        policy = { ...policy, ...(JSON.parse(body ?? '{}') as Partial<typeof policy>) };
        return jsonResponse({ ok: true, policy });
      }
      return jsonResponse({ ok: true, policy });
    }
    if (url.includes('/api/keys/revoke')) {
      const id = (JSON.parse(body ?? '{}') as { key_id?: string }).key_id ?? '';
      const rec = keys.find((k) => k.key_id === id);
      if (!rec) return jsonResponse({ ok: false, error: '密钥不存在' }, 404);
      rec.revoked_at = Date.parse('2026-11-06T00:00:00.000Z');
      return jsonResponse({ ok: true, record: rec });
    }
    if (url.includes('/api/keys/mint')) {
      const rec = {
        key_id: 'key_new0001', owner_member_id: 'm1', scope_project_ids: ['P1'],
        label: 'coder', created_at: Date.parse('2026-11-06T00:00:00.000Z'),
      };
      keys = [rec, ...keys];
      return jsonResponse({ ok: true, key: 'sk_new_secret_once', record: rec });
    }
    if (url.includes('/api/keys')) return jsonResponse({ ok: true, items: keys });
    if (url.includes('/api/accounts')) return jsonResponse({ ok: true, items: ACCOUNTS });
    if (url.includes('/api/mirror/audit')) return jsonResponse({ ok: true });
    if (url.includes('/api/me')) {
      return jsonResponse({ context: { user_id: 'admin', role: 'admin', team_id: 'T0', enterprise_id: 'E1', perspective: 'enterprise' } });
    }
    throw new Error(`unexpected fetch: ${url}`);
  });
  return reqs;
}

describe('SecurityPage (P12-T4 编排)', () => {
  beforeEach(() => {
    resetKernelForTests(); // 账本从真空态起算（无种子）
    // 批次28-A：mock 会话会让账本走 HTTP 数据面，单测仍用内存账本
    setKernelStorageForTests(new InMemoryStorage());
    session.role = 'admin';
    // accountsClient 直接走 crossTabAuth；按 P2-5 的真实存储位置（sessionStorage）种会话。
    clearStoredSessionId();
    storeSessionId('s_test');
    vi.spyOn(window, 'confirm').mockReturnValue(true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    history.replaceState({}, '', '/');
  });

  it('挂载渲染五区块；账号/密钥表格读真实后端返回', async () => {
    mockHomeBackend();
    render(<SecurityPage />);
    expect(screen.getByTestId('security-page')).toBeInTheDocument();
    expect(screen.getByTestId('pwd-policy')).toBeInTheDocument();
    expect(screen.getByTestId('encrypt-card')).toHaveTextContent('TLS');
    expect(screen.getByTestId('role-matrix')).toBeInTheDocument();
    expect(screen.getByTestId('member-table')).toBeInTheDocument();
    expect(screen.getByTestId('key-table')).toBeInTheDocument();
    // 批次24：遗留账本清理卡挂在安全页（浏览器环境如实不可用）
    expect(screen.getByTestId('legacy-card')).toBeInTheDocument();
    expect(screen.getByTestId('legacy-unavailable')).toBeInTheDocument();

    // 真实返回的账号行（不再有前端 useState 假行）
    await waitFor(() => expect(screen.getByTestId('member-admin')).toBeInTheDocument());
    expect(screen.getByTestId('member-user_001')).toBeInTheDocument();
    expect(screen.getByTestId('member-table').querySelectorAll('tbody tr')).toHaveLength(2);
    // 真实返回的密钥行；已吊销的 key_bbbbbb 不再显示轮换/吊销按钮
    expect(screen.getByTestId('key-key_aaaaaa')).toBeInTheDocument();
    // 服务端毫秒时间戳 → 页面按日期展示（不是把数字当字符串）
    expect(within(screen.getByTestId('key-key_aaaaaa')).getByText('2026-11-01')).toBeInTheDocument();
    expect(within(screen.getByTestId('key-key_bbbbbb')).getByText('已吊销')).toBeInTheDocument();
    expect(screen.queryByTestId('revoke-key_bbbbbb')).toBeNull();
    expect(screen.queryByTestId('member-source-error')).toBeNull();
    expect(screen.queryByTestId('key-source-error')).toBeNull();
  });

  it('jsdom 为 http：TLS 徽标如实显示未启用（不假报加密）', () => {
    render(<SecurityPage />);
    expect(screen.getByTestId('encrypt-card')).toHaveTextContent('TLS 未启用');
    expect(screen.getByTestId('encrypt-card')).not.toHaveTextContent('TLS 开');
  });

  it('后端不可达：如实报错（空表 + 来源错误提示），不显示演示行', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('ECONNREFUSED'));
    render(<SecurityPage />);
    await waitFor(() => expect(screen.getByTestId('member-source-error')).toBeInTheDocument());
    expect(screen.getByTestId('member-source-error')).toHaveTextContent('登录后端不可达');
    expect(screen.getByTestId('key-source-error')).toHaveTextContent('登录后端不可达');
    expect(screen.getByTestId('member-table').querySelectorAll('tbody tr')).toHaveLength(0);
    expect(screen.getByTestId('key-table').querySelectorAll('tbody tr')).toHaveLength(0);
  });

  it('吊销：真实 POST /api/keys/revoke（带会话）→ 刷新列表 → 写内核审计', async () => {
    const reqs = mockHomeBackend();
    render(<SecurityPage />);
    await waitFor(() => expect(screen.getByTestId('revoke-key_aaaaaa')).toBeInTheDocument());

    fireEvent.click(screen.getByTestId('revoke-key_aaaaaa'));

    await waitFor(() => expect(within(screen.getByTestId('key-key_aaaaaa')).getByText('已吊销')).toBeInTheDocument());
    const revokeReq = reqs.find((r) => r.url.includes('/api/keys/revoke'));
    expect(revokeReq).toBeTruthy();
    expect(revokeReq!.method).toBe('POST');
    expect(revokeReq!.sid).toBe('s_test'); // 真实会话头，不再允许匿名写
    expect(JSON.parse(revokeReq!.body ?? '{}')).toEqual({ key_id: 'key_aaaaaa' });
    expect(screen.queryByTestId('revoke-key_aaaaaa')).toBeNull();

    await waitFor(async () => {
      const log = await coreLoadSecurityAudit();
      expect(log.some((l) => l.op === 'security_change')).toBe(true);
    });
  });

  it('轮换：先 mint 新钥再吊销旧钥（两次真实 POST），明文只提示一次', async () => {
    const reqs = mockHomeBackend();
    render(<SecurityPage />);
    await waitFor(() => expect(screen.getByTestId('rotate-key_aaaaaa')).toBeInTheDocument());

    fireEvent.click(screen.getByTestId('rotate-key_aaaaaa'));

    await waitFor(() => expect(screen.getByTestId('key-key_new0001')).toBeInTheDocument());
    const mintIdx = reqs.findIndex((r) => r.url.includes('/api/keys/mint'));
    const revokeIdx = reqs.findIndex((r) => r.url.includes('/api/keys/revoke'));
    expect(mintIdx).toBeGreaterThanOrEqual(0);
    expect(revokeIdx).toBeGreaterThan(mintIdx); // 先建后吊销
    expect(reqs[mintIdx].method).toBe('POST');
    expect(reqs[mintIdx].sid).toBe('s_test');
    expect(JSON.parse(reqs[mintIdx].body ?? '{}')).toEqual({
      owner_member_id: 'm1', scope_project_ids: ['P1'], label: 'coder',
    });
    expect(within(screen.getByTestId('key-key_aaaaaa')).getByText('已吊销')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('toast')).toHaveTextContent('sk_new_secret_once'));
  });

  it('真实 home server 联调：admin 登录 → 页面读到真实密钥；吊销后服务端状态真实变化', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mam-sec-'));
    const memberStore = new InMemoryMemberStore();
    memberStore.createMember({
      member_id: 'm1', name: 'M1', role: 'member', user_id: 'u1',
      team_id: 'T1', enterprise_id: 'E1', created_by: 'admin',
    });
    const server = createServer({ port: 0, dataFile: join(dir, 'audit.json'), memberStore });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      // 真实登录（内置管理员种子账号）
      const loginRes = await fetch(`${base}/api/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ account: 'admin', password: 'Admin@123456', form: 'desktop' }),
      });
      expect(loginRes.status).toBe(200);
      const { sessionId } = (await loginRes.json()) as { sessionId: string };

      // 真实签一把钥，让页面有真实数据可读（mint 要求 owner 为 active 成员）
      const mintRes = await fetch(`${base}/api/keys/mint`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-session-id': sessionId },
        body: JSON.stringify({ owner_member_id: 'm1', scope_project_ids: ['P1'], label: 'real' }),
      });
      expect(mintRes.status).toBe(200);
      const { record } = (await mintRes.json()) as { record: { key_id: string; created_at: number } };

      // 页面请求指向这台真实服务（?backend= 只允许 http 回环）
      history.replaceState({}, '', `/?backend=${encodeURIComponent(base)}`);
      storeSessionId(sessionId);

      render(<SecurityPage />);
      await waitFor(() => expect(screen.getByTestId(`key-${record.key_id}`)).toBeInTheDocument());
      // 服务端毫秒时间戳被正确渲染成日期（此前当字符串 .slice() 会崩）
      const expectedDay = new Date(record.created_at).toISOString().slice(0, 10);
      expect(within(screen.getByTestId(`key-${record.key_id}`)).getByText(expectedDay)).toBeInTheDocument();

      fireEvent.click(screen.getByTestId(`revoke-${record.key_id}`));
      await waitFor(() =>
        expect(within(screen.getByTestId(`key-${record.key_id}`)).getByText('已吊销')).toBeInTheDocument());

      // 服务端真实状态也已变更（不是只改了前端 state）
      const after = await fetch(`${base}/api/keys`, { headers: { 'x-session-id': sessionId } });
      const body = (await after.json()) as { items: { key_id: string; revoked_at?: number }[] };
      const rec2 = body.items.find((k) => k.key_id === record.key_id);
      expect(typeof rec2?.revoked_at).toBe('number');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('示例密码实时校验：禁用词拦截 + 合规通过', () => {
    render(<SecurityPage />);
    fireEvent.change(screen.getByTestId('pwd-sample'), { target: { value: 'MyPassword1!' } });
    expect(screen.getByTestId('pwd-err')).toHaveTextContent('含禁用词');
    fireEvent.change(screen.getByTestId('pwd-sample'), { target: { value: 'Abc' } });
    expect(screen.getByTestId('pwd-err')).toHaveTextContent(/长度/);
    fireEvent.change(screen.getByTestId('pwd-sample'), { target: { value: 'N3w^Secret9' } });
    expect(screen.getByTestId('pwd-ok')).toHaveTextContent('通过');
  });

  it('策略变更真写内核审计账本（security_change）+ toast 带真实 request_id', async () => {
    render(<SecurityPage />);
    fireEvent.click(screen.getByTestId('pwd-special'));
    await waitFor(() => expect(screen.getByTestId('toast')).toHaveTextContent(/req_/));
    const log = await coreLoadSecurityAudit();
    expect(log).toHaveLength(1);
    expect(log[0].op).toBe('security_change');
  });

  it('策略卡如实标注：已保存到后端并对注册/改密生效，历史查重未接入', () => {
    render(<SecurityPage />);
    expect(screen.getByTestId('pwd-policy-scope')).toHaveTextContent('策略存本机后端');
    expect(screen.getByTestId('pwd-policy-scope')).toHaveTextContent('历史密码查重未接入');
  });

  it('多次安全操作逐条落账（append-only，不复写）', async () => {
    render(<SecurityPage />);
    fireEvent.click(screen.getByTestId('pwd-upper'));
    fireEvent.click(screen.getByTestId('pwd-digit'));
    await waitFor(async () => {
      const log = await coreLoadSecurityAudit();
      expect(log).toHaveLength(2);
    });
  });

  it('普通成员/未登录：策略只读（控件禁用）、不拉账号/密钥、不落账', async () => {
    session.role = 'member';
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    render(<SecurityPage />);
    expect(screen.getByTestId('pwd-policy-admin-required')).toBeInTheDocument();
    expect(screen.getByTestId('pwd-policy-controls')).toBeDisabled();
    expect(screen.getByTestId('member-source-error')).toHaveTextContent('需管理员权限');
    expect(screen.getByTestId('key-source-error')).toHaveTextContent('需管理员权限');
    // 成员不拉账号/密钥；仅允许读策略（只读展示也不该用前端默认值冒充后端值）
    const urls = fetchSpy.mock.calls.map((c) => String(c[0]));
    expect(urls.some((u) => u.includes('/api/accounts') || u.includes('/api/keys'))).toBe(false);
    expect(urls.every((u) => u.includes('/api/policy'))).toBe(true);

    fireEvent.click(screen.getByTestId('pwd-special'));
    expect(await coreLoadSecurityAudit()).toHaveLength(0);
  });

  it('L0 管理（管理员）：首次设置管理密码 → 写密钥解锁 → 发放一次性授权', async () => {
    const { vault } = await createTestVault({ setup: false });
    setKernelL0ForTests({ l0: vault, l0Admin: vault });
    render(<SecurityPage />);

    await waitFor(() => expect(screen.getByTestId('l0-setup')).toBeInTheDocument());
    fireEvent.change(screen.getByTestId('l0-setup-pw'), { target: { value: 'adminpass-9' } });
    fireEvent.change(screen.getByTestId('l0-setup-pw2'), { target: { value: 'adminpass-9' } });
    fireEvent.click(screen.getByTestId('l0-setup-submit'));
    await waitFor(() => expect(screen.getByTestId('l0-status-has')).toHaveTextContent('已设置'));
    expect(screen.getByTestId('l0-status-write')).toHaveTextContent('已解锁');

    fireEvent.change(screen.getByTestId('l0-grantee'), { target: { value: 'u_reader' } });
    fireEvent.change(screen.getByTestId('l0-scope'), { target: { value: 'P1, P2' } });
    fireEvent.click(screen.getByTestId('l0-grant-submit'));
    await waitFor(() => expect(screen.getByTestId('l0-issued')).toBeInTheDocument());
    expect(screen.getByTestId('l0-issued-pw').textContent).toMatch(/[0-9a-f]{16,}/);
    expect(screen.getByTestId('l0-grant-table').querySelectorAll('tbody tr')).toHaveLength(1);
    expect(screen.getByTestId('l0-status-grants')).toHaveTextContent('有效授权 1');
  });

  it('2026-12-07：写密钥解锁只算「提示」不算「需处理」，操作是锁定写密钥', async () => {
    mockHomeBackend();
    const { vault } = await createTestVault(); // setup 默认 true：管理密码已设、写密钥已解锁
    setKernelL0ForTests({ l0: vault, l0Admin: vault });
    render(<SecurityPage />);

    const row = screen.getByTestId('chk-l0');
    await waitFor(() => expect(row).toHaveTextContent('已解锁'));
    expect(row).toHaveTextContent('提示');
    expect(row).not.toHaveTextContent('需处理');

    const chip = screen.getByTestId('security-issue-chip');
    if (!chip.hasAttribute('disabled')) fireEvent.click(chip);
    expect(screen.queryByTestId('sec-issue-chk-l0')).toBeNull();

    fireEvent.click(screen.getByTestId('sec-lock-write'));
    await waitFor(() => expect(row).toHaveTextContent('通过'));
    await waitFor(() => expect(screen.getByTestId('sec-l0-action')).toHaveTextContent('去解锁'));
  });

  it('2026-12-07：写密钥锁定后，操作文案回到「去解锁」', async () => {
    mockHomeBackend();
    const { vault } = await createTestVault();
    await vault.lockWrite({ admin_user_id: 'admin' });
    setKernelL0ForTests({ l0: vault, l0Admin: vault });
    render(<SecurityPage />);

    await waitFor(() => expect(screen.getByTestId('chk-l0')).toHaveTextContent('锁定'));
    expect(screen.getByTestId('sec-l0-action')).toHaveTextContent('去解锁');
  });

  it('L0 管理（非管理员）：仅只读提示，不展示管理表单', () => {
    session.role = 'member';
    render(<SecurityPage />);
    expect(screen.getByTestId('l0-admin-required')).toBeInTheDocument();
    expect(screen.queryByTestId('l0-setup')).toBeNull();
    expect(screen.queryByTestId('l0-write')).toBeNull();
  });

  it('批次37-E：按 L0 重建卡挂在安全页，浏览器环境如实不可用（数据面在主进程）', () => {
    render(<SecurityPage />);
    expect(screen.getByTestId('l0-rebuild-card')).toBeInTheDocument();
    expect(screen.getByTestId('l0-rebuild-unavailable')).toBeInTheDocument();
    expect(screen.queryByTestId('l0-rebuild-run')).toBeNull();
  });

  it('批次38：旧数据迁移从 L0 管理卡拆出为独立卡片（管理卡里不再内嵌）', () => {
    render(<SecurityPage />);
    const migrate = screen.getByTestId('l0-migrate-card');
    expect(migrate.classList.contains('card')).toBe(true);
    expect(within(migrate).getByTestId('l0-migrate-form')).toBeInTheDocument();
    const admin = screen.getByTestId('l0-admin-card');
    expect(within(admin).queryByTestId('l0-migrate-form')).toBeNull();
  });

  it('「N 项需处理」可点开：计数与清单一一对应，逐条有原因/身份/处理后状态；封存成功后计数实时下降', async () => {
    storeSessionId('s_real');
    let sealed = 0;
    let legacy = 2;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url.includes('/api/mirror/audit/reseal')) {
        sealed += legacy;
        legacy = 0;
        return jsonResponse({
          ok: true, resealed: 2, backup_path: 'C:/tmp/home-mirror.json.bak-1',
          integrity: { ok: true, sealed, legacy_unsealed: legacy, algorithm: 'HMAC-SHA256(chain)' },
        });
      }
      if (url.includes('/api/mirror/audit')) {
        return jsonResponse({ ok: true, total: sealed + legacy, integrity: { ok: true, sealed, legacy_unsealed: legacy } });
      }
      if (url.includes('/api/policy')) return jsonResponse({ ok: true, policy: { min_len: 8 } });
      if (url.includes('/api/keys')) return jsonResponse({ ok: true, items: [] });
      if (url.includes('/api/accounts')) return jsonResponse({ ok: true, items: ACCOUNTS });
      if (url.includes('/api/me')) return jsonResponse({ context: { user_id: 'admin', role: 'admin', team_id: 'T0', enterprise_id: 'E1' } });
      if (method === 'POST') return jsonResponse({ ok: true });
      throw new Error(`unexpected fetch: ${url}`);
    });

    render(<SecurityPage />);
    await waitFor(() => expect(screen.getByTestId('chk-chain')).toHaveTextContent('未签名旧段 2'));
    const chip = screen.getByTestId('security-issue-chip');
    await waitFor(() => expect(chip.textContent).toMatch(/\d+ 项需处理/));
    const count = Number((chip.textContent ?? '').match(/(\d+) 项需处理/)?.[1] ?? '0');
    expect(count).toBeGreaterThan(0);
    expect(chip.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(chip);
    expect(chip.getAttribute('aria-expanded')).toBe('true');
    const list = screen.getByTestId('sec-issue-list');
    // 计数与条目一一对应（同一 warn/err 数组）
    expect(list.querySelectorAll('[data-testid^="sec-issue-"]')).toHaveLength(count);

    const chainIssue = screen.getByTestId('sec-issue-chk-chain');
    expect(chainIssue.textContent).toContain('未签名旧段');
    expect(chainIssue.textContent).toContain('只补签名');
    expect(screen.getByTestId('sec-fix-chain')).not.toBeDisabled();

    fireEvent.click(screen.getByTestId('sec-fix-chain'));
    await waitFor(() => expect(screen.getByTestId('sec-issue-msg')).toHaveTextContent(/已封存 2 条/));
    // 真实检查刷新后：审计链转为通过，计数实时 -1（或归零显示全部通过）
    await waitFor(() => {
      const text = chip.textContent ?? '';
      if (count - 1 === 0) expect(text).toBe('全部检查通过');
      else expect(text).toContain(`${count - 1} 项需处理`);
    });
    await waitFor(() => expect(screen.getByTestId('chk-chain')).toHaveTextContent(/sealed 2/));
  });

  it('2026-12-06：成员会话不再把「普通成员」和「L0 密钥环需管理员」计成 2 项需处理', async () => {
    session.role = 'member';
    render(<SecurityPage />);
    const chip = screen.getByTestId('security-issue-chip');
    await waitFor(() => expect(chip.textContent).toBe('全部检查通过'));
    expect(chip).toBeDisabled();
    expect(screen.queryByTestId('sec-issue-chk-role')).toBeNull();
    expect(screen.queryByTestId('sec-issue-chk-l0')).toBeNull();
    expect(screen.queryByTestId('sec-fix-admin-login')).toBeNull();
    // 角色仍如实展示「普通成员」，只是不再算异常
    expect(screen.getByTestId('chk-role').textContent).toContain('普通成员');
    expect(screen.getByTestId('chk-l0').textContent).toContain('成员只读');
  });

  it('跟随壳层深色主题：挂载即设置 html[data-theme="dark"]', () => {
    // 批次55：深色主题适配正向断言
    localStorage.setItem('memdesk.shell.theme.v1', 'dark');
    try {
      render(<SecurityPage />);
      expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    } finally {
      localStorage.setItem('memdesk.shell.theme.v1', 'light');
      document.documentElement.removeAttribute('data-theme');
    }
  });

  it('新增：顶部读数条四项真实读数，概览不再重复四分组', async () => {
    mockHomeBackend();
    render(<SecurityPage />);
    const readout = screen.getByTestId('security-readout');
    expect(readout).toHaveTextContent('账号与角色');
    expect(readout).toHaveTextContent('登录会话');
    expect(readout).toHaveTextContent('L0 密钥环');
    expect(readout).toHaveTextContent('待处理');
    for (const id of ['account', 'session', 'l0', 'chain']) {
      expect(screen.queryByTestId(`security-group-${id}`)).not.toBeInTheDocument();
    }
    // 未注入 L0 密钥环 → 读数如实写「不可用」，不伪造「已解锁」
    await waitFor(() => expect(readout).toHaveTextContent('不可用'));
    // 快捷入口已取消（2026-12-07 用户要求）：概览区不再有跳转按钮
    expect(screen.queryByText('快捷入口')).not.toBeInTheDocument();
    expect(screen.queryByTestId('security-jump-policy')).not.toBeInTheDocument();
  });
});
