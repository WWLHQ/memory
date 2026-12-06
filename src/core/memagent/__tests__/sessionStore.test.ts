// SessionStore（跨 Agent 会话共享 Phase 1）验收：
//   · 与 SqliteStorage 同库建表，重复扫描不重复建会话/轮次；
//   · 标题/起止时间/轮次数从真实 turn 聚合；
//   · 落库前 sanitizeL1，密文/令牌不落 session_turns；
//   · 列表过滤、分页、详情轮次、摘要更新。
// @vitest-environment node
// （node:sqlite 仅存在于 Node 运行时，jsdom 客户端环境无法打包内建模块）
import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../sqliteStorage.ts';
import { SessionStore } from '../sessionStore.ts';
import type { ScopeAccount } from '../mcpAuth.ts';
import type { SessionTurnInput } from '../sessionTypes.ts';

const dirs: string[] = [];
const storages: SqliteStorage[] = [];

function makeStore(now = 1_000_000): { store: SessionStore; storage: SqliteStorage; dir: string } {
  const dir = join(tmpdir(), `memagent-session-store-${randomUUID()}`);
  dirs.push(dir);
  mkdirSync(dir, { recursive: true });
  const storage = new SqliteStorage(join(dir, 'test.sqlite.db'));
  storages.push(storage);
  let n = 0;
  const store = new SessionStore(storage.getSessionDb(), {
    now: () => now,
    idFactory: () => `TEST${String(++n).padStart(22, '0')}`,
  });
  return { store, storage, dir };
}

function turn(over: Partial<SessionTurnInput> = {}): SessionTurnInput {
  return {
    session_key: 'key-1',
    project_id: 'P1',
    source_agent: 'codex',
    source_locator: 'rollout-a.jsonl',
    seq: 0,
    role: 'user',
    content: '项目背景：跨 Agent 会话共享',
    ts: 1000,
    ...over,
  };
}

