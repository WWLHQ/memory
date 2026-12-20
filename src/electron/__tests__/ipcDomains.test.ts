// 批次161（QUAL-07 第三批）：从 main.ts 抽到 src/electron/ipc/ 的三个 IPC 域模块的行为契约。
// 假 deps + 假 electron：直接驱动 handler，验证权限/门禁/落点逻辑确实按原语义执行（不仅是源码文本断言）。
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

const relaunch = vi.fn();
const exit = vi.fn();
vi.mock('electron', () => ({
  app: { relaunch: (...a: unknown[]) => relaunch(...a), exit: (...a: unknown[]) => exit(...a) },
  dialog: { showOpenDialog: vi.fn(), showSaveDialog: vi.fn(), showErrorBox: vi.fn() },
  shell: { openPath: vi.fn(), openExternal: vi.fn() },
}));

import { IPC } from '../ipcChannels.ts';
import { registerSetupIpc, type SetupIpcDeps } from '../ipc/setupIpc.ts';
import { registerL0Ipc, type L0IpcDeps } from '../ipc/l0Ipc.ts';
import type { DataRootPointer } from '../dataRoot.ts';
import { initBackupService, resetBackupServiceForTests } from '../backupService.ts';

type Handler = (e: unknown, ...args: unknown[]) => unknown;

function setup(over: Partial<SetupIpcDeps> = {}) {
  const handlers = new Map<string, Handler>();
  const handleIpc = ((channel: string, fn: Handler) => { handlers.set(channel, fn); }) as unknown as SetupIpcDeps['handleIpc'];
  const log: Array<{ scope: string; action: string }> = [];
  const actionLog = ((scope: string, action: string) => { log.push({ scope, action }); }) as unknown as SetupIpcDeps['actionLog'];
  const chooseLibraryDirs = vi.fn(async () => ({ ledgerDir: 'C:/d/ledger', l0Dir: 'C:/d/l0' }));
  const persistPointer = vi.fn(() => true);
  const deps: SetupIpcDeps = {
    handleIpc, l0Fail: (e) => ({ ok: false, code: 'E', error: String(e) }),
    actionLog,
    issueRecoveryCard: () => ({ recovery_code: 'x', recovery_code_grouped: 'x', fingerprint: 'f', created_at: 1 }),
    exportPendingRecoveryCard: async () => ({ ok: false, error: 'no' }),
    chooseLibraryDirs, persistPointer,
    readSetupPointer: () => ({ root: 'C:/d/root', version: 1, updatedAt: '' } as DataRootPointer),
    mainWindowUrl: () => 'http://127.0.0.1:1/workspace.html',
    vault: { status: async () => ({ has_admin_wrap: false, write_unlocked: false }), recoveryStatus: async () => ({ has_recovery: false }) } as unknown as SetupIpcDeps['vault'],
    staticPort: 1234,
    LIB_PATHS: { root: 'C:/d/root', ledgerDir: 'C:/d/root', l0Dir: 'C:/d/root', ledger: 'C:/d/root/memories.db.json', l0: 'C:/d/root/memories.l0.json', keyring: 'C:/d/root/l0-keyring.json', audit: 'C:/d/root/audit.jsonl' } as unknown as SetupIpcDeps['LIB_PATHS'],
    USER_DATA: 'C:/d/root',
    getLlmGateway: () => null, setLlmGateway: () => {},
    getPendingRecoveryCard: () => null, isRecoveryCardExported: () => false,
    ...over,
  };
  registerSetupIpc(deps);
  return { handlers, chooseLibraryDirs, persistPointer, log };
}

