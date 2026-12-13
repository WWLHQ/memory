// 页面级集成测试（对应旧 browser.test.js 的护栏作用 + §8 场景点击级验证）
// 接真口径：卡片/发现行来自接入页真实持久化名单（agentOnboardState），租户来自内核登录身份（bindTenant），
// 一键接入以宿主真扫结果为唯一真相（mock 主进程扫描，不走伪造回退）。无任何演示种子卡片。
// ⚠ 选择器与文案严格对齐 design/ui/Agent接入页_原型.html。
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AgentOnboardPage } from '../AgentOnboardPage.tsx';
import { ONBOARD_AUTOSCAN_KEY } from '../autoOnboard.ts';
import { ONBOARD_STATE_KEY, writeOnboardState } from '../onboardState.ts';
import { bindTenant, resetKernelForTests, setKernelStorageForTests } from '../../kernel.ts';
import { InMemoryStorage } from '../../../core/memagent/storage.ts';
import { clearStoredSessionId, setTestOverride } from '../../Home/crossTabAuth.ts';
import { SEED_AGENTS } from './fixtures.ts';

// 测试环境无 sessionStorage，强制 hasActiveSession()=true 绕过登录门控
setTestOverride(true);

/** 写入「一键接入完成」的真实持久化状态（页面卡片的唯一来源） */
function seedOnboard(agentNames = ['deepseek harness', 'Claude Code', 'Codex'], source: 'host' | 'kernel' = 'kernel') {
  writeOnboardState({ lastOnboardAt: Date.now(), agentNames, source });
}

/** mock 主进程宿主真扫（Electron preload 能力） */
function mockHostScan(found: Array<{ name: string; badge: 'p0' | 'p1' | 'p2'; label: string; source: string; signal: 'mcp' | 'proc' | 'hb' }>) {
  (window as unknown as { __ELECTRON__: boolean }).__ELECTRON__ = true;
  (window as unknown as { api: unknown }).api = {
    hostScan: {
      run: () => Promise.resolve({ found, evidence: { processNames: found.map((f) => f.source) }, platform: 'win32', ok: true, scannedAt: Date.now() }),
    },
  };
}

function clearHostScan() {
  delete (window as unknown as { __ELECTRON__?: boolean }).__ELECTRON__;
  delete (window as unknown as { api?: unknown }).api;
}

interface InstalledEcho {
  agent: string; via: string; source: string; version?: string;
  badge: 'p0' | 'p1' | 'p2' | 'p3'; label: string;
}

/** mock 三路宿主能力（进程/安装痕迹/MCP 客户端配置），用于登录自动接入链路 */
function mockHostApis(o: {
  found?: Array<{ name: string; badge: 'p0' | 'p1' | 'p2'; label: string; source: string; signal: 'mcp' | 'proc' | 'hb' }>;
  installed?: InstalledEcho[];
  installedProbes?: Record<string, string>;
  mcpClients?: Array<Record<string, unknown>>;
  wire?: (id: string, sid: string) => { ok: boolean; changed?: boolean; error?: string };
} = {}) {
  const found = o.found ?? [];
  (window as unknown as { __ELECTRON__: boolean }).__ELECTRON__ = true;
  (window as unknown as { api: unknown }).api = {
    hostScan: {
      run: () => Promise.resolve({
        found, evidence: { processNames: found.map((f) => f.source) },
        platform: 'win32', ok: true, scannedAt: Date.now(),
      }),
    },
    hostAgentDetect: {
      run: () => Promise.resolve({
        found: o.installed ?? [], probes: o.installedProbes ?? {}, err: null,
      }),
    },
    mcpClients: {
      list: () => Promise.resolve({ endpoint: 'http://127.0.0.1:8204/mcp', clients: o.mcpClients ?? [] }),
      wire: (id: string, sid: string) => Promise.resolve(o.wire ? o.wire(id, sid) : { ok: true }),
    },
  };
}

/* ---------- mock 接入后端（T13 HTTP）：拨测/轮换回执按真实契约返回 ---------- */
type BackendReply = { ok: boolean; [k: string]: unknown };
const realFetch = globalThis.fetch;

function mockAgentBackend(route: (path: string) => BackendReply, cards: Array<Record<string, unknown>> = []) {
  // 按真实契约维护内存卡片表：DELETE /agents/<name> 后 GET /agents 不再返回该卡
  // （页面在账本合并后会回刷 /agents，静态名单会把「已撤销」的卡重新刷成已连接）
  const live = [...cards];
  (globalThis as unknown as { fetch: typeof fetch }).fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : (input as Request).url;
    const path = url.replace(/^https?:\/\/[^/]+/, '').split('?')[0];
    const method = (init?.method ?? 'GET').toUpperCase();
    const del = method === 'DELETE' ? path.match(/^\/agents\/([^/]+)$/) : null;
    let body: BackendReply;
    if (path === '/agents' && method === 'GET') {
      body = { ok: true, cards: live };
    } else if (del) {
      const name = decodeURIComponent(del[1]);
      const i = live.findIndex((c) => String(c.agent_name) === name);
      if (i >= 0) live.splice(i, 1);
      body = { ok: true };
    } else if (path === '/audit') {
      body = { ok: true, audit: [] };
    } else {
      body = route(path);
    }
    return Promise.resolve({
      ok: body.ok, status: body.ok ? 200 : 422,
      json: () => Promise.resolve(body),
    }) as unknown as Promise<Response>;
  }) as typeof fetch;
}

beforeEach(() => {
  resetKernelForTests();
  // 批次28-A：mock 会话会让账本走 HTTP 数据面，单测仍用内存账本
  setKernelStorageForTests(new InMemoryStorage());
  localStorage.clear();
  // vmThreads 共享模块实例：只清 sessionStorage 不会清 crossTabAuth 的 memorySid。
  clearStoredSessionId();
  bindTenant({ user_id: 'u_test', team_id: 'team_99', enterprise_id: 'ent_42' });
  setTestOverride(true);
});

afterEach(() => {
  setTestOverride(false);
  clearHostScan();
  globalThis.fetch = realFetch;
});

describe('AgentOnboardPage', () => {
  it('首屏：已接入 3 卡 + 3 发现项 + 端徽标 + 手动检测入口（效果证据四卡已迁至首页）', async () => {
    seedOnboard();
    render(<AgentOnboardPage />);
    await waitFor(() => {
      expect(document.querySelectorAll('#cards > .af-panel')).toHaveLength(3);
    });
    expect(document.querySelector('#gains')).toBeNull();
    expect(document.querySelectorAll('#found > .found')).toHaveLength(3);
    // 批次48：设计稿三步流水线（af-steps），不再有旧四段进度条
    expect(document.querySelectorAll('[data-testid="pipeline-steps"] .af-step')).toHaveLength(4);
    // 2026-12-12：四张卡必须排成一行——容器同时带 pipeline 与 af-steps，
    // 而 connPage.css（后 import）的 .pipeline 是 3 列 grid；theme.css 必须用
    // .pipeline.af-steps 提权锁成 flex，否则第 4 张会掉到第二行。
    const pipeline = document.querySelector('[data-testid="pipeline-steps"]')!;
    expect(pipeline.classList.contains('pipeline')).toBe(true);
    expect(pipeline.classList.contains('af-steps')).toBe(true);
    const css = readFileSync(join(process.cwd(), 'src', 'web', 'AgentOnboard', 'theme.css'), 'utf8');
    expect(css).toMatch(/\.pipeline\.af-steps\s*\{[^}]*display:\s*flex/);
    expect(document.querySelector('#formBadge')?.textContent).toContain('当前端');
    expect(screen.getAllByText('deepseek harness').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Codex').length).toBeGreaterThan(0);
    // 本机检测（CLI + 桌面端 App）已合并进一键接入卡（#localAgentDetect 独立卡已移除）
    expect(document.querySelector('#localAgentDetect')).toBeNull();
    expect(document.querySelector('[data-testid="manual-detect"]')).not.toBeNull();
  });

  it('凭据状态文案：未配逐卡密钥时显示统一令牌，不误读为未配置', async () => {
    seedOnboard();
    render(<AgentOnboardPage />);
    await waitFor(() => expect(document.querySelectorAll('#agent-list .agent-row').length).toBeGreaterThan(0));
    const rowText = document.querySelector('#agent-list .agent-row')?.textContent ?? '';
    expect(rowText).toContain('统一令牌·无逐卡密钥');
    expect(rowText).not.toContain('凭据未配置');
  });

  it('本机会话采集说明已从右栏移除（信息不重复占版面）', () => {
    seedOnboard();
    render(<AgentOnboardPage />);
    expect(screen.queryByTestId('agent-log-collection-privacy')).toBeNull();
  });

  it('登录自动接入在其他 iframe 完成 → storage 事件即时恢复徽章/发现行/卡片', async () => {
    mockAgentBackend(() => ({ ok: true }));
    render(<AgentOnboardPage />);
    expect(screen.queryByText('已自动接入')).toBeNull();
    act(() => {
      writeOnboardState({
        lastOnboardAt: Date.now(),
        agentNames: ['Claude Code'],
        source: 'host',
        discovered: [{
          name: 'Claude Code', badge: 'p1', label: 'MVP·P1',
          signal: 'cli · where claude', bound: true, ok: true, source: 'host',
        }],
        seq: Date.now(),
      });
      window.dispatchEvent(new StorageEvent('storage', { key: ONBOARD_STATE_KEY }));
    });
    await waitFor(() => {
      expect(screen.getByText('已自动接入')).toBeInTheDocument();
      expect(document.querySelector('#scanState')?.textContent).toContain('完成 · 发现并绑定 1 个');
      expect(document.querySelectorAll('#cards > .af-panel')).toHaveLength(1);
      expect(document.querySelectorAll('#found > .found')).toHaveLength(1);
    });
  });

  it('真实租户：卡片 metric 注记含内核登录身份租户（bindTenant 落盘）', async () => {
    seedOnboard();
    render(<AgentOnboardPage />);
    await waitFor(() => {
      expect(document.querySelectorAll('#cards > .af-panel')).toHaveLength(3);
    });
    expect(screen.getAllByText(/ent_42 \/ team_99/)).toHaveLength(3);
    expect(screen.queryByText(/ent_001 \/ team_001/)).not.toBeInTheDocument();
  });

  it('R4：双通道全关 → 报错并禁保存；恢复一路即解除', async () => {
    seedOnboard();
    render(<AgentOnboardPage />);
    const card = document.querySelectorAll('#cards > .af-panel')[0] as HTMLElement;
    const save = card.querySelector('[data-act="save"]') as HTMLButtonElement;

    await userEvent.click(card.querySelector('input[data-chan="webhook"]') as HTMLInputElement);
    await userEvent.click(card.querySelector('input[data-chan="api"]') as HTMLInputElement);

    await waitFor(() => {
      expect(card.querySelector('[data-err]')?.textContent).toContain('双通道');
    });
    expect(save.disabled).toBe(true);

    await userEvent.click(card.querySelector('input[data-chan="webhook"]') as HTMLInputElement);
    await waitFor(() => {
      expect(card.querySelector('[data-err]')).toBeNull();
    });
    expect(save.disabled).toBe(false);
  });

  it('R2：关共享且开写 → 保存时提示须带 project_id', async () => {
    seedOnboard();
    render(<AgentOnboardPage />);
    const card = document.querySelectorAll('#cards > .af-panel')[0] as HTMLElement;
    await userEvent.click(card.querySelector('input[data-iso="projShare"]') as HTMLInputElement);
    await userEvent.click(card.querySelector('[data-act="save"]') as HTMLButtonElement);
    await waitFor(() => {
      expect(screen.getByText(/记忆读写须带项目 ID/)).toBeInTheDocument();
    });
  });

  it('测试接入（真实拨测通过）→ 回执 toast + 状态点已连通 + 注入预览；轮换密钥 → toast', async () => {
    mockAgentBackend((path) => {
      if (path.endsWith('/test')) {
        return {
          ok: true, requestId: 'req_mock_pass',
          card: { agent_name: 'deepseek harness', status: 'CONNECTED', lastTest: { ok: true, reason: '命中安装证据（cli）：deepseek-harness' } },
        };
      }
      if (path.endsWith('/rotate-key')) {
        return { ok: true, card: { agent_name: 'deepseek harness', status: 'CONNECTED' } };
      }
      return { ok: false, reason: 'unexpected' };
    });
    seedOnboard();
    render(<AgentOnboardPage />);
    const card = document.querySelectorAll('#cards > .af-panel')[0] as HTMLElement;
    const inject = card.querySelector('[data-inject]') as HTMLElement;
    expect(inject.style.display).toBe('none');

    await userEvent.click(card.querySelector('[data-act="test"]') as HTMLButtonElement);
    await waitFor(() => expect(screen.getByText(/测试通过：deepseek harness · req_mock_pass/)).toBeInTheDocument());
    expect(inject.style.display).not.toBe('none');
    expect(inject.textContent).toContain('账本暂无可注入记忆');
    await waitFor(() => expect(card.textContent).toContain('已安装 · 连通未验证'));
    expect(card.textContent).not.toContain('MCP 已连通');

    await userEvent.click(card.querySelector('[data-act="rotate"]') as HTMLButtonElement);
    await waitFor(() => expect(screen.getByText(/已轮换，旧 Key 24 小时内仍有效/)).toBeInTheDocument());
  });

  it('Phase C 验收：断开 Agent 后测通 → 卡片不得出现 CONNECTED（降级 + 真实原因）', async () => {
    const reason = '未检测到「deepseek harness」的本机安装痕迹（CLI/安装目录/开始菜单/配置/注册表均未命中）';
    mockAgentBackend((path) => {
      if (path.endsWith('/test')) {
        return {
          ok: false, requestId: 'req_mock_fail', reason,
          card: { agent_name: 'deepseek harness', status: 'DEGRADED', lastTest: { ok: false, reason } },
        };
      }
      return { ok: false, reason: 'unexpected' };
    });
    seedOnboard();
    render(<AgentOnboardPage />);
    const card = document.querySelectorAll('#cards > .af-panel')[0] as HTMLElement;

    await userEvent.click(card.querySelector('[data-act="test"]') as HTMLButtonElement);
    await waitFor(() => expect(screen.getByText(new RegExp(`测试未通过：deepseek harness —— .*未检测到`))).toBeInTheDocument());
    await waitFor(() => expect(card.textContent).toContain('已降级'));
    expect(card.textContent).not.toContain('CONNECTED');
    expect(card.querySelector('.af-alert.warn')?.textContent).toContain('最近检测未通过');
    expect(card.textContent).toContain(reason);
  });

  it('轮换失败（后端不可达）→ 如实提示，不宣称已轮换', async () => {
    mockAgentBackend((path) => {
      if (path.endsWith('/rotate-key')) return { ok: false, reason: 'no-card' };
      return { ok: false, reason: 'unexpected' };
    });
    seedOnboard();
    render(<AgentOnboardPage />);
    const card = document.querySelectorAll('#cards > .af-panel')[0] as HTMLElement;

    await userEvent.click(card.querySelector('[data-act="rotate"]') as HTMLButtonElement);
    await waitFor(() => expect(screen.getByText(/轮换失败：deepseek harness —— no-card/)).toBeInTheDocument());
    expect(screen.queryByText(/已轮换，旧 Key 24 小时内仍有效/)).not.toBeInTheDocument();
  });

  it('一键接入（宿主真扫）：四段跑完 → 完成文案 + 真实扫描结果建卡', async () => {
    mockAgentBackend((path) => (path === '/discover' ? { ok: true, cards: [] } : { ok: false, reason: 'unexpected' }));
    mockHostScan([
      { name: 'deepseek harness', badge: 'p0', label: 'MVP·P0', source: 'deepseek.exe', signal: 'proc' },
      { name: 'Claude Code', badge: 'p1', label: 'MVP·P1', source: 'claude.exe', signal: 'proc' },
      { name: 'Codex', badge: 'p2', label: '兜底·P2', source: 'codex.exe', signal: 'proc' },
    ]);
    render(<AgentOnboardPage />);
    expect(document.querySelectorAll('#cards > .af-panel')).toHaveLength(0); // 未接入过 → 无卡

    await userEvent.click(screen.getByRole('button', { name: /⚡ 自动发现并接入本机 Agent/ }));

    await waitFor(() => {
      expect(document.querySelectorAll('[data-testid="pipeline-steps"] .af-step[data-state="done"]')).toHaveLength(4);
    }, { timeout: 4000 });
    await waitFor(() => {
      expect(screen.getByText(/完成 · 发现并绑定 3 个 · 宿主真扫/)).toBeInTheDocument();
    });
    await waitFor(() => {
      expect(screen.getByText(/一键接入完成：自动发现 3 个 Agent 并绑定/)).toBeInTheDocument();
    });
    await waitFor(() => expect(document.querySelectorAll('#cards > .af-panel')).toHaveLength(3));
    expect(document.querySelectorAll('#found > .found')).toHaveLength(3);
    // 持久化生效：再次进入可直接恢复
    expect(localStorage.getItem('agentOnboardState')).toContain('deepseek harness');
  });

  it('后端没给接入回执：不把「没拿到」写成全部已降级，等真值刷新', async () => {
    mockAgentBackend((path) => (path === '/discover' ? { ok: true, cards: [] } : { ok: false, reason: 'unexpected' }));
    mockHostScan([
      { name: 'deepseek harness', badge: 'p0', label: 'MVP·P0', source: 'deepseek.exe', signal: 'proc' },
      { name: 'Codex', badge: 'p2', label: '兜底·P2', source: 'codex.exe', signal: 'proc' },
    ]);
    render(<AgentOnboardPage />);
    await userEvent.click(screen.getByRole('button', { name: /⚡ 自动发现并接入本机 Agent/ }));
    await waitFor(() => expect(screen.getByText(/一键接入完成/)).toBeInTheDocument(), { timeout: 4000 });
    const cards = Array.from(document.querySelectorAll('#cards > .af-panel')) as HTMLElement[];
    expect(cards.length).toBeGreaterThan(0);
    for (const c of cards) expect(c.textContent ?? '').not.toContain('已降级');
  });

  it('撤销自动绑定 → 该卡片回到未配置（R9）', async () => {
    // 后端已有卡片（真实状态机输出 CONNECTED）→ 挂载合并回填为「已连通」
    mockAgentBackend(
      () => ({ ok: true }),
      [
        { agent_name: 'deepseek harness', status: 'CONNECTED' },
        { agent_name: 'Claude Code', status: 'CONNECTED' },
        { agent_name: 'Codex', status: 'DEGRADED' },
      ],
    );
    seedOnboard();
    render(<AgentOnboardPage />);
    const card = document.querySelectorAll('#cards > .af-panel')[0] as HTMLElement;
    await waitFor(() => expect(card.textContent).toContain('已安装 · 连通未验证'));

    await userEvent.click(document.querySelector('[data-unbind="0"]') as HTMLButtonElement);
    await waitFor(() => {
      expect(screen.getByText(/已撤销 deepseek harness 的自动绑定/)).toBeInTheDocument();
    });
    expect(card.textContent).toContain('未配置');
    expect(document.querySelector('[data-unbind="0"]')).toBeNull(); // 已撤销 → 按钮消失
  });

  it('request_id 点击 → 跳审计提示（18.2-E）；未测试不伪造回执', async () => {
    mockAgentBackend((path) => (path.endsWith('/test')
      ? { ok: true, requestId: 'req_page_1', card: { agent_name: 'deepseek harness', status: 'CONNECTED' } }
      : { ok: false, reason: 'unexpected' }));
    seedOnboard();
    render(<AgentOnboardPage />);
    const card = document.querySelectorAll('#cards > .af-panel')[0] as HTMLElement;
    // 未测试 → 如实显示「尚未测试」，不伪造 request_id，点击不跳转
    expect(card.querySelector('[data-rid]')?.textContent).toBe('尚未测试 · 点「测试接入」');
    await userEvent.click(card.querySelector('[data-rid]') as HTMLElement);
    expect(screen.queryByText(/定位 deepseek harness 的请求链路/)).toBeNull();

    // 真实拨测拿到后端回执后，rid 才可点
    await userEvent.click(card.querySelector('[data-act="test"]') as HTMLButtonElement);
    await waitFor(() => expect(card.querySelector('[data-rid]')?.textContent).toBe('req_page_1'));
    await userEvent.click(card.querySelector('[data-rid]') as HTMLElement);
    await waitFor(() => {
      expect(screen.getByText(/定位 deepseek harness 的请求链路/)).toBeInTheDocument();
    });
  });

  it('一键接入（宿主真扫）：只展示真实命中，未命中不伪造行', async () => {
    mockAgentBackend((path) => (path === '/discover' ? { ok: true, cards: [] } : { ok: false, reason: 'unexpected' }));
    mockHostScan([
      { name: 'Claude Code', badge: 'p1', label: 'MVP·P1', source: 'claude.exe', signal: 'proc' },
    ]);
    render(<AgentOnboardPage />);
    await userEvent.click(screen.getByRole('button', { name: /自动发现并接入本机 Agent/ }));
    await waitFor(() => {
      expect(screen.getByText(/完成 · 发现并绑定 1 个 · 宿主真扫/)).toBeInTheDocument();
    }, { timeout: 4000 });
    // 只有 1 行真实命中（不为未命中 agent 补伪造发现行）
    expect(document.querySelectorAll('#found > .found')).toHaveLength(1);
    const row = document.querySelector('[data-disc="0"]') as HTMLElement;
    expect(row.textContent).toContain('已绑定');
    expect(row.textContent).toContain('proc · claude.exe');
    expect(row.textContent).toContain('宿主真扫');
    expect(document.querySelector('[data-disc="1"]')).toBeNull();
  });

  it('三路真扫合并：安装痕迹 + 进程 + MCP 配置 → 去重发现行 + 自动建卡', async () => {
    mockAgentBackend((path) => (path === '/discover'
      ? {
          ok: true,
          cards: [
            { agent_name: 'deepseek harness', status: 'CONNECTED' },
            { agent_name: 'Claude Code', status: 'CONNECTED' },
          ],
        }
      : { ok: false, reason: 'unexpected' }));
    mockHostApis({
      found: [
        { name: 'Claude Code', badge: 'p1', label: 'MVP·P1', source: 'claude.exe', signal: 'proc' },
      ],
      installed: [
        { agent: 'deepseek harness', via: 'cli', source: 'deepseek-harness --version → 0.9.1', version: '0.9.1', badge: 'p0', label: 'MVP·P0' },
        { agent: 'Claude Code', via: 'config', source: '~/.claude.json', badge: 'p1', label: 'MVP·P1' },
      ],
      mcpClients: [
        {
          id: 'claude-code', name: 'Claude Code', badge: 'p1', state: 'wired', writable: true,
          format: 'json', installed: true, displayPath: '~/.claude.json', hasAuth: true,
          rulesHint: '仓库根 CLAUDE.md（@AGENTS.md）',
        },
        {
          // 批次28-B：deepseek harness 宿主继承 —— 宿主 Qoder 已接入即本客户端 wired（无需独立配置）
          id: 'deepseek-harness', name: 'deepseek harness', badge: 'p0', state: 'wired', writable: true,
          format: 'unknown', installed: true, displayPath: null, hasAuth: true,
          rulesHint: '工作区 AGENTS.md',
        },
      ],
    });
    render(<AgentOnboardPage />);
    await userEvent.click(screen.getByRole('button', { name: /自动发现并接入本机 Agent/ }));

    await waitFor(() => {
      expect(screen.getByText(/完成 · 发现并绑定 2 个 · 宿主真扫/)).toBeInTheDocument();
    }, { timeout: 4000 });
    // 两路命中同一 Agent → 合并为一行（不重复建卡/建行）
    expect(document.querySelectorAll('#found > .found')).toHaveLength(2);
    expect(document.querySelectorAll('#cards > .af-panel')).toHaveLength(2);
    const claudeRow = document.querySelector('[data-disc="1"]') as HTMLElement;
    expect(claudeRow.textContent).toContain('安装痕迹（config）');
    expect(claudeRow.textContent).toContain('proc · claude.exe');
    // MCP 明细与入口卡均已取消（2026-12-07 用户要求）；接入页不再重复摘要/入口
    expect(document.querySelector('[data-testid="mcp-wire-summary"]')).toBeNull();
    expect(document.querySelector('[data-testid="mcp-moved-entry"]')).toBeNull();
  });

  it('非桌面壳（浏览器）：自动接入如实失败 → 失败提示 + 指向「手动检测」', async () => {
    mockAgentBackend(() => ({ ok: false, reason: 'unexpected' }));
    render(<AgentOnboardPage />);
    await userEvent.click(screen.getByRole('button', { name: /自动发现并接入本机 Agent/ }));

    await waitFor(() => {
      expect(screen.getByTestId('onboard-failure').textContent).toContain('非桌面壳环境');
    }, { timeout: 4000 });
    expect(screen.getByTestId('onboard-failure').textContent).toContain('手动检测');
    expect(screen.getByTestId('manual-detect')).toBeInTheDocument();
    expect(document.querySelectorAll('#cards > .af-panel')).toHaveLength(0); // 无宿主信号 → 不伪造卡片
  });

  it('页面启动补扫：有会话 + 无历史状态 → 自动扫描并接入（无需点击）', async () => {
    localStorage.setItem('session:realpage', 'sid_auto_scan');
    mockAgentBackend((path) => {
      if (path === '/api/me') {
        return {
          ok: true,
          context: {
            enterprise_id: 'ent_42', team_id: 'team_99', user_id: 'u_test',
            perspective: 'team', session_id: 'sid_auto_scan', role: 'admin',
          },
        };
      }
      if (path === '/discover') return { ok: true, cards: [] };
      return { ok: true };
    });
    mockHostApis({
      found: [{ name: 'Claude Code', badge: 'p1', label: 'MVP·P1', source: 'claude.exe', signal: 'proc' }],
      mcpClients: [{
        id: 'claude-code', name: 'Claude Code', badge: 'p1', state: 'wired', writable: true,
        format: 'json', installed: true, displayPath: '~/.claude.json', hasAuth: true,
        rulesHint: '仓库根 CLAUDE.md（@AGENTS.md）',
      }],
    });

    render(<AgentOnboardPage />);

    await waitFor(() => {
      expect(document.querySelectorAll('#cards > .af-panel')).toHaveLength(1);
    }, { timeout: 4000 });
    expect(document.querySelector('#scanState')?.textContent).toContain('完成 · 发现并绑定 1 个');
    expect(document.querySelectorAll('#found > .found')).toHaveLength(1);
  });

  it('页面启动补扫：本次登录会话已扫过 → 切回接入页不重复扫描（批次33-A，按 sid 记账不再是 60s 窗口）', async () => {
    localStorage.setItem('session:realpage', 'sid_auto_skip');
    seedOnboard(); // 已有「一键接入完成」持久化状态 → 挂载初始态直接回填卡片
    sessionStorage.setItem(ONBOARD_AUTOSCAN_KEY, 'sid_auto_skip'); // 本次登录已扫过
    let meCalls = 0;
    mockAgentBackend((path) => {
      if (path === '/api/me') {
        meCalls += 1;
        return {
          ok: true,
          context: {
            enterprise_id: 'ent_42', team_id: 'team_99', user_id: 'u_test',
            perspective: 'team', session_id: 'sid_auto_skip', role: 'admin',
          },
        };
      }
      return { ok: true };
    });
    let hostScanCalls = 0;
    (window as unknown as { __ELECTRON__: boolean }).__ELECTRON__ = true;
    (window as unknown as { api: unknown }).api = {
      hostScan: {
        run: () => {
          hostScanCalls += 1;
          return Promise.resolve({ found: [], evidence: {}, platform: 'win32', ok: true, scannedAt: Date.now() });
        },
      },
      hostAgentDetect: { run: () => Promise.resolve({ found: [], probes: {}, err: null }) },
      mcpClients: { list: () => Promise.resolve({ endpoint: 'http://127.0.0.1:8204/mcp', clients: [] }) },
    };

    render(<AgentOnboardPage />);
    await waitFor(() => expect(meCalls).toBeGreaterThan(0));
    await act(async () => { await new Promise((r) => setTimeout(r, 80)); });

    expect(hostScanCalls).toBe(0);
    expect(document.querySelector('#scanState')?.textContent).toContain('完成 · 发现并绑定 3 个');
    expect(screen.queryByTestId('onboard-failure')).toBeNull();
  });

  it('页面启动补扫：换了登录会话（sid 没扫过）→ 即使有历史接入状态仍补扫一轮', async () => {
    localStorage.setItem('session:realpage', 'sid_auto_new');
    seedOnboard();
    sessionStorage.setItem(ONBOARD_AUTOSCAN_KEY, 'sid_other_login'); // 上一轮登录的标记，不算本次
    mockAgentBackend((path) => {
      if (path === '/api/me') {
        return {
          ok: true,
          context: {
            enterprise_id: 'ent_42', team_id: 'team_99', user_id: 'u_test',
            perspective: 'team', session_id: 'sid_auto_new', role: 'admin',
          },
        };
      }
      if (path === '/discover') return { ok: true, cards: [] };
      return { ok: true };
    });
    let hostScanCalls = 0;
    (window as unknown as { __ELECTRON__: boolean }).__ELECTRON__ = true;
    (window as unknown as { api: unknown }).api = {
      hostScan: {
        run: () => {
          hostScanCalls += 1;
          return Promise.resolve({ found: [], evidence: {}, platform: 'win32', ok: true, scannedAt: Date.now() });
        },
      },
      hostAgentDetect: { run: () => Promise.resolve({ found: [], probes: {}, err: null }) },
      mcpClients: { list: () => Promise.resolve({ endpoint: 'http://127.0.0.1:8204/mcp', clients: [] }) },
    };

    render(<AgentOnboardPage />);
    await waitFor(() => expect(hostScanCalls).toBe(1), { timeout: 4000 });
    // 起扫即记账：扫描进行中切页再挂载，也不会再起第二轮
    expect(sessionStorage.getItem(ONBOARD_AUTOSCAN_KEY)).toBe('sid_auto_new');
  });

  it('页面启动补扫：无真实会话 → 登录门禁，不触发扫描', async () => {
    setTestOverride(false);
    let hostScanCalls = 0;
    (window as unknown as { __ELECTRON__: boolean }).__ELECTRON__ = true;
    (window as unknown as { api: unknown }).api = {
      hostScan: {
        run: () => {
          hostScanCalls += 1;
          return Promise.resolve({ found: [], evidence: {}, platform: 'win32', ok: true, scannedAt: Date.now() });
        },
      },
    };

    render(<AgentOnboardPage />);
    expect(screen.getByText('请先登录')).toBeInTheDocument();
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(hostScanCalls).toBe(0);
    setTestOverride(true);
  });

  it('卡片指标：后端审计成功率 + 平均延时 + 熔断 + 租户在首次挂载即显示', async () => {
    // /audit 返回真实结构（test + auto_bind，各带 durationMs）
    (globalThis as unknown as { fetch: typeof fetch }).fetch = ((input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : (input as Request).url;
      const path = url.replace(/^https?:\/\/[^/]+/, '').split('?')[0];
      const now = Date.now();
      const body = path === '/audit'
        ? {
            ok: true,
            audit: [
              { ts: now - 3000, action: 'auto_bind', agent: 'deepseek harness', status: 'CONNECTED', result: 'pass', durationMs: 100 },
              { ts: now - 2000, action: 'test', agent: 'deepseek harness', status: 'DEGRADED', result: 'fail', durationMs: 300 },
            ],
          }
        : path === '/agents'
          ? {
              ok: true,
              cards: [
                { agent_name: 'deepseek harness', status: 'DEGRADED', circuit: 'OPEN', priority: 'P0', lastTest: { ok: false, reason: '探测未命中' } },
              ],
            }
          : { ok: false, reason: 'unexpected' };
      return Promise.resolve({
        ok: body.ok, status: body.ok ? 200 : 422,
        json: () => Promise.resolve(body),
      }) as unknown as Promise<Response>;
    }) as typeof fetch;
    seedOnboard();
    render(<AgentOnboardPage />);
    const card = document.querySelectorAll('#cards > .af-panel')[0] as HTMLElement;
    await waitFor(() => {
      expect(card.textContent).toContain('熔断中');
    });
    await waitFor(() => {
      // 设计稿四块指标卡：通过率/平均耗时/最近检测/凭据
      expect(card.querySelector('[data-testid="detail-success-deepseek harness"]')?.textContent).toContain('50%');
      expect(card.querySelector('[data-testid="detail-success-deepseek harness"]')?.textContent).toContain('1/2');
      expect(card.textContent).toContain('200ms'); // (100 + 300) / 2
      expect(card.textContent).toContain('ent_42 / team_99'); // 真实租户（内核登录身份）
      expect(card.textContent).toContain('探测未命中');
    });
    expect((card.querySelector('[data-act="test"]') as HTMLButtonElement).disabled).toBe(true);
    expect(card.textContent).toContain('主通道 Webhook 熔断');
  });

  it('再次检测不到 → 提示删除卡片；确认后从名单与快照移除', async () => {
    // 历史命中过安装痕迹的 Cursor 卡片快照 + 本轮已完成的扫描（installed 命中名单为空 → 检测不到）
    const cursor = {
      ...SEED_AGENTS[1], name: 'Cursor', installHit: true, state: 'onboard' as const,
    };
    localStorage.setItem('agentOnboardDetectedAgents', JSON.stringify([
      { name: 'Cursor', card: cursor, addedAt: Date.now() },
    ]));
    writeOnboardState({
      lastOnboardAt: Date.now(),
      agentNames: ['Cursor'],
      source: 'host',
      installed: [],
      discovered: [],
    });
    mockAgentBackend(() => ({ ok: true }), []);
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    try {
      render(<AgentOnboardPage />);
      const notice = await screen.findByTestId('undetected-notice');
      expect(notice.textContent).toContain('Cursor');
      expect(screen.getByTestId('undetected-badge-Cursor').textContent).toBe('检测不到');
      await userEvent.click(screen.getByTestId('undetected-delete-Cursor'));
      expect(confirmSpy).toHaveBeenCalled();
      await waitFor(() => {
        expect(document.querySelector('[data-agent-name="Cursor"]')).toBeNull();
        expect(screen.queryByTestId('undetected-notice')).toBeNull();
      });
      // 持久化名单与本地快照均已移除
      const st = JSON.parse(localStorage.getItem('agentOnboardState') ?? '{}');
      expect(st.agentNames ?? []).not.toContain('Cursor');
      const detected = JSON.parse(localStorage.getItem('agentOnboardDetectedAgents') ?? '[]');
      expect(detected.map((s: { name: string }) => s.name)).not.toContain('Cursor');
    } finally {
      confirmSpy.mockRestore();
    }
  });

  it('用户取消确认 → 卡片保留不删除', async () => {
    const cursor = { ...SEED_AGENTS[1], name: 'Cursor', installHit: true, state: 'onboard' as const };
    localStorage.setItem('agentOnboardDetectedAgents', JSON.stringify([
      { name: 'Cursor', card: cursor, addedAt: Date.now() },
    ]));
    writeOnboardState({ lastOnboardAt: Date.now(), agentNames: ['Cursor'], source: 'host', installed: [], discovered: [] });
    mockAgentBackend(() => ({ ok: true }), []);
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
    try {
      render(<AgentOnboardPage />);
      await screen.findByTestId('undetected-notice');
      await userEvent.click(screen.getByTestId('undetected-delete-Cursor'));
      expect(confirmSpy).toHaveBeenCalled();
      expect(document.querySelector('[data-agent-name="Cursor"]')).not.toBeNull();
    } finally {
      confirmSpy.mockRestore();
    }
  });
});
