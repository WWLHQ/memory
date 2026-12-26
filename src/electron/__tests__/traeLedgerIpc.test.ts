// 批次164（QUAL-07 第五批）：从 main.ts 抽出的两个域——ipc/traeIpc.ts 与 ipc/ledgerResetIpc.ts 的行为契约。
// 假 deps + 真实临时目录：验证权限门禁、落库/审计副作用、状态文件与并发锁确实按原语义执行。
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { IPC } from '../ipcChannels.ts';
import { registerTraeIpc, type TraeIpcDeps } from '../ipc/traeIpc.ts';
import { registerLedgerResetIpc, type LedgerResetIpcDeps } from '../ipc/ledgerResetIpc.ts';
import type { TenantContext } from '../../types/home.ts';
import type { Reconciler } from '../../core/memagent/sessionCollector.ts';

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
  user_id: 'u1', team_id: 't1', enterprise_id: 'e1', role: 'admin', perspective: 'desktop', session_id: 'sid',
} as unknown as TenantContext;
const TRIPLE = { user_id: 'kernel', team_id: 't1', enterprise_id: 'e1' };

const NOW = 1_700_000_000_000;
const HOUR = 60 * 60_000;

// ── Trae 域 ───────────────────────────────────────────────────────────────────
function traeHarness(over: Partial<TraeIpcDeps> = {}) {
  const root = tempRoot('mam-trae-');
  const dbPath = join(root, 'database.db');
  const handlers = new Map<string, Handler>();
  const handleIpc = ((channel: string, fn: Handler) => { handlers.set(channel, fn); }) as unknown as TraeIpcDeps['handleIpc'];
  const logs: Array<{ scope: string; action: string; data?: unknown }> = [];
  const actionLog = ((scope: string, action: string, data?: unknown) => {
    logs.push({ scope, action, data });
    return false;
  }) as unknown as TraeIpcDeps['actionLog'];
  const mlogs: Array<{ step: string; detail?: unknown }> = [];
  const mlog = (step: string, detail?: unknown) => { mlogs.push({ step, detail }); };
  const audits: unknown[] = [];
  const appendAudit = vi.fn(async (rec: unknown) => { audits.push(rec); return true; });
  const sessionStore = {
    ensureSessions: vi.fn(() => new Map([['k1', 'ses_1']])),
    appendTurns: vi.fn(() => ({
      session_ids: ['ses_1'], sessionsCreated: 1, sessionsUpdated: 0, turnsInserted: 2, turnsSkipped: 0,
    })),
    linkTurnMemories: vi.fn(() => 1),
  };
  const importSessions = vi.fn(async (_deps?: unknown) => ({
    ok: true, sessions: 1, turns: 2, keyMode: 'hex64', elapsedMs: 12, scannedMb: 3,
    prepared: [{ session_key: 'k1' }] as never[],
    samples: ['样例标题'],
  }));
  const deps: TraeIpcDeps = {
    handleIpc, actionLog, mlog,
    requireDataUse: () => ({ ok: true, ctx: CTX }),
    requireSessionContext: () => CTX,
    getSessionStore: () => sessionStore as never,
    getStorage: () => ({ appendAudit }) as never,
    getTenantTriple: () => TRIPLE,
    defaultSessionVisibility: () => 'project',
    userData: root,
    dbPath,
    scanScript: join(root, 'trae-key-scan.py'),
    isPackaged: false,
    env: {},
    platform: 'win32',
    now: () => NOW,
    importSessions: importSessions as never,
    autoStart: false,
    ...over,
  };
  const handle = registerTraeIpc(deps);
  return { root, dbPath, handlers, handle, logs, mlogs, audits, appendAudit, sessionStore, importSessions };
}

