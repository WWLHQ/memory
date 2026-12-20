// 本机 Agent 检测 · 后续扩展（2026-10-24）· 主进程 node 层（仅 Electron 使用）
// 设计原则：「已安装」以电脑安装痕迹为准（CLI PATH / 安装目录 exe / 开始菜单 / 配置文件 / 注册表卸载项），
//           运行中进程仅作参考（进程可能未装、也可能是临时/绿色版，不能当安装证据）。
//  · detectLocalAgents：五路信号合并——
//      installed（安装证据）：cli（where/which）/ app（安装目录 exe）/ startmenu（开始菜单）/ config（home 配置）/ uninstall（注册表卸载项）
//      running（进程参考）：hostScan 的 proc 路命中（tasklist 枚举）
//  · hostAgentConfig：按 agent 名生成接入配置建议（默认 19.4/19.5 口径）
// esbuild platform=node：node:child_process / node:fs / node:os 保持外部依赖。
import { execFile } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { join } from 'node:path';
import { AGENT_FINGERPRINTS } from '../desktop/hostScan.ts';
import { isDesktopAppClient } from '../shared/desktopAppClients.ts';
import { sniffMcpConfig } from './mcpSniff.ts';
import { genericSessionDirs, sniffSessionStore } from '../core/memagent/sessionSniff.ts';

/** RISK-04：异步子进程执行（替代 execFileSync，避免阻塞主进程事件循环）。 */
function execFileText(
  file: string,
  args: readonly string[],
  timeout: number,
  opts: { shell?: boolean; maxBuffer?: number } = {},
): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, {
      encoding: 'utf8',
      timeout,
      windowsHide: true,
      shell: opts.shell === true,
      maxBuffer: opts.maxBuffer ?? 4 * 1024 * 1024,
    }, (err, stdout) => {
      if (err) reject(err);
      else resolve(String(stdout ?? ''));
    });
  });
}

