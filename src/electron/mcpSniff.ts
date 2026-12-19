// 通用 MCP 配置嗅探（2026-12-13）：新装 Agent 没有登记配方时，不靠「猜品牌」，
// 只认结构证据——在它的安装目录/用户数据目录里真的读到 `mcpServers` / `mcp_servers`
// 服务表，才生成运行时配方（可一键写入）；读不到就如实降级「需手工」并列出候选文件。
// 纯 node 层（仅 Electron 主进程）；只读文件 + 纯函数，不落盘、不碰令牌。
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, normalize, resolve } from 'node:path';
import type { McpClientSpec, McpConfigFormat } from '../agentOnboard/mcpClients.ts';

/** 单文件读取上限：超过视为异常（正常客户端配置都在几十 KB 级） */
const MAX_BYTES = 1_000_000;

/** 候选文件名（安装目录/用户目录里客户端自己的 MCP 配置常见命名） */
const CANDIDATE_FILES = [
  'mcp.json', 'mcp_config.json', 'mcp-config.json', 'mcpServers.json',
  'mcp.yaml', 'mcp.yml', 'mcp.toml',
  'settings.json', 'config.json', 'config.yaml', 'config.yml', 'config.toml',
];

/** 候选目录层级：安装目录本身 + 常见子目录 + data 下的一级子目录（Hermes 这类 <安装目录>/data/<home>/config.yaml） */
const SUBDIRS = ['', 'config', 'resources', 'app', 'user', 'settings', 'data'];

export interface McpSniffHit {
  /** 真实配置文件绝对路径 */
  path: string;
  format: McpConfigFormat;
  /** 已存在的服务名（配置里第一条）；没有条目时用默认名 */
  serverKey: string;
  /** 配置里已经登记的服务名（用于向用户说明「写哪一条」） */
  keys: string[];
}

/** 按扩展名判格式（yaml 一律按映射式 mcp_servers 处理；插件式 YAML 无法靠结构通用识别） */
function formatOf(path: string): McpConfigFormat | null {
  if (/\.json$/i.test(path)) return 'json';
  if (/\.toml$/i.test(path)) return 'toml';
  if (/\.ya?ml$/i.test(path)) return 'yaml-map';
  return null;
}