describe('批次164：ipc/traeIpc', () => {
  it('traeImport：数据用途门禁拒绝时不启动采集、不改状态', async () => {
    const h = traeHarness({
      requireDataUse: () => ({ ok: false, error: '需要登录后操作', code: 'E_AUTH_SESSION' }),
    });
    const r = await h.handlers.get(IPC.traeImport)!(null, 's') as Record<string, unknown>;
    expect(r).toMatchObject({ ok: false, error: '需要登录后操作', sessions: 0, turns: 0 });
    expect(h.importSessions).not.toHaveBeenCalled();
    expect(h.handle.isInFlight()).toBe(false);
  });

  it('traeImport：会话上下文失效时如实拒绝，并释放并发锁（可再次触发）', async () => {
    const h = traeHarness({
      requireSessionContext: () => { throw new Error('会话已过期'); },
    });
    const r = await h.handlers.get(IPC.traeImport)!(null, 's') as Record<string, unknown>;
    expect(String(r.error)).toContain('未登录或会话已失效，无法采集：会话已过期');
    expect(h.importSessions).not.toHaveBeenCalled();
    expect(h.handle.isInFlight()).toBe(false);
    expect(h.logs.some((l) => l.scope === 'ipc' && l.action === IPC.traeImport)).toBe(true);
  });

  it('traeImport 成功：落会话轮次 + 写 machine 租户审计 + 状态文件记 last_sig', async () => {
    const h = traeHarness();
    writeFileSync(h.dbPath, 'x'.repeat(10));
    const sig = h.handle.traeDbSignature();
    expect(sig).toMatch(/^10:\d+:$/);

    const r = await h.handlers.get(IPC.traeImport)!(null, 's') as Record<string, unknown>;
    expect(r).toMatchObject({ ok: true, sessions: 1, turns: 2, inserted: 2, skipped: 0, created: 1, keyMode: 'hex64' });
    expect(h.sessionStore.ensureSessions).toHaveBeenCalledTimes(1);
    expect(h.sessionStore.appendTurns).toHaveBeenCalledTimes(1);
    expect(h.sessionStore.linkTurnMemories).toHaveBeenCalledWith(['ses_1']);
    const audit = h.audits[0] as Record<string, unknown>;
    expect(audit).toMatchObject({ action: 'session_ingest', project_id: 'P1', team_id: 't1', enterprise_id: 'e1' });
    expect((audit.detail as Record<string, unknown>)).toMatchObject({ source: 'trae-import', origin: 'manual', turns_inserted: 2 });
    // 采集账号归属：本机内核用户 + 默认可见性（不留成 private/owner=null）
    const call = h.importSessions.mock.calls[0][0] as { account: Record<string, unknown>; dbPath: string; scriptPath: string };
    expect(call.account).toEqual({ user_id: 'kernel', team_id: 't1', enterprise_id: 'e1', visibility: 'project' });
    expect(call.dbPath).toBe(h.dbPath);
    expect(call.scriptPath).toBe(join(h.root, 'trae-key-scan.py'));
    // 状态文件：last_sig = 当前库签名（自动轮询不会紧接着重跑）
    const st = JSON.parse(readFileSync(join(h.root, 'trae-import-state.json'), 'utf8')) as Record<string, unknown>;
    expect(st).toMatchObject({ last_sig: sig, last_ok_at: NOW });
    expect(h.handle.isInFlight()).toBe(false);
  });

  it('traeImport：采集落库后回调 onSessionsImported（采集一次自动导出一次）；回调失败不阻断采集', async () => {
    const seen: string[][] = [];
    const h = traeHarness({ onSessionsImported: (ids) => { seen.push([...ids]); } });
    writeFileSync(h.dbPath, 'x'.repeat(10));
    const r = await h.handlers.get(IPC.traeImport)!(null, 's') as Record<string, unknown>;
    expect(r).toMatchObject({ ok: true, inserted: 2 });
    expect(seen).toEqual([['ses_1']]);
    expect(h.mlogs.some((l) => l.step === 'vault-export:auto-fail')).toBe(false);

    const h2 = traeHarness({ onSessionsImported: async () => { throw new Error('导出目录不可写'); } });
    writeFileSync(h2.dbPath, 'x'.repeat(10));
    const r2 = await h2.handlers.get(IPC.traeImport)!(null, 's') as Record<string, unknown>;
    expect(r2).toMatchObject({ ok: true, inserted: 2 });
    expect(h2.mlogs.some((l) => l.step === 'vault-export:auto-fail')).toBe(true);
  });

  it('traeImport：扫描失败回 ok:false + warn 审计，不写会话轮次', async () => {
    const h = traeHarness();
    h.importSessions.mockResolvedValueOnce({ ok: false, sessions: 0, turns: 0, error: '密钥扫描失败', keyMode: 'none' } as never);
    const r = await h.handlers.get(IPC.traeImport)!(null, 's') as Record<string, unknown>;
    expect(r).toMatchObject({ ok: false, error: '密钥扫描失败', keyMode: 'none', sessions: 0, turns: 0 });
    expect(h.sessionStore.appendTurns).not.toHaveBeenCalled();
    expect(h.logs.some((l) => l.action === 'import-failed')).toBe(true);
    expect(existsSync(join(h.root, 'trae-import-state.json'))).toBe(false);
  });

  it('traeImport：会话存储未初始化时直接失败（不抛异常）', async () => {
    const h = traeHarness({ getSessionStore: () => null });
    const r = await h.handlers.get(IPC.traeImport)!(null, 's') as Record<string, unknown>;
    expect(r).toMatchObject({ ok: false, sessions: 0, turns: 0 });
    expect(String(r.error)).toContain('会话存储未初始化');
    expect(h.importSessions).not.toHaveBeenCalled();
  });

  it('traeImport：并发点击被锁挡住（inFlight 期间第二次直接拒绝）', async () => {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    const h = traeHarness();
    h.importSessions.mockImplementationOnce(async () => {
      await pending;
      return {
        ok: true, sessions: 1, turns: 1, prepared: [{ session_key: 'k1' }] as never[],
      } as never;
    });
    const first = h.handlers.get(IPC.traeImport)!(null, 's') as Promise<Record<string, unknown>>;
    await Promise.resolve();
    expect(h.handle.isInFlight()).toBe(true);
    const second = await h.handlers.get(IPC.traeImport)!(null, 's') as Record<string, unknown>;
    expect(second).toEqual({
      ok: false, error: 'Trae 会话采集正在进行，请稍后查看覆盖表', sessions: 0, turns: 0,
    });
    release();
    await expect(first).resolves.toMatchObject({ ok: true });
    expect(h.handle.isInFlight()).toBe(false);
  });

  it('自动采集：库不存在 → 不发扫描，只记判据结论 no_db', async () => {
    const h = traeHarness();
    expect(h.handle.traeDbSignature()).toBe('');
    await h.handle.runTraeAutoTick();
    expect(h.importSessions).not.toHaveBeenCalled();
    expect(h.mlogs.find((m) => m.step === 'trae:auto-tick')?.detail).toEqual({ run: false, reason: 'no_db' });
  });

  it('自动采集：库变化才扫；同签名第二次不再扫；成功后写 last_sig', async () => {
    const h = traeHarness();
    writeFileSync(h.dbPath, 'db-v1');
    const sig = h.handle.traeDbSignature();
    await h.handle.runTraeAutoTick();
    expect(h.importSessions).toHaveBeenCalledTimes(1);
    expect((h.importSessions.mock.calls[0][0] as { account: Record<string, unknown> }).account.visibility).toBe('project');
    const st = JSON.parse(readFileSync(join(h.root, 'trae-import-state.json'), 'utf8')) as Record<string, unknown>;
    expect(st).toMatchObject({ last_sig: sig, last_ok_at: NOW, last_attempt_at: NOW });

    await h.handle.runTraeAutoTick();
    expect(h.importSessions).toHaveBeenCalledTimes(1);
    expect(h.mlogs.at(-1)).toEqual({ step: 'trae:auto-tick', detail: { run: false, reason: 'unchanged' } });
  });

  it('自动采集失败：写 next_retry_at=now+1h，退避期内不再扫', async () => {
    let t = NOW;
    const h = traeHarness({ now: () => t });
    writeFileSync(h.dbPath, 'db-v2');
    h.importSessions.mockResolvedValueOnce({ ok: false, sessions: 0, turns: 0, error: 'scan failed' } as never);
    await h.handle.runTraeAutoTick();
    expect(h.importSessions).toHaveBeenCalledTimes(1);
    const st = JSON.parse(readFileSync(join(h.root, 'trae-import-state.json'), 'utf8')) as Record<string, unknown>;
    expect(st).toMatchObject({ last_attempt_at: NOW, next_retry_at: NOW + HOUR });
    expect(st.last_sig).toBeUndefined();

    t = NOW + 60_000; // 退避窗口内
    await h.handle.runTraeAutoTick();
    expect(h.importSessions).toHaveBeenCalledTimes(1);
    expect(h.mlogs.at(-1)).toEqual({ step: 'trae:auto-tick', detail: { run: false, reason: 'backoff' } });

    t = NOW + HOUR; // 到点后重试
    h.importSessions.mockResolvedValueOnce({ ok: true, sessions: 1, turns: 1, prepared: [{ session_key: 'k1' }] as never[] } as never);
    await h.handle.runTraeAutoTick();
    expect(h.importSessions).toHaveBeenCalledTimes(2);
  });
});

// ── 清空重采域 ───────────────────────────────────────────────────────────────
function ledgerHarness(over: Partial<LedgerResetIpcDeps> = {}) {
  const root = tempRoot('mam-ledger-');
  const cursorFile = join(root, 'collector-cursor.json');
  const handlers = new Map<string, Handler>();
  const handleIpc = ((channel: string, fn: Handler) => { handlers.set(channel, fn); }) as unknown as LedgerResetIpcDeps['handleIpc'];
  const logs: Array<{ scope: string; action: string; data?: unknown }> = [];
  const actionLog = ((scope: string, action: string, data?: unknown) => {
    logs.push({ scope, action, data });
    return true;
  }) as unknown as LedgerResetIpcDeps['actionLog'];
  const mlogs: Array<{ step: string; detail?: unknown }> = [];
  const mlog = (step: string, detail?: unknown) => { mlogs.push({ step, detail }); };
  const rows = [
    { mem_id: 'm1', layer: 'L1', created_by_agent: 'claude', content_l1: 'x', deleted: false },
    { mem_id: 'm2', layer: 'L2', created_by_agent: 'codex', content_l1: 'y', deleted: true },
  ];
  const listMemories = vi.fn(async () => rows);
  const deleteMemory = vi.fn(async () => true);
  const appendAudit = vi.fn(async (_rec?: unknown) => true);
  const storage = { listMemories, deleteMemory, appendAudit, beginBatch: vi.fn(), commitBatch: vi.fn() };
  const vector = { remove: vi.fn(async () => true) };
  const scan = (collected: number, ts = NOW) => ({ collected, deduped: 0, roleSkipped: 0, skipped: [], items: [], cursors: {}, ts });
  const runOnce = vi.fn(async (arg?: unknown) => { void arg; return scan(0); });
  const backupBeforeKernelChange = vi.fn(async () => {
    const dir = join(root, 'bk');
    mkdirSync(dir, { recursive: true });
    return dir;
  });
  const reconcileRefineQueueDir = vi.fn(async () => {});
  const drainDaemonPending = vi.fn(async () => {});
  const setCollectorCursor = vi.fn();
  const setCollectorSeen = vi.fn();
  const deps: LedgerResetIpcDeps = {
    handleIpc, actionLog, mlog,
    requireSession: () => ({ ok: true, ctx: CTX }),
    requireAdmin: () => ({ ok: true, ctx: CTX }),
    l0Fail: (e) => ({ ok: false, code: 'E', error: String(e) }),
    storage: storage as never,
    vector: vector as never,
    userData: root,
    collectorCursorFile: cursorFile,
    backupBeforeKernelChange,
    reconcileRefineQueueDir,
    drainDaemonPending,
    buildSources: () => [{}, {}],
    reconciler: { runOnce: runOnce as unknown as Reconciler['runOnce'] },
    getLastApply: () => ({ written: 3, filtered: 1 }),
    setCollectorCursor,
    setCollectorSeen,
    maxPerRound: 50,
    now: () => NOW,
    sleep: async () => {},
    ...over,
  };
  const handle = registerLedgerResetIpc(deps);
  return {
    root, cursorFile, handlers, handle, logs, mlogs, rows, storage, listMemories, deleteMemory, scan,
    appendAudit, vector, runOnce, backupBeforeKernelChange, reconcileRefineQueueDir,
    drainDaemonPending, setCollectorCursor, setCollectorSeen,
  };
}

describe('批次164：ipc/ledgerResetIpc', () => {
  it('ledgerResetPreview：未登录拒绝；已登录返回预览与采集进度', async () => {
    const denied = ledgerHarness({ requireSession: () => ({ ok: false, error: '需要登录后操作', code: 'E_AUTH_SESSION' }) });
    expect(await denied.handlers.get(IPC.ledgerResetPreview)!(null, 's')).toEqual({ ok: false, error: '需要登录后操作' });
    expect(denied.listMemories).not.toHaveBeenCalled();

    const h = ledgerHarness();
    const r = await h.handlers.get(IPC.ledgerResetPreview)!(null, 's') as Record<string, unknown>;
    expect(r.ok).toBe(true);
    expect(r.preview).toMatchObject({ total: 2, tombstones: 1 });
    expect(r.collector).toEqual({ sourceCount: 2, recollecting: false, maxPerRound: 50 });
  });

  it('ledgerResetRecollect：非管理员拒绝；口令不对拒绝且不备份不清空', async () => {
    const denied = ledgerHarness({ requireAdmin: () => ({ ok: false, error: '仅管理员', code: 'E_AUTH_FORBIDDEN' }) });
    expect(await denied.handlers.get(IPC.ledgerResetRecollect)!(null, 'RESET', 's')).toEqual({ ok: false, error: '仅管理员' });
    expect(denied.backupBeforeKernelChange).not.toHaveBeenCalled();

    const h = ledgerHarness();
    const r = await h.handlers.get(IPC.ledgerResetRecollect)!(null, 'DELETE', 's') as Record<string, unknown>;
    expect(r).toEqual({ ok: false, error: '未输入确认口令 RESET，已取消（清空不可逆）' });
    expect(h.backupBeforeKernelChange).not.toHaveBeenCalled();
    expect(h.deleteMemory).not.toHaveBeenCalled();
    expect(h.logs.some((l) => l.action === 'ledger:reset-rejected')).toBe(true);
  });

  it('ledgerResetRecollect：备份失败一律拒绝清空（不留裸奔窗口）', async () => {
    const h = ledgerHarness({
      backupBeforeKernelChange: vi.fn(async () => { throw new Error('磁盘只读'); }),
    });
    const r = await h.handlers.get(IPC.ledgerResetRecollect)!(null, '  reset  ', 's') as Record<string, unknown>;
    expect(r).toEqual({ ok: false, error: '清空前备份失败：磁盘只读' });
    expect(h.listMemories).not.toHaveBeenCalled();
    expect(h.deleteMemory).not.toHaveBeenCalled();
    expect(h.logs.some((l) => l.action === 'ledger:reset-backup-fail')).toBe(true);
  });

  it('ledgerResetRecollect 成功：备份游标 → 清空 → 归零游标写盘 → 审计 → 后台补采到空轮', async () => {
    const h = ledgerHarness();
    writeFileSync(h.cursorFile, JSON.stringify({ cursor: { a: 1 }, seen: ['h'] }));
    const seq = [{ collected: 2 }, { collected: 0 }];
    h.runOnce.mockImplementation(async () => {
      const collected = seq.shift()?.collected ?? 0;
      return h.scan(collected);
    });

    const r = await h.handlers.get(IPC.ledgerResetRecollect)!(null, 'RESET', 's') as Record<string, unknown>;
    expect(r).toMatchObject({
      ok: true, backup_dir: join(h.root, 'bk'), cursor_reset: true, recollecting: true,
    });
    expect((r.report as Record<string, unknown>)).toMatchObject({ total: 2, purged: 2, failed: 0 });
    expect(h.backupBeforeKernelChange).toHaveBeenCalledWith('ledger-reset', 'ledger:reset-backup');
    // 游标文件先被拷进备份目录，再被归零覆盖
    expect(existsSync(join(h.root, 'bk', 'collector-cursor.json'))).toBe(true);
    expect(JSON.parse(readFileSync(join(h.root, 'bk', 'collector-cursor.json'), 'utf8'))).toMatchObject({ cursor: { a: 1 } });
    expect(h.setCollectorCursor).toHaveBeenCalledWith({});
    expect(h.setCollectorSeen).toHaveBeenCalledTimes(1);
    expect([...h.setCollectorSeen.mock.calls[0][0] as Set<string>]).toEqual([]);
    expect(JSON.parse(readFileSync(h.cursorFile, 'utf8'))).toMatchObject({ cursor: {}, seen: [] });
    // 清空 + 向量摘除 + 审计一次
    expect(h.deleteMemory).toHaveBeenCalledTimes(2);
    expect(h.vector.remove).toHaveBeenCalledTimes(2);
    const audit = h.appendAudit.mock.calls[0][0] as { action: string; detail: Record<string, unknown> };
    expect(audit.action).toBe('security_change');
    expect(audit.detail).toMatchObject({ op: 'ledger_purge', purged: 2 });
    expect(h.reconcileRefineQueueDir).toHaveBeenCalledWith('ledger-reset');
    expect(h.logs.some((l) => l.action === 'ledger:reset-recollect')).toBe(true);

    // 后台追采：收满一轮 2 条后第二轮 0 条即停；完成后落 done 日志并 drain daemon
    await vi.waitFor(() => {
      expect(h.mlogs.some((m) => m.step === 'collector:recollect-done')).toBe(true);
    });
    expect(h.runOnce).toHaveBeenCalledTimes(2);
    expect(h.mlogs.find((m) => m.step === 'collector:recollect-done')?.detail).toMatchObject({
      rounds: 2, items: 2, exhausted: false, written: 3, filtered: 1,
    });
    expect(h.drainDaemonPending).toHaveBeenCalledWith('recollect');
    expect(h.handle.isRecollectInFlight()).toBe(false);
  });

  it('游标写盘失败：如实回 cursor_reset=false + cursor_error，仍继续追采', async () => {
    const root = tempRoot('mam-ledger-bad-');
    // 把游标路径指成一个普通文件的下级（mkdir(userData) 建不出它）→ writeFile 必失败
    const blocker = join(root, 'not-a-dir');
    writeFileSync(blocker, 'file-not-dir');
    const h2 = ledgerHarness({
      userData: root,
      collectorCursorFile: join(blocker, 'cursor.json'),
    });
    const r = await h2.handlers.get(IPC.ledgerResetRecollect)!(null, 'RESET', 's') as Record<string, unknown>;
    expect(r.ok).toBe(true);
    expect(r.cursor_reset).toBe(false);
    expect(typeof r.cursor_error).toBe('string');
    expect(h2.setCollectorCursor).toHaveBeenCalledWith({});
    await vi.waitFor(() => {
      expect(h2.mlogs.some((m) => m.step === 'collector:recollect-done')).toBe(true);
    });
  });

  it('后台追采抛错：记 recollect-error 并释放 inFlight', async () => {
    const h = ledgerHarness();
    h.runOnce.mockRejectedValue(new Error('扫盘炸了'));
    const r = await h.handlers.get(IPC.ledgerResetRecollect)!(null, 'RESET', 's') as Record<string, unknown>;
    expect(r.ok).toBe(true);
    await vi.waitFor(() => {
      expect(h.mlogs.some((m) => m.step === 'collector:recollect-error')).toBe(true);
    });
    expect(h.handle.isRecollectInFlight()).toBe(false);
    expect(h.drainDaemonPending).not.toHaveBeenCalled();
  });

  it('runRecollectCatchUp：轮次到上限即停并标 exhausted', async () => {
    let n = 0;
    const h = ledgerHarness();
    h.runOnce.mockImplementation(async () => {
      n++;
      return h.scan(1, NOW + n);
    });
    await h.handle.runRecollectCatchUp();
    expect(h.runOnce).toHaveBeenCalledTimes(80);
    expect(h.mlogs.find((m) => m.step === 'collector:recollect-done')?.detail).toMatchObject({
      rounds: 80, items: 80, exhausted: true,
    });
  });
});
