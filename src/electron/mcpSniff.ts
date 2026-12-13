// 通用 MCP 配置嗅探（2026-12-13）：新装 Agent 没有登记配方时，不靠「猜品牌」，
// 只认结构证据——在它的安装目录/用户数据目录里真的读到 `mcpServers` / `mcp_servers`
// 服务表，才生成运行时配方（可一键写入）；读不到就如实降级「需手工」并列出候选文件。
// 纯 node 层（仅 Electron 主进程）；只读文件 + 纯函数，不落盘、不碰令牌。
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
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
    if (!/^mcp_servers\s*:/m.test(text)) return null;
    const keys = [...text.matchAll(/^ {2,4}([A-Za-z0-9_.-]+)\s*:/gm)].map((m) => m[1]);
    return { keys: [...new Set(keys)] };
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

/** 名称 → 稳定的运行时配方 id（同一台机器同一名字永远得到同一个 id，写配置可幂等复现） */
export function autoSpecId(name: string): string {
  const slug = name.trim().toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return `auto:${slug || 'agent'}`;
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
