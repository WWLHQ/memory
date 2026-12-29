// 批次165（QUAL-07 第六批）：从 main.ts 抽出的采集服务 / 会话 IPC / 反思装配三个域的行为契约。
// 假 deps + 真实临时目录：验证门禁、游标/回填状态、审计与采集触发真按原语义执行。
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { IPC } from '../ipcChannels.ts';
import { classifiedPath } from '../../shared/dataLayout.ts';
import { CHAT_EXPORTS_DEFAULT_DIR, createCollectorService, type CollectorServiceDeps } from '../collectorService.ts';
import { createSessionAudit } from '../sessionAudit.ts';
import { registerSessionIpc, type SessionIpcDeps } from '../ipc/sessionIpc.ts';
import { registerReflectWiring, type ReflectWiringDeps } from '../ipc/reflectWiring.ts';
import type { TenantContext } from '../../types/home.ts';

type Handler = (e: unknown, ...args: unknown[]) => unknown;

const roots: string[] = [];
afterEach(() => {
  while (roots.length > 0) {
    const dir = roots.pop()!;
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});
function tempRoot(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  roots.push(dir);
  return dir;
}

const CTX = {
  user_id: 'u1', team_id: 't1', enterprise_id: 'e1', role: 'member', perspective: 'desktop', session_id: 'sid',
} as unknown as TenantContext;
const TRIPLE = { user_id: 'kernel', team_id: 't1', enterprise_id: 'e1' };

function scanOf(over: Partial<{
  collected: number; turns: unknown[]; cursors: Record<string, unknown>; skipped: string[];
}> = {}) {
  return {
    collected: over.collected ?? 0,
    deduped: 0,
    roleSkipped: 0,
    skipped: over.skipped ?? [],
    items: [],
    turns: over.turns ?? [],
    cursors: over.cursors ?? {},
    ts: 1,
  };
}

async function collectorHarness(over: Partial<CollectorServiceDeps> = {}, sessionStoreOverride?: unknown) {
  const root = tempRoot('mam-col-');
  const audits: Array<{ action: string; projectId: string; detail: Record<string, unknown> }> = [];
  const logs: Array<{ step: string; detail?: unknown }> = [];
  const scanFn = vi.fn(async (_opts?: unknown) => scanOf());
  const sessionStore = sessionStoreOverride === undefined
    ? {
        appendTurns: vi.fn(() => ({
          session_ids: ['ses_1'], sessionsCreated: 1, sessionsUpdated: 0, turnsInserted: 1, turnsSkipped: 0,
        })),
        linkTurnMemories: vi.fn(() => 1),
        recordSourceHealth: vi.fn(() => []),
      }
    : sessionStoreOverride;
  const deps: CollectorServiceDeps = {
    userData: root,
    libRoot: root,
    collectorCursorFile: join(root, 'collector-cursor.json'),
    sessionBackfillCursorFile: join(root, 'session-backfill-cursor.json'),
    storage: {
      getMemory: vi.fn(async () => null),
      appendAudit: vi.fn(async () => true),
    } as unknown as CollectorServiceDeps['storage'],
    vector: {} as CollectorServiceDeps['vector'],
    sessionStore: sessionStore as never,
    tenantTriple: TRIPLE,
    l0Vault: {} as CollectorServiceDeps['l0Vault'],
    l0BackupStore: {} as CollectorServiceDeps['l0BackupStore'],
    getLlmGateway: () => null,
    getRefineQueueDir: () => null,
    sessionSummaryProxyOptions: async () => ({ priceCap: null, costCap: null, usedToday: 0 }),
    appendSessionAudit: vi.fn(async (action, projectId, detail) => {
      audits.push({ action, projectId, detail });
    }),
    gateRuntime: () => ({ gateJudge: {}, gateConfig: {} }) as never,
    actionLog: ((..._a: unknown[]) => false) as unknown as CollectorServiceDeps['actionLog'],
    mlog: (step, detail) => { logs.push({ step, detail }); },
    env: {},
    platform: 'linux',
    scanSessionLogs: scanFn as never,
    sleep: async () => {},
    ...over,
  };
  const svc = await createCollectorService(deps);
  return { root, svc, scanFn, sessionStore, audits, logs, deps };
}

describe('批次165：collectorService（采集接线 + 会话回填抽出）', () => {
  it('默认可见性与接入卡片名单：无 agent-onboard.json → project + 空名单', async () => {
    const h = await collectorHarness();
    expect(h.svc.defaultSessionVisibility()).toBe('project');
    expect(h.svc.onboardCardNames()).toEqual([]);
  });

  it('接入页卡片 enable 共享决定可见性：任一 project_share=false → private，名单为卡片 key', async () => {
    const h = await collectorHarness();
    const f = classifiedPath(h.root, 'agent-onboard.json');
    mkdirSync(join(h.root, 'config'), { recursive: true });
    writeFileSync(f, JSON.stringify({
      cards: {
        'Claude Code': { isolation: { project_share: true } },
        Trae: { isolation: { project_share: false } },
      },
    }));
    expect(h.svc.defaultSessionVisibility()).toBe('private');
    expect(h.svc.onboardCardNames()).toEqual(['Claude Code', 'Trae']);
  });

  it('会话回填：sessionOnly 扫描 → 游标落盘 → 落会话轮次 → 审计 session_backfill(done)', async () => {
    const h = await collectorHarness();
    h.scanFn
      .mockResolvedValueOnce(scanOf({
        collected: 2, skipped: ['无文件'],
        turns: [{ session_key: 'k1', role: 'user', content: 'hi', ts: 1 }],
        cursors: { claude: { offset: 10 } },
      }) as never)
      .mockResolvedValueOnce(scanOf({ cursors: { claude: { offset: 10 } } }) as never);

    await h.svc.runSessionBackfill();
    const st = h.svc.getSessionBackfillState();
    expect(st).toMatchObject({ running: false, done: true, rounds: 2, turns: 1, sessionsCreated: 1, sessionsUpdated: 0 });
    expect(st.skipped).toEqual([]);
    expect(h.scanFn).toHaveBeenCalledTimes(2);
    const firstOpts = h.scanFn.mock.calls[0][0] as Record<string, unknown>;
    expect(firstOpts).toMatchObject({ sessionOnly: true, maxTurnsPerRun: 2000, sessionProjectId: 'P1' });
    const store = h.sessionStore as unknown as { appendTurns: { mock: { calls: unknown[] } }; linkTurnMemories: { mock: { calls: unknown[] } } };
    expect(store.appendTurns.mock.calls).toHaveLength(1);
    expect((store.linkTurnMemories.mock.calls[0] as unknown[])[0]).toEqual(['ses_1']);
    const cur = JSON.parse(readFileSync(h.deps.sessionBackfillCursorFile, 'utf8')) as Record<string, unknown>;
    expect(cur.cursor).toEqual({ claude: { offset: 10 } });
    expect(h.audits.at(-1)).toMatchObject({ action: 'session_backfill', projectId: 'P1' });
    expect(h.audits.at(-1)!.detail).toMatchObject({ rounds: 2, turns: 1, done: true });
    expect(h.svc.isSessionBackfillInFlight()).toBe(false);
  });

  it('会话回填：会话存储未初始化 → 如实记 error，不调扫描', async () => {
    const h = await collectorHarness({}, null);
    await h.svc.runSessionBackfill();
    expect(h.svc.getSessionBackfillState()).toMatchObject({ running: false, done: false, error: '会话存储未初始化' });
    expect(h.scanFn).not.toHaveBeenCalled();
  });

  it('会话回填：扫描抛错 → 状态记 error、锁释放、审计不落 backfill-done', async () => {
    const h = await collectorHarness();
    h.scanFn.mockRejectedValueOnce(new Error('disk boom'));
    await h.svc.runSessionBackfill();
    expect(h.svc.getSessionBackfillState()).toMatchObject({ running: false, error: 'disk boom' });
    expect(h.svc.isSessionBackfillInFlight()).toBe(false);
    expect(h.audits).toHaveLength(0);
  });

  it('采集源含 webchat-export 且目录随 setChatExportsDir 变更；轮转 offset 改变首源', async () => {
    const h = await collectorHarness();
    const s0 = h.svc.buildSources();
    const webchat = s0.find((s) => s.name === 'webchat-export');
    // 默认采集路径 = AI对话归档（用户 2026-12-26 指定）
    expect(webchat?.dir).toBe(CHAT_EXPORTS_DEFAULT_DIR);
    h.svc.setChatExportsDir(join(h.root, 'new-exports'));
    expect(h.svc.getChatExportsDir()).toBe(join(h.root, 'new-exports'));
    const s1 = h.svc.buildSources();
    expect(s1.find((s) => s.name === 'webchat-export')?.dir).toBe(join(h.root, 'new-exports'));
    const rotated = h.svc.buildSources(1);
    expect(rotated.map((s) => s.name)).toEqual([...s1.slice(1), s1[0]].map((s) => s.name));
  });

  it('采集默认目录缺失 → 不自动创建；chat-exports.json 显式指定的目录优先', async () => {
    const missing = join(tempRoot('mam-col-missing-'), 'AI对话归档');
    const h1 = await collectorHarness({ defaultChatExportsDir: missing });
    expect(h1.svc.getChatExportsDir()).toBe(missing);
    expect(existsSync(missing)).toBe(false); // 缺目录不擅自建，交给接入页引导用户指定
    expect(h1.svc.buildSources().find((s) => s.name === 'webchat-export')?.dir).toBe(missing);

    const h2 = await collectorHarness();
    const explicit = join(h2.root, 'my-exports');
    mkdirSync(dirname(classifiedPath(h2.root, 'chat-exports.json')), { recursive: true });
    writeFileSync(classifiedPath(h2.root, 'chat-exports.json'), JSON.stringify({ dir: explicit }), 'utf8');
    const svc2 = await createCollectorService({ ...h2.deps, defaultChatExportsDir: join(h2.root, 'default-not-used') });
    expect(svc2.getChatExportsDir()).toBe(explicit);
  });

  it('detectedAgentNames：并入去重且能给 buildSources 当白名单', async () => {
    const h = await collectorHarness();
    h.svc.addDetectedAgentNames(['Claude Code', 'Claude Code', 'Trae']);
    expect(h.svc.getDetectedAgentNames()).toEqual(['Claude Code', 'Trae']);
    h.svc.addDetectedAgentNames([]);
    expect(h.svc.getDetectedAgentNames()).toHaveLength(2);
    const names = h.svc.buildSources().map((s) => s.name);
    expect(names.length).toBeGreaterThan(0);
  });
});

function sessionHarness(over: Partial<SessionIpcDeps> = {}, collectorOver: Record<string, unknown> = {}) {
  const root = tempRoot('mam-sess-');
  const handlers = new Map<string, Handler>();
  const handleIpc = ((channel: string, fn: Handler) => { handlers.set(channel, fn); }) as unknown as SessionIpcDeps['handleIpc'];
  const logs: Array<{ scope: string; action: string; data?: unknown }> = [];
  const actionLog = ((scope: string, action: string, data?: unknown) => {
    logs.push({ scope, action, data });
    return false;
  }) as unknown as SessionIpcDeps['actionLog'];
  const audit = createSessionAudit({
    storage: { appendAudit: vi.fn(async () => true) } as never,
    getTenantTriple: () => TRIPLE,
    mlog: () => {},
  });
  const reconciler = {
    last: null, stopped: false, intervalMs: 300_000, consecutiveFails: 0, autoRetryStopped: false,
    runOnce: vi.fn(async () => scanOf({ collected: 3 })),
  };
  const collector = {
    reconciler,
    buildSources: () => [
      { name: 'a', dir: root },
      { name: 'b', dir: join(root, 'missing') },
    ],
    onboardCardNames: () => ['Claude Code'],
    getDetectedAgentNames: () => [],
    isSessionBackfillInFlight: () => false,
    runSessionBackfill: vi.fn(async () => {}),
    getSessionBackfillState: () => ({ running: false, done: true, rounds: 1, turns: 0, sessionsCreated: 0, sessionsUpdated: 0, skipped: [] }),
    getLastApply: () => ({ written: 1, filtered: 0, duplicated: 0, failed: 2, failed_l0_locked: 2, ts: 5 }),
    addDetectedAgentNames: vi.fn(),
    ...collectorOver,
  };
  const sessionStore = {
    listSessions: vi.fn((_opts?: unknown) => ({ items: [], total: 0 })),
    health: vi.fn(() => ({ ok: true, sessions: 0 })),
    coverage: vi.fn(() => []),
    projects: vi.fn(() => []),
    sourceHealth: vi.fn(() => []),
  };
  const deps: SessionIpcDeps = {
    handleIpc, actionLog, mlog: () => {},
    requireSessionContext: () => CTX,
    requireAdminContext: () => CTX,
    requireDataUse: () => ({ ok: true, ctx: CTX }),
    requireSession: () => ({ ok: true, ctx: CTX }),
    storage: { appendAudit: vi.fn(async () => true), listMemories: vi.fn(async () => []) } as never,
    sessionStore: sessionStore as never,
    sessionAudit: audit,
    collector: collector as never,
    getLlmGateway: () => null,
    sessionSummaryProxyOptions: async () => ({ priceCap: null, costCap: null, usedToday: 0 }),
    runSessionRetention: vi.fn(async () => ({ ok: true })),
    isRecollectInFlight: () => true,
    ...over,
  };
  registerSessionIpc(deps);
  return { root, handlers, logs, reconciler, collector, sessionStore, deps };
}

describe('批次165：ipc/sessionIpc（会话交接与采集触发 IPC 抽出）', () => {
  it('sessionBackfillStart：数据用途门禁拒绝直回错误；并发中拒绝再次触发；允许时才真启动', async () => {
    const denied = sessionHarness({ requireDataUse: () => ({ ok: false, error: '需要登录后操作' }) });
    expect(await denied.handlers.get(IPC.sessionBackfillStart)!(null, 's')).toEqual({ ok: false, error: '需要登录后操作' });
    expect(denied.collector.runSessionBackfill).not.toHaveBeenCalled();

    const busy = sessionHarness({}, { isSessionBackfillInFlight: () => true });
    const rBusy = busy.handlers.get(IPC.sessionBackfillStart)!(null, 's') as Record<string, unknown>;
    expect(rBusy).toMatchObject({ ok: false, error: '会话历史回填正在运行，请稍后查看进度' });
    expect(busy.collector.runSessionBackfill).not.toHaveBeenCalled();

    const ok = sessionHarness();
    const rOk = ok.handlers.get(IPC.sessionBackfillStart)!(null, 's') as Record<string, unknown>;
    expect(rOk).toMatchObject({ ok: true, started: true });
    expect(ok.collector.runSessionBackfill).toHaveBeenCalledTimes(1);
    expect((ok.handlers.get(IPC.sessionBackfillStatus)!(null, 's') as Record<string, unknown>).ok).toBe(true);
  });

  it('collectorStatus：透传 reconciler 状态、apply 与 l0_locked_writes / recollecting', () => {
    const h = sessionHarness();
    const r = h.handlers.get(IPC.collectorStatus)!(null, 's') as Record<string, unknown>;
    expect(r).toMatchObject({
      ok: true, running: true, intervalMs: 300_000, consecutiveFails: 0, autoRetryStopped: false,
      l0_locked_writes: true, recollecting: true,
    });
    expect(r.apply).toMatchObject({ written: 1, failed: 2, failed_l0_locked: 2 });
  });

  it('collectorTriggerNow：门禁拒绝零值回执；成功并入白名单并跑一轮；异常占位 → advanced=false', async () => {
    const denied = sessionHarness({ requireDataUse: () => ({ ok: false, error: '未登录' }) });
    const r0 = await denied.handlers.get(IPC.collectorTriggerNow)!(null, ['Claude Code'], 's') as Record<string, unknown>;
    expect(r0).toMatchObject({ ok: false, error: '未登录', collected: 0, deduped: 0, roleSkipped: 0 });
    expect(denied.reconciler.runOnce).not.toHaveBeenCalled();

    const ok = sessionHarness();
    const r1 = await ok.handlers.get(IPC.collectorTriggerNow)!(null, ['Trae'], 's') as Record<string, unknown>;
    expect(r1).toMatchObject({ ok: true, advanced: true, collected: 3 });
    expect(ok.collector.addDetectedAgentNames).toHaveBeenCalledWith(['Trae']);
    expect(ok.reconciler.runOnce).toHaveBeenCalledTimes(1);

    const failed = sessionHarness({}, {
      reconciler: { last: null, stopped: false, intervalMs: 1, consecutiveFails: 2, autoRetryStopped: false, runOnce: vi.fn(async () => scanOf({ skipped: ['采集异常: boom'] })) },
    });
    const r2 = await failed.handlers.get(IPC.collectorTriggerNow)!(null, [], 's') as Record<string, unknown>;
    expect(r2).toMatchObject({ ok: true, advanced: false });
    expect(failed.collector.addDetectedAgentNames).not.toHaveBeenCalled();
  });

  it('sessionList：存储缺失如实报错；有存储时按过滤条件映射并返回分页', () => {
    const none = sessionHarness({ sessionStore: null });
    expect(none.handlers.get(IPC.sessionList)!(null, {}, 's')).toMatchObject({ ok: false, error: '会话存储未初始化（见启动日志 session:store-init-failed）' });
    const h = sessionHarness();
    const r = h.handlers.get(IPC.sessionList)!(null, { project_id: 'P2', status: 'active', limit: 5 }, 's') as Record<string, unknown>;
    expect(r).toMatchObject({ ok: true, items: [], total: 0 });
    const arg = h.sessionStore.listSessions.mock.calls[0][0] as Record<string, unknown>;
    expect(arg).toMatchObject({ project_id: 'P2', status: 'active', limit: 5 });
  });

  it('sessionCoverage：源启用数按目录存在性计、代理名单来自接入卡片', () => {
    const h = sessionHarness();
    const r = h.handlers.get(IPC.sessionCoverage)!(null, 's') as Record<string, unknown>;
    expect(r).toMatchObject({ ok: true, sources: { enabled: 1, total: 2 } });
    const agents = r.agents as Array<Record<string, unknown>>;
    expect(agents).toHaveLength(1);
    expect(agents[0].agent).toBe('Claude Code');
    expect((r.collector as Record<string, unknown>)).toMatchObject({ running: true, intervalMs: 300_000 });
  });
});

async function reflectHarness(over: Partial<ReflectWiringDeps> = {}) {
  const handlers = new Map<string, Handler>();
  const handleIpc = ((channel: string, fn: Handler) => { handlers.set(channel, fn); }) as unknown as ReflectWiringDeps['handleIpc'];
  const storage = {
    listMemories: vi.fn(async () => []),
    queryAudit: vi.fn(async () => []),
    appendAudit: vi.fn(async () => true),
  };
  const deps: ReflectWiringDeps = {
    handleIpc,
    requireSession: () => ({ ok: true, ctx: CTX }),
    storage: storage as never,
    getSessionStore: () => null,
    getTenantTriple: () => TRIPLE,
    getLlmGateway: () => null,
    getHybrid: () => undefined,
    l0Vault: {} as never,
    l0BackupStore: {} as never,
    userData: tempRoot('mam-reflect-'),
    mlog: () => {},
    ...over,
  };
  const api = await registerReflectWiring(deps);
  return { handlers, storage, api, deps };
}

describe('批次165：ipc/reflectWiring（反思装配抽出）', () => {
  it('注册 reflect:* 全量 handler 并返回自动反思 sweep 与 notifier', async () => {
    const h = await reflectHarness();
    for (const ch of [IPC.reflectRun, IPC.reflectApprove, IPC.reflectWriteback, IPC.reflectPersist, IPC.reflectSlo, IPC.reflectDirectiveSave]) {
      expect(h.handlers.has(ch), ch).toBe(true);
    }
    expect(typeof h.api.reflectNotifier.enqueue).toBe('function');
    expect(typeof h.api.reflectNotifier.sweep).toBe('function');
  });

  it('runAutoReflectSweep：会话存储缺失如实 skip；无到期会话返回 ran:0（不跑 LLM）', async () => {
    const noStore = await reflectHarness({ getSessionStore: () => null });
    await expect(noStore.api.runAutoReflectSweep()).resolves.toEqual({ skipped: 'session_store_unavailable' });

    const listSessions = vi.fn(() => ({ items: [] }));
    const h = await reflectHarness({ getSessionStore: () => ({ listSessions }) as never });
    await expect(h.api.runAutoReflectSweep()).resolves.toEqual({ ran: 0, reason: 'no_due_session' });
    expect(listSessions).toHaveBeenCalledTimes(1);
    expect(h.storage.queryAudit).toHaveBeenCalledWith({ action: 'reflect' });
  });

  it('2026-12-29 自动反思 sweep 必须透传会话 project_id，多项目账本下不得再撞“未提供 project_id”', async () => {
    const now = Date.now();
    const due = {
      session_id: 'ses_due_p1', project_id: 'P1', owner_user_id: 'u1',
      status: 'idle', turn_count: 12, last_activity_at: now - 10 * 60_000,
    };
    const listSessions = vi.fn(() => ({ items: [due] }));
    const multiProjectMems = ['P1', '记忆系统', 'inbox'].map((pid) => ({
      mem_id: `m_${pid}`, project_id: pid, layer: 'L1', category: 'decision',
      content: '测试记忆', doc: '{}', created_at: now, updated_at: now,
    }));
    const h = await reflectHarness({
      getSessionStore: () => ({ listSessions }) as never,
      getLlmGateway: () => null,
    });
    h.storage.listMemories.mockResolvedValue(multiProjectMems as never);
    // 未传 project_id 时 resolveProjectId 在多项目账本下抛 McpToolError、零 reflect 审计；
    // 透传后进入 reflectMemory，假存储无匹配证据 → 如实落 NO_EVIDENCE 的 reflect 审计。
    await expect(h.api.runAutoReflectSweep()).rejects.toMatchObject({ code: 'NO_EVIDENCE' });
    expect(h.storage.appendAudit).toHaveBeenCalledWith(expect.objectContaining({
      action: 'reflect',
      detail: expect.objectContaining({ code: 'NO_EVIDENCE', client: 'auto_reflect' }),
    }));
  });

  it('2026-12-29 自动反思 sweep 跳过缺 project_id 的会话，防止再次空转', async () => {
    const now = Date.now();
    const listSessions = vi.fn(() => ({ items: [{
      session_id: 'ses_no_pid', project_id: '', owner_user_id: 'u1',
      status: 'idle', turn_count: 12, last_activity_at: now - 10 * 60_000,
    }] }));
    const h = await reflectHarness({ getSessionStore: () => ({ listSessions }) as never });
    await expect(h.api.runAutoReflectSweep()).resolves.toEqual({ ran: 0, reason: 'no_due_session' });
    expect(h.storage.appendAudit).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'reflect' }));
  });
});