afterEach(() => {
  for (const s of storages.splice(0)) {
    try { s.close(); } catch { /* ignore */ }
  }
  for (const d of dirs.splice(0)) {
    try { rmSync(d, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

describe('SessionStore', () => {
  it('追加会话 + 轮次，聚合标题/起止/角色计数', () => {
    const { store } = makeStore();
    const r = store.appendTurns([
      turn({ seq: 0, role: 'user', content: '项目背景：跨 Agent 会话共享', ts: 1000 }),
      turn({ seq: 1, role: 'assistant', content: '已定：复用现有记忆层，不新建库。', ts: 1001 }),
      turn({ seq: 2, role: 'user', content: '下一步做 Phase 1。', ts: 1002 }),
    ]);
    expect(r.sessionsCreated).toBe(1);
    expect(r.turnsInserted).toBe(3);
    expect(r.session_ids).toHaveLength(1);

    const page = store.listSessions({ project_id: 'P1' });
    expect(page.total).toBe(1);
    expect(page.items[0].title).toBe('项目背景：跨 Agent 会话共享');
    expect(page.items[0].turn_count).toBe(3);
    expect(page.items[0].user_turn_count).toBe(2);
    expect(page.items[0].assistant_turn_count).toBe(1);
    expect(page.items[0].started_at).toBe(1000);
    expect(page.items[0].ended_at).toBe(1002);
    expect(page.items[0].visibility).toBe('private');
    expect(page.items[0].summary_source).toBe('none');

    const detail = store.getSession(page.items[0].session_id);
    expect(detail).not.toBeNull();
    expect(detail!.total_turns).toBe(3);
    expect(detail!.turns.map((t) => t.role)).toEqual(['user', 'assistant', 'user']);
    expect(detail!.turns[1].content).toContain('复用现有记忆层');
    expect(detail!.turns[1].turn_id).toBe(`${page.items[0].session_id}_t1`);
  });

  it('连续两轮扫描不重复建会话/轮次（session_key + session_id,seq 幂等）', () => {
    const { store } = makeStore();
    const turns = [
      turn({ seq: 0, role: 'user', content: '重复扫描测试', ts: 1000 }),
      turn({ seq: 1, role: 'assistant', content: '回答只应出现一次', ts: 1001 }),
    ];
    const r1 = store.appendTurns(turns);
    const r2 = store.appendTurns(turns);
    expect(r1.turnsInserted).toBe(2);
    expect(r2.sessionsCreated).toBe(0);
    expect(r2.sessionsUpdated).toBe(1);
    expect(r2.turnsInserted).toBe(0);
    expect(r2.turnsSkipped).toBe(2);
    expect(store.health()).toMatchObject({ sessions: 1, turns: 2 });
  });

  it('先只有 assistant 时用来源兜底标题；后续 user turn 到来再补标题', () => {
    const { store } = makeStore();
    store.appendTurns([turn({ seq: 0, role: 'assistant', content: '我先看一下', ts: 1000 })]);
    let page = store.listSessions();
    expect(page.items[0].title).toBe('rollout-a.jsonl');

    store.appendTurns([turn({ seq: 1, role: 'user', content: '真正的用户目标', ts: 1001 })]);
    page = store.listSessions();
    expect(page.items[0].title).toBe('真正的用户目标');
    expect(page.items[0].turn_count).toBe(2);
  });

  it('落库前 sanitizeL1：令牌不落 session_turns，也不落标题', () => {
    const { store } = makeStore();
    store.appendTurns([
      turn({ seq: 0, role: 'user', content: '请用 Authorization: Bearer supersecrettoken123456 调用', ts: 1000 }),
    ]);
    const page = store.listSessions();
    expect(page.items[0].title).not.toContain('supersecrettoken123456');
    expect(page.items[0].title).toContain('[API_KEY]');
    const detail = store.getSession(page.items[0].session_id);
    expect(detail).not.toBeNull();
    expect(detail!.turns[0].content).toContain('[API_KEY]');
    expect(detail!.turns[0].content).not.toContain('supersecrettoken123456');
  });

  it('列表过滤与分页：project/agent/query/since', () => {
    const { store } = makeStore();
    store.appendTurns([
      turn({ session_key: 'k1', source_agent: 'codex', source_locator: 'a.jsonl', content: 'Alpha 项目', ts: 1000 }),
      turn({ session_key: 'k2', source_agent: 'claude-code', source_locator: 'b.jsonl', content: 'Beta 项目', ts: 2000 }),
      turn({ session_key: 'k3', source_agent: 'codex', source_locator: 'c.jsonl', content: 'Gamma 项目', ts: 3000, project_id: 'P2' }),
    ]);
    expect(store.listSessions({ project_id: 'P1' }).total).toBe(2);
    expect(store.listSessions({ project_id: 'P1', agent: 'codex' }).total).toBe(1);
    expect(store.listSessions({ project_id: 'P1', query: 'Beta' }).items[0].title).toBe('Beta 项目');
    expect(store.listSessions({ project_id: 'P1', since: 1500 }).total).toBe(1);
    const p1 = store.listSessions({ project_id: 'P1', limit: 1, offset: 0 });
    expect(p1.items).toHaveLength(1);
    expect(p1.hasMore).toBe(true);
    const p2 = store.listSessions({ project_id: 'P1', limit: 1, offset: 1 });
    expect(p2.items).toHaveLength(1);
    expect(p2.hasMore).toBe(false);
  });

  it('显式 visibility=project 可建共享会话；后续更新不自动降级/升级', () => {
    const { store } = makeStore();
    store.appendTurns([turn({ visibility: 'project', content: '项目共享会话' })]);
    expect(store.listSessions().items[0].visibility).toBe('project');
    store.appendTurns([turn({ seq: 1, visibility: 'private', role: 'assistant', content: '后续轮次' })]);
    expect(store.listSessions().items[0].visibility).toBe('project');
  });

  it('coverage：按来源 Agent 聚合，排除归档会话', () => {
    const { store } = makeStore();
    store.appendTurns([
      turn({ session_key: 'k1', source_agent: 'claude-code', content: 'a' }),
      turn({ session_key: 'k1', source_agent: 'claude-code', seq: 1, role: 'assistant', content: 'b' }),
      turn({ session_key: 'k2', source_agent: 'codex', content: 'c' }),
    ]);
    const archived = store.listSessions({ agent: 'codex' }).items[0];
    store.updateSharing(archived.session_id, { archived: true });
    const cov = store.coverage();
    expect(cov.find((x) => x.agent === 'claude-code')).toMatchObject({ sessions: 1, turns: 2 });
    expect(cov.find((x) => x.agent === 'codex')).toBeUndefined();
  });

  it('account 过滤：非管理员只看到自己的项目/团队共享与 owner 私有，总数与分页同步重算', () => {
    const { store } = makeStore();
    store.appendTurns([
      turn({ session_key: 'own-private', visibility: 'private', owner_user_id: 'u1', content: 'u1 私有' }),
      turn({ session_key: 'other-private', visibility: 'private', owner_user_id: 'u2', content: 'u2 私有' }),
      turn({ session_key: 'proj', visibility: 'project', owner_user_id: 'u2', content: '项目共享' }),
      turn({ session_key: 'team', visibility: 'team', owner_user_id: 'u2', team_id: 't2', enterprise_id: 'e1', content: '别的团队共享' }),
    ]);
    const account: ScopeAccount = {
      user_id: 'u1', team_id: 't1', enterprise_id: 'e1',
      scope_project_ids: ['*'], kernel_user_id: 'kernel',
    };
    const page = store.listSessions({ account: { ...account }, limit: 1, offset: 0 });
    expect(page.total).toBe(2); // 自己私有 + 项目共享
    expect(page.items).toHaveLength(1);
    expect(page.hasMore).toBe(true);
    const all = store.listSessions({ account: { ...account }, limit: 10 });
    expect(all.items.map((s) => s.session_key).sort()).toEqual(['own-private', 'proj']);
    const privateRow = store.listSessions().items.find((s) => s.session_key === 'own-private')!;
    expect(store.getSession(privateRow.session_id, { account: { ...account } })).not.toBeNull();
    const otherRow = store.listSessions().items.find((s) => s.session_key === 'other-private')!;
    expect(store.getSession(otherRow.session_id, { account: { ...account } })).toBeNull();
  });

  it('setSummary 只更新摘要字段，不改正文/可见性', () => {
    const { store } = makeStore();
    store.appendTurns([turn({ visibility: 'project', content: '摘要测试' })]);
    const id = store.listSessions().items[0].session_id;
    expect(store.setSummary(id, {
      summary_json: '{"schema_version":1}',
      summary_text: '规则摘要',
      summary_version: 1,
      summary_source: 'heuristic',
      summary_confidence: 0.5,
    })).toBe(true);
    const row = store.getSession(id, { includeTurns: false })!.session;
    expect(row.summary_source).toBe('heuristic');
    expect(row.summary_text).toBe('规则摘要');
    expect(row.visibility).toBe('project');
    expect(row.turn_count).toBe(1);
  });
});