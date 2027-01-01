// SessionStore（跨 Agent 会话共享 Phase 1）验收：
//   · 与 SqliteStorage 同库建表，重复扫描不重复建会话/轮次；
//   · 标题/起止时间/轮次数从真实 turn 聚合；
//   · 落库前 sanitizeL1，密文/令牌不落 session_turns；
//   · 列表过滤、分页、详情轮次、摘要更新。
// @vitest-environment node
// （node:sqlite 仅存在于 Node 运行时，jsdom 客户端环境无法打包内建模块）
import { createHash, randomUUID } from 'node:crypto';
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

function sha256(s: string): string {
  return createHash('sha256').update(s, 'utf8').digest('hex');
}

/** 直接写 memories.doc：模拟存量库，不经过 coreWrite/L0。 */
function insertMemoryDoc(storage: SqliteStorage, doc: Record<string, unknown>): void {
  storage.getSessionDb().prepare(
    'INSERT INTO memories (mem_id, project_id, layer, decay_class, doc) VALUES (?, ?, ?, ?, ?)',
  ).run(String(doc.mem_id), String(doc.project_id ?? 'P1'), 'L1', 'warm', JSON.stringify(doc));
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

  it('首个用户消息是注入块时，标题取首个非注入用户消息', () => {
    const { store } = makeStore();
    store.appendTurns([
      turn({ seq: 0, role: 'user', content: '<uploaded_files>\nFiles uploaded by user:\n<file name="a.txt"/>', ts: 1000 }),
      turn({ seq: 1, role: 'assistant', content: '收到', ts: 1001 }),
      turn({ seq: 2, role: 'user', content: '把 SolidWorks 图框批量替换做成一键脚本', ts: 1002 }),
    ]);
    const title = store.listSessions().items[0].title;
    expect(title).toBe('把 SolidWorks 图框批量替换做成一键脚本');
  });

  it('旧标题是插件注入块（<system-reminder>）时，允许被真实用户标题覆盖', () => {
    const { store } = makeStore();
    // 首次只拿到注入块内容（Trae 首条消息就是 system-reminder）
    store.appendTurns([turn({ seq: 0, role: 'user', content: '<system-reminder>\n你是助手\n</system-reminder>', ts: 1000 })]);
    expect(store.listSessions().items[0].title).toContain('system-reminder');

    // 后续拿到真实用户提问：标题必须换成真实提问，不能一直被系统噪音占着
    store.appendTurns([turn({ seq: 1, role: 'user', content: '帮我读取这个文件夹并测试程序', ts: 1001 })]);
    expect(store.listSessions().items[0].title).toBe('帮我读取这个文件夹并测试程序');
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

  // 归属自愈：历史导入（Trae 首批）没带账号 → private + owner=NULL → 成员视角判不可见，
  // 库里明明有会话、覆盖卡却显示 0 会话。再次采集时必须补齐空归属。
  it('归属自愈：owner/租户为空的旧行展示层全员可见；后续采集补齐归属', () => {
    const { store } = makeStore();
    const account: ScopeAccount = {
      user_id: 'u1', team_id: 't1', enterprise_id: 'e1',
      scope_project_ids: ['*'], kernel_user_id: 'u1',
    };
    store.appendTurns([turn({ session_key: 'k-heal', visibility: 'private' })]); // 旧导入：无 owner
    // 2027-01-01 展示层全员可见：旧私有无主行也进覆盖列表
    expect(store.coverage(account).find((c) => c.agent === 'codex')).toMatchObject({ sessions: 1, turns: 1 });
    store.appendTurns([turn({
      session_key: 'k-heal', seq: 1, role: 'assistant', content: '后续轮次',
      owner_user_id: 'u1', team_id: 't1', enterprise_id: 'e1',
    })]);
    expect(store.coverage(account).find((c) => c.agent === 'codex')).toMatchObject({ sessions: 1, turns: 2 });
    expect(store.getSessionByKey('k-heal')!.owner_user_id).toBe('u1');
  });

  it('归属不被覆盖：已有 owner/租户的会话，本机采集不能改归属', () => {
    const { store } = makeStore();
    store.appendTurns([turn({
      session_key: 'k-u9', visibility: 'private',
      owner_user_id: 'u9', team_id: 't9', enterprise_id: 'e9',
    })]);
    store.appendTurns([turn({
      session_key: 'k-u9', seq: 1, role: 'assistant', content: '另一个账号的后续',
      owner_user_id: 'u1', team_id: 't1', enterprise_id: 'e1',
    })]);
    const row = store.getSessionByKey('k-u9')!;
    expect(row.owner_user_id).toBe('u9');
    expect(row.team_id).toBe('t9');
    expect(row.enterprise_id).toBe('e9');
  });

  it('归属自愈（启动迁移）：private+无 owner 的死行补成本机账号；project 行与已有 owner 不动', () => {
    const { store } = makeStore();
    store.appendTurns([
      turn({ session_key: 'dead', visibility: 'private' }),
      turn({ session_key: 'proj-no-owner', visibility: 'project' }),
      turn({ session_key: 'owned', visibility: 'private', owner_user_id: 'u2' }),
    ]);
    expect(store.healUnownedSessions('u1')).toBe(1);
    expect(store.getSessionByKey('dead')!.owner_user_id).toBe('u1');
    expect(store.getSessionByKey('proj-no-owner')!.owner_user_id).toBeUndefined();
    expect(store.getSessionByKey('owned')!.owner_user_id).toBe('u2');
    expect(store.healUnownedSessions('u1')).toBe(0); // 幂等：再跑不重复改
  });

  it('ensureSessions 先分配 canonical ID；后续 appendTurns 复用同一会话、不丢首轮', () => {
    const { store } = makeStore();
    const turns = [
      turn({ session_key: 'k1', seq: 0, content: '首轮目标', ts: 1000 }),
      turn({ session_key: 'k1', seq: 1, role: 'assistant', content: '首轮回答', ts: 1001 }),
      turn({ session_key: 'k2', seq: 0, content: '另一个会话', ts: 1002 }),
    ];
    const ids = store.ensureSessions(turns);
    expect(ids.size).toBe(2);
    expect(store.listSessions().total).toBe(2);
    const firstId = ids.get('k1')!;
    expect(store.getSession(firstId)!.total_turns).toBe(1); // 首轮占位
    store.appendTurns(turns);
    const detail = store.getSession(firstId)!;
    expect(detail.total_turns).toBe(2);
    expect(detail.turns.map((t) => t.content)).toEqual(['首轮目标', '首轮回答']);
  });

  it('旧版 session_id 回填：legacy_key 可解析、getSession 接受旧 ID、mem_id 直链', () => {
    const { store, storage } = makeStore(10_000);
    const oldId = 'claude-code:D--LHQ/project/a.jsonl';
    insertMemoryDoc(storage, {
      mem_id: 'mem_legacy_1', project_id: 'P1', content: '旧会话里的用户目标',
      session_id: oldId, created_at: 1000,
    });
    const r = store.backfillLegacyFromMemories({ ownerUserId: 'u1', teamId: 't1', enterpriseId: 'e1' });
    expect(r.sessions_created).toBe(1);
    expect(r.turns_inserted).toBe(1);

    const ref = store.resolveSessionRef(oldId);
    expect(ref).not.toBeNull();
    expect(ref!.legacy_key).toBe(oldId);
    const detail = store.getSession(oldId);
    expect(detail!.session.session_id).toBe(ref!.session_id);
    expect(detail!.session.legacy).toBe(1);
    expect(detail!.turns[0].mem_id).toBe('mem_legacy_1');
    expect(store.listSessions({ account: {
      user_id: 'u1', team_id: 't1', enterprise_id: 'e1', scope_project_ids: ['*'], kernel_user_id: 'u1',
    } }).items[0].session_id).toBe(ref!.session_id);

    const again = store.backfillLegacyFromMemories({ ownerUserId: 'u1' });
    expect(again.sessions_created).toBe(0);
    expect(store.health()).toMatchObject({ sessions: 1, turns: 1 });

    // C2：不存在的 canonical / 旧 ID 一律如实 null，不把别会话兜底出来。
    expect(store.resolveSessionRef('ses_does_not_exist')).toBeNull();
    expect(store.getSession('agent:missing:file.jsonl')).toBeNull();
  });

  it('linkTurnMemories 用 content_sha + 同一 session_id 回链，不误链其它会话', () => {
    const { store, storage } = makeStore();
    const content = '需要回链的用户轮次';
    store.appendTurns([turn({ session_key: 'k1', content, ts: 1000 })]);
    const sessionId = store.listSessions().items[0].session_id;
    insertMemoryDoc(storage, {
      mem_id: 'mem_link_1', project_id: 'P1', content, sha256: sha256(content),
      session_id: sessionId, created_at: 1000,
    });
    insertMemoryDoc(storage, {
      mem_id: 'mem_other', project_id: 'P1', content, sha256: sha256(content),
      session_id: 'ses_other', created_at: 1001,
    });
    const linked = store.linkTurnMemories([sessionId]);
    expect(linked).toEqual({ linked: 1, unlinked: 0 });
    expect(store.getSession(sessionId)!.turns[0].mem_id).toBe('mem_link_1');
  });

  it('B-24 linkTurnMemories 执行失败时必须带 error，绝不冒充「无需链接」', () => {
    const { store } = makeStore();
    store.appendTurns([turn({ session_key: 'k-err', content: '失败注入' })]);
    const db = (store as unknown as { db: Record<string, unknown> }).db;
    const origExec = db.exec;
    db.exec = () => {
      throw new Error('注入：临时表创建失败');
    };
    try {
      const r = store.linkTurnMemories();
      expect(r.linked).toBe(0);
      expect(r.unlinked).toBe(0);
      expect(r.error).toContain('回链执行失败');
      expect(r.error).toContain('注入：临时表创建失败');
    } finally {
      db.exec = origExec;
    }
    // 还原后恢复正常回链语义（确认注入没有残留）
    const ok = store.linkTurnMemories();
    expect(ok.error).toBeUndefined();
    expect(ok.unlinked).toBe(1);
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

  it('refreshStatuses：按最近活动切 active/idle/closed，error 保持；60 秒内节流', () => {
    const { store, storage } = makeStore(10_000);
    store.appendTurns([
      turn({ session_key: 'active', ts: 10_000, content: '刚活动' }),
      turn({ session_key: 'idle', ts: 10_000 - 6 * 60_000, content: '六分钟前' }),
      turn({ session_key: 'closed', ts: 10_000 - 25 * 60 * 60_000, content: '一天前' }),
      turn({ session_key: 'err', ts: 10_000, content: '异常会话' }),
    ]);
    const err = store.listSessions().items.find((s) => s.session_key === 'err')!;
    storage.getSessionDb().prepare("UPDATE sessions SET status = 'error' WHERE session_id = ?").run(err.session_id);

    const changed = store.refreshStatuses(10_000, true);
    expect(changed).toBeGreaterThan(0);
    const byKey = new Map(store.listSessions().items.map((s) => [s.session_key, s.status]));
    expect(byKey.get('active')).toBe('active');
    expect(byKey.get('idle')).toBe('idle');
    expect(byKey.get('closed')).toBe('closed');
    expect(byKey.get('err')).toBe('error');
    expect(store.refreshStatuses(10_000 + 30_000, false)).toBe(0);
  });

  it('forgetSession：写墓碑并删轮次，幂等；后续同 key 追加不复活', () => {
    const { store, storage } = makeStore(10_000);
    store.appendTurns([
      turn({ session_key: 'k1', seq: 0, content: '要遗忘的会话', ts: 9000 }),
      turn({ session_key: 'k1', seq: 1, role: 'assistant', content: '回答', ts: 9001 }),
    ]);
    const id = store.listSessions().items[0].session_id;
    const r = store.forgetSession(id, { now: 10_000 });
    expect(r).toMatchObject({ session_id: id, turns_deleted: 2, already_forgotten: false });
    expect(store.getSession(id)).toBeNull();
    expect(store.listSessions().total).toBe(0);
    const tomb = store.getSession(id, { includeDeleted: true })!;
    expect(tomb.session.deleted_at).toBe(10_000);
    expect(tomb.session.title).toBe('（已遗忘）');
    expect(tomb.session.summary_json).toBeUndefined();
    expect(tomb.total_turns).toBe(0);
    expect(store.forgetSession(id)).toMatchObject({ already_forgotten: true, turns_deleted: 0 });

    const again = store.appendTurns([turn({ session_key: 'k1', seq: 2, content: '不应复活', ts: 11_000 })]);
    expect(again.turnsInserted).toBe(0);
    expect(store.getSession(id)).toBeNull();
    expect((storage.getSessionDb().prepare('SELECT COUNT(*) AS n FROM session_turns').get() as { n: number }).n).toBe(0);
  });

  it('purgeSessionRetention：过期摘要与原文按天清理，最近会话保留', () => {
    const { store, storage } = makeStore(200 * 86_400_000);
    store.appendTurns([
      turn({ session_key: 'old', ts: 1000, content: '很旧的会话' }),
      turn({ session_key: 'old', seq: 1, role: 'assistant', content: '旧回答', ts: 2000 }),
      turn({ session_key: 'new', ts: 200 * 86_400_000 - 1000, content: '最近的会话' }),
    ]);
    const rows = store.listSessions().items;
    const oldId = rows.find((s) => s.session_key === 'old')!.session_id;
    const newId = rows.find((s) => s.session_key === 'new')!.session_id;
    storage.getSessionDb().prepare(`
      UPDATE sessions SET summary_json = '{}', summary_text = '旧摘要', summary_version = 1,
        summary_source = 'heuristic', summary_at = 1000 WHERE session_id = ?
    `).run(oldId);
    storage.getSessionDb().prepare(`
      UPDATE sessions SET summary_json = '{}', summary_text = '新摘要', summary_version = 1,
        summary_source = 'heuristic', summary_at = ? WHERE session_id = ?
    `).run(200 * 86_400_000, newId);

    const r = store.purgeSessionRetention({ now: 200 * 86_400_000, summaryDays: 180, rawDays: 90 });
    expect(r.summaries_cleared).toBe(1);
    expect(r.turns_deleted).toBe(2);
    expect(store.getSession(oldId, { includeTurns: false })!.session.summary_json).toBeUndefined();
    expect(store.getSession(oldId)!.total_turns).toBe(0);
    expect(store.getSession(newId)!.total_turns).toBe(1);
    expect(store.getSession(newId, { includeTurns: false })!.session.summary_text).toBe('新摘要');
  });

  it('recordSourceHealth：0 新增按天累计，只有真实新增才清零；未扫描源不伪造', () => {
    const { store } = makeStore(10 * 86_400_000);
    expect(store.sourceHealth()).toEqual([]);
    store.recordSourceHealth([{
      agent: 'codex', files_seen: 3, files_changed: 1, turns_new: 0, sessions_new: 0, reason: 'no_new_turns',
    }], 10 * 86_400_000);
    let h = store.sourceHealth()[0];
    expect(h).toMatchObject({ agent: 'codex', zero_streak_days: 1, files_changed: 1, reason: 'no_new_turns' });

    store.recordSourceHealth([{
      agent: 'codex', files_seen: 3, files_changed: 1, turns_new: 2, sessions_new: 1,
    }], 10 * 86_400_000 + 60_000);
    h = store.sourceHealth()[0];
    expect(h.zero_streak_days).toBe(0);
    expect(h.last_nonzero_at).toBe(10 * 86_400_000 + 60_000);

    store.recordSourceHealth([{
      agent: 'codex', files_seen: 3, files_changed: 1, turns_new: 0, sessions_new: 0,
    }], 12 * 86_400_000 + 60_000);
    h = store.sourceHealth()[0];
    expect(h.zero_streak_days).toBe(2);
    expect(store.sourceHealth().find((x) => x.agent === 'claude-code')).toBeUndefined();
  });

  describe('零粘贴交接队列', () => {
    const offer = (over: Record<string, unknown> = {}) => ({
      project_id: 'P1',
      session_ids: ['ses_b', 'ses_a'],
      fingerprint: '77f5514493df',
      objective: '接手跨 Agent 方案',
      source_agent: 'codex',
      ...over,
    });

    it('登记 → 取列表 → 原子领取；领取后不再 pending', () => {
      const { store } = makeStore();
      const created = store.createHandoffOffer(offer());
      expect(created.status).toBe('pending');
      expect(created.session_ids).toEqual(['ses_a', 'ses_b']); // 排序稳定
      expect(store.listHandoffOffers({ project_id: 'P1', status: 'pending' })).toHaveLength(1);

      const taken = store.takeHandoffOffer({ project_id: 'P1', target_agent: 'claude-code' });
      expect(taken?.offer_id).toBe(created.offer_id);
      expect(taken?.status).toBe('taken');
      expect(taken?.taken_by).toBe('claude-code');
      expect(store.takeHandoffOffer({ project_id: 'P1' })).toBeNull(); // 已领走
      expect(store.listHandoffOffers({ status: 'pending' })).toHaveLength(0);
    });

    it('重复登记同一任务幂等（同一 offer_id），objective 变更只改标题', () => {
      const { store } = makeStore();
      const a = store.createHandoffOffer(offer());
      const b = store.createHandoffOffer(offer({ objective: '新目标' }));
      expect(b.offer_id).toBe(a.offer_id);
      expect(b.objective).toBe('新目标');
      expect(store.listHandoffOffers()).toHaveLength(1);
    });

    it('不同指纹 = 不同任务；按项目隔离', () => {
      const { store } = makeStore();
      store.createHandoffOffer(offer());
      store.createHandoffOffer(offer({ fingerprint: 'aaaaaaaaaaaa' }));
      store.createHandoffOffer(offer({ project_id: 'P2' }));
      expect(store.listHandoffOffers({ project_id: 'P1' })).toHaveLength(2);
      expect(store.listHandoffOffers({ project_id: 'P2' })).toHaveLength(1);
      expect(store.takeHandoffOffer({ project_id: 'P2' })?.project_id).toBe('P2');
      expect(store.listHandoffOffers({ project_id: 'P1', status: 'pending' })).toHaveLength(2);
    });

    it('target_agent 不匹配不领取；广播（无 target）谁都可领', () => {
      const { store } = makeStore();
      store.createHandoffOffer(offer({ target_agent: 'codex' }));
      expect(store.takeHandoffOffer({ project_id: 'P1', target_agent: 'claude-code' })).toBeNull();
      expect(store.takeHandoffOffer({ project_id: 'P1', target_agent: 'codex' })?.status).toBe('taken');

      store.createHandoffOffer(offer({ fingerprint: 'bbbbbbbbbbbb', target_agent: undefined }));
      expect(store.takeHandoffOffer({ project_id: 'P1', target_agent: 'any-agent' })?.status).toBe('taken');
    });

    it('B-18：无调用方身份时不得领取定向任务（防绕过目标 Agent 限制）', () => {
      const { store } = makeStore();
      store.createHandoffOffer(offer({ target_agent: 'codex' }));
      // 无 target_agent 的调用方只能领广播任务，定向任务必须拒绝
      expect(store.takeHandoffOffer({ project_id: 'P1' })).toBeNull();
      expect(store.listHandoffOffers({ status: 'pending' })).toHaveLength(1);
      // 有身份且匹配才能领取
      expect(store.takeHandoffOffer({ project_id: 'P1', target_agent: 'codex' })?.status).toBe('taken');
    });

    it('B-19：队首是他 Agent 的定向任务不阻塞后续可领任务（目标过滤下推 SQL）', () => {
      const { store } = makeStore();
      // 先登记定向给 codex 的任务（队首），再登记广播任务
      const targeted = store.createHandoffOffer(offer({ target_agent: 'codex' }));
      const broadcast = store.createHandoffOffer(offer({ fingerprint: 'cccccccccccc', target_agent: undefined }));
      const taken = store.takeHandoffOffer({ project_id: 'P1', target_agent: 'claude-code' });
      expect(taken?.offer_id).toBe(broadcast.offer_id);
      expect(taken?.offer_id).not.toBe(targeted.offer_id);
      // 定向任务仍留在 pending 等 codex 领取
      expect(store.listHandoffOffers({ status: 'pending' }).map((o) => o.offer_id)).toEqual([targeted.offer_id]);
    });

    it('缺字段直接抛错，不写库', () => {
      const { store } = makeStore();
      expect(() => store.createHandoffOffer(offer({ session_ids: [] }))).toThrow();
      expect(store.listHandoffOffers()).toHaveLength(0);
    });
  });
});
describe('R-08：countSessionOwners 与多账号自愈门禁', () => {
  it('owner 去重计数正确；多 owner 时调用方据此跳过 heal（heal 本身保持单用户语义）', () => {
    const { store } = makeStore();
    expect(store.countSessionOwners()).toBe(0);
    store.appendTurns([
      turn({ session_key: 'a', visibility: 'private', owner_user_id: 'u1' }),
      turn({ session_key: 'b', visibility: 'private', owner_user_id: 'u2' }),
      turn({ session_key: 'c', visibility: 'private', owner_user_id: 'u1' }),
    ]);
    expect(store.countSessionOwners()).toBe(2);
    // 模拟 main.ts 的 R-08 门禁：多 owner 不自愈（会话保持 owner NULL=待认领）
    const owners = store.countSessionOwners();
    const healed = owners > 1 ? 0 : store.healUnownedSessions('u1');
    expect(healed).toBe(0);
    // 单用户环境照常自愈
    const store2 = makeStore().store;
    store2.appendTurns([turn({ session_key: 'dead', visibility: 'private' })]);
    const healed2 = store2.countSessionOwners() > 1 ? 0 : store2.healUnownedSessions('u1');
    expect(healed2).toBe(1);
  });
});
