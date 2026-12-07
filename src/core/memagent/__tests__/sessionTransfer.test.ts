// P2 跨设备会话包验收：
//   · AES-256-GCM 信封不含明文；错误口令/篡改包明确失败；
//   · 只导摘要 + 脱敏 L1；导入按 session_key 合并，不重复写入已有轮次；
//   · 遗忘墓碑拒绝复活；team 无团队归属时降级 private；
//   · 越权项目整包拒绝。
// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../sqliteStorage.ts';
import { SessionStore } from '../sessionStore.ts';
import { exportSessionPack, importSessionPack } from '../sessionTransfer.ts';
import type { SessionTurnInput } from '../sessionTypes.ts';
import type { ScopeAccount } from '../mcpAuth.ts';

const NOW = 1_800_000_000_000;
const dirs: string[] = [];
const storages: SqliteStorage[] = [];

function makeStore(): { store: SessionStore; storage: SqliteStorage } {
  const dir = join(tmpdir(), `memagent-session-transfer-${randomUUID()}`);
  dirs.push(dir);
  mkdirSync(dir, { recursive: true });
  const storage = new SqliteStorage(join(dir, 'test.sqlite.db'));
  storages.push(storage);
  let n = 0;
  const store = new SessionStore(storage.getSessionDb(), {
    now: () => NOW,
    idFactory: () => `TRF${String(++n).padStart(22, '0')}`,
  });
  return { store, storage };
}

function turn(over: Partial<SessionTurnInput> = {}): SessionTurnInput {
  return {
    session_key: 'key-a',
    project_id: 'P1',
    source_agent: 'codex',
    source_locator: 'a.jsonl',
    owner_user_id: 'u1',
    team_id: 't1',
    enterprise_id: 'e1',
    visibility: 'private',
    seq: 0,
    role: 'user',
    content: '跨 Agent 会话包：只导出脱敏 L1。',
    ts: NOW - 60_000,
    ...over,
  };
}

function seed(store: SessionStore): { a: string; b: string } {
  const r = store.appendTurns([
    turn({ session_key: 'a', seq: 0, content: '会话 A 目标：导出摘要与脱敏轮次。' }),
    turn({ session_key: 'a', seq: 1, role: 'assistant', content: '会话 A 回答：不导出 L0 密文。' }),
    turn({
      session_key: 'b', source_agent: 'claude-code', source_locator: 'b.jsonl',
      visibility: 'team', seq: 0, content: '会话 B 目标：跨设备合并。',
    }),
  ]);
  expect(r.session_ids.length).toBe(2);
  return { a: store.getSessionByKey('a')!.session_id, b: store.getSessionByKey('b')!.session_id };
}

const U1: ScopeAccount = {
  user_id: 'u1', team_id: 't1', enterprise_id: 'e1', scope_project_ids: ['P1'], kernel_user_id: 'u1',
};

