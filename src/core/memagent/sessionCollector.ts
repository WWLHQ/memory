// 自有 Agent 会话自动采集器（§5.1 双链路补偿 · P0 自有形态，可调周期对账，预设 5min）
//
// 设计原则（诚实、不造假）：
//   · 只读"确实存在"的会话日志（目录/文件缺失 → 诚实 skip + 原因，绝不造假数据）
//   · 角色白名单（批次35）：源缺省**只采 user**——助手消息是「我先看一下…/让我检查…」这类过程旁白
//     的主体（本机账本 1642 行实测：入库噪声全部来自助手消息）。只有 Agent 工作日志的源
//     （workbuddy `##` 分块）显式写 roles:['assistant'] 保留采集，旁白交给 L0→L1 质量门拦。
//   · 增量：per-file 游标 {offset, contentSha}，只读 offset 之后的新内容；文件被截断/重写 → 重置全量
//   · 幂等：每条消息 SHA-256(content + source + seq) 去重（§5.4），跨周期不重复入库
//   · 入库：新消息 → 调用方注入的 write（coreWrite，L0 AES-256-GCM → L1–L6 阶梯）
//   · 周期：createReconciler(intervalMs) 驱动；预设 5min（300000ms，§5.1 短周期对账）
//   · 游标持久化：saveCursor/loadCursor（主进程落 userData），重启断点续采
//
// 内置解析器（pluggable，按 source.parser 路由）：
//   · claude          ：~/.claude/projects/*/*.jsonl（message.content 为字符串或 [{type:text|tool_result}]）
//   · workbuddy       ：~/workbuddy/*/.workbuddy/memory/*.md（UTF-8 Markdown，## 分块 + 列表项）
//   · workbuddy-jsonl ：~/.workbuddy/projects/**/*.jsonl（P0 止血，顶层 role/content，见下方解析器注释）
//   · scnet-jsonl     ：~/.sclaw/agent/projects/**/sessions/*.jsonl（pi-coding-agent v3 会话；message.content[].text）
//   · zcode-sqlite    ：~/.zcode/cli/db/db.sqlite（session/message/part 三表，正文在 part.data）
// 其它 Agent 可实现 parseLine/parseMarkdown 注入。
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { stat, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { zstdDecompressSync } from 'node:zlib';
import { isL0LockedError } from './errors.ts';
import { EXACT_DEDUP_MIN_KEY, normalizeExactKey } from './dedup.ts';
import { PLUGIN_INJECTION_MARKER } from './recallPrelude.ts';
import {
  normalizeSessionTitle,
  type SessionAgentCoverage,
  type SessionSourceScanStat,
  type SessionTurnInput,
  type SessionVisibility,
} from './sessionTypes.ts';

/** 让出事件循环（避免大文件批量处理时阻塞 Electron 主进程 → 窗口"未响应"） */
const yieldToEventLoop = (): Promise<void> => new Promise((res) => setImmediate(res));

// ─── 解析器抽象 ────────────────────────────────────────────────────────────────

export interface ParsedMessage {
  role: 'user' | 'assistant';
  content: string;
  ts?: number;
  session_id?: string;
  /** 源内唯一序（用于幂等键；缺省用全局 seq） */
  seq?: number;
}

export type LineParser = (line: string) => ParsedMessage[] | ParsedMessage | null;

/** 整块（Markdown）解析器（workbuddy 等）：全文 → 消息列表 */
export type BlockParser = (text: string, sourceName: string) => ParsedMessage[];

// ─── REQ-013 / C4 防御性：剥离插件回灌注入 ─────────────────────────────────────
// 若未来开启「自动把记忆注入 agent 会话」(plugin 回灌)，被注入内容会进入 agent 会话日志，
// 被本采集器重新采集 → 回灌循环。采集口剥离 <memory-context> 块与本插件注入标记行（对照 dsh-hindsight §2 防回灌三处切断）。
// 当前未开启自动回灌，属买保险；纯函数供单测，不依赖 Node。
const MEMORY_CONTEXT_RE = /<memory-context>[\s\S]*?<\/memory-context>/gi;

/** 剥离一段文本里的「插件自动注入」残留：<memory-context> 块 + 注入标记行。 */
export function stripPluginInjection(text: string): string {
  if (!text) return text;
  const noBlock = text.replace(MEMORY_CONTEXT_RE, '');
  return noBlock.split('\n').filter((l) => !l.includes(PLUGIN_INJECTION_MARKER)).join('\n');
}

/** 判断一段文本是否包含「插件自动注入」残留（供采集口快速判毒）。 */
export function isPluginInjected(text: string): boolean {
  return /<memory-context>/i.test(text) || text.includes(PLUGIN_INJECTION_MARKER);
}

// ─── Claude Code JSONL 解析器 ─────────────────────────────────────────────────

/**
 * Claude Code 会话日志（JSONL）：
 *   · type:"user" 且 message.content 为字符串 → 用户输入
 *   · type:"assistant" 且 message.content 含 {type:"text"} 块 → 助手正文
 *   · tool_result / thinking / queue-operation / attachment → 不采（非对话正文）
 *   · isMeta:true（斜杠命令回显、系统注入的提醒）→ 不采（批次35：那不是用户说的话）
 * 容错：坏行/半行跳过；content 数组里只取 text 块并拼接。
 * 注：本解析器两种角色都解析出来，角色白名单在 scanSessionLogs 按 source.roles 过滤（采集口收口）。
 */
export function parseClaudeJsonl(line: string): ParsedMessage[] | null {
  const t = line.trim();
  if (!t) return null;
  let o: Record<string, unknown>;
  try { o = JSON.parse(t); } catch { return null; }
  if (o.type !== 'user' && o.type !== 'assistant') return null;
  if (o.isMeta === true) return null;
  const msg = o.message as { role?: string; content?: unknown } | undefined;
  if (!msg) return null;
  const sid = typeof o.sessionId === 'string' ? o.sessionId : undefined;
  const ts = typeof o.timestamp === 'string' ? Date.parse(o.timestamp) || undefined : undefined;
  const apiBlockIndex: unknown = o.apiBlockIndex;
  const seq = typeof apiBlockIndex === 'number' ? apiBlockIndex : undefined;

  let text: string;
  const c = msg.content;
  if (typeof c === 'string') {
    text = c;
  } else if (Array.isArray(c)) {
    // 只取 type:"text" 块的 text；tool_result/thinking 不采
    const parts = c
      .map((b) => (b && typeof b === 'object' && (b as { type?: string; text?: unknown }).type === 'text'
        ? String((b as { text?: unknown }).text ?? '')
        : ''))
      .filter(Boolean);
    text = parts.join('\n');
  } else {
    return null;
  }
  if (text.trim() === '') return null;
  const role: 'user' | 'assistant' = o.type === 'user' ? 'user' : 'assistant';
  return [{ role, content: text, ts, session_id: sid, seq }];
}

// ─── Codex CLI 会话 JSONL 解析器 ──────────────────────────────────────────────
//
// 本机实测（~/.codex/sessions/rollout-*.jsonl，2026-12-06 只读看结构，不采正文）：
//   {"timestamp":"ISO","ordinal":N,"type":"session_meta","payload":{"id":"<uuid>",...}}
//   {"timestamp":"ISO","ordinal":N,"type":"response_item","payload":{"type":"message",
//      "role":"user"|"assistant"|"developer","content":[{"type":"input_text"|"output_text","text":"…"}]}}
//   event_msg / turn_context / world_state / … → 不采（工具事件、上下文快照，不是对话正文）
// developer 是宿主注入的系统/开发者指令，必须拒采；assistant 的 output_text 才是回答。
// 时间戳是 ISO 字符串；坏行/半行跳过。
export function parseCodexJsonl(line: string): ParsedMessage[] | null {
  const t = line.trim();
  if (!t) return null;
  let o: Record<string, unknown>;
  try { o = JSON.parse(t) as Record<string, unknown>; } catch { return null; }
  if (o.type !== 'response_item') return null;
  const p = o.payload as Record<string, unknown> | undefined;
  if (!p || p.type !== 'message') return null;
  const role = p.role;
  if (role !== 'user' && role !== 'assistant') return null;
  const c = p.content;
  if (!Array.isArray(c)) return null;
  const parts: string[] = [];
  for (const b of c) {
    if (!b || typeof b !== 'object') continue;
    const blk = b as { type?: unknown; text?: unknown };
    if (typeof blk.text !== 'string') continue;
    // input_text / output_text / text 都算正文；图片/工具引用没有 text，自然跳过
    if (blk.type === 'input_image' || blk.type === 'image_blob_ref') continue;
    parts.push(blk.text);
  }
  const text = parts.join('\n').replace(/<environment_context\b[^>]*>[\s\S]*?<\/environment_context>/gi, '').trim();
  if (text === '') return null;
  const ts = typeof o.timestamp === 'string' ? Date.parse(o.timestamp) || undefined : undefined;
  const seq = typeof o.ordinal === 'number' && Number.isFinite(o.ordinal) ? o.ordinal : undefined;
  const sid = typeof p.session_id === 'string' ? p.session_id : undefined;
  return [{ role, content: text, ts, session_id: sid, seq }];
}

// ─── SCNet（pi-coding-agent）会话 JSONL 解析器 ─────────────────────────────────
//
// 2026-12-07 从 SCNet 客户端 bundle 的 SessionManager 实现核对到真实结构：
//   {"type":"session","version":3,"id":"<uuid>","timestamp":"ISO","cwd":"…"}   ← 头行，不采
//   {"type":"message","id":"…","parentId":"…","timestamp":"ISO",
//    "message":{"role":"user"|"assistant","content":[{"type":"text","text":"…"},
//              {"type":"toolCall",…}],"timestamp":<epoch ms>}}                  ← 对话正文
//   toolResult / bashExecution / custom / usage / model_change / session_info → 不采
// 只取 content 里的 text 块；工具调用、推理块与工具结果都不是用户/助手说的话。
// 坏行/半行跳过；session 头行由解析器返回 null，不伪造消息。
export function parseScnetJsonl(line: string): ParsedMessage[] | null {
  const t = line.trim();
  if (!t) return null;
  let o: Record<string, unknown>;
  try { o = JSON.parse(t) as Record<string, unknown>; } catch { return null; }
  if (o.type !== 'message') return null;
  const msg = o.message as Record<string, unknown> | undefined;
  if (!msg || typeof msg !== 'object') return null;
  const role = msg.role;
  if (role !== 'user' && role !== 'assistant') return null;
  const c = msg.content;
  let text = '';
  if (typeof c === 'string') {
    text = c;
  } else if (Array.isArray(c)) {
    text = c
      .map((b) => {
        if (!b || typeof b !== 'object') return '';
        const blk = b as { type?: unknown; text?: unknown };
        return blk.type === 'text' && typeof blk.text === 'string' ? blk.text : '';
      })
      .filter(Boolean)
      .join('\n');
  } else {
    return null;
  }
  if (text.trim() === '') return null;
  const msgTs = typeof msg.timestamp === 'number' && Number.isFinite(msg.timestamp) ? msg.timestamp : undefined;
  const lineTs = typeof o.timestamp === 'string' ? Date.parse(o.timestamp) || undefined : undefined;
  return [{ role, content: text, ts: msgTs ?? lineTs }];
}

// ─── Zcode SQLite 读取器（session/message/part） ────────────────────────────────
//
// 2026-12-07 只读核对本机 ~/.zcode/cli/db/db.sqlite 的真实 schema（当前 0 行）：
//   session(id, title, project_id, directory, time_created, time_updated, time_archived, …)
//   message(id, session_id, time_created, time_updated, data JSON, sequence)
//   part(id, message_id, session_id, time_created, time_updated, data JSON, sequence)
// OpenCode 同源 schema：message.data 有 role，正文在 part.data.type='text' 的 text 字段；
// reasoning / tool / step-* / file / patch 都不是对话正文，必须跳过。
// 这里用 node:sqlite 动态导入：sessionCollector 还在浏览器类型链路里被引用，顶层静态导入会把
// node:sqlite 带进渲染层构建。只在真正扫描桌面端时加载。
export interface ZcodeSession {
  session_id: string;
  title?: string;
  messages: ParsedMessage[];
}

function zcodeTextOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((b) => {
        if (!b || typeof b !== 'object') return '';
        const blk = b as { type?: unknown; text?: unknown };
        return typeof blk.text === 'string' && (blk.type === 'text' || blk.type === undefined) ? blk.text : '';
      })
      .filter(Boolean)
      .join('\n');
  }
  return '';
}

