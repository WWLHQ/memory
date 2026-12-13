// MCP 客户端 node 层单测（批次15）：临时 home 真读真写
// 覆盖：状态扫描（已接入/缺令牌/无配置/冲突/无法解析/需手工）、备份 + 原子写入、拒绝覆盖、令牌不外泄。
import { afterEach, describe, expect, test } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { MCP_ENDPOINT, enableMcpClient, expandHome, readStoredToken, resolveAppDataDir, scanMcpClients, snippetForClient, wireMcpClient } from '../mcpClients.ts';

const TOKEN = 'node-token-xyz789';
const temps: string[] = [];

function tempHome(): string {
  const d = mkdtempSync(join(tmpdir(), 'mam-mcpclients-'));
  temps.push(d);
  return d;
}
function write(home: string, rel: string, text: string): string {
  const path = join(home, rel);
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, text, 'utf8');
  return path;
}
afterEach(() => {
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** 模拟「客户端真装了」：配置目录已存在。
 *  2026-12-12 起写配置不再代劳建目录（否则假阳性发现会把配置写进不存在的客户端目录）。 */
function installed(home: string, rel: string): void {
  mkdirSync(join(home, rel), { recursive: true });
}

function statusOf(home: string, id: string, opts: { currentToken?: string; recallEvidence?: readonly { ts: number; client?: unknown }[] } = {}) {
  // appData 也指到临时目录：隔离本机真实的 %APPDATA%/Trae CN/User/mcp.json
  return scanMcpClients({ home, appData: home, ...opts }).clients.find((c) => c.id === id)!;
}

describe('scanMcpClients', () => {
  test('安装依据：有配置文件=config；只有残留目录=marker；什么都没有=none', () => {
    const home = tempHome();
    const empty = statusOf(home, 'qoder-cn');
    expect(empty.installEvidence).toBe('none');
    expect(empty.installed).toBe(false);

    mkdirSync(join(home, '.qoder-cn'), { recursive: true });
    const marker = statusOf(home, 'qoder-cn');
    expect(marker.installed).toBe(true);
    expect(marker.installEvidence).toBe('marker');

    writeFileSync(join(home, '.qoder-cn', 'settings.json'), '{"mcpServers":{}}', 'utf8');
    const config = statusOf(home, 'qoder-cn');
    expect(config.installed).toBe(true);
    expect(config.installEvidence).toBe('config');
  });

  test('SCNet 实况：客户端装了但 MCP 配置从没生成过 → app 证据算已安装、可一键新建', () => {
    const home = tempHome();
    // 只有客户端自建的数据目录（真实机器上是 %APPDATA%\scnet-client：config.json / cli / Preferences）
    mkdirSync(join(home, 'AppData', 'Roaming', 'scnet-client'), { recursive: true });
    const c = statusOf(home, 'scnet');
    expect(c.installed).toBe(true);
    expect(c.installEvidence).toBe('app');
    // 配置缺失只代表「还没配 MCP」，不是卸载残留：状态必须是可新建的 no_config
    expect(c.state).toBe('no_config');
    expect(c.displayPath).toBe('~/.pi/agent/mcp.json');
  });

  test('只有泛痕迹目录（~/.pi）没有程序/数据目录 → 仍是 marker，不冒充已安装', () => {
    const home = tempHome();
    mkdirSync(join(home, '.pi'), { recursive: true });
    const c = statusOf(home, 'scnet');
    expect(c.installEvidence).toBe('marker');
  });

  test('deepseek harness YAML：只取 memagent-mcp 块内的令牌，不被前面 provider 的 Bearer 误取', () => {
    const home = tempHome();
    const WRONG = 'oc-ferry-api-key-0001';
    const RIGHT = 'memagent-current-token-0002';
    write(home, '.dsh/profiles/desktop/cordis.patch.yml', [
      '- id: llm-pi-ai',
      '  name: "@deepseek-ai/dsh-llm-pi-ai"',
      '  config:',
      '    providers:',
      '      oc-ferry:',
      '        headers:',
      `          Authorization: Bearer ${WRONG}`,
      '',
      '- insert:',
      '    - id: memagent-mcp',
      "      name: '@deepseek-ai/dsh-mcp-client'",
      '      config:',
      '        url: http://127.0.0.1:8204/mcp',
      '        headers:',
      `          Authorization: Bearer ${RIGHT}`,
      '          X-Memagent-Client: deepseek-harness',
      '',
    ].join('\n'));
    expect(readStoredToken('deepseek-harness', { home, appData: home })).toBe(RIGHT);
  });

  test('无任何配置：所有客户端如实报告 no_config / manual，且不含令牌', () => {
    const home = tempHome();
    const scan = scanMcpClients({ home, appData: home });
    expect(scan.endpoint).toBe(MCP_ENDPOINT);
    expect(scan.clients.length).toBeGreaterThanOrEqual(10);

    const qoder = scan.clients.find((c) => c.id === 'qoder-cn')!;
    expect(qoder.state).toBe('no_config');
    expect(qoder.installed).toBe(false);
    expect(qoder.displayPath).toBe('~/.qoder-cn/settings.json');

    // 批次27：Trae CN 有稳定配置路径（%APPDATA%），临时 home/appData 下为 no_config
    const trae = scan.clients.find((c) => c.id === 'trae-cn')!;
    expect(trae.state).toBe('no_config');
    expect(trae.displayPath).toBe('%APPDATA%/Trae CN/User/mcp.json');
    expect(trae.path).toBe(join(home, 'Trae CN/User/mcp.json'));

    const dump = JSON.stringify(scan);
    expect(dump).not.toContain(TOKEN);
    expect(dump).not.toContain('Bearer ');
  });

  test('已接入 / 缺令牌 / 冲突 / 无法解析 按真实文件内容判定', () => {
    const home = tempHome();
    write(home, '.qoder-cn/settings.json', JSON.stringify({
      mcpServers: { 'MultiAgent Memory': { type: 'http', url: MCP_ENDPOINT, headers: { Authorization: `Bearer ${TOKEN}` } } },
    }));
    // Claude Code 实测缺陷复现：条目存在但没有 headers → 401
    write(home, '.claude.json', JSON.stringify({
      mcpServers: { memagent: { type: 'http', url: MCP_ENDPOINT } },
    }));
    write(home, '.cursor/mcp.json', JSON.stringify({
      mcpServers: { 'MultiAgent Memory': { url: 'http://127.0.0.1:9999/mcp' } },
    }));
    write(home, '.gemini/settings.json', '{bad');
    write(home, '.codex/config.toml', [
      '[mcp_servers.multiagent_memory]',
      `url = "${MCP_ENDPOINT}"`,
      `http_headers = { Authorization = "Bearer ${TOKEN}" }`,
      '',
    ].join('\n'));

    expect(statusOf(home, 'qoder-cn').state).toBe('wired');
    expect(statusOf(home, 'qoder-cn').hasAuth).toBe(true);
    expect(statusOf(home, 'qoder-cn').installed).toBe(true);

    expect(statusOf(home, 'claude-code').state).toBe('missing_auth');
    expect(statusOf(home, 'claude-code').hasAuth).toBe(false);

    const cursor = statusOf(home, 'cursor');
    expect(cursor.state).toBe('conflict');
    expect(cursor.foundUrl).toBe('http://127.0.0.1:9999/mcp');

    expect(statusOf(home, 'gemini-cli').state).toBe('invalid');
    expect(statusOf(home, 'gemini-cli').error).toBeTruthy();

    expect(statusOf(home, 'codex').state).toBe('wired');

    // 扫描结果（渲染层可见）绝不带令牌
    expect(JSON.stringify(scanMcpClients({ home, appData: home }))).not.toContain(TOKEN);
  });

  test('超过 8 MiB 的配置 → invalid（拒绝读写）', () => {
    const home = tempHome();
    const huge = `{"pad":"${'x'.repeat(8 * 1024 * 1024 + 10)}"}`;
    write(home, '.qoder-cn/settings.json', huge);
    const st = statusOf(home, 'qoder-cn');
    expect(st.state).toBe('invalid');
    expect(st.error).toContain('8 MiB');
  });
});

describe('snippetForClient', () => {
  test('JSON/TOML/手工 三种片段都含真实令牌（仅返回给调用方）', () => {
    expect(snippetForClient('qoder-cn', TOKEN)).toContain(`Bearer ${TOKEN}`);
    expect(snippetForClient('codex', TOKEN)).toContain('http_headers');
    expect(snippetForClient('trae-cn', TOKEN)).toContain(TOKEN);
    expect(() => snippetForClient('nope', TOKEN)).toThrow('未知 MCP 客户端');
  });
});

describe('wireMcpClient', () => {
  test('目录已存在但无配置 → 新建文件并写入（无备份），扫描转为 wired', () => {
    const home = tempHome();
    installed(home, '.cursor');
    const r = wireMcpClient('cursor', TOKEN, { home, now: Date.UTC(2026, 9, 30, 16, 0, 0) });
    expect(r.ok).toBe(true);
    expect(r.changed).toBe(true);
    expect(r.path).toBe(join(home, '.cursor/mcp.json'));
    expect(r.backupPath).toBeUndefined();
    expect(existsSync(r.path!)).toBe(true);

    const text = readFileSync(r.path!, 'utf8');
    expect(text).toContain(`Bearer ${TOKEN}`);
    expect(statusOf(home, 'cursor').state).toBe('wired');
    // 返回值不含令牌
    expect(JSON.stringify(r)).not.toContain(TOKEN);
  });

  test('客户端目录不存在 → 拒绝写入且不代劳建目录、不落文件（假阳性不得凭空造客户端）', () => {
    const home = tempHome();
    const r = wireMcpClient('gemini-cli', TOKEN, { home });
    expect(r.ok).toBe(false);
    expect(String(r.error)).toContain('客户端目录不存在');
    expect(existsSync(join(home, '.gemini'))).toBe(false);
    expect(statusOf(home, 'gemini-cli').state).toBe('no_config');
  });

  test('缺令牌 → 备份原文件后补齐 Authorization；再次执行幂等', () => {
    const home = tempHome();
    const original = JSON.stringify({ mcpServers: { memagent: { type: 'http', url: MCP_ENDPOINT } } }, null, 2);
    const path = write(home, '.claude.json', original);

    const r = wireMcpClient('claude-code', TOKEN, { home, now: Date.UTC(2026, 9, 30, 16, 30, 0) });
    expect(r.ok).toBe(true);
    expect(r.changed).toBe(true);
    expect(r.backupPath).toBeTruthy();
    expect(readFileSync(r.backupPath!, 'utf8')).toBe(original);
    expect(statusOf(home, 'claude-code').state).toBe('wired');

    const again = wireMcpClient('claude-code', TOKEN, { home });
    expect(again).toMatchObject({ ok: true, changed: false, path });
    const backups = readdirSync(home).filter((f) => f.startsWith('.claude.json.bak-'));
    expect(backups).toHaveLength(1); // 幂等：不重复备份
  });

  test('同名条目指向其它端点 → 拒绝写入，文件保持原样', () => {
    const home = tempHome();
    const original = JSON.stringify({ mcpServers: { 'MultiAgent Memory': { url: 'http://other/mcp' } } });
    const path = write(home, '.cursor/mcp.json', original);
    const r = wireMcpClient('cursor', TOKEN, { home });
    expect(r.ok).toBe(false);
    expect(r.error).toContain('拒绝覆盖');
    expect(readFileSync(path, 'utf8')).toBe(original);
  });

  test('无法解析 → 拒绝写入，绝不改坏文件', () => {
    const home = tempHome();
    write(home, '.qoder-cn/settings.json', '{bad');
    const r = wireMcpClient('qoder-cn', TOKEN, { home });
    expect(r.ok).toBe(false);
    expect(r.error).toContain('无法解析');
    expect(readFileSync(join(home, '.qoder-cn/settings.json'), 'utf8')).toBe('{bad');
  });

  test('TOML 客户端（Codex）：目录已存在但无配置 → 新建并写入；缺令牌 → 备份后补齐；幂等', () => {
    const home = tempHome();
    installed(home, '.codex');
    const first = wireMcpClient('codex', TOKEN, { home, now: Date.UTC(2026, 9, 30, 16, 0, 0) });
    expect(first.ok).toBe(true);
    expect(first.changed).toBe(true);
    expect(first.path).toBe(join(home, '.codex/config.toml'));
    expect(first.backupPath).toBeUndefined();
    expect(statusOf(home, 'codex').state).toBe('wired');
    expect(JSON.stringify(first)).not.toContain(TOKEN);

    const again = wireMcpClient('codex', TOKEN, { home });
    expect(again).toMatchObject({ ok: true, changed: false });
  });

  test('TOML 已有其它段/缺 Authorization → 备份后只补本段，其它配置不动', () => {
    const home = tempHome();
    const original = ['model = "gpt-5"', '', '[mcp_servers.multiagent_memory]', `url = "${MCP_ENDPOINT}"`, '', '[other]', 'key = "keep"', ''].join('\n');
    const path = write(home, '.codex/config.toml', original);
    const r = wireMcpClient('codex', TOKEN, { home, now: Date.UTC(2026, 9, 30, 17, 0, 0) });
    expect(r.ok).toBe(true);
    expect(r.changed).toBe(true);
    expect(r.backupPath).toBeTruthy();
    expect(readFileSync(r.backupPath!, 'utf8')).toBe(original);
    const text = readFileSync(path, 'utf8');
    expect(text).toContain('model = "gpt-5"');
    expect(text).toContain('[other]\nkey = "keep"');
    expect(statusOf(home, 'codex').state).toBe('wired');
  });

  test('TOML 同名段指向其它端点 → 拒绝写入，文件保持原样', () => {
    const home = tempHome();
    const original = '[mcp_servers.multiagent_memory]\nurl = "http://other/mcp"\n';
    const path = write(home, '.codex/config.toml', original);
    const r = wireMcpClient('codex', TOKEN, { home });
    expect(r.ok).toBe(false);
    expect(r.error).toContain('拒绝覆盖');
    expect(readFileSync(path, 'utf8')).toBe(original);
  });

  test('2026-11-28：Zcode 有稳定配置文件 → 可代写；补齐令牌并按本客户端 id 重写身份头，其它请求头保留', () => {
    const home = tempHome();
    const path = write(home, '.zcode/mcp.json', JSON.stringify({
      mcpServers: {
        'multiagent-memory': {
          type: 'http',
          url: MCP_ENDPOINT,
          headers: {
            'X-Memagent-Render': 'fold',
            Authorization: `Bearer ${TOKEN}`,
            // 现状：身份头被写成了别的客户端 id（服务端会把 Zcode 的调用记到 dsh 名下）
            'X-Memagent-Client': 'deepseek-harness',
          },
        },
      },
    }));

    const before = statusOf(home, 'zcode', { currentToken: TOKEN });
    expect(before.state).toBe('wired');
    expect(before.hasClientId).toBe(false);
    expect(before.foundClientId).toBe('deepseek-harness');
    expect(before.installEvidence).toBe('config');

    const r = wireMcpClient('zcode', TOKEN, { home, currentToken: TOKEN, now: Date.UTC(2026, 10, 28, 12, 0, 0) });
    expect(r).toMatchObject({ ok: true, changed: true });
    expect(JSON.stringify(r)).not.toContain(TOKEN);

    const parsed = JSON.parse(readFileSync(path, 'utf8')) as {
      mcpServers: Record<string, { type?: string; url?: string; headers?: Record<string, string> }>;
    };
    expect(parsed.mcpServers['multiagent-memory']?.url).toBe(MCP_ENDPOINT);
    expect(parsed.mcpServers['multiagent-memory']?.headers?.['X-Memagent-Client']).toBe('zcode');
    expect(parsed.mcpServers['multiagent-memory']?.headers?.['X-Memagent-Render']).toBe('fold');
    expect(statusOf(home, 'zcode', { currentToken: TOKEN }).hasClientId).toBe(true);
  });
});

// ── 批次26-B P2-15：备份含明文令牌，最多保留 3 份，旧份自动清理；不留 .tmp 残留 ──
describe('wireMcpClient P2-15 备份清理', () => {
  test('连续 5 次写入 → 只保留最新 3 份备份，无 .tmp 残留', () => {
    const home = tempHome();
    for (let i = 0; i < 5; i++) {
      // 每轮把文件退回「缺令牌」状态，迫使 wire 重新备份 + 写入
      write(home, '.claude.json', JSON.stringify({ mcpServers: { memagent: { type: 'http', url: MCP_ENDPOINT } } }));
      const r = wireMcpClient('claude-code', TOKEN, { home, now: Date.UTC(2026, 9, 30, 16, i, 0) });
      expect(r.ok).toBe(true);
      expect(r.changed).toBe(true);
    }
    const backups = readdirSync(home).filter((f) => f.startsWith('.claude.json.bak-')).sort();
    expect(backups).toHaveLength(3);
    // 保留的是时间戳最新的 3 份（最旧两份已被清理）
    expect(backups[0]).toContain('2026-10-30T16-02');
    expect(backups[2]).toContain('2026-10-30T16-04');
    expect(readdirSync(home).some((f) => f.includes('.tmp-'))).toBe(false);
  });
});

// ── 批次27：用户验收反馈「一键适配全部只出片段没真接入」——
// ① Trae CN 实机确认稳定配置 %APPDATA%/Trae CN/User/mcp.json，升级为可自动写入；
// ② 「已接入」须校验配置内令牌与当前 mcp-token.txt 一致，过期降级 missing_auth 让一键适配修复。
describe('批次27 Trae CN 真写', () => {
  test('%APPDATA% 路径展开', () => {
    expect(expandHome('%APPDATA%/Trae CN/User/mcp.json', '/h', '/a')).toBe(join('/a', 'Trae CN/User/mcp.json'));
    expect(expandHome('~/.x', '/h', '/a')).toBe(join('/h', '.x'));
  });

  test('2026-12-06：APPDATA 指向不存在目录时回退到用户目录，Trae 配置不再误判缺失', () => {
    const home = tempHome();
    const old = process.env.APPDATA;
    try {
      process.env.APPDATA = join(home, 'no-such-appdata');
      expect(resolveAppDataDir(home)).toBe(join(home, 'AppData', 'Roaming'));
    } finally {
      if (old === undefined) delete process.env.APPDATA;
      else process.env.APPDATA = old;
    }
  });

  test('2026-12-06 二次实机：env APPDATA 存在但不是用户 Roaming（C:\\LHQ\\...）→ 仍取 <home>/AppData/Roaming', () => {
    const home = tempHome();
    const fakeEnv = join(home, 'fake-host-appdata');
    mkdirSync(join(home, 'AppData', 'Roaming'), { recursive: true });
    mkdirSync(fakeEnv, { recursive: true });
    const old = process.env.APPDATA;
    try {
      process.env.APPDATA = fakeEnv;
      // 判据不是「env 存不存在」，而是「哪个是真 Roaming」：标准布局优先
      expect(resolveAppDataDir(home)).toBe(join(home, 'AppData', 'Roaming'));
      // 真实 TRAE 配置写在标准路径 → 必须被检出（不是 配置缺失 / 仅安装痕迹）
      const traeDir = join(home, 'AppData', 'Roaming', 'Trae CN', 'User');
      mkdirSync(traeDir, { recursive: true });
      writeFileSync(join(traeDir, 'mcp.json'), JSON.stringify({ mcpServers: {} }), 'utf8');
      // 不显式传 appData：走 resolveAppDataDir 的真实判定
      const st = scanMcpClients({ home }).clients.find((c) => c.id === 'trae-cn')!;
      expect(st.installEvidence).toBe('config');
      expect(st.installed).toBe(true);
    } finally {
      if (old === undefined) delete process.env.APPDATA;
      else process.env.APPDATA = old;
    }
  });

  test('Trae：已有其它服务器 → missing_entry；一键写入保留原条目并补本服务；复扫 wired', () => {
    const home = tempHome();
    const traeDir = join(home, 'Trae CN', 'User');
    mkdirSync(traeDir, { recursive: true });
    const original = JSON.stringify({ mcpServers: { 'mcp-obsidian': { command: 'npx', args: ['-y', 'obsidian-mcp'] } } }, null, 2);
    writeFileSync(join(traeDir, 'mcp.json'), original, 'utf8');

    expect(statusOf(home, 'trae-cn').state).toBe('missing_entry');
    expect(statusOf(home, 'trae-cn').installed).toBe(true);

    const r = wireMcpClient('trae-cn', TOKEN, { home, appData: home, now: Date.UTC(2026, 9, 31, 10, 0, 0) });
    expect(r.ok).toBe(true);
    expect(r.changed).toBe(true);
    expect(r.backupPath).toBeTruthy();
    expect(readFileSync(r.backupPath!, 'utf8')).toBe(original);
    expect(JSON.stringify(r)).not.toContain(TOKEN);

    const text = readFileSync(join(traeDir, 'mcp.json'), 'utf8');
    const parsed = JSON.parse(text) as { mcpServers: Record<string, { url?: string; command?: string; headers?: Record<string, string> }> };
    expect(parsed.mcpServers['mcp-obsidian'].command).toBe('npx'); // 其它条目原样保留
    expect(parsed.mcpServers['MultiAgent Memory'].url).toBe(MCP_ENDPOINT);
    expect(parsed.mcpServers['MultiAgent Memory'].headers?.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(statusOf(home, 'trae-cn').state).toBe('wired');
  });

  test('Trae：同名条目指向其它端点 → 拒绝覆盖', () => {
    const home = tempHome();
    const original = JSON.stringify({ mcpServers: { 'MultiAgent Memory': { url: 'http://other/mcp' } } });
    const path = write(home, 'Trae CN/User/mcp.json', original);
    const r = wireMcpClient('trae-cn', TOKEN, { home, appData: home });
    expect(r.ok).toBe(false);
    expect(r.error).toContain('拒绝覆盖');
    expect(readFileSync(path, 'utf8')).toBe(original);
  });
});

// ── 批次28-B/28-D：三个客户端的再审查 ——
// ① WorkBuddy：28-D 实机确认稳定配置 ~/.workbuddy/mcp.json（应用内编辑器直显该路径）→ 升级可写（备份+合并）；
// ② deepseek harness：无独立配置面，MCP 随宿主 Qoder 下发 → inheritsFrom，一键接入委托宿主真实写入；
// ③ Zcode：配置存应用内部存储（表单/JSON 两种方式，无文件路径）→ 保持手工指引（诚实，不伪造）。
describe('批次28-B/28-D 三客户端再审查', () => {
  test('WorkBuddy：~/.workbuddy/mcp.json 按内容判定状态；一键写入备份+合并保留其它条目，复扫 wired', () => {
    const home = tempHome();
    expect(statusOf(home, 'workbuddy').state).toBe('no_config');

    const original = JSON.stringify({ mcpServers: { 'wb-other': { command: 'npx', args: ['-y', 'wb-mcp'] } } }, null, 2);
    write(home, '.workbuddy/mcp.json', original);
    expect(statusOf(home, 'workbuddy', { currentToken: TOKEN }).state).toBe('missing_entry');
    expect(statusOf(home, 'workbuddy').path).toContain(join('.workbuddy', 'mcp.json'));

    const r = wireMcpClient('workbuddy', TOKEN, { home, now: Date.UTC(2026, 9, 31, 14, 0, 0) });
    expect(r.ok).toBe(true);
    expect(r.changed).toBe(true);
    expect(r.backupPath).toBeTruthy();
    expect(readFileSync(r.backupPath!, 'utf8')).toBe(original);
    expect(JSON.stringify(r)).not.toContain(TOKEN);

    const parsed = JSON.parse(readFileSync(join(home, '.workbuddy', 'mcp.json'), 'utf8')) as {
      mcpServers: Record<string, { type?: string; url?: string; command?: string; headers?: Record<string, string> }>;
    };
    expect(parsed.mcpServers['wb-other'].command).toBe('npx'); // 其它条目原样保留
    expect(parsed.mcpServers['MultiAgent Memory'].type).toBe('http');
    expect(parsed.mcpServers['MultiAgent Memory'].url).toBe(MCP_ENDPOINT);
    expect(parsed.mcpServers['MultiAgent Memory'].headers?.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(statusOf(home, 'workbuddy', { currentToken: TOKEN }).state).toBe('wired');

    // 同名条目指向其它端点 → 拒绝覆盖
    const conflict = wireMcpClient('workbuddy', TOKEN, {
      home: (() => {
        const h = tempHome();
        write(h, '.workbuddy/mcp.json', JSON.stringify({ mcpServers: { 'MultiAgent Memory': { type: 'http', url: 'http://other/mcp' } } }));
        return h;
      })(),
    });
    expect(conflict.ok).toBe(false);
    expect(conflict.error).toContain('拒绝覆盖');
  });

  test('deepseek harness：读自己的 cordis.patch.yml（无文件 → 可新建；有插件但缺头 → 可补）', () => {
    const home = tempHome();
    // 无配置文件 → 可新建（不再 manual，也不再看宿主脸色）
    const empty = statusOf(home, 'deepseek-harness');
    expect(empty.state).toBe('no_config');
    expect(empty.displayPath).toBe('~/.dsh/profiles/desktop/cordis.patch.yml');

    // 宿主 Qoder 接入与否都不再影响 DSH 自己的判定
    write(home, '.qoder-cn/settings.json', JSON.stringify({
      mcpServers: { 'MultiAgent Memory': { type: 'http', url: MCP_ENDPOINT, headers: { Authorization: `Bearer ${TOKEN}` } } },
    }));
    expect(statusOf(home, 'deepseek-harness').state).toBe('no_config');
  });

  test('deepseek harness 一键接入：只改自己的 YAML 插件，宿主配置一个字都不动', () => {
    const home = tempHome();
    const qoderPath = write(home, '.qoder-cn/settings.json', JSON.stringify({ theme: 'dark', mcpServers: {} }));
    const dshPath = write(home, '.dsh/profiles/desktop/cordis.patch.yml', [
      '# 其它插件',
      '- id: session-log-deepseek',
      '  name: "@deepseek-ai/dsh-session-log-deepseek"',
      '  config:',
      '    enabled: false',
      '',
    ].join('\n'));

    const r = wireMcpClient('deepseek-harness', TOKEN, { home, appData: home, currentToken: TOKEN, now: Date.UTC(2026, 10, 28, 12, 0, 0) });
    expect(r.ok).toBe(true);
    expect(r.changed).toBe(true);
    expect(r.backupPath).toBeTruthy();
    expect(JSON.stringify(r)).not.toContain(TOKEN);

    const yaml = readFileSync(dshPath, 'utf8');
    expect(yaml).toContain('# 其它插件');
    expect(yaml).toContain('- id: session-log-deepseek');
    expect(yaml).toContain('- id: memagent-mcp');
    expect(yaml).toContain(`Authorization: Bearer ${TOKEN}`);
    expect(yaml).toContain('X-Memagent-Client: deepseek-harness');
    // 宿主配置没被顺手改写
    expect(readFileSync(qoderPath, 'utf8')).toBe(JSON.stringify({ theme: 'dark', mcpServers: {} }));
    const after = statusOf(home, 'deepseek-harness', { currentToken: TOKEN });
    expect(after.state).toBe('wired');
    expect(after.hasClientId).toBe(true);
  });

  test('deepseek harness 一键接入：同时把折叠卡插件复制进 profile 并登记 package.json（幂等 + 扫描可见）', () => {
    const home = tempHome();
    write(home, '.dsh/profiles/desktop/cordis.patch.yml', [
      '# 其它插件',
      '- id: session-log-deepseek',
      '  name: "@deepseek-ai/dsh-session-log-deepseek"',
      '  config:',
      '    enabled: false',
      '',
    ].join('\n'));
    const src = join(process.cwd(), 'dsh-plugins', 'memagent-recall-card');
    const r = wireMcpClient('deepseek-harness', TOKEN, { home, appData: home, pluginSourceDir: src, now: Date.UTC(2026, 10, 28, 12, 0, 0) });
    expect(r.ok).toBe(true);
    expect(r.plugin).toMatchObject({ ok: true, changed: true });
    expect(r.plugin!.files).toBeGreaterThan(0);
    const pkg = JSON.parse(readFileSync(join(home, '.dsh/profiles/desktop/package.json'), 'utf8'));
    expect(pkg.dependencies['@local/memagent-recall-card']).toBe('file:./vendor/memagent-recall-card');
    expect(pkg.dsh.profile.bundles).toContain('@local/memagent-recall-card');
    // 幂等：再接一次不重复复制、不产生多余备份
    const again = wireMcpClient('deepseek-harness', TOKEN, { home, appData: home, pluginSourceDir: src });
    expect(again.plugin).toMatchObject({ ok: true, changed: false });
    // 扫描能看到插件已安装
    const scan = scanMcpClients({ home, appData: home });
    expect(scan.clients.find((c) => c.id === 'deepseek-harness')?.pluginInstalled).toBe(true);
  });

  test('Zcode：配置在 ~/.zcode/mcp.json（软链接目录也算），有文件即 config 依据', () => {
    const home = tempHome();
    const z = statusOf(home, 'zcode');
    expect(z.writable).toBe(true);
    expect(z.displayPath).toBe('~/.zcode/mcp.json');
    expect(z.state).toBe('no_config');
    write(home, '.zcode/mcp.json', JSON.stringify({ mcpServers: {} }));
    expect(statusOf(home, 'zcode').installEvidence).toBe('config');
  });
});

describe('批次27 令牌过期检测（防假「已接入」）', () => {
  test('配置内令牌 ≠ 当前令牌 → 降级 missing_auth 并提示可修复；一键写入补齐后复扫 wired', () => {
    const home = tempHome();
    write(home, '.qoder-cn/settings.json', JSON.stringify({
      mcpServers: { 'MultiAgent Memory': { type: 'http', url: MCP_ENDPOINT, headers: { Authorization: 'Bearer stale-token' } } },
    }));

    // 不传 currentToken（旧口径）：仍报 wired；传了才校验
    expect(statusOf(home, 'qoder-cn').state).toBe('wired');
    const stale = statusOf(home, 'qoder-cn', { currentToken: TOKEN });
    expect(stale.state).toBe('missing_auth');
    expect(stale.hasAuth).toBe(true);
    expect(stale.note).toContain('不一致');
    expect(JSON.stringify(stale)).not.toContain('stale-token');

    const r = wireMcpClient('qoder-cn', TOKEN, { home, currentToken: TOKEN });
    expect(r).toMatchObject({ ok: true, changed: true });
    expect(statusOf(home, 'qoder-cn', { currentToken: TOKEN }).state).toBe('wired');
  });

  test('配置内令牌与当前一致 → 保持 wired（不误报）', () => {
    const home = tempHome();
    write(home, '.codex/config.toml', [
      '[mcp_servers.multiagent_memory]',
      `url = "${MCP_ENDPOINT}"`,
      `http_headers = { Authorization = "Bearer ${TOKEN}" }`,
      '',
    ].join('\n'));
    expect(statusOf(home, 'codex', { currentToken: TOKEN }).state).toBe('wired');
  });
});

describe('applyRecallEvidence（批次30：审计证据升级）', () => {
  test('缺条目的 Zcode（有配置文件但没本服务）+ 真实调用审计 → wired（以审计为准）', () => {
    const home = tempHome();
    write(home, '.zcode/mcp.json', JSON.stringify({ mcpServers: {} }));
    expect(statusOf(home, 'zcode').state).toBe('missing_entry');
    const zc = statusOf(home, 'zcode', {
      recallEvidence: [{ ts: Date.now(), client: 'zcode/0.16.9' }],
    });
    expect(zc.state).toBe('wired');
    expect(zc.hasAuth).toBe(true);
    expect(zc.note).toContain('审计检测到真实调用 1 次');
    expect(zc.note).toContain('以审计为准');
  });

  test('调用方名不匹配（UA 兜底串 / 未知客户端）不升级', () => {
    const home = tempHome();
    write(home, '.zcode/mcp.json', JSON.stringify({ mcpServers: {} }));
    const zc = statusOf(home, 'zcode', {
      recallEvidence: [{ ts: Date.now(), client: 'Cursor (UA)' }, { ts: Date.now(), client: 'unknown-agent/1.0' }],
    });
    expect(zc.state).toBe('missing_entry');
  });

  test('conflict / invalid：文件真实存在但有错 → 审计不替代修复，保持原状', () => {
    const home = tempHome();
    write(home, '.qoder-cn/settings.json', JSON.stringify({
      mcpServers: { 'MultiAgent Memory': { type: 'http', url: 'http://127.0.0.1:9999/mcp' } },
    }));
    const q = statusOf(home, 'qoder-cn', {
      recallEvidence: [{ ts: Date.now(), client: 'qoder/1.0' }],
    });
    expect(q.state).toBe('conflict');
  });

  test('deepseek harness：auditClientIds 命中 dsh-mcp-client → 即使宿主未接入也升级 wired', () => {
    const home = tempHome();
    mkdirSync(join(home, '.dsh'), { recursive: true });
    const dsh = statusOf(home, 'deepseek-harness', {
      recallEvidence: [{ ts: Date.now(), client: 'dsh-mcp-client/0.0.1' }],
    });
    expect(dsh.state).toBe('wired');
    expect(dsh.note).toContain('审计检测到真实调用');
  });

  test('无证据 / 空数组：完全不影响原判定', () => {
    const home = tempHome();
    expect(statusOf(home, 'zcode').state).toBe('no_config');
    expect(statusOf(home, 'zcode', { recallEvidence: [] }).state).toBe('no_config');
  });
});

// 批次41-X：显式身份头 X-Memagent-Client —— 一键接入写入、扫描如实报告、缺头可补写。
// 这一条消除的是 41-S 方案 B 的残留：通用 UA（Node/Electron 都发 `node`）上「最后一次 initialize 赢」
// 会把甲客户端的调用记到乙名下（连带把乙升级成「已接入」以及发错展示档位）。
describe('批次41-X 显式身份头（写入 + 检出 + 补写）', () => {
  const HEADER = 'X-Memagent-Client';

  function jsonEntry(withHeader: boolean, token = TOKEN): Record<string, unknown> {
    const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
    if (withHeader) headers[HEADER] = 'qoder-cn';
    return { type: 'http', url: MCP_ENDPOINT, headers };
  }

  test('老配置（有令牌、无身份头）→ 仍 wired，但 hasClientId=false 且给出「补身份头」说明', () => {
    const home = tempHome();
    write(home, '.qoder-cn/settings.json', JSON.stringify({ mcpServers: { 'MultiAgent Memory': jsonEntry(false) } }));
    const q = statusOf(home, 'qoder-cn', { currentToken: TOKEN });
    expect(q.state).toBe('wired');
    expect(q.hasClientId).toBe(false);
    expect(q.note).toContain(HEADER);
    expect(q.note).toContain('补身份头');
  });

  test('41-X 之后写入的配置 → hasClientId=true，不再提示补写', () => {
    const home = tempHome();
    write(home, '.qoder-cn/settings.json', JSON.stringify({ mcpServers: { 'MultiAgent Memory': jsonEntry(true) } }));
    const q = statusOf(home, 'qoder-cn', { currentToken: TOKEN });
    expect(q.state).toBe('wired');
    expect(q.hasClientId).toBe(true);
    expect(q.note ?? '').not.toContain('补身份头');
  });

  test('对「已接入但缺身份头」执行一键接入 → 备份后补写该头，复扫 hasClientId=true 且令牌不动', () => {
    const home = tempHome();
    const path = write(home, '.qoder-cn/settings.json', JSON.stringify({ mcpServers: { 'MultiAgent Memory': jsonEntry(false) } }, null, 2));
    const r = wireMcpClient('qoder-cn', TOKEN, { home, appData: home, currentToken: TOKEN });
    expect(r.ok).toBe(true);
    expect(r.changed).toBe(true);
    expect(r.backupPath && existsSync(r.backupPath)).toBe(true);
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as { mcpServers: Record<string, { headers: Record<string, string> }> };
    const headers = parsed.mcpServers['MultiAgent Memory'].headers;
    expect(headers[HEADER]).toBe('qoder-cn');
    expect(headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(statusOf(home, 'qoder-cn', { currentToken: TOKEN }).hasClientId).toBe(true);
    // 幂等：再点一次不重复写盘
    const again = wireMcpClient('qoder-cn', TOKEN, { home, appData: home, currentToken: TOKEN });
    expect(again.changed).toBe(false);
  });

  test('TOML（Codex）：已有 Authorization 缺身份头 → 补写该头且保留原有头，复扫 hasClientId=true', () => {
    const home = tempHome();
    const path = write(home, '.codex/config.toml', [
      'model = "gpt-5"',
      '',
      '[mcp_servers.multiagent_memory]',
      `url = "${MCP_ENDPOINT}"`,
      'http_headers = { "X-Custom" = "1", Authorization = "Bearer old" }',
      '',
    ].join('\n'));
    const before = statusOf(home, 'codex');
    expect(before.state).toBe('wired');
    expect(before.hasClientId).toBe(false);
    const r = wireMcpClient('codex', TOKEN, { home, appData: home, currentToken: TOKEN });
    expect(r.ok).toBe(true);
    const text = readFileSync(path, 'utf8');
    expect(text).toContain(`${HEADER} = "codex"`);
    expect(text).toContain('"X-Custom" = "1"');
    expect(text.match(new RegExp(TOKEN, 'g'))).toHaveLength(1);
    expect(statusOf(home, 'codex').hasClientId).toBe(true);
  });

  test('审计证据升级来的 wired（Zcode 无文件面）→ 身份头无从判定，留 undefined（不谎报缺/有）', () => {
    const home = tempHome();
    const zc = statusOf(home, 'zcode', { recallEvidence: [{ ts: Date.now(), client: 'zcode/0.16.9' }] });
    expect(zc.state).toBe('wired');
    expect(zc.hasClientId).toBeUndefined();
  });
});

describe('客户端「已禁用」标记扫描（T1 检测层 · 真读临时 home）', () => {
  const cfg = (disabled?: unknown) => {
    const entry: Record<string, unknown> = {
      type: 'http', url: MCP_ENDPOINT,
      headers: { Authorization: `Bearer ${TOKEN}`, 'X-Memagent-Client': 'workbuddy' },
    };
    if (disabled !== undefined) entry.disabled = disabled;
    return JSON.stringify({ mcpServers: { 'MultiAgent Memory': entry, 'wb-other': { command: 'npx' } } }, null, 2);
  };

  test('配置完整但显式已禁用 → disabled:true、state 仍 wired、note 说清是客户端开关', () => {
    const home = tempHome();
    write(home, '.workbuddy/mcp.json', cfg(true));
    const c = statusOf(home, 'workbuddy', { currentToken: TOKEN });
    expect(c.state).toBe('wired');
    expect(c.disabled).toBe(true);
    expect(c.note).toContain('客户端开关已关闭');
  });

  test('有历史审计证据也不冲掉「现在已禁用」', () => {
    const home = tempHome();
    write(home, '.workbuddy/mcp.json', cfg(true));
    const c = statusOf(home, 'workbuddy', {
      currentToken: TOKEN,
      recallEvidence: [{ ts: Date.now(), client: 'workbuddy/1.0.0' }],
    });
    expect(c.disabled).toBe(true);
    expect(c.note).toContain('客户端开关已关闭');
  });

  test('无标记 / false / 字符串 true → 不带 disabled，既有行为逐字不变', () => {
    for (const v of [undefined, false, 'true']) {
      const home = tempHome();
      write(home, '.workbuddy/mcp.json', cfg(v));
      const c = statusOf(home, 'workbuddy', { currentToken: TOKEN });
      expect(c.state).toBe('wired');
      expect(c.disabled).toBeUndefined();
      expect(c.note).not.toContain('客户端开关已关闭');
    }
  });

  test('只有读到显式标记的客户端带 disabled，其它客户端不受影响', () => {
    const home = tempHome();
    write(home, '.workbuddy/mcp.json', cfg(true));
    const scan = scanMcpClients({ home, appData: home, currentToken: TOKEN });
    expect(scan.clients.find((c) => c.id === 'workbuddy')!.disabled).toBe(true);
    expect(scan.clients.filter((c) => c.disabled === true)).toHaveLength(1);
  });
});

describe('一键打开客户端开关（T2 一键层 · 真读真写临时 home）', () => {
  const cfg = (disabled?: unknown) => {
    const entry: Record<string, unknown> = {
      type: 'http', url: MCP_ENDPOINT,
      headers: { Authorization: `Bearer ${TOKEN}`, 'X-Memagent-Client': 'workbuddy' },
      qoder_url: 'keep-me',
    };
    if (disabled !== undefined) entry.disabled = disabled;
    return `${JSON.stringify({
      version: 1,
      mcpServers: { 'wb-other': { command: 'npx', args: ['-y', 'wb-mcp'] }, 'MultiAgent Memory': entry },
    }, null, 2)}\n`;
  };
  const entryOf = (home: string) => JSON.parse(readFileSync(join(home, '.workbuddy', 'mcp.json'), 'utf8')) as {
    version: number;
    mcpServers: Record<string, Record<string, unknown>>;
  };

  test('已禁用 → 备份 + 只删标记：条目其它字段 / 其它客户端 / 顶层键逐字保留，令牌不外泄', () => {
    const home = tempHome();
    const original = cfg(true);
    write(home, '.workbuddy/mcp.json', original);
    const r = enableMcpClient('workbuddy', { home, appData: home, now: Date.UTC(2026, 10, 15, 8, 0, 0) });
    expect(r.ok).toBe(true);
    expect(r.changed).toBe(true);
    expect(r.backupPath).toBeTruthy();
    expect(readFileSync(r.backupPath!, 'utf8')).toBe(original);
    expect(JSON.stringify(r)).not.toContain(TOKEN);

    const parsed = entryOf(home);
    const entry = parsed.mcpServers['MultiAgent Memory'];
    expect(entry).not.toHaveProperty('disabled');
    expect(entry.type).toBe('http');
    expect(entry.url).toBe(MCP_ENDPOINT);
    expect(entry.qoder_url).toBe('keep-me');
    expect(entry.headers).toEqual({ Authorization: `Bearer ${TOKEN}`, 'X-Memagent-Client': 'workbuddy' });
    expect(parsed.mcpServers['wb-other']).toEqual({ command: 'npx', args: ['-y', 'wb-mcp'] });
    expect(parsed.version).toBe(1);
  });

  test('复扫后 disabled 消失且 state 仍 wired（状态真的变了，不是嘴上说）', () => {
    const home = tempHome();
    write(home, '.workbuddy/mcp.json', cfg(true));
    expect(statusOf(home, 'workbuddy', { currentToken: TOKEN }).disabled).toBe(true);
    expect(enableMcpClient('workbuddy', { home, appData: home }).ok).toBe(true);
    const c = statusOf(home, 'workbuddy', { currentToken: TOKEN });
    expect(c.disabled).toBeUndefined();
    expect(c.state).toBe('wired');
    expect(c.note).not.toContain('客户端开关已关闭');
  });

  test('幂等：无标记 / 字符串 true / false → changed:false、不写盘、不产生备份', () => {
    for (const v of [undefined, false, 'true']) {
      const home = tempHome();
      const original = cfg(v);
      write(home, '.workbuddy/mcp.json', original);
      const r = enableMcpClient('workbuddy', { home, appData: home });
      expect(r.ok).toBe(true);
      expect(r.changed).toBe(false);
      expect(r.backupPath).toBeUndefined();
      expect(readFileSync(join(home, '.workbuddy', 'mcp.json'), 'utf8')).toBe(original);
    }
  });

  test('拒绝边界：冲突 / 坏 JSON / 文件不存在 / TOML / 不可写 / 未知 id，均不写盘', () => {
    const conflict = tempHome();
    write(conflict, '.workbuddy/mcp.json', JSON.stringify({ mcpServers: { 'MultiAgent Memory': { type: 'http', url: 'http://other/mcp', disabled: true } } }));
    expect(enableMcpClient('workbuddy', { home: conflict, appData: conflict }).error).toContain('拒绝覆盖');

    const bad = tempHome();
    write(bad, '.workbuddy/mcp.json', '{bad');
    expect(enableMcpClient('workbuddy', { home: bad, appData: bad }).error).toContain('无法解析');

    const none = tempHome();
    expect(enableMcpClient('workbuddy', { home: none, appData: none }).error).toContain('配置文件不存在');
    // 2026-11-28：Zcode 有了稳定配置文件 → 不再是「不支持自动写入」，而是「文件不存在、先接入」；
    // YAML 插件式（deepseek harness）不支持这套「删禁用标记」的改写，如实拒绝。
    expect(enableMcpClient('zcode', { home: none, appData: none }).error).toContain('配置文件不存在');
    expect(enableMcpClient('deepseek-harness', { home: none, appData: none }).error).toContain('不是 JSON');
    expect(enableMcpClient('not-a-client', { home: none, appData: none }).error).toContain('未知 MCP 客户端');

    const toml = tempHome();
    expect(enableMcpClient('codex', { home: toml, appData: toml }).error).toContain('不是 JSON');
  });
});

// ── 2026-11-18：stdio 零维护形态的真写盘（用户要求「客户端配置改成 stdio launcher 现读令牌，轮换零维护」）──
// 判据：写完后**配置文件里没有令牌**、扫描认得出 transport=stdio、二次执行幂等、冲突仍拒绝。
describe('wireMcpClient mode=stdio（零维护形态）', () => {
  const BRIDGE = join('C:', 'appdata', 'MultiAgent Memory', 'mcp-bridge.cjs');
  const POINTER = join('C:', 'appdata', 'MultiAgent Memory', 'data-root.json');
  const stdioOpts = { mode: 'stdio' as const, bridgePath: BRIDGE, pointerPath: POINTER };

  test('WorkBuddy：HTTP 已接入 → 改写成 stdio，配置里不再有令牌；复扫 wired + transport=stdio；幂等', () => {
    const home = tempHome();
    installed(home, '.workbuddy');
    // 先按老口径写入 HTTP 形态
    const http = wireMcpClient('workbuddy', TOKEN, { home, appData: home, now: Date.UTC(2026, 10, 18, 3, 0, 0) });
    expect(http.ok).toBe(true);
    expect(readFileSync(join(home, '.workbuddy', 'mcp.json'), 'utf8')).toContain(TOKEN);

    const r = wireMcpClient('workbuddy', TOKEN, { home, appData: home, ...stdioOpts, now: Date.UTC(2026, 10, 18, 4, 0, 0) });
    expect(r.ok).toBe(true);
    expect(r.changed).toBe(true);
    expect(r.backupPath && existsSync(r.backupPath)).toBe(true);
    const text = readFileSync(join(home, '.workbuddy', 'mcp.json'), 'utf8');
    expect(text).not.toContain(TOKEN);       // 令牌不再落客户端配置
    expect(text).not.toContain('Bearer');
    const entry = (JSON.parse(text) as { mcpServers: Record<string, Record<string, unknown>> })
      .mcpServers['MultiAgent Memory'];
    expect(entry.command).toBe('node');
    expect(entry.args).toEqual([BRIDGE, POINTER, MCP_ENDPOINT, 'workbuddy']);
    expect(entry).not.toHaveProperty('url');
    expect(entry).not.toHaveProperty('headers');

    const after = statusOf(home, 'workbuddy', { currentToken: TOKEN });
    expect(after.state).toBe('wired');
    expect(after.transport).toBe('stdio');
    expect(after.note).toContain('零维护');
    // 返回值不含令牌
    expect(JSON.stringify(r)).not.toContain(TOKEN);

    const again = wireMcpClient('workbuddy', TOKEN, { home, appData: home, ...stdioOpts });
    expect(again).toMatchObject({ ok: true, changed: false });
  });

  test('令牌轮换（currentToken 变化）不会让 stdio 配置变成「待修复」——本来就没有令牌可比', () => {
    const home = tempHome();
    wireMcpClient('claude-code', TOKEN, { home, appData: home, ...stdioOpts });
    const rotated = statusOf(home, 'claude-code', { currentToken: 'a-completely-new-token' });
    expect(rotated.state).toBe('wired');
    expect(rotated.transport).toBe('stdio');
    expect(rotated.note ?? '').not.toContain('不一致');
  });

  test('TOML（Codex）：改写成 command + args，url/http_headers 一并不见；复扫 transport=stdio', () => {
    const home = tempHome();
    installed(home, '.codex');
    wireMcpClient('codex', TOKEN, { home, appData: home });
    expect(readFileSync(join(home, '.codex', 'config.toml'), 'utf8')).toContain('http_headers');
    const r = wireMcpClient('codex', TOKEN, { home, appData: home, ...stdioOpts });
    expect(r.ok).toBe(true);
    expect(r.changed).toBe(true);
    const text = readFileSync(join(home, '.codex', 'config.toml'), 'utf8');
    expect(text).toContain('command = "node"');
    expect(text).toContain('args = [');
    expect(text).not.toContain('http_headers');
    expect(text).not.toContain(TOKEN);
    expect(statusOf(home, 'codex').transport).toBe('stdio');
  });

  test('缺桥接脚本/指针路径 → 明确拒绝，不写盘（不静默写成半截配置）', () => {
    const home = tempHome();
    const r = wireMcpClient('cursor', TOKEN, { home, appData: home, mode: 'stdio' });
    expect(r.ok).toBe(false);
    expect(r.error).toContain('stdio');
    expect(existsSync(join(home, '.cursor', 'mcp.json'))).toBe(false);
  });

  test('冲突仍优先：同名条目指向其它端点 → 哪怕要改 stdio 也拒绝覆盖', () => {
    const home = tempHome();
    const original = JSON.stringify({ mcpServers: { 'MultiAgent Memory': { url: 'http://other/mcp' } } });
    const path = write(home, '.cursor/mcp.json', original);
    const r = wireMcpClient('cursor', TOKEN, { home, appData: home, ...stdioOpts });
    expect(r.ok).toBe(false);
    expect(r.error).toContain('拒绝覆盖');
    expect(readFileSync(path, 'utf8')).toBe(original);
  });

  test('stdio 片段不含令牌；http 片段仍含（两种形态各自诚实）', () => {
    const stdio = snippetForClient('workbuddy', TOKEN, MCP_ENDPOINT, {
      bridgePath: BRIDGE, pointerPath: POINTER, endpoint: MCP_ENDPOINT,
    });
    expect(stdio).not.toContain(TOKEN);
    expect(stdio).toContain('mcp-bridge.cjs');
    expect(snippetForClient('workbuddy', TOKEN)).toContain(TOKEN);
  });
});

describe('一键修复 · UTF-8 BOM 配置', () => {
  const BOM = '\uFEFF';
  const bomConfig = (key: string) => `${BOM}${JSON.stringify({
    mcpServers: { [key]: { type: 'http', url: MCP_ENDPOINT, headers: { Authorization: `Bearer ${TOKEN}` } } },
  }, null, 2)}\n`;

  test('扫描：BOM 配置不再误报 invalid，标 repairable 且给出一键修复指引', () => {
    const home = tempHome();
    write(home, '.qoder-cn/settings.json', bomConfig('MultiAgent Memory'));
    const st = statusOf(home, 'qoder-cn');
    expect(st.state).toBe('wired');
    expect(st.repairable).toBe(true);
    expect(st.note).toContain('一键修复并接入');
    // 规范化后令牌仍能读出供实测
    expect(st.hasAuth).toBe(true);
  });

  test('一键接入：BOM 配置自动写回无 BOM 的干净 JSON（保留原条目），备份原文件', () => {
    const home = tempHome();
    write(home, '.qoder-cn/settings.json', bomConfig('MultiAgent Memory'));
    const r = wireMcpClient('qoder-cn', TOKEN, { home, now: Date.UTC(2026, 10, 28, 7, 0, 0) });
    expect(r.ok).toBe(true);
    expect(r.repaired).toBe(true);
    expect(r.backupPath).toBeTruthy();
    const text = readFileSync(r.path!, 'utf8');
    expect(text.charCodeAt(0)).not.toBe(0xFEFF);
    expect(text).not.toContain(BOM);
    expect(JSON.parse(text).mcpServers['MultiAgent Memory'].url).toBe(MCP_ENDPOINT);
    expect(statusOf(home, 'qoder-cn').repairable).toBeUndefined();
  });

  test('真语法错误仍拒绝写入（不覆盖写坏的配置文件）', () => {
    const home = tempHome();
    write(home, '.qoder-cn/settings.json', `${BOM}{bad`);
    const st = statusOf(home, 'qoder-cn');
    expect(st.state).toBe('invalid');
    expect(st.repairable).toBeUndefined();
    const r = wireMcpClient('qoder-cn', TOKEN, { home });
    expect(r.ok).toBe(false);
    expect(r.state).toBe('invalid');
    expect(readFileSync(join(home, '.qoder-cn/settings.json'), 'utf8')).toContain('{bad');
  });

  test('本机真实坑：serverKey 不匹配（multiagent-memory）的 BOM 配置 → 一键写入补上规范条目', () => {
    const home = tempHome();
    write(home, '.qoder-cn/settings.json', bomConfig('multiagent-memory'));
    const st = statusOf(home, 'qoder-cn');
    expect(st.repairable).toBe(true);
    expect(st.state).toBe('missing_entry');
    const r = wireMcpClient('qoder-cn', TOKEN, { home, currentToken: TOKEN });
    expect(r.ok).toBe(true);
    expect(r.repaired).toBe(true);
    const parsed = JSON.parse(readFileSync(r.path!, 'utf8'));
    expect(parsed.mcpServers['MultiAgent Memory']).toBeTruthy();
    expect(statusOf(home, 'qoder-cn').state).toBe('wired');
  });
});

describe('2026-12-12 方案 A：严格召回门禁头的迁移与 stdio 不降级', () => {
  test('wired 老配置缺门禁头 → hasStrictGate=false + 说明；一键接入补齐后幂等', () => {
    const home = tempHome();
    const path = write(home, '.qoder-cn/settings.json', JSON.stringify({
      mcpServers: {
        'MultiAgent Memory': {
          type: 'http', url: MCP_ENDPOINT,
          headers: { Authorization: `Bearer ${TOKEN}`, 'X-Memagent-Client': 'qoder-cn' },
        },
      },
    }, null, 2));
    const before = statusOf(home, 'qoder-cn', { currentToken: TOKEN });
    expect(before.state).toBe('wired');
    expect(before.hasStrictGate).toBe(false);
    expect(before.note).toContain('x-memagent-recall-gate');

    const r = wireMcpClient('qoder-cn', TOKEN, { home, appData: home, currentToken: TOKEN });
    expect(r).toMatchObject({ ok: true, changed: true });
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as {
      mcpServers: Record<string, { headers: Record<string, string> }>;
    };
    expect(parsed.mcpServers['MultiAgent Memory'].headers['x-memagent-recall-gate']).toBe('strict');
    expect(statusOf(home, 'qoder-cn', { currentToken: TOKEN }).hasStrictGate).toBe(true);
    expect(wireMcpClient('qoder-cn', TOKEN, { home, appData: home, currentToken: TOKEN })).toMatchObject({
      ok: true, changed: false,
    });
  });

  test('已接成 stdio 时，自动适配（不带 mode）不得降级回 HTTP 抄令牌', () => {
    const home = tempHome();
    installed(home, '.workbuddy');
    const bridge = join(home, 'AppData', 'Roaming', 'MultiAgent Memory', 'mcp-bridge.cjs');
    const pointer = join(home, 'AppData', 'Roaming', 'MultiAgent Memory', 'data-root.json');
    const first = wireMcpClient('workbuddy', TOKEN, {
      home, appData: home, mode: 'stdio', bridgePath: bridge, pointerPath: pointer,
    });
    expect(first.ok).toBe(true);
    const again = wireMcpClient('workbuddy', TOKEN, { home, appData: home, currentToken: TOKEN });
    expect(again).toMatchObject({ ok: true, changed: false });
    const text = readFileSync(join(home, '.workbuddy', 'mcp.json'), 'utf8');
    expect(text).not.toContain(TOKEN);
    expect(text).not.toContain('http_headers');
    expect(statusOf(home, 'workbuddy').transport).toBe('stdio');
    expect(statusOf(home, 'workbuddy').hasStrictGate).toBe(true);
  });
});

// ── 2026-12-12：Hermes（config.yaml 的 mcp_servers）配置在安装目录里，路径必须柔性解析 ──
// 判据：候选按「第一个真实存在」取（不写死盘符）；写入只动本服务条目，模型/密钥/注释一个字不动；
// 写后扫描从 missing_entry 真的变成 wired（状态真的变了，不是嘴上说）。
describe('Hermes：安装目录内的 config.yaml（映射式 YAML）', () => {
  const INSTALL_REL = 'AppData/Local/Programs/Hermes Agent CN Desktop/data/hermes-home/config.yaml';
  const ORIGINAL = ['_config_version: 3', 'model:', '  name: deepseek-chat', 'providers:', '  deepseek:', '    api_key: "sk-do-not-touch"', ''].join('\n');

  test('候选解析：~/.hermes 不存在时取安装目录里真实存在的那个；displayPath 指到真文件', () => {
    const home = tempHome();
    write(home, INSTALL_REL, ORIGINAL);
    const row = statusOf(home, 'hermes');
    expect(row.installed).toBe(true);
    expect(row.installEvidence).toBe('config');
    expect(row.path).toBe(join(home, INSTALL_REL));
    expect(row.state).toBe('missing_entry');
    expect(row.displayPath?.replace(/\//g, '\\')).toContain('hermes-home');
  });

  test('一键接入：写进安装目录的 config.yaml，原配置与注释保留；复扫 wired；二次幂等', () => {
    const home = tempHome();
    const path = write(home, INSTALL_REL, `${ORIGINAL}# 用户注释\n`);
    const r = wireMcpClient('hermes', TOKEN, { home, appData: home, now: Date.UTC(2026, 11, 12, 3, 0, 0) });
    expect(r).toMatchObject({ ok: true, changed: true, state: 'wired' });
    expect(r.backupPath && existsSync(r.backupPath)).toBe(true);
    const text = readFileSync(path, 'utf8');
    expect(text).toContain('sk-do-not-touch');
    expect(text).toContain('# 用户注释');
    expect(text).toContain('mcp_servers:');
    expect(text.match(new RegExp(TOKEN, 'g'))).toHaveLength(1);
    const row = statusOf(home, 'hermes');
    expect(row.state).toBe('wired');
    expect(row.hasClientId).toBe(true);
    expect(row.hasStrictGate).toBe(true);
    expect(readStoredToken('hermes', { home, appData: home })).toBe(TOKEN);
    expect(wireMcpClient('hermes', TOKEN, { home, appData: home, currentToken: TOKEN })).toMatchObject({ ok: true, changed: false });
  });

  test('商店版 Hermes Agent 写 %LOCALAPPDATA%/hermes/config.yaml（与 CN 桌面端两份配置）', () => {
    const home = tempHome();
    const rel = 'AppData/Local/hermes/config.yaml';
    write(home, rel, 'model:\n  name: x\nmcp_servers: {}\n');
    const row = statusOf(home, 'hermes-agent');
    expect(row.path).toBe(join(home, 'AppData', 'Local', 'hermes', 'config.yaml'));
    expect(row.state).toBe('missing_entry');
    const r = wireMcpClient('hermes-agent', TOKEN, { home, appData: home });
    expect(r).toMatchObject({ ok: true, changed: true, state: 'wired' });
    const text = readFileSync(join(home, 'AppData', 'Local', 'hermes', 'config.yaml'), 'utf8');
    expect(text).toContain('mcp_servers:\n  MultiAgent Memory:');
    expect(text).toContain('name: x');
  });

  test('expandHome：绝对路径原样透传，不再被拼到 home 下', () => {
    const home = tempHome();
    expect(expandHome('D:/Programs/Hermes Agent CN Desktop/data/hermes-home/config.yaml', home, home))
      .toBe('D:/Programs/Hermes Agent CN Desktop/data/hermes-home/config.yaml');
  });
});
