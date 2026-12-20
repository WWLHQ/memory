// 会话日志解析器（批次159 QUAL-07：从 sessionCollector.ts 抽出，仍由 sessionCollector.ts 原样 re-export）
//
// 纯解析函数（输入一行/一整段 → ParsedMessage[]），外加两个只读 SQLite 读取器（Hermes / Zcode）。
// 不持有游标、不写库、不访问网络；采集管线见 sessionCollector.ts。
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { PLUGIN_INJECTION_MARKER } from './recallPrelude.ts';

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
export function findHermesCnDb(home: string): string | null {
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