// 2026-12-13：Hermes Agent（商店 MSIX 版）的会话库 `%LOCALAPPDATA%\hermes\state.db` 是普通 SQLite，
// 结构比 Zcode 简单：`sessions(id, title, started_at, last_activity_at, hidden)` +
// `messages(session_id, role, content, timestamp, active, compacted, tool_name)`，正文就在 content。
// 只读、只取本机最近 50 个会话、跳过隐藏/压缩副本消息；没有行就如实 0 轮，不伪造。
export async function readHermesSessions(dbPath: string): Promise<ZcodeSession[]> {
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const sessions = db.prepare(
      'SELECT id, title FROM sessions WHERE COALESCE(hidden,0)=0 '
      + 'ORDER BY COALESCE(last_activity_at, started_at, 0) DESC LIMIT 50',
    ).all() as Array<{ id?: unknown; title?: unknown }>;
    const msgStmt = db.prepare(
      'SELECT role, content, timestamp FROM messages '
      + 'WHERE session_id = ? AND COALESCE(active,1)=1 AND COALESCE(compacted,0)=0 '
      + 'ORDER BY timestamp, id LIMIT 500',
    );
    const out: ZcodeSession[] = [];
    for (const s of sessions) {
      const sid = typeof s.id === 'string' ? s.id : String(s.id ?? '');
      if (!sid) continue;
      const rows = msgStmt.all(sid) as Array<{ role?: unknown; content?: unknown; timestamp?: unknown }>;
      const messages: ParsedMessage[] = [];
      for (const r of rows) {
        const role = typeof r.role === 'string' ? r.role : '';
        const content = zcodeTextOf(r.content);
        if ((role !== 'user' && role !== 'assistant') || !content.trim()) continue;
        messages.push({ role, content, seq: messages.length });
      }
      if (messages.length === 0) continue;
      out.push({
        session_id: sid,
        ...(typeof s.title === 'string' && s.title ? { title: s.title } : {}),
        messages,
      });
    }
    return out;
  } finally {
    db.close();
  }
}

/** CN 桌面端的 HERMES_HOME 在安装目录里（不写死盘符）：逐盘 + 常见安装根找一次，找不到返回 null。 */
function findHermesCnDb(home: string): string | null {
  const tail = 'Hermes Agent CN Desktop\\data\\hermes-home\\state.db';
  const cands = [
    join(home, 'AppData', 'Local', 'Programs', tail),
    join(home, 'Programs', tail),
    ...['C', 'D', 'E', 'F', 'G'].flatMap((d) => [
      `${d}:\\Programs\\${tail}`,
      `${d}:\\Program Files\\${tail}`,
      `${d}:\\Program Files (x86)\\${tail}`,
    ]),
  ];
  return cands.find((p) => existsSync(p)) ?? null;
}

export async function readZcodeSessions(dbPath: string): Promise<ZcodeSession[]> {
  // 用 getBuiltinModule 而不是 import('node:sqlite')：Node 22 的 builtinModules 尚未登记 sqlite，
  // Vite 会把动态 import 当第三方包解析并在 CI 里报「Cannot bundle Node.js built-in」。
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const sessions = db.prepare(
      'SELECT id, title, time_created, time_updated FROM session WHERE time_archived IS NULL ORDER BY time_updated, id',
    ).all() as Array<{ id?: unknown; title?: unknown; time_created?: unknown; time_updated?: unknown }>;
    const messageStmt = db.prepare(
      'SELECT rowid, id, session_id, sequence, time_created, data FROM message WHERE session_id = ? ORDER BY sequence, rowid',
    );
    const partStmt = db.prepare(
      'SELECT rowid, id, message_id, sequence, time_created, data FROM part WHERE session_id = ? ORDER BY sequence, rowid',
    );
    const out: ZcodeSession[] = [];
    for (const s of sessions) {
      const sid = typeof s.id === 'string' ? s.id : String(s.id ?? '');
      if (!sid) continue;
      const rows = messageStmt.all(sid) as Array<{
        rowid?: unknown; id?: unknown; sequence?: unknown; time_created?: unknown; data?: unknown;
      }>;
      const parts = partStmt.all(sid) as Array<{
        rowid?: unknown; message_id?: unknown; sequence?: unknown; time_created?: unknown; data?: unknown;
      }>;
      const partsByMessage = new Map<string, Array<{ seq: number; data: unknown }>>();
      for (const p of parts) {
        const mid = typeof p.message_id === 'string' ? p.message_id : String(p.message_id ?? '');
        if (!mid) continue;
        let data: unknown = p.data;
        if (typeof data === 'string') {
          try { data = JSON.parse(data); } catch { continue; }
        }
        const seq = typeof p.sequence === 'number' && Number.isFinite(p.sequence)
          ? p.sequence
          : (typeof p.rowid === 'number' ? p.rowid : 0);
        const list = partsByMessage.get(mid) ?? [];
        list.push({ seq, data });
        partsByMessage.set(mid, list);
      }
      const messages: ParsedMessage[] = [];
      for (const row of rows) {
        let data: unknown = row.data;
        if (typeof data === 'string') {
          try { data = JSON.parse(data); } catch { continue; }
        }
        if (!data || typeof data !== 'object') continue;
        const d = data as Record<string, unknown>;
        const nested = d.message as Record<string, unknown> | undefined;
        const role = d.role ?? nested?.role;
        if (role !== 'user' && role !== 'assistant') continue;
        const mid = typeof row.id === 'string' ? row.id : String(row.id ?? '');
        const textParts = partsByMessage.get(mid) ?? [];
        const texts = [...textParts]
          .sort((a, b) => a.seq - b.seq)
          .map((p) => {
            if (!p.data || typeof p.data !== 'object') return '';
            const part = p.data as Record<string, unknown>;
            return part.type === 'text' && typeof part.text === 'string' ? part.text : '';
          })
          .filter((x) => x.trim() !== '');
        const text = texts.length > 0 ? texts.join('\n') : zcodeTextOf(d.content ?? nested?.content);
        if (text.trim() === '') continue;
        const ts = typeof row.time_created === 'number' && Number.isFinite(row.time_created)
          ? row.time_created
          : (typeof (d.time as Record<string, unknown> | undefined)?.created === 'number'
            ? Number((d.time as Record<string, unknown>).created)
            : undefined);
        const seq = typeof row.sequence === 'number' && Number.isFinite(row.sequence) ? row.sequence : undefined;
        messages.push({
          role,
          content: text,
          ...(ts !== undefined ? { ts } : {}),
          session_id: sid,
          ...(seq !== undefined ? { seq } : {}),
        });
      }
      if (messages.length > 0) {
        out.push({
          session_id: sid,
          ...(typeof s.title === 'string' && s.title.trim() !== '' ? { title: s.title.trim() } : {}),
          messages,
        });
      }
    }
    return out;
  } finally {
    db.close();
  }
}

// ─── workbuddy Markdown 解析器 ────────────────────────────────────────────────

/**
 * workbuddy 日志（UTF-8 Markdown）：按 `##` 二级标题分块，每块是一个"事件"。
 *   · 块标题行 → 该事件的描述前缀
 *   · `-` 列表项 / 普通段落行 → 事件正文
 * role 统一标 'assistant'（这是 Agent 自己写的工作日志/记忆），category 由上层按内容归。
 */
