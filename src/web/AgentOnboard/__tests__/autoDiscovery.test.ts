// 批次16：三路真扫合并 + 自动写 MCP 的单元测试（mock window.api，不触真机）
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  autoWireMcpForAgents, mcpSpecForAgent, scanLocalAgents,
} from '../autoDiscovery.ts';
import { mcpWireNames } from '../autoOnboard.ts';
import { MCP_ENDPOINT } from '../../../agentOnboard/mcpClients.ts';
import type { InstalledAgent } from '../../../types/agentOnboard.ts';

const w = window as unknown as { __ELECTRON__?: boolean; api?: unknown };

function setApi(api: unknown) {
  w.__ELECTRON__ = true;
  w.api = api;
}

function installRow(agent: string, via: InstalledAgent['via'], source: string, version?: string): InstalledAgent {
  return {
    agent, via, source, ...(version ? { version } : {}),
    badge: agent === 'deepseek harness' ? 'p0' : 'p1',
    label: agent === 'deepseek harness' ? 'MVP·P0' : 'MVP·P1',
  };
}

afterEach(() => {
  delete w.__ELECTRON__;
  delete w.api;
});

describe('scanLocalAgents（三路真实扫描合并）', () => {
  it('安装痕迹 + 进程命中同一 Agent → 去重并保留两路证据；MCP 配置状态原样带出', async () => {
    const found = [
      { name: 'Claude Code', badge: 'p1' as const, label: 'MVP·P1', source: 'claude.exe', signal: 'proc' as const },
    ];
    setApi({
      hostScan: {
        run: () => Promise.resolve({ found, evidence: {}, platform: 'win32', ok: true, scannedAt: Date.now() }),
      },
      hostAgentDetect: {
        run: () => Promise.resolve({
          found: [
            installRow('deepseek harness', 'cli', 'where deepseek-harness → C:\\bin\\deepseek-harness.exe', '0.9.1'),
            installRow('Claude Code', 'config', '~/.claude.json'),
          ],
          probes: { cli: 'ok', config: 'ok' },
          err: null,
        }),
      },
      mcpClients: {
        list: () => Promise.resolve({
          endpoint: MCP_ENDPOINT,
          clients: [{ id: 'claude-code', name: 'Claude Code', state: 'wired', writable: true, format: 'json', installed: true }],
        }),
      },
    });
    const s = await scanLocalAgents();
    expect(s.ok).toBe(true);
    expect(s.capability).toBe('native');
    expect(s.source).toBe('host');
    expect(s.discovered.map((d) => d.name)).toEqual(['deepseek harness', 'Claude Code']); // p0 在前
    expect(s.discovered[0].signal).toContain('安装痕迹（cli）');
    expect(s.discovered[1].signal).toContain('安装痕迹（config）');
    expect(s.discovered[1].signal).toContain('proc · claude.exe'); // 两路证据都保留，不覆盖
    expect(s.mcpClients[0]).toMatchObject({ id: 'claude-code', state: 'wired' });
    expect(s.installedProbes).toMatchObject({ cli: 'ok' });
    expect(s.errors).toEqual([]);
  });

  it('聊天类桌面端（腾讯 ima / 豆包 / 千问等）不算 Agent：不进已装清单与发现列表', async () => {
    setApi({
      hostScan: {
        run: () => Promise.resolve({
          found: [{ name: '腾讯 ima', badge: 'p3' as const, label: '扩展·P3', source: 'ima.copilot.exe', signal: 'proc' as const }],
          evidence: {}, platform: 'win32', ok: true, scannedAt: Date.now(),
        }),
      },
      hostAgentDetect: {
        run: () => Promise.resolve({
          found: [
            installRow('腾讯 ima', 'app', 'D:\\Program Files\\ima\\ima.copilot\\ima.copilot.exe'),
            installRow('豆包', 'app', 'C:\\Users\\me\\AppData\\Local\\Doubao\\Application\\Doubao.exe'),
            installRow('Claude Code', 'app', 'C:\\Users\\me\\AppData\\Local\\Programs\\Claude\\Claude.exe'),
          ],
          probes: { app: 'ok' },
          err: null,
        }),
      },
      mcpClients: { list: () => Promise.resolve({ endpoint: MCP_ENDPOINT, clients: [] }) },
    });
    const s = await scanLocalAgents();
    expect(s.installed.map((f) => f.agent)).toEqual(['Claude Code']);
    expect(s.discovered.map((d) => d.name)).toEqual(['Claude Code']);
  });

  it('一路失败不影响其它路：成功路照常合并，失败路错误如实保留', async () => {
    setApi({
      hostScan: {
        run: () => Promise.resolve({
          found: [{ name: 'Codex', badge: 'p2' as const, label: '兜底·P2', source: 'codex.exe', signal: 'proc' as const }],
          evidence: {}, platform: 'win32', ok: true, scannedAt: Date.now(),
        }),
      },
      hostAgentDetect: { run: () => Promise.resolve({ found: [], probes: {}, err: null }) },
      // 缺 mcpClients → 该路抛「宿主能力缺失」，不得当成「没有 MCP 客户端」
    });
    const s = await scanLocalAgents();
    expect(s.ok).toBe(true);
    expect(s.discovered.map((d) => d.name)).toEqual(['Codex']);
    expect(s.mcpClients).toEqual([]);
    expect(s.errors.some((e) => e.includes('MCP 客户端配置扫描失败'))).toBe(true);
  });

  it('纯浏览器（无宿主能力）→ ok=false + 真实原因，绝不返回空列表冒充「未安装」', async () => {
    delete w.api;
    const s = await scanLocalAgents();
    expect(s.ok).toBe(false);
    expect(s.capability).toBe('none');
    expect(s.source).toBe('browser');
    expect(s.errors[0]).toContain('非桌面壳环境');
    expect(s.discovered).toEqual([]);
  });
});

describe('autoWireMcpForAgents（连通后自动写 MCP）', () => {
  const scan = {
    capability: 'native' as const,
    endpoint: MCP_ENDPOINT,
    mcpClients: [
      { id: 'claude-code', name: 'Claude Code', state: 'missing_entry' as const, writable: true, format: 'json', installed: true },
    ],
  };

  it('管理员 + 可写 JSON 客户端 → 真实调用 mcp:clientWire（带会话），记录新增', async () => {
    const wire = vi.fn(() => Promise.resolve({ ok: true, changed: true }));
    setApi({ mcpClients: { wire } });
    const s = await autoWireMcpForAgents(['Claude Code'], scan, { sid: 'sid_admin', role: 'admin' });
    expect(wire).toHaveBeenCalledWith('claude-code', 'sid_admin');
    expect(s.wired).toEqual(['Claude Code']);
    expect(s.changed).toEqual(['Claude Code']);
    expect(s.failed).toEqual([]);
  });

  it('非管理员 → 记为失败（需管理员），不调用写入', async () => {
    const wire = vi.fn();
    setApi({ mcpClients: { wire } });
    const s = await autoWireMcpForAgents(['Claude Code'], scan, { sid: 'sid_member', role: 'member' });
    expect(wire).not.toHaveBeenCalled();
    expect(s.failed[0]).toMatchObject({ client: 'Claude Code' });
    expect(s.failed[0].reason).toContain('需管理员');
  });

  it('无登录会话 → 如实失败，不冒充已接入', async () => {
    const wire = vi.fn();
    setApi({ mcpClients: { wire } });
    const s = await autoWireMcpForAgents(['Claude Code'], scan, { sid: null, role: null });
    expect(wire).not.toHaveBeenCalled();
    expect(s.failed[0].reason).toContain('无登录会话');
  });

  it('冲突配置拒绝覆盖 / 已 wired 直接计入 / TOML 与 Zcode 都自动写入（2026-11-28 起 Zcode 也有稳定配置文件）', async () => {
    const wire = vi.fn(() => Promise.resolve({ ok: true, changed: true }));
    setApi({ mcpClients: { wire } });
    const s = await autoWireMcpForAgents(
      ['Claude Code', 'Cursor', 'Codex', 'Zcode'],
      {
        capability: 'native',
        endpoint: MCP_ENDPOINT,
        mcpClients: [
          { id: 'claude-code', name: 'Claude Code', state: 'conflict', writable: true, format: 'json', installed: true, foundUrl: 'http://other:1234/mcp' },
          { id: 'cursor', name: 'Cursor', state: 'wired', writable: true, format: 'json', installed: true, hasStrictGate: true },
          { id: 'codex', name: 'Codex', state: 'missing_entry', writable: true, format: 'toml', installed: true },
          { id: 'zcode', name: 'Zcode', state: 'missing_auth', writable: true, format: 'json', installed: true },
        ],
      },
      { sid: 'sid_admin', role: 'admin' },
    );
    expect(wire).toHaveBeenCalledTimes(2);
    expect(wire).toHaveBeenCalledWith('codex', 'sid_admin');
    expect(wire).toHaveBeenCalledWith('zcode', 'sid_admin');
    expect(s.failed[0]).toMatchObject({ client: 'Claude Code' });
    expect(s.failed[0].reason).toContain('拒绝覆盖');
    expect(s.wired).toEqual(['Cursor', 'Codex', 'Zcode']);
    expect(s.changed).toEqual(['Codex', 'Zcode']);
    expect(s.manual).toEqual([]); // 当前配方里没有「无稳定配置文件」的客户端了
  });

  it('2026-12-12 方案 A：wired 但缺严格门禁头的老配置 → 仍调用 wire 补齐（不再直接跳过）', async () => {
    const wire = vi.fn(() => Promise.resolve({ ok: true, changed: true }));
    setApi({ mcpClients: { wire } });
    const s = await autoWireMcpForAgents(
      ['Cursor'],
      {
        capability: 'native',
        endpoint: MCP_ENDPOINT,
        mcpClients: [
          { id: 'cursor', name: 'Cursor', state: 'wired', writable: true, format: 'json', installed: true, hasStrictGate: false },
        ],
      },
      { sid: 'sid_admin', role: 'admin' },
    );
    expect(wire).toHaveBeenCalledTimes(1);
    expect(wire).toHaveBeenCalledWith('cursor', 'sid_admin');
    expect(s.wired).toEqual(['Cursor']);
    expect(s.changed).toEqual(['Cursor']);
    expect(s.failed).toEqual([]);
  });

  it('未收录 MCP 配方的 Agent（如 Zcode 之外的未知名）不计数，不伪造摘要', async () => {
    const s = await autoWireMcpForAgents(['SomeUnknownAgent'], scan, { sid: 'sid', role: 'admin' });
    expect(s).toEqual({ endpoint: MCP_ENDPOINT, wired: [], changed: [], manual: [], failed: [] });
  });

  it('mcpSpecForAgent 名称大小写不敏感', () => {
    expect(mcpSpecForAgent('claude code')?.id).toBe('claude-code');
    expect(mcpSpecForAgent('Nope')).toBeUndefined();
  });
});

// 2026-11-29 用户反馈「Agent 接入里有 SCNet，MCP 接入里没有」：
// 旧范围只写后端拨测 CONNECTED 的 agent，后端不认识的内置 π agent 桌面端永远进不来。
describe('一键接入的 MCP 写入范围', () => {
  it('后端接通名单 ∪ 本机发现名单：未注册但真发现的客户端也要写', () => {
    expect(mcpWireNames(['Qoder CN'], ['Qoder CN', 'SCNet 计算服务', 'Zcode']))
      .toEqual(['Qoder CN', 'SCNet 计算服务', 'Zcode']);
  });

  it('后端不可达（接通名单为空）时仍写本机发现的客户端', () => {
    expect(mcpWireNames([], ['SCNet 计算服务'])).toEqual(['SCNet 计算服务']);
  });

  it('SCNet 名称能对上 MCP 配方（否则并集里也写不了）', () => {
    expect(mcpSpecForAgent('SCNet 计算服务')?.id).toBe('scnet');
  });
});

// 2026-12-13 通用接入（B 层）：未登记配方的新装 Agent —— 安装目录交给主进程嗅探；
// 嗅探命中时按 `auto:<slug>` 行接进来，一键接入走同一条写配置路径。
describe('通用接入（结构嗅探配方）', () => {
  it('安装目录随 mcp:clients 下传；auto 行的实测结果并入卡片', async () => {
    let seenOpts: unknown;
    setApi({
      hostScan: { run: () => Promise.resolve({ found: [], probes: {}, platform: 'win32', ok: true, scannedAt: Date.now() }) },
      hostAgentDetect: {
        run: () => Promise.resolve({
          found: [{ ...installRow('Acme Agent', 'uninstall', 'uninstall:Acme Agent (D:/Acme)'), installDir: 'D:/Acme' }],
          probes: {}, err: null,
        }),
      },
      mcpClients: {
        list: (_sid?: string, opts?: unknown) => {
          seenOpts = opts;
          return Promise.resolve({
            endpoint: MCP_ENDPOINT,
            clients: [{
              id: 'auto:acme-agent', name: 'Acme Agent', state: 'wired', writable: true, format: 'json',
              installed: true, auto: true,
              live: { ok: true, status: 200, tools: 26, at: 1700000000000, ms: 12 },
            }],
            autoSniff: { sniffed: { 'Acme Agent': 'D:/Acme/mcp.json' }, candidates: {} },
          });
        },
      },
    });
    const s = await scanLocalAgents();
    expect((seenOpts as { genericAgents?: unknown[] })?.genericAgents).toEqual([
      { name: 'Acme Agent', dirs: ['D:/Acme'] },
    ]);
    expect(s.autoSniff?.sniffed['Acme Agent']).toBe('D:/Acme/mcp.json');
    const card = s.discovered.find((d) => d.name === 'Acme Agent')!;
    expect(card.mcp).toMatchObject({ checked: true, ok: true, tools: 26 });
  });

  it('一键接入：auto 行按 auto id 写入（不被当成「未收录、直接跳过」）', async () => {
    const wire = vi.fn(() => Promise.resolve({ ok: true, changed: true }));
    setApi({ mcpClients: { wire } });
    const scan = {
      capability: 'native' as const,
      endpoint: MCP_ENDPOINT,
      mcpClients: [{
        id: 'auto:acme-agent', name: 'Acme Agent', state: 'missing_entry' as const,
        writable: true, format: 'json', installed: true, auto: true,
      }],
    };
    const s = await autoWireMcpForAgents(['Acme Agent'], scan, { sid: 'sid_admin', role: 'admin' });
    expect(wire).toHaveBeenCalledWith('auto:acme-agent', 'sid_admin');
    expect(s).toMatchObject({ wired: ['Acme Agent'], changed: ['Acme Agent'] });
  });
});
