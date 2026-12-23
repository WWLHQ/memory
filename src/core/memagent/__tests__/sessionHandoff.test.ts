// 交接包（Phase 2）验收：
//   · 项目背景 + 决策/待办/未决/关键文件 + [S1] 证据能回到真实 turn；
//   · team 非 owner 只拿摘要，绝不把逐轮正文拼进证据；owner/admin 才可读轮次；
//   · 他人 private 会话不出现，但要有数量告警；
//   · 预算裁剪如实写 omitted，不超预算；背景卡 12 条 / 800t。
// @vitest-environment node
// （node:sqlite 仅存在于 Node 运行时）
import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../sqliteStorage.ts';
import { SessionStore } from '../sessionStore.ts';
import type { SessionTurnInput } from '../sessionTypes.ts';
import type { ScopeAccount } from '../mcpAuth.ts';
import type { Memory } from '../types.ts';
import { buildHandoffPack, buildProjectBackground } from '../sessionHandoff.ts';
import { summarizeSession } from '../sessionSummary.ts';

const NOW = 1_800_000_000_000;
const U1: ScopeAccount = { user_id: 'u1', team_id: 't1', enterprise_id: 'e1', scope_project_ids: ['P1'] };
const U2: ScopeAccount = { user_id: 'u2', team_id: 't1', enterprise_id: 'e1', scope_project_ids: ['P1'] };

const dirs: string[] = [];
const storages: SqliteStorage[] = [];

function makeStore(): { store: SessionStore; storage: SqliteStorage } {
  const dir = join(tmpdir(), `memagent-session-handoff-${randomUUID()}`);
  dirs.push(dir);
  mkdirSync(dir, { recursive: true });
  const storage = new SqliteStorage(join(dir, 'test.sqlite.db'));
  storages.push(storage);
  let n = 0;
  const store = new SessionStore(storage.getSessionDb(), {
    now: () => NOW,
    idFactory: () => `SES${String(++n).padStart(22, '0')}`,
  });
  return { store, storage };
}

function turn(over: Partial<SessionTurnInput> = {}): SessionTurnInput {
  return {
    session_key: 'key-a',
    project_id: 'P1',
    source_agent: 'deepseek-harness',
    source_locator: 'session-a.jsonl',
    owner_user_id: 'u1',
    team_id: 't1',
    enterprise_id: 'e1',
    visibility: 'private',
    seq: 0,
    role: 'user',
    content: '',
    ts: NOW - 60_000,
    ...over,
  };
}

function seed(store: SessionStore, over: {
  key: string;
  owner?: string;
  visibility?: 'private' | 'project' | 'team';
  agent?: string;
  first?: string;
  second?: string;
  third?: string;
  turns?: number;
} = { key: 'a' }): string {
  const first = over.first
    ?? '项目：跨 Agent 会话共享。已定：复用现有记忆层，不新建第二个库。';
  const second = over.second
    ?? '下一步：实现 src/core/memagent/sessionHandoff.ts 与 src/core/memagent/sessionStore.ts。';
  const third = over.third
    ?? '待确认：首批 Agent 是否包含 Cursor？不能泄露 L0 密文。';
  const list: SessionTurnInput[] = [
    turn({
      session_key: over.key,
      source_agent: over.agent ?? 'deepseek-harness',
      source_locator: `${over.key}.jsonl`,
      owner_user_id: over.owner ?? 'u1',
      visibility: over.visibility ?? 'private',
      seq: 0,
      role: 'user',
      content: first,
      ts: NOW - 60_000,
    }),
    turn({
      session_key: over.key,
      source_agent: over.agent ?? 'deepseek-harness',
      source_locator: `${over.key}.jsonl`,
      owner_user_id: over.owner ?? 'u1',
      visibility: over.visibility ?? 'private',
      seq: 1,
      role: 'assistant',
      content: second,
      ts: NOW - 59_000,
    }),
    turn({
      session_key: over.key,
      source_agent: over.agent ?? 'deepseek-harness',
      source_locator: `${over.key}.jsonl`,
      owner_user_id: over.owner ?? 'u1',
      visibility: over.visibility ?? 'private',
      seq: 2,
      role: 'user',
      content: third,
      ts: NOW - 58_000,
    }),
  ];
  const wanted = Math.max(1, Math.min(3, over.turns ?? 3));
  const r = store.appendTurns(list.slice(0, wanted));
  return r.session_ids[0];
}

function mem(over: Partial<Memory> = {}): Memory {
  return {
    mem_id: 'mem_dec_1',
    project_id: 'P1',
    enterprise_id: 'e1',
    team_id: 't1',
    category: 'decision',
    layer: 'L2',
    content: '已定：复用现有记忆层，不新建第二个库。',
    embedding: [1, 0],
    decay_class: 'hot',
    pinned: true,
    locked: false,
    version: 1,
    created_at: NOW - 1000,
    updated_at: NOW - 1000,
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

describe('交接包（Phase 2）', () => {
  it('A 会话 → B 交接：背景、决策、待办、未决、关键文件与 [S1] 证据齐全', async () => {
    const { store, storage } = makeStore();
    const sid = seed(store, { key: 'a', owner: 'u1', visibility: 'project', agent: 'deepseek-harness' });
    await storage.putMemory(mem());
    const summary = await summarizeSession(store, sid, { useLlm: false });
    expect(summary?.source).toBe('heuristic');

    const pack = await buildHandoffPack(store, storage, U1, {
      project_id: 'P1',
      target_agent: 'claude-code',
      query: '跨 Agent 会话共享',
      budget_tokens: 2500,
    }, { now: NOW });

    expect(pack.ok).toBe(true);
    expect(pack.project_id).toBe('P1');
    expect(pack.target_agent).toBe('claude-code');
    expect(pack.sessions.some((s) => s.session_id === sid)).toBe(true);
    expect(pack.project_snapshot.background.map((x) => x.mem_id)).toContain('mem_dec_1');
    expect(pack.decisions.some((x) => x.text.includes('复用现有记忆层'))).toBe(true);
    expect(pack.open_tasks.some((x) => x.text.includes('实现 src/core/memagent/sessionHandoff.ts'))).toBe(true);
    expect(pack.open_questions.some((x) => x.includes('首批 Agent'))).toBe(true);
    expect(pack.key_files.map((x) => x.path)).toEqual(expect.arrayContaining([
      'src/core/memagent/sessionHandoff.ts',
      'src/core/memagent/sessionStore.ts',
    ]));
    expect(pack.evidence.length).toBeGreaterThan(0);
    expect(pack.evidence[0].id).toBe('S1');
    expect(pack.evidence.every((e) => e.session_id === sid && e.turn_id.startsWith(`${sid}_t`))).toBe(true);
    expect(pack.markdown).toContain('[SESSION_PACK_V1]');
    expect(pack.markdown).toContain('[S1]');
    expect(pack.markdown).toContain('未决：');
    expect(pack.token_estimate).toBeLessThanOrEqual(2500);
  });

  it('team 非 owner 只拿摘要：不返回逐轮证据；owner 可读自己的 team 轮次', async () => {
    const { store, storage } = makeStore();
    const sid = seed(store, { key: 'team-a', owner: 'u2', visibility: 'team', agent: 'qoder-cn' });
    await summarizeSession(store, sid, { useLlm: false });

    const nonOwner = await buildHandoffPack(store, storage, U1, {
      project_id: 'P1', session_ids: [sid],
    }, { now: NOW });
    expect(nonOwner.sessions.map((s) => s.session_id)).toContain(sid);
    expect(nonOwner.decisions.some((x) => x.text.includes('复用现有记忆层'))).toBe(true);
    expect(nonOwner.evidence).toHaveLength(0);
    expect(nonOwner.warnings.some((w) => w.code === 'team_summary_only' && w.session_id === sid)).toBe(true);

    const owner = await buildHandoffPack(store, storage, U2, {
      project_id: 'P1', session_ids: [sid],
    }, { now: NOW });
    expect(owner.evidence.length).toBeGreaterThan(0);
    expect(owner.evidence.every((e) => e.session_id === sid)).toBe(true);
    expect(owner.warnings.some((w) => w.code === 'team_summary_only')).toBe(false);
  });

  it('他人 private 会话不出现，但以数量告警；不泄露 id/标题', async () => {
    const { store, storage } = makeStore();
    const own = seed(store, { key: 'own', owner: 'u1', visibility: 'private' });
    const hidden = seed(store, {
      key: 'hidden',
      owner: 'u2',
      visibility: 'private',
      first: '这是一个不应被交接的私有会话标题',
    });
    await summarizeSession(store, own, { useLlm: false });
    await summarizeSession(store, hidden, { useLlm: false });
    store.recordSourceHealth([{
      agent: 'broken-source', files_seen: 1, files_changed: 0, turns_new: 0, reason: '目录不存在',
    }], NOW);

    const pack = await buildHandoffPack(store, storage, U1, { project_id: 'P1' }, { now: NOW });
    expect(pack.sessions.map((s) => s.session_id)).not.toContain(hidden);
    expect(pack.sessions.map((s) => s.session_id)).toContain(own);
    const warning = pack.warnings.find((w) => w.code === 'private_sessions_skipped');
    expect(warning).toBeDefined();
    expect(warning!.message).not.toContain(hidden);
    expect(pack.warnings.some((w) => w.code === 'source_unavailable')).toBe(true);
    expect(pack.markdown).not.toContain('不应被交接的私有会话标题');
  });

  it('B-21：显式 session_ids 超过旧 2000 条窗口仍精确命中可见项，并拒绝隐藏项且不泄露内容', async () => {
    const { store, storage } = makeStore();
    const visible = seed(store, {
      key: 'old-visible',
      owner: 'u1',
      visibility: 'private',
      first: '超窗口仍可交接的可见目标',
      turns: 1,
    });
    const secret = 'HIDDEN-OWNER-SECRET-TITLE-AND-BODY-R08-B21';
    const hidden = seed(store, {
      key: 'old-hidden',
      owner: 'u2',
      visibility: 'private',
      first: secret,
      turns: 1,
    });
    const bulk: SessionTurnInput[] = [];
    for (let i = 0; i < 2401; i++) {
      bulk.push(turn({
        session_key: `newer-${i}`,
        source_locator: `newer-${i}.jsonl`,
        owner_user_id: 'u1',
        visibility: 'private',
        seq: 0,
        content: `较新的可见会话 ${i}`,
        ts: NOW - 10_000 + i,
      }));
    }
    store.appendTurns(bulk);

    const pack = await buildHandoffPack(store, storage, U1, {
      project_id: 'P1',
      session_ids: [visible, hidden],
    }, { now: NOW });

    expect(pack.sessions.map((s) => s.session_id)).toContain(visible);
    expect(pack.sessions.map((s) => s.session_id)).not.toContain(hidden);
    expect(pack.warnings.some((w) => w.code === 'session_skipped' && w.session_id === hidden)).toBe(true);
    expect(pack.omitted.some((o) => o.kind === 'session' && o.id === hidden && o.reason === 'not_visible_or_missing')).toBe(true);
    expect(JSON.stringify(pack)).not.toContain(secret);
    expect(pack.markdown).not.toContain(secret);
  }, 20_000);

  it('预算裁剪：小预算不超限，omitted/warnings 如实记录', async () => {
    const { store, storage } = makeStore();
    for (let i = 0; i < 5; i++) {
      const sid = seed(store, {
        key: `b-${i}`,
        owner: 'u1',
        visibility: 'project',
        first: `会话 ${i} 已定：统一走交接包，不重复介绍背景。`,
        second: `下一步：处理 src/core/memagent/sessionHandoff.ts 的第 ${i} 个边界。`,
        third: `待确认：第 ${i} 个边界是否需要额外证据？`,
      });
      await summarizeSession(store, sid, { useLlm: false });
    }
    const pack = await buildHandoffPack(store, storage, U1, {
      project_id: 'P1', budget_tokens: 300, include_evidence: true,
    }, { now: NOW });
    expect(pack.token_estimate).toBeLessThanOrEqual(300);
    expect(pack.warnings.some((w) => w.code === 'budget_trimmed' || w.code === 'budget_hard_truncated')).toBe(true);
    expect(pack.omitted.length).toBeGreaterThan(0);
    expect(pack.sessions.length).toBeLessThanOrEqual(5);
  });

  it('逐会话告警只为纳入会话生成，不随候选总数膨胀', async () => {
    const { store, storage } = makeStore();
    for (let i = 0; i < 20; i++) {
      const sid = seed(store, {
        key: `bulk-${i}`,
        owner: 'u1',
        visibility: 'project',
        first: `会话 ${i} 已定：统一走交接包。`,
        second: `下一步：处理第 ${i} 个边界。`,
        third: `待确认：第 ${i} 个边界是否要证据？`,
      });
      await summarizeSession(store, sid, { useLlm: false });
    }
    const pack = await buildHandoffPack(store, storage, U1, { project_id: 'P1' }, { now: NOW });
    const perSession = new Set(pack.warnings.map((w) => w.session_id).filter(Boolean));
    expect(perSession.size).toBeLessThanOrEqual(pack.sessions.length);
    expect(pack.warnings.length).toBeLessThanOrEqual(40);
    expect(pack.omitted.length).toBeLessThanOrEqual(40);
  });

  it('项目背景卡：最多 12 条、总 token 不超 800', async () => {
    const { storage } = makeStore();
    for (let i = 0; i < 20; i++) {
      await storage.putMemory(mem({
        mem_id: `mem_${i}`,
        content: `背景 ${i}：${'这是一个较长的项目约束说明。'.repeat(12)}`,
        pinned: i < 3,
      }));
    }
    const bg = await buildProjectBackground(storage, 'P1', undefined, undefined, { now: NOW, accountKey: 'u1' });
    expect(bg.length).toBeLessThanOrEqual(12);
    expect(bg.reduce((n, x) => n + x.tokens, 0)).toBeLessThanOrEqual(800);
    expect(bg.every((x) => x.mem_id.startsWith('mem_'))).toBe(true);
  });
});