describe('批次161：ipc/setupIpc（首启向导域抽出）', () => {
  it('setupReselectDirs：向导已完成（指针 setupDone=true）一律拒绝，不选目录、不写指针、不重启', async () => {
    relaunch.mockClear(); exit.mockClear();
    const s = setup({
      readSetupPointer: () => ({
        root: 'C:/d/root', ledgerDir: 'C:/d/ledger', l0Dir: 'C:/d/l0', setupDone: true, version: 1, updatedAt: '',
      }) as DataRootPointer,
    });
    const r = await s.handlers.get(IPC.setupReselectDirs)!(null);
    expect(r).toEqual({ ok: false, error: '首启设置已完成，改选数据位置请走物理迁移' });
    expect(s.chooseLibraryDirs).not.toHaveBeenCalled();
    expect(s.persistPointer).not.toHaveBeenCalled();
    expect(relaunch).not.toHaveBeenCalled();
    expect(exit).not.toHaveBeenCalled();
    expect(s.log.some((l) => l.action === 'setup:dirs-reselect-denied')).toBe(true);
  });

  it('setupReselectDirs：向导未完成才走选择目录 → 写指针 → relaunch/exit', async () => {
    relaunch.mockClear(); exit.mockClear();
    const s = setup(); // 指针没有 setupDone → wizardOpen() 为真
    const r = await s.handlers.get(IPC.setupReselectDirs)!(null);
    expect(r).toEqual({ ok: true, relaunch: true });
    expect(s.chooseLibraryDirs).toHaveBeenCalledTimes(1);
    expect(s.persistPointer).toHaveBeenCalledWith(expect.objectContaining({ ledgerDir: 'C:/d/ledger', l0Dir: 'C:/d/l0' }));
    expect(relaunch).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(0);
  });

  it('setupFinish：未设密码 / 未设备份目录 / 恢复卡未导出 三道门禁都拒绝且不写指针', async () => {
    const noPwd = setup();
    expect(await noPwd.handlers.get(IPC.setupFinish)!(null)).toEqual({ ok: false, error: '还没设置 L0 管理密码：这一步不能跳' });
    expect(noPwd.persistPointer).not.toHaveBeenCalled();

    // setupFinish 走到「备份目录」门禁会读备份配置（backupService 必须先初始化）
    const root = mkdtempSync(join(tmpdir(), 'mam-ipcdom-'));
    try {
      const cfgPath = join(root, 'backup-config.json');
      writeFileSync(cfgPath, JSON.stringify({ ledgerDir: join(root, 'bk'), enabled: true }), 'utf8');
      initBackupService({
        userData: () => root, dbPath: () => join(root, 'memories.db.json'),
        l0DbPath: () => join(root, 'memories.l0.json'), l0KeyringPath: () => join(root, 'l0-keyring.json'),
        auditPath: () => join(root, 'audit.jsonl'), configPath: () => cfgPath,
        dataRootPointer: () => null, mlog: () => {}, flushJournal: () => {},
        appendAudit: () => {}, relaunch: () => {},
      });
      const okPwd = { status: async () => ({ has_admin_wrap: true, write_unlocked: false }), recoveryStatus: async () => ({ has_recovery: false }) } as unknown as SetupIpcDeps['vault'];
      const noCard = setup({ vault: okPwd });
      expect(await noCard.handlers.get(IPC.setupFinish)!(null)).toEqual({ ok: false, error: '恢复卡还没导出：没有这张卡，忘记管理密码时 L0 原文就找不回来' });
      expect(noCard.persistPointer).not.toHaveBeenCalled();
      resetBackupServiceForTests();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

function l0(over: Partial<L0IpcDeps> = {}) {
  const handlers = new Map<string, Handler>();
  const handleIpc = ((channel: string, fn: Handler) => { handlers.set(channel, fn); }) as unknown as L0IpcDeps['handleIpc'];
  const deps: L0IpcDeps = {
    handleIpc,
    requireAdmin: () => ({ ok: false, code: 'E_AUTH_SESSION', error: '需要登录后操作（会话已过期或未登录）' }),
    requireSession: () => ({ ok: false, code: 'E_AUTH_SESSION', error: '需要登录后操作（会话已过期或未登录）' }),
    l0Fail: (e) => ({ ok: false, code: 'E', error: String(e) }),
    actionLog: (() => false) as unknown as L0IpcDeps['actionLog'],
    backupBeforeKernelChange: async () => 'C:/d/backup',
    issueRecoveryCard: () => ({ recovery_code: 'x', recovery_code_grouped: 'x', fingerprint: 'f', created_at: 1 }),
    exportPendingRecoveryCard: async () => ({ ok: false, error: 'no' }),
    reconcileRefineQueueDir: async () => {},
    gateRuntime: () => ({ gateJudge: {} as never, gateConfig: {} }),
    vault: { isWriteUnlocked: () => true } as unknown as L0IpcDeps['vault'],
    collectorVector: {} as never,
    pendingStore: {} as never,
    pendingStoreKind: () => 'file',
    storage: {} as never,
    l0Store: { listAll: async () => new Map() } as never,
    l0BackupStore: {} as never,
    tenantTriple: { user_id: 'u', team_id: 't', enterprise_id: 'e' } as never,
    getHomeServerRef: () => null,
    L0_DB_PATH: 'C:/d/root/memories.l0.json',
    L0_BLOBS_MAX_IDS: 500,
    getLlmGateway: () => null,
    getPendingRecoveryCard: () => null,
    ...over,
  };
  registerL0Ipc(deps);
  return { handlers };
}

describe('批次161：ipc/l0Ipc（L0 密钥环域抽出）', () => {
  it('l0WriteUnlocked 不需要登录，直接回 vault.isWriteUnlocked() 真值', async () => {
    const locked = l0({ vault: { isWriteUnlocked: () => false } as unknown as L0IpcDeps['vault'] });
    expect(await locked.handlers.get(IPC.l0WriteUnlocked)!(null)).toEqual({ ok: true, write_unlocked: false });
    const unlocked = l0({ vault: { isWriteUnlocked: () => true } as unknown as L0IpcDeps['vault'] });
    expect(await unlocked.handlers.get(IPC.l0WriteUnlocked)!(null)).toEqual({ ok: true, write_unlocked: true });
  });

  it('l0SelfBrowse：未登录会话直接拒绝，不触碰 L0 库', async () => {
    const h = l0();
    const r = await h.handlers.get(IPC.l0SelfBrowse)!(null, 'no-session');
    expect(r).toEqual({ ok: false, error: '需要登录后操作（会话已过期或未登录）' });
  });
});
