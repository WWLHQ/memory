// MCP 客户端配方纯函数单测（批次15）：片段生成 / 真实状态探测 / JSON 合并
// 覆盖正常、拒绝（冲突/无法解析/不支持）与边界（大小写头、TOML 子表、未变化不重写）。
import { describe, expect, test } from 'vitest';
import {
  MCP_BRIDGE_FILE_NAME, MCP_CLIENT_SPECS, MCP_ENDPOINT, MCP_RECALL_GATE_HEADER_NAME,
  MCP_RECALL_GATE_HEADER_VALUE, buildMcpEntry, buildStdioMcpEntry, findMcpSpecByName, impliedTransport,
  isStdioEntry, isStrictGateValue, mcpHeaderPairs, mergeMcpJsonConfig, mergeMcpTomlConfig,
  mergeMcpYamlConfig, mergeMcpYamlMapConfig,
  normalizeConfigText, probeClientConfig, probeJsonConfig, probeTomlConfig, probeYamlConfig,
  probeYamlMapConfig, renderMcpSnippet, specOfMcpClient, hasMcpConfigSurface,
} from '../mcpClients.ts';

const TOKEN = 'test-token-abc123';
const EP = MCP_ENDPOINT;
const qoder = specOfMcpClient('qoder-cn');
const cursor = specOfMcpClient('cursor');
const claude = specOfMcpClient('claude-code');
const codex = specOfMcpClient('codex');
const trae = specOfMcpClient('trae-cn');

describe('hasMcpConfigSurface（2026-12-12：纯文案 Agent 不算待验证）', () => {
  test('有可写配置面的 Agent → true（大小写/空白不敏感）', () => {
    expect(hasMcpConfigSurface('Codex')).toBe(true);
    expect(hasMcpConfigSurface(' Trae Code CN ')).toBe(true);
    expect(hasMcpConfigSurface('deepseek harness')).toBe(true);
  });

  test('两个 Hermes 是不同 agent：各自命中自己的配方，不互为别名', () => {
    expect(hasMcpConfigSurface('Hermes Agent CN Desktop')).toBe(true);
    expect(hasMcpConfigSurface('Hermes Agent')).toBe(true);
    expect(hasMcpConfigSurface(' hermes ')).toBe(true);
    expect(findMcpSpecByName('Hermes Agent')?.id).toBe('hermes-agent');
    expect(findMcpSpecByName('Hermes Agent CN Desktop')?.id).toBe('hermes');
    expect(findMcpSpecByName('Hermes Agent')?.configPath).toBe('%LOCALAPPDATA%/hermes/config.yaml');
  });

  test('确实没有 MCP 配置面的纯文案 Agent → false（CodeBuddy）', () => {
    expect(hasMcpConfigSurface('CodeBuddy CN')).toBe(false);
  });
});

describe('配方常量', () => {
  test('端点固定 127.0.0.1:8204/mcp；客户端 id 唯一', () => {
    expect(EP).toBe('http://127.0.0.1:8204/mcp');
    expect(new Set(MCP_CLIENT_SPECS.map((s) => s.id)).size).toBe(MCP_CLIENT_SPECS.length);
    // 批次27：Trae CN 实机确认稳定配置路径（Roaming 下 mcpServers JSON），升级为可自动写入
    expect(MCP_CLIENT_SPECS.find((s) => s.id === 'trae-cn')?.configPath).toBe('%APPDATA%/Trae CN/User/mcp.json');
    expect(MCP_CLIENT_SPECS.find((s) => s.id === 'codex')?.format).toBe('toml');
  });

  test('批次27 + 2026-11-28：JSON/TOML/YAML 已知结构客户端均可一键写入（含 Zcode / deepseek harness / SCNet / Hermes）', () => {
    for (const id of ['qoder-cn', 'claude-code', 'cursor', 'gemini-cli', 'qwen-code', 'codex', 'trae-cn', 'workbuddy', 'zcode', 'deepseek-harness', 'scnet', 'hermes', 'hermes-agent']) {
      expect(specOfMcpClient(id).writable).toBe(true);
      expect(specOfMcpClient(id).connectHint.length).toBeGreaterThan(0);
    }
    // 2026-11-28 实机更正：Zcode 有稳定配置文件 ~/.zcode/mcp.json（mcpServers JSON），可代写 + 自动注入身份头；
    // serverKey 用文件里既有的 multiagent-memory，避免同一服务被写成两条。
    const zcode = specOfMcpClient('zcode');
    expect(zcode.configPath).toBe('~/.zcode/mcp.json');
    expect(zcode.format).toBe('json');
    expect(zcode.serverKey).toBe('multiagent-memory');
    // deepseek harness 也有自己的配置文件（cordis.patch.yml 里的 memagent-mcp 插件），不再靠宿主继承
    const dsh = specOfMcpClient('deepseek-harness');
    expect(dsh.writable).toBe(true);
    expect(dsh.inheritsFrom).toBeUndefined();
    expect(dsh.format).toBe('yaml');
    expect(dsh.configPath).toBe('~/.dsh/profiles/desktop/cordis.patch.yml');
    expect(dsh.pluginName).toBe('@deepseek-ai/dsh-mcp-client');
    const wb = specOfMcpClient('workbuddy');
    expect(wb.configPath).toBe('~/.workbuddy/mcp.json');
    expect(wb.format).toBe('json');
    expect(wb.entryStyle).toBe('type+url');
  });

  test('未知客户端 → 明确报错（不静默落到默认配方）', () => {
    expect(() => specOfMcpClient('nope')).toThrow('未知 MCP 客户端');
  });
});

describe('buildMcpEntry / renderMcpSnippet', () => {
  test('三种条目风格字段正确（令牌 + 显式身份头 + 严格召回门禁头）', () => {
    const headers = (client: string) => ({
      Authorization: `Bearer ${TOKEN}`,
      'X-Memagent-Client': client,
      'x-memagent-recall-gate': 'strict',
    });
    expect(buildMcpEntry(qoder, EP, TOKEN)).toEqual({
      type: 'http', url: EP, headers: headers('qoder-cn'),
    });
    expect(buildMcpEntry(cursor, EP, TOKEN)).toEqual({
      url: EP, headers: headers('cursor'),
    });
    const gemini = specOfMcpClient('gemini-cli');
    expect(buildMcpEntry(gemini, EP, TOKEN)).toEqual({
      httpUrl: EP, headers: headers('gemini-cli'),
    });
  });

  test('JSON 片段可解析且含唯一令牌、serverKey 正确', () => {
    const text = renderMcpSnippet(claude, EP, TOKEN);
    const parsed = JSON.parse(text) as { mcpServers: Record<string, { url: string; headers: { Authorization: string } }> };
    expect(parsed.mcpServers.memagent.url).toBe(EP);
    expect(parsed.mcpServers.memagent.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(text.match(new RegExp(TOKEN, 'g'))).toHaveLength(1);
  });

  test('TOML 片段：url + http_headers 同段', () => {
    const text = renderMcpSnippet(codex, EP, TOKEN);
    expect(text).toContain('[mcp_servers.multiagent_memory]');
    expect(text).toContain(`url = "${EP}"`);
    expect(text).toContain(`Authorization = "Bearer ${TOKEN}"`);
  });

  test('Zcode 片段是 mcpServers JSON（serverKey 用文件里既有的 multiagent-memory）；2026-11-28 起可代写', () => {
    const zcode = specOfMcpClient('zcode');
    const text = renderMcpSnippet(zcode, EP, TOKEN);
    expect(() => JSON.parse(text) as unknown).not.toThrow();
    const parsed = JSON.parse(text) as { mcpServers: Record<string, Record<string, unknown>> };
    expect(parsed.mcpServers['multiagent-memory']).toEqual({
      type: 'http', url: EP,
      headers: { Authorization: `Bearer ${TOKEN}`, 'X-Memagent-Client': 'zcode', 'x-memagent-recall-gate': 'strict' },
    });
    expect(zcode.writable).toBe(true);
    expect(zcode.configPath).toBe('~/.zcode/mcp.json');
    // WorkBuddy / Trae 同为 mcpServers 结构
    const wbText = renderMcpSnippet(specOfMcpClient('workbuddy'), EP, TOKEN);
    expect(() => JSON.parse(wbText) as unknown).not.toThrow();
    expect(wbText).toContain(`Bearer ${TOKEN}`);
    const traeText = renderMcpSnippet(trae, EP, TOKEN);
    expect(() => JSON.parse(traeText) as unknown).not.toThrow();
    expect(traeText).toContain(`Bearer ${TOKEN}`);
  });
});

describe('方案 A：严格首步召回门禁头（一键写入 + 老配置识别）', () => {
  test('常量与服务端同源：值为 strict，声明判定接受 strict/1/true，拒绝其它值', () => {
    expect(MCP_RECALL_GATE_HEADER_NAME).toBe('x-memagent-recall-gate');
    expect(MCP_RECALL_GATE_HEADER_VALUE).toBe('strict');
    expect(['strict', 'STRICT', '1', 'true', 'strict,1'].every(isStrictGateValue)).toBe(true);
    expect(['off', '0', 'false', ''].some(isStrictGateValue)).toBe(false);
  });

  test('mcpHeaderPairs 三头齐全；JSON/TOML/YAML 片段都带门禁头', () => {
    expect(mcpHeaderPairs(qoder, TOKEN)).toEqual([
      { key: 'Authorization', value: `Bearer ${TOKEN}` },
      { key: 'X-Memagent-Client', value: 'qoder-cn' },
      { key: MCP_RECALL_GATE_HEADER_NAME, value: 'strict' },
    ]);
    expect(renderMcpSnippet(qoder, EP, TOKEN)).toContain(`"${MCP_RECALL_GATE_HEADER_NAME}": "strict"`);
    expect(renderMcpSnippet(codex, EP, TOKEN)).toContain(`${MCP_RECALL_GATE_HEADER_NAME} = "strict"`);
    expect(renderMcpSnippet(specOfMcpClient('deepseek-harness'), EP, TOKEN)).toContain(`${MCP_RECALL_GATE_HEADER_NAME}: strict`);
  });

  test('老 HTTP 配置缺门禁头 → hasStrictGate=false；合并写入后变 true 且幂等', () => {
    const old = JSON.stringify({ mcpServers: { 'MultiAgent Memory': {
      type: 'http', url: EP, headers: { Authorization: `Bearer ${TOKEN}`, 'X-Memagent-Client': 'cursor' },
    } } });
    expect(probeJsonConfig(old, cursor, EP).hasStrictGate).toBe(false);
    const out = mergeMcpJsonConfig(old, cursor, EP, TOKEN);
    expect(out.changed).toBe(true);
    expect(probeJsonConfig(out.text, cursor, EP).hasStrictGate).toBe(true);
    expect(mergeMcpJsonConfig(out.text, cursor, EP, TOKEN).changed).toBe(false);
  });
});

describe('probeJsonConfig', () => {
  test('null → no_config', () => {
    expect(probeJsonConfig(null, qoder, EP)).toEqual({ state: 'no_config', hasAuth: false });
  });

  test('坏 JSON / 顶层非对象 → invalid', () => {
    expect(probeJsonConfig('{bad', qoder, EP).state).toBe('invalid');
    expect(probeJsonConfig('[]', qoder, EP).state).toBe('invalid');
  });

  test('无 mcpServers / 无本条目 → missing_entry', () => {
    expect(probeJsonConfig('{}', qoder, EP).state).toBe('missing_entry');
    expect(probeJsonConfig(JSON.stringify({ mcpServers: { other: {} } }), qoder, EP).state).toBe('missing_entry');
  });

  test('端点正确 + Bearer 头 → wired（大小写头名均可）', () => {
    const base = { type: 'http', url: EP, headers: { Authorization: `Bearer ${TOKEN}` } };
    expect(probeJsonConfig(JSON.stringify({ mcpServers: { 'MultiAgent Memory': base } }), qoder, EP).state).toBe('wired');
    const lower = { url: EP, headers: { authorization: `bearer  ${TOKEN}` } };
    expect(probeJsonConfig(JSON.stringify({ mcpServers: { 'MultiAgent Memory': lower } }), qoder, EP).state).toBe('wired');
  });

  test('端点正确但缺/空 Authorization → missing_auth（会 401）', () => {
    const noAuth = { type: 'http', url: EP };
    // transport 是 2026-11-18 新增的**附加**字段（stdio 零维护形态要区分是哪种承载），七态契约不变
    expect(probeJsonConfig(JSON.stringify({ mcpServers: { 'MultiAgent Memory': noAuth } }), qoder, EP)).toEqual({
      state: 'missing_auth', hasAuth: false, hasClientId: false, hasStrictGate: false, foundUrl: EP, transport: 'http',
    });
    const empty = { url: EP, headers: { Authorization: '   ' } };
    expect(probeJsonConfig(JSON.stringify({ mcpServers: { 'MultiAgent Memory': empty } }), qoder, EP).state).toBe('missing_auth');
  });

  test('同名条目指向其它端点 → conflict 且回传实际端点', () => {
    const other = { type: 'http', url: 'http://127.0.0.1:9999/mcp' };
    const r = probeJsonConfig(JSON.stringify({ mcpServers: { 'MultiAgent Memory': other } }), qoder, EP);
    expect(r.state).toBe('conflict');
    expect(r.foundUrl).toBe('http://127.0.0.1:9999/mcp');
  });

  test('httpUrl 风格客户端同样识别', () => {
    const gemini = specOfMcpClient('gemini-cli');
    const entry = { httpUrl: EP, headers: { Authorization: `Bearer ${TOKEN}` } };
    expect(probeJsonConfig(JSON.stringify({ mcpServers: { 'MultiAgent Memory': entry } }), gemini, EP).state).toBe('wired');
  });
});

describe('probeTomlConfig', () => {
  test('null → no_config；无段 → missing_entry', () => {
    expect(probeTomlConfig(null, codex, EP).state).toBe('no_config');
    expect(probeTomlConfig('model = "x"\n', codex, EP).state).toBe('missing_entry');
  });

  test('同行 http_headers → wired', () => {
    const text = `[mcp_servers.multiagent_memory]\nurl = "${EP}"\nhttp_headers = { Authorization = "Bearer ${TOKEN}" }\n`;
    expect(probeTomlConfig(text, codex, EP).state).toBe('wired');
  });

  test('子表 [.http_headers] → wired；遇到下一个其它段即停', () => {
    const text = [
      '[mcp_servers.multiagent_memory]',
      `url = "${EP}"`,
      '[mcp_servers.multiagent_memory.http_headers]',
      `Authorization = "Bearer ${TOKEN}"`,
      '[other]',
      'Authorization = "Bearer nope"',
    ].join('\n');
    expect(probeTomlConfig(text, codex, EP).state).toBe('wired');
  });

  test('缺头 → missing_auth；端点不同 → conflict', () => {
    expect(probeTomlConfig(`[mcp_servers.multiagent_memory]\nurl = "${EP}"\n`, codex, EP).state).toBe('missing_auth');
    const r = probeTomlConfig('[mcp_servers.multiagent_memory]\nurl = "http://x/mcp"\n', codex, EP);
    expect(r.state).toBe('conflict');
    expect(r.foundUrl).toBe('http://x/mcp');
  });
});

describe('probeClientConfig', () => {
  test('批次27：Trae 走 JSON 探测；批次28-B 起动态配置面按格式探测、仅未知格式 manual', () => {
    expect(probeClientConfig(trae, null, EP).state).toBe('no_config');
    expect(probeClientConfig(trae, '{bad', EP).state).toBe('invalid');
    // WorkBuddy：configPath=null 但有动态配置面（JSON）→ 按格式探测，不再整体 manual
    expect(probeClientConfig(specOfMcpClient('workbuddy'), null, EP).state).toBe('no_config');
    expect(probeClientConfig(specOfMcpClient('workbuddy'), '{"any":true}', EP).state).toBe('missing_entry');
    // Zcode 2026-11-28 实机更正：有稳定配置文件 → configPath 非空，探测层按 JSON 正常判
    expect(probeClientConfig(specOfMcpClient('zcode'), null, EP).state).toBe('no_config');
    expect(specOfMcpClient('zcode').configPath).toBe('~/.zcode/mcp.json');
    // deepseek harness 是 YAML 插件式配置：null → no_config（不再 manual）
    expect(probeClientConfig(specOfMcpClient('deepseek-harness'), null, EP).state).toBe('no_config');
  });
});

describe('mergeMcpJsonConfig', () => {
  test('空配置 → 新建 mcpServers 条目', () => {
    const { text, changed } = mergeMcpJsonConfig(null, qoder, EP, TOKEN);
    expect(changed).toBe(true);
    expect(probeJsonConfig(text, qoder, EP).state).toBe('wired');
  });

  test('保留其它服务器/字段/请求头，只补本条目', () => {
    const original = {
      theme: 'dark',
      mcpServers: {
        other: { url: 'http://other/mcp' },
        'MultiAgent Memory': {
          type: 'http', url: EP, qoder_url: 'x',
          headers: { 'X-Custom': '1' },
        },
      },
    };
    const { text, changed } = mergeMcpJsonConfig(JSON.stringify(original, null, 2), qoder, EP, TOKEN);
    expect(changed).toBe(true);
    const parsed = JSON.parse(text) as typeof original;
    expect(parsed.theme).toBe('dark');
    expect(parsed.mcpServers.other.url).toBe('http://other/mcp');
    const entry = parsed.mcpServers['MultiAgent Memory'] as Record<string, unknown>;
    expect(entry.qoder_url).toBe('x');
    expect((entry.headers as Record<string, string>)['X-Custom']).toBe('1');
    expect((entry.headers as Record<string, string>).Authorization).toBe(`Bearer ${TOKEN}`);
  });

  test('已是最新（同一令牌）→ changed=false 且原样返回文本', () => {
    const text = renderMcpSnippet(qoder, EP, TOKEN);
    const r = mergeMcpJsonConfig(text, qoder, EP, TOKEN);
    expect(r.changed).toBe(false);
    expect(r.text).toBe(text);
  });

  test('同名条目指向其它端点 → E_CONFIG_CONFLICT（拒绝覆盖）', () => {
    const text = JSON.stringify({ mcpServers: { 'MultiAgent Memory': { url: 'http://other/mcp' } } });
    expect(() => mergeMcpJsonConfig(text, qoder, EP, TOKEN)).toThrow('E_CONFIG_CONFLICT');
  });

  test('坏 JSON / 顶层数组 → E_CONFIG_INVALID', () => {
    expect(() => mergeMcpJsonConfig('{bad', qoder, EP, TOKEN)).toThrow('E_CONFIG_INVALID');
    expect(() => mergeMcpJsonConfig('[]', qoder, EP, TOKEN)).toThrow('E_CONFIG_INVALID');
  });

  test('TOML 客户端不走 JSON 合并（E_UNSUPPORTED_CLIENT）', () => {
    expect(() => mergeMcpJsonConfig(null, codex, EP, TOKEN)).toThrow('E_UNSUPPORTED_CLIENT');
  });
});

describe('mergeMcpTomlConfig（批次23：Codex 等 TOML 客户端）', () => {
  test('空配置 → 新建 [mcp_servers.<key>] 段（url + http_headers）', () => {
    const { text, changed } = mergeMcpTomlConfig(null, codex, EP, TOKEN);
    expect(changed).toBe(true);
    expect(text).toContain('[mcp_servers.multiagent_memory]');
    expect(text).toContain(`url = "${EP}"`);
    expect(probeTomlConfig(text, codex, EP).state).toBe('wired');
  });

  test('保留其它段与字段，只补齐本段 Authorization', () => {
    const original = [
      'model = "gpt-5"',
      '',
      '[other]',
      'key = "keep"',
      '',
      '[mcp_servers.multiagent_memory]',
      `url = "${EP}"`,
      '',
      '[mcp_servers.other]',
      'url = "http://other/mcp"',
    ].join('\n');
    const { text, changed } = mergeMcpTomlConfig(original, codex, EP, TOKEN);
    expect(changed).toBe(true);
    expect(text).toContain('model = "gpt-5"');
    expect(text).toContain('[other]\nkey = "keep"');
    expect(text).toContain('[mcp_servers.other]\nurl = "http://other/mcp"');
    expect(probeTomlConfig(text, codex, EP).state).toBe('wired');
    expect(text.match(new RegExp(TOKEN, 'g'))).toHaveLength(1);
  });

  test('已有内联 http_headers：保留其它头、只替换 Authorization', () => {
    const original = [
      '[mcp_servers.multiagent_memory]',
      `url = "${EP}"`,
      'http_headers = { "X-Custom" = "1", Authorization = "Bearer old" }',
    ].join('\n');
    const { text } = mergeMcpTomlConfig(original, codex, EP, TOKEN);
    expect(text).toContain('"X-Custom" = "1"');
    expect(text).toContain(`Authorization = "Bearer ${TOKEN}"`);
    expect(text).not.toContain('Bearer old');
  });

  test('子表 [.http_headers]：缺 Authorization 时补在子表内', () => {
    const original = [
      '[mcp_servers.multiagent_memory]',
      `url = "${EP}"`,
      '[mcp_servers.multiagent_memory.http_headers]',
      '"X-Custom" = "1"',
    ].join('\n');
    const { text } = mergeMcpTomlConfig(original, codex, EP, TOKEN);
    expect(probeTomlConfig(text, codex, EP).state).toBe('wired');
    expect(text).toContain('"X-Custom" = "1"');
  });

  test('同名段指向其它端点 → E_CONFIG_CONFLICT（拒绝覆盖）', () => {
    const text = `[mcp_servers.multiagent_memory]\nurl = "http://other/mcp"\n`;
    expect(() => mergeMcpTomlConfig(text, codex, EP, TOKEN)).toThrow('E_CONFIG_CONFLICT');
  });

  test('已是最新（同一令牌）→ changed=false 且原样返回文本', () => {
    const text = renderMcpSnippet(codex, EP, TOKEN);
    const r = mergeMcpTomlConfig(text, codex, EP, TOKEN);
    expect(r.changed).toBe(false);
    expect(r.text).toBe(text);
  });

  test('保留 CRLF 行尾；JSON 客户端不走 TOML 合并', () => {
    const text = `[mcp_servers.multiagent_memory]\r\nurl = "${EP}"\r\n`;
    const { text: out } = mergeMcpTomlConfig(text, codex, EP, TOKEN);
    expect(out.includes('\r\n')).toBe(true);
    expect(() => mergeMcpTomlConfig(null, qoder, EP, TOKEN)).toThrow('E_UNSUPPORTED_CLIENT');
  });
});

describe('客户端「已禁用」标记探测（T1 检测层）', () => {
  const wb = specOfMcpClient('workbuddy');
  const wired = { type: 'http', url: EP, headers: { Authorization: `Bearer ${TOKEN}` } };
  const cfg = (entry: Record<string, unknown>) => JSON.stringify({ mcpServers: { 'MultiAgent Memory': entry } });

  test('显式 true → 带 disabled:true，state 仍是 wired（七态契约不变）', () => {
    const r = probeClientConfig(wb, cfg({ ...wired, disabled: true }), EP);
    expect(r.state).toBe('wired');
    expect(r.disabled).toBe(true);
  });

  test('无标记 / false / 字符串 / 数字 / null → 不带新键，既有探测结果逐字不变', () => {
    for (const v of [undefined, false, 'true', 1, null]) {
      const entry: Record<string, unknown> = { ...wired };
      if (v !== undefined) entry.disabled = v;
      const r = probeClientConfig(wb, cfg(entry), EP);
      expect(r).not.toHaveProperty('disabled');
      expect(r.state).toBe('wired');
    }
    expect(probeClientConfig(wb, null, EP)).toEqual({ state: 'no_config', hasAuth: false });
    expect(probeClientConfig(wb, '{}', EP)).toEqual({ state: 'missing_entry', hasAuth: false });
  });

  test('同名条目冲突时也带标记；其它客户端同样识别（通用维度）', () => {
    const r = probeJsonConfig(cfg({ type: 'http', url: 'http://other/mcp', disabled: true }), wb, EP);
    expect(r.state).toBe('conflict');
    expect(r.disabled).toBe(true);
    const q = probeJsonConfig(cfg({ ...wired, disabled: true }), qoder, EP);
    expect(q.disabled).toBe(true);
  });

  test('TOML 段里 disabled = true 也识别；false / 缺省不识别', () => {
    const cx = specOfMcpClient('codex');
    const head = `[mcp_servers.multiagent_memory]\nurl = "${EP}"\nhttp_headers = { Authorization = "Bearer ${TOKEN}" }`;
    expect(probeTomlConfig(`${head}\ndisabled = true\n`, cx, EP).disabled).toBe(true);
    expect(probeTomlConfig(`${head}\ndisabled = false\n`, cx, EP).disabled).toBeUndefined();
    expect(probeTomlConfig(`${head}\n`, cx, EP).disabled).toBeUndefined();
  });
});

// ── 2026-11-18：stdio 零维护形态（用户要求「客户端配置改成 stdio launcher 现读令牌，轮换零维护」）──
// 核心判据只有一条：**配置里不能有令牌**，且句柄（桥接脚本 / 引导指针）必须是稳定路径而非易变的数据根子路径。
describe('stdio 零维护形态（条目 / 探测 / 合并）', () => {
  const target = {
    bridgePath: 'C://Users//u//AppData//Roaming//MultiAgent Memory\\mcp-bridge.cjs',
    pointerPath: 'C://Users//u//AppData//Roaming//MultiAgent Memory\\data-root.json',
    endpoint: EP,
  };
  const HEADER = 'X-Memagent-Client';

  test('条目形态：command + args（桥接脚本 / 指针 / 端点 / 客户端id），不含任何凭据', () => {
    const entry = buildStdioMcpEntry(qoder, target);
    expect(entry.command).toBe('node');
    expect(entry.args).toEqual([target.bridgePath, target.pointerPath, EP, 'qoder-cn']);
    expect(entry).not.toHaveProperty('headers');
    expect(entry).not.toHaveProperty('url');
    expect(JSON.stringify(entry)).not.toContain(TOKEN);
    expect(JSON.stringify(entry)).not.toContain('Bearer');
    expect(isStdioEntry(entry)).toBe(true);
    // 认不出「只是普通 command」的条目（不能把别人的 npx 条目误当成本服务的 stdio 条目）
    expect(isStdioEntry({ command: 'npx', args: ['-y', 'obsidian-mcp'] })).toBe(false);
    expect(isStdioEntry({ command: 'node', args: ['other.js'] })).toBe(false);
  });

  test('探测：JSON / TOML 都识别为 wired + transport=stdio（不会被误判成 missing_auth 反复要求重写）', () => {
    const json = JSON.stringify({ mcpServers: { 'MultiAgent Memory': buildStdioMcpEntry(qoder, target) } });
    const j = probeJsonConfig(json, qoder, EP);
    expect(j.state).toBe('wired');
    expect(j.transport).toBe('stdio');
    expect(j.hasAuth).toBe(true);
    expect(j.hasStrictGate).toBe(true); // 门禁头由桥接脚本固定带，配置里读不到但一定生效

    const toml = `[mcp_servers.multiagent_memory]\ncommand = "node"\nargs = ["${target.bridgePath.replace(/\\/g, '\\\\')}", "${target.pointerPath.replace(/\\/g, '\\\\')}", "${EP}", "codex"]\n`;
    const t = probeTomlConfig(toml, codex, EP);
    expect(t.state).toBe('wired');
    expect(t.transport).toBe('stdio');
    expect(t.hasStrictGate).toBe(true);

    // HTTP 形态照旧报 transport=http（改造不能顺手改掉老口径）
    const http = probeJsonConfig(JSON.stringify({
      mcpServers: { 'MultiAgent Memory': { type: 'http', url: EP, headers: { Authorization: `Bearer ${TOKEN}` } } },
    }), qoder, EP);
    expect(http.transport).toBe('http');
  });

  test('JSON 合并：HTTP → stdio 清掉 url/httpUrl/type/headers，保留其它字段与其它服务器；二次执行幂等', () => {
    const text = JSON.stringify({
      theme: 'dark',
      mcpServers: {
        'other-svc': { command: 'npx', args: ['-y', 'x'] },
        'MultiAgent Memory': {
          type: 'http', url: EP, qoder_url: 'keep-me',
          headers: { Authorization: `Bearer ${TOKEN}`, [HEADER]: 'qoder-cn' },
        },
      },
    }, null, 2);
    const r = mergeMcpJsonConfig(text, qoder, EP, TOKEN, target);
    expect(r.changed).toBe(true);
    const parsed = JSON.parse(r.text) as { theme: string; mcpServers: Record<string, Record<string, unknown>> };
    const entry = parsed.mcpServers['MultiAgent Memory'];
    expect(entry.command).toBe('node');
    expect(entry.args).toEqual([target.bridgePath, target.pointerPath, EP, 'qoder-cn']);
    expect(entry.qoder_url).toBe('keep-me');       // 条目上的自定义字段保留
    for (const k of ['url', 'httpUrl', 'type', 'headers']) expect(entry).not.toHaveProperty(k);
    expect(parsed.theme).toBe('dark');
    expect(parsed.mcpServers['other-svc'].command).toBe('npx');
    // 令牌从此不在配置里（这是整件事的目的）
    expect(r.text).not.toContain(TOKEN);
    expect(probeJsonConfig(r.text, qoder, EP).transport).toBe('stdio');

    const again = mergeMcpJsonConfig(r.text, qoder, EP, TOKEN, target);
    expect(again.changed).toBe(false);
    expect(again.text).toBe(r.text);
  });

  test('JSON 合并：同名条目指向其它端点 → 拒绝（不在别人的端点上做改造）', () => {
    const text = JSON.stringify({ mcpServers: { 'MultiAgent Memory': { url: 'http://other/mcp' } } });
    expect(() => mergeMcpJsonConfig(text, qoder, EP, TOKEN, target)).toThrow('指向其它端点');
  });

  test('TOML 合并：重建本服务段（http 内联头与子表一起清掉），其它段原样保留；二次执行幂等', () => {
    const text = [
      'model = "gpt-5"',
      '',
      '[mcp_servers.multiagent_memory]',
      `url = "${EP}"`,
      `http_headers = { Authorization = "Bearer ${TOKEN}" }`,
      '',
      '[mcp_servers.multiagent_memory.http_headers]',
      `Authorization = "Bearer ${TOKEN}"`,
      '',
      '[other]',
      'key = "keep"',
      '',
    ].join('\n');
    const r = mergeMcpTomlConfig(text, codex, EP, TOKEN, target);
    expect(r.changed).toBe(true);
    expect(r.text).toContain('model = "gpt-5"');
    expect(r.text).toContain('[other]\nkey = "keep"');
    expect(r.text).toContain('command = "node"');
    expect(r.text).not.toContain(TOKEN);
    expect(r.text).not.toContain('http_headers');
    expect(r.text).not.toContain('Authorization');
    expect(r.text.match(/\[mcp_servers\.multiagent_memory\]/g)).toHaveLength(1);
    expect(probeTomlConfig(r.text, codex, EP)).toMatchObject({ state: 'wired', transport: 'stdio' });

    const again = mergeMcpTomlConfig(r.text, codex, EP, TOKEN, target);
    expect(again.changed).toBe(false);
    expect(again.text).toBe(r.text);
  });

  test('TOML 合并：无本服务段 → 追加；同名段指向其它端点 → 拒绝', () => {
    const r = mergeMcpTomlConfig('model = "gpt-5"\n', codex, EP, TOKEN, target);
    expect(r.changed).toBe(true);
    expect(probeTomlConfig(r.text, codex, EP).transport).toBe('stdio');
    expect(() => mergeMcpTomlConfig(`[mcp_servers.multiagent_memory]\nurl = "http://other/mcp"\n`, codex, EP, TOKEN, target))
      .toThrow('指向其它端点');
  });

  test('stdio 片段里不含令牌（可安全转发）；http 片段照旧含令牌', () => {
    const snippet = renderMcpSnippet(qoder, EP, TOKEN, target);
    expect(snippet).not.toContain(TOKEN);
    expect(snippet).toContain(MCP_BRIDGE_FILE_NAME);
    const parsed = JSON.parse(snippet) as { mcpServers: Record<string, { command: string; args: string[] }> };
    const entry = parsed.mcpServers['MultiAgent Memory'];
    expect(entry.command).toBe('node');
    // JSON 文本里反斜杠是转义的，所以按解析后的值断言路径（不是按裸文本查子串）
    expect(entry.args).toEqual([target.bridgePath, target.pointerPath, EP, 'qoder-cn']);

    const tomlSnippet = renderMcpSnippet(codex, EP, TOKEN, target);
    expect(tomlSnippet).not.toContain(TOKEN);
    expect(tomlSnippet).toContain('args = [');

    expect(renderMcpSnippet(qoder, EP, TOKEN)).toContain(`Bearer ${TOKEN}`);
  });
});

describe('normalizeConfigText · 一键修复配置格式（BOM/注释/尾逗号）', () => {
  test('UTF-8 BOM：去掉后 JSON.parse 成功，changed=true', () => {
    const raw = `\uFEFF${JSON.stringify({ mcpServers: { 'MultiAgent Memory': {} } })}`;
    expect(() => JSON.parse(raw)).toThrow();
    const fixed = normalizeConfigText(raw);
    expect(fixed.changed).toBe(true);
    expect(fixed.text.charCodeAt(0)).not.toBe(0xFEFF);
    expect(JSON.parse(fixed.text)).toEqual({ mcpServers: { 'MultiAgent Memory': {} } });
  });

  test('行注释 / 块注释 / 尾逗号：规范化后可解析', () => {
    const raw = `{\n  // 这是注释\n  "mcpServers": { /* 块注释 */\n    "a": { "url": "http://x", },\n  },\n}`;
    expect(() => JSON.parse(raw)).toThrow();
    const fixed = normalizeConfigText(raw);
    expect(fixed.changed).toBe(true);
    expect(JSON.parse(fixed.text)).toEqual({ mcpServers: { a: { url: 'http://x' } } });
  });

  test('字符串里的 //、/*、逗号、转义引号逐字保留（不许误伤 URL 与正文）', () => {
    const raw = JSON.stringify({ url: 'http://x//y', note: 'a/*b*/c', esc: 'say "hi", ok', arr: [1, 2] });
    const fixed = normalizeConfigText(raw);
    expect(fixed.changed).toBe(false);
    expect(fixed.text).toBe(raw);
    expect(JSON.parse(fixed.text)).toEqual(JSON.parse(raw));
  });

  test('真语法错误不改变文本（交 probe 判 invalid，不假装修好）', () => {
    const raw = '{bad';
    const fixed = normalizeConfigText(raw);
    expect(fixed.changed).toBe(false);
    expect(fixed.text).toBe(raw);
    expect(() => JSON.parse(fixed.text)).toThrow();
  });
});

describe('YAML 插件式配置（deepseek harness 的 cordis.patch.yml）', () => {
  const dsh = specOfMcpClient('deepseek-harness');
  // 与本机真实文件同构：令牌写成「Bearer 换行 + 缩进」，前面还有别的插件与注释
  const SAMPLE = [
    '# 别的注释',
    '- id: session-log-deepseek',
    '  name: "@deepseek-ai/dsh-session-log-deepseek"',
    '  config:',
    '    enabled: false',
    '',
    '# MultiAgent Memory MCP（memagent）：8204 /mcp',
    '- insert:',
    '    - id: memagent-mcp',
    "      name: '@deepseek-ai/dsh-mcp-client'",
    '      config:',
    '        serverName: memagent',
    '        transport: streamable-http',
    `        url: ${EP}`,
    '        headers:',
    '          Authorization: Bearer',
    `            ${TOKEN}`,
    '          X-Memagent-Client: deepseek-harness',
    '        failOnStartupError: false',
    '- id: plugin-market',
    '  name: "@deepseek-ai/dsh-plugin-market"',
    '',
  ].join('\n');

  test('null → no_config；没有该插件条目 → missing_entry；指向其它端点 → conflict', () => {
    expect(probeYamlConfig(null, dsh, EP).state).toBe('no_config');
    expect(probeYamlConfig('# 空\n- id: other\n  name: x\n', dsh, EP).state).toBe('missing_entry');
    const other = SAMPLE.replace(`url: ${EP}`, 'url: http://127.0.0.1:9999/mcp');
    const conflict = probeYamlConfig(other, dsh, EP);
    expect(conflict.state).toBe('conflict');
    expect(conflict.foundUrl).toBe('http://127.0.0.1:9999/mcp');
  });

  test('身份头值与本客户端不符 → hasClientId=false 且回传实际值（不冒充已写对）', () => {
    const wrong = SAMPLE.replace('X-Memagent-Client: deepseek-harness', 'X-Memagent-Client: zcode');
    const p = probeYamlConfig(wrong, dsh, EP);
    expect(p.state).toBe('wired');
    expect(p.hasClientId).toBe(false);
    expect(p.foundClientId).toBe('zcode');
    expect(probeYamlConfig(SAMPLE, dsh, EP).hasClientId).toBe(true);
    expect(probeYamlConfig(SAMPLE, dsh, EP).hasStrictGate).toBe(false); // 老配置没有门禁头
  });

  test('缺少 Authorization → missing_auth（调用会 401）', () => {
    const noAuth = SAMPLE.replace('          Authorization: Bearer\n', '').replace(`            ${TOKEN}\n`, '');
    expect(probeYamlConfig(noAuth, dsh, EP).state).toBe('missing_auth');
  });

  test('合并：补 url/令牌/身份头/严格门禁头四处，其它插件与注释原样保留；二次执行幂等', () => {
    const NEW_TOKEN = 'f'.repeat(64);
    const wrong = SAMPLE.replace('X-Memagent-Client: deepseek-harness', 'X-Memagent-Client: zcode');
    const out = mergeMcpYamlConfig(wrong, dsh, EP, NEW_TOKEN);
    expect(out.changed).toBe(true);
    expect(out.text).toContain('# 别的注释');
    expect(out.text).toContain('- id: session-log-deepseek');
    expect(out.text).toContain('- id: plugin-market');
    expect(out.text).toContain('failOnStartupError: false');
    // 令牌换成单行；身份头改成本客户端 id；不再有「Bearer 换行 + 缩进令牌」的老写法
    expect(out.text).toContain(`Authorization: Bearer ${NEW_TOKEN}`);
    expect(out.text).toContain('X-Memagent-Client: deepseek-harness');
    expect(out.text).toContain('x-memagent-recall-gate: strict');
    expect(out.text).not.toContain(`\n            ${TOKEN}`);
    const again = mergeMcpYamlConfig(out.text, dsh, EP, NEW_TOKEN);
    expect(again.changed).toBe(false);
    expect(again.text).toBe(out.text);
    // 写完能被探测成完全接通的 wired + 身份头正确
    const p = probeYamlConfig(out.text, dsh, EP);
    expect(p.state).toBe('wired');
    expect(p.hasClientId).toBe(true);
    expect(p.hasStrictGate).toBe(true);
  });

  test('合并：没有该插件条目 → 追加一条标准声明（name = 插件真名）', () => {
    const empty = '# 只有注释\n';
    const out = mergeMcpYamlConfig(empty, dsh, EP, TOKEN);
    expect(out.changed).toBe(true);
    expect(out.text).toContain('- insert:');
    expect(out.text).toContain('- id: memagent-mcp');
    expect(out.text).toContain("name: '@deepseek-ai/dsh-mcp-client'");
    expect(out.text).toContain(`url: ${EP}`);
    expect(out.text).toContain('x-memagent-recall-gate: strict');
    expect(probeYamlConfig(out.text, dsh, EP)).toMatchObject({ state: 'wired', hasStrictGate: true });
  });
});

describe('impliedTransport（读不到配置时由规格推导形态，不留「形态未定」）', () => {
  test('JSON 客户端（Zcode）→ http：写进去的条目就是 url + headers', () => {
    const zcode = specOfMcpClient('zcode');
    expect(zcode.format).toBe('json');
    expect(impliedTransport(zcode)).toBe('http');
  });

  test('YAML 插件式客户端（deepseek harness）→ http：插件 transport 就是 streamable-http', () => {
    const dsh = specOfMcpClient('deepseek-harness');
    expect(dsh.format).toBe('yaml');
    expect(dsh.inheritsFrom).toBeUndefined();
    expect(impliedTransport(dsh)).toBe('http');
  });

  test('TOML 客户端（Codex）同样是 HTTP 直连形态（片段是 url + headers）', () => {
    expect(codex.format).toBe('toml');
    expect(impliedTransport(codex)).toBe('http');
  });

  test('unknown 格式且不继承宿主 → undefined（只有这种情况才允许说「形态未定」）', () => {
    expect(impliedTransport({
      ...codex, format: 'unknown', inheritsFrom: undefined,
    })).toBeUndefined();
  });
});

describe('映射式 YAML（2026-12-12：Hermes config.yaml 的 mcp_servers）', () => {
  const hermes = specOfMcpClient('hermes');
  const BASE = [
    '_config_version: 3',
    'model:',
    '  name: deepseek-chat',
    'providers:',
    '  deepseek:',
    '    api_key: "sk-should-not-be-touched"',
    '',
  ].join('\n');

  test('配方：Hermes 用 yaml-map、可写、配置在安装目录（候选不写死盘符）', () => {
    expect(hermes.format).toBe('yaml-map');
    expect(hermes.writable).toBe(true);
    expect(hermes.serverKey).toBe('MultiAgent Memory');
    expect(hermes.configCandidates?.some((c) => c.startsWith('Programs/'))).toBe(true);
    expect(impliedTransport(hermes)).toBe('http');
  });

  test('探测：没有 mcp_servers / 没有本条目 → missing_entry；null → no_config', () => {
    expect(probeYamlMapConfig(null, hermes, EP).state).toBe('no_config');
    expect(probeYamlMapConfig(BASE, hermes, EP).state).toBe('missing_entry');
    const other = `${BASE}mcp_servers:\n  filesystem:\n    url: "http://x/mcp"\n`;
    expect(probeYamlMapConfig(other, hermes, EP).state).toBe('missing_entry');
  });

  test('合并：无 mcp_servers → 追加整段，原有模型/密钥/注释一个字都不动；复探 wired；二次幂等', () => {
    const withComment = `${BASE}# 用户自己的注释\n`;
    const out = mergeMcpYamlMapConfig(withComment, hermes, EP, TOKEN);
    expect(out.changed).toBe(true);
    expect(out.text.startsWith(withComment.trimEnd())).toBe(true);
    expect(out.text).toContain('sk-should-not-be-touched');
    expect(out.text).toContain('# 用户自己的注释');
    expect(out.text).toContain('mcp_servers:');
    expect(out.text).toContain(`  ${hermes.serverKey}:`);
    expect(out.text.match(new RegExp(TOKEN, 'g'))).toHaveLength(1);
    const p = probeYamlMapConfig(out.text, hermes, EP);
    expect(p).toMatchObject({ state: 'wired', hasAuth: true, hasClientId: true, hasStrictGate: true, transport: 'http' });
    const again = mergeMcpYamlMapConfig(out.text, hermes, EP, TOKEN);
    expect(again.changed).toBe(false);
  });

  test('合并：已有 mcp_servers 与其它服务器 → 只插本条目，别的服务器原样保留', () => {
    const original = `${BASE}mcp_servers:\n  filesystem:\n    command: "npx"\n    args: ["-y", "x"]\n`;
    const out = mergeMcpYamlMapConfig(original, hermes, EP, TOKEN);
    expect(out.changed).toBe(true);
    expect(out.text).toContain('  filesystem:');
    expect(out.text).toContain('command: "npx"');
    expect(probeYamlMapConfig(out.text, hermes, EP).state).toBe('wired');
  });

  test('探测：老条目缺令牌 → missing_auth；补写后 wired 且保留其它头', () => {
    const old = [
      'mcp_servers:',
      `  ${hermes.serverKey}:`,
      `    url: "${EP}"`,
      '    headers:',
      '      X-Custom: "1"',
      '',
    ].join('\n');
    expect(probeYamlMapConfig(old, hermes, EP).state).toBe('missing_auth');
    const out = mergeMcpYamlMapConfig(old, hermes, EP, TOKEN);
    expect(out.text).toContain('X-Custom: "1"');
    expect(out.text).toContain('X-Memagent-Client: "hermes"');
    expect(out.text).toContain('x-memagent-recall-gate: "strict"');
    expect(probeYamlMapConfig(out.text, hermes, EP)).toMatchObject({ state: 'wired', hasClientId: true, hasStrictGate: true });
  });

  test('同名条目指向其它端点 → conflict；合并抛 E_CONFIG_CONFLICT（拒绝覆盖）', () => {
    const other = `mcp_servers:\n  ${hermes.serverKey}:\n    url: "http://127.0.0.1:9999/mcp"\n`;
    const p = probeYamlMapConfig(other, hermes, EP);
    expect(p.state).toBe('conflict');
    expect(p.foundUrl).toBe('http://127.0.0.1:9999/mcp');
    expect(() => mergeMcpYamlMapConfig(other, hermes, EP, TOKEN)).toThrow('E_CONFIG_CONFLICT');
  });

  test('片段：输出可粘贴进 config.yaml 的 mcp_servers 段', () => {
    const text = renderMcpSnippet(hermes, EP, TOKEN);
    expect(text).toContain('mcp_servers:');
    expect(text).toContain(`  ${hermes.serverKey}:`);
    expect(text).toContain(`url: "${EP}"`);
    expect(text).toContain(`Authorization: "Bearer ${TOKEN}"`);
  });

  test('Hermes 默认写法 `mcp_servers: {}`：先展开成块写法再插入（否则 YAML 非法）', () => {
    const plain = specOfMcpClient('hermes-agent');
    const src = ['model:', '  name: x', 'mcp_servers: {}', 'plugins:', '  enabled: []', ''].join('\n');
    expect(probeYamlMapConfig(src, plain, EP).state).toBe('missing_entry');
    const out = mergeMcpYamlMapConfig(src, plain, EP, TOKEN);
    expect(out.changed).toBe(true);
    expect(out.text).not.toContain('mcp_servers: {}');
    expect(out.text).toContain('mcp_servers:\n  MultiAgent Memory:');
    expect(out.text).toContain('plugins:');
    expect(probeYamlMapConfig(out.text, plain, EP)).toMatchObject({ state: 'wired', hasClientId: true });
    expect(mergeMcpYamlMapConfig(out.text, plain, EP, TOKEN).changed).toBe(false);
  });
});
