// 采集器 turns 验收（Phase 1）：
//   · assistant 进 session_turns，但不自动进 memories（roles 仍只采 user）；
//   · Qoder CN（.qoder-cn/projects，Claude 同构）与 Codex（response_item）能解析；
//   · WorkBuddy 旧 md 工作日志 sessionRoles=[]，不伪装成对话；
//   · 连续两轮扫描 + SessionStore 落库不重复。
// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../sqliteStorage.ts';
import { SessionStore } from '../sessionStore.ts';
import {
  agentSessionInventory,
  applyScanToStore,
  buildAgentCoverage,
  defaultAgentSources,
  parseScnetJsonl,
  readZcodeSessions,
  scanSessionLogs,
  unsupportedAgentSessionSources,
  type SessionLogSource,
} from '../sessionCollector.ts';

const roots: string[] = [];
const storages: SqliteStorage[] = [];

function root(): string {
  const d = join(tmpdir(), `memagent-collector-turns-${randomUUID()}`);
  mkdirSync(d, { recursive: true });
  roots.push(d);
  return d;
}

function write(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, 'utf8');
}

function sources(base: string): SessionLogSource[] {
  return [
    { name: 'claude-code', parser: 'claude-jsonl', dir: join(base, 'claude'), recursive: true, maxDepth: 2, roles: ['user'] },
    { name: 'qoder-cn', parser: 'claude-jsonl', dir: join(base, 'qoder'), recursive: true, maxDepth: 2, roles: ['user'] },
    { name: 'codex', parser: 'codex-jsonl', dir: join(base, 'codex'), recursive: true, maxDepth: 2, roles: ['user'] },
    { name: 'deepseek-harness', parser: 'dsh-projcache', dir: join(base, 'dsh'), filePattern: /^session-.*\.json$/, roles: ['user'] },
    { name: 'workbuddy', parser: 'workbuddy-md', dir: join(base, 'workbuddy'), recursive: true, maxDepth: 3, filePattern: /\.md$/, roles: ['assistant'], sessionRoles: [] },
  ];
}

function fixtures(base: string): void {
  write(join(base, 'claude', 'p', 'a.jsonl'), [
    JSON.stringify({ type: 'user', sessionId: 'sess-claude', timestamp: '2026-12-01T00:00:00.000Z', message: { role: 'user', content: 'Claude 用户目标：改造采集器' } }),
    JSON.stringify({ type: 'assistant', sessionId: 'sess-claude', timestamp: '2026-12-01T00:00:01.000Z', message: { role: 'assistant', content: [{ type: 'text', text: 'Claude 助手答复：已读代码。' }] } }),
    JSON.stringify({ type: 'assistant', sessionId: 'sess-claude', message: { role: 'assistant', content: [{ type: 'thinking', text: '内部思考不采' }] } }),
  ].join('\n') + '\n');

  write(join(base, 'qoder', 'p', 'b.jsonl'), [
    JSON.stringify({ type: 'workspace-directories', sessionId: 'sess-qoder', directories: ['D:/x'] }),
    JSON.stringify({ type: 'user', sessionId: 'sess-qoder', timestamp: '2026-12-02T00:00:00.000Z', message: { role: 'user', content: [{ type: 'text', text: 'Qoder 用户目标' }] } }),
    JSON.stringify({ type: 'assistant', sessionId: 'sess-qoder', timestamp: '2026-12-02T00:00:01.000Z', message: { role: 'assistant', content: [{ type: 'text', text: 'Qoder 助手答复' }] } }),
  ].join('\n') + '\n');

  write(join(base, 'codex', 'rollout-a.jsonl'), [
    JSON.stringify({ timestamp: '2026-12-03T00:00:00.000Z', ordinal: 0, type: 'session_meta', payload: { id: 'sess-codex', cwd: 'D:/x' } }),
    JSON.stringify({ timestamp: '2026-12-03T00:00:01.000Z', ordinal: 1, type: 'response_item', payload: { type: 'message', role: 'developer', content: [{ type: 'input_text', text: '开发者指令不采' }] } }),
    JSON.stringify({ timestamp: '2026-12-03T00:00:02.000Z', ordinal: 2, type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Codex 用户目标' }] } }),
    JSON.stringify({ timestamp: '2026-12-03T00:00:03.000Z', ordinal: 3, type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Codex 助手答复' }] } }),
  ].join('\n') + '\n');

  write(join(base, 'dsh', 'session-1.json'), JSON.stringify({
    version: 1,
    record: {
      identity: { cwd: 'D:/x', createdAt: 1_700_000_000_000 },
      rows: { turnOutline: { val: { turns: [{ turn: 1, seq: 1, prompt: 'DSH 用户目标', response: 'DSH 助手答复' }] } } },
    },
  }));

  write(join(base, 'workbuddy', 'memory', 'log.md'), '## 工作日志\n- 完成 A\n');
}

afterEach(() => {
  for (const s of storages.splice(0)) {
    try { s.close(); } catch { /* ignore */ }
  }
  for (const d of roots.splice(0)) {
    try { rmSync(d, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

describe('scanSessionLogs.turns', () => {
  it('采集 user+assistant turns；assistant 不进 memories；WorkBuddy 工作日志不产会话', async () => {
    const base = root();
    fixtures(base);
    const seen = new Set<string>();
    const r = await scanSessionLogs({ sources: sources(base), seenHashes: seen, maxItemsPerRun: 500 });

    expect(r.turns).toHaveLength(8); // claude2 + qoder2 + codex2 + dsh2
    expect(r.items).toHaveLength(5); // 4 个 user + workbuddy 1 个 assistant 工作日志
    expect(r.items.every((i) => i.agent !== 'workbuddy' || i.role === 'assistant')).toBe(true);
    expect(r.roleSkipped).toBe(4); // 四个源的 assistant 被 memories 角色门挡下
    expect(r.turns!.filter((t) => t.role === 'assistant')).toHaveLength(4);
    expect(r.turns!.filter((t) => t.role === 'user')).toHaveLength(4);

    const agents = new Set(r.turns!.map((t) => t.source_agent));
    expect(agents).toEqual(new Set(['claude-code', 'qoder-cn', 'codex', 'deepseek-harness']));
    const codexUser = r.turns!.find((t) => t.source_agent === 'codex' && t.role === 'user');
    expect(codexUser?.content).toBe('Codex 用户目标');
    const qoderAssistant = r.turns!.find((t) => t.source_agent === 'qoder-cn' && t.role === 'assistant');
    expect(qoderAssistant?.content).toBe('Qoder 助手答复');

    // P1 源健康度：逐源统计，不含正文；有变化的源 turns_new > 0。
    expect(r.source_stats).toHaveLength(5);
    const withTurns = r.source_stats!.filter((s) => s.turns_new > 0);
    expect(withTurns).toHaveLength(4);
    for (const s of withTurns) {
      expect(s.files_seen).toBeGreaterThan(0);
      expect(s.files_changed).toBeGreaterThan(0);
      expect(JSON.stringify(s)).not.toContain('Codex 用户目标');
    }
    const workbuddy = r.source_stats!.find((s) => s.agent === 'workbuddy');
    expect(workbuddy).toMatchObject({ turns_new: 0 });
  });

  it('sessionOnly 回填：不受 maxItemsPerRun 限制，不产 memories / 不占 roleSkipped', async () => {
    const base = root();
    fixtures(base);
    const seen = new Set<string>();
    const r = await scanSessionLogs({
      sources: sources(base),
      seenHashes: seen,
      maxItemsPerRun: 1, // 常规采集会在这里被截断；回填必须一次读完
      maxTurnsPerRun: 10_000,
      sessionOnly: true,
    });

    expect(r.items).toHaveLength(0);
    expect(r.roleSkipped).toBe(0);
    expect(r.turns).toHaveLength(8);
    expect(seen.size).toBe(0); // 回填不污染常规采集的幂等集合

    const again = await scanSessionLogs({
      sources: sources(base),
      cursor: r.cursors,
      maxItemsPerRun: 1,
      maxTurnsPerRun: 10_000,
      sessionOnly: true,
    });
    expect(again.turns).toHaveLength(0);
  });

  it('sessionIdFor 把 Memory.session_id 写成 canonical ses_，不落旧 source:file', async () => {
    const base = root();
    fixtures(base);
    const scan = await scanSessionLogs({ sources: sources(base), maxItemsPerRun: 500 });
    const ids = new Map<string, string>();
    for (const item of scan.items) {
      if (item.session_key && !ids.has(item.session_key)) ids.set(item.session_key, `ses_${ids.size + 1}`);
    }
    const written: string[] = [];
    await applyScanToStore(scan, {
      project_id: 'P1',
      sessionIdFor: (item) => (item.session_key ? ids.get(item.session_key) : undefined),
      write: async (input) => {
        written.push(String(input.session_id ?? ''));
        return { mem_id: `mem_${written.length}`, dedup: { action: 'new' } };
      },
    });
    expect(written.length).toBeGreaterThan(0);
    expect(written.every((id) => id.startsWith('ses_'))).toBe(true);
  });

  it('连续两轮扫描 + SessionStore：会话/轮次不重复', async () => {
    const base = root();
    fixtures(base);
    const dir = join(base, 'db');
    mkdirSync(dir, { recursive: true });
    const storage = new SqliteStorage(join(dir, 'test.sqlite.db'));
    storages.push(storage);
    const store = new SessionStore(storage.getSessionDb(), { now: () => 1_000_000 });
    const seen = new Set<string>();

    const r1 = await scanSessionLogs({ sources: sources(base), seenHashes: seen, maxItemsPerRun: 500, sessionVisibility: 'project' });
    const a1 = store.appendTurns(r1.turns ?? []);
    expect(a1.sessionsCreated).toBe(4);
    expect(a1.turnsInserted).toBe(8);

    const r2 = await scanSessionLogs({
      sources: sources(base), seenHashes: seen, cursor: r1.cursors, maxItemsPerRun: 500, sessionVisibility: 'project',
    });
    expect(r2.items).toHaveLength(0);
    // JSONL 增量后没有新行；整块 JSON/Markdown 全文未变 → 不重复产 turns
    expect(r2.turns).toHaveLength(0);
    const a2 = store.appendTurns(r2.turns ?? []);
    expect(a2.turnsInserted).toBe(0);
    expect(store.health()).toMatchObject({ sessions: 4, turns: 8 });
  });

  it('SCNet JSONL：只采 message.content 的 text 块，session/toolResult 不采', async () => {
    const base = root();
    const dir = join(base, 'scnet');
    write(join(dir, 'proj', 'sessions', '2026-12-07T00-00-00-000Z_sess.jsonl'), [
      JSON.stringify({ type: 'session', version: 3, id: 'scnet-sess-1', timestamp: '2026-12-07T00:00:00.000Z', cwd: 'D:/x' }),
      JSON.stringify({ type: 'message', id: 'e1', timestamp: '2026-12-07T00:00:01.000Z', message: { role: 'user', content: 'SCNet 用户目标' } }),
      JSON.stringify({ type: 'message', id: 'e2', timestamp: '2026-12-07T00:00:02.000Z', message: { role: 'assistant', content: [{ type: 'text', text: 'SCNet 助手答复' }, { type: 'toolCall', name: 'read', arguments: {} }] } }),
      JSON.stringify({ type: 'message', id: 'e3', timestamp: '2026-12-07T00:00:03.000Z', message: { role: 'toolResult', content: [{ type: 'text', text: '工具结果不采' }] } }),
    ].join('\n') + '\n');
    const r = await scanSessionLogs({
      sources: [{ name: 'scnet', parser: 'scnet-jsonl', dir, recursive: true, maxDepth: 4 }],
      maxItemsPerRun: 100,
    });
    expect(r.turns).toHaveLength(2);
    expect(r.turns?.map((t) => t.role)).toEqual(['user', 'assistant']);
    expect(r.turns?.[1].content).toBe('SCNet 助手答复');
    expect(r.items).toHaveLength(1);
    expect(r.roleSkipped).toBe(1);
    expect(parseScnetJsonl('{"type":"session","id":"x"}')).toBeNull();
    expect(parseScnetJsonl('{"type":"message","message":{"role":"assistant","content":[{"type":"toolCall"}]}}')).toBeNull();

    const dirDb = join(base, 'db');
    mkdirSync(dirDb, { recursive: true });
    const storage = new SqliteStorage(join(dirDb, 'scnet.sqlite.db'));
    storages.push(storage);
    const store = new SessionStore(storage.getSessionDb(), { now: () => 1_000_000 });
    const applied = store.appendTurns(r.turns ?? []);
    expect(applied).toMatchObject({ sessionsCreated: 1, turnsInserted: 2 });
    expect(store.health()).toMatchObject({ sessions: 1, turns: 2 });
    expect(store.listSessions({ project_id: 'P1' }).items[0].title).toBe('SCNet 用户目标');
  });

  it('Zcode SQLite：读 session/message/part，只取 text part，空库如实 0 轮', async () => {
    const base = root();
    const dbPath = join(base, '.zcode', 'cli', 'db', 'db.sqlite');
    mkdirSync(dirname(dbPath), { recursive: true });
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE session (id TEXT PRIMARY KEY, title TEXT, time_created INTEGER, time_updated INTEGER, time_archived INTEGER);
      CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT, sequence INTEGER);
      CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT, sequence INTEGER);
    `);
    db.prepare('INSERT INTO session VALUES (?,?,?,?,NULL)').run('zses-1', 'Zcode 会话', 1_700_000_000_000, 1_700_000_000_100);
    db.prepare('INSERT INTO message VALUES (?,?,?,?,?,?)').run('m1', 'zses-1', 1_700_000_000_000, 1_700_000_000_000, JSON.stringify({ role: 'user' }), 1);
    db.prepare('INSERT INTO message VALUES (?,?,?,?,?,?)').run('m2', 'zses-1', 1_700_000_000_100, 1_700_000_000_100, JSON.stringify({ role: 'assistant' }), 2);
    db.prepare('INSERT INTO part VALUES (?,?,?,?,?,?,?)').run('p1', 'm1', 'zses-1', 1_700_000_000_000, 1_700_000_000_000, JSON.stringify({ type: 'text', text: 'Zcode 用户目标' }), 1);
    db.prepare('INSERT INTO part VALUES (?,?,?,?,?,?,?)').run('p2', 'm2', 'zses-1', 1_700_000_000_100, 1_700_000_000_100, JSON.stringify({ type: 'tool', tool: 'read' }), 1);
    db.prepare('INSERT INTO part VALUES (?,?,?,?,?,?,?)').run('p3', 'm2', 'zses-1', 1_700_000_000_101, 1_700_000_000_101, JSON.stringify({ type: 'text', text: 'Zcode 助手答复' }), 2);
    db.close();

    const parsed = await readZcodeSessions(dbPath);
    expect(parsed).toHaveLength(1);
    expect(parsed[0].session_id).toBe('zses-1');
    expect(parsed[0].messages.map((m) => m.content)).toEqual(['Zcode 用户目标', 'Zcode 助手答复']);

    const r = await scanSessionLogs({
      sources: [{ name: 'zcode', parser: 'zcode-sqlite', dir: dbPath }],
      maxItemsPerRun: 100,
    });
    expect(r.turns).toHaveLength(2);
    expect(r.turns?.map((t) => t.native_session_id)).toEqual(['zses-1', 'zses-1']);
    expect(r.items).toHaveLength(1);
    expect(r.roleSkipped).toBe(1);

    const dirDb = join(base, 'db');
    mkdirSync(dirDb, { recursive: true });
    const storage = new SqliteStorage(join(dirDb, 'zcode.sqlite.db'));
    storages.push(storage);
    const store = new SessionStore(storage.getSessionDb(), { now: () => 1_000_000 });
    const applied = store.appendTurns(r.turns ?? []);
    expect(applied).toMatchObject({ sessionsCreated: 1, turnsInserted: 2 });
    expect(store.health()).toMatchObject({ sessions: 1, turns: 2 });
    expect(store.listSessions({ project_id: 'P1' }).items[0].title).toBe('Zcode 用户目标');

    const home = join(base, 'home');
    mkdirSync(join(home, '.zcode', 'cli', 'db'), { recursive: true });
    writeFileSync(join(home, '.zcode', 'cli', 'db', 'db.sqlite'), '');
    expect(agentSessionInventory(['Zcode'], { home })[0]).toMatchObject({ state: 'source', sources: ['zcode'] });
  });

  it('defaultAgentSources 接上 .qoder-cn/projects 与 .codex/sessions', () => {
    const home = root();
    mkdirSync(join(home, '.qoder-cn', 'projects'), { recursive: true });
    mkdirSync(join(home, '.codex', 'sessions'), { recursive: true });
    const all = defaultAgentSources({ home, agents: ['Qoder CN', 'Codex'] });
    const qoder = all.find((s) => s.name === 'qoder-cn');
    const codex = all.find((s) => s.name === 'codex');
    expect(qoder?.dir).toBe(join(home, '.qoder-cn', 'projects'));
    expect(qoder?.parser).toBe('claude-jsonl');
    expect(codex?.dir).toBe(join(home, '.codex', 'sessions'));
    expect(codex?.parser).toBe('codex-jsonl');
  });

  it('不注册 Trae/Zcode/Cursor/Gemini/Qwen 的假路径；缺失目录不硬扫', () => {
    const home = root();
    mkdirSync(join(home, '.qoder-cn', 'projects'), { recursive: true });
    const all = defaultAgentSources({
      home,
      agents: ['Qoder CN', 'Codex', 'Trae Code CN', 'Zcode', 'Cursor', 'Gemini CLI', 'Qwen Code'],
    });
    expect(all.some((s) => s.name === 'qoder-cn')).toBe(true);
    // 本 fixture 没有 ~/.codex：缺失目录不得注册，避免每轮产生“源不存在”的假 skip
    expect(all.some((s) => s.name === 'codex')).toBe(false);
    for (const name of ['trae-code-cn', 'zcode', 'cursor', 'gemini-cli', 'qwen-code']) {
      expect(all.some((s) => s.name === name), name).toBe(false);
    }
  });

  it('unsupportedAgentSessionSources 只报告真实存在的路径与原因', () => {
    const home = root();
    const appData = join(home, 'Roaming');
    write(join(appData, 'Trae CN', 'ModularData', 'ai-agent', 'database.db'), 'not-sqlite');
    write(join(home, '.zcode', 'cli', 'db', 'db.sqlite'), 'SQLite format 3\0');
    // 2026-12-10：只有 mcp.json 不算「有会话但读不了」，不得报 unsupported
    write(join(home, '.cursor', 'mcp.json'), '{}');
    const list = unsupportedAgentSessionSources({ home, appData });
    expect(list.map((x) => x.agent)).toEqual(['Trae Code CN']);
    expect(list[0].path).toBe(join(appData, 'Trae CN', 'ModularData', 'ai-agent', 'database.db'));
    expect(list[0].reason).toContain('加密');

    // 真的存在 state.vscdb 时才归为「暂不支持读取」
    write(join(appData, 'Cursor', 'User', 'globalStorage', 'state.vscdb'), 'SQLite format 3\0');
    const withDb = unsupportedAgentSessionSources({ home, appData });
    expect(withDb.map((x) => x.agent)).toEqual(['Trae Code CN', 'Cursor']);

    const empty = unsupportedAgentSessionSources({ home: join(home, 'empty'), appData: join(home, 'none') });
    expect(empty).toEqual([]);
  });
});

// 接入页「全部 Agent」适配：卡片数量与顺序驱动覆盖列表；不可读/无文件如实注明。
describe('接入页 Agent 会话适配清单', () => {
  const CARDS = [
    'Claude Code', 'Codex', 'Qoder CN', 'deepseek harness', 'WorkBuddy',
    'Qwen Code', 'Trae Code CN', 'Zcode', 'Cursor', 'SCNet 计算服务',
  ];

  function fixture(): { home: string; appData: string } {
    const home = root();
    const appData = join(home, 'Roaming');
    for (const d of ['.claude/projects', '.qoder-cn/projects', '.codex/sessions', '.workbuddy/projects', 'workbuddy']) {
      mkdirSync(join(home, d), { recursive: true });
    }
    mkdirSync(join(home, '.dsh', 'storages', 'session_projcache', 'sessions'), { recursive: true });
    write(join(appData, 'Trae CN', 'ModularData', 'ai-agent', 'database.db'), 'not-sqlite');
    write(join(home, '.zcode', 'cli', 'db', 'db.sqlite'), 'SQLite format 3\0');
    write(join(home, '.cursor', 'mcp.json'), '{}');
    return { home, appData };
  }

  it('接入页 10 个 Agent 全部返回，且状态与真实载体一致', () => {
    const { home, appData } = fixture();
    const list = agentSessionInventory(CARDS, { home, appData });
    expect(list.map((x) => x.agent)).toEqual(CARDS);
    const by = new Map(list.map((x) => [x.agent, x]));
    expect(by.get('Claude Code')?.state).toBe('source');
    expect(by.get('Qoder CN')?.state).toBe('source');
    expect(by.get('Codex')?.state).toBe('source');
    expect(by.get('deepseek harness')?.state).toBe('source');
    expect(by.get('WorkBuddy')?.sources).toEqual(['workbuddy', 'workbuddy-projects']);
    // 2026-12-10：Trae CN 已有内置解密读取器（trae:import），载体在即「已适配」，不再是「暂不支持读取」
    expect(by.get('Trae Code CN')?.state).toBe('source');
    expect(by.get('Trae Code CN')?.sources).toEqual(['trae-code-cn']);
    expect(by.get('Trae Code CN')?.paths[0]).toBe(join(appData, 'Trae CN', 'ModularData', 'ai-agent', 'database.db'));
    expect(by.get('Zcode')?.state).toBe('source');
    expect(by.get('Zcode')?.sources).toEqual(['zcode']);
    // 只有 ~/.cursor/mcp.json → 未发现会话，不再误报「不可读」
    expect(by.get('Cursor')?.state).toBe('no_store');
    expect(by.get('Qwen Code')?.state).toBe('no_store');
    expect(by.get('SCNet 计算服务')?.state).toBe('no_store');
  });

  it('SCNet 目录存在即登记为可扫源，不再归入不可读', () => {
    const home = root();
    const dir = join(home, '.sclaw', 'agent', 'projects');
    mkdirSync(join(dir, 'p', 'sessions'), { recursive: true });
    write(join(dir, 'p', 'sessions', 's.jsonl'), '{"type":"session","id":"s"}\n');
    const b = agentSessionInventory(['SCNet 计算服务'], { home, appData: join(home, 'Roaming') });
    expect(b[0]).toMatchObject({ agent: 'SCNet 计算服务', state: 'source', sources: ['scnet'], paths: [dir] });
    const src = defaultAgentSources({ home, agents: ['SCNet 计算服务'] }).find((s) => s.name === 'scnet');
    expect(src?.parser).toBe('scnet-jsonl');
  });

  it('清单数量随接入卡片增减：不写死 10 条，新增未知 Agent 也不丢行', () => {
    const { home, appData } = fixture();
    expect(agentSessionInventory(['Claude Code'], { home, appData })).toHaveLength(1);
    const grew = agentSessionInventory(['Claude Code', 'New Agent'], { home, appData });
    expect(grew).toHaveLength(2);
    expect(grew[1]).toMatchObject({ agent: 'New Agent', state: 'no_store' });
    expect(grew[1].reason).toContain('尚未登记');
    expect(agentSessionInventory([], { home, appData })).toEqual([]);
  });

  it('覆盖读数按卡片聚合：WorkBuddy 两个源相加，非卡片源不混进列表', () => {
    const { home, appData } = fixture();
    const bindings = agentSessionInventory(['WorkBuddy'], { home, appData });
    const rows = [
      { agent: 'workbuddy', sessions: 2, turns: 5, last_activity_at: 100 },
      { agent: 'workbuddy-projects', sessions: 3, turns: 7, last_activity_at: 200 },
      { agent: 'webchat-export', sessions: 1, turns: 1, last_activity_at: 300 },
    ];
    const coverage = buildAgentCoverage(bindings, rows);
    expect(coverage).toHaveLength(1);
    expect(coverage[0]).toMatchObject({
      agent: 'WorkBuddy', sessions: 5, turns: 12, last_activity_at: 200, state: 'collecting',
      sources: ['workbuddy', 'workbuddy-projects'],
    });
  });

  it('已适配但库里 0 会话显示 idle，不伪造采集读数', () => {
    const { home, appData } = fixture();
    const coverage = buildAgentCoverage(agentSessionInventory(['Claude Code'], { home, appData }), []);
    expect(coverage[0]).toMatchObject({ agent: 'Claude Code', sessions: 0, turns: 0, state: 'idle' });
  });

  // 2026-12-10 用户实测：采集成功读出 17 会话 / 502 轮次，卡片却仍显示「暂不支持读取 0 会话」。
  // 根因是 Trae 规则 sources 为空 → 库里 trae-code-cn 的读数永远聚合不到这张卡上。
  it('Trae CN 解密采集后覆盖卡按库里 trae-code-cn 读数聚合，不再报暂不支持', () => {
    const { home, appData } = fixture();
    const bindings = agentSessionInventory(['Trae Code CN'], { home, appData });
    expect(bindings[0].state).toBe('source');
    const coverage = buildAgentCoverage(bindings, [
      { agent: 'trae-code-cn', sessions: 17, turns: 502, last_activity_at: 1_790_000_000_000 },
      { agent: 'claude-code', sessions: 9, turns: 30, last_activity_at: 1_789_000_000_000 },
    ]);
    expect(coverage).toHaveLength(1);
    expect(coverage[0]).toMatchObject({
      agent: 'Trae Code CN', sessions: 17, turns: 502, state: 'collecting', sources: ['trae-code-cn'],
    });
    expect(coverage[0].reason).toBeUndefined();
  });

  it('Trae CN 载体不存在时如实回落未发现会话，不假装已适配', () => {
    const home = root();
    const bindings = agentSessionInventory(['Trae Code CN'], { home, appData: join(home, 'Roaming') });
    expect(bindings[0]).toMatchObject({ agent: 'Trae Code CN', state: 'no_store', sources: [] });
    expect(bindings[0].reason).toContain('未发现 Trae CN 会话库');
  });
});