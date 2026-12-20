// 内置采集源目录探测与 Agent 会话归口（批次160 QUAL-07 第二批：从 sessionCollector.ts 抽出，
// 仍由 sessionCollector.ts 原样 re-export；不持有游标、不写库、不访问网络）。
//
// 本模块只做「按各 Agent 真实安装/日志路径推导采集源清单」和「Agent 名归一/能力归口」，
// 扫描与入库管线（scanSessionLogs / createReconciler / applyScanToStore）仍在 sessionCollector.ts。
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { findHermesCnDb, type ParsedMessage, type LineParser, type BlockParser } from './sessionParsers.ts';
import type { SessionAgentCoverage } from './sessionTypes.ts';

export interface SessionLogSource {
  /** 来源标识（source_agent，写进审计 + 记忆 created_by_agent） */
  name: string;
  /** 解析器类型 */
  parser: 'claude-jsonl' | 'workbuddy-md' | 'workbuddy-jsonl' | 'codex-jsonl' | 'scnet-jsonl' | 'zcode-sqlite' | 'hermes-sqlite' | 'jsonl' | 'markdown' | 'dsh-zstd-jsonl' | 'dsh-projcache' | 'webchat-md';
  /** 会话日志目录（缺失 → 诚实 skip）；parser='zcode-sqlite' 时是 SQLite 库文件 */
  dir: string;
  /** SQLite 库路径（仅 parser='zcode-sqlite'；缺省用 dir） */
  dbPath?: string;
  /** 文件名过滤（缺省按 parser 选：jsonl 类 *.jsonl，markdown 类 *.md，dsh-zstd-jsonl 类 *.jsonl.zstd） */
  filePattern?: RegExp;
  /** 递归子目录（Claude projects 下的 jsonl 用） */
  recursive?: boolean;
  /** 最大递归深度（缺省 4，防 node_modules 等深坑） */
  maxDepth?: number;
  /** 自定义行解析器（parser='jsonl' 时可覆盖 claude-jsonl） */
  parseLine?: LineParser;
  /** 自定义块解析器（parser='markdown'/'dsh-projcache' 时可覆盖 workbuddy-md / parseDshProjcache） */
  parseBlock?: BlockParser;
  /** 单文件单次最多采多少条（防巨量灌入，缺省 500） */
  maxMessagesPerFile?: number;
  /** 记忆类别缺省（assistant 日志 → 多为 fact/pitfall） */
  category?: string;
  /**
   * 采集角色白名单（批次35）。**缺省只采 `user`**——助手侧消息是过程旁白/进度自述的主体
   * （本机账本 1642 行实测：噪声全部来自助手消息），质量门拦不住的那部分应该根本不进采集口。
   * 例外：只存在 Agent 自己工作日志的源（workbuddy `##` 分块记忆）， parser 没有角色可分，
   * 显式写 `roles: ['assistant']` 保留采集，旁白交给 L0→L1 质量门拦。
   */
  roles?: Array<ParsedMessage['role']>;
  /**
   * 会话层角色白名单（与 roles 分离）。缺省 user+assistant；`[]` = 该源不产会话。
   * 注意：WorkBuddy 旧 md 是 Agent 工作日志，不是对话，必须显式 `sessionRoles: []`，
   * 否则会被误当成“助手会话”展示（不造假是会话层的硬规则）。
   */
  sessionRoles?: Array<ParsedMessage['role']>;
}

// ─── 内置源目录探测（自动读各 Agent 真实日志位置，不依赖用户配置路径） ─────────

export interface DefaultSourcesOpts {
  /** 用户主目录（缺省 process.env.USERPROFILE / HOME） */
  home?: string;
  /** Windows 漫游 AppData（缺省 process.env.APPDATA）；Trae/Cursor 等 VS Code 系数据在这里 */
  appData?: string;
  /** workbuddy 根目录（缺省 ~/workbuddy） */
  workbuddyRoot?: string;
  /** 需要采集的 agent 名（白名单，缺省全部默认 agent；已检测到的已安装 agent 列表传入后扩展源） */
  agents?: string[];
}

/**
 * 已检测到安装、但没有稳定/可读会话文件的 Agent。
 * 只报告真实存在的路径；路径不存在就不编造“已安装”。
 * 2026-12-06 本机实测：
 *   · Trae CN 的会话库是 `ModularData/ai-agent/database.db`，文件头非 SQLite（加密），不能当明文读；
 *   · Zcode 已由 `readZcodeSessions()` 直读 session/message/part（本机 0 行，如实 idle）；
 *   · Cursor 只有 `~/.cursor/mcp.json`，没有可读会话文件；
 *   · Gemini CLI / Qwen Code 本机未安装（`~/.gemini`、`~/.qwen` 不存在），不硬扫。
 */
export interface UnsupportedSessionSource {
  agent: string;
  path: string;
  reason: string;
}

/** Agent 名归一：接入页展示名与采集源名都按小写、单空格比较（`Claude Code` = `claude-code`）。 */
export function normalizeAgentName(name: string): string {
  return String(name ?? '')
    .trim()
    .toLowerCase()
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ');
}

export function unsupportedAgentSessionSources(o: DefaultSourcesOpts = {}): UnsupportedSessionSource[] {
  const home = o.home ?? process.env.USERPROFILE ?? process.env.HOME ?? '';
  const appData = o.appData ?? process.env.APPDATA
    ?? (process.platform === 'win32' ? join(home, 'AppData', 'Roaming') : '');
  if (!home) return [];
  const out: UnsupportedSessionSource[] = [];
  const seen = new Set<string>();
  const want = o.agents && o.agents.length > 0
    ? new Set(o.agents.map(normalizeAgentName))
    : null;
  const add = (agent: string, path: string, reason: string) => {
    if (want && !want.has(normalizeAgentName(agent))) return;
    if (seen.has(agent) || !path || !existsSync(path)) return;
    seen.add(agent);
    out.push({ agent, path, reason });
  };
  add('Trae Code CN', join(appData, 'Trae CN', 'ModularData', 'ai-agent', 'database.db'),
    '会话库是 SQLCipher 加密数据库（database.db 文件头非 SQLite），需先取到 Trae 进程密钥再解密读取');
  // 2026-12-10 修正：~/.cursor 目录本身不等于「有会话但读不了」——它通常只有 mcp.json。
  // 只有真的存在 state.vscdb 时才归为「暂不支持读取」，否则统一走 no_store（未发现会话）。
  add('Cursor', join(appData, 'Cursor', 'User', 'globalStorage', 'state.vscdb'),
    'VS Code 全局状态库（state.vscdb），本版未适配读取');
  add('Gemini CLI', join(home, '.gemini'),
    '本机未发现会话文件；原 ~/.gemini/sessions 路径不成立，未硬扫');
  add('Qwen Code', join(home, '.qwen'),
    '本机未发现会话文件；原 ~/.qwen/sessions 路径不成立，未硬扫');
  return out;
}

/**
 * 接入页卡片 → 会话采集源的绑定结果。
 * state 只描述“本机真实能力”：source=已注册可扫目录；unsupported=有载体但读不了；no_store=没找到可读会话文件。
 * 接入页新增一个没有登记规则的 Agent 时，仍会返回 no_store（不是从列表里消失）。
 */
export type AgentSessionBindingState = 'source' | 'unsupported' | 'no_store';

export interface AgentSessionBinding {
  agent: string;
  state: AgentSessionBindingState;
  sources: string[];
  paths: string[];
  reason?: string;
}

interface AgentSessionRule {
  /** 聚合到该卡片的采集源名（必须是 defaultAgentSources 可能注册的名字） */
  sources: string[];
  /**
   * 非目录扫描型适配器：载体文件存在 = 主程序内置读取器可采集（解密/直读），
   * 不依赖 defaultAgentSources 的目录注册。用于 Trae CN 这类 SQLCipher 加密库——
   * 它由 trae:import（扫进程密钥 → 解密）读，不是可扫目录，但确实是「已适配」。
   */
  readerPath?: (env: { home: string; appData: string }) => string;
  /** 本机有真实载体但不可读时，用哪个 unsupported 条目的路径/原因 */
  unsupportedAgent?: string;
  /** 连真实载体都没发现时的原因 */
  noStoreReason?: string;
}

/**
 * 接入页 10 个 Agent 的显式绑定表。新增 Agent 不必改这里也能出现在覆盖列表里（no_store），
 * 但要真正采集，必须同时有 defaultAgentSources 的源和这里的 sources 映射。
 */
const AGENT_SESSION_RULES: Record<string, AgentSessionRule> = {
  'claude code': { sources: ['claude-code'] },
  'codex': { sources: ['codex'], unsupportedAgent: 'Codex' },
  'qoder cn': { sources: ['qoder-cn'], unsupportedAgent: 'Qoder CN' },
  'deepseek harness': { sources: ['deepseek-harness'] },
  'workbuddy': { sources: ['workbuddy', 'workbuddy-projects'] },
  'qwen code': { sources: [], unsupportedAgent: 'Qwen Code', noStoreReason: '本机未安装 ~/.qwen（Qwen Code 未安装，或没有可读会话文件）' },
  // 2026-12-10：Trae CN 已有内置解密读取器（trae:import：扫 Trae 进程内存取 SQLCipher 密钥 →
  // 解密 database.db → 读 chat_session/history_v2 → 落库为 source_agent=trae-code-cn）。
  // 所以它不再是「暂不支持读取」：载体在就算已适配，读数从库里聚合。
  'trae code cn': {
    sources: ['trae-code-cn'],
    readerPath: ({ appData }) => join(appData, 'Trae CN', 'ModularData', 'ai-agent', 'database.db'),
    unsupportedAgent: 'Trae Code CN',
    noStoreReason: '本机未发现 Trae CN 会话库',
  },
  'zcode': { sources: ['zcode'], noStoreReason: '本机未发现 ~/.zcode/cli/db/db.sqlite' },
  'cursor': { sources: [], noStoreReason: '未发现 Cursor 会话库（~/.cursor 只有 mcp.json，state.vscdb 不存在）' },
  'scnet 计算服务': { sources: ['scnet'], noStoreReason: '本机未发现 SCNet 会话目录' },
  // 2026-12-13：商店版 Hermes 已适配（state.db 的 sessions/messages 两表）；CN 桌面端的库在安装目录里，
  // 没有稳定可推导路径 → 如实「未发现会话」，不硬扫盘符。
  'hermes agent': { sources: ['hermes-agent'], noStoreReason: '本机未发现 %LOCALAPPDATA%\\hermes\\state.db' },
  'hermes agent cn desktop': {
    sources: ['hermes-agent-cn'],
    noStoreReason: 'Hermes CN 桌面端会话库在 <安装目录>\\data\\hermes-home\\state.db，本机未找到安装目录',
  },
};

/**
 * 按接入页当前卡片名单生成会话适配清单（保持卡片顺序；每张卡都返回一条）。
 * 只统计“目录真实存在”的源：未安装的 Agent 不会因为默认源列表里有名字就假装已适配。
 */
export function agentSessionInventory(agents: readonly string[], o: DefaultSourcesOpts = {}): AgentSessionBinding[] {
  const home = o.home ?? process.env.USERPROFILE ?? process.env.HOME ?? '';
  const appData = o.appData ?? process.env.APPDATA
    ?? (process.platform === 'win32' ? join(home, 'AppData', 'Roaming') : '');
  const registered = new Map(
    defaultAgentSources({ ...o, agents: [...agents] }).map((s) => [s.name, s] as const),
  );
  const unsupported = new Map(
    unsupportedAgentSessionSources({ ...o, agents: [...agents] }).map((u) => [normalizeAgentName(u.agent), u] as const),
  );
  return agents.map((raw) => {
    const key = normalizeAgentName(raw);
    const rule = AGENT_SESSION_RULES[key];
    if (!rule) {
      // 2026-12-13 通用覆盖：未登记适配器的 Agent 若被结构嗅探命中，同样算「已可采集」。
      const source = registered.get(genericSessionSourceName(raw));
      if (source?.dir && existsSync(source.dir)) {
        return { agent: raw, state: 'source', sources: [source.name], paths: [source.dir] };
      }
      return {
        agent: raw,
        state: 'no_store',
        sources: [],
        paths: [],
        reason: '该 Agent 尚未登记会话适配器，且本机未嗅探到结构可识别的会话文件（JSONL/Markdown）',
      };
    }
    const live = rule.sources.filter((name) => {
      const src = registered.get(name);
      return !!src && !!src.dir && existsSync(src.dir);
    });
    if (live.length > 0) {
      return {
        agent: raw,
        state: 'source',
        sources: live,
        paths: live.map((name) => registered.get(name)!.dir),
      };
    }
    // 读取器型适配器：载体文件在 = 有内置读取器（如 Trae 的 SQLCipher 解密），不是可扫目录。
    const readerPath = rule.readerPath ? rule.readerPath({ home, appData }) : '';
    if (readerPath && existsSync(readerPath)) {
      return {
        agent: raw,
        state: 'source',
        sources: [...rule.sources],
        paths: [readerPath],
      };
    }
    const blocked = unsupported.get(normalizeAgentName(rule.unsupportedAgent ?? raw));
    if (blocked) {
      return {
        agent: raw,
        state: 'unsupported',
        sources: [],
        paths: [blocked.path],
        reason: blocked.reason,
      };
    }
    return {
      agent: raw,
      state: 'no_store',
      sources: [],
      paths: [],
      reason: !home
        ? '无法确定用户主目录，未探测会话文件'
        : rule.noStoreReason ?? '本机未发现该 Agent 的可读会话文件',
    };
  });
}

