// @vitest-environment node
// Trae 解密库会话读取验收：history_v2 完整 JSON 与 chat_turn 回退两条路径，字段缺失不伪造。
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { readTraeSessions } from '../traeSessions.ts';

const dirs: string[] = [];
function sqliteDb(sqls: string[]): string {
  const d = join(tmpdir(), `trae-sessions-${Math.random().toString(36).slice(2)}`);
  mkdirSync(d, { recursive: true });
  dirs.push(d);
  const p = join(d, 'plain.db');
  const db = new DatabaseSync(p);
  for (const s of sqls) db.exec(s);
  db.close();
  return p;
}
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

describe('readTraeSessions', () => {
  it('history_v2：从 raw_messages 提取 user/assistant 文本，跳过 tool/空消息', () => {
    const p = sqliteDb([
      'CREATE TABLE history_v2 (session_id TEXT, messages TEXT)',
      `INSERT INTO history_v2 VALUES ('s1', '${JSON.stringify({
        raw_messages: [
          { role: 'user', content: [{ type: 'text', text: '你好' }] },
          { role: 'assistant', content: [{ type: 'text', text: '收到' }] },
          { role: 'tool', content: [{ type: 'text', text: 'tool output' }] },
          { role: 'user', content: [] },
        ],
      }).replace(/'/g, "''")}')`,
    ]);
    const out = readTraeSessions(p);
    expect(out).toHaveLength(1);
    expect(out[0].session_id).toBe('s1');
    expect(out[0].messages.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(out[0].messages.map((m) => m.content)).toEqual(['你好', '收到']);
  });

  it('chat_turn 回退：无 history_v2 时按 session_id 汇聚轮次', () => {
    const p = sqliteDb([
      'CREATE TABLE chat_session (id TEXT, title TEXT)',
      'CREATE TABLE chat_turn (session_id TEXT, context TEXT)',
      "INSERT INTO chat_session VALUES ('s2', '会话二')",
      `INSERT INTO chat_turn VALUES ('s2', '${JSON.stringify({ message: '回答A', user_message: '提问A' }).replace(/'/g, "''")}')`,
    ]);
    const out = readTraeSessions(p);
    expect(out).toHaveLength(1);
    expect(out[0].title).toBe('会话二');
    expect(out[0].messages.some((m) => m.role === 'user' && m.content === '提问A')).toBe(true);
    expect(out[0].messages.some((m) => m.role === 'assistant' && m.content === '回答A')).toBe(true);
  });

  it('空库/无会话表：返回空数组，不伪造', () => {
    const p = sqliteDb(['CREATE TABLE unrelated (x TEXT)']);
    expect(readTraeSessions(p)).toEqual([]);
  });
});