/** RISK-04：带并发上限的映射（保持入参顺序），避免把最多 1 组命令同时拉起撑爆进程表。 */
async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  let next = 0;
  const workers = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, async () => {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      results[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return results;
}

/** 本机已装 CLI 探测清单（命令名 → agent 指纹名；按 AGENT_FINGERPRINTS 扩展） */
const CLI_PROBES: { cmd: string; agent: string; bin: string[] }[] = [
  { cmd: 'claude', agent: 'Claude Code', bin: ['claude'] },
  { cmd: 'codex', agent: 'Codex', bin: ['codex'] },
  { cmd: 'gemini', agent: 'Gemini CLI', bin: ['gemini', 'gemini-cli'] },
  { cmd: 'qwen', agent: 'Qwen Code', bin: ['qwen', 'qwen-code'] },
  { cmd: 'amp', agent: 'Amp', bin: ['amp'] },
  { cmd: 'iflow', agent: 'iFlow CLI', bin: ['iflow', 'iflow-cli'] },
  { cmd: 'cursor', agent: 'Cursor', bin: ['cursor-agent'] },
  { cmd: 'workbuddy', agent: 'WorkBuddy', bin: ['workbuddy'] },
  { cmd: 'harness', agent: 'deepseek harness', bin: ['deepseek-harness'] },
  // 国内 IDE/Agent（中文名/短名）
  { cmd: 'qoder', agent: 'Qoder CN', bin: ['qoder', 'qoder-cn'] },
  { cmd: 'trae', agent: 'Trae Code CN', bin: ['trae', 'trae-code', 'traecode'] },
  { cmd: 'zcode', agent: 'Zcode', bin: ['zcode', 'z-code', 'zcode-cli'] },
  // SCNet 客户端自带的 CLI 只在 %APPDATA%\scnet-client\cli 下，通常不在 PATH——
  // 探一下没坏处，命中就是最强的安装证据
  { cmd: 'scnet', agent: 'SCNet 计算服务', bin: ['scnet', 'scnet-cli'] },
  // 2026-12-12 品牌补全：市场上有独立 CLI 的品牌（PATH 命中即安装证据）
  { cmd: 'copilot', agent: 'GitHub Copilot', bin: ['copilot'] },
  { cmd: 'aider', agent: 'Aider', bin: ['aider'] },
  { cmd: 'opencode', agent: 'OpenCode', bin: ['opencode'] },
  { cmd: 'kimi', agent: 'Kimi', bin: ['kimi', 'kimi-cli'] },
  { cmd: 'droid', agent: 'Factory Droid', bin: ['droid', 'factory'] },
  { cmd: 'goose', agent: 'Goose', bin: ['goose'] },
  { cmd: 'codebuddy', agent: 'CodeBuddy CN', bin: ['codebuddy', 'codebuddy-cn'] },
  { cmd: 'kiro', agent: 'Kiro', bin: ['kiro', 'kiro-cli'] },
];

/** 桌面端 App 探测清单（agent → 真实可执行名候选 + 安装位置候选 + 会话日志目录；Windows 优先） */
const APP_PROBES: { agent: string; exe: string[]; dirs: string[]; sessions?: string; hardFiles?: string[] }[] = [
  { agent: 'Claude Code', exe: ['Claude.exe', 'claude.exe'], dirs: ['AppData/Local/Claude', 'AppData/Local/Programs/Claude', 'AppData/Local/Programs/Claude Code'] },
  { agent: 'Gemini CLI', exe: ['gemini.exe'], dirs: ['AppData/Local/Gemini', 'AppData/Local/Programs/Gemini', 'Program Files/Gemini'] },
  { agent: 'Codex', exe: ['codex.exe'], dirs: ['AppData/Local/OpenAI', 'AppData/Local/Programs/Codex', 'Program Files/OpenAI'] },
  { agent: 'Qwen Code', exe: ['qwen.exe'], dirs: ['AppData/Local/Qwen', 'AppData/Local/Programs/Qwen', 'Program Files/Qwen'] },
  { agent: 'Amp', exe: ['amp.exe'], dirs: ['AppData/Local/Amp', 'AppData/Local/Programs/Amp', 'Program Files/Amp'] },
  { agent: 'iFlow CLI', exe: ['iflow.exe'], dirs: ['AppData/Local/iFlow', 'AppData/Local/Programs/iFlow'] },
  { agent: 'Cursor', exe: ['cursor.exe'], dirs: ['AppData/Local/Programs/Cursor', 'AppData/Local/Cursor', 'Program Files/Cursor'] },
  { agent: 'WorkBuddy', exe: ['workbuddy.exe'], dirs: ['AppData/Local/WorkBuddy', 'AppData/Local/Programs/WorkBuddy'] },
  // 自有 P0（DeepSeek Harness）：会话日志目录 ~/.dsh/sessions 存在 = 安装痕迹（DSH 本身即本机正在运行的 Harness）
  { agent: 'deepseek harness', exe: ['DeepSeek Harness.exe', 'deepseek-harness.exe', 'dsh.exe'],
    dirs: ['Programs/DeepSeek Harness', 'AppData/Local/Programs/DeepSeek Harness', 'AppData/Local/Programs/DeepSeek', 'Program Files/DeepSeek Harness', 'Program Files (x86)/DeepSeek Harness'],
    sessions: join(homedir(), '.dsh', 'sessions') },
  // 国内 IDE/Agent 桌面端（VS Code fork 惯用安装位置：Program Files/<Product>/）
  { agent: 'Qoder CN', exe: ['qoder.exe'], dirs: ['Programs/Qoder CN', 'AppData/Local/Programs/Qoder', 'Program Files/Qoder', 'Program Files/Qoder CN', 'AppData/Local/Qoder'] },
  { agent: 'Trae Code CN', exe: ['trae.exe', 'traecode.exe'], dirs: ['Programs/Trae CN', 'AppData/Local/Programs/Trae', 'Program Files/Trae', 'Program Files/Trae Code', 'AppData/Local/Trae'] },
  { agent: 'Zcode', exe: ['zcode.exe'], dirs: ['AppData/Local/Programs/Zcode', 'Program Files/Zcode', 'Program Files/Z Code', 'AppData/Local/Zcode'] },
  // SCNet 计算服务（Electron 客户端，默认 Program Files；用户也可能装到 D 盘，
  // 那种情况靠 ~/.pi 配置与 %APPDATA%\scnet-client 两路识别，不猜盘符）
  { agent: 'SCNet 计算服务', exe: ['计算服务.exe', 'scnet-client.exe', 'scnet.exe'],
    dirs: ['Programs/scnet-client', 'Program Files/scnet-client', 'Program Files (x86)/scnet-client', 'AppData/Local/Programs/scnet-client'],
    sessions: join(homedir(), '.pi', 'agent') },
  // 2026-12-12 品牌补全：中文品牌桌面端的真实安装位置（本机实测路径，非猜测）
  { agent: '千问', exe: ['qianwen.exe'], dirs: ['Program Files/QianwenApp', 'Program Files (x86)/QianwenApp', 'AppData/Local/Programs/QianwenApp'] },
  { agent: '豆包', exe: ['doubao.exe'], dirs: ['AppData/Local/Doubao', 'AppData/Local/Programs/Doubao', 'Program Files/Doubao'] },
  // 用户实机把 Agent 装在 D:\Programs（`Programs/…` 前缀由 expandInstallDir 展开到各盘）
  { agent: 'CodeBuddy CN', exe: ['codebuddy.exe'], dirs: ['Programs/CodeBuddy CN', 'AppData/Local/Programs/CodeBuddy CN', 'Program Files/CodeBuddy CN'] },
  { agent: 'Hermes Agent CN Desktop', exe: ['hermes-agent-cn-desktop.exe', 'hermes.exe'],
    dirs: ['Programs/Hermes Agent CN Desktop', 'AppData/Local/Programs/Hermes Agent CN Desktop', 'Program Files/Hermes Agent CN Desktop'] },
  // 2026-12-12 用户明确：商店版 Hermes Agent 与 CN Desktop 是**两个** agent。
  // 商店版是 MSIX（exe 在 WindowsApps 里不可枚举），所以：
  //  · hardFiles 用数据根里的真实运行时文件作硬证据（state.db 是它跑起来才有的）；
  //  · sessions 保留 %LOCALAPPDATA%\hermes 作软痕迹（空目录不单独成卡，沿用批次95 判据）。
  { agent: 'Hermes Agent', exe: ['Hermes Agent.exe', 'hermes-agent.exe'],
    dirs: ['AppData/Local/Programs/Hermes Agent', 'Program Files/Hermes Agent'],
    hardFiles: [join(homedir(), 'AppData', 'Local', 'hermes', 'state.db')],
    sessions: join(homedir(), 'AppData', 'Local', 'hermes') },
  { agent: '腾讯 ima', exe: ['ima.exe'], dirs: ['Programs/ima/ima.copilot', 'Program Files/ima', 'Program Files (x86)/ima', 'AppData/Local/Programs/ima'] },
  { agent: '通义灵码', exe: ['lingma.exe'], dirs: ['AppData/Local/Programs/Lingma', 'Program Files/Lingma'] },
  { agent: '文心快码 Comate', exe: ['comate.exe'], dirs: ['AppData/Local/Programs/Comate', 'Program Files/Comate'] },
  { agent: 'Kimi', exe: ['kimi.exe'], dirs: ['AppData/Local/Programs/Kimi', 'AppData/Local/Kimi'] },
  { agent: 'Windsurf', exe: ['windsurf.exe'], dirs: ['AppData/Local/Programs/Windsurf', 'Program Files/Windsurf'] },
  { agent: 'GitHub Copilot', exe: ['copilot.exe'], dirs: ['AppData/Local/Programs/GitHub Copilot', 'AppData/Local/Programs/copilot'] },
  { agent: 'Kiro', exe: ['kiro.exe'], dirs: ['AppData/Local/Programs/Kiro', 'Program Files/Kiro'] },
];

/** 开始菜单扫描目录（Windows；用户级 + 全局级） */
const START_MENU_DIRS = [
  join(homedir(), 'AppData/Roaming/Microsoft/Windows/Start Menu/Programs'),
  join(homedir(), 'AppData/Roaming/Microsoft/Windows/Start Menu/Programs/Startup'),
  join(process.env.ProgramData || 'C:/ProgramData', 'Microsoft/Windows/Start Menu/Programs'),
];

/** home 下 agent 配置文件候选（与 hostScan.ts CONFIG_CANDIDATES 同源扩展） */
const CONFIG_CANDIDATES = [
  '.claude.json', '.claude', '.codex', '.cursor',
  '.workbuddy', '.gemini', '.qwen', '.amp', '.iflow',
  '.qoder', '.trae', '.zcode', '.pi',
  // SCNet 客户端（计算服务）的 Electron 数据目录：装在哪都能认到用户数据
  'AppData/Roaming/scnet-client',
  '.config/claude', '.config/codex', '.config/cursor',
  // 2026-12-12 品牌补全：市场主流品牌各自的配置目录（存在即为安装痕迹）
  '.codebuddy', '.hermes', '.qianwen', '.doubao', '.marscode', '.lingma', '.comate',
  '.kimi', '.codegeex', '.zhipu', '.minimax', '.yuanbao', '.iflycode',
  '.windsurf', '.codeium', '.copilot', '.cline', '.roo', '.kilocode', '.continue',
  '.aider', '.openhands', '.opencode', '.factory', '.goose', '.zed', '.augment',
  '.tabnine', '.cody', '.junie', '.kiro', '.warp', '.replit', '.devin',
  'AppData/Roaming/CodeBuddy CN', 'AppData/Roaming/QianwenApp', 'AppData/Roaming/Doubao',
];

/** Windows 注册表卸载项（HKLM + HKCU，纯 PowerShell 查询，失败不阻塞）
 *  PSDrive 必须带冒号：`HKLM\...` 会被 PowerShell 当相对路径 → 查询报错被 SilentlyContinue 吞掉
 *  → 整路 uninstall 恒返回 0 条（2026-12-12 两次踩到，导出供单测钉住）。 */
export const UNINSTALL_KEYS = [
  'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
];

export interface LocalAgentFound {
  agent: string;
  /** 安装证据类型（均以电脑安装痕迹为准）：
   *  cli=PATH 命令 / app=安装目录 exe / startmenu=开始菜单快捷方式 / config=home 配置文件 / uninstall=注册表卸载项 */
  via: 'cli' | 'app' | 'startmenu' | 'config' | 'uninstall';
  /** 真实溯源（可执行路径 / 命令 / 配置路径 / 卸载项） */
  source: string;
  version?: string;
  badge: 'p0' | 'p1' | 'p2' | 'p3';
  label: string;
  /** 安装目录（通用识别用）：后续 MCP 配置嗅探与会话库嗅探都从这里出发；
   *  只有注册表卸载项那条路能稳定给出（InstallLocation / DisplayIcon / UninstallString 推导）。 */
  installDir?: string;
}

export interface AgentConfigSuggestion {
  agent: string;
  /** 接入方法建议（19.2 / 5.2 口径） */
  method: string;
  /** 双通道建议（19.5 默认值：Webhook 主 + API 补偿） */
  chan: { webhook: boolean; api: boolean; recon: string };
  /** 隔离建议（19.4 默认值：project_id 共享 + user_id 偏好） */
  iso: { projShare: boolean; prefCross: boolean };
  /** 工具建议（安全兜底：默认只开只读召回，写入 P2 须用户确认） */
  tools: { recall: { on: boolean; topk: number; scene: string; mode: string }; write: { on: boolean }; pref: { on: boolean } };
}

const fpOf = (name: string) => AGENT_FINGERPRINTS.find((f) => f.name === name);

/** ① CLI 安装探测（where/which PATH 命中 = 已安装证据 + --version）
 *  RISK-04：异步 execFile + 并发上限（清单 ~19 项不再串行阻塞主进程；每个命令最坏 4s）。 */
const CLI_PROBE_CONCURRENCY = 6;

async function probeCli(): Promise<{ found: LocalAgentFound[]; probes: Record<string, string> }> {
  const p = platform();
  const parts = await mapLimit(CLI_PROBES, CLI_PROBE_CONCURRENCY, async (spec) => {
    const found: LocalAgentFound[] = [];
    const probes: Record<string, string> = {};
    for (const bin of spec.bin) {
      let out = '';
      try {
        out = (await execFileText(p === 'win32' ? 'where' : 'which', [bin], 4000)).trim();
      } catch {
        continue;
      }
      const hit = out.split(/\r?\n/).filter(Boolean)[0];
      if (!hit) continue;
      let version: string | undefined;
      try {
        const v = await execFileText(bin, ['--version'], 4000, { shell: p === 'win32' });
        version = v.trim().split(/\r?\n/)[0].slice(0, 40) || undefined;
      } catch { /* 无版本信息 */ }
      const fp = fpOf(spec.agent);
      found.push({ agent: spec.agent, via: 'cli', source: hit, version, badge: fp?.badge ?? 'p3', label: fp?.label ?? '扩展·P3' });
      probes[spec.cmd] = `cli:${hit}`;
      break;
    }
    probes[spec.cmd] ??= '未安装';
    return { found, probes };
  });
  const found: LocalAgentFound[] = [];
  const probes: Record<string, string> = {};
  for (const part of parts) {
    found.push(...part.found);
    Object.assign(probes, part.probes);
  }
  return { found, probes };
}

/** 硬证据文件：存在即证明客户端装过并真跑过（MSIX 包 exe 在 WindowsApps 不可枚举时的替代证据）。
 *  只用**运行时产物**（如 state.db），不接受空目录——那正是批次95 的假阳性来源。 */
export function firstExistingFile(paths: string[]): string | null {
  return paths.find((p) => existsSync(p)) ?? null;
}

/** ② 桌面端 App 安装探测（安装目录 exe + 开始菜单快捷方式；纯 fs，零 spawn） */
function probeApps(): { found: LocalAgentFound[]; probes: Record<string, string> } {
  const found: LocalAgentFound[] = [];
  const probes: Record<string, string> = {};
  for (const spec of APP_PROBES) {
    const exeHits: string[] = [];
    for (const dirRel of spec.dirs) {
      for (const dir of expandInstallDir(dirRel)) {
        for (const exeName of spec.exe) {
          const cand = join(dir, exeName);
          if (existsSync(cand)) exeHits.push(cand);
        }
      }
    }
    // 硬证据：数据根里的运行时文件（MSIX 客户端没有可枚举的安装目录）
    const hardHit = firstExistingFile(spec.hardFiles ?? []);
    // 会话日志目录作为安装痕迹（如 ~/.dsh/sessions）
    const sessHits: string[] = [];
    if (spec.sessions && existsSync(spec.sessions)) sessHits.push(spec.sessions);
    // 开始菜单交给 ⑥ probeStartMenuAll 统一扫（按品牌专属词 + 词边界 + 反证词）。
    // 这里原来按「exe 名前缀」匹配，把 GitHub, Inc 这种厂商文件夹认成了 GitHub Copilot（2026-12-12 实机假阳性）。
    const src = exeHits[0] ?? hardHit ?? sessHits[0];
    if (src) {
      const fp = fpOf(spec.agent);
      const via: LocalAgentFound['via'] = exeHits.length > 0 || hardHit ? 'app' : 'config';
      found.push({ agent: spec.agent, via, source: src, badge: fp?.badge ?? 'p3', label: fp?.label ?? '扩展·P3' });
      probes[spec.agent] = `${via === 'app' ? 'app' : 'sessions'}:${src}`;
    } else {
      probes[spec.agent] = '未安装';
    }
  }
  return { found, probes };
}

/** ③ 配置文件探测（home 下 .claude/.codex/.workbuddy 等；安装痕迹证据） */
function probeConfigs(): { found: LocalAgentFound[]; probes: Record<string, string> } {
  const found: LocalAgentFound[] = [];
  const probes: Record<string, string> = {};
  const home = homedir();
  const files = CONFIG_CANDIDATES.map((rel) => join(home, rel)).filter((p) => existsSync(p));
  const lower = files.map((p) => p.replace(/\\/g, '/').toLowerCase());
  for (const fp of AGENT_FINGERPRINTS) {
    if (!fp.configPatterns?.length) continue;
    const hit = lower.find((p) => fp.configPatterns!.some((c) => p.includes(c)));
    if (hit) found.push({ agent: fp.name, via: 'config', source: `config:${hit}`, badge: fp.badge, label: fp.label });
  }
  if (files.length > 0) probes.config = `config:${files.length} 项`;
  return { found, probes };
}

/** agent 名里对安装软件毫无辨识度的通用词：绝不拿它们去匹配卸载项。
 *  2026-12-12 二次事故：'Qwen Code' 拆出 'code' → 命中 Microsoft Visual Studio Code；
 *  'Gemini CLI' / 'iFlow CLI' 拆出 'cli' → 命中 Workflow Manager **Cli**ent、vs_SQL**Cli**ckOnce，
 *  凭空造出三张「已安装」卡片，自动接入还把 MCP 配置写进这两台根本不存在的客户端目录（自我强化）。 */
const GENERIC_AGENT_WORDS = new Set([
  'code', 'cli', 'app', 'apps', 'agent', 'agents', 'client', 'clients',
  'memory', 'tool', 'tools', 'studio', 'editor', 'ide', 'desktop',
  // 厂商名/通用名词（2026-12-12 品牌补全时新增）：厂商名下有一堆非 Agent 软件，
  // 拿它做关键词必然误报（'腾讯' → 腾讯会议；'讯飞' → 讯飞输入法；'jetbrains' → 全家 IDE）
  '腾讯', '阿里', '字节', '百度', '讯飞', '智谱', '月之暗面', 'jetbrains', 'factory', 'sourcegraph',
  // 'github' 会让 com.github.wasilibs 这类目录认成 GitHub Copilot（2026-12-12 实机假阳性）
  'github',
]);

/** 关键词最短长度：中文两字就够辨识（'千问'/'豆包'/'元宝'），ASCII 至少要 3 个字符 */
function minKeywordLen(s: string): number {
  return /[\u4e00-\u9fa5]/.test(s) ? 2 : 3;
}

/** 卸载项匹配可用的「专属词」：进程/MCP 模式 + 名称里去掉通用词后的词 */
export function uninstallKeywords(
  fp: { name: string; procPatterns?: string[]; mcpPatterns?: string[] },
): string[] {
  const fromName = fp.name.toLowerCase().split(/\s+/)
    .filter((s) => s.length >= minKeywordLen(s) && !GENERIC_AGENT_WORDS.has(s));
  const all = [...(fp.procPatterns ?? []), ...(fp.mcpPatterns ?? []), ...fromName]
    .map((s) => s.toLowerCase().trim())
    .filter((s) => s.length >= minKeywordLen(s) && !GENERIC_AGENT_WORDS.has(s));
  return [...new Set(all)];
}

/** 卸载项文本是否命中关键词：中文/长词直接包含；短 ASCII 词要求前后不是字母数字
 *  （防 'cli' 命中 ClickOnce/Client、'code' 命中 ZCode/VS Code 里的 code） */
export function uninstallHit(hay: string, kw: string): boolean {
  const k = kw.toLowerCase();
  if (!k) return false;
  if (/^[\x20-\x7e]+$/.test(k) && k.length <= 5) {
    const esc = k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(^|[^a-z0-9])${esc}([^a-z0-9]|$)`).test(hay);
  }
  return hay.includes(k);
}

/** 反证词判定：文本命中该品牌的反证片段 → 明确不是它（共用词误报的兜底） */
function deniedBy(hay: string, deny?: string[]): boolean {
  return !!deny?.length && deny.some((d) => hay.includes(d.toLowerCase()));
}

/** 注册表卸载项行 → 命中的 agent（纯函数，供单测钉住假阳性回归）。
 *  matchedOut 传入时，被已登记指纹命中的行下标会被写进去 —— 通用识别据此跳过「已经认过」的行。 */
export function matchUninstallRows(
  rows: Array<Record<string, unknown>>, matchedOut?: Set<number>,
): LocalAgentFound[] {
  const found: LocalAgentFound[] = [];
  const patSets = AGENT_FINGERPRINTS.map((fp) => ({ fp, pats: uninstallKeywords(fp) }));
  for (const [index, row] of rows.entries()) {
    const hay = [row.DisplayName, row.DisplayIcon, row.InstallLocation, row.UninstallString]
      .map((v) => (typeof v === 'string' ? v.toLowerCase() : '')).join(' ');
    if (!hay.trim()) continue;
    for (const { fp, pats } of patSets) {
      if (deniedBy(hay, fp.denyPatterns)) continue;
      if (pats.some((s) => uninstallHit(hay, s))) {
        matchedOut?.add(index);
        found.push({
          agent: fp.name, via: 'uninstall',
          source: `uninstall:${String(row.DisplayName)}${row.InstallLocation ? ` (${String(row.InstallLocation)})` : ''}`,
          badge: fp.badge, label: fp.label,
        });
      }
    }
  }
  return found;
}

/**
 * 通用 Agent 识别（2026-12-13）：只靠注册表卸载项，**不改代码**也能把新装的 Agent 建成卡片。
 *
 * 〔2026-12-13 用户驳回后的第二次修正 —— 这是关键判据〕
 * 第一版只按名字线索（含 assistant / 助手）建卡，结果把 **Logi Download Assistant**（罗技外设下载器）
 * 和 **MiPhoneAssistant 助手**（小米手机助手）建成了「已接入」卡 —— 用户原话「明明不是 agent 的你把他们
 * 显示出来是什么意思」。结论：**名字线索只能当预筛，不能当证据**。
 *
 * 现行规则（能接入/能采集才建卡）：
 *  ① 预筛：未登记指纹命中、非聊天类桌面端、不在 NON_AGENT_NAME_DENY 里、能推出真实安装目录；
 *  ② 证据（二选一，必须真读到结构）：
 *     · MCP 配置面：安装目录里真的存在 `mcpServers` / `mcp_servers` 服务表；
 *     · 会话结构：名字带 Agent 语义时，安装目录或 `%APPDATA%/<名字>` 里真的有 JSONL 的 role+content
 *       行 / Markdown 的 `## User`·`## Assistant` 小节。
 *  ③ 两条证据都没有 → **不成卡**（无接入面也无采集面，建卡只会制造「已接入」假象）。
 */
export const GENERIC_AGENT_HINTS = [
  'agent', 'copilot', 'coder', 'coding', 'mcp', 'llm', 'gpt',
  '智能体', '智能助手',
  // 已知品牌（换版本/换子产品名也能认到；不含通用词 code/cli/desktop）
  'claude', 'codex', 'gemini', 'qwen', 'qoder', 'trae', 'zcode', 'kimi', 'hermes',
  'aider', 'goose', 'droid', 'kiro', 'opencode', 'windsurf', 'codebuddy', 'comate',
  'lingma', 'marscode', 'scnet', 'workbuddy', 'harness', 'cursor', 'amp', 'iflow',
];

/** 明确不是 Agent 的软件（名字里恰好带上面某个词时兜底排除，避免把宿主/运行时当 Agent） */
export const NON_AGENT_NAME_DENY = [
  'microsoft visual c++', 'redistributable', 'runtime', '.net', 'sdk', 'driver',
  'nvidia', 'amd ', 'intel', 'realtek', 'update for', 'security update',
  'office', 'word', 'excel', 'powerpoint', 'adobe', 'chrome', 'edge', 'firefox',
  '7-zip', 'winrar', 'python', 'node.js', 'git for windows',
  '微信', '企业微信', 'qq', '钉钉', '飞书', '腾讯会议', 'zoom', 'teams',
];

/** 名字是否带 Agent 语义（纯函数；大小写不敏感） */
export function looksLikeAgentName(raw: string): boolean {
  const s = String(raw ?? '').trim().toLowerCase();
  if (!s) return false;
  if (NON_AGENT_NAME_DENY.some((d) => s.includes(d))) return false;
  return GENERIC_AGENT_HINTS.some((h) => s.includes(h));
}

/** 从卸载项推导真实存在的安装目录（InstallLocation 优先，其次 DisplayIcon / UninstallString 里的 exe 所在目录） */
export function installDirOfUninstallRow(row: Record<string, unknown>): string | null {
  const loc = typeof row.InstallLocation === 'string' ? row.InstallLocation.trim().replace(/^"|"$/g, '') : '';
  if (loc && existsSync(loc)) return loc.replace(/\\/g, '/');
  const candidates = [row.DisplayIcon, row.UninstallString]
    .filter((v): v is string => typeof v === 'string' && v.trim() !== '');
  for (const raw of candidates) {
    // `C:\Program Files\X\app.exe,0` / `"C:\Program Files\X\uninst.exe" /S`
    const exe = /"?([A-Za-z]:[\\/][^",]+?\.exe)"?/i.exec(raw)?.[1];
    if (!exe) continue;
    const dir = exe.replace(/\\/g, '/').replace(/\/[^/]+$/, '');
    if (dir && existsSync(dir)) return dir;
  }
  return null;
}

/** 通用识别：未被已登记指纹命中的卸载项里，挑出「真的有接入面或采集面」的 Agent。
 *  证据优先用结构（MCP 服务表 / 会话记录），名字只用于决定要不要去看会话文件。
 *  source 里写明证据类型与路径，页面能直接看出这条卡凭什么建。 */
export function genericAgentsFromUninstall(
  rows: Array<Record<string, unknown>>, knownNames: readonly string[] = [], homeDir?: string,
): LocalAgentFound[] {
  const known = new Set(knownNames.map((n) => n.trim().toLowerCase()));
  const seen = new Set<string>();
  const out: LocalAgentFound[] = [];
  const home = homeDir ?? homedir();
  let scanned = 0;
  for (const row of rows) {
    if (scanned >= 80) break;
    const display = typeof row.DisplayName === 'string' ? row.DisplayName.trim() : '';
    if (!display) continue;
    const key = display.toLowerCase();
    if (known.has(key) || seen.has(key)) continue;
    if (isDesktopAppClient(display)) continue;
    // 预筛：明显不是 Agent 的软件不读目录（省 I/O，也避免它们的 md/json 被误读成证据）
    if (NON_AGENT_NAME_DENY.some((d) => key.includes(d))) continue;
    const dir = installDirOfUninstallRow(row);
    if (!dir) continue;
    seen.add(key);
    scanned += 1;
    // 证据①：安装目录里真有 MCP 服务表 → 可接入
    const mcp = sniffMcpConfig([dir]);
    if (mcp) {
      out.push({
        agent: display, via: 'uninstall',
        source: `uninstall:${display} (${dir}) · 证据:MCP 配置面 ${mcp.path}`,
        badge: 'p3', label: '自动识别·P3', installDir: dir,
      });
      continue;
    }
    // 证据②：名字带 Agent 语义 + 真的有会话记录 → 可采集（名字不带语义就不翻它的文件）
    if (!looksLikeAgentName(display)) continue;
    const dirs = [dir, ...genericSessionDirs(display, home)];
    const session = dirs.map((d) => sniffSessionStore(d)).find((h) => h !== null) ?? null;
    if (!session) continue;
    out.push({
      agent: display, via: 'uninstall',
      source: `uninstall:${display} (${dir}) · 证据:会话结构 ${session.dir}（${session.parser}）`,
      badge: 'p3', label: '自动识别·P3', installDir: dir,
    });
  }
  return out;
}

/** PowerShell 一次性 JSON 输出解析：单对象/数组/null 都归一成行数组。
 *  2026-12-12 事故：旧实现按 `null` 切段，把 `"InstallLocation":null` 这类字段切碎 → 永远 0 行。 */
export function parseUninstallOutput(out: string): Array<Record<string, unknown>> {
  const text = out.trim();
  if (!text || text === 'null') return [];
  const parsed = JSON.parse(text) as unknown;
  return (Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' ? [parsed] : [])
    .filter((r): r is Record<string, unknown> => r !== null && typeof r === 'object');
}

/** reg.exe 文本输出解析（纯函数，2026-12-12 新增第二路扫描）：
 *  `reg query <键> /s` 的格式固定——`HKEY_…\…` 开头是键路径，缩进行是 `名称    REG_类型    值`。
 *  值里带空格（如 C:\Program Files\…）整段保留；空串归一成 null，与 PowerShell 路同形。 */
export function parseRegQueryOutput(text: string): Array<Record<string, unknown>> {
  const rows: Array<Record<string, unknown>> = [];
  let cur: Record<string, unknown> | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\s+$/, '');
    if (!line.trim()) continue;
    if (/^HKEY_/i.test(line.trim())) {
      cur = { _key: line.trim() };
      rows.push(cur);
      continue;
    }
    if (!cur) continue;
    const m = /^\s{2,}(\S+)\s+(REG_[A-Z_]+)\s*(.*)$/.exec(line);
    if (!m) continue;
    const [, name, , value] = m;
    cur[name] = value.trim() === '' ? null : value.trim();
  }
  return rows.filter((r) => Object.keys(r).length > 1);
}

