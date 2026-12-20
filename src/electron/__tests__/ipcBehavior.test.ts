// 批次162（QUAL-07 后续 / 覆盖率补强）：ipc/l0Ipc 与 ipc/storageMainIpc 关键 handler 的行为契约。
// 假 deps + 假 electron + 临时数据根：直接驱动 handler，验证权限 / 门禁 / 落点 / 审计副作用。
import { mkdtempSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const electronMocks = vi.hoisted(() => ({
  openPath: vi.fn(async (_p: string) => ''),
  showOpenDialog: vi.fn(),
  showSaveDialog: vi.fn(),
  showErrorBox: vi.fn(),
  openExternal: vi.fn(),
  relaunch: vi.fn(),
  exit: vi.fn(),
}));
vi.mock('electron', () => ({
  app: { relaunch: (...a: unknown[]) => electronMocks.relaunch(...a), exit: (...a: unknown[]) => electronMocks.exit(...a) },
  shell: {
    openPath: (...a: unknown[]) => electronMocks.openPath(...(a as [string])),
    openExternal: (...a: unknown[]) => electronMocks.openExternal(...a),
  },
  dialog: {
    showOpenDialog: (...a: unknown[]) => electronMocks.showOpenDialog(...a),
    showSaveDialog: (...a: unknown[]) => electronMocks.showSaveDialog(...a),
    showErrorBox: (...a: unknown[]) => electronMocks.showErrorBox(...a),
  },
}));

import { IPC } from '../ipcChannels.ts';
import { registerL0Ipc, type L0IpcDeps } from '../ipc/l0Ipc.ts';
import { registerStorageIpc, type StorageMainIpcDeps } from '../ipc/storageMainIpc.ts';
import { loadOrCreateTenant, readTenantFile } from '../tenantSource.ts';
import { loadOwnerBindings } from '../ownerBindings.ts';
import type { TenantContext } from '../../types/home.ts';
import type { TenantTriple } from '../../shared/tenantDefaults.ts';

type Handler = (e: unknown, ...args: unknown[]) => unknown;

const ADMIN: TenantContext = {
  user_id: 'u1', team_id: 't1', enterprise_id: 'e1', perspective: 'enterprise',
  session_id: 'sid-admin', role: 'admin',
};
const MEMBER: TenantContext = {
  user_id: 'u1', team_id: 't1', enterprise_id: 'e1', perspective: 'team',
  session_id: 'sid-member', role: 'member',
};
const TRIPLE: TenantTriple = { user_id: 'kernel', team_id: 't1', enterprise_id: 'e1' };

// ─────────────────────────── l0Ipc ───────────────────────────

interface L0Harness {
  handlers: Map<string, Handler>;
  calls: {
    unlockWrite: ReturnType<typeof vi.fn>;
    lockWrite: ReturnType<typeof vi.fn>;
    backup: ReturnType<typeof vi.fn>;
    issueCard: ReturnType<typeof vi.fn>;
    exportCard: ReturnType<typeof vi.fn>;
    appendAudit: ReturnType<typeof vi.fn>;
    decryptWithKey: ReturnType<typeof vi.fn>;
    l0Put: ReturnType<typeof vi.fn>;
  };
  pending: Array<Record<string, unknown>>;
}

function l0Harness(over: Partial<L0IpcDeps> = {}, opts: { ctx?: TenantContext | null } = {}): L0Harness {
  const handlers = new Map<string, Handler>();
  const handleIpc = ((channel: string, fn: Handler) => { handlers.set(channel, fn); }) as unknown as L0IpcDeps['handleIpc'];
  const pending: Array<Record<string, unknown>> = [];
  const calls = {
    unlockWrite: vi.fn(async () => {}),
    lockWrite: vi.fn(async () => {}),
    backup: vi.fn(async () => 'C:/d/backup'),
    issueCard: vi.fn(() => ({ recovery_code: 'raw', recovery_code_grouped: 'raw-g', fingerprint: 'fp', created_at: 1 })),
    exportCard: vi.fn(async () => ({ ok: true as const, file_name: 'card.txt', inside_data_root: true, fingerprint: 'fp' })),
    appendAudit: vi.fn(async () => {}),
    decryptWithKey: vi.fn(async () => '明文'),
    l0Put: vi.fn(async () => {}),
  };
  const store: L0IpcDeps['pendingStore'] = {
    enqueue: async (it) => { pending.push(it as unknown as Record<string, unknown>); },
    list: async () => pending as never,
    remove: async (id) => { const i = pending.findIndex((p) => p.id === id); if (i >= 0) pending.splice(i, 1); },
    count: async () => pending.length,
    patch: async (id, patch) => {
      const it = pending.find((p) => p.id === id);
      if (it) Object.assign(it, patch);
    },
  };
  const vault = {
    isWriteUnlocked: () => false,
    status: async () => ({ write_unlocked: false }),
    unlockWrite: calls.unlockWrite,
    lockWrite: calls.lockWrite,
    decryptWithKey: calls.decryptWithKey,
    recoveryStatus: async () => ({ has_recovery: true }),
    initL0WithRecovery: async () => ({ recovery_code: 'iss', fingerprint: 'fp1', created_at: 1 }),
    rotateRecoveryCode: async () => ({ recovery_code: 'rot', fingerprint: 'fp2', created_at: 2 }),
    recoverWithCode: async () => ({ recovery_code: 'rcv', fingerprint: 'fp3', created_at: 3 }),
  };
  const deps: L0IpcDeps = {
    handleIpc,
    requireAdmin: () => ({ ok: true, ctx: ADMIN }),
    requireSession: () => ({ ok: true, ctx: opts.ctx === undefined ? ADMIN : (opts.ctx as TenantContext) }),
    l0Fail: (e) => ({ ok: false, code: (e as { code?: string })?.code ?? 'E', error: String((e as Error)?.message ?? e) }),
    actionLog: (() => false) as unknown as L0IpcDeps['actionLog'],
    backupBeforeKernelChange: calls.backup as unknown as L0IpcDeps['backupBeforeKernelChange'],
    issueRecoveryCard: calls.issueCard as unknown as L0IpcDeps['issueRecoveryCard'],
    exportPendingRecoveryCard: calls.exportCard as unknown as L0IpcDeps['exportPendingRecoveryCard'],
    reconcileRefineQueueDir: async () => {},
    gateRuntime: () => ({ gateJudge: {} as never, gateConfig: {} }),
    vault: vault as unknown as L0IpcDeps['vault'],
    collectorVector: {} as never,
    pendingStore: store,
    pendingStoreKind: () => 'file',
    storage: {
      appendAudit: calls.appendAudit,
      listMemories: async () => [],
    } as never,
    l0Store: { listAll: async () => new Map(), get: async () => null, put: calls.l0Put, ids: async () => [], bytes: () => 0 } as never,
    l0BackupStore: { listAll: async () => new Map(), get: async () => null, delete: async () => {} } as never,
    tenantTriple: TRIPLE,
    getHomeServerRef: () => null,
    L0_DB_PATH: join(tmpdir(), 'unused-l0.json'),
    L0_BLOBS_MAX_IDS: 500,
    getLlmGateway: () => null,
    getPendingRecoveryCard: () => null,
    ...over,
  };
  registerL0Ipc(deps);
  return { handlers, calls, pending };
}

describe('批次162：ipc/l0Ipc 关键 handler 行为', () => {
  it('l0WriteUnlock 成员通道：无会话 / 非本人 / 本人三条分支', async () => {
    const h = l0Harness({ getHomeServerRef: () => ({ getSessionContext: () => null } as never) });
    expect(await h.handlers.get(IPC.l0WriteUnlock)!(null, 'pw', 'm1', 'sid')).toEqual({
      ok: false, code: 'E_AUTH_SESSION', error: '需要登录后操作（会话已过期或未登录）',
    });

    const other = l0Harness({
      getHomeServerRef: () => ({ getSessionContext: () => ({ ...MEMBER, user_id: 'm2' }) } as never),
    });
    expect(await other.handlers.get(IPC.l0WriteUnlock)!(null, 'pw', 'm1', 'sid')).toEqual({
      ok: false, code: 'E_AUTH_FORBIDDEN', error: '只能解锁自己的写密钥',
    });
    expect(other.calls.unlockWrite).not.toHaveBeenCalled();

    const ok = l0Harness({
      getHomeServerRef: () => ({ getSessionContext: () => ({ ...MEMBER, user_id: 'm1' }) } as never),
    });
    expect(await ok.handlers.get(IPC.l0WriteUnlock)!(null, 'pw', 'm1', 'sid')).toEqual({ ok: true });
    expect(ok.calls.unlockWrite).toHaveBeenCalledWith({ password: 'pw', admin_user_id: 'm1', member_id: 'm1' });
  });

  it('l0WriteUnlock 管理员通道：门禁拒绝不透传；成功传 admin_user_id', async () => {
    const denied = l0Harness({ requireAdmin: () => ({ ok: false, error: '需要管理员' }) });
    expect(await denied.handlers.get(IPC.l0WriteUnlock)!(null, 'pw', null, 'sid')).toEqual({ ok: false, error: '需要管理员' });
    expect(denied.calls.unlockWrite).not.toHaveBeenCalled();

    const ok = l0Harness();
    expect(await ok.handlers.get(IPC.l0WriteUnlock)!(null, 'pw', null, 'sid')).toEqual({ ok: true });
    expect(ok.calls.unlockWrite).toHaveBeenCalledWith({ password: 'pw', admin_user_id: 'u1' });
  });

  it('l0WriteLock：拒绝时不锁；成功按会话管理员落锁', async () => {
    const denied = l0Harness({ requireAdmin: () => ({ ok: false, error: '需要管理员' }) });
    expect(await denied.handlers.get(IPC.l0WriteLock)!(null, 'sid')).toEqual({ ok: false, error: '需要管理员' });
    expect(denied.calls.lockWrite).not.toHaveBeenCalled();
    const ok = l0Harness();
    expect(await ok.handlers.get(IPC.l0WriteLock)!(null, 'sid')).toEqual({ ok: true });
    expect(ok.calls.lockWrite).toHaveBeenCalledWith({ admin_user_id: 'u1' });
  });

  it('l0PendingWrites：成员只看本账号 + 降级队列如实声明；管理员看全部', async () => {
    const item = (id: string, created_by: string) => ({
      id, created_by, enterprise_id: 'e1', team_id: 't1', status: 'pending', created_at: 1,
      project_id: 'P1', category: 'fact', content: '正文', attempts: 0,
    });
    const memberHarness = l0Harness(
      { pendingStoreKind: () => 'memory' },
      { ctx: MEMBER },
    );
    memberHarness.pending.push(item('pa', 'u1'), item('pb', 'u2'));
    const mr = await memberHarness.handlers.get(IPC.l0PendingWrites)!(null, 'sid') as Record<string, unknown>;
    expect(mr.count).toBe(1);
    expect((mr.items as Array<{ id: string }>)[0].id).toBe('pa');
    expect(String(mr.source)).toContain('临时队列');
    expect(String(mr.source)).toContain('仅本账户');
    expect(String(mr.note)).toContain('降级');

    const adminHarness = l0Harness({ pendingStoreKind: () => 'file' }, { ctx: ADMIN });
    adminHarness.pending.push(item('pa', 'u1'), item('pb', 'u2'));
    const ar = await adminHarness.handlers.get(IPC.l0PendingWrites)!(null, 'sid') as Record<string, unknown>;
    expect(ar.count).toBe(2);
    expect(String(ar.source)).toContain('管理员视角');
    expect(String(ar.source)).toContain('AES 加密落盘');
  });

  it('l0PendingRetry / l0PendingDrop：缺编号拒绝、越权不允许、管理员可操作他人条目', async () => {
    const h = l0Harness({}, { ctx: MEMBER });
    expect(await h.handlers.get(IPC.l0PendingRetry)!(null, 'sid', '  ')).toEqual({ ok: false, error: '缺少要重试的条目编号' });
    expect(await h.handlers.get(IPC.l0PendingDrop)!(null, 'sid', '')).toEqual({ ok: false, error: '缺少要丢弃的条目编号' });

    h.pending.push({ id: 'x1', created_by: 'u2', enterprise_id: 'e1', team_id: 't1', status: 'pending', created_at: 1 });
    const denied = await h.handlers.get(IPC.l0PendingDrop)!(null, 'sid', 'x1') as Record<string, unknown>;
    expect(denied.ok).toBe(false);
    expect(String(denied.error)).toContain('没找到这条待重放条目');
    expect(h.pending).toHaveLength(1);

    const admin = l0Harness({}, { ctx: ADMIN });
    admin.pending.push({ id: 'x1', created_by: 'u2', enterprise_id: 'e1', team_id: 't1', status: 'pending', created_at: 1 });
    const dropped = await admin.handlers.get(IPC.l0PendingDrop)!(null, 'sid', 'x1') as Record<string, unknown>;
    expect(dropped.ok).toBe(true);
    expect(admin.pending).toHaveLength(0);
  });

  it('l0SplitRun：确认口令不对不动盘；有明文但写密钥未解锁在备份前拒绝', async () => {
    const h = l0Harness();
    const wrong = await h.handlers.get(IPC.l0SplitRun)!(null, 'nope', 'sid') as Record<string, unknown>;
    expect(wrong.ok).toBe(false);
    expect(String(wrong.error)).toContain('SPLIT');
    expect(h.calls.backup).not.toHaveBeenCalled();

    const locked = l0Harness({
      storage: {
        listMemories: async () => [{
          mem_id: 'm1', layer: 'L1', category: 'fact', content_orig: '明文原文', has_l0: false,
        }],
        appendAudit: vi.fn(async () => {}),
      } as never,
    });
    const r = await locked.handlers.get(IPC.l0SplitRun)!(null, 'split', 'sid') as Record<string, unknown>;
    expect(r.ok).toBe(false);
    expect(String(r.error)).toContain('1 行带着明文原文');
    expect(locked.calls.backup).not.toHaveBeenCalled();
  });

  it('l0RebuildRun：确认口令不对直接拒绝，不读库不备份', async () => {
    const h = l0Harness();
    const r = await h.handlers.get(IPC.l0RebuildRun)!(null, { confirm_text: 'NO' }, 'sid') as Record<string, unknown>;
    expect(r.ok).toBe(false);
    expect(String(r.error)).toContain('REBUILD');
    expect(h.calls.backup).not.toHaveBeenCalled();
  });

  it('l0FilteredView：id 形状 / 不存在 / 非本人拒绝；本人解密返回正文并记审计', async () => {
    const list = new Map<string, Record<string, unknown>>([
      ['bak_1', { status: 'filtered', owner_user_id: 'u2', envelope: 'env', project_id: 'P1', sealed_at: 1 }],
      ['bak_2', { status: 'filtered', owner_user_id: 'u1', envelope: 'env2', project_id: 'P2', sealed_at: 2 }],
    ]);
    const h = l0Harness(
      {
        l0BackupStore: {
          listAll: async () => list,
          get: async (id: string) => list.get(id) ?? null,
          delete: async () => {},
        } as never,
      },
      { ctx: MEMBER },
    );
    const fn = h.handlers.get(IPC.l0FilteredView)!;
    expect(await fn(null, 'mem_1', 'sid')).toEqual({ ok: false, error: '拦截标记条目 id 形状不合法' });
    expect(await fn(null, 'bak_missing', 'sid')).toEqual({ ok: false, error: '拦截标记条目不存在或已重判收尾' });
    const denied = await fn(null, 'bak_1', 'sid') as Record<string, unknown>;
    expect(denied).toEqual({ ok: false, error: '该条拦截记录不属于当前账号：仅本人或管理员可操作' });

    const ok = await fn(null, 'bak_2', 'sid') as Record<string, unknown>;
    expect(ok).toEqual({ ok: true, content: '明文' });
    expect(h.calls.appendAudit).toHaveBeenCalledWith(expect.objectContaining({
      action: 'l0_view', project_id: 'P2', user_id: 'u1',
    }));
  });

  it('l0FilteredRejudge：id 不合法 / 非本人 / 仍被质量门拦住 三条拒绝路径', async () => {
    const list = new Map<string, Record<string, unknown>>([
      ['bak_block', { status: 'filtered', owner_user_id: 'u1', envelope: 'env', project_id: 'P1' }],
      ['bak_other', { status: 'filtered', owner_user_id: 'u2', envelope: 'env', project_id: 'P1' }],
    ]);
    const h = l0Harness(
      {
        l0BackupStore: {
          get: async (id: string) => list.get(id) ?? null,
          delete: vi.fn(async () => {}),
        } as never,
        vault: {
          isWriteUnlocked: () => false,
          decryptWithKey: async () => '短', // 质量门规则判无意义
        } as never,
      },
      { ctx: MEMBER },
    );
    const fn = h.handlers.get(IPC.l0FilteredRejudge)!;
    expect(await fn(null, 'bad', 'sid')).toEqual({ ok: false, error: '拦截标记条目 id 形状不合法' });
    expect(await fn(null, 'bak_other', 'sid')).toEqual({ ok: false, error: '该条拦截记录不属于当前账号：仅本人或管理员可操作' });
    const blocked = await fn(null, 'bak_block', 'sid') as Record<string, unknown>;
    expect(blocked.ok).toBe(false);
    expect(blocked.still_filtered).toBe(true);
    expect(String(blocked.error)).toContain('重判仍未通过质量门');
  });

  it('l0SelfView：空 id / bak_ / 无密文 / 无归属 / 非本人 均拒绝；本人返回原文并记审计', async () => {
    const blobs = new Map<string, Record<string, unknown>>([
      ['m_own', { owner_user_id: 'u1', envelope: 'env', project_id: 'P1' }],
      ['m_other', { owner_user_id: 'u2', envelope: 'env', project_id: 'P1' }],
      ['m_legacy', { envelope: 'env', project_id: 'P1' }],
    ]);
    const h = l0Harness(
      {
        l0Store: {
          get: async (id: string) => blobs.get(id) ?? null,
          listAll: async () => blobs,
        } as never,
      },
      { ctx: MEMBER },
    );
    const fn = h.handlers.get(IPC.l0SelfView)!;
    expect((await fn(null, ' ', 'sid') as Record<string, unknown>).ok).toBe(false);
    expect((await fn(null, 'bak_1', 'sid') as Record<string, unknown>).ok).toBe(false);
    expect(String((await fn(null, 'missing', 'sid') as Record<string, unknown>).error)).toContain('没有 L0 密文');
    expect(String((await fn(null, 'm_legacy', 'sid') as Record<string, unknown>).error)).toContain('缺少归属元数据');
    expect((await fn(null, 'm_other', 'sid') as Record<string, unknown>).error).toContain('不属于当前账号');
    expect(h.calls.decryptWithKey).not.toHaveBeenCalled();

    expect(await fn(null, 'm_own', 'sid')).toEqual({ ok: true, content: '明文' });
    expect(h.calls.decryptWithKey).toHaveBeenCalledTimes(1);
    expect(h.calls.appendAudit).toHaveBeenCalledWith(expect.objectContaining({
      action: 'l0_view', project_id: 'P1',
      detail: expect.objectContaining({ source: 'self_read', mem_id: 'm_own' }),
    }));
  });

  it('l0SelfBrowse：无会话 / 密钥锁定（无明文）报锁定；有明文如实计数并跳过无归属/他人/bak_', async () => {
    const noSession = l0Harness({ requireSession: () => ({ ok: false, error: '需要登录后操作（会话已过期或未登录）' }) });
    expect(await noSession.handlers.get(IPC.l0SelfBrowse)!(null, 'sid')).toEqual({
      ok: false, error: '需要登录后操作（会话已过期或未登录）',
    });

    const blobs = new Map<string, Record<string, unknown>>([
      ['bak_x', { owner_user_id: 'u1', envelope: 'e' }],
      ['m_none', { envelope: 'e' }],
      ['m_other', { owner_user_id: 'u2', envelope: 'e' }],
      ['m_own', { owner_user_id: 'u1', envelope: 'e' }],
    ]);
    const locked = l0Harness(
      {
        l0Store: { listAll: async () => blobs } as never,
        vault: {
          isWriteUnlocked: () => false,
          decryptWithKey: async () => { const e = new Error('E_L0_LOCKED'); throw e; },
        } as never,
      },
      { ctx: MEMBER },
    );
    expect(await locked.handlers.get(IPC.l0SelfBrowse)!(null, 'sid')).toEqual({
      ok: false, locked: true, error: 'L0 密钥未解锁：请先在安全页解锁写密钥，再直读本人原文（§4.4.4）',
    });

    const ok = l0Harness(
      {
        l0Store: { listAll: async () => blobs } as never,
        vault: { isWriteUnlocked: () => true, decryptWithKey: async () => '正文' } as never,
      },
      { ctx: MEMBER },
    );
    expect(await ok.handlers.get(IPC.l0SelfBrowse)!(null, 'sid')).toEqual({
      ok: true, mine: 1, decrypted: 1, locked: false, no_owner: 1,
      rows: [{ mem_id: 'm_own', content: '正文' }],
    });
    expect(ok.calls.appendAudit).toHaveBeenCalledWith(expect.objectContaining({
      action: 'l0_view', detail: expect.objectContaining({ source: 'self_browse', mine: 1, decrypted: 1, no_owner: 1 }),
    }));
  });

  it('l0OwnerBackfillPreview：按归属分类计数（排除 bak_）', async () => {
    const blobs = new Map<string, Record<string, unknown>>([
      ['bak_1', {}],
      ['a', { owner_user_id: 'u1' }],
      ['b', { owner_user_id: 'u2' }],
      ['c', {}],
    ]);
    const h = l0Harness({ l0Store: { listAll: async () => blobs } as never }, { ctx: MEMBER });
    expect(await h.handlers.get(IPC.l0OwnerBackfillPreview)!(null, 'sid')).toEqual({
      ok: true, total: 3, no_owner: 1, mine: 1, others: 1,
    });
  });

  it('l0OwnerBackfillRun：目标非法 / 写密钥未解锁 / 无待回填 三条早退', async () => {
    const h = l0Harness({ l0Store: { listAll: async () => new Map(), put: vi.fn() } as never });
    expect((await h.handlers.get(IPC.l0OwnerBackfillRun)!(null, 'sid', 'a b') as Record<string, unknown>).error)
      .toContain('归属目标账号无效');
    expect((await h.handlers.get(IPC.l0OwnerBackfillRun)!(null, 'sid', 'u9') as Record<string, unknown>).error)
      .toContain('L0 写密钥未解锁');
    const empty = l0Harness({
      vault: { isWriteUnlocked: () => true } as never,
      l0Store: { listAll: async () => new Map(), put: vi.fn() } as never,
    });
    expect(await empty.handlers.get(IPC.l0OwnerBackfillRun)!(null, 'sid', 'u9')).toEqual({
      ok: true, backfilled: 0, backup: null, target: 'u9',
    });
  });

  it('l0OwnerBackfillRun：有目标时先备份 L0 库文件再批量写 owner 并记审计', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mam-l0bf-'));
    try {
      const dbPath = join(dir, 'memories.l0.json');
      writeFileSync(dbPath, '{"blobs":{}}', 'utf8');
      const blobs = new Map<string, Record<string, unknown>>([
        ['a', { owner_user_id: undefined, envelope: 'e1', sealed_at: 1 }],
        ['b', { owner_user_id: 'u2', envelope: 'e2', sealed_at: 2 }],
      ]);
      const put = vi.fn(async () => {});
      const h = l0Harness({
        L0_DB_PATH: dbPath,
        vault: { isWriteUnlocked: () => true } as never,
        l0Store: { listAll: async () => blobs, put } as never,
      });
      const r = await h.handlers.get(IPC.l0OwnerBackfillRun)!(null, 'sid', 'u9') as Record<string, unknown>;
      expect(r.ok).toBe(true);
      expect(r.backfilled).toBe(1);
      expect(r.target).toBe('u9');
      expect(put).toHaveBeenCalledWith('a', expect.objectContaining({ owner_user_id: 'u9' }));
      expect(statSync(String(r.backup)).isFile()).toBe(true);
      expect(h.calls.appendAudit).toHaveBeenCalledWith(expect.objectContaining({
        action: 'memory_op', detail: expect.objectContaining({ op: 'l0_owner_backfill', backfilled: 1, target: 'u9' }),
      }));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('l0Recovery*：状态 / 发卡 / 换发 / 找回 / 导出各自走 vault 与卡签发', async () => {
    const h = l0Harness({ getPendingRecoveryCard: () => ({ fingerprint: 'fp', text: 'card' }) });
    expect(await h.handlers.get(IPC.l0RecoveryStatus)!(null, 'sid')).toEqual({
      ok: true, has_recovery: true, has_pending_card: true,
    });
    expect(await h.handlers.get(IPC.l0RecoveryInit)!(null, 'pw', 'sid')).toEqual({
      ok: true, recovery_code: 'raw', recovery_code_grouped: 'raw-g', fingerprint: 'fp', created_at: 1,
    });
    expect(h.calls.issueCard).toHaveBeenCalledWith(expect.objectContaining({ recovery_code: 'iss' }));
    expect((await h.handlers.get(IPC.l0RecoveryIssue)!(null, 'sid') as Record<string, unknown>).ok).toBe(true);
    expect((await h.handlers.get(IPC.l0Recover)!(null, { code: 'c', newPassword: 'np' }, 'sid') as Record<string, unknown>).ok).toBe(true);
    expect(await h.handlers.get(IPC.l0RecoveryExport)!(null, 'sid')).toEqual({
      ok: true, file_name: 'card.txt', inside_data_root: true, fingerprint: 'fp',
    });
    expect(h.calls.issueCard).toHaveBeenCalledTimes(3);
  });

  it('l0Blobs：参数校验（非数组 / 空数组合法 / 超过上限拒绝）不触碰 L0 库', async () => {
    const h = l0Harness();
    const fn = h.handlers.get(IPC.l0Blobs)!;
    expect(await fn(null, 'not-array', 'sid')).toEqual({ ok: false, error: 'l0:blobs 需要 mem_id 数组' });
    expect(await fn(null, [' ', 3], 'sid')).toEqual({ ok: true, envelopes: {} });
    const tooMany = Array.from({ length: 501 }, (_, i) => `m${i}`);
    const r = await fn(null, tooMany, 'sid') as Record<string, unknown>;
    expect(r.ok).toBe(false);
    expect(String(r.error)).toContain('一次最多回读 500 条');
  });

  it('l0Decrypt：请求字段不完整时拒绝，不查库不解密', async () => {
    const h = l0Harness({
      vault: {
        isWriteUnlocked: () => false,
        sessionInfo: async () => ({ user_id: 'u1' }),
        decryptWithKey: vi.fn(),
      } as never,
    });
    const r = await h.handlers.get(IPC.l0Decrypt)!(null, { l0_session_id: 'ls1' }, 'sid') as Record<string, unknown>;
    expect(r.ok).toBe(false);
    expect(String(r.error)).toContain('解密请求缺少 mem_id/project_id/envelope');
  });
});

// ─────────────────────────── storageMainIpc ───────────────────────────

interface StorageHarness {
  handlers: Map<string, Handler>;
  storage: {
    putMemory: ReturnType<typeof vi.fn>;
    getMemory: ReturnType<typeof vi.fn>;
    listMemories: ReturnType<typeof vi.fn>;
    queryAudit: ReturnType<typeof vi.fn>;
    getProject: ReturnType<typeof vi.fn>;
    listProjects: ReturnType<typeof vi.fn>;
    createProject: ReturnType<typeof vi.fn>;
    deleteMemory: ReturnType<typeof vi.fn>;
    appendAudit: ReturnType<typeof vi.fn>;
  };
  calls: { refreshProxy: ReturnType<typeof vi.fn>; refreshHybrid: ReturnType<typeof vi.fn>; removeQueueRow: ReturnType<typeof vi.fn> };
}

async function storageHarness(
  over: Partial<StorageMainIpcDeps> = {},
  opts: { ctx?: TenantContext; root?: string } = {},
): Promise<StorageHarness> {
  const handlers = new Map<string, Handler>();
  const handleIpc = ((channel: string, fn: Handler) => { handlers.set(channel, fn); }) as unknown as StorageMainIpcDeps['handleIpc'];
  const ctx = opts.ctx ?? ADMIN;
  const storage = {
    putMemory: vi.fn(async (m: unknown) => m),
    getMemory: vi.fn(async () => null),
    listMemories: vi.fn(async () => []),
    queryAudit: vi.fn(async () => []),
    getProject: vi.fn(async () => null),
    listProjects: vi.fn(async () => []),
    createProject: vi.fn(async (p: unknown) => p),
    deleteMemory: vi.fn(async () => true),
    appendAudit: vi.fn(async () => {}),
  };
  const calls = {
    refreshProxy: vi.fn(async () => {}),
    refreshHybrid: vi.fn(async () => {}),
    removeQueueRow: vi.fn(),
  };
  const root = opts.root ?? join(tmpdir(), 'unused-storage-root');
  const deps: StorageMainIpcDeps = {
    handleIpc,
    requireAdmin: () => ({ ok: true, ctx: ADMIN }),
    requireSession: () => ({ ok: true, ctx }),
    requireDataUse: () => ({ ok: true, ctx }),
    requireDataPlaneSession: () => {},
    requireSessionContext: () => ctx,
    validateAuditRecord: () => {},
    backupBeforeKernelChange: async () => 'bk',
    refreshProxyAccounting: calls.refreshProxy as unknown as StorageMainIpcDeps['refreshProxyAccounting'],
    refreshHybridFlags: calls.refreshHybrid as unknown as StorageMainIpcDeps['refreshHybridFlags'],
    removeRefineQueueRow: calls.removeQueueRow,
    storage: storage as unknown as StorageMainIpcDeps['storage'],
    tenantTriple: TRIPLE,
    getHomeServerRef: () => ({ getSessionContext: () => ctx } as never),
    USER_DATA: root,
    DB_PATH: join(root, 'memories.sqlite.db'),
    ...over,
  };
  await registerStorageIpc(deps);
  return { handlers, storage, calls };
}

describe('批次162：ipc/storageMainIpc 关键 handler 行为', () => {
  let root = '';
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'mam-ipcstor-'));
    for (const d of ['keys', 'config', 'exports', 'backups', 'data']) mkdirSync(join(root, d), { recursive: true });
  });
  afterEach(() => {
    delete process.env.MAM_PERSONAL_OWNER_BINDINGS;
    rmSync(root, { recursive: true, force: true });
  });

  it('storageLocation：会话门禁拒绝不外泄路径；通过后返回 DB_PATH + dataRoot 来源', async () => {
    const denied = await storageHarness({
      requireSessionContext: () => { throw new Error('需要登录'); },
    }, { root });
    expect(() => denied.handlers.get(IPC.storageLocation)!(null, 'sid')).toThrow('需要登录');
    const ok = await storageHarness({}, { root });
    expect(await ok.handlers.get(IPC.storageLocation)!(null, 'sid')).toEqual({
      path: join(root, 'memories.sqlite.db'), source: 'dataRoot',
    });
  });

  it('storageGetMemory：管理员读取记 admin_read 审计；非管理员不记', async () => {
    const admin = await storageHarness({}, { ctx: ADMIN, root });
    admin.storage.getMemory.mockResolvedValueOnce({ mem_id: 'm1', project_id: 'P1' });
    expect(await admin.handlers.get(IPC.storageGetMemory)!(null, 'm1', 'sid')).toEqual({ mem_id: 'm1', project_id: 'P1' });
    await new Promise((r) => setTimeout(r, 0));
    expect(admin.storage.appendAudit).toHaveBeenCalledWith(expect.objectContaining({
      action: 'admin_read', detail: expect.objectContaining({ method: 'getMemory', count: 1, target: 'm1' }),
    }));

    const member = await storageHarness({}, { ctx: MEMBER, root });
    member.storage.getMemory.mockResolvedValueOnce({ mem_id: 'm1', project_id: 'P1', enterprise_id: 'e1', team_id: 't1', user_id: 'u1', visibility: 'shared' });
    expect(await member.handlers.get(IPC.storageGetMemory)!(null, 'm1', 'sid')).toMatchObject({ mem_id: 'm1' });
    await new Promise((r) => setTimeout(r, 0));
    expect(member.storage.appendAudit).not.toHaveBeenCalled();
  });

  it('storageGetProject / storageListProjects：成员看不到他人私有项目，管理员看全量', async () => {
    const projects = [
      { project_id: 'P1', kind: 'shared', enterprise_id: 'e1', team_id: 't1' },
      { project_id: 'Pu2', kind: 'user', owner_user_id: 'u2', enterprise_id: 'e1', team_id: 't1' },
      { project_id: 'Pu1', kind: 'user', owner_user_id: 'u1', enterprise_id: 'e1', team_id: 't1' },
    ];
    const member = await storageHarness({}, { ctx: MEMBER, root });
    member.storage.listProjects.mockResolvedValue(projects);
    member.storage.getProject.mockImplementation(async (id: string) => projects.find((p) => p.project_id === id) ?? null);
    const list = await member.handlers.get(IPC.storageListProjects)!(null, {}, 'sid') as Array<{ project_id: string }>;
    expect(list.map((p) => p.project_id)).toEqual(['P1', 'Pu1']);
    expect(await member.handlers.get(IPC.storageGetProject)!(null, 'Pu2', 'sid')).toBeNull();
    expect(await member.handlers.get(IPC.storageGetProject)!(null, 'Pu1', 'sid')).toMatchObject({ project_id: 'Pu1' });

    const admin = await storageHarness({}, { ctx: ADMIN, root });
    admin.storage.listProjects.mockResolvedValue(projects);
    admin.storage.getProject.mockImplementation(async (id: string) => projects.find((p) => p.project_id === id) ?? null);
    expect((await admin.handlers.get(IPC.storageListProjects)!(null, {}, 'sid') as unknown[]).length).toBe(3);
    expect(await admin.handlers.get(IPC.storageGetProject)!(null, 'Pu2', 'sid')).toMatchObject({ project_id: 'Pu2' });
  });

  it('storageOpenMemoryFile：非法 id / 不存在 / 越权不可导出；本人记忆写入导出目录并打开', async () => {
    electronMocks.openPath.mockClear();
    const h = await storageHarness({}, { ctx: MEMBER, root });
    const fn = h.handlers.get(IPC.storageOpenMemoryFile)!;
    expect(await fn(null, '../evil', 'sid')).toEqual({ ok: false, error: 'invalid memory id' });
    expect(await fn(null, 'm_missing', 'sid')).toEqual({ ok: false, error: 'Memory not found (may have been deleted)' });
    h.storage.getMemory.mockResolvedValueOnce({
      mem_id: 'm_other', project_id: 'P1', enterprise_id: 'e1', team_id: 't1', user_id: 'u2', visibility: 'shared',
    });
    expect(await fn(null, 'm_other', 'sid')).toEqual({ ok: false, error: '无权导出该记忆' });
    expect(electronMocks.openPath).not.toHaveBeenCalled();

    h.storage.getMemory.mockResolvedValueOnce({
      mem_id: 'm_own', project_id: 'P1', enterprise_id: 'e1', team_id: 't1', user_id: 'u1', visibility: 'shared', content: '正文',
    });
    const ok = await fn(null, 'm_own', 'sid') as { ok: boolean; path: string };
    expect(ok.ok).toBe(true);
    expect(ok.path).toContain('m_own.json');
    expect(statSync(ok.path).isFile()).toBe(true);
    expect(electronMocks.openPath).toHaveBeenCalledWith(ok.path);

    electronMocks.openPath.mockResolvedValueOnce('打开失败');
    h.storage.getMemory.mockResolvedValueOnce({
      mem_id: 'm_own2', project_id: 'P1', enterprise_id: 'e1', team_id: 't1', user_id: 'u1', visibility: 'shared',
    });
    expect(await fn(null, 'm_own2', 'sid')).toEqual({ ok: false, error: '打开失败' });
  });

  it('storageDeleteMemory：成员被写权限拒绝；管理员删除并记 audit_delete + 摘补炼队列', async () => {
    const member = await storageHarness({}, { ctx: MEMBER, root });
    await expect(member.handlers.get(IPC.storageDeleteMemory)!(null, 'm1', 'sid'))
      .rejects.toThrow('删除记忆需管理员账号');
    expect(member.storage.deleteMemory).not.toHaveBeenCalled();

    const admin = await storageHarness({}, { ctx: ADMIN, root });
    expect(await admin.handlers.get(IPC.storageDeleteMemory)!(null, 'm1', 'sid')).toBe(true);
    expect(admin.storage.deleteMemory).toHaveBeenCalledWith('m1');
    expect(admin.calls.removeQueueRow).toHaveBeenCalledWith('m1');
    expect(admin.storage.appendAudit).toHaveBeenCalledWith(expect.objectContaining({
      action: 'audit_delete', detail: expect.objectContaining({ op: 'delete_memory', mem_id: 'm1' }),
    }));
  });

  it('storageAppendAudit：成员不得写安全动作；普通动作强制盖会话身份 + client_reported', async () => {
    const member = await storageHarness({}, { ctx: MEMBER, root });
    expect(() => member.handlers.get(IPC.storageAppendAudit)!(null, { action: 'security_change' }, 'sid'))
      .toThrow('成员不得写入该审计动作');
    expect(member.storage.appendAudit).not.toHaveBeenCalled();

    await member.handlers.get(IPC.storageAppendAudit)!(
      null, { action: 'recall', user_id: 'u2', team_id: 'other' }, 'sid',
    );
    expect(member.storage.appendAudit).toHaveBeenCalledWith(expect.objectContaining({
      action: 'recall', user_id: 'u1', team_id: 't1', enterprise_id: 'e1', client_reported: true,
    }));
  });

  it('storagePutMemory：参数快照写入后立即刷新反代理记账与 hybrid 开关', async () => {
    const h = await storageHarness({}, { ctx: ADMIN, root });
    const mem = {
      mem_id: 'mem_1', project_id: 'P1', category: 'preference', enterprise_id: 'e1', team_id: 't1',
      user_id: 'u1', content: 'params:v1:{}', layer: 'L1',
    };
    expect(await h.handlers.get(IPC.storagePutMemory)!(null, mem, 'sid')).toMatchObject({ mem_id: 'mem_1' });
    expect(h.calls.refreshProxy).toHaveBeenCalledTimes(1);
    expect(h.calls.refreshHybrid).toHaveBeenCalledTimes(1);

    const plain = { ...mem, mem_id: 'mem_2', content: '普通正文' };
    await h.handlers.get(IPC.storagePutMemory)!(null, plain, 'sid');
    expect(h.calls.refreshProxy).toHaveBeenCalledTimes(1);
    expect(h.calls.refreshHybrid).toHaveBeenCalledTimes(1);
  });

  it('storageAppendAudit 管理员：租户补齐后写入并过 validateAuditRecord', async () => {
    const validate = vi.fn();
    const h = await storageHarness({ validateAuditRecord: validate }, { ctx: ADMIN, root });
    await h.handlers.get(IPC.storageAppendAudit)!(null, { action: 'admin_op', request_id: 'r1' }, 'sid');
    expect(validate).toHaveBeenCalledWith(expect.objectContaining({ action: 'admin_op', team_id: 't1', enterprise_id: 'e1' }));
    expect(h.storage.appendAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'admin_op' }));
  });

  it('tenantGet / tenantRead / tenantSet：会话三元组与机器级真源各自独立，写口需 TENANT 口令', async () => {
    const h = await storageHarness({}, { ctx: MEMBER, root });
    expect(await h.handlers.get(IPC.tenantGet)!(null, 'sid')).toEqual({
      ok: true, tenant: { user_id: 'u1', team_id: 't1', enterprise_id: 'e1' },
    });
    expect(await h.handlers.get(IPC.tenantRead)!(null, 'sid')).toEqual({ ok: true, tenant: null });

    const admin = await storageHarness({}, { ctx: ADMIN, root });
    expect(await admin.handlers.get(IPC.tenantSet)!(null, { user_id: 'u9', team_id: 't9', enterprise_id: 'e9' }, 'NO', 'r1', 'sid'))
      .toEqual({ ok: false, error: '二次确认未通过：需逐字输入 TENANT 才允许改写本机数据身份' });

    loadOrCreateTenant(root);
    expect(await admin.handlers.get(IPC.tenantRead)!(null, 'sid')).toMatchObject({ ok: true, tenant: { user_id: 'u1', team_id: 't1', enterprise_id: 'e1' } });
    const set = await admin.handlers.get(IPC.tenantSet)!(
      null, { user_id: 'u9', team_id: 't9', enterprise_id: 'e9' }, 'TENANT', 'r1', 'sid',
    ) as Record<string, unknown>;
    expect(set.ok).toBe(true);
    expect(set.restart_required).toBe(true);
    expect(readTenantFile(root)).toEqual({ user_id: 'u9', team_id: 't9', enterprise_id: 'e9' });
    expect(statSync(String(set.backup_file)).isFile()).toBe(true);
  });

  it('ownerBindingsRead / ownerBindingsSet：env 覆盖优先；写口需 BIND + 目标必须是本机内核用户', async () => {
    const h = await storageHarness({}, { ctx: ADMIN, root });
    expect(await h.handlers.get(IPC.ownerBindingsRead)!(null, 'sid')).toMatchObject({
      ok: true, bindings: [], source: 'file', kernel_user_id: 'kernel', env_override: false, env_bindings: [],
    });

    process.env.MAM_PERSONAL_OWNER_BINDINGS = JSON.stringify([{ account: 'alice', kernel_user_id: 'kernel' }]);
    expect(await h.handlers.get(IPC.ownerBindingsRead)!(null, 'sid')).toMatchObject({
      ok: true, source: 'env', env_override: true,
      env_bindings: [{ account: 'alice', kernel_user_id: 'kernel' }],
    });
    process.env.MAM_PERSONAL_OWNER_BINDINGS = '{bad-json';
    expect(await h.handlers.get(IPC.ownerBindingsRead)!(null, 'sid')).toMatchObject({
      ok: true, source: 'env', env_override: true, env_bindings: [],
    });
    delete process.env.MAM_PERSONAL_OWNER_BINDINGS;

    expect(await h.handlers.get(IPC.ownerBindingsSet)!(null, [], 'WRONG', 'r1', 'sid'))
      .toEqual({ ok: false, error: '二次确认未通过：需逐字输入 BIND 才允许改写个人记忆账号绑定' });
    const wrongTarget = await h.handlers.get(IPC.ownerBindingsSet)!(
      null, [{ account: 'alice', kernel_user_id: 'not-kernel' }], 'BIND', 'r1', 'sid',
    ) as Record<string, unknown>;
    expect(wrongTarget.ok).toBe(false);
    expect(String(wrongTarget.error)).toContain('不是本机内核用户标识');

    const ok = await h.handlers.get(IPC.ownerBindingsSet)!(
      null, [{ account: 'alice', kernel_user_id: 'kernel' }], 'BIND', 'r1', 'sid',
    ) as Record<string, unknown>;
    expect(ok.ok).toBe(true);
    expect(ok.restart_required).toBe(true);
    expect(loadOwnerBindings(root)).toEqual([{ account: 'alice', kernel_user_id: 'kernel' }]);
  });

  it('hostAgentDetectConfig：门禁拒绝原样返回；通过后返回该 Agent 的接入建议', async () => {
    const denied = await storageHarness({
      requireDataUse: () => ({ ok: false, error: '需要登录后使用本机数据' }),
    }, { root });
    expect(await denied.handlers.get(IPC.hostAgentDetectConfig)!(null, 'claude-code', 'sid')).toEqual({
      ok: false, error: '需要登录后使用本机数据',
    });
    const ok = await storageHarness({}, { root });
    const r = await ok.handlers.get(IPC.hostAgentDetectConfig)!(null, 'claude-code', 'sid') as { agent: string };
    expect(r.agent).toBe('claude-code');
  });
});