afterEach(() => {
  for (const s of storages.splice(0)) {
    try { s.close(); } catch { /* ignore */ }
  }
  for (const d of dirs.splice(0)) {
    try { rmSync(d, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

describe('跨设备会话包（P2）', () => {
  it('导出 AES 信封不含明文；同库导入合并且不重复写轮次', () => {
    const src = makeStore();
    seed(src.store);
    const pack = exportSessionPack(src.store, U1, { project_id: 'P1', password: 'correct-horse-1', now: NOW });
    expect(pack).toMatchObject({ ok: true, sessions: 2, turns: 3 });
    expect(pack.filename.endsWith('.memsession.json')).toBe(true);
    expect(pack.json).not.toContain('会话 A 目标');
    expect(pack.json).not.toContain('key-a');
    expect(pack.json).not.toContain('a.jsonl');
    expect(JSON.parse(pack.json)).toMatchObject({
      format: 'mam.session.pack', version: 1, kdf: 'scrypt', cipher: 'aes-256-gcm',
    });

    const dst = makeStore();
    const first = importSessionPack(dst.store, U1, pack.json, 'correct-horse-1');
    expect(first).toMatchObject({ ok: true, imported: 2, merged: 0, skipped: 0, turns_imported: 3 });
    expect(dst.store.listSessions({ project_id: 'P1' }).total).toBe(2);
    expect(dst.store.health()).toMatchObject({ sessions: 2, turns: 3 });
    expect(dst.store.listSessions().items.find((s) => s.session_key === 'b')!.visibility).toBe('team');

    const second = importSessionPack(dst.store, U1, pack.json, 'correct-horse-1');
    expect(second).toMatchObject({ imported: 0, merged: 2, turns_imported: 0 });
    expect(dst.store.health()).toMatchObject({ sessions: 2, turns: 3 });
    // 导入不写 memories 表，也不触发 L0。
    expect((dst.storage.getSessionDb().prepare('SELECT COUNT(*) AS n FROM memories').get() as { n: number }).n).toBe(0);
  });

  it('错误口令 / 篡改密文 / 口令过短都明确失败，不泄露明文', () => {
    const src = makeStore();
    seed(src.store);
    expect(() => exportSessionPack(src.store, U1, { project_id: 'P1', password: 'short' }))
      .toThrow('至少 8 个字符');
    const pack = exportSessionPack(src.store, U1, { project_id: 'P1', password: 'correct-horse-1' });
    const dst = makeStore();
    expect(() => importSessionPack(dst.store, U1, pack.json, 'wrong-horse-12')).toThrow('口令错误或会话包已损坏');

    const env = JSON.parse(pack.json) as { data: string };
    const raw = Buffer.from(env.data, 'base64');
    raw[0] ^= 0xff;
    env.data = raw.toString('base64');
    expect(() => importSessionPack(dst.store, U1, JSON.stringify(env), 'correct-horse-1'))
      .toThrow('口令错误或会话包已损坏');
    expect(() => importSessionPack(dst.store, U1, 'not-json', 'correct-horse-1'))
      .toThrow('不是合法 JSON');
  });

  it('遗忘墓碑拒绝复活；越权项目整包拒绝', () => {
    const src = makeStore();
    seed(src.store);
    const pack = exportSessionPack(src.store, U1, { project_id: 'P1', password: 'correct-horse-1' });
    expect(pack.sessions).toBe(2);

    const dst = makeStore();
    dst.store.appendTurns([turn({ session_key: 'a', seq: 0, content: '本地旧会话' })]);
    const localA = dst.store.getSessionByKey('a')!;
    dst.store.forgetSession(localA.session_id);
    const out = importSessionPack(dst.store, U1, pack.json, 'correct-horse-1');
    expect(out).toMatchObject({ imported: 1, merged: 0, skipped: 1 });
    expect(out.warnings.some((w) => w.includes('拒绝复活'))).toBe(true);
    expect(dst.store.getSession(localA.session_id)).toBeNull();

    const outsider: ScopeAccount = { ...U1, scope_project_ids: ['P2'] };
    expect(() => exportSessionPack(src.store, outsider, { project_id: 'P1', password: 'correct-horse-1' }))
      .toThrow('作用域不含项目');
  });

  it('team 会话导入到无团队账号时降级 private 并告警', () => {
    const src = makeStore();
    seed(src.store);
    const pack = exportSessionPack(src.store, U1, { project_id: 'P1', password: 'correct-horse-1' });
    const dst = makeStore();
    const solo: ScopeAccount = {
      user_id: 'u1', scope_project_ids: ['P1'], kernel_user_id: 'u1',
    };
    const out = importSessionPack(dst.store, solo, pack.json, 'correct-horse-1');
    expect(out.warnings.some((w) => w.includes('降级 private'))).toBe(true);
    const b = dst.store.listSessions().items.find((s) => s.session_key === 'b')!;
    expect(b.visibility).toBe('private');
    expect(b.project_id).toBe('P1');
  });
});