/**
 * 把存储层按 source_agent 的读数聚合到接入页卡片（WorkBuddy 两个源相加）。
 * 只返回传入的卡片绑定，保证列表长度 = 接入页当前卡片数；webchat-export 等非卡片源
 * 仍计入全局 health，但不混进 Agent 覆盖列表。
 */
export function buildAgentCoverage(
  bindings: readonly AgentSessionBinding[],
  rows: ReadonlyArray<{ agent: string; sessions: number; turns: number; last_activity_at?: number }>,
): SessionAgentCoverage[] {
  const bySource = new Map(rows.map((r) => [r.agent, r] as const));
  return bindings.map((binding) => {
    let sessions = 0;
    let turns = 0;
    let last: number | undefined;
    for (const name of binding.sources) {
      const row = bySource.get(name);
      if (!row) continue;
      sessions += row.sessions;
      turns += row.turns;
      if (row.last_activity_at !== undefined) {
        last = last === undefined ? row.last_activity_at : Math.max(last, row.last_activity_at);
      }
    }
    const state = binding.state === 'source'
      ? (sessions > 0 ? 'collecting' : 'idle')
      : binding.state;
    return {
      agent: binding.agent,
      sessions,
      turns,
      ...(last !== undefined ? { last_activity_at: last } : {}),
      ...(binding.paths.length > 0 ? { source_path: binding.paths[0] } : {}),
      enabled: binding.state === 'source',
      state,
      ...(binding.reason ? { reason: binding.reason } : {}),
      ...(binding.sources.length > 0 ? { sources: [...binding.sources] } : {}),
    };
  });
}

import { genericSessionDirs, genericSessionSourceName, sniffSessionStore } from './sessionSniff.ts';

// 通用会话库结构嗅探的具体判据住在 sessionSniff.ts（electron/agentDetect 建卡时用同一份，
// 避免「建卡」与「能采集」两套口径）；这里只做转发，保持既有导出名不变。
export { genericSessionDirs, genericSessionSourceName, sniffSessionStore };

/**
 * 自动探测本机各 Agent 的真实会话日志位置（不造假：只返回确实存在的目录）。
 *  - Claude Code：home 下 .claude/projects（递归 *.jsonl）
 *  - workbuddy（旧）：workbuddy 根下各项目 .workbuddy/memory（*.md）
 *  - workbuddy-projects（P0 止血）：home 下 .workbuddy/projects（递归 *.jsonl，新版会话正文）
 *  - 扩展 agent（Qoder CN / Trae Code CN / Zcode / Cursor / Gemini / Qwen 等）：
 *    按 agent 名映射到常见会话/记忆目录（*.jsonl 或 *.md），目录不存在则 skip。
 * 不存在的目录不会进列表（由 scanSessionLogs 诚实 skip 兜底）。
 */
