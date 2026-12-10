// Trae CN 会话读取（解密后的明文 SQLite → ParsedMessage[]）。
//
// 边界：只读取解密库里的会话/轮次，不解密、不采集其它表、不碰凭据。
// 表结构以 Trae CN 实测（chat_session / chat_turn / history_v2）为准；
// 字段缺失时跳过该会话，不伪造消息。用 node:sqlite 动态内置模块，不引入外部依赖。

import type { ParsedMessage } from './sessionCollector.ts';

export interface TraeSession {
  session_id: string;
  title?: string;
  messages: ParsedMessage[];
}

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

/**
 * 从解密后的库读会话。
 * 优先 history_v2（完整 raw_messages JSON），缺则回退 chat_turn（context/messages）。
 */
export function readTraeSessions(dbPath: string): TraeSession[] {
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const tables = new Set(
      (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name?: unknown }>)
        .map((r) => String(r.name ?? '')),
    );
    const out: TraeSession[] = [];

    // 路径 A：history_v2（raw_messages JSON）
    if (tables.has('history_v2')) {
      const rows = db.prepare('SELECT * FROM history_v2 LIMIT 5000').all() as Array<Record<string, unknown>>;
      for (const row of rows) {
        const sid = String(row.session_id ?? row.id ?? row.turn_id ?? '');
        const raw = row.messages ?? row.raw_messages ?? row.context;
        let payload: unknown = raw;
        if (typeof payload === 'string') {
          try { payload = JSON.parse(payload); } catch { continue; }
        }
        const arr = Array.isArray(payload)
          ? payload
          : (payload && typeof payload === 'object' ? (payload as { raw_messages?: unknown }).raw_messages : null);
        if (!Array.isArray(arr)) continue;
        const messages: ParsedMessage[] = [];
        for (const m of arr) {
          if (!m || typeof m !== 'object') continue;
          const item = m as Record<string, unknown>;
          const role = roleOf(item.role ?? item.type);
          if (!role) continue;
          const content = textOf(item.content ?? item.message ?? item.text);
          if (content.trim() === '') continue;
          const ts = tsOf(item.timestamp ?? item.created_at ?? item.createdAt ?? item.time);
          messages.push({ role, content, ...(ts !== undefined ? { ts } : {}) });
        }
        if (messages.length > 0) {
          out.push({
            session_id: sid || `history_${out.length + 1}`,
            ...(typeof row.title === 'string' && row.title.trim() ? { title: row.title.trim() } : {}),
            messages,
          });
        }
      }
      if (out.length > 0) return out;
    }

    // 路径 B：chat_session + chat_turn
    if (tables.has('chat_session') && tables.has('chat_turn')) {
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
        const sid = String(s.id ?? s.session_id ?? '');
        if (!sid) continue;
        const messages = bySession.get(sid);
        if (!messages || messages.length === 0) continue;
        out.push({
          session_id: sid,
          ...(typeof s.title === 'string' && s.title.trim() ? { title: s.title.trim() } : {}),
          messages,
        });
      }
    }
    return out;
  } finally {
    db.close();
  }
}
