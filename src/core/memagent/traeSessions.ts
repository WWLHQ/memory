// Trae CN 会话读取（解密后的明文 SQLite → ParsedMessage[]）。
//
// 边界：只读取解密库里的会话/轮次，不解密、不采集其它表、不碰凭据。
// 表结构以 Trae CN 实测为准：
//   · history_v2 是**消息版本表**——同一 message_id 会随着流式输出/工具调用被反复重写，
//     真实会话在 chat_session（标题列名为 session_title），两者用 session_id 关联。
//     因此必须「按会话聚合 + 每个 message_id 只取最后一版」，否则会把同一会话拆成上百个
//     假会话、且每条轮次 seq 都从 0 开始（落库时被 INSERT OR IGNORE 吃掉，只剩 1 条）。
//   · 旧库/精简库没有 message_id 时退化为按 rowid 顺序读。
// 字段缺失时跳过，不伪造消息。用 node:sqlite 动态内置模块，不引入外部依赖。

import type { ParsedMessage } from './sessionCollector.ts';

export interface TraeSession {
  session_id: string;
  title?: string;
  messages: ParsedMessage[];
}

const RAW_MESSAGES_FALLBACK_LIMIT = 20000;

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((b) => {
        if (!b || typeof b !== 'object') return '';
        const blk = b as { type?: unknown; text?: unknown; content?: unknown };
        if (typeof blk.text === 'string' && (blk.type === 'text' || blk.type === undefined)) return blk.text;
        if (typeof blk.content === 'string') return blk.content;
        return '';
      })
      .filter(Boolean)
      .join('\n');
  }
  return '';
}

function roleOf(raw: unknown): ParsedMessage['role'] | null {
  const r = String(raw ?? '').toLowerCase();
  if (r === 'user' || r === 'human' || r === 'user_input') return 'user';
  if (r === 'assistant' || r === 'ai' || r === 'model' || r === 'llm_default') return 'assistant';
  return null;
}

function tsOf(raw: unknown): number | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw > 1e12 ? raw : raw * 1000;
  if (typeof raw === 'string' && raw.trim()) {
    const n = Number(raw);
    if (Number.isFinite(n)) return n > 1e12 ? n : n * 1000;
    const t = Date.parse(raw);
    if (Number.isFinite(t)) return t;
  }
  return undefined;
}

/** 从一条 history_v2 行的 messages 字段取出消息数组；结构不符如实返回 null。 */
function messagesOfRow(payload: unknown): unknown[] | null {
  let parsed: unknown = payload;
  if (typeof parsed === 'string') {
    try { parsed = JSON.parse(parsed); } catch { return null; }
  }
  if (Array.isArray(parsed)) return parsed;
  if (parsed && typeof parsed === 'object') {
    const arr = (parsed as { raw_messages?: unknown }).raw_messages;
    if (Array.isArray(arr)) return arr;
  }
  return null;
}

/**
 * 从解密后的库读会话。
 * 优先 history_v2（按会话聚合 + 每 message_id 取最后一版），缺则回退 chat_turn。
 */
export function readTraeSessions(dbPath: string): TraeSession[] {
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const tables = new Set(
      (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name?: unknown }>)
        .map((r) => String(r.name ?? '')),
    );
    const columnSet = (table: string): Set<string> => new Set(
      (db.prepare(`PRAGMA table_info('${table}')`).all() as Array<{ name?: unknown }>)
        .map((r) => String(r.name ?? '')),
    );
    // Trae 的会话标题在 chat_session.session_title（旧版可能叫 title）。
    const titles = new Map<string, string>();
    if (tables.has('chat_session')) {
      const cols = columnSet('chat_session');
      const titleCol = cols.has('session_title') ? 'session_title' : (cols.has('title') ? 'title' : '');
      if (cols.has('session_id') && titleCol) {
        const rows = db.prepare(`SELECT session_id AS sid, ${titleCol} AS t FROM chat_session`).all() as Array<Record<string, unknown>>;
        for (const r of rows) {
          const sid = String(r.sid ?? '');
          const t = typeof r.t === 'string' ? r.t.trim() : '';
          if (sid && t) titles.set(sid, t);
        }
      }
    }

    const out: TraeSession[] = [];

    // 路径 A：history_v2（消息版本表）
    if (tables.has('history_v2')) {
      const cols = columnSet('history_v2');
      const hasVersions = cols.has('message_id') && cols.has('id') && cols.has('session_id');
      const outerAlive = cols.has('deleted_at') ? 'h.deleted_at = 0' : '1 = 1';
      const sql = hasVersions
        // 同一 message_id 的所有版本里只取最后一版（MAX(id)），再按会话内顺序回放。
        ? `SELECT h.session_id AS sid, h.messages AS payload, h.created_at AS ts
             FROM history_v2 h
             JOIN (
               SELECT session_id, message_id, MAX(id) AS max_id
                 FROM history_v2
                WHERE ${cols.has('deleted_at') ? 'deleted_at = 0' : '1 = 1'}
                GROUP BY session_id, message_id
             ) k
               ON k.session_id = h.session_id
              AND k.message_id = h.message_id
              AND k.max_id = h.id
            WHERE ${outerAlive}
            ORDER BY h.session_id, h.id`
        : `SELECT session_id AS sid, messages AS payload, NULL AS ts
             FROM history_v2 ORDER BY rowid LIMIT ${RAW_MESSAGES_FALLBACK_LIMIT}`;

      const rows = db.prepare(sql).all() as Array<Record<string, unknown>>;
      const bySid = new Map<string, ParsedMessage[]>();
      const order: string[] = [];
      for (const row of rows) {
        const sid = String(row.sid ?? '').trim();
        if (!sid) continue;
        const arr = messagesOfRow(row.payload);
        if (!arr) continue;
        let list = bySid.get(sid);
        if (!list) { list = []; bySid.set(sid, list); order.push(sid); }
        const rowTs = tsOf(row.ts);
        for (const m of arr) {
          if (!m || typeof m !== 'object') continue;
          const item = m as Record<string, unknown>;
          const role = roleOf(item.role ?? item.type);
          if (!role) continue;
          const content = textOf(item.content ?? item.message ?? item.text);
          if (content.trim() === '') continue;
          // 同一版本行里可能重复出现完全相同的一条（流式重写），只保留一次。
          const prev = list[list.length - 1];
          if (prev && prev.role === role && prev.content === content) continue;
          const ts = tsOf(item.timestamp ?? item.created_at ?? item.createdAt ?? item.time) ?? rowTs;
          list.push({ role, content, ...(ts !== undefined ? { ts } : {}) });
        }
      }
      for (const sid of order) {
        const messages = bySid.get(sid);
        if (!messages || messages.length === 0) continue;
        const title = titles.get(sid);
        out.push({ session_id: sid, ...(title ? { title } : {}), messages });
      }
      if (out.length > 0) return out;
    }

    // 路径 B：chat_session + chat_turn（chat_turn.session_id 是文本会话 id，不是自增主键）
    if (tables.has('chat_session') && tables.has('chat_turn')) {
      const sessionCols = columnSet('chat_session');
      const sessions = db.prepare('SELECT * FROM chat_session LIMIT 2000').all() as Array<Record<string, unknown>>;
      const turns = db.prepare('SELECT * FROM chat_turn LIMIT 20000').all() as Array<Record<string, unknown>>;
      const bySession = new Map<string, ParsedMessage[]>();
      for (const t of turns) {
        const sid = String(t.session_id ?? '');
        if (!sid) continue;
        let payload: unknown = t.context ?? t.messages ?? t.content;
        if (typeof payload === 'string') {
          try { payload = JSON.parse(payload); } catch { payload = t.context ?? t.messages ?? t.content; }
        }
        // 轮次可能带 user/assistant 两条：message / persist_user_message_context
        const candidates: Array<{ role: unknown; content: unknown; ts?: unknown }> = [
          { role: t.role, content: payload, ts: t.created_at ?? t.updated_at },
        ];
        if (payload && typeof payload === 'object') {
          const p = payload as Record<string, unknown>;
          if (p.message !== undefined) candidates.push({ role: 'assistant', content: p.message, ts: p.timestamp });
          if (p.user_message !== undefined) candidates.push({ role: 'user', content: p.user_message, ts: p.timestamp });
          if (p.persist_user_message_context !== undefined) {
            candidates.push({ role: 'user', content: p.persist_user_message_context, ts: p.timestamp });
          }
        }
        const list = bySession.get(sid) ?? [];
        for (const c of candidates) {
          const role = roleOf(c.role);
          if (!role) continue;
          const content = textOf(c.content);
          if (content.trim() === '') continue;
          const ts = tsOf(c.ts);
          list.push({ role, content, ...(ts !== undefined ? { ts } : {}) });
        }
        bySession.set(sid, list);
      }
      for (const s of sessions) {
        // 优先文本 session_id；只有老库没有该列时才退回 id。
        const sid = String((sessionCols.has('session_id') ? s.session_id : s.id) ?? '');
        if (!sid) continue;
        const messages = bySession.get(sid);
        if (!messages || messages.length === 0) continue;
        const title = typeof s.title === 'string' && s.title.trim() ? s.title.trim() : '';
        out.push({
          session_id: sid,
          ...(title ? { title } : {}),
          messages,
        });
      }
    }
    return out;
  } finally {
    db.close();
  }
}