/** 同一行是否重复（PowerShell 与 reg.exe 两路会给出同一条卸载项） */
function sameUninstallRow(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const key = (r: Record<string, unknown>) => `${String(r.DisplayName ?? '')}|${String(r.InstallLocation ?? '')}`;
  return key(a) === key(b);
}

/** ④ 注册表卸载项探测（2026-12-12 起 PowerShell + reg.exe 双扫）：
 *  两路各自独立采集、结果按「显示名+安装位置」去重合并——任一路被系统策略/杀软拦掉，
 *  另一路仍能给出安装痕迹（用户实机反馈过「扫不到已装 Agent」，单路上限就是单点故障）。
 *  匹配口径不变：DisplayName/DisplayIcon/InstallLocation/UninstallString 命中 agent 专属词。 */
async function probeUninstall(): Promise<{ found: LocalAgentFound[]; probes: Record<string, string> }> {
  const found: LocalAgentFound[] = [];
  const probes: Record<string, string> = {};
  if (platform() !== 'win32') return { found, probes };
  const psRows: Array<Record<string, unknown>> = [];
  const regRows: Array<Record<string, unknown>> = [];
  const failures: string[] = [];

  // RISK-04：PowerShell 三把键 + reg.exe 三把键共 6 个查询并发跑（上限 4），
  // 旧实现逐条串行 execFileSync，最坏 3×10s + 3×20s 阻塞主进程事件循环。
  const regKeys = UNINSTALL_KEYS.map((k) => k.replace(/^(HKLM|HKCU):\\/, '$1\\'));
  const tasks: Array<{ route: 'ps' | 'reg'; key: string }> = [
    ...UNINSTALL_KEYS.map((key) => ({ route: 'ps' as const, key })),
    ...regKeys.map((key) => ({ route: 'reg' as const, key })),
  ];
  const UNINSTALL_PROBE_CONCURRENCY = 4;
  const outcomes = await mapLimit(tasks, UNINSTALL_PROBE_CONCURRENCY, async (t) => {
    // 路一：PowerShell（每把键单独查、单独解析；多键合并时内层引号会被再解析一层导致 $rows 恒空）
    if (t.route === 'ps') {
      const ps = `@(Get-ItemProperty -Path "${t.key}\\*" -ErrorAction SilentlyContinue`
        + ' | Select-Object DisplayName,DisplayIcon,InstallLocation,UninstallString)'
        + ' | ConvertTo-Json -Compress -Depth 3';
      try {
        const out = (await execFileText('powershell', ['-NoProfile', '-Command', ps], 10000)).trim();
        return {
          route: 'ps' as const,
          rows: out ? parseUninstallOutput(out) : [],
          failure: null as string | null,
        };
      } catch (e) {
        return {
          route: 'ps' as const,
          rows: [] as Array<Record<string, unknown>>,
          failure: `powershell:${String((e as { message?: string }).message ?? e)}`,
        };
      }
    }
    // 路二：reg.exe（同一批键，/s 递归输出；中文控制台先切 UTF-8，否则中文品牌名变乱码）
    try {
      const out = await execFileText('cmd', ['/c', `chcp 65001>nul && reg query "${t.key}" /s`], 20000, {
        maxBuffer: 64 * 1024 * 1024,
      });
      return { route: 'reg' as const, rows: parseRegQueryOutput(out), failure: null as string | null };
    } catch (e) {
      return {
        route: 'reg' as const,
        rows: [] as Array<Record<string, unknown>>,
        failure: `reg:${String((e as { message?: string }).message ?? e)}`,
      };
    }
  });
  for (const o of outcomes) {
    if (o.failure) failures.push(o.failure);
    if (o.route === 'ps') psRows.push(...o.rows);
    else regRows.push(...o.rows);
  }

  const rows: Array<Record<string, unknown>> = [...psRows];
  for (const r of regRows) {
    if (!rows.some((x) => sameUninstallRow(x, r))) rows.push(r);
  }

  found.push(...matchUninstallRows(rows));
  for (const f of found) probes[f.agent] = f.source;
  // 通用识别（2026-12-13）：已登记指纹没认到的卸载项里，再把「像 Agent 且能定位安装目录」的收成卡片。
  // 先算已命中行，避免同一条目既出登记卡又出通用卡（重名会让页面出现两张一样的卡）。
  const matchedRows = new Set<number>();
  matchUninstallRows(rows, matchedRows);
  const genericRows = rows.filter((_, i) => !matchedRows.has(i));
  const generic = genericAgentsFromUninstall(genericRows, found.map((f) => f.agent));
  found.push(...generic);
  for (const f of generic) probes[`generic:${f.agent}`] = f.source;
  probes.uninstall = `卸载项 ${rows.length} 个（PowerShell ${psRows.length} + reg.exe ${regRows.length}，去重后合计；命中 ${found.length} 个，其中自动识别 ${generic.length} 个）`
    + (failures.length ? `；${failures.length} 条查询失败` : '');
  return { found, probes };
}

/** ⑤ 运行中进程探测（禁用：按「以电脑安装痕迹为准」原则，仅进程在跑不算安装——
 *  可能是绿色版/临时目录/远程执行，避免误报；保留函数壳供未来需要参考时启用） */
function probeRunning(): Map<string, string> {
  return new Map();
}

/** 一级名称 → 命中的 agent（纯函数：开始菜单快捷方式名 / 安装目录名共用）。
 *  入参可以是「纯名字」也可以是「完整路径」——匹配只看最后一段，证据原样回传入参（不丢盘符）。
 *  匹配沿用卸载项同一套专属词 + 词边界规则，避免把 "Code"/"Client" 这类通用词当成品牌。 */
export function matchNamesToAgents(entries: string[]): LocalAgentFound[] {
  const found: LocalAgentFound[] = [];
  for (const raw of entries) {
    const entry = raw.trim();
    const base = entry.split(/[\\/]/).filter(Boolean).pop() ?? entry;
    // 中文品牌名两字就有效（'千问'/'豆包'），ASCII 名至少 3 字符
    if (base.length < minKeywordLen(base)) continue;
    const low = base.toLowerCase();
    for (const fp of AGENT_FINGERPRINTS) {
      if (deniedBy(low, fp.denyPatterns)) continue;
      if (uninstallKeywords(fp).some((kw) => uninstallHit(low, kw))) {
        found.push({ agent: fp.name, via: 'app', source: entry, badge: fp.badge, label: fp.label });
      }
    }
  }
  return found;
}