export function defaultAgentSources(o: DefaultSourcesOpts = {}): SessionLogSource[] {
  const home = o.home ?? process.env.USERPROFILE ?? process.env.HOME ?? '';
  const out: SessionLogSource[] = [];
  if (!home) return out;
  // Claude Code
  out.push({
    name: 'claude-code',
    parser: 'claude-jsonl',
    dir: join(home, '.claude', 'projects'),
    recursive: true,
    maxDepth: 4,
    category: 'context',
  });
  // workbuddy（自有 P0）
  // 批次35 角色例外：它是 Agent 自己写的工作日志（`##` 分块），源里根本没有用户消息流——
  // 按缺省口径（只采 user）会把这个源整体清零。保留采集，旁白交给 L0→L1 质量门拦。
  const wbRoot = o.workbuddyRoot ?? join(home, 'workbuddy');
  out.push({
    name: 'workbuddy',
    parser: 'workbuddy-md',
    dir: wbRoot,
    recursive: true,
    maxDepth: 4,
    category: 'fact',
    filePattern: /\.md$/,
    roles: ['assistant'],
    // 这是 Agent 工作日志，不是对话：会话层显式关闭，避免被 UI 误展示成“助手会话”。
    sessionRoles: [],
  });
  // WorkBuddy 新版会话日志（P0 止血，2026-11-12）：客户端 11-06 起把会话正文迁到
  // ~/.workbuddy/projects/**/*.jsonl，旧 md 源随之停产 → 11-06~11-10 连续 5 天 0 入库。
  // 源名必须独立（workbuddy-projects）：游标键是 `${name}:${rel}`，与旧 workbuddy md 源
  // 同名会串游标。不声明 roles → 走批次35 缺省「只采 user」，宿主注入由 parser 剥除。
  out.push({
    name: 'workbuddy-projects',
    parser: 'workbuddy-jsonl',
    dir: join(home, '.workbuddy', 'projects'),
    recursive: true,
    maxDepth: 4,
    category: 'context',
    filePattern: /\.jsonl$/,
  });
  // DSH（自有 P0，DeepSeek Harness）：完整会话正文落盘在 session_projcache（turnOutline 逐 turn 的 prompt/response 全文）
  // 注：~/.dsh/sessions/**/session.v4.jsonl.zstd 只有 1 行会话壳元数据（无对话正文），不作为采集源
  out.push({
    name: 'deepseek-harness',
    parser: 'dsh-projcache',
    dir: join(home, '.dsh', 'storages', 'session_projcache', 'sessions'),
    recursive: false,
    maxDepth: 1,
    category: 'context',
    filePattern: /^session-.*\.json$/,
  });
  // 扩展 agent 会话/记忆目录映射（按 agent 名 → 常见路径；目录不存在由 scan 诚实 skip）
  const agentSourceMap: Record<string, { parser: SessionLogSource['parser']; dir: string; category: string; filePattern?: RegExp; name?: string }> = {
    // 2026-12-06 本机只读实测：Qoder CN 的会话在 .qoder-cn/projects/**/*.jsonl，
    // 行结构与 Claude Code 同构（type:user/assistant + message.content[].text）。
    'Qoder CN': { parser: 'claude-jsonl', dir: join(home, '.qoder-cn', 'projects'), category: 'context', filePattern: /\.jsonl$/ },
    // Codex CLI：~/.codex/sessions/rollout-*.jsonl，response_item.payload.role/content。
    'Codex': { parser: 'codex-jsonl', dir: join(home, '.codex', 'sessions'), category: 'context', filePattern: /\.jsonl$/ },
    // SCNet 计算服务：pi-coding-agent v3 会话文件（session 头行 + message 行），
    // 目录在客户端私有根 ~/.sclaw/agent/projects；只读扫描，不碰同根凭据。
    'SCNet 计算服务': { parser: 'scnet-jsonl', name: 'scnet', dir: join(home, '.sclaw', 'agent', 'projects'), category: 'context', filePattern: /\.jsonl$/ },
    // Zcode：session/message/part 三表 SQLite；只读打开，正文在 part.data.text。
    'Zcode': { parser: 'zcode-sqlite', dir: join(home, '.zcode', 'cli', 'db', 'db.sqlite'), category: 'context' },
    // 2026-12-13：商店版 Hermes Agent 的会话库（SQLite，sessions + messages 两表）
    'Hermes Agent': { parser: 'hermes-sqlite', name: 'hermes-agent', dir: join(home, 'AppData', 'Local', 'hermes', 'state.db'), category: 'context' },
    // 2026-12-06 实测：Trae CN / Cursor / Gemini CLI / Qwen Code 都没有可读会话文件。
    // 原映射的 `~/.trae/sessions`、`~/.cursor/sessions`、`~/.gemini/sessions`、`~/.qwen/sessions`
    // 全部不存在；Trae 的真实会话库是加密 SQLite，Cursor 只有 mcp.json。Zcode 已改为 SQLite 直读，
    // SCNet 已改为 JSONL 直读；其余仍未登记为扫描源，由 unsupportedAgentSessionSources() 如实列出。
  };
  // 2026-12-13：CN 桌面端库在安装目录里，逐盘找到才注册（找不到就保持「未发现会话」，不硬造路径）。
  const cnHermesDb = process.platform === 'win32' ? findHermesCnDb(home) : null;
  if (cnHermesDb) {
    agentSourceMap['Hermes Agent CN Desktop'] = {
      parser: 'hermes-sqlite', name: 'hermes-agent-cn', dir: cnHermesDb, category: 'context',
    };
  }
  // 按白名单扩展（缺省：全部映射都进；传入 agents 白名单则只进白名单 + 默认 claude/workbuddy）
  const wantAll = !o.agents || o.agents.length === 0;
  for (const [name, spec] of Object.entries(agentSourceMap)) {
    if (!wantAll && !o.agents!.includes(name)) continue;
    if (!existsSync(spec.dir)) continue; // 目录不存在就不注册：不把“未安装”伪装成“无匹配文件”
    out.push({
      name: spec.name ?? name.toLowerCase().replace(/\s+/g, '-'),
      parser: spec.parser,
      dir: spec.dir,
      recursive: true,
      maxDepth: 4,
      category: spec.category,
      ...(spec.filePattern ? { filePattern: spec.filePattern } : {}),
    });
  }
  // 通用会话库嗅探（2026-12-13）：白名单里有、但没登记映射的 Agent，
  // 按名字推导候选目录并做**结构**识别（JSONL/Markdown）。命中才注册采集源；
  // 未命中不注册 —— 由 agentSessionInventory 如实报「未嗅探到会话文件」。
  if (o.agents && o.agents.length > 0) {
    const mapped = new Set(Object.keys(agentSourceMap).map((n) => n.trim().toLowerCase()));
    const taken = new Set(out.map((s) => s.name));
    for (const name of o.agents) {
      const key = name.trim().toLowerCase();
      if (!key || mapped.has(key)) continue;
      const sourceName = genericSessionSourceName(name);
      if (taken.has(sourceName)) continue;
      for (const dir of genericSessionDirs(name, home)) {
        const hit = sniffSessionStore(dir);
        if (!hit) continue;
        taken.add(sourceName);
        out.push({
          name: sourceName,
          parser: hit.parser,
          dir: hit.dir,
          recursive: true,
          maxDepth: 3,
          category: 'context',
          filePattern: hit.parser === 'jsonl' ? /\.jsonl$/ : /\.md$/,
        });
        break;
      }
    }
  }
  return out;
}

/**
 * 从导出文件的相对路径取站点目录名（插件写的是 `<下载目录>/chat-exports/<站点>/<时间戳>.md`）。
 * 不在站点子目录下（用户自己丢在根目录的 md）→ 返回 null，绝不瞎猜站点。
 */
export function webchatSiteOf(rel: string): string | null {
  const parts = String(rel ?? '').split(/[\\/]+/).filter(Boolean);
  if (parts.length < 2) return null;
  const site = parts[0].trim().toLowerCase();
  return /^[a-z0-9_-]{1,40}$/.test(site) ? site : null;
}

/**
 * 采集项的来源标识：网页导出按站点细分（`webchat-export:deepseek`），其余源原样。
 * 目的：入库后能直接看出这条对话是 DeepSeek / 豆包 / 千问 哪家导出的
 * （导出 Markdown 里那行「站点：」在解析时被当元信息剥离了，不靠它）。
 */
export function agentFor(src: Pick<SessionLogSource, 'name' | 'parser'>, rel: string): string {
  if (src.parser !== 'webchat-md') return src.name;
  const site = webchatSiteOf(rel);
  return site ? `${src.name}:${site}` : src.name;
}

/**
 * 网页版对话导出采集源（专用 chat-exports 目录）。
 * 完整对话：roles 显式 ['user','assistant']（覆盖缺省「只采 user」）；
 * 递归扫子目录（按平台/账号分目录导出的插件常见）；目录不存在由 scan 诚实 skip。
 */
export function webchatExportSource(dir: string): SessionLogSource {
  return {
    name: 'webchat-export',
    parser: 'webchat-md',
    dir,
    recursive: true,
    maxDepth: 4,
    category: 'context',
    filePattern: /\.md$/,
    roles: ['user', 'assistant'],
  };
}
