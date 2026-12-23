// Phase 2 验收：四个会话共享 MCP 工具（list/get/handoff/share）。
// 口径：
//   · private 只给 owner/admin；team 只给摘要；任何返回不含 L0；
//   · 无 LLM 时摘要必须 source=heuristic，并如实带 llm_unavailable 警告；
//   · handoff 是召回等价入口：写 recall(source=handoff) + session_handoff 审计；
//   · 预算裁剪写 omitted/warnings，结构字段保留。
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
import { DEFAULT_MCP_ACCOUNT, type ScopeAccount } from '../mcpAuth.ts';
import { takeoverFingerprint } from '../takeoverCommand.ts';
import {
  runForgetSessionTool,
  runGetSessionTool,
  runHandoffContextTool,
  runHandoffOfferTool,
  runHandoffTakeTool,
  runListSessionsTool,
  runShareSessionTool,
} from '../mcpSessionTools.ts';
import type { Memory } from '../types.ts';

const NOW = 1_800_000_000_000;

const dirs: string[] = [];
const storages: SqliteStorage[] = [];

function makeStore(): { store: SessionStore; storage: SqliteStorage } {
  const dir = join(tmpdir(), `memagent-session-tools-${randomUUID()}`);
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
    source_agent: 'codex',
    source_locator: 'rollout-a.jsonl',
    owner_user_id: 'u1',
    team_id: 't1',
    enterprise_id: 'e1',
    visibility: 'private',
    seq: 0,
    role: 'user',
    content: '项目：跨 Agent 会话共享。已定：复用现有记忆层，不新建第二个库。',
    ts: NOW - 60_000,
    ...over,
  };
}

function seedSession(store: SessionStore, over: {
  key: string; owner: string; visibility: 'private' | 'project' | 'team'; agent?: string; turns?: number;
}): string {
  const list: SessionTurnInput[] = [];
  const turns = over.turns ?? 2;
  for (let i = 0; i < turns; i++) {
    list.push(turn({
      session_key: over.key,
      source_agent: over.agent ?? 'codex',
      source_locator: `${over.key}.jsonl`,
      owner_user_id: over.owner,
      visibility: over.visibility,
      seq: i,
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: i === 0
        ? `会话 ${over.key}：项目跨 Agent 共享。已定：复用现有记忆层，不新建第二个库。`
        : i === 1
          ? `下一步：实现 ${over.key} 的交接与证据。关键文件 src/core/memagent/sessionHandoff.ts`
          : `第 ${i} 轮补充：继续推进 ${over.key}，注意不能泄露 L0 密文。`,
      ts: NOW - 60_000 + i * 1000,
    }));
  }
  const r = store.appendTurns(list);
  return r.session_ids[0];
}

const U1: ScopeAccount = { user_id: 'u1', team_id: 't1', enterprise_id: 'e1', scope_project_ids: ['P1'] };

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

describe('会话共享 MCP 工具（Phase 2）', () => {
  it('list_sessions：只列当前身份可见会话；team 可见但 private 他人不出现', async () => {
    const { store } = makeStore();
    const a = seedSession(store, { key: 'a', owner: 'u1', visibility: 'private' });
    seedSession(store, { key: 'b', owner: 'u2', visibility: 'private' });
    const c = seedSession(store, { key: 'c', owner: 'u2', visibility: 'team' });
    const d = seedSession(store, { key: 'd', owner: 'u2', visibility: 'project' });

    const out = await runListSessionsTool(store, { project_id: 'P1' }, U1);
    const ids = (out.items as Array<{ session_id: string }>).map((x) => x.session_id);
    expect(out.ok).toBe(true);
    expect(ids).toContain(a);
    expect(ids).toContain(c);
    expect(ids).toContain(d);
    expect(ids).toHaveLength(3);
    // 列表不返回轮次正文
    expect(JSON.stringify(out)).not.toContain('第 0 轮补充');
  });

  it('B-22：超过旧 2400 条扫描窗口后仍返回真实 total、has_more 与精确分页', async () => {
    const { store } = makeStore();
    const bulk: SessionTurnInput[] = [];
    for (let i = 0; i < 2401; i++) {
      bulk.push(turn({
        session_key: `bulk-${i}`,
        source_locator: `bulk-${i}.jsonl`,
        owner_user_id: 'u1',
        visibility: 'private',
        content: `B22 可见会话 ${i}`,
        ts: NOW - 60_000 + i,
      }));
    }
    const ids = store.appendTurns(bulk).session_ids;
    expect(ids).toHaveLength(2401);

    const newest = await runListSessionsTool(store, { project_id: 'P1', limit: 1, offset: 0 }, U1);
    expect(newest.total).toBe(2401);
    expect(newest.has_more).toBe(true);
    expect((newest.items as Array<{ session_id: string }>).map((x) => x.session_id)).toEqual([ids[2400]]);

    const oldest = await runListSessionsTool(store, { project_id: 'P1', limit: 1, offset: 2400 }, U1);
    expect(oldest.total).toBe(2401);
    expect(oldest.has_more).toBe(false);
    expect((oldest.items as Array<{ session_id: string }>).map((x) => x.session_id)).toEqual([ids[0]]);
  }, 15_000);

  it('list_sessions：非法 status / 越权 project 明确拒绝', async () => {
    const { store } = makeStore();
    seedSession(store, { key: 'a', owner: 'u1', visibility: 'private' });
    await expect(runListSessionsTool(store, { status: 'unknown' }, U1))
      .rejects.toThrow('status 须为');
    await expect(runListSessionsTool(store, { project_id: 'P2' }, U1))
      .rejects.toThrow('令牌作用域不含项目');
  });

  it('get_session：private owner 可读逐轮；无 LLM 时摘要 source=heuristic 且带 llm_unavailable', async () => {
    const { store, storage } = makeStore();
    const sid = seedSession(store, { key: 'a', owner: 'u1', visibility: 'private' });
    const out = await runGetSessionTool(store, storage, { session_id: sid }, U1);
    const session = out.session as { session_id: string; summary_source: string; visibility: string };
    expect(session.session_id).toBe(sid);
    expect(session.visibility).toBe('private');
    expect(session.summary_source).toBe('heuristic');
    expect(out.summary).not.toBeNull();
    expect((out.warnings as string[])).toContain('llm_unavailable');
    expect((out.turns as Array<{ content: string }>)).toHaveLength(2);
    expect((out.turns as Array<{ content: string }>)[0].content).toContain('跨 Agent');
    // 摘要每条决策都带真实 turn_id
    const summary = out.summary as { decisions: Array<{ turn_ids: string[] }> };
    expect(summary.decisions[0].turn_ids[0]).toMatch(/_t\d+$/);
    const audits = await storage.queryAudit({ action: 'session_read', limit: 10 });
    expect(audits[0].detail.session_id).toBe(sid);
    expect(audits[0].detail.turns_returned).toBe(2);
  });

  it('get_session：team 可见性只给摘要，turns 为空并带 team_summary_only；他人 private 拒绝', async () => {
    const { store, storage } = makeStore();
    const teamSid = seedSession(store, { key: 'team', owner: 'u2', visibility: 'team' });
    const privateSid = seedSession(store, { key: 'priv', owner: 'u2', visibility: 'private' });

    const out = await runGetSessionTool(store, storage, { session_id: teamSid }, U1);
    expect((out.turns as unknown[])).toHaveLength(0);
    expect((out.warnings as string[]).some((w) => w.startsWith('team_summary_only'))).toBe(true);
    expect(out.summary).not.toBeNull();

    await expect(runGetSessionTool(store, storage, { session_id: privateSid }, U1))
      .rejects.toThrow('无权访问');
  });

  it('handoff_context：项目背景 + [S1] 证据；排除 private 他人；写 recall(source=handoff) 与 session_handoff', async () => {
    const { store, storage } = makeStore();
    const a = seedSession(store, { key: 'a', owner: 'u1', visibility: 'private' });
    const c = seedSession(store, { key: 'c', owner: 'u2', visibility: 'team' });
    const b = seedSession(store, { key: 'b', owner: 'u2', visibility: 'private' });
    await storage.putMemory(mem());

    const { pack, text } = await runHandoffContextTool(store, storage, {
      project_id: 'P1', target_agent: 'agent-b', query: '跨 Agent 会话共享', budget_tokens: 2500,
    }, U1, { client: 'test-client', now: NOW });

    expect(pack.ok).toBe(true);
    expect(pack.sessions.map((s) => s.session_id)).toContain(a);
    expect(pack.sessions.map((s) => s.session_id)).toContain(c);
    expect(pack.sessions.some((s) => s.session_id === b)).toBe(false);
    expect(pack.project_snapshot.background.map((x) => x.mem_id)).toContain('mem_dec_1');
    expect(pack.decisions.some((x) => x.text.includes('复用现有记忆层'))).toBe(true);
    expect(pack.evidence.length).toBeGreaterThan(0);
    expect(pack.evidence[0].id).toBe('S1');
    expect(text).toContain('[SESSION_PACK_V1]');
    expect(text).toContain('[S1]');
    expect(text).toContain('目标 Agent：agent-b');
    expect(pack.target_agent).toBe('agent-b');
    expect(pack.warnings.some((w) => w.code === 'low_confidence')).toBe(true);

    const recalls = await storage.queryAudit({ action: 'recall', limit: 10 });
    const handoffRecall = recalls.find((x) => x.detail.source === 'handoff');
    expect(handoffRecall).toBeDefined();
    expect(handoffRecall!.detail.scope).toBe('handoff');
    expect(handoffRecall!.detail.mems).toContain('mem_dec_1');
    const audits = await storage.queryAudit({ action: 'session_handoff', limit: 10 });
    expect(audits).toHaveLength(1);
    expect(audits[0].detail.pack_id).toBe(pack.pack_id);
    expect(audits[0].detail.session_ids).toContain(a);
  });

  it('handoff_context：session_ids 指向他人 private → 明确 skipped；预算 300 时硬截断并写 omitted', async () => {
    const { store, storage } = makeStore();
    seedSession(store, { key: 'a', owner: 'u1', visibility: 'private', turns: 24 });
    const b = seedSession(store, { key: 'b', owner: 'u2', visibility: 'private', turns: 2 });

    const skipped = await runHandoffContextTool(store, storage, {
      project_id: 'P1', session_ids: [b],
    }, U1, { now: NOW });
    expect(skipped.pack.sessions).toHaveLength(0);
    expect(skipped.pack.warnings.some((w) => w.code === 'session_skipped')).toBe(true);
    expect(skipped.pack.omitted.some((o) => o.kind === 'session' && o.reason === 'not_visible_or_missing')).toBe(true);

    const small = await runHandoffContextTool(store, storage, {
      project_id: 'P1', budget_tokens: 300,
    }, U1, { now: NOW });
    expect(small.pack.token_estimate).toBeLessThanOrEqual(300);
    expect(small.pack.warnings.some((w) =>
      w.code === 'budget_trimmed' || w.code === 'budget_hard_truncated')).toBe(true);
    expect(small.pack.omitted.length).toBeGreaterThan(0);
  });

  it('handoff_context 精确接手：指纹匹配放行；错指纹/缺项目/缺会话一律拒绝（不打分兜底）', async () => {
    const { store, storage } = makeStore();
    const a = seedSession(store, { key: 'a', owner: 'u1', visibility: 'private' });
    const b = seedSession(store, { key: 'b', owner: 'u1', visibility: 'private' });
    const fp = takeoverFingerprint('P1', [a]);

    // 正向：口令四字段里的定位指纹与请求一致 → 放行，且审计双写照常。
    const ok = await runHandoffContextTool(store, storage, {
      project_id: 'P1', session_ids: [a], expected_fingerprint: fp, query: '继续',
    }, U1, { now: NOW });
    expect(ok.pack.ok).toBe(true);
    expect(ok.pack.sessions.map((s) => s.session_id)).toEqual([a]);
    expect(ok.text).toContain('[SESSION_PACK_V1]');

    // 错指纹：目标文字/会话换了但指纹没重算 → 拒绝，不生成包。
    await expect(runHandoffContextTool(store, storage, {
      project_id: 'P1', session_ids: [b], expected_fingerprint: fp,
    }, U1, { now: NOW })).rejects.toThrow(/指纹不符/);

    // 大小写/全角归一：大写指纹应视为同一串。
    const upper = await runHandoffContextTool(store, storage, {
      project_id: 'P1', session_ids: [a], expected_fingerprint: fp.toUpperCase(),
    }, U1, { now: NOW });
    expect(upper.pack.ok).toBe(true);

    // 第①关：带指纹但缺 project / 缺 session → 明确拒绝，不默认第一个项目、不打分兜底。
    await expect(runHandoffContextTool(store, storage, {
      session_ids: [a], expected_fingerprint: fp,
    }, U1, { now: NOW })).rejects.toThrow(/须显式传 project_id/);
    await expect(runHandoffContextTool(store, storage, {
      project_id: 'P1', query: 'a', expected_fingerprint: fp,
    }, U1, { now: NOW })).rejects.toThrow(/须显式传 session_ids/);

    // 失败调用不写交接审计（只有正向那次 + 大写那次成功）。
    const audits = await storage.queryAudit({ action: 'session_handoff', limit: 10 });
    expect(audits).toHaveLength(2);
  });

  describe('零粘贴交接（offer / take）', () => {
    it('A 一句话登记 → B 一句话领取 → 一次拿到精确交接包（无口令）', async () => {
      const { store, storage } = makeStore();
      const sid = seedSession(store, { key: 'offer-a', owner: 'u1', visibility: 'private' });

      const offered = await runHandoffOfferTool(store, {
        project_id: 'P1', session_ids: [sid], objective: '接手零粘贴交接', target_agent: 'claude-code',
      }, U1, { now: NOW, client: 'codex' });
      expect(offered.ok).toBe(true);
      expect(offered.offer.fingerprint).toBe(takeoverFingerprint('P1', [sid]));
      expect(offered.offer.status).toBe('pending');
      expect(JSON.stringify(offered)).not.toMatch(/SESSION_PACK_V1/); // 登记不返回正文

      const taken = await runHandoffTakeTool(store, storage, { project_id: 'P1', agent: 'claude-code' }, U1, { now: NOW });
      expect(taken.ok).toBe(true);
      expect(taken.pack.sessions.map((s) => s.session_id)).toEqual([sid]);
      expect(taken.text).toContain('[SESSION_PACK_V1]');
      expect(store.listHandoffOffers({ project_id: 'P1', status: 'pending' })).toHaveLength(0);
    });

    it('无可领任务 → 明确拒绝，不打分兜底；target_agent 不匹配不领走', async () => {
      const { store, storage } = makeStore();
      await expect(runHandoffTakeTool(store, storage, { project_id: 'P1' }, U1, { now: NOW }))
        .rejects.toThrow(/没有可领取的待接手任务/);
      const sid = seedSession(store, { key: 'offer-b', owner: 'u1', visibility: 'private' });
      await runHandoffOfferTool(store, { project_id: 'P1', session_ids: [sid], objective: 'x', target_agent: 'codex' }, U1, { now: NOW });
      await expect(runHandoffTakeTool(store, storage, { project_id: 'P1', agent: 'other' }, U1, { now: NOW }))
        .rejects.toThrow(/没有可领取的待接手任务/);
      expect(store.listHandoffOffers({ status: 'pending' })).toHaveLength(1);
    });

    it('登记时越权项目/不可见会话直接拒绝，不静默入队', async () => {
      const { store } = makeStore();
      const foreign = { ...U1, scope_project_ids: ['P2'] };
      await expect(runHandoffOfferTool(store, { project_id: 'P1', objective: 'x' }, foreign, { now: NOW }))
        .rejects.toThrow(/作用域不含项目/);
      seedSession(store, { key: 'other', owner: 'u2', visibility: 'private' });
      const outsider = { ...U1, is_admin: false };
      await expect(runHandoffOfferTool(store, {
        project_id: 'P1', session_ids: ['SES0000000000000000000001'], objective: 'x',
      }, outsider, { now: NOW })).rejects.toThrow(/不可见/);
      expect(store.listHandoffOffers()).toHaveLength(0);
    });

    it('遗漏 session_ids 时取最近一个可见会话，仍生成正确指纹', async () => {
      const { store } = makeStore();
      const sid = seedSession(store, { key: 'offer-c', owner: 'u1', visibility: 'private' });
      const out = await runHandoffOfferTool(store, { project_id: 'P1', objective: '继续' }, U1, { now: NOW });
      expect((out.offer.session_ids as string[])).toEqual([sid]);
      expect(out.offer.fingerprint).toBe(takeoverFingerprint('P1', [sid]));
    });
  });

  it('share_session：owner 可改可见性/置顶；非 owner 拒绝；审计只记 from/to', async () => {
    const { store, storage } = makeStore();
    const sid = seedSession(store, { key: 'a', owner: 'u1', visibility: 'private' });
    const other = seedSession(store, { key: 'b', owner: 'u2', visibility: 'private' });

    const out = await runShareSessionTool(store, storage, {
      session_id: sid, visibility: 'project', pinned: true,
    }, U1);
    expect(out.ok).toBe(true);
    expect(out.visibility).toBe('project');
    expect(out.pinned).toBe(true);
    const audits = await storage.queryAudit({ action: 'session_share', limit: 10 });
    expect(audits).toHaveLength(1);
    expect(audits[0].detail.from).toBe('private');
    expect(audits[0].detail.to).toBe('project');
    expect(JSON.stringify(audits[0].detail)).not.toContain('跨 Agent 会话共享');

    await expect(runShareSessionTool(store, storage, {
      session_id: other, visibility: 'project',
    }, U1)).rejects.toThrow(/无权访问|只有会话所有者/);

    // 归档后默认列表不返回，显式 includeArchived 才返回
    const archived = await runShareSessionTool(store, storage, { session_id: sid, archived: true }, U1);
    expect(archived.archived).toBe(true);
    const visible = store.listSessions({ project_id: 'P1' });
    expect(visible.items.some((x) => x.session_id === sid)).toBe(false);
    const all = store.listSessions({ project_id: 'P1', includeArchived: true });
    expect(all.items.some((x) => x.session_id === sid)).toBe(true);
  });

  it('forget_session：owner 可遗忘并写审计；重复调用幂等；非 owner 拒绝', async () => {
    const { store, storage } = makeStore();
    const sid = seedSession(store, { key: 'a', owner: 'u1', visibility: 'private' });
    const other = seedSession(store, { key: 'b', owner: 'u2', visibility: 'private' });

    await expect(runForgetSessionTool(store, storage, { session_id: other }, U1))
      .rejects.toThrow('无权访问');

    const out = await runForgetSessionTool(store, storage, { session_id: sid, reason: '用户要求' }, U1);
    expect(out).toMatchObject({ ok: true, session_id: sid, turns_deleted: 2, already_forgotten: false });
    expect(store.getSession(sid)).toBeNull();
    const audits = await storage.queryAudit({ action: 'session_forget', limit: 10 });
    expect(audits).toHaveLength(1);
    expect(audits[0].detail).toMatchObject({ session_id: sid, turns_deleted: 2, reason: '用户要求' });
    expect(JSON.stringify(audits[0].detail)).not.toContain('跨 Agent');

    const again = await runForgetSessionTool(store, storage, { session_id: sid }, U1);
    expect(again.already_forgotten).toBe(true);
    expect((await storage.queryAudit({ action: 'session_forget', limit: 10 }))).toHaveLength(1);
  });

  it('share_session：owner_user_id 相同但租户不同仍拒绝（不能只看 owner）', async () => {
    const { store, storage } = makeStore();
    const r = store.appendTurns([turn({
      session_key: 'cross-tenant',
      owner_user_id: 'u1',
      team_id: 't2',
      enterprise_id: 'e2',
      visibility: 'private',
      seq: 0,
      content: '跨租户会话不应被修改',
    })]);
    await expect(runShareSessionTool(store, storage, {
      session_id: r.session_ids[0], visibility: 'project',
    }, U1)).rejects.toThrow('无权访问');
  });

  it('share_session：admin 可管理任意会话，但不能给缺少团队归属的会话设 team', async () => {
    const { store, storage } = makeStore();
    const sid = seedSession(store, { key: 'a', owner: 'u2', visibility: 'private' });
    const admin = { ...DEFAULT_MCP_ACCOUNT };
    const out = await runShareSessionTool(store, storage, { session_id: sid, visibility: 'team' }, admin);
    expect(out.visibility).toBe('team');

    // 造一个没有团队归属的会话（appendTurns 允许缺省）
    const r = store.appendTurns([turn({
      session_key: 'no-team', owner_user_id: 'u1', team_id: undefined, enterprise_id: undefined,
      visibility: 'private', seq: 0,
    })]);
    const noTeam = r.session_ids[0];
    await expect(runShareSessionTool(store, storage, { session_id: noTeam, visibility: 'team' }, admin))
      .rejects.toThrow('缺少团队/企业归属');
  });
});
describe('B-20：交接领取生成的中间态失败必须回滚 offer', () => {
  it('生成交接包抛错时 offer 从 taken 回滚为 pending，任务不永久消失', async () => {
    const { store, storage } = makeStore();
    const sid = seedSession(store, { key: 'b20', owner: 'u1', visibility: 'private' });
    await runHandoffOfferTool(store, {
      project_id: 'P1', session_ids: [sid], objective: 'B20 回滚验证', target_agent: 'claude-code',
    }, U1, { now: NOW, client: 'codex' });
    expect(store.listHandoffOffers({ status: 'pending' })).toHaveLength(1);

    // 注入生成期故障：buildHandoffPack 内部会调 store.getSession 取会话详情
    const original = store.getSession.bind(store);
    (store as unknown as { getSession: typeof store.getSession }).getSession = (() => {
      throw new Error('storage temporarily unavailable');
    }) as typeof store.getSession;
    try {
      await expect(runHandoffTakeTool(store, storage, { project_id: 'P1', agent: 'claude-code' }, U1, { now: NOW }))
        .rejects.toThrow(/storage temporarily unavailable/);
    } finally {
      (store as unknown as { getSession: typeof store.getSession }).getSession = original;
    }
    // 失败后 offer 必须回到 pending，可被再次领取
    const pending = store.listHandoffOffers({ status: 'pending' });
    expect(pending).toHaveLength(1);
    const retry = await runHandoffTakeTool(store, storage, { project_id: 'P1', agent: 'claude-code' }, U1, { now: NOW });
    expect(retry.ok).toBe(true);
    expect(retry.pack.sessions.map((s) => s.session_id)).toEqual([sid]);
  });
});