/** 安装根目录候选（Windows）：不写死盘符，C/D/E/F 各盘常见安装位置都看一遍。
 *  用户实机就有装在 D:\Programs 的 Agent —— 只扫 C:\Program Files 必然漏。 */
export function installRoots(): string[] {
  const home = homedir();
  if (platform() !== 'win32') {
    return [join(home, 'Applications'), '/Applications', '/opt', '/usr/local', '/usr/share'];
  }
  const roots = [
    join(home, 'AppData/Local/Programs'),
    join(home, 'AppData/Local'),
    join(home, 'AppData/Roaming'),
  ];
  for (const d of ['C', 'D', 'E', 'F', 'G']) {
    const drive = `${d}:/`;
    if (!existsSync(drive)) continue;
    for (const sub of ['Program Files', 'Program Files (x86)', 'Programs', 'Apps']) {
      roots.push(`${drive}${sub}`);
    }
  }
  return roots;
}

/** ⑥ 开始菜单全量扫描（Windows）：所有快捷方式名按品牌专属词匹配 —— 新装 Agent 建了快捷方式就能认到 */
function probeStartMenuAll(): { found: LocalAgentFound[]; probes: Record<string, string> } {
  const found: LocalAgentFound[] = [];
  const probes: Record<string, string> = {};
  if (platform() !== 'win32') return { found, probes };
  const names: string[] = [];
  for (const dir of START_MENU_DIRS) {
    if (!existsSync(dir)) continue;
    for (const n of listDirNames(dir)) {
      if (/\.(lnk|url)$/i.test(n)) names.push(n.replace(/\.(lnk|url)$/i, ''));
    }
  }
  for (const hit of matchNamesToAgents(names)) {
    found.push({ ...hit, via: 'startmenu', source: `startmenu:${hit.source}` });
  }
  probes.startmenu = `开始菜单快捷方式 ${names.length} 个（已扫描，命中 ${found.length} 个）`;
  return { found, probes };
}

/** 目录名里带这些词的，一律当缓存/更新器/扩展，不参与「安装目录」判定：
 *  `@deepseek-aidsh-desktop-updater`（Electron 自动更新缓存）曾把 deepseek harness 的证据指到 updater；
 *  `CodeBuddyExtension` 是 IDE 扩展缓存，不是 CodeBuddy 桌面端。 */
const JUNK_DIR = /(updater|update|installer|extension|cache|crashpad)/i;

/** ⑦ 安装目录全量扫描：枚举各安装根的一级子目录名（解决“装在 D 盘却只扫 C 盘”的漏报） */
function probeInstallDirs(): { found: LocalAgentFound[]; probes: Record<string, string> } {
  const found: LocalAgentFound[] = [];
  const probes: Record<string, string> = {};
  if (platform() !== 'win32') return { found, probes };
  const dirs: string[] = [];
  for (const root of installRoots()) {
    if (!existsSync(root)) continue;
    for (const n of listDirNames(root)) {
      if (JUNK_DIR.test(n)) continue;
      dirs.push(join(root, n));
    }
  }
  // 入参整条路径：匹配看最后一段，证据保留完整路径（含盘符），不靠名字回查（重名会认错目录）
  let dropped = 0;
  for (const hit of matchNamesToAgents(dirs)) {
    // 目录名像 ≠ 装着：必须目录里真有可执行程序（排除缓存/资源/空目录/卸载残留）
    if (!dirHasExecutable(hit.source)) { dropped += 1; continue; }
    found.push({ ...hit, via: 'app', source: `app:${hit.source}` });
  }
  probes.installdirs = `安装目录 ${dirs.length} 个（已扫描，命中 ${new Set(found.map((f) => f.agent)).size} 个 Agent`
    + (dropped ? `；${dropped} 个同名目录无程序已排除` : '') + '）';
  return { found, probes };
}

/** 列目录文件名（失败 → 空，不阻塞） */
function listDirNames(dir: string): string[] {
  try { return readdirSync(dir); } catch { return []; }
}

/** 卸载器/安装器/更新器自身的 exe 名：它们存在于目录里也不能证明「这个 Agent 装着」 */
const NON_APP_EXE = /^(unins|uninstall|updater|update|setup|install|crashpad|elevate)/i;

/** 目录里是否真有可运行程序（递归 depth 层，排除卸载器/更新器）。
 *  2026-12-12 三次误报（用户实机截图「没装怎么检测到了」）：
 *   · `AppData\Local\CodeBuddyExtension`（只有 Cache/Data/Logs，是扩展缓存）
 *   · `AppData\Local\cn.org.hermesagent.desktop`（0 字节空目录）
 *   · `D:\Programs\CodeBuddy CN\resources`（只有资源目录）
 *  三者的共同点：目录名像，但里面没有任何该品牌的程序。**目录名不是安装证据，目录里真有 exe 才是。**
 *  （卸载残留同理：`ima.copilot\User Data`、`Doubao\User Data` 无 exe，靠注册表卸载项另证。） */
export function dirHasExecutable(dir: string, depth = 3): boolean {
  const names = listDirNames(dir);
  for (const n of names) {
    if (/\.exe$/i.test(n) && !NON_APP_EXE.test(n)) return true;
  }
  if (depth <= 0) return false;
  for (const n of names) {
    const p = join(dir, n);
    try { if (!statSync(p).isDirectory()) continue; } catch { continue; }
    if (dirHasExecutable(p, depth - 1)) return true;
  }
  return false;
}

