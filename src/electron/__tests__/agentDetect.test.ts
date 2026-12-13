// 本机 Agent 安装痕迹探测回归（2026-12-12）：新装 Agent 只留下卸载项时也必须被发现。
// 两个真因：① PSDrive 写成 HKLM\...（缺冒号）→ PowerShell 当相对路径；
//          ② 解析时 out.split('null') → JSON 字段里的 null 把整段切碎 → 永远 0 行。
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import {
  UNINSTALL_KEYS, dirHasExecutable, firstExistingFile, genericAgentsFromUninstall, installDirOfUninstallRow,
  looksLikeAgentName, matchNamesToAgents, matchUninstallRows, mergeInstallEvidence, parseRegQueryOutput,
  parseUninstallOutput, uninstallHit, uninstallKeywords,
} from '../agentDetect.ts';

// 2026-12-12：商店版 Hermes Agent 是 MSIX，exe 在 WindowsApps 里不可枚举 →
// 用数据根的运行时文件（state.db）作硬证据；空目录绝不算（批次95 假阳性判据）。
describe('Hermes Agent（商店 MSIX 版）安装证据', () => {
  test('运行时文件存在才算装过；不存在返回 null（空目录不顶替）', () => {
    const d = mkdtempSync(join(tmpdir(), 'hermes-hard-'));
    try {
      expect(firstExistingFile([join(d, 'state.db')])).toBeNull();
      const f = join(d, 'state.db');
      writeFileSync(f, '');
      expect(firstExistingFile([join(d, 'missing.db'), f])).toBe(f);
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });
});

describe('注册表卸载项探测（新装 Agent 扫不到根因）', () => {
  test('PSDrive 必须带冒号（HKLM:/HKCU:），否则 Get-ItemProperty 找不到路径', () => {
    expect(UNINSTALL_KEYS).toHaveLength(3);
    for (const key of UNINSTALL_KEYS) expect(key).toMatch(/^(HKLM|HKCU):\\/);
  });

  test('JSON 字段里的 null 不得被切段：TRAE CN 卸载项能完整解析出来', () => {
    const out = JSON.stringify([{
      DisplayName: 'TRAE CN (User)',
      DisplayIcon: 'D:\\Programs\\Trae CN\\uninstallerIcon.ico',
      InstallLocation: 'D:\\Programs\\Trae CN\\',
      UninstallString: null,
    }]);
    const rows = parseUninstallOutput(out);
    expect(rows).toHaveLength(1);
    expect(rows[0].DisplayName).toBe('TRAE CN (User)');
    expect(String(rows[0].InstallLocation)).toContain('Trae CN');
    expect(rows[0].UninstallString).toBeNull();
  });

  test('单对象 / null / 空串都归一成行数组，不让解析异常吞掉整路证据', () => {
    expect(parseUninstallOutput('{"DisplayName":"ZCode 4.2.0"}')).toHaveLength(1);
    expect(parseUninstallOutput('null')).toEqual([]);
    expect(parseUninstallOutput('')).toEqual([]);
  });
});

// 2026-12-12 二次事故（用户实机截图）：红框里 iFlow CLI / Qwen Code / Gemini CLI 三张卡
// 用户根本没装。根因是拿 agent 名拆出的通用词（'code' / 'cli'）做子串匹配：
//   'code' → Microsoft Visual Studio Code；'cli' → Workflow Manager Client、vs_SQLClickOnce...
// 而且自动接入顺着假阳性把 MCP 配置写进了 ~/.gemini、~/.qwen，反向「自证」已安装。
describe('卸载项匹配精度（防假阳性：没装过的 agent 绝不能出现）', () => {
  test('agent 名里的通用词不进匹配词表', () => {
    const qwen = uninstallKeywords({ name: 'Qwen Code', procPatterns: ['qwen', 'qwen-code'] });
    expect(qwen).not.toContain('code');
    expect(qwen).toEqual(['qwen', 'qwen-code']);

    const gemini = uninstallKeywords({ name: 'Gemini CLI', procPatterns: ['gemini', 'gemini-cli'] });
    expect(gemini).not.toContain('cli');
    // 中文/专有名词照旧保留
    expect(uninstallKeywords({ name: 'SCNet 计算服务', procPatterns: ['scnet', '计算服务'] }))
      .toEqual(expect.arrayContaining(['scnet', '计算服务']));
  });

  test('短 ASCII 词要求词边界：ClickOnce / Client / ZCode 都不算命中', () => {
    expect(uninstallHit('vs_sqlclickoncebootstrappermsi', 'cli')).toBe(false);
    expect(uninstallHit('workflow manager client 1.0', 'cli')).toBe(false);
    expect(uninstallHit('zcode 4.2.0 (d:\\program files\\zcode)', 'code')).toBe(false);
    // VS Code 里的 "code" 是独立词，词边界拦不住——所以 'code' 这类通用词根本不进词表（上面的用例钉住）
    expect(uninstallHit('microsoft visual studio code (user)', 'qwen')).toBe(false);
    expect(uninstallHit('microsoft visual studio code (user)', 'codex')).toBe(false);
    // 真命中的形态
    expect(uninstallHit('zcode 4.2.0', 'zcode')).toBe(true);
    expect(uninstallHit('d:\\program files\\trae cn', 'trae')).toBe(true);
    expect(uninstallHit('计算服务 4.3.0', '计算服务')).toBe(true);
  });

  test('实机 410 条卸载项里的真实行：只认装过的，VS Code/Client/ClickOnce 一律不认', () => {
    const rows: Array<Record<string, unknown>> = [
      { DisplayName: 'ZCode 4.2.0', InstallLocation: 'D:\\Program Files\\ZCode', DisplayIcon: null, UninstallString: null },
      { DisplayName: 'TRAE CN (User)', InstallLocation: null, DisplayIcon: null, UninstallString: null },
      { DisplayName: 'Qoder CN 0.6.2', InstallLocation: 'D:\\Programs\\Qoder CN', DisplayIcon: null, UninstallString: null },
      { DisplayName: '计算服务 4.3.0', InstallLocation: 'D:\\Program Files\\scnet-client', DisplayIcon: null, UninstallString: null },
      { DisplayName: 'DeepSeek Harness', InstallLocation: 'D:\\Programs\\DeepSeek Harness', DisplayIcon: null, UninstallString: null },
      { DisplayName: 'WorkBuddy 5.12.3', InstallLocation: null, DisplayIcon: null, UninstallString: null },
      // 以下四行是当年制造假阳性的真实样本
      { DisplayName: 'Microsoft Visual Studio Code (User)', InstallLocation: 'C:\\Users\\LHQ\\AppData\\Local\\Programs\\Microsoft VS Code', DisplayIcon: null, UninstallString: null },
      { DisplayName: 'vs_SQLClickOnceBootstrappermsi', InstallLocation: null, DisplayIcon: null, UninstallString: null },
      { DisplayName: 'Workflow Manager Client 1.0', InstallLocation: 'C:\\Program Files\\Microsoft Office', DisplayIcon: null, UninstallString: null },
      { DisplayName: 'Microsoft SQL Server 2012 Native Client', InstallLocation: null, DisplayIcon: null, UninstallString: null },
    ];
    const hit = matchUninstallRows(rows).map((f) => f.agent).sort();
    expect(hit).toEqual(['Qoder CN', 'SCNet 计算服务', 'Trae Code CN', 'WorkBuddy', 'Zcode', 'deepseek harness']);
    // 红线：没装过的一个都不能冒出来
    for (const bogus of ['Gemini CLI', 'Qwen Code', 'iFlow CLI', 'Claude Code', 'Cursor', 'Amp']) {
      expect(hit).not.toContain(bogus);
    }
  });
});

// 2026-12-12 第三轮：品牌表补全 + 注册表双扫（第二条路径是 reg.exe）。
// 用户原话「扫描逻辑还是不对，扫描不到我电脑安装的 agent，请补全目前市场上所有 agent 品牌条目」。
describe('reg.exe 输出解析（第二条扫描路径）', () => {
  const SAMPLE = [
    '',
    'HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\{A1}',
    '    DisplayName    REG_SZ    千问',
    '    InstallLocation    REG_SZ    C:\\Program Files\\QianwenApp',
    '',
    'HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\{B2}',
    '    DisplayName    REG_SZ    Microsoft Visual Studio Code (User)',
    '    InstallLocation    REG_SZ    C:\\Users\\LHQ\\AppData\\Local\\Programs\\Microsoft VS Code',
    '',
    'HKEY_CURRENT_USER\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\{C3}',
    '    DisplayName    REG_SZ    豆包',
    '    InstallLocation    ',
    '',
  ].join('\r\n');

  test('按 HKEY 键路径分行，值里含空格/盘符整段保留', () => {
    const rows = parseRegQueryOutput(SAMPLE);
    expect(rows).toHaveLength(3);
    expect(rows[0].DisplayName).toBe('千问');
    expect(String(rows[0].InstallLocation)).toContain('Program Files\\QianwenApp');
    expect(rows[1].DisplayName).toBe('Microsoft Visual Studio Code (User)');
    expect(String(rows[2]._key)).toContain('HKEY_CURRENT_USER');
  });

  test('空输出/不含 HKEY 的噪音行 → 空数组，不抛异常', () => {
    expect(parseRegQueryOutput('')).toEqual([]);
    expect(parseRegQueryOutput('ERROR: 系统找不到指定的注册表项或值。')).toEqual([]);
  });

  test('聊天类桌面端（千问/豆包）不再从卸载项识别成 Agent（2026-12-12 用户口径）', () => {
    const hit = matchUninstallRows(parseRegQueryOutput(SAMPLE)).map((f) => f.agent);
    expect(hit).toEqual([]);
  });
});

describe('开始菜单 / 安装目录名称匹配（不靠注册表也能认出已装品牌）', () => {
  test('实机开始菜单名：真 Agent 认得出；聊天桌面端不当 Agent', () => {
    const hit = matchNamesToAgents(['千问', '豆包', 'CodeBuddy CN', 'Hermes Agent CN Desktop', 'ima', 'DeepSeek Harness'])
      .map((f) => f.agent);
    for (const n of ['CodeBuddy CN', 'Hermes Agent CN Desktop', 'deepseek harness']) {
      expect(hit).toContain(n);
    }
    // 2026-12-12：腾讯 ima/千问/豆包等聊天桌面端无 MCP 配置面，归「AI 助手接入 → APP」（原「网页端接入」，2026-12-13 更名），不再进 Agent
    for (const n of ['腾讯 ima', '千问', '豆包']) {
      expect(hit).not.toContain(n);
    }
  });

  test('实机非 Agent 软件名一个都不能命中（Word / SOLIDWORKS / TortoiseSVN / CC Switch）', () => {
    const hit = matchNamesToAgents([
      'Word', 'SOLIDWORKS 2025', 'TortoiseSVN', 'CC Switch', 'Visual Studio Code',
      '腾讯会议', '讯飞输入法', 'JetBrains PyCharm', 'PDF Factory', '7-Zip File Manager',
    ]);
    expect(hit).toEqual([]);
  });

  test('厂商名不进关键词（腾讯 / 讯飞 / jetbrains / factory 一律排除）', () => {
    expect(uninstallKeywords({ name: '腾讯 ima', procPatterns: ['ima.copilot'] })).not.toContain('腾讯');
    expect(uninstallKeywords({ name: '讯飞 iFlyCode', procPatterns: ['iflycode'] })).not.toContain('讯飞');
    expect(uninstallKeywords({ name: 'JetBrains Junie', procPatterns: ['junie'] })).not.toContain('jetbrains');
    expect(uninstallKeywords({ name: 'Factory Droid', procPatterns: ['droid'] })).not.toContain('factory');
  });
});

// 2026-12-12 三次事故（用户截图「为什么还是没有安装怎么就检测到了？」）：
// 红框里 GitHub Copilot（只有 ~/.copilot 运行日志）、CodeBuddy CN（只有 AppData\Local\CodeBuddyExtension 扩展缓存）、
// Hermes（AppData 下 0 字节空目录）被当成「已安装」。两条判据必须钉死：
//  ① 目录名像 ≠ 装着 → 目录里必须真有可执行程序，且排除卸载器/更新器；
//  ② 配置目录存在 ≠ 装着（那是「用过」）→ 软证据不得单独成卡。
describe('安装证据强度（防「没装也显示已装」）', () => {
  const mk = () => mkdtempSync(join(tmpdir(), 'adetect-'));
  const cleanup = (d: string) => { try { rmSync(d, { recursive: true, force: true }); } catch { /* 临时目录 */ } };

  test('空目录 / 只有缓存子目录 → 不是安装目录', () => {
    const d = mk();
    try {
      expect(dirHasExecutable(d)).toBe(false);
      mkdirSync(join(d, 'Cache'));
      mkdirSync(join(d, 'Data'));
      mkdirSync(join(d, 'Logs'));
      expect(dirHasExecutable(d)).toBe(false);
    } finally { cleanup(d); }
  });

  test('卸载器/更新器 exe 不算程序（卸载残留目录里通常只剩它们）', () => {
    const d = mk();
    try {
      writeFileSync(join(d, 'uninstall.exe'), '');
      writeFileSync(join(d, 'updater.exe'), '');
      expect(dirHasExecutable(d)).toBe(false);
      writeFileSync(join(d, 'Hermes Agent.exe'), '');
      expect(dirHasExecutable(d)).toBe(true);
    } finally { cleanup(d); }
  });

  test('程序在子目录（Electron 常见 Application/<版本>/app.exe）也要认到', () => {
    const d = mk();
    try {
      mkdirSync(join(d, 'Application', '9.1.0'), { recursive: true });
      writeFileSync(join(d, 'Application', '9.1.0', 'Doubao.exe'), '');
      expect(dirHasExecutable(d)).toBe(true);
    } finally { cleanup(d); }
  });

  test('只有配置文件/日志（via=config）的 agent 不进已装清单；有硬证据时取硬证据', () => {
    const hit = (agent: string, via: 'cli' | 'app' | 'config' | 'uninstall' | 'startmenu', source: string) =>
      ({ agent, via, source, badge: 'p3' as const, label: '扩展·P3' });
    // ~/.copilot 只有 config → 不出现
    expect(mergeInstallEvidence([[hit('GitHub Copilot', 'config', 'config:c:/users/x/.copilot')]])).toEqual([]);
    // 软 + 硬 → 取硬证据
    const merged = mergeInstallEvidence([[
      hit('腾讯 ima', 'config', 'config:c:/users/x/.ima'),
      hit('腾讯 ima', 'uninstall', 'uninstall:ima (D:/Program Files/ima/ima.copilot)'),
    ]]);
    expect(merged).toHaveLength(1);
    expect(merged[0].via).toBe('uninstall');
    // cli 强于 app
    const rank = mergeInstallEvidence([[
      hit('Codex', 'app', 'app:C:/x/OpenAI'),
      hit('Codex', 'cli', 'C:/npm/codex'),
    ]]);
    expect(rank[0].via).toBe('cli');
  });
});

// 2026-12-13 通用接入（A 层）：新装 Agent 不必改代码也能成卡。
// 两道门槛：名字带 Agent 语义 + 能推出真实存在的安装目录；聊天类桌面端一律排除。
describe('通用卸载项识别（新装 Agent 自动成卡）', () => {
  test('名字线索：Agent 语义命中，普通软件/聊天类不命中', () => {
    expect(looksLikeAgentName('Acme Agent Studio')).toBe(true);
    expect(looksLikeAgentName('某厂商 智能助手')).toBe(true);
    expect(looksLikeAgentName('Microsoft Visual C++ Redistributable')).toBe(false);
    expect(looksLikeAgentName('Google Chrome')).toBe(false);
    expect(looksLikeAgentName('豆包')).toBe(false); // 聊天类，无 agent 语义
    // 2026-12-13 用户驳回后的修正：assistant / 助手 是消费者软件的重灾区，不再算 Agent 线索
    expect(looksLikeAgentName('Logi Download Assistant')).toBe(false);
    expect(looksLikeAgentName('MiPhoneAssistant 助手')).toBe(false);
  });

  test('安装目录推导：InstallLocation 优先，缺失时从 DisplayIcon/UninstallString 的 exe 反推', () => {
    const d = mkdtempSync(join(tmpdir(), 'generic-install-'));
    try {
      expect(installDirOfUninstallRow({ InstallLocation: d })).toBe(d.replace(/\\/g, '/'));
      expect(installDirOfUninstallRow({
        DisplayIcon: `${join(d, 'app.exe')},0`,
      })).toBe(d.replace(/\\/g, '/'));
      expect(installDirOfUninstallRow({ DisplayName: 'x' })).toBeNull();
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });

  test('未登记指纹的新 Agent 能成卡（须有 MCP 配置面证据）；已登记名字与聊天类被排除', () => {
    const d = mkdtempSync(join(tmpdir(), 'generic-card-'));
    try {
      // 证据：安装目录里真有 MCP 服务表
      writeFileSync(join(d, 'mcp.json'), JSON.stringify({ mcpServers: { svc: { url: 'http://x' } } }));
      const rows = [
        { DisplayName: 'Acme Agent Studio', InstallLocation: d },
        { DisplayName: 'Claude Code', InstallLocation: d },
        { DisplayName: '豆包', InstallLocation: d },
        { DisplayName: 'Google Chrome', InstallLocation: d },
      ];
      const found = genericAgentsFromUninstall(rows, ['Claude Code']);
      expect(found).toHaveLength(1);
      expect(found[0]).toMatchObject({ agent: 'Acme Agent Studio', via: 'uninstall', installDir: d.replace(/\\/g, '/') });
      expect(found[0].label).toContain('自动识别');
      expect(found[0].source).toContain('证据:MCP');
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });

  test('只有会话结构证据（无 MCP 配置）也能成卡，source 写明是会话结构', () => {
    const d = mkdtempSync(join(tmpdir(), 'generic-session-'));
    try {
      writeFileSync(join(d, 'chat.jsonl'), `${JSON.stringify({ role: 'user', content: 'hi' })}\n`);
      const found = genericAgentsFromUninstall([{ DisplayName: 'Notes Agent', InstallLocation: d }]);
      expect(found).toHaveLength(1);
      expect(found[0].source).toContain('证据:会话结构');
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });

  test('回归：罗技下载器/小米手机助手这类「名字带 Assistant/助手」的软件不成卡（无接入面也无采集面）', () => {
    const d = mkdtempSync(join(tmpdir(), 'generic-not-agent-'));
    try {
      // 普通软件的安装目录：只有自己的资源与日志，没有 MCP 服务表、没有会话记录
      writeFileSync(join(d, 'settings.json'), JSON.stringify({ autoUpdate: true }));
      writeFileSync(join(d, 'readme.md'), '# Download Assistant\n普通说明文档\n');
      const found = genericAgentsFromUninstall([
        { DisplayName: 'Logi Download Assistant', InstallLocation: d },
        { DisplayName: 'MiPhoneAssistant 助手', InstallLocation: d },
      ]);
      expect(found).toEqual([]);
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });

  // 2026-12-13：原先用 `Z:\no\such\dir`——本机 Z: 是网络盘，stat 一次要 2.6s（实测 2682ms），
  // 全量分片并发时触 5s 默认超时变成假红。换成明确不存在的本地路径，语义不变（推不出安装目录 → 不成卡），
  // 仍保留独立超时兜底，避免磁盘异常时再假红。
  test('推不出真实安装目录的条目不成卡（无法嗅探=不能接入，不造假）', () => {
    const found = genericAgentsFromUninstall([
      { DisplayName: 'Ghost Agent', InstallLocation: 'C:\\__mma_no_such_dir__' },
    ]);
    expect(found).toEqual([]);
  }, 20_000);
});