function readSmall(path: string): string | null {
  try {
    if (statSync(path).size > MAX_BYTES) return null;
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

/** 结构判定：文本里真的有 MCP 服务表吗（纯函数，供单测钉住「文件名像不算」） */
export function detectMcpSurface(
  text: string, format: McpConfigFormat,
): { keys: string[] } | null {
  if (format === 'json') {
    let obj: unknown;
    try { obj = JSON.parse(text.replace(/^\uFEFF/, '')); } catch { return null; }
    if (!obj || typeof obj !== 'object') return null;
    const table = (obj as Record<string, unknown>).mcpServers
      ?? (obj as Record<string, unknown>).mcp_servers;
    if (!table || typeof table !== 'object' || Array.isArray(table)) return null;
    return { keys: Object.keys(table as Record<string, unknown>) };
  }
  if (format === 'toml') {
    const keys = [...text.matchAll(/^\s*\[mcp_servers\.([^\]]+)\]/gm)]
      .map((m) => m[1].trim().replace(/^"|"$/g, ''));
    // 没有段但声明了 mcp_servers 表也算「有配置面」
    if (keys.length === 0 && !/^\s*mcp_servers\s*=/m.test(text)) return null;
    return { keys: [...new Set(keys)] };
  }
  if (format === 'yaml-map') {
    // 批次149（BUG-14）：只在 `mcp_servers:` 块内取**直接子键**。
    // 旧实现用 `^ {2,4}(key):` 扫全文——只要 mcp_servers 出现在其它 2–4 空格缩进键之后
    // （如 Hermes 的 model:/providers: 在前），serverKey 就会取到 `model`，一键写入把用户配置写歪。
    const lines = text.split(/\r?\n/);
    const head = lines.findIndex((l) => /^mcp_servers\s*:/.test(l));
    if (head < 0) return null;
    // 先收集块内（缩进 > 0 连续区）的候选行与其缩进
    const block: { key: string; indent: number }[] = [];
    for (let i = head + 1; i < lines.length; i += 1) {
      const line = lines[i];
      if (line.trim() === '' || line.trimStart().startsWith('#')) continue;
      const indent = line.match(/^ */)?.[0].length ?? 0;
      if (indent === 0) break; // 回到顶层 → mcp_servers 块结束
      const m = line.match(/^ *(?:- +)?([A-Za-z0-9_.-]+)\s*:/);
      if (m) block.push({ key: m[1], indent });
    }
    // 直接子键 = 块内**最小**缩进那一层；更深的是服务自己的参数（url/timeout 等），不是服务名
    const direct = block.filter((b) => b.indent > 0);
    if (direct.length === 0) return { keys: [] };
    const minIndent = Math.min(...direct.map((b) => b.indent));
    return { keys: [...new Set(direct.filter((b) => b.indent === minIndent).map((b) => b.key))] };
  }
  return null;
}

/** 候选配置文件路径（只返回真实存在的；顺序 = 优先级） */
export function candidateConfigPaths(dirs: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (p: string) => {
    if (seen.has(p) || !existsSync(p)) return;
    try { if (!statSync(p).isFile()) return; } catch { return; }
    seen.add(p);
    out.push(p);
  };
  for (const base of dirs) {
    if (!base || !existsSync(base)) continue;
    for (const sub of SUBDIRS) {
      const dir = sub ? join(base, sub) : base;
      for (const name of CANDIDATE_FILES) push(join(dir, name));
    }
    // data 下的一级子目录（<安装目录>/data/hermes-home/config.yaml 这类布局）
    const dataDir = join(base, 'data');
    if (existsSync(dataDir)) {
      let children: string[] = [];
      try { children = readdirSync(dataDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { children = []; }
      for (const c of children.slice(0, 12)) {
        for (const name of CANDIDATE_FILES) push(join(dataDir, c, name));
      }
    }
  }
  return out;
}

/** 嗅探一个 Agent 的 MCP 配置面：按候选路径顺序取第一个「结构上真有服务表」的文件 */
export function sniffMcpConfig(dirs: readonly string[]): McpSniffHit | null {
  for (const path of candidateConfigPaths(dirs)) {
    const format = formatOf(path);
    if (!format) continue;
    const text = readSmall(path);
    if (text === null) continue;
    const surface = detectMcpSurface(text, format);
    if (!surface) continue;
    return {
      path,
      format,
      keys: surface.keys,
      serverKey: surface.keys[0] ?? 'MultiAgent Memory',
    };
  }
  return null;
}

/**
 * 名称 → 稳定的运行时配方 id（同一台机器同一名字永远得到同一个 id，写配置可幂等复现）。
 *
 * 批次149（BUG-15）：id 只允许 ASCII。它会被写进客户端配置的 **HTTP 请求头值**
 * `X-Memagent-Client`，而旧实现保留中日韩字符 → `auto:计算服务`：
 * ①多数 HTTP 栈上非 ASCII 头值非法，客户端发请求直接失败（用户看到「配置好了但连不上」）；
 * ②即使发出，服务端 `CLIENT_HEADER_VALUE_RE` 也会拒收 → 身份归并回 UA 链，`auto:` 前缀永不出现在审计里。
 * 纯中文名走不到 ASCII slug，因此用名字的稳定短哈希兜底（显示名仍保留中文，与 id 解耦）。
 */
export function autoSpecId(name: string): string {
  const slug = name.trim().toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  if (slug) return `auto:${slug}`;
  // 无可用的 ASCII 片段（如纯中文名）→ 稳定短哈希：djb2，8 位十六进制
  let h = 5381;
  for (let i = 0; i < name.length; i++) h = (((h << 5) + h) + name.charCodeAt(i)) >>> 0;
  return `auto:agent-${h.toString(16).padStart(8, '0')}`;
}

/** 由嗅探命中生成运行时配方（不落代码表、不进 MCP_CLIENT_SPECS：它是本机事实，不是产品知识） */
export function autoSpecFromHit(name: string, hit: McpSniffHit): McpClientSpec {
  return {
    id: autoSpecId(name) as McpClientSpec['id'],
    name,
    badge: 'p3',
    serverKey: hit.serverKey,
    format: hit.format,
    entryStyle: 'url',
    configPath: hit.path,
    installMarkers: [],
    rulesHint: '工作区 AGENTS.md（自动识别，未登记触发规则）',
    connectHint: `自动识别：配置文件 ${hit.path} 含 MCP 服务表，可一键写入（写前备份、幂等合并）`,
    writable: true,
    note: `自动识别（2026-12-13）：安装目录里读到 MCP 配置面（${hit.path}）`,
  };
}

export interface GenericAgentDirs {
  name: string;
  dirs: string[];
}

/** P3-05（2026-12-18）：渲染层回传的 genericAgents 输入上限（防注入海量路径做 DoS / 系统目录探测） */
const MAX_SNIFF_AGENTS = 40;
const MAX_SNIFF_DIRS_PER_AGENT = 12;
const MAX_SNIFF_DIR_LEN = 1024;

/**
 * 净化渲染层回传的 genericAgents：只保留「本就可疑度低」的路径。
 * dirs 的合法值来自主进程安装痕迹探测（agentDetect），可在任意盘符，不能按固定白名单根限制；
 * 这里改为拒绝「明显不该被当作客户端安装目录」的输入：非字符串/超长/文件系统根/系统目录。
 * 数量上限与 buildAutoMcpSpecs 的 slice(0,40) 对齐，避免上层无限喂数据。
 *
 * 批次149（BUG-13）：判定前必须先 `resolve(normalize(p))` 再比。旧实现直接对原始字符串做正则：
 * `C:\Tools\..\..\..\Windows\System32` 能通过，UNC（`\\server\share`）、`\\?\GLOBALROOT` 也全放行。
 * 而 `name` 字段当时只 trim+截断就进了 `genericUserDirs(a.name)` 的 `join(appData, name)`，
 * 于是该 IPC（只做输入净化、不校验会话角色）可被用来枚举任意路径、甚至把令牌写进嗅探到的文件。
 */
export function sanitizeGenericAgents(input: unknown): GenericAgentDirs[] {
  if (!Array.isArray(input)) return [];
  const isSystemRoot = (raw: string): boolean => {
    // POSIX 绝对路径不能被 Windows 盘符语义改写：在 win32 上 `resolve('/etc')` 会得到 `C:\etc`，
    // 于是 `/etc` 反倒逃过系统目录判定（实测踩到过）。先按原始形态判 POSIX 侧，再走 resolve。
    const rawPosix = raw.replace(/\\/g, '/').toLowerCase();
    if (['/etc', '/proc', '/sys', '/windows'].some((r) => rawPosix === r || rawPosix.startsWith(`${r}/`))) return true;
    if (rawPosix.startsWith('//')) return true; // UNC / 设备路径
    // 先规范化再判定：resolve 会消掉 `..`、「\\?\」与重复分隔符，让绕过写法失效
    let p: string;
    try {
      p = resolve(normalize(raw));
    } catch {
      return true; // 规范化都失败 → 直接拒绝
    }
    const n = p.replace(/\\/g, '/').toLowerCase();
    // UNC / 设备路径（\\server\share、\\?\GLOBALROOT）不是客户端安装目录
    if (n.startsWith('//')) return true;
    // 文件系统根（C:/、/）与 Windows 系统目录：没有任何客户端会把 MCP 配置放这里
    return /^[a-z]:\/?$/.test(n) || n === '/' || n === '' ||
      /^[a-z]:\/(windows|system32|programdata)(\/|$)/.test(n);
  };
  // name 会参与拼路径（genericUserDirs），只允许「名字」字符：不能带任何分隔符或上跳
  const isSafeName = (s: string): boolean =>
    !/[/\\]/.test(s) && !s.includes('..') && /^[\w\u4e00-\u9fa5 ._-]+$/.test(s);
  const out: GenericAgentDirs[] = [];
  for (const a of input.slice(0, MAX_SNIFF_AGENTS)) {
    if (!a || typeof a !== 'object') continue;
    const rec = a as { name?: unknown; dirs?: unknown };
    if (typeof rec.name !== 'string') continue;
    const name = rec.name.trim().slice(0, 80);
    if (!name || !isSafeName(name)) continue;
    if (!Array.isArray(rec.dirs)) continue;
    const dirs = rec.dirs
      .filter((d): d is string => typeof d === 'string' && d.length > 0 && d.length <= MAX_SNIFF_DIR_LEN && !isSystemRoot(d))
      .slice(0, MAX_SNIFF_DIRS_PER_AGENT);
    if (dirs.length === 0) continue;
    out.push({ name, dirs });
  }
  return out;
}

/**
 * 用户目录候选（2026-12-13）：客户端把配置放在 `%APPDATA%\<名字>` / `~/.<slug>` 也是常态，
 * 渲染层拿不到 home，所以在主进程按名字补这几条（不写死盘符，全部由 homedir 推导）。
 */
export function genericUserDirs(name: string, home = homedir()): string[] {
  const raw = name.trim().toLowerCase();
  const slug = raw.replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '');
  const dashed = raw.replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-').replace(/^-+|-+$/g, '');
  const appData = join(home, 'AppData', 'Roaming');
  const local = join(home, 'AppData', 'Local');
  const out = [
    join(appData, name), join(appData, slug), join(appData, dashed),
    join(local, name), join(local, slug),
    join(home, `.${slug}`), join(home, `.${dashed}`),
  ];
  return [...new Set(out)].filter((p) => existsSync(p));
}

/** 批量：给每个候选 Agent 找配置面；命中才生成配方，未命中的只回候选文件清单（UI 如实说「需手工」） */
export function buildAutoMcpSpecs(
  agents: readonly GenericAgentDirs[],
): { specs: McpClientSpec[]; sniffed: Record<string, string>; candidates: Record<string, string[]> } {
  const specs: McpClientSpec[] = [];
  const sniffed: Record<string, string> = {};
  const candidates: Record<string, string[]> = {};
  const used = new Set<string>();
  for (const a of agents.slice(0, 40)) {
    const id = autoSpecId(a.name);
    if (used.has(id)) continue;
    used.add(id);
    const hit = sniffMcpConfig(a.dirs);
    if (hit) {
      specs.push(autoSpecFromHit(a.name, hit));
      sniffed[a.name] = hit.path;
    } else {
      const cands = candidateConfigPaths(a.dirs);
      if (cands.length > 0) candidates[a.name] = cands.slice(0, 6);
    }
  }
  return { specs, sniffed, candidates };
}