/** 安装目录候选展开：`Program Files/…` 与 `Programs/…` 不再只认 C 盘（用户实机把 Agent 装在 D:\Programs）。 */
function expandInstallDir(dirRel: string): string[] {
  const home = homedir();
  if (platform() !== 'win32') return [join(home, dirRel)];
  const m = /^(Program Files(?: \(x86\))?|Programs)\/(.+)$/i.exec(dirRel);
  if (!m) return [join(home, dirRel)];
  const out: string[] = [];
  for (const d of ['C', 'D', 'E', 'F', 'G']) {
    const p = `${d}:/${m[1]}/${m[2]}`;
    if (existsSync(p)) out.push(p);
  }
  return out;
}

/** 硬证据（能证明「程序在这台机器上装着」）：CLI 在 PATH / 安装目录里有真 exe / 开始菜单快捷方式 / 注册表卸载项。
 *  `config` 是「用过」而不是「装着」——用户实机 `~/.copilot` 只是 Copilot CLI 的运行日志（程序已不在 PATH），
 *  `AppData\Local\CodeBuddyExtension` 只是扩展缓存，两者都被当成「已安装」出了卡（2026-12-12 用户截图质疑）。
 *  软证据只保留在 probes 里供排查，绝不单独建卡。 */
const HARD_EVIDENCE: ReadonlySet<LocalAgentFound['via']> = new Set(['cli', 'app', 'startmenu', 'uninstall']);

/** 合并各路证据（纯函数，供单测钉住「软证据不得单独成卡」）：
 *  同一 agent 取最强硬证据 cli > app > startmenu > uninstall；只有软证据的 agent 一律不入清单。 */
export function mergeInstallEvidence(lists: LocalAgentFound[][]): LocalAgentFound[] {
  const RANK: Record<LocalAgentFound['via'], number> = { cli: 0, app: 1, startmenu: 2, uninstall: 3, config: 4 };
  const byName = new Map<string, LocalAgentFound>();
  for (const f of lists.flat()) {
    if (!HARD_EVIDENCE.has(f.via)) continue;
    const cur = byName.get(f.agent);
    if (!cur || RANK[f.via] < RANK[cur.via]) byName.set(f.agent, f);
  }
  return [...byName.values()];
}

/** 合并七路安装证据；不再附加进程参考。RISK-04：子进程探测改为异步（不阻塞主进程）。 */
export async function detectLocalAgents(): Promise<{
  found: LocalAgentFound[];
  /** 软证据（配置目录存在 = 「用过」）：不单独建卡，只用于判断「不是卸载残留」 */
  softFound: LocalAgentFound[];
  probes: Record<string, string>;
  err: string | null;
}> {
  // 两条子进程路线并发跑；其余为纯 fs 探测（毫秒级）
  const [cli, uninst] = await Promise.all([probeCli(), probeUninstall()]);
  const app = probeApps();
  const dirs = probeInstallDirs();
  const menu = probeStartMenuAll();
  const cfg = probeConfigs();
  // 进程探测已禁用（probeRunning 恒返回空 Map）：以电脑安装痕迹为准，避免绿色版/临时目录误报
  const running = probeRunning();
  // running 恒为空（进程参考已禁用）：保留循环结构供未来启用
  void running;

  const found = mergeInstallEvidence([
    cli.found, app.found, dirs.found, menu.found, uninst.found, cfg.found,
  ]).sort((a, b) => {
    const ia = AGENT_FINGERPRINTS.findIndex((f) => f.name === a.agent);
    const ib = AGENT_FINGERPRINTS.findIndex((f) => f.name === b.agent);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
  });
  const probes: Record<string, string> = {
    ...cli.probes, ...app.probes, ...dirs.probes, ...menu.probes, ...cfg.probes, ...uninst.probes,
  };
  // 软证据 = 配置目录/会话目录（「用过」而非「装着」）：不建卡，但页面清理卡片时据它避免误删
  // （例如 deepseek harness 只有 ~/.dsh/sessions、WorkBuddy 只有 ~/.workbuddy）。
  const softFound = [...app.found.filter((f) => f.via === 'config'), ...cfg.found];
  return { found, softFound, probes, err: null };
}

/** 兼容旧调用面：CLI-only 探测（保留给仅关心 PATH 的场景） */
export async function detectCliAgents(): Promise<{ found: LocalAgentFound[]; probes: Record<string, string>; err: string | null }> {
  const r = await probeCli();
  return { found: r.found, probes: r.probes, err: null };
}

/** 按 agent 名生成接入配置建议（默认值对齐 19.4/19.5；P2 写入需用户确认） */
export function hostAgentConfig(agentName: string): AgentConfigSuggestion {
  const fp = fpOf(agentName);
  const badge = fp?.badge ?? 'p3';
  const isP0P1 = badge === 'p0' || badge === 'p1';
  return {
    agent: agentName,
    method: isP0P1
      ? (agentName === 'deepseek harness' ? 'MCP + Webhook 直连（自有）' : 'MCP 工具 + 会话日志兜底（第三方）')
      : 'MCP（若支持）+ API 拉取兜底（扩展）',
    chan: { webhook: isP0P1, api: true, recon: '5min' },
    iso: { projShare: true, prefCross: true },
    // 安全兜底（19.9 注）：自动绑定默认只开只读召回；P0/P1 写入放行，P2/P3 须用户确认
    tools: {
      recall: { on: true, topk: 5, scene: 'default', mode: '' },
      write: { on: isP0P1 },
      pref: { on: isP0P1 },
    },
  };
}