export function parseWorkbuddyMd(text: string, _sourceName?: string): ParsedMessage[] {
  const out: ParsedMessage[] = [];
  const lines = text.split('\n');
  let current: { title: string; body: string[] } | null = null;
  let seq = 0;
  const flush = () => {
    if (current && (current.title || current.body.length)) {
      const content = [current.title ? `## ${current.title}` : null, ...current.body]
        .filter((x) => x && x.trim() !== '')
        .join('\n');
      if (content.trim() !== '') {
        out.push({ role: 'assistant', content, seq: seq++ });
      }
    }
    current = null;
  };
  for (const raw of lines) {
    const l = raw.replace(/\s+$/, '');
    if (/^##\s/.test(l)) {
      flush();
      current = { title: l.replace(/^##\s*/, '').trim(), body: [] };
    } else if (current) {
      // 跳过文件主标题（# 一级）与空行，其余归入当前块
      if (/^#\s/.test(l)) continue;
      current.body.push(l);
    }
  }
  flush();
  return out;
}

// ─── WorkBuddy 新版会话 JSONL 解析器（P0 止血） ─────────────────────────────────
//
// 2026-11-06 起 WorkBuddy 客户端把会话正文从 `~/workbuddy/**/*.md` 换到
// `~/.workbuddy/projects/**/*.jsonl`，采集器仍只配旧目录 → 11-06~11-10 连续 5 天
// 0 入库且零报错（静默失效）。本解析器负责把新格式重新接回采集链路。
//
// 真实行结构（2026-11-12 本机 121 个 jsonl 只读实测）：
//   {type:"message", role:"user"|"assistant", sessionId:"…", timestamp:<epoch ms>,
//    content:[{type:"input_text"|"output_text", text:"<system-reminder …>…</system-reminder>
//                                                    <user_query>真实输入</user_query>"}]}
// 与 claude-jsonl 的关键差异：role/content 在**顶层**、timestamp 是 epoch 毫秒数字、
// type 只有 "message" 才是对话正文（其余 session-meta / reasoning / function_call* /
// file-history-snapshot / ai-title / model-usage 一律不采）。
//
// 诚实边界（比「能不能采到」更重要）：user 消息里 80% 以上不是用户说的话，而是宿主注入：
//   · <system-reminder> 系统提示词 / 身份上下文 / compact-summary
//   · <cb_summary>、<conversation_history_summary> 压缩摘要（**内部会重放历史 user_query**）
//   · <task-notification>、<teammate-message>、<image_local_path>
//   · "Please continue with the conversation based on the summarized context above…" 续接模板
// 若直接把整条 content 入库，等于把系统提示词和 8~16 万字符的摘要当成用户记忆灌进去，
// 比 0 入库更糟。所以口径是：**先剥宿主注入块 → 再提取 <user_query> → 只采剩下的真实输入**。
// 没有 user_query 包裹的早期格式仍走纯文本兜底（不误杀老会话），但拒绝未闭合注入块、
// 续接模板与超过上限的巨型文本。

/** 宿主注入块标签：整块剥离（不是用户说的话）。用单一真源，禁止各处另写正则。 */
const WB_HOST_TAGS = [
  'system-reminder',
  'cb_summary',
  'conversation_history_summary',
  'task-notification',
  'previous_tool_call',
  'previous_assistant_message',
  'previous_user_message',
  'teammate-message',
  'image_local_path',
  'user_info',
  'identity_context',
  'memory_and_skills_reminder',
  'current-expert',
  'craft_mode',
  'additional_data',
  'current_time',
] as const;

/** 成对闭合的注入块（反向引用保证开闭标签同名）；压缩摘要必须先于 user_query 提取被剥掉 */
const WB_HOST_BLOCK_RE = new RegExp(
  `<(${WB_HOST_TAGS.join('|')})\\b[^>]*>[\\s\\S]*?<\\/\\1>`,
  'gi',
);
/** 剥完成对块后仍残留的未闭合注入开标签 → 整条拒采（不采半截提示词） */
const WB_UNCLOSED_HOST_TAG_RE = new RegExp(`<(${WB_HOST_TAGS.join('|')})\\b`, 'i');
/** 用户真正说的话 */
const WB_USER_QUERY_RE = /<user_query\b[^>]*>([\s\S]*?)<\/user_query>/gi;
/** 上下文续接模板（宿主自动生成，不是用户输入） */
const WB_CONTINUATION_RE = /^\s*Please continue with the conversation based on the summarized context above\b/i;
/** 单条内容上限：真实输入中位数约 155 字符；巨型压缩摘要（实测可达 165,902）一律不采 */
const WB_MAX_CONTENT_CHARS = 20_000;

/**
 * 解析一行 WorkBuddy 新版会话 JSONL。
 * 返回 null = 该行不是「用户/助手说的话」（注入块、工具行、坏行、超长摘要等），诚实跳过。
 */
export function parseWorkbuddyJsonl(line: string): ParsedMessage[] | null {
  const t = line.trim();
  if (!t) return null;
  let o: Record<string, unknown>;
  try { o = JSON.parse(t) as Record<string, unknown>; } catch { return null; }
  if (o.type !== 'message') return null;
  const role = o.role;
  if (role !== 'user' && role !== 'assistant') return null;
  const c = o.content;
  if (!Array.isArray(c)) return null;
  // 文本块类型不硬编码白名单：只要带 text 且不是图片引用即取（兼容未来 input_text 变体）
  const parts = c
    .map((b) => {
      if (!b || typeof b !== 'object') return '';
      const blk = b as { type?: unknown; text?: unknown };
      if (typeof blk.text !== 'string' || blk.type === 'image_blob_ref') return '';
      return blk.text;
    })
    .filter((s) => s !== '');
  if (parts.length === 0) return null;

  // ① 先剥宿主注入块：压缩摘要里重放的 <user_query> 随之消失，不会被重复采一遍
  const stripped = parts.join('\n').replace(WB_HOST_BLOCK_RE, '');
  // ② 再提取真实输入；无包裹的早期格式走纯文本兜底，半截 <user_query> 拒采
  const queries: string[] = [];
  let m: RegExpExecArray | null;
  WB_USER_QUERY_RE.lastIndex = 0;
  while ((m = WB_USER_QUERY_RE.exec(stripped)) !== null) queries.push(m[1]);
  const texts = queries.length > 0
    ? queries
    : /<user_query\b/i.test(stripped) ? [] : [stripped];

  const sid = typeof o.sessionId === 'string' ? o.sessionId : undefined;
  // 时间只认 epoch 毫秒数字；ISO 字符串等格式漂移 → 诚实留空，绝不伪造时间
  const ts = typeof o.timestamp === 'number' && Number.isFinite(o.timestamp) ? o.timestamp : undefined;
  const out: ParsedMessage[] = [];
  for (const raw of texts) {
    const content = raw.replace(WB_HOST_BLOCK_RE, '').trim(); // 二次剥离：user_query 内嵌的注入块
    if (!content) continue;
    if (WB_UNCLOSED_HOST_TAG_RE.test(content)) continue;
    if (WB_CONTINUATION_RE.test(content)) continue;
    if (content.length > WB_MAX_CONTENT_CHARS) continue;
    out.push({ role, content, ts, session_id: sid, seq: undefined });
  }
  return out.length > 0 ? out : null;
}

// ─── DSH session_projcache 解析器（完整会话记录：turnOutline 的 prompt/response 全文） ───

/**
 * DSH（DeepSeek Harness）会话完整记录（~/.dsh/storages/session_projcache/sessions/*.json）：
 *   · 结构 { version, record: { identity: {cwd, createdAt, ...}, rows: { turnOutline: {val: {turns: [{turn, seq, prompt, response}]}} } } }
 *   · turns[].prompt = 用户消息全文；turns[].response = 助手回复全文（一字不漏，markdown 原始文本）
 *   · 按 turn 采 2 条（user + assistant）；response 为空（纯工具轮）→ 只采 user
 *   · 文件被 DSH 追加写（turns 数组变长/内容更新）→ 全文指纹变了就重新采全量 + seenHashes 幂等兜底
 * 这是 DSH 唯一的「逐条完整会话正文」落盘位置（session.v4.jsonl.zstd 只有 1 行会话壳元数据，不含对话正文）。
 */
export function parseDshProjcache(text: string, _sourceName?: string): ParsedMessage[] {
  let o: { record?: { identity?: { cwd?: string; createdAt?: number }; rows?: Record<string, { val?: unknown }> } };
  try { o = JSON.parse(text); } catch { return []; }
  const rec = o.record;
  if (!rec || typeof rec !== 'object') return [];
  const outlineRow = rec.rows?.turnOutline;
  const turns = (outlineRow?.val as { turns?: Array<{ turn?: number; seq?: number; prompt?: string; response?: string }> } | undefined)?.turns;
  if (!Array.isArray(turns)) return [];
  const out: ParsedMessage[] = [];
  for (const t of turns) {
    if (!t || typeof t !== 'object') continue;
    const ts = typeof rec.identity?.createdAt === 'number' ? rec.identity.createdAt : undefined;
    const prompt = typeof t.prompt === 'string' ? t.prompt : '';
    const response = typeof t.response === 'string' ? t.response : '';
    if (prompt.trim() !== '') {
      out.push({ role: 'user', content: prompt, ts, seq: t.seq, session_id: `dsht${t.turn ?? t.seq}` });
    }
    if (response.trim() !== '') {
      out.push({ role: 'assistant', content: response, ts, seq: (t.seq ?? 0) + 1, session_id: `dsht${t.turn ?? t.seq}` });
    }
  }
  return out;
}

// ─── 网页版 Agent 导出 Markdown 解析器（浏览器插件定时同步到 chat-exports） ───
//
// 背景：DeepSeek / 豆包 / Kimi / 智谱 / ChatGPT 等网页版本身没有单会话批量导出，
// 对话只在服务端 + 浏览器 IndexedDB。本项目本地优先、不抓 DOM，因此走
// 「浏览器插件定时导出 Markdown 到本地目录 → 本采集器扫该目录」的半自动链路
// （导出环节需人工装一次插件并指定目录，之后全自动）。
//
// 各家插件（AI Chat Archiver / ModelAny / Chat2File / NousSave / ChatBridge 等）
// 导出的 Markdown 角色标记不统一，这里取三类最大公约数：
//   · 标题式：## User / ### Assistant / ## 用户 / ### 豆包（整行只有角色名）
//   · 加粗式：**User:** xxx / **助手：** xxx
//   · 行前缀式：User: xxx / 用户：xxx / 我：xxx
// 剥离：YAML frontmatter、H1 文档标题、导出元信息（时间/来源/模型/链接/标题）、水平线。
// 诚实边界：认不出任何角色标记 → 返回空数组（不把整篇当一条记忆灌进去）。
// 时间：导出 Markdown 通常无逐条时间戳 → ts 诚实留 undefined，绝不伪造。

const WEBCHAT_ROLE_NAMES = 'user|assistant|用户|助手|我|ai|gpt|model|模型|deepseek|豆包|kimi|智谱|元宝|claude|gemini|机器人';
/** 标题式：整行只有角色名（H1 是文档标题，故从 ## 起） */
const WEBCHAT_HEADING_RE = new RegExp(`^#{2,6}\\s*(${WEBCHAT_ROLE_NAMES})\\s*[:：]?\\s*$`, 'i');
/** 加粗式：**Role:** / **Role：** 两种冒号位置都认，后允许同行正文 */
const WEBCHAT_BOLD_RE = new RegExp(`^\\*\\*\\s*(${WEBCHAT_ROLE_NAMES})\\s*[:：]?\\s*(?:\\*\\*)?\\s*[:：]?\\s*(.*)$`, 'i');
/** 行前缀式：只收明确的对话角色词（模型名留给下面的元信息行，避免把「模型：deepseek」当助手） */
const WEBCHAT_PREFIX_RE = /^(user|assistant|用户|助手|我|ai)\s*[:：]\s*(.*)$/i;
/** 导出元信息 key（含中文站点常见字段） */
const WEBCHAT_META_RE = /^(导出(时间|日期|自|于)|export(ed)?(\s*(at|on|time|date))?|source|来源|url|链接|model|模型|title|标题|platform|平台|conversation|会话|id|创建时间|更新时间|tags?|标签|作者|author)\s*[:：]/i;
const WEBCHAT_RULE_RE = /^(-{3,}|\*{3,}|_{3,})$/;

/** 角色别名归一：只产 user / assistant；system 等一律不认。 */
function normalizeWebchatRole(name: string): ParsedMessage['role'] | null {
  const n = name.toLowerCase();
  if (n === 'user' || n === '用户' || n === '我') return 'user';
  if (WEBCHAT_ROLE_NAMES.split('|').includes(n)) return 'assistant';
  return null;
}

export function parseWebchatMd(text: string, sourceName = 'webchat'): ParsedMessage[] {
  if (!text || typeof text !== 'string') return [];
  const lines = text.split(/\r?\n/);
  const out: ParsedMessage[] = [];
  let i = 0;
  // YAML frontmatter：首行 --- 到下一个 --- 之间整段跳过
  if (lines[0]?.trim() === '---') {
    i = 1;
    while (i < lines.length && lines[i].trim() !== '---') i++;
    if (i < lines.length) i++;
  }
  let current: { role: ParsedMessage['role']; lines: string[] } | null = null;
  let seq = 0;
  const flush = (): void => {
    if (!current) return;
    const content = current.lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
    if (content !== '') out.push({ role: current.role, content, seq: seq++, session_id: sourceName });
    current = null;
  };
  for (; i < lines.length; i++) {
    const raw = lines[i];
    const line = raw.trim();
    if (!line) { if (current) current.lines.push(''); continue; }
    if (WEBCHAT_RULE_RE.test(line)) continue; // 水平线

    let role: ParsedMessage['role'] | null = null;
    let inline = '';
    let m: RegExpExecArray | null;
    if ((m = WEBCHAT_HEADING_RE.exec(line))) role = normalizeWebchatRole(m[1]);
    else if ((m = WEBCHAT_BOLD_RE.exec(line))) { role = normalizeWebchatRole(m[1]); inline = m[2] ?? ''; }
    else if ((m = WEBCHAT_PREFIX_RE.exec(line))) { role = normalizeWebchatRole(m[1]); inline = m[2] ?? ''; }
    if (role) {
      flush();
      current = { role, lines: inline ? [inline] : [] };
      continue;
    }
    // 元信息行：**导出时间：** 2026-… / - 来源: xxx 都归一后判定
    const normalized = line
      .replace(/^\*\*/, '').replace(/\*\*\s*([:：])/, '$1')
      .replace(/^\s*[-*]\s+/, '');
    if (WEBCHAT_META_RE.test(normalized)) continue;
    if (/^#\s/.test(line)) continue; // H1 文档标题
    if (current) current.lines.push(raw);
  }
  flush();
  return out;
}

// ─── 采集源配置 ───────────────────────────────────────────────────────────────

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

/** 批次35 缺省采集角色：只采用户消息 */
const DEFAULT_COLLECT_ROLES: Array<ParsedMessage['role']> = ['user'];
/** 会话层缺省角色：完整对话要 user + assistant */
const DEFAULT_SESSION_ROLES: Array<ParsedMessage['role']> = ['user', 'assistant'];

// ─── zstd 增量解压（DSH session.v4.jsonl.zstd 专用） ─────────────────────────

/** zstd frame magic（小端 readUInt32LE 值 = 0xfd2fb528）。
 *  为支持 offset 增量：按 8-byte magic 定位下一个 frame 起点，跳过 offset 之前的所有 frame。
 *  当前 frame 内若被截断（写一半）→ zstdDecompressSync 报错 → 跳过到下一 frame 或文件尾。 */
const ZSTD_FRAME_MAGIC = 0xfd2fb528;

/** 找到 offset 之后第一个 zstd frame 的字节偏移（逐字节扫 magic） */
function nextFrameAt(buf: Buffer, from: number): number {
  for (let i = from; i + 4 <= buf.byteLength; i++) {
    if (buf.readUInt32LE(i) === ZSTD_FRAME_MAGIC) return i;
  }
  return -1;
}

/** 解一个 zstd frame（从 frameStart 到下一个 frame 起点或文件尾）→ 文本。
 *  注意：Node 的 zstdDecompressSync 对截断 frame 不抛错而是返回空串（静默丢数据），
 *  故先做结构完整性检查（zstdFrameComplete），不完整一律返回 null。 */
function decompressFrame(buf: Buffer, frameStart: number): string | null {
  const next = nextFrameAt(buf, frameStart + 4); // 跳过当前 magic，找下一个 frame
  const end = next >= 0 ? next : buf.byteLength;
  if (!zstdFrameComplete(buf, frameStart, end)) return null;
  const slice = buf.subarray(frameStart, end);
  try {
    return zstdDecompressSync(slice).toString('utf8');
  } catch {
    return null;
  }
}

/** frame header 结束位置（跳过 FHD/Window_Descriptor/DictID/FCS）；头部不全 → -1 */
function zstdHeaderEnd(buf: Buffer, start: number): number {
  if (start + 5 > buf.byteLength) return -1;
  const fhd = buf[start + 4];
  const single = (fhd >> 5) & 1;
  const dictFlag = fhd & 3;
  const fcsFlag = (fhd >> 6) & 3;
  let p = start + 5;
  if (!single) p += 1;
  p += [0, 1, 2, 4][dictFlag];
  p += fcsFlag === 0 ? (single ? 1 : 0) : fcsFlag === 1 ? 2 : fcsFlag === 2 ? 4 : 8;
  return p <= buf.byteLength ? p : -1;
}

/** 结构完整性：按 block header 走到 last_block 且落在切片内 = 完整；否则视为截断/损坏。
 *  覆盖"写入一半"场景（zstdDecompressSync 对截断帧返回空串，不能用解压结果判断）。 */
function zstdFrameComplete(buf: Buffer, start: number, end: number): boolean {
  let p = zstdHeaderEnd(buf, start);
  if (p < 0) return false;
  while (p + 3 <= end) {
    const v = buf[p] | (buf[p + 1] << 8) | (buf[p + 2] << 16);
    p += 3;
    const last = v & 1;
    const type = (v >> 1) & 3;
    const size = v >>> 3;
    if (type === 3) return false; // reserved block type
    p += type === 1 ? 1 : size; // RLE 块数据仅 1 字节
    if (p > end) return false;
    if (last) return true;
  }
  return false;
}

// ─── 增量游标（可持久化） ─────────────────────────────────────────────────────

export interface FileCursor {
  /** 游标版本：2 = 字节偏移（D4）；旧版字符游标无 v → 一律重置，避免中文等多字节内容错位 */
  v?: number;
  offset: number;      // 已消费字节偏移（JSONL 行首 / zstd frame 起点 / Markdown 文件长度）
  contentSha: string;  // 已消费前缀（buf[0, offset)）的 SHA-256；不一致 = 截断/重写 → 重置
  lastRun: number;
  /** Markdown/整块解析：限流中断时的下一条消息下标（仅 contentSha 未变时有效） */
  msgIndex?: number;
}

/** 当前游标版本（字节语义） */
const CURSOR_V = 2;

export interface CollectorCursor {
  [key: string]: FileCursor;
}

export interface CollectedItem {
  key: string;          // `${source.name}:${file}`
  agent: string;        // source.name
  role: string;
  content: string;
  hash: string;         // 幂等键 SHA-256
  seq: number;
  category?: string;
  /** 与 SessionTurnInput.session_key 同源；主进程用它把 Memory.session_id 写成 canonical ses_。 */
  session_key?: string;
}

// ─── 目录枚举（递归，带深度上限；异步，避免阻塞事件循环） ──────────────────────

async function listFiles(dir: string, pattern: RegExp, recursive: boolean, maxDepth: number): Promise<string[]> {
  if (!existsSync(dir)) return [];
  const found: string[] = [];
  const walk = async (d: string, depth: number): Promise<void> => {
    let entries: string[];
    try {
      entries = await readdir(d);
    } catch {
      return;
    }
    for (const e of entries) {
      // 避开深坑；`_dedup_backup` 是网页导出/去重时留下的备份副本，重新采集会把已去重内容再次入库
      // （2026-11-22 账本取证：mem_01M7WPV3… 来自 webchat-export 的 `_dedup_backup/*.md`）
      if (e === 'node_modules' || e === '.git' || e === '.playwright' || e === '.chrome' || e === '_dedup_backup') continue;
      const full = join(d, e);
      let isDir: boolean;
      try {
        isDir = (await stat(full)).isDirectory();
      } catch {
        continue;
      }
      if (isDir) {
        if (recursive && depth < maxDepth) await walk(full, depth + 1);
      } else if (pattern.test(e)) {
        found.push(full);
      }
    }
  };
  await walk(dir, 0);
  return found;
}

// ─── 扫描 + 增量 + 幂等（纯 fs，不写库；写库由 applyScanToStore 负责） ────────

export interface ScanResult {
  collected: number;
  deduped: number;
  /** 批次35：被角色白名单（缺省只采 user）挡下的消息数——不是幂等命中，是采集口径 */
  roleSkipped: number;
  skipped: string[];
  items: CollectedItem[];
  /**
   * 会话层轮次（与 items 分离）：assistant 也在这里，但只进 session_turns，不自动进 memories。
   * 旧测试/旧调用方可以不带此字段；扫描器实际返回时恒为空数组或真实轮次。
   */
  turns?: SessionTurnInput[];
  /** 单源健康度统计（P1）：文件数/变化数/新增轮次/原因，不含正文。 */
  source_stats?: SessionSourceScanStat[];
  cursors: CollectorCursor;
  ts: number;
}

export interface ScanOptions {
  sources: SessionLogSource[];
  /** 已持久化游标（增量起点）；缺省空（首次全量） */
  cursor?: CollectorCursor;
  /** 幂等 hash 集合（跨周期去重；缺省空） */
  seenHashes?: Set<string>;
  /** 本轮最多产出多少条（限流，防大批量灌入卡死事件循环；缺省不限） */
  maxItemsPerRun?: number;
  /** 本轮最多产出多少会话轮次（assistant 不计入 maxItemsPerRun；缺省不限） */
  maxTurnsPerRun?: number;
  /**
   * 只补会话历史：不产 memories 条目、不消耗 maxItemsPerRun；只把 user+assistant 轮次写入
   * session_turns。用于「会话层上线前旧游标已读完」的一次性回填，绝不能清空记忆库。
   */
  sessionOnly?: boolean;
  /** 会话层归属 project_id（缺省 P1；不改变 memories 的 project 口径） */
  sessionProjectId?: string;
  /** 会话层可见性（缺省由 SessionStore 决定 private；主进程显式传 project 才共享） */
  sessionVisibility?: SessionVisibility;
  sessionOwnerUserId?: string;
  sessionTeamId?: string;
  sessionEnterpriseId?: string;
}

function sha256(s: string): string {
  return createHash('sha256').update(s, 'utf8').digest('hex');
}

function sha256Buf(b: Buffer): string {
  return createHash('sha256').update(b).digest('hex');
}

/** 稳定会话键：source_agent + 原生 ID/相对路径 + project_id（方案 §5.4 的实现子集）。 */
export function buildSessionKey(sourceAgent: string, nativeOrLocator: string, projectId = 'P1'): string {
  return sha256(`${sourceAgent}\n${nativeOrLocator}\n${projectId}`);
}

/** 统计 [0,end) 内的换行数：JSONL 增量扫描时用它还原稳定行号，避免续采后 seq 从 0 重排。 */
function countNewlines(buf: Buffer, end: number): number {
  let n = 0;
  const stop = Math.min(Math.max(0, end), buf.byteLength);
  for (let i = 0; i < stop; i++) if (buf[i] === 0x0a) n++;
  return n;
}

/**
 * 源内原生会话 ID：Claude/WorkBuddy/Qoder 有 sessionId；DSH/网页导出以文件为会话；
 * Codex 的 response_item 行不带 sessionId（只有首行 session_meta 有），用相对路径兜底。
 */
function nativeSessionIdFor(src: SessionLogSource, _rel: string, m: ParsedMessage): string | undefined {
  // SCNet 的 session id 在文件头，parseLine 逐行拿不到；用相对路径作稳定原生定位。
  if (src.parser === 'dsh-projcache' || src.parser === 'webchat-md' || src.parser === 'codex-jsonl' || src.parser === 'scnet-jsonl') return undefined;
  const sid = typeof m.session_id === 'string' ? m.session_id.trim() : '';
  return sid !== '' ? sid : undefined;
}

/** items 与 turns 共用同一把会话键，避免两处算法漂移。 */
function sessionKeyFor(src: SessionLogSource, rel: string, m: ParsedMessage, projectId: string): string {
  const agent = agentFor(src, rel);
  const native = nativeSessionIdFor(src, rel, m);
  return buildSessionKey(agent, native ?? rel, projectId);
}

/**
 * 扫所有会话源，增量采新消息（返回条目 + 新游标，不写库）。
 * 异步（fs/promises + setImmediate 让出事件循环，避免 Electron 主进程"未响应"）。
 * 可单测（await 即可）。
 */
export async function scanSessionLogs(opts: ScanOptions): Promise<ScanResult> {
  const { sources, cursor: prevCursor = {}, seenHashes = new Set(), maxItemsPerRun } = opts;
  const cursors: CollectorCursor = { ...prevCursor };
  const items: CollectedItem[] = [];
  const turns: SessionTurnInput[] = [];
  const skipped: string[] = [];
  const sourceStats: SessionSourceScanStat[] = [];
  const sessionProjectId = opts.sessionProjectId ?? 'P1';
  const sessionVisibility = opts.sessionVisibility;
  let collected = 0;
  let deduped = 0;
  /** 批次35：因角色不在源白名单（缺省只采 user）而被采集口挡下的消息数 */
  let roleSkipped = 0;
  /** 本轮已新采消息数（去重命中不占限流名额），限流以此为准 */
  let processedThisRun = 0;
  /** 会话层本轮限流；达到上限后停止继续采（游标停在当前行/帧，下周期续采） */
  let turnCapReached = false;
  /** 限流：本轮新采消息/轮次达到上限后停止继续采（游标保留，下周期接着采） */
  const memoryItemsEnabled = opts.sessionOnly !== true;
  const shouldStop = (): boolean => turnCapReached
    || (memoryItemsEnabled && maxItemsPerRun !== undefined && processedThisRun >= maxItemsPerRun);
  const markProcessed = (): void => { processedThisRun++; };

  /**
   * 会话轮次入列（与记忆 items 解耦）：
   *   · 会话角色白名单独立于 memories 的 roles；assistant 走这里，不会自动进 memories；
   *   · seq 必须是源内稳定序（JSONL 用行号，整块解析用下标），否则增量续采会撞 UNIQUE(session_id, seq)；
   *   · 标题只在 user 轮次上给，assistant 不抢标题；存储层仍会用首条 user 兜底。
   */
  const pushTurn = (src: SessionLogSource, rel: string, m: ParsedMessage, seq: number): void => {
    if (turnCapReached) return;
    if (opts.maxTurnsPerRun !== undefined && turns.length >= opts.maxTurnsPerRun) {
      turnCapReached = true;
      skipped.push(`${src.name}: 本轮会话轮次已达上限 ${opts.maxTurnsPerRun}，剩余下周期续采`);
      return;
    }
    const sessionRoles = src.sessionRoles ?? DEFAULT_SESSION_ROLES;
    if (!sessionRoles.includes(m.role)) return;
    const content = stripPluginInjection(m.content).trim();
    if (content === '') return;
    const agent = agentFor(src, rel);
    const native = nativeSessionIdFor(src, rel, m);
    const sessionKey = sessionKeyFor(src, rel, m, sessionProjectId);
    const n = Math.max(0, Math.trunc(seq));
    turns.push({
      session_key: sessionKey,
      project_id: sessionProjectId,
      source_agent: agent,
      ...(native ? { native_session_id: native } : {}),
      source_locator: rel,
      ...(m.role === 'user' ? { title: normalizeSessionTitle(content) } : {}),
      ...(sessionVisibility ? { visibility: sessionVisibility } : {}),
      ...(opts.sessionOwnerUserId ? { owner_user_id: opts.sessionOwnerUserId } : {}),
      ...(opts.sessionTeamId ? { team_id: opts.sessionTeamId } : {}),
      ...(opts.sessionEnterpriseId ? { enterprise_id: opts.sessionEnterpriseId } : {}),
      seq: n,
      role: m.role,
      content,
      ...(typeof m.ts === 'number' && Number.isFinite(m.ts) ? { ts: m.ts } : {}),
    });
  };

  for (const src of sources) {
    const turnsBefore = turns.length;
    const stat: SessionSourceScanStat = {
      agent: src.name,
      files_seen: 0,
      files_changed: 0,
      turns_new: 0,
    };
    try {
    const roles = src.roles ?? DEFAULT_COLLECT_ROLES; // 批次35：缺省只采用户消息
    if (!existsSync(src.dir)) {
      skipped.push(`${src.name}: 目录不存在（${src.dir}）`);
      continue;
    }
    // Zcode 是 SQLite 库，不是文件目录：直接读 session/message/part，走与 JSONL 相同的
    // pushTurn / 角色白名单 / 幂等口径。没有行时如实 0 轮，不伪造。
    if (src.parser === 'zcode-sqlite' || src.parser === 'hermes-sqlite') {
      let sessions: ZcodeSession[];
      try {
        sessions = src.parser === 'hermes-sqlite'
          ? await readHermesSessions(src.dbPath ?? src.dir)
          : await readZcodeSessions(src.dbPath ?? src.dir);
      } catch (e) {
        skipped.push(`${src.name}: SQLite 读取失败 ${String((e as Error)?.message ?? e)}`);
        continue;
      }
      stat.files_seen = sessions.length;
      stat.files_changed = sessions.filter((s) => s.messages.length > 0).length;
      for (const s of sessions) {
        if (shouldStop()) {
          skipped.push(`${src.name}: 本轮已达限流上限 ${maxItemsPerRun}，剩余下周期续采`);
          break;
        }
        const rel = `${src.parser === 'hermes-sqlite' ? 'hermes' : 'zcode'}/${s.session_id}`;
        const key = `${src.name}:${rel}`;
        let fileNew = 0;
        for (let i = 0; i < s.messages.length; i++) {
          if (shouldStop()) {
            skipped.push(`${key}: 本轮已达限流上限 ${maxItemsPerRun}，剩余下周期`);
            break;
          }
          if (fileNew >= (src.maxMessagesPerFile ?? 500)) {
            skipped.push(`${key}: 超过单会话上限 ${src.maxMessagesPerFile ?? 500}，剩余下周期`);
            break;
          }
          const m = s.messages[i];
          pushTurn(src, rel, m, i);
          if (!roles.includes(m.role)) { roleSkipped++; continue; }
          const hash = sha256(`${m.content}|${m.session_id ?? ''}|${key}`);
          if (seenHashes.has(hash)) { deduped++; continue; }
          seenHashes.add(hash);
          collected++;
          fileNew++;
          items.push({
            key, agent: src.name, role: m.role, content: stripPluginInjection(m.content),
            hash, seq: m.seq ?? i, category: src.category,
            session_key: sessionKeyFor(src, rel, m, sessionProjectId),
          });
          markProcessed();
        }
      }
      cursors[`${src.name}:sqlite`] = { v: CURSOR_V, offset: 0, contentSha: '', lastRun: Date.now() };
      continue;
    }
    const pattern = src.filePattern ?? (
      src.parser === 'workbuddy-md' || src.parser === 'markdown' || src.parser === 'webchat-md' ? /\.md$/
      : src.parser === 'dsh-zstd-jsonl' ? /\.jsonl\.zstd$/
      : src.parser === 'dsh-projcache' ? /\.json$/
      : /\.jsonl$/
    );
    let files: string[];
    try {
      files = await listFiles(
        src.dir, pattern,
        src.recursive ?? (src.parser === 'claude-jsonl' || src.parser === 'workbuddy-jsonl' || src.parser === 'scnet-jsonl'),
        src.maxDepth ?? 4,
      );
      stat.files_seen = files.length;
    } catch (e) {
      skipped.push(`${src.name}: 目录枚举失败 ${String((e as Error)?.message ?? e)}`);
      continue;
    }
    if (files.length === 0) {
      skipped.push(`${src.name}: 无匹配会话文件（${src.dir}）`);
      continue;
    }

    for (const full of files) {
      // 限流：本轮已处理消息达到上限后停止继续读文件（游标保留，下周期接着采）
      if (shouldStop()) {
        skipped.push(`${src.name}: 本轮已达限流上限 ${maxItemsPerRun}，剩余文件下周期续采`);
        break;
      }
      const rel = full.slice(src.dir.length + 1).replace(/\\/g, '/');
      const key = `${src.name}:${rel}`;
      const maxPerFile = src.maxMessagesPerFile ?? 500;
      let buf: Buffer;
      try {
        buf = await readFile(full); // 统一按字节读：游标/截断/多字节内容全部 byte 口径（D4）
      } catch (e) {
        skipped.push(`${key}: 读取失败 ${String((e as Error)?.message ?? e)}`);
        continue;
      }

      const prev = cursors[key];
      /** 前缀指纹校验：offset 在文件内且已消费前缀未被改写 → 游标有效；否则重置全量 */
      const prefixValid = (offset: number): boolean => {
        if (offset <= 0) return true;
        if (!prev || prev.v !== CURSOR_V || offset > buf.byteLength || !prev.contentSha) return false;
        return sha256Buf(buf.subarray(0, offset)) === prev.contentSha;
      };
      const resetReason = (offset: number): string | null => {
        if (offset <= 0 || !prev) return null;
        if (prev.v !== CURSOR_V) return '游标为旧版字符偏移';
        if (offset > buf.byteLength) return '文件被截断';
        return '文件被重写（前缀指纹不一致）';
      };

      if (src.parser === 'claude-jsonl' || src.parser === 'jsonl' || src.parser === 'workbuddy-jsonl' || src.parser === 'codex-jsonl' || src.parser === 'scnet-jsonl') {
        // JSONL 增量（字节游标）：只处理完整 \n 结尾的行；未写完的尾行留到下周期
        const startOffset = prefixValid(prev?.offset ?? 0) ? (prev?.offset ?? 0) : 0;
        if (buf.byteLength > startOffset) stat.files_changed++;
        const why = startOffset === 0 ? resetReason(prev?.offset ?? 0) : null;
        if (why) skipped.push(`${key}: ${why}，重置全量采集`);
        const parse = src.parseLine ?? (
          src.parser === 'workbuddy-jsonl' ? parseWorkbuddyJsonl
            : src.parser === 'codex-jsonl' ? parseCodexJsonl
              : src.parser === 'scnet-jsonl' ? parseScnetJsonl
                : parseClaudeJsonl
        );
        let lineStart = startOffset;
        let fileNew = 0;
        let lineNo = countNewlines(buf, startOffset);
        for (let i = startOffset; i < buf.byteLength; i++) {
          if (buf[i] !== 0x0a) continue; // '\n'
          const lineEnd = i + 1;
          const line = buf.toString('utf8', lineStart, i);
          if (line.trim() === '') { lineStart = lineEnd; lineNo++; continue; }
          if (shouldStop()) {
            skipped.push(`${key}: 本轮已达限流上限 ${maxItemsPerRun}，剩余下周期`);
            break; // 游标停在行首 → 下周期从此行续采
          }
          if (fileNew >= maxPerFile) {
            skipped.push(`${key}: 超过单文件上限 ${maxPerFile}，剩余下周期`);
            break; // 单文件限额只统计本次新采；游标停在行首
          }
          const msgs = parse(line);
          const list = Array.isArray(msgs) ? msgs : msgs ? [msgs] : [];
          let sub = 0;
          if (!memoryItemsEnabled) {
            for (const m of list) pushTurn(src, rel, m, lineNo * 1000 + sub++);
            if (turnCapReached) break; // 游标停在本行行首；下一轮回填从该行续读
            lineStart = lineEnd;
            lineNo++;
            continue;
          }
          for (const m of list) {
            // 会话轮次先入列：assistant 不进 memories，但要能还原“当时怎么解决的”。
            pushTurn(src, rel, m, lineNo * 1000 + sub++);
            if (!roles.includes(m.role)) { roleSkipped++; continue; } // 角色不在源白名单 → 采集口挡下
            const hash = sha256(`${m.content}|${m.session_id ?? ''}|${key}`);
            if (seenHashes.has(hash)) {
              deduped++; // 幂等命中不占限流/单文件名额
              continue;
            }
            seenHashes.add(hash);
            collected++;
            fileNew++;
            items.push({
              key, agent: src.name, role: m.role, content: stripPluginInjection(m.content),
              hash, seq: m.seq ?? items.length, category: src.category,
              session_key: sessionKeyFor(src, rel, m, sessionProjectId),
            });
            markProcessed(); // 只有新采消息占限流名额
          }
          if (turnCapReached) break; // 游标停在本行行首：本行未入列的轮次下周期重采（Store 幂等）
          lineStart = lineEnd; // 该行完整消费后才推进游标
          lineNo++;
        }
        cursors[key] = {
          v: CURSOR_V, offset: lineStart,
          contentSha: sha256Buf(buf.subarray(0, lineStart)), lastRun: Date.now(),
        };
      } else if (src.parser === 'dsh-zstd-jsonl') {
        // DSH 会话日志（zstd）：按 frame 边界增量；尾部不完整 frame 不推进，下周期重试
        const startOffset = prefixValid(prev?.offset ?? 0) ? (prev?.offset ?? 0) : 0;
        if (buf.byteLength > startOffset) stat.files_changed++;
        const why = startOffset === 0 ? resetReason(prev?.offset ?? 0) : null;
        if (why) skipped.push(`${key}: ${why}，重置全量采集`);
        const parse = src.parseLine ?? parseClaudeJsonl;
        let consumed = startOffset;
        let fileNew = 0;
        let fs = nextFrameAt(buf, startOffset);
        if (fs < 0 && buf.byteLength > startOffset) {
          skipped.push(`${key}: 无完整 zstd frame（等待写入完成）`);
        }
        while (fs >= 0 && fs < buf.byteLength) {
          const next = nextFrameAt(buf, fs + 4);
          const tail = next >= 0 ? next : buf.byteLength;
          const text = decompressFrame(buf, fs);
          if (text === null) {
            if (next < 0) {
              // 末尾 frame 尚未写完 → 游标停在 frame 起点，下周期重试（不丢数据）
              skipped.push(`${key}: 尾部 zstd frame 不完整，下周期重试`);
              break;
            }
            skipped.push(`${key}: zstd frame 解压失败，跳过损坏帧`);
            consumed = tail;
            fs = next;
            continue;
          }
          let stop = false;
          let zline = 0;
          for (const line of text.split('\n')) {
            if (line.trim() === '') { zline++; continue; }
            if (shouldStop()) {
              skipped.push(`${key}: 本轮已达限流上限 ${maxItemsPerRun}，剩余下周期`);
              stop = true;
              break;
            }
            if (fileNew >= maxPerFile) {
              skipped.push(`${key}: 超过单文件上限 ${maxPerFile}，剩余下周期`);
              stop = true;
              break;
            }
            const msgs = parse(line);
            const list = Array.isArray(msgs) ? msgs : msgs ? [msgs] : [];
            let sub = 0;
            if (!memoryItemsEnabled) {
              for (const m of list) pushTurn(src, rel, m, zline * 1000 + sub++);
              if (turnCapReached) { stop = true; break; }
              zline++;
              continue;
            }
            for (const m of list) {
              pushTurn(src, rel, m, zline * 1000 + sub++);
              if (!roles.includes(m.role)) { roleSkipped++; continue; } // 角色不在源白名单 → 采集口挡下
              const hash = sha256(`${m.content}|${m.session_id ?? ''}|${key}`);
              if (seenHashes.has(hash)) {
                deduped++;
                continue;
              }
              seenHashes.add(hash);
              collected++;
              fileNew++;
              items.push({
                key, agent: src.name, role: m.role, content: stripPluginInjection(m.content),
                hash, seq: m.seq ?? items.length, category: src.category,
                session_key: sessionKeyFor(src, rel, m, sessionProjectId),
              });
              markProcessed();
            }
            zline++;
          }
          if (stop) break; // 游标停在当前 frame 起点（frame 内已采消息靠 seenHashes 去重）
          consumed = tail;
          fs = next >= 0 ? next : -1;
        }
        cursors[key] = {
          v: CURSOR_V, offset: consumed,
          contentSha: sha256Buf(buf.subarray(0, consumed)), lastRun: Date.now(),
        };
      } else {
        // Markdown / 整块 JSON（workbuddy / dsh-projcache）：全文指纹不变且无续采位 → 跳过；
        // 限流/单文件上限中断时记 msgIndex（同一全文的下一条消息下标），下周期从该处续采
        const rawText = buf.toString('utf8');
        const wholeSha = sha256Buf(buf);
        const parse = src.parser === 'dsh-projcache' ? (src.parseBlock ?? parseDshProjcache)
          : src.parser === 'webchat-md' ? (src.parseBlock ?? parseWebchatMd)
          : (src.parseBlock ?? parseWorkbuddyMd);
        // 批次35：整块解析先过角色白名单再算下标——游标 msgIndex 记的是「过滤后」的位置，续采口径才稳定
        const allMsgs = parse(rawText, src.name);
        const msgs = allMsgs.filter((m) => roles.includes(m.role));
        if (memoryItemsEnabled) roleSkipped += allMsgs.length - msgs.length;
        const unchanged = prev?.v === CURSOR_V && prev.contentSha === wholeSha;
        if (!unchanged) stat.files_changed++;
        // 无续采位 = 上次已整文件采完（msgIndex 缺省视为文件尾）
        const startIdx = unchanged ? (prev?.msgIndex ?? msgs.length) : 0;
        if (unchanged && startIdx >= msgs.length) {
          // 文件无变化 → 不重复采；如实统计幂等命中数（观测口径，游标保持）
          for (const m of msgs) {
            const h = (src.parser === 'dsh-projcache' || src.parser === 'webchat-md')
              ? sha256(`${m.content}|${src.name}|${rel}|${m.role}`)
              : sha256(`${m.content}|${src.name}|${rel}`);
            if (seenHashes.has(h)) deduped++;
          }
          continue;
        }
        if (!memoryItemsEnabled) {
          // 回填：按解析下标逐条入列，轮次上限到达时把 msgIndex 留在下一条，下一轮续读。
          let ti = startIdx;
          for (; ti < allMsgs.length; ti++) {
            if (turnCapReached) break;
            pushTurn(src, rel, allMsgs[ti], ti);
          }
          cursors[key] = {
            v: CURSOR_V,
            offset: buf.byteLength,
            contentSha: wholeSha,
            lastRun: Date.now(),
            ...(ti < allMsgs.length ? { msgIndex: ti } : {}),
          };
          continue;
        }
        // 会话层：整块解析的全部角色都入列（assistant 只进 session_turns）；seq 用解析下标，重复扫描由 Store 幂等。
        for (let ti = 0; ti < allMsgs.length; ti++) pushTurn(src, rel, allMsgs[ti], ti);
        let idx = startIdx;
        let fileNew = 0;
        let stoppedByCap = false;
        for (; idx < msgs.length; idx++) {
          const m = msgs[idx];
          if (shouldStop()) {
            stoppedByCap = true;
            skipped.push(`${key}: 本轮已达限流上限 ${maxItemsPerRun}，剩余下周期`);
            break;
          }
          if (fileNew >= maxPerFile) {
            stoppedByCap = true; // 记 msgIndex，下周期从该块续采
            skipped.push(`${key}: 超过单文件上限 ${maxPerFile}，剩余下周期`);
            break;
          }
          // dsh-projcache / webchat-md：hash 含 role（user/assistant 同一内容不同 hash，完整对话两角色都要）；workbuddy：按块
          const hash = (src.parser === 'dsh-projcache' || src.parser === 'webchat-md')
            ? sha256(`${m.content}|${src.name}|${rel}|${m.role}`)
            : sha256(`${m.content}|${src.name}|${rel}`);
          if (seenHashes.has(hash)) {
            deduped++; // 幂等命中不占限流/单文件名额
            continue;
          }
          seenHashes.add(hash);
          collected++;
          fileNew++;
          items.push({
            key, agent: agentFor(src, rel), role: m.role, content: stripPluginInjection(m.content),
            hash, seq: m.seq ?? idx, category: src.category,
            session_key: sessionKeyFor(src, rel, m, sessionProjectId),
          });
          markProcessed();
        }
        cursors[key] = stoppedByCap
          ? { v: CURSOR_V, offset: buf.byteLength, contentSha: wholeSha, lastRun: Date.now(), msgIndex: idx }
          : { v: CURSOR_V, offset: buf.byteLength, contentSha: wholeSha, lastRun: Date.now() };
      }
      // 每处理完一个文件让出一次事件循环（防大文件批量处理卡死主进程）
      await yieldToEventLoop();
    }
    } finally {
      stat.turns_new = Math.max(0, turns.length - turnsBefore);
      const reason = [...skipped].reverse().find((x) => x.startsWith(`${src.name}:`));
      if (reason) stat.reason = reason;
      sourceStats.push(stat);
    }
  }

  return { collected, deduped, roleSkipped, skipped, items, turns, source_stats: sourceStats, cursors, ts: Date.now() };
}

// ─── 周期对账器（§5.1 双链路补偿，可配周期，预设 5min） ───────────────────────

export interface ReconcileOptions {
  /** 周期 ms，缺省 300000（5min，§5.1 短周期对账） */
  intervalMs?: number;
  /** 每次周期调用的采集源（对象或函数：函数在每次对账前求值，支持动态扩展 agent 白名单） */
  source: ScanOptions | (() => ScanOptions);
  /** 采集完成回调（落库 + 更新游标）。抛错 = 本轮没推进，触发退避（批次41-D）。 */
  onScan: (scan: ScanResult) => Promise<void> | void;
  /** 启动即跑一次（缺省 true，首扫全量） */
  runOnStart?: boolean;
  /** 注入定时器（测试用 fake timer；缺省 globalThis.setInterval） */
  timer?: { setInterval: (fn: () => void, ms: number) => unknown; clearInterval: (h: unknown) => void };
  /** 采集器来源标记（写审计 source） */
  sourceLabel?: string;
  /**
   * 批次41-D（P1-12）：连续失败后的指数退避倍率（`intervalMs·factor^fails`）。缺省 2。
   * 只在「本轮没推进」（onScan 抛错）时抬下次间隔，成功即回落到 `intervalMs`。
   */
  backoffFactor?: number;
  /** 批次41-D：退避间隔的上限 ms（指数增长封顶，避免无限拉长）。缺省 2h。 */
  backoffCapMs?: number;
  /**
   * 批次41-D：连续失败达到该轮数后**停自动重试**（保留手动重跑，成功即重启）。缺省 6。
   * 语义：5→10→20→40→80→120(cap) 六次递增后不再空转，避免 L0 写密钥锁定等长障时日志/错误长期刷屏。
   */
  maxConsecutiveFails?: number;
  /** 批次41-D：注入时钟（测试用 fake clock；缺省 Date.now） */
  now?: () => number;
  /** 批次41-D：本轮判为失败（onScan 抛错）后的回调（带轮数/退避间隔/原因码，绝不带正文；供主进程落 collector:backoff 动作日志） */
  onRoundFail?: (info: { fails: number; delayMs: number; reason: string }) => void;
  /** 批次41-D：连续失败达上限、停自动重试时的回调（同样只带原因码） */
  onAutoRetryStopped?: (info: { fails: number; reason: string }) => void;
  /** 批次41-D：失败后成功恢复（退避归零）时的回调 */
  onRecover?: (info: { prevFails: number }) => void;
}

export interface Reconciler {
  stop(): void;
  /** 手动触发一次对账（不等周期）；返回本次扫描结果 */
  runOnce(): Promise<ScanResult>;
  readonly intervalMs: number;
  /** 是否已停止（stop() 后为 true；供 UI 展示采集器状态） */
  readonly stopped: boolean;
  /** 最近一次扫描结果（供 UI 展示对账状态） */
  last?: ScanResult;
  /** 批次41-D：当前连续失败轮数（成功即清零） */
  readonly consecutiveFails: number;
  /** 批次41-D：是否已因连续失败达上限而停自动重试（手动重跑成功后自动重启） */
  readonly autoRetryStopped: boolean;
}

export function createReconciler(opts: ReconcileOptions): Reconciler {
  const intervalMs = opts.intervalMs ?? 300_000; // §5.1 预设 5min
  const timer = opts.timer ?? {
    setInterval: (fn, ms) => globalThis.setInterval(fn, ms),
    clearInterval: (h: unknown) => globalThis.clearInterval(h as number),
  };
  // source 支持动态：每次对账前求值（函数形式），让 detector 更新白名单后周期采集自动扩展
  const resolveSource = (): ScanOptions => (typeof opts.source === 'function' ? opts.source() : opts.source);
  // 批次41-D（P1-12）：失败退避常量。指数 `intervalMs·factor^fails`，封顶 capMs；连续失败达上限即停自动重试。
  const backoffFactor = opts.backoffFactor ?? 2;
  const backoffCapMs = opts.backoffCapMs ?? 7_200_000; // 缺省 2h（任务口径「钳到上限如 2h」）
  const maxConsecutiveFails = opts.maxConsecutiveFails ?? 6;
  const now = opts.now ?? Date.now;
  let stopped = false;
  let last: ScanResult | undefined;
  let inflight: Promise<ScanResult> | null = null;
  // 批次41-D：退避状态。consecutiveFails 成功即清零；nextEligibleAt 门控心跳 tick；autoStopped 达上限停心跳
  let consecutiveFails = 0;
  let nextEligibleAt = 0;
  let autoStopped = false;
  let handle: unknown;

  /** 本轮失败原因码（绝不带正文）：取 last 里的合成占位首句，没有就 unknown */
  const roundFailReason = (): string => last?.skipped?.[0] ?? 'unknown';

  function doRunOnce(): Promise<ScanResult> {
    const p = (async () => {
      let failed = false;
      try {
        const scan = await scanSessionLogs(resolveSource());
        last = scan;
        await opts.onScan(scan);
        return scan;
      } catch (e) {
        // 本轮没推进（扫描抛错或 onScan 抛错，如 L0 写密钥锁定导致 apply 失败）
        failed = true;
        last = { collected: 0, deduped: 0, roleSkipped: 0, skipped: [`采集异常: ${String((e as Error)?.message ?? e)}`], items: [], cursors: {}, ts: now() };
        return last;
      } finally {
        inflight = null;
        noteRound(failed); // 批次41-D：无论成功失败都记账退避（手动与周期同口径）
      }
    })();
    inflight = p;
    return p;
  }

  /** 批次41-D：一轮跑完后的退避记账。失败→抬下次间隔+必要时停自动重试；成功→归零+重启心跳 */
  function noteRound(failed: boolean): void {
    if (failed) {
      consecutiveFails++;
      // 指数退避，封顶 capMs：第 N 次失败后等 min(cap, intervalMs·factor^N)
      // REQ-013 / C2：加 ±20% 抖动，避免多源采集器在同一时刻集体重试（惊群 / 429 雪崩）。
      const base = intervalMs * Math.pow(backoffFactor, consecutiveFails);
      const jitter = base * 0.2 * (Math.random() * 2 - 1);
      const delayMs = Math.min(backoffCapMs, Math.max(0, base + jitter));
      nextEligibleAt = now() + delayMs;
      opts.onRoundFail?.({ fails: consecutiveFails, delayMs, reason: roundFailReason() });
      if (!stopped && consecutiveFails >= maxConsecutiveFails && !autoStopped) {
        // 连续失败达上限：停自动重试（清心跳），只保留手动重跑入口；成功即重启
        autoStopped = true;
        timer.clearInterval(handle);
        opts.onAutoRetryStopped?.({ fails: consecutiveFails, reason: roundFailReason() });
      }
    } else {
      if (consecutiveFails > 0) opts.onRecover?.({ prevFails: consecutiveFails });
      consecutiveFails = 0;
      nextEligibleAt = 0;
      // 之前因连续失败停过、现在成功了 → 重新拉起心跳
      if (autoStopped && !stopped) {
        autoStopped = false;
        arm();
      }
    }
  }

  async function runOnce(): Promise<ScanResult> {
    if (stopped) {
      return last ?? { collected: 0, deduped: 0, roleSkipped: 0, skipped: [], items: [], cursors: {}, ts: now() };
    }
    // 已有在途对账 → 等它完成返回同一结果（不并发重入；定时器 tick 与手动 runOnce 互斥）
    if (inflight) return inflight;
    return doRunOnce();
  }

  /** 批次41-D：心跳 tick——退避窗口内直接跳过；达上限停自动重试后也跳过（只有手动重跑能再拉起来） */
  function tick(): void {
    if (stopped || autoStopped) return;
    if (now() < nextEligibleAt) return; // 处于退避窗口 → 本轮不跑
    void runOnce();
  }

  function arm(): void {
    // 心跳固定在 base intervalMs 上 tick，实际是否起跑由退避门控决定（避免改动注入定时器接口）
    handle = timer.setInterval(tick, intervalMs);
  }

  arm();

  if (opts.runOnStart !== false) {
    void runOnce(); // 启动即对账（首扫全量）
  }

  return {
    stop() {
      stopped = true;
      timer.clearInterval(handle);
    },
    runOnce,
    intervalMs,
    get stopped() {
      return stopped;
    },
    get last() {
      return last;
    },
    get consecutiveFails() {
      return consecutiveFails;
    },
    get autoRetryStopped() {
      return autoStopped;
    },
  };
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

// ─── 与 coreWrite 的桥接（P0 主源：入库走 L0→L6 阶梯） ────────────────────────

export interface CollectorBridgeOpts {
  /** 写入器（注入 coreWrite 封装；避免循环依赖） */
  write: (input: {
    content: string;
    category: string;
    project_id: string;
    source_agent?: string;
    session_id?: string;
  }) => Promise<{ mem_id: string; dedup: { action: string } }>;
  /**
   * 把 item 的 session_key 解析成 canonical `ses_...`。
   * 缺省/未命中时回退旧的 `item.key`（兼容旧调用方与纯内存测试）。
   */
  sessionIdFor?: (item: CollectedItem) => string | undefined;
  /** 审计写口（§4.3 全链路可追溯） */
  audit?: (rec: {
    request_id: string; action: string; ts: number; project_id?: string;
    detail?: Record<string, unknown>;
  }) => Promise<void>;
  project_id?: string;
}

export interface ApplyScanResult {
  /** 真正 new 的条数（dedup 后） */
  written: number;
  /** 批次35：被 L0→L1 质量门拦下的条数（有 filtered 审计留痕，不是丢失） */
  filtered: number;
  /**
   * 2026-12-01：重复条数（本批内重复 + 库里已有完全相同的行）。
   * 采集器二次去重挡下的 + coreWrite 精确去重返回 duplicated 的都算在这里，
   * 它不是失败、也不是丢失——内容已经在库里，不需要再写一遍。
   */
  duplicated: number;
  /** 写入失败条数：调用方必须据此保留旧游标，下一轮重采（去重兜底） */
  failed: number;
  /**
   * 批次41-W：failed 里有多少是「L0 写密钥未解锁」。这类失败**不是 bug**，用户输入管理密码
   * 解锁写密钥就能解决；不拆开就只会看到 failed=N，不知道下一步该做什么（端壳据此把失败原因
   * 判成 l0_locked 并提示解锁）。恒 ≤ failed。
   */
  failed_l0_locked: number;
}

/**
 * 把采集结果写入记忆库 + 审计（source='collector'）。
 * 单条失败不阻塞整批，但必须通过返回值上报 → 调用方不得推进游标。
 */
export async function applyScanToStore(scan: ScanResult, opts: CollectorBridgeOpts): Promise<ApplyScanResult> {
  let written = 0;
  let filtered = 0;
  let duplicated = 0;
  let failed = 0;
  let failedL0Locked = 0;
  const now = Date.now();
  // 2026-12-01 二次去重（用户拍板）：同一批扫描结果里归一化后完全相同的条目只写第一条。
  // 为什么还要这一层：coreWrite 的精确去重是「入库咽喉」兜底，但采集批次常常整段重复
  // （同一份导出文件被反复扫、多站点同文），逐条走 coreWrite 会白跑加密 + 候选比对；
  // 这里先用同一把键在内存里挡掉，审计仍逐条留痕（dedup 记为 pre_batch_duplicate）。
  const seenKeys = new Set<string>();
  for (let i = 0; i < scan.items.length; i++) {
    const item = scan.items[i];
    const category = item.category ?? 'context';
    const itemKey = normalizeExactKey(item.content);
    if (itemKey.length >= EXACT_DEDUP_MIN_KEY && seenKeys.has(itemKey)) {
      duplicated++;
      await opts.audit?.({
        request_id: `req_col_${now}_${item.seq}_dup`,
        action: 'write',
        ts: now,
        project_id: opts.project_id ?? 'P1',
        detail: { source: 'collector', agent: item.agent, dedup: 'pre_batch_duplicate', hash: item.hash },
      });
      continue;
    }
    if (itemKey.length >= EXACT_DEDUP_MIN_KEY) seenKeys.add(itemKey);
    try {
      const r = await opts.write({
        content: item.content,
        category,
        project_id: opts.project_id ?? 'P1',
        source_agent: `collector:${item.agent}`,
        session_id: opts.sessionIdFor?.(item) ?? item.key,
      });
      if (r.dedup.action === 'new') written++;
      else if (r.dedup.action === 'filtered') filtered++; // 质量门拦下：已有 filtered 审计，不是丢失
      else if (r.dedup.action === 'duplicated') duplicated++; // 库里已有完全相同的行（coreWrite 精确去重）
      await opts.audit?.({
        request_id: `req_col_${now}_${item.seq}`,
        action: 'write',
        ts: now,
        project_id: opts.project_id ?? 'P1',
        detail: { source: 'collector', agent: item.agent, dedup: r.dedup.action, mem_id: r.mem_id, hash: item.hash },
      });
      // 每 5 条让出一次事件循环（防逐条 coreWrite 的 await 链 + 内存计算长时间占死主进程）
      if ((i + 1) % 5 === 0) await yieldToEventLoop();
    } catch (e) {
      // 单条失败不阻塞整批（诚实：error 审计留痕 + 失败计数）
      failed++;
      // 批次41-W：锁定失败单独计数——原因不同，用户要做的事完全不同（解锁写密钥 vs 排查写入）
      const l0Locked = isL0LockedError(e);
      if (l0Locked) failedL0Locked++;
      await opts.audit?.({
        request_id: `req_col_${now}_${item.seq}_err`,
        action: 'write',
        ts: now,
        project_id: opts.project_id ?? 'P1',
        detail: {
          source: 'collector', agent: item.agent,
          error: String((e as Error)?.message ?? e),
          ...(l0Locked ? { l0_locked: true } : {}),
        },
      });
      if ((i + 1) % 5 === 0) await yieldToEventLoop();
    }
  }
  return { written, filtered, duplicated, failed, failed_l0_locked: failedL0Locked };
}




