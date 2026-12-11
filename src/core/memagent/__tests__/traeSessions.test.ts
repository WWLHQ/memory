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

  // 2026-12-10 实机回归：Trae 的 history_v2 是「消息版本表」——同一 message_id 随流式输出
  // 被反复重写。旧实现把每行当独立会话，导致 17 个真实会话被拆成 729 条、且 seq 全为 0，
  // 落库时被 INSERT OR IGNORE 吃掉只剩 7 条。这里钉住「按会话聚合 + 只取最后一版」。
  it('history_v2 版本表：同一 message_id 只取最后一版，多行聚合到同一会话', () => {
    const v = (msgs: unknown[]) => JSON.stringify({ raw_messages: msgs }).replace(/'/g, "''");
    const p = sqliteDb([
      `CREATE TABLE history_v2 (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT, message_id TEXT, messages TEXT, created_at INTEGER, deleted_at INTEGER DEFAULT 0)`,
      'CREATE TABLE chat_session (id TEXT, session_id TEXT, session_title TEXT)',
      "INSERT INTO chat_session VALUES ('1', 's1', '读取文件夹并测试程序')",
      // 同一条 assistant 消息的三个版本（流式重写），最后一版才是定稿
      `INSERT INTO history_v2 (session_id, message_id, messages, created_at) VALUES ('s1', 'm1', '${v([{ role: 'user', content: [{ type: 'text', text: '第一条提问' }] }])}', 100)`,
      `INSERT INTO history_v2 (session_id, message_id, messages, created_at) VALUES ('s1', 'm2', '${v([{ role: 'assistant', content: [{ type: 'text', text: '' }] }, { role: 'tool', content: [{ type: 'text', text: '工具输出' }] }])}', 101)`,
      `INSERT INTO history_v2 (session_id, message_id, messages, created_at) VALUES ('s1', 'm2', '${v([{ role: 'assistant', content: [{ type: 'text', text: '最终答复' }] }, { role: 'tool', content: [{ type: 'text', text: '工具输出' }] }])}', 102)`,
      `INSERT INTO history_v2 (session_id, message_id, messages, created_at) VALUES ('s2', 'm3', '${v([{ role: 'user', content: [{ type: 'text', text: '另一个会话' }] }])}', 200)`,
      // 逻辑删除的行必须忽略
      `INSERT INTO history_v2 (session_id, message_id, messages, created_at, deleted_at) VALUES ('s2', 'm4', '${v([{ role: 'assistant', content: [{ type: 'text', text: '已删除内容' }] }])}', 201, 1)`,
    ]);
    const out = readTraeSessions(p);
    expect(out).toHaveLength(2);
    const s1 = out.find((s) => s.session_id === 's1')!;
    expect(s1.title).toBe('读取文件夹并测试程序');
    expect(s1.messages.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(s1.messages.map((m) => m.content)).toEqual(['第一条提问', '最终答复']);
    const s2 = out.find((s) => s.session_id === 's2')!;
    expect(s2.messages.map((m) => m.content)).toEqual(['另一个会话']);
  });
});
