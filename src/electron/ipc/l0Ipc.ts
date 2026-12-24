// L0 密钥环 / 写密钥解锁 / 兜底队列重放 / L0 拆分与重建 / 拦截标记与恢复码 IPC
// （批次161 QUAL-07 第三批：从 main.ts 抽出；main.ts 的 registerL0Ipc 调用点未改）
//
// 本模块不持有运行期状态：写密钥在 vault、队列在 pendingStore、账本在 storage；
// main.ts 里会变化的运行期变量（llmGateway / pendingRecoveryCard 等）一律经 deps getter 实时读取，
// 不在装配时做值快照（否则 setup:llmSave 重赋值后这里仍读旧值）。
import type { IpcMainInvokeEvent } from 'electron';
import { copyFile } from 'node:fs/promises';
import { IPC } from '../ipcChannels.ts';
import { actionLog } from '../actionLog.ts';
import { MemAgentError } from '../../core/memagent/errors.ts';
import { scanLedgerForSplit, splitLedger } from '../../core/memagent/l0Split.ts';
import type { FileL0BlobStore, L0Blob } from '../../core/memagent/l0Store.ts';
import type { L0Vault } from '../../core/memagent/l0vault.ts';
import { coreWrite } from '../../core/memagent/memories.ts';
import {
  PendingWrites, type PendingFlushResult, type PendingIdentity, type PendingStore,
} from '../../core/memagent/pendingWrites.ts';
import { checkL0ToL1Quality, type ModelGateConfig } from '../../core/memagent/qualityGate.ts';
import type { ModelJudgeOptions } from '../../core/memagent/modelGate.ts';
import { makeL0Reader, rebuildLayersFromL0, scanRowsForRebuild } from '../../core/memagent/rebuild.ts';
import type { L0GrantReq, L0UnlockReq } from '../../core/memagent/types.ts';
import type { JsVectorBackend } from '../../core/memagent/vector.ts';
import { memoryVisibleToSession } from '../../shared/memoryOwnership.ts';
import { summarizePendingWrites } from '../../shared/pendingWritesView.ts';
import { ulid } from '../../core/memagent/ulid.ts';
import type { TenantTriple } from '../../shared/tenantDefaults.ts';
import type { TenantContext } from '../../types/home.ts';
import type { HomeServer } from '../../home/server.ts';
import type { SqliteStorage } from '../../core/memagent/sqliteStorage.ts';
import type { LlmGatewayProvider } from '../llmGateway.ts';
import { decryptLedgerEnvelope, visibleL0Envelopes } from '../l0LedgerAccess.ts';

type Gate = { ok: true; ctx: TenantContext } | { ok: false; error: string; code?: string };

export interface L0IpcDeps {
  handleIpc: <A extends unknown[], R>(channel: string, fn: (event: IpcMainInvokeEvent, ...args: A) => R) => void;
  requireAdmin: (sessionId: unknown, channel: string) => Gate;
  requireSession: (sessionId: unknown, channel: string, level?: 'warn' | 'info') => Gate;
  l0Fail: (e: unknown) => { ok: false; code: string; error: string };
  actionLog: typeof actionLog;
  backupBeforeKernelChange: (dirPrefix: string, logAction: string) => Promise<string>;
  issueRecoveryCard: (i: { recovery_code: string; fingerprint: string; created_at: number }) => {
    recovery_code: string; recovery_code_grouped: string; fingerprint: string; created_at: number;
  };
  exportPendingRecoveryCard: (user: string) => Promise<
    { ok: true; file_name: string; inside_data_root: boolean; fingerprint: string }
    | { ok: false; canceled?: true; error: string }
  >;
  reconcileRefineQueueDir: (why: string) => Promise<void>;
  gateRuntime: () => { gateJudge: ModelJudgeOptions; gateConfig: Partial<ModelGateConfig> };
  vault: L0Vault;
  collectorVector: JsVectorBackend;
  pendingStore: PendingStore;
  pendingStoreKind: () => 'file' | 'memory';
  storage: SqliteStorage;
  l0Store: FileL0BlobStore;
  l0BackupStore: FileL0BlobStore;
  tenantTriple: TenantTriple;
  getHomeServerRef: () => HomeServer | null;
  L0_DB_PATH: string;
  L0_BLOBS_MAX_IDS: number;
  getLlmGateway: () => LlmGatewayProvider | null;
  getPendingRecoveryCard: () => { fingerprint: string; text: string } | null;
  /** 采集守护加密分片入库（collectorService 晚于本模块创建，故用 getter 延迟取） */
  getDrainDaemonPending?: () => ((why: string) => Promise<void>) | undefined;
}

/**
 * @param pendingStoreKind 批次149（RISK-09）：队列真实形态。降级为内存实现时，只读摘要必须
 * 如实说「临时队列，重启会丢」——不能让界面继续宣称「加密落盘持久化 · 重启不丢失」。
 */
export function registerL0Ipc(deps: L0IpcDeps): void {
  const {
    handleIpc, requireAdmin, requireSession, l0Fail, actionLog, backupBeforeKernelChange,
    issueRecoveryCard, exportPendingRecoveryCard, reconcileRefineQueueDir, gateRuntime,
    vault, collectorVector, pendingStore, pendingStoreKind,
    storage, l0Store, l0BackupStore, tenantTriple, getHomeServerRef, L0_DB_PATH, L0_BLOBS_MAX_IDS,
    getLlmGateway, getPendingRecoveryCard, getDrainDaemonPending,
  } = deps;
  /** 查阅会话必须属于当前登录账号（管理员也不能借用他人会话；直接查阅请用管理密码） */
  const assertOwner = async (l0SessionId: unknown, ctx: TenantContext, channel: string): Promise<string> => {
    const id = typeof l0SessionId === 'string' ? l0SessionId.trim() : '';
    if (!id) throw new MemAgentError('E_AUTH_L0', '缺少 l0_session_id（§4.4.3）');
    const info = await vault.sessionInfo(id);
    if (info.user_id !== ctx.user_id) {
      actionLog('ipc', channel, { denied: 'not_owner', user: ctx.user_id }, { level: 'warn' });
      throw new MemAgentError('E_AUTH_L0', '该 L0 会话不属于当前登录账号（§4.4.2）');
    }
    return id;
  };

  /**
   * 批次147（BUG-P1 根因修复）：解锁后的主动重放器。
   *
   * 此前「解锁后自动重放」只在两处成立，且都不是解锁本身：
   *   ① MCP 客户端再次调 write_memory 成功后顺带 flush（agent.write 内，且只重放本账户条目）；
   *   ② 壳层状态卡 loadPendingCount 主动触发 getWriteStatus——但那是渲染层内核的**另一个空队列**，
   *      清的是空气（P1 根因）；主进程这条真队列无人重放。
   * 结果：解锁后「写入兜底 N 条待入库」一直挂着，实际一条都没入库，重启（内存队列）即丢。
   *
   * 现在重放在主进程这条真队列上执行：writeFn = coreWrite（与采集守护 drain 同一条主进程写路），
   * 账户三元组取条目自身携带的身份（旧条目缺省回退本机 tenant），每条成功都写 pending_replay
   * 审计（带 mem_id）——「到底入库没有」从此以审计为准，不再靠界面猜。
   * 触发点：l0:writeUnlock 成功（管理员/成员）+ l0:pendingWrites 状态轮询发现已解锁（兜底，
   * 覆盖「解锁发生在本进程重启前、条目是重启前遗留」的场景）。
   */
  const pendingReplayer = new PendingWrites(pendingStore);
  /**
   * 重放队列。identity 传了就只重放该账户的条目（批次148 BUG-06）——
   * 旧实现由「任一登录成员的 12s 状态轮询」触发时也跑全账号队列，
   * 等于任何一个成员可以替别的账号把他的待写入库。
   */
  const replayPending = async (why: string, identity?: PendingIdentity): Promise<PendingFlushResult> => {
    try {
      const r = await pendingReplayer.flush(async (it) => {
        // 逐条之间让出事件循环：大队列重放不长时间独占主进程，解锁页/IPC 保持响应。
        await new Promise<void>((resolve) => setImmediate(resolve));
        const reqId = `req_preplay_${ulid()}`;
        const account = {
          user_id: it.created_by ?? tenantTriple.user_id,
          enterprise_id: it.enterprise_id ?? tenantTriple.enterprise_id,
          team_id: it.team_id ?? tenantTriple.team_id,
        };
        const wr = await coreWrite(it, {
          storage, vector: collectorVector, account, request_id: reqId, now: Date.now(),
          l0: vault, l0Backup: l0BackupStore, ...gateRuntime(),
        });
        // 入库凭据审计：detail 不含正文；被质量门拦下的条目 dedup=filtered 可区分（条目已按写入成功移除，
        // 原文密文仍在 L0 备份库可重判——与 MCP 直写被拦的口径一致）。
        try {
          await storage.appendAudit({
            request_id: reqId, action: 'pending_replay',
            project_id: it.project_id,
            enterprise_id: account.enterprise_id, team_id: account.team_id,
            user_id: it.created_by ?? account.user_id, ts: Date.now(),
            detail: {
              pending_id: it.id, mem_id: wr.mem_id,
              dedup: wr.dedup?.action ?? null, attempts: it.attempts ?? 0,
              enqueued_at: it.created_at, why,
            },
          });
        } catch { /* 审计失败不阻断重放本身 */ }
        actionLog('l0', 'pending-replay', { pending_id: it.id, mem_id: wr.mem_id, why });
        return wr;
      }, identity);
      if (r.flushed > 0 || r.failed > 0 || r.skipped > 0 || r.deferred > 0) {
        actionLog('l0', 'pending-replay-summary', { why, ...r });
      }
      return r;
    } catch (e) {
      actionLog('l0', 'pending-replay-error', { why, error: String((e as Error)?.message ?? e) }, { level: 'warn' });
      return { flushed: 0, failed: 0, skipped: 0, deferred: 0 };
    }
  };
  /** 采集守护加密分片入库；失败只留日志，分片保留待下轮，绝不影响解锁成功。 */
  const drainDaemonShards = (why: string): void => {
    const drain = getDrainDaemonPending?.();
    if (!drain) return;
    void drain(why).catch((e) => {
      actionLog('l0', 'daemon-pending-replay-error', { why, error: String((e as Error)?.message ?? e) }, { level: 'warn' });
    });
  };
  /**
   * 解锁页不卡顿：写密钥解锁 IPC 先返回，两类加密缓存（MCP pending 队列 + 采集守护分片）
   * 统一排到下一事件循环再入库。150ms 让解锁页拿到回执并完成首帧刷新，随后逐条让出执行。
   * 解锁是进程级动作（写密钥全进程共享），这里重放全部账户是预期行为，不传 identity。
   */
  const UNLOCK_REPLAY_DELAY_MS = 150;
  let unlockReplayTimer: ReturnType<typeof setTimeout> | undefined;
  const replayIfUnlocked = (why: string): void => {
    if (!vault.isWriteUnlocked()) return;
    if (unlockReplayTimer) clearTimeout(unlockReplayTimer);
    unlockReplayTimer = setTimeout(() => {
      unlockReplayTimer = undefined;
      void replayPending(why);
      drainDaemonShards(why);
    }, UNLOCK_REPLAY_DELAY_MS);
  };
  /**
   * 批次148（RISK-03）：由状态轮询触发的重放要做节流。
   * 12s 一轮、每轮可能被 2~3 条 UI 路径触发，等于每 12s 就给失败条目烧一次重试额度。
   */
  const POLL_REPLAY_MIN_INTERVAL_MS = 60_000;
  let lastPollReplayAt = 0;

  // ── 管理端（仅管理员） ──
  handleIpc(IPC.l0Status, async (_e, sessionId?: string) => {
    const gate = requireAdmin(sessionId, IPC.l0Status);
    if (!gate.ok) return { ok: false, error: gate.error };
    return { ok: true, ...(await vault.status()) };
  });
  handleIpc(IPC.l0Setup, async (_e, password: string, sessionId?: string) => {
    const gate = requireAdmin(sessionId, IPC.l0Setup);
    if (!gate.ok) return { ok: false, error: gate.error };
    try {
      await vault.setupAdminPassword(password, gate.ctx.user_id);
      return { ok: true };
    } catch (e) { return l0Fail(e); }
  });
  handleIpc(IPC.l0ChangePassword, async (_e, oldPassword: string, newPassword: string, sessionId?: string) => {
    const gate = requireAdmin(sessionId, IPC.l0ChangePassword);
    if (!gate.ok) return { ok: false, error: gate.error };
    try {
      await vault.changeAdminPassword(oldPassword, newPassword, gate.ctx.user_id);
      return { ok: true };
    } catch (e) { return l0Fail(e); }
  });
  handleIpc(IPC.l0ListRequests, async (_e, sessionId?: string) => {
    const gate = requireAdmin(sessionId, IPC.l0ListRequests);
    if (!gate.ok) return { ok: false, error: gate.error };
    return { ok: true, requests: await vault.listRequests() };
  });
  handleIpc(IPC.l0ListGrants, async (_e, sessionId?: string) => {
    const gate = requireAdmin(sessionId, IPC.l0ListGrants);
    if (!gate.ok) return { ok: false, error: gate.error };
    return { ok: true, grants: await vault.listGrants() };
  });
  handleIpc(IPC.l0Grant, async (_e, req: L0GrantReq, sessionId?: string) => {
    const gate = requireAdmin(sessionId, IPC.l0Grant);
    if (!gate.ok) return { ok: false, error: gate.error };
    try {
      const grant = await vault.grantAccess({ ...req, admin_user_id: gate.ctx.user_id });
      return { ok: true, grant };
    } catch (e) { return l0Fail(e); }
  });
  handleIpc(IPC.l0Deny, async (_e, requestId: string, reason: string | undefined, sessionId?: string) => {
    const gate = requireAdmin(sessionId, IPC.l0Deny);
    if (!gate.ok) return { ok: false, error: gate.error };
    try {
      await vault.denyRequest({ request_id: requestId, admin_user_id: gate.ctx.user_id, reason });
      return { ok: true };
    } catch (e) { return l0Fail(e); }
  });
  handleIpc(IPC.l0Revoke, async (_e, grantId: string, reason: string | undefined, sessionId?: string) => {
    const gate = requireAdmin(sessionId, IPC.l0Revoke);
    if (!gate.ok) return { ok: false, error: gate.error };
    try {
      await vault.revokeGrant({ grant_id: grantId, admin_user_id: gate.ctx.user_id, reason });
      return { ok: true };
    } catch (e) { return l0Fail(e); }
  });
  handleIpc(IPC.l0WriteUnlock, async (_e, password: string, memberId?: string | null, sessionId?: string) => {
    const sid = typeof sessionId === 'string' ? sessionId.trim() : '';
    if (memberId) {
      // §4.4.4-B：成员自解锁写密钥——需登录且会话用户就是该成员（防越权替他人解），不要求管理员
      const ctx = sid ? getHomeServerRef()?.getSessionContext(sid) ?? null : null;
      if (!ctx) return { ok: false, code: 'E_AUTH_SESSION', error: '需要登录后操作（会话已过期或未登录）' };
      if (ctx.user_id !== memberId) return { ok: false, code: 'E_AUTH_FORBIDDEN', error: '只能解锁自己的写密钥' };
      try {
        await vault.unlockWrite({ password, admin_user_id: memberId, member_id: memberId });
        // 批次147（BUG-P1）：解锁成功即刻重放兜底队列，不再等下一次 MCP 写入
        replayIfUnlocked('member_write_unlock');
        return { ok: true };
      } catch (e) { return l0Fail(e); }
    }
    const gate = requireAdmin(sessionId, IPC.l0WriteUnlock);
    if (!gate.ok) return { ok: false, error: gate.error };
    try {
      await vault.unlockWrite({ password, admin_user_id: gate.ctx.user_id });
      // 批次147（BUG-P1）：解锁成功即刻重放兜底队列，不再等下一次 MCP 写入
      replayIfUnlocked('write_unlock');
      return { ok: true };
    } catch (e) { return l0Fail(e); }
  });
  /** 写密钥是否在内存：**不需要登录**，只回一个布尔。
   *  写锁是进程级全局事实（DEK 在不在内存），不属于任何账号的私密信息；
   *  如果这里也要会话，未登录/会话未传到的那份文档（如首页 index.html）就永远读不到真值，
   *  只能退到管理员通道得到 false —— 这正是「写入页解锁了、首页还报未解锁」的根因。 */
  handleIpc(IPC.l0WriteUnlocked, async () => ({ ok: true, write_unlocked: vault.isWriteUnlocked() }));
  handleIpc(IPC.l0WriteLock, async (_e, sessionId?: string) => {
    const gate = requireAdmin(sessionId, IPC.l0WriteLock);
    if (!gate.ok) return { ok: false, error: gate.error };
    await vault.lockWrite({ admin_user_id: gate.ctx.user_id });
    return { ok: true };
  });
  /** §4.4.4-B：管理员为成员发放写解锁口令（需先解锁写密钥；vault 内部再校验 writeDek 在内存） */
  handleIpc(IPC.l0AddMemberWriteWrap, async (_e, memberId: string, passphrase: string, sessionId?: string) => {
    const gate = requireAdmin(sessionId, IPC.l0AddMemberWriteWrap);
    if (!gate.ok) return { ok: false, error: gate.error };
    try {
      await vault.addMemberWriteWrap({ member_id: memberId, passphrase, admin_user_id: gate.ctx.user_id });
      return { ok: true };
    } catch (e) { return l0Fail(e); }
  });
  /** §4.4.4-B：撤销某成员的写解锁口令 */
  handleIpc(IPC.l0RemoveMemberWriteWrap, async (_e, memberId: string, sessionId?: string) => {
    const gate = requireAdmin(sessionId, IPC.l0RemoveMemberWriteWrap);
    if (!gate.ok) return { ok: false, error: gate.error };
    try {
      await vault.removeMemberWriteWrap({ member_id: memberId, admin_user_id: gate.ctx.user_id });
      return { ok: true };
    } catch (e) { return l0Fail(e); }
  });
  /** §4.4.4-B：查「本账号」有没有写解锁口令——需登录即可（成员也要看得见），member_id 只取会话账号 */
  handleIpc(IPC.l0MyWriteWrap, async (_e, sessionId?: string) => {
    const sid = typeof sessionId === 'string' ? sessionId.trim() : '';
    const ctx = sid ? getHomeServerRef()?.getSessionContext(sid) ?? null : null;
    if (!ctx) return { ok: false, code: 'E_AUTH_SESSION', error: '需要登录后操作（会话已过期或未登录）' };
    try {
      const { has_wrap, write_unlocked } = await vault.myWriteWrap(ctx.user_id);
      return { ok: true, has_wrap, write_unlocked, member_id: ctx.user_id };
    } catch (e) { return l0Fail(e); }
  });
  /** §4.4.6：迁移前自动备份（记忆库 + 密钥环）；备份失败 → 拒绝迁移，绝不无备份改写 */
  handleIpc(IPC.l0Migrate, async (_e, opts: { oldPassword?: string } | undefined, sessionId?: string) => {
    const gate = requireAdmin(sessionId, IPC.l0Migrate);
    if (!gate.ok) return { ok: false, error: gate.error };
    let backupDir: string;
    try {
      backupDir = await backupBeforeKernelChange('l0-migrate', 'l0:migrate-backup');
    } catch (e) {
      actionLog('kernel', 'l0:migrate-backup-fail', { error: String((e as Error)?.message ?? e) }, { level: 'error' });
      return { ok: false, error: `迁移前备份失败：${String((e as Error)?.message ?? e)}` };
    }
    try {
      const report = await vault.migrateLegacy(storage, {
        admin_user_id: gate.ctx.user_id,
        oldPassword: opts?.oldPassword,
      });
      return { ok: true, report, backup_dir: backupDir };
    } catch (e) { return l0Fail(e); }
  });

  // ── 申请/查阅端（任意已登录账号；user_id 只信 home 会话） ──
  handleIpc(IPC.l0Request, async (_e, projectIds: string[], reason: string | undefined, sessionId?: string) => {
    const gate = requireSession(sessionId, IPC.l0Request);
    if (!gate.ok) return { ok: false, error: gate.error };
    try {
      const r = await vault.requestAccess({ project_ids: projectIds ?? [], reason, user_id: gate.ctx.user_id });
      return { ok: true, ...r };
    } catch (e) { return l0Fail(e); }
  });
  handleIpc(IPC.l0Unlock, async (_e, req: L0UnlockReq, sessionId?: string) => {
    // 批次26-B P1-11：无 grant_id = 管理密码直接查阅（scope ['*'] 全项目）→ 仅管理员；
    // 带 grant_id 的授权码查阅（grant_id + 一次性密码，§4.4.2）仍只需登录会话 + 归属校验。
    const gate = (req && typeof req === 'object' && !req.grant_id)
      ? requireAdmin(sessionId, IPC.l0Unlock)
      : requireSession(sessionId, IPC.l0Unlock);
    if (!gate.ok) return { ok: false, error: gate.error };
    try {
      const r = await vault.unlock({ grant_id: req?.grant_id, password: req?.password, user_id: gate.ctx.user_id });
      return { ok: true, ...r };
    } catch (e) { return l0Fail(e); }
  });
  handleIpc(IPC.l0Heartbeat, async (_e, l0SessionId: string, sessionId?: string) => {
    const gate = requireSession(sessionId, IPC.l0Heartbeat);
    if (!gate.ok) return { ok: false, error: gate.error };
    try {
      const id = await assertOwner(l0SessionId, gate.ctx, IPC.l0Heartbeat);
      return { ok: true, ...(await vault.heartbeat(id)) };
    } catch (e) { return l0Fail(e); }
  });
  handleIpc(IPC.l0Lock, async (_e, l0SessionId: string, sessionId?: string) => {
    const gate = requireSession(sessionId, IPC.l0Lock);
    if (!gate.ok) return { ok: false, error: gate.error };
    try {
      const id = await assertOwner(l0SessionId, gate.ctx, IPC.l0Lock);
      await vault.lock(id);
      return { ok: true };
    } catch (e) { return l0Fail(e); }
  });
  handleIpc(IPC.l0SessionInfo, async (_e, l0SessionId: string, sessionId?: string) => {
    const gate = requireSession(sessionId, IPC.l0SessionInfo);
    if (!gate.ok) return { ok: false, error: gate.error };
    try {
      const id = await assertOwner(l0SessionId, gate.ctx, IPC.l0SessionInfo);
      return { ok: true, info: await vault.sessionInfo(id) };
    } catch (e) { return l0Fail(e); }
  });
  handleIpc(IPC.l0Decrypt, async (
    _e,
    req: { l0_session_id: string; project_id: string; mem_id: string; envelope: string },
    sessionId?: string,
  ) => {
    const gate = requireSession(sessionId, IPC.l0Decrypt);
    if (!gate.ok) return { ok: false, error: gate.error };
    try {
      const id = await assertOwner(req?.l0_session_id, gate.ctx, IPC.l0Decrypt);
      // 2026-12-05 P0：project_id/owner 不能信任渲染层自报。按 mem_id 从账本取真实归属，
      // 先做与记忆页相同的租户/用户可见性校验，再用真实字段执行 L0 项目/owner 授权。
      if (!req || typeof req.mem_id !== 'string' || typeof req.project_id !== 'string' || typeof req.envelope !== 'string') {
        throw new MemAgentError('E_AUTH_L0', '解密请求缺少 mem_id/project_id/envelope');
      }
      try {
        const content = await decryptLedgerEnvelope({
          storage, vault, ctx: gate.ctx, l0_session_id: id,
          mem_id: req.mem_id, envelope: req.envelope,
        });
        return { ok: true, content };
      } catch (e) {
        if (e instanceof MemAgentError && e.code === 'E_AUTH_L0') {
          actionLog('ipc', 'l0:decrypt', { denied: 'memory_not_visible', mem_id: req.mem_id }, { level: 'warn' });
        }
        throw e;
      }
    } catch (e) { return l0Fail(e); }
  });
  handleIpc(IPC.l0Seal, async (_e, plain: string, sessionId?: string) => {
    const gate = requireSession(sessionId, IPC.l0Seal);
    if (!gate.ok) return { ok: false, error: gate.error };
    try {
      // 写入加密只认主进程写密钥缓存（未解锁 → [E_L0_LOCKED]），不暴露任何密钥
      return { ok: true, sealed: await vault.seal(plain) };
    } catch (e) { return l0Fail(e); }
  });
  /**
   * 批次37-A：拆库后按 mem_id 批量回读 L0 信封（密文）。
   * 记忆库行上只剩 has_l0，正文原文在这独立文件里；渲染层持有的是账本镜像，取不到它，
   * 所以开这条只读通道。出主进程前只过登录会话校验（密文仍需授权会话才能解密），
   * 日志只记条数，绝不记信封值。缺的 id 如实不返回 —— 由内核判成断链错误。
   */
  handleIpc(IPC.l0Blobs, async (_e, memIds: unknown, sessionId?: string) => {
    const gate = requireSession(sessionId, IPC.l0Blobs);
    if (!gate.ok) return { ok: false, error: gate.error };
    if (!Array.isArray(memIds)) return { ok: false, error: 'l0:blobs 需要 mem_id 数组' };
    const ids = [...new Set(memIds.filter((x): x is string => typeof x === 'string' && x.trim() !== '').map((x) => x.trim()))];
    if (ids.length === 0) return { ok: true, envelopes: {} };
    if (ids.length > L0_BLOBS_MAX_IDS) {
      return { ok: false, error: `一次最多回读 ${L0_BLOBS_MAX_IDS} 条（本次 ${ids.length} 条，请分批）` };
    }
    const found = await l0Store.getAll(ids);
    // 密文也按账本可见性过滤：不能仅凭 mem_id 枚举其他租户/用户的信封。
    const visible = await visibleL0Envelopes({ storage, found, ctx: gate.ctx });
    actionLog('ipc', 'l0:blobs', { asked: ids.length, found: found.size, visible: visible.size });
    return { ok: true, envelopes: Object.fromEntries(visible) };
  });

  /**
   * S5 / D6：MCP 写入兜底队列只读摘要。
   * L0 写密钥锁定期间 write_memory 会进 pending 队列；解锁后由主进程主动重放
   * （l0:writeUnlock 成功即触发；本只读摘要接口在已解锁时也顺带重放一次再返回真实计数，
   * 兜底覆盖「解锁动作没经过本 IPC / 条目是重启前遗留」的场景）。
   * 只回计数与可排查字段（id/时间/项目/来源/字数/评分/失败原因与次数），正文与密钥材料绝不出主进程；
   * 日志只记条数。队列实现由 bootstrap 注入且与两个 MCP server 共用一个实例。
   */
  handleIpc(IPC.l0PendingWrites, async (_e, sessionId?: string) => {
    const gate = requireSession(sessionId, IPC.l0PendingWrites, 'info');
    if (!gate.ok) return { ok: false, error: gate.error };
    // 批次148（BUG-06）：只回当前登录账号自己的条目与计数。
    // 旧实现把全部账号的摘要（user_id / project_id / session_id / 来源 / 字数）返回给任一成员，
    // 且顺带触发全账号队列重放——成员可以替他人入库。
    // 管理员是唯一例外（排障需要看全机队列），但仍按账户分别标注，不合并成"别人的条目"。
    const isAdmin = gate.ctx.role === 'admin';
    const identity: PendingIdentity = {
      user_id: gate.ctx.user_id,
      enterprise_id: gate.ctx.enterprise_id,
      team_id: gate.ctx.team_id,
      // 本机内核账户（tenant.json）：MCP 用桌面默认令牌写入时 created_by 就是它。
      // 它属于「本机自己的入口」，不是别的登录账号——不带上它，成员登录后状态栏会对
      // 真实积压显示 0（与 BUG-07 同类的谎报）。会话上下文给了 kernel_user_id 时以它为准。
      kernel_user_id: gate.ctx.kernel_user_id ?? tenantTriple.user_id,
      is_admin: isAdmin,
    };
    // 批次148（RISK-03）：轮询触发的重放节流到 60s 一次，并且只重放本账号的条目。
    // 旧实现每 12s 就整队重放一次，几十秒的临时故障即可把条目的重试额度（5 次）烧光。
    if (vault.isWriteUnlocked() && Date.now() - lastPollReplayAt >= POLL_REPLAY_MIN_INTERVAL_MS) {
      lastPollReplayAt = Date.now();
      await replayPending('status_poll', isAdmin ? undefined : identity);
      // 兜底：覆盖解锁发生在本进程重启前、采集分片遗留到本轮的场景
      drainDaemonShards('status_poll');
    }
    // 批次148（BUG-01）：经 pendingReplayer 的带锁快照读，不再直连 store.list()——
    // 读与 enqueue/flush 交错会把正在写入的条目当损坏隔离。
    const all = await pendingReplayer.snapshot(isAdmin ? undefined : identity);
    const { items, truncated } = summarizePendingWrites(all);
    actionLog('ipc', 'l0:pendingWrites', { count: all.length, shown: items.length, scope: isAdmin ? 'all' : 'self' }, { level: 'info' });
    return {
      ok: true,
      count: all.length,
      items,
      truncated,
      // 批次147（QUAL-P1/P2）：source/note 与实现严格对齐——队列已加密落盘持久化、
      // 解锁后主进程主动重放、入库以 pending_replay 审计为准；彻底删掉旧的「内存队列 / 等下一次写入」口径。
      // 批次149（RISK-09）：但降级成内存队列时**不能**这么说——那种实现重启即丢。
      source: pendingStoreKind() === 'file'
        ? (isAdmin
          ? '写入兜底队列（主进程 · AES 加密落盘持久化 · 与 8202/8204 MCP 共用 · 管理员视角：全部账户）'
          : '写入兜底队列（主进程 · AES 加密落盘持久化 · 与 8202/8204 MCP 共用 · 仅本账户）')
        : (isAdmin
          ? '写入兜底队列（主进程 · 临时队列：加密存储不可用，重启会丢 · 与 8202/8204 MCP 共用 · 管理员视角：全部账户）'
          : '写入兜底队列（主进程 · 临时队列：加密存储不可用，重启会丢 · 与 8202/8204 MCP 共用 · 仅本账户）'),
      // 批次148（BUG-04）：文案只承诺真能查到的东西。attempts / last_error / retry_exhausted
      // 已进摘要结构并在任务窗逐条展示，因此这里可以据实承诺「记录失败次数与原因」。
      note: pendingStoreKind() === 'file'
        ? 'L0 写密钥锁定期间的 write_memory 暂存于此（加密落盘，重启不丢失）。解锁写密钥后主进程立即重放入库，每条成功都记 pending_replay 审计（含 mem_id，可据此确认已入库）；重放失败的条目会保留并记录失败次数与原因，连续失败 5 次后不再自动重试——这类条目可在这里「再试一次」重置额度，或确认不再需要后「丢弃这条写入」。条目只是暂存，不代表已入库。'
        : '加密存储当前不可用，队列已降级为进程内临时队列：重启后未重放的暂存写入会丢失。请先排查数据目录可写性与密钥文件后重启应用。条目只是暂存，不代表已入库。',
      captured_at: new Date().toISOString(),
    };
  });

  /**
   * 批次149（BUG-03）：死信条目的两个人工出口。
   * 达重试上限后 flush 永久跳过该条，条目仍被 count() 统计——旧实现没有任何 IPC/UI 能重置或丢弃，
   * 于是状态栏永远显示 N 条待入库、提示「解锁即自动入库」，而解锁根本不会再尝试它。
   *
   * 两者都只动**队列里的暂存条目**：reset 清 attempts/失败原因/退避窗口（下轮 flush 会再试），
   * drop 直接把这条暂存删掉（该次写入确认放弃）。已入库的记忆与 L0 密文一律不碰。
   * 非管理员仅能操作本账户条目（pendingBelongsTo 同一判据）。
   */
  const pendingActionGate = (sessionId: string | undefined, channel: string) => {
    const gate = requireSession(sessionId, channel, 'info');
    if (!gate.ok) return { ok: false as const, error: gate.error };
    const isAdmin = gate.ctx.role === 'admin';
    const identity: PendingIdentity = {
      user_id: gate.ctx.user_id,
      enterprise_id: gate.ctx.enterprise_id,
      team_id: gate.ctx.team_id,
      kernel_user_id: gate.ctx.kernel_user_id ?? tenantTriple.user_id,
      is_admin: isAdmin,
    };
    return { ok: true as const, isAdmin, identity };
  };

  handleIpc(IPC.l0PendingRetry, async (_e, sessionId?: string, pendingId?: unknown) => {
    const g = pendingActionGate(sessionId, IPC.l0PendingRetry);
    if (!g.ok) return { ok: false, error: g.error };
    const id = typeof pendingId === 'string' ? pendingId.trim() : '';
    if (!id) return { ok: false, error: '缺少要重试的条目编号' };
    try {
      const done = await pendingReplayer.resetForRetry(id, g.isAdmin ? undefined : g.identity);
      actionLog('l0', 'pending-reset-retry', { pending_id: id, ok: done, scope: g.isAdmin ? 'all' : 'self' });
      return done
        ? { ok: true, message: '已重置这条的重试次数，解锁状态下下一轮会自动再试一次。' }
        : { ok: false, error: '没找到这条待重放条目（可能已被重放成功，或不属于当前账户）。' };
    } catch (e) {
      return { ok: false, error: String((e as Error)?.message ?? e) };
    }
  });

  handleIpc(IPC.l0PendingDrop, async (_e, sessionId?: string, pendingId?: unknown) => {
    const g = pendingActionGate(sessionId, IPC.l0PendingDrop);
    if (!g.ok) return { ok: false, error: g.error };
    const id = typeof pendingId === 'string' ? pendingId.trim() : '';
    if (!id) return { ok: false, error: '缺少要丢弃的条目编号' };
    try {
      const done = await pendingReplayer.dropOne(id, g.isAdmin ? undefined : g.identity);
      actionLog('l0', 'pending-drop', { pending_id: id, ok: done, scope: g.isAdmin ? 'all' : 'self' });
      return done
        ? { ok: true, message: '已丢弃这条暂存写入。它不会再入库；已入库的记忆与 L0 密文未做任何改动。' }
        : { ok: false, error: '没找到这条待重放条目（可能已被重放成功，或不属于当前账户）。' };
    } catch (e) {
      return { ok: false, error: String((e as Error)?.message ?? e) };
    }
  });

  /**
   * 批次37-C：存量拆分迁移 —— 把历史行上还躺着的 L0 原文搬进独立的 L0 原数据库。
   * 本机实测（2026-11-02）1642 行里 1641 行带着**明文** `content_orig`（约 5.5 MB）：拆库之前
   * 这批原文一直在记忆库文件里裸奔，拆库之后若不搬家就永远留在错误的位置。
   * 与 `l0:migrate` 的分工：那边把明文/v1 **再加密**在行上；这边把（加密后的）信封**换地方存**，
   * 行上只留 `has_l0`。明文必须经写密钥封存才允许进 L0 库——没解锁就整轮拒绝，绝不搬明文。
   */
  handleIpc(IPC.l0SplitPreview, async (_e, sessionId?: string) => {
    const gate = requireSession(sessionId, IPC.l0SplitPreview);
    if (!gate.ok) return { ok: false, error: gate.error };
    try {
      return { ok: true, preview: await scanLedgerForSplit(storage, l0Store) };
    } catch (e) { return l0Fail(e); }
  });

  handleIpc(IPC.l0SplitRun, async (_e, confirmText?: string, sessionId?: string) => {
    const gate = requireAdmin(sessionId, IPC.l0SplitRun);
    if (!gate.ok) return { ok: false, error: gate.error };
    // 二次确认口令：搬完行上就再也没有原件，唯一退路是执行前的双库备份 → 逐字 SPLIT
    if ((confirmText ?? '').trim().toUpperCase() !== 'SPLIT') {
      actionLog('kernel', 'l0:split-rejected', { reason: 'confirm_text', user: gate.ctx.user_id });
      return { ok: false, error: '未输入确认口令 SPLIT，已取消（拆分后原文不再留在记忆库，不可逆）' };
    }
    let preview: Awaited<ReturnType<typeof scanLedgerForSplit>>;
    try {
      preview = await scanLedgerForSplit(storage, l0Store);
    } catch (e) { return l0Fail(e); }
    // 有明文却没解锁写密钥 → 在备份之前如实拒绝：本轮一行都搬不了，没必要先动盘
    if (preview.plaintext_orig > 0 && !(await vault.status()).write_unlocked) {
      actionLog('kernel', 'l0:split-rejected', { reason: 'write_key_locked', plaintext: preview.plaintext_orig, user: gate.ctx.user_id });
      return { ok: false, error: `${preview.plaintext_orig} 行带着明文原文：请先解锁 L0 写密钥再执行（§4.4.4，绝不把明文当 L0 存）` };
    }
    let backupDir: string;
    try {
      backupDir = await backupBeforeKernelChange('l0-split', 'l0:split-backup');
    } catch (e) {
      const err = String((e as Error)?.message ?? e);
      actionLog('kernel', 'l0:split-backup-fail', { error: err }, { level: 'error' });
      return { ok: false, error: `拆分前备份失败：${err}` };
    }
    try {
      const now = Date.now();
      const report = await splitLedger({
        storage, l0Blobs: l0Store, seal: (p) => vault.seal(p),
        admin_user_id: gate.ctx.user_id, request_id: `req_l0_split_${now}`, now, backup_confirmed: true,
      });
      // 只记条数与字节：原文、信封、口令一律不落日志
      actionLog('kernel', 'l0:split-run', {
        scanned: report.total, moved: report.moved, sealed: report.sealed_from_plaintext,
        cipher_moved: report.cipher_moved, failed: report.failed,
        l0_count: report.l0_count, l0_bytes: report.l0_bytes,
        orphan_blobs: report.orphan_blobs, broken_links: report.broken_links,
        dir: backupDir,
      });
      return { ok: true, report, backup_dir: backupDir };
    } catch (e) { return l0Fail(e); }
  });

  /**
   * 批次37-E：按 L0 原文重建 L1–L6（用户口径「删的只是 L1–L6 那份库，不用重新采集，直接从 L0 重新生成」）。
   * 原文怎么来只有两条路：行上的历史明文，或经**管理员的 L0 查阅会话**解密——本通道不开新的解密口子：
   * 传了 l0_session_id 就照 §4.4.2 校验归属并按会话 scope 解密；没传则密文一律判 `view_locked`、如实计数。
   * 预览也是读操作、但会真读原文（不改任何数据），所以同样要过会话校验。
   */
  const makeRebuildReader = async (l0SessionId: unknown, ctx: TenantContext, channel: string) => {
    const sid = (typeof l0SessionId === 'string' ? l0SessionId.trim() : '');
    if (!sid) return makeL0Reader({ l0Blobs: l0Store });
    const id = await assertOwner(sid, ctx, channel);
    return makeL0Reader({
      l0Blobs: l0Store,
      decrypt: (m, envelope) => {
        if (!memoryVisibleToSession(m, ctx)) throw new MemAgentError('E_AUTH_L0', '无权解密该记忆：租户/用户归属不匹配');
        return vault.decrypt({
          l0_session_id: id, project_id: m.project_id, mem_id: m.mem_id, envelope,
          ...(typeof m.user_id === 'string' && m.user_id ? { owner_user_id: m.user_id } : {}),
        });
      },
    });
  };

  handleIpc(IPC.l0RebuildPreview, async (_e, req: { l0_session_id?: string; use_llm?: boolean } | undefined, sessionId?: string) => {
    const gate = requireSession(sessionId, IPC.l0RebuildPreview);
    if (!gate.ok) return { ok: false, error: gate.error };
    try {
      const readL0 = await makeRebuildReader(req?.l0_session_id, gate.ctx, IPC.l0RebuildPreview);
      const llmReady = Boolean(getLlmGateway()?.usable());
      const preview = await scanRowsForRebuild({ storage, readL0, llmAvailable: req?.use_llm === true && llmReady });
      return { ok: true, llm_ready: llmReady, preview };
    } catch (e) { return l0Fail(e); }
  });

  handleIpc(IPC.l0RebuildRun, async (_e, req: { confirm_text?: string; l0_session_id?: string; use_llm?: boolean } | undefined, sessionId?: string) => {
    const gate = requireAdmin(sessionId, IPC.l0RebuildRun);
    if (!gate.ok) return { ok: false, error: gate.error };
    // 二次确认口令：旧 L1–L6 正文会被覆盖，唯一退路是执行前的双库备份 → 逐字 REBUILD
    if ((req?.confirm_text ?? '').trim().toUpperCase() !== 'REBUILD') {
      actionLog('kernel', 'l0:rebuild-rejected', { reason: 'confirm_text', user: gate.ctx.user_id });
      return { ok: false, error: '未输入确认口令 REBUILD，已取消（重建会覆盖现有 L1–L6 正文，不可逆）' };
    }
    let readL0: Awaited<ReturnType<typeof makeRebuildReader>>;
    let preview: Awaited<ReturnType<typeof scanRowsForRebuild>>;
    try {
      readL0 = await makeRebuildReader(req?.l0_session_id, gate.ctx, IPC.l0RebuildRun);
      const useLlm = req?.use_llm === true && Boolean(getLlmGateway()?.usable());
      preview = await scanRowsForRebuild({ storage, readL0, llmAvailable: useLlm });
    } catch (e) { return l0Fail(e); }
    // 密文没解锁就拒绝：别把盘动一遍才告诉用户读不到原文
    const locked = preview.by_unavailable.view_locked ?? 0;
    if (locked > 0) {
      actionLog('kernel', 'l0:rebuild-rejected', { reason: 'view_locked', rows: locked, user: gate.ctx.user_id });
      return { ok: false, error: `${locked} 行的原文是 L0 密文：请先在安全页解锁 L0 查阅会话再重建（§4.4.3，绝不猜正文）` };
    }
    let backupDir: string;
    try {
      backupDir = await backupBeforeKernelChange('l0-rebuild', 'l0:rebuild-backup');
    } catch (e) {
      const err = String((e as Error)?.message ?? e);
      actionLog('kernel', 'l0:rebuild-backup-fail', { error: err }, { level: 'error' });
      return { ok: false, error: `重建前备份失败：${err}` };
    }
    try {
      const now = Date.now();
      const useLlm = req?.use_llm === true && Boolean(getLlmGateway()?.usable());
      const report = await rebuildLayersFromL0({
        storage, vector: collectorVector, readL0,
        llm: useLlm ? getLlmGateway() ?? undefined : undefined,
        llmModel: useLlm ? 'llm-gateway' : undefined,
        useLlm,
        admin_user_id: gate.ctx.user_id, request_id: `req_l0_rebuild_${now}`, now, backup_confirmed: true,
      });
      // 只记计数与层级名：L0 原文、新旧正文一律不落日志
      actionLog('kernel', 'l0:rebuild-run', {
        scanned: report.total, rebuilt: report.rebuilt, l1_changed: report.rebuilt_l1_changed,
        purged: report.purged, deep_generated: report.deep_generated, deep_cleared: report.deep_cleared,
        llm: useLlm, llm_calls: report.llm_calls, refine_failed: report.refine_failed,
        protected_skipped: report.skipped_protected, unavailable_skipped: report.skipped_unavailable,
        failed: report.failed, dir: backupDir,
      });
      // 批次41-P：重建的 purge 分支同样是硬删行（rebuild.ts 的 deleteMemory），队列里即成幽灵。
      // 只在真删了行时才做一次全量对账——purged=0 是常态，不该为此白扫整本账本。
      if (report.purged > 0) void reconcileRefineQueueDir('l0-rebuild');
      return { ok: true, report, backup_dir: backupDir };
    } catch (e) { return l0Fail(e); }
  });

  // ── L0-first 拦截标记（2026-11-17 用户拍板：不建独立备份文件）──────────────────
  // 质量门拦截条目以 bak_* 键落主 L0 库（blob.status='filtered' + 归属人）。
  // 权限：本人可查/可重判自己的（口径一：解锁写密钥后免审批直读）；管理员全量；
  // 旧数据无归属 → 仅管理员。所有查阅与重判都落审计。
  const filteredGateCheck = (blob: { owner_user_id?: string } | null, ctx: { user_id: string; role?: string }): string | null => {
    const isAdmin = ctx.role === 'admin';
    const isOwner = Boolean(blob?.owner_user_id && blob.owner_user_id === ctx.user_id);
    if (!isAdmin && !isOwner) {
      return '该条拦截记录不属于当前账号：仅本人或管理员可操作';
    }
    return null;
  };

  handleIpc(IPC.l0FilteredList, async (_e, sessionId?: string) => {
    const gate = requireSession(sessionId, IPC.l0FilteredList);
    if (!gate.ok) return { ok: false, error: gate.error };
    try {
      const isAdmin = gate.ctx.role === 'admin';
      const all = l0BackupStore.listAll ? await l0BackupStore.listAll() : new Map();
      const items: Array<{
        id: string; sealed_at: number; owner: string; mine: boolean; project_id: string;
        source: string; filter_code: string; filter_reason: string;
      }> = [];
      let accepted_count = 0;
      for (const [id, blob] of all) {
        if (!id.startsWith('bak_')) { accepted_count++; continue; }
        const mine = Boolean(blob.owner_user_id && blob.owner_user_id === gate.ctx.user_id);
        if (!isAdmin && !mine) continue; // 旧数据无归属 → 仅管理员可见
        items.push({
          id, sealed_at: blob.sealed_at, owner: blob.owner_user_id ?? '', mine,
          project_id: blob.project_id ?? '', source: blob.source_agent ?? '',
          filter_code: blob.filter_code ?? '', filter_reason: blob.filter_reason ?? '',
        });
      }
      items.sort((a, b) => b.sealed_at - a.sealed_at);
      return {
        ok: true, role: isAdmin ? 'admin' : 'member',
        filtered_count: items.length, accepted_count,
        items: items.slice(0, 200), truncated: items.length > 200,
      };
    } catch (e) { return l0Fail(e); }
  });

  handleIpc(IPC.l0FilteredView, async (_e, backupId?: string, sessionId?: string) => {
    const gate = requireSession(sessionId, IPC.l0FilteredView);
    if (!gate.ok) return { ok: false, error: gate.error };
    const id = typeof backupId === 'string' ? backupId.trim() : '';
    try {
      if (!id.startsWith('bak_')) return { ok: false, error: '拦截标记条目 id 形状不合法' };
      const blob = await l0BackupStore.get(id);
      if (!blob || blob.status !== 'filtered') return { ok: false, error: '拦截标记条目不存在或已重判收尾' };
      const denied = filteredGateCheck(blob, gate.ctx);
      if (denied) {
        actionLog('kernel', 'l0:filtered-view-denied', { backup_id: id, user: gate.ctx.user_id, owner: blob.owner_user_id ?? null });
        return { ok: false, error: denied };
      }
      const content = await vault.decryptWithKey(blob.envelope);
      await storage.appendAudit({
        request_id: `req_l0fview_${Date.now()}`, action: 'l0_view', ts: Date.now(),
        project_id: blob.project_id, user_id: gate.ctx.user_id,
        detail: { source: 'filtered_marker', backup_id: id, via: 'self_read' },
      } as never);
      return { ok: true, content };
    } catch (e) { return l0Fail(e); }
  });

  handleIpc(IPC.l0FilteredRejudge, async (_e, backupId?: string, sessionId?: string) => {
    const gate = requireSession(sessionId, IPC.l0FilteredRejudge);
    if (!gate.ok) return { ok: false, error: gate.error };
    const id = typeof backupId === 'string' ? backupId.trim() : '';
    try {
      if (!id.startsWith('bak_')) return { ok: false, error: '拦截标记条目 id 形状不合法' };
      const blob = await l0BackupStore.get(id);
      if (!blob || blob.status !== 'filtered') return { ok: false, error: '拦截标记条目不存在或已重判收尾' };
      const denied = filteredGateCheck(blob, gate.ctx);
      if (denied) {
        actionLog('kernel', 'l0:filtered-rejudge-denied', { backup_id: id, user: gate.ctx.user_id, owner: blob.owner_user_id ?? null });
        return { ok: false, error: denied };
      }
      const plain = await vault.decryptWithKey(blob.envelope);
      // 先本地预判：避免把「仍会拦截」的原文交给 coreWrite 再落一条重复的 bak 标记。
      // 这里**故意只跑规则门**：人工「放行」是人的决定，不应该再被模型判定挡回来；
      // coreWrite 侧仍会走完整门（规则+模型），若模型坚持判无意义会再拦一次并如实记审计。
      const quality = checkL0ToL1Quality(plain);
      if (!quality.ok) {
        actionLog('kernel', 'l0:filtered-rejudge-still-blocked', { backup_id: id, code: quality.code ?? '', user: gate.ctx.user_id });
        return { ok: false, still_filtered: true, reason: quality.reason ?? '仍未通过质量门', error: `重判仍未通过质量门：${quality.reason ?? ''}` };
      }
      const now = Date.now();
      const r = await coreWrite(
        {
          content: plain,
          category: 'context',
          project_id: blob.project_id ?? 'P1',
          user_id: blob.owner_user_id,
          source_agent: blob.source_agent ? `${blob.source_agent}+rejudge` : 'l0-filtered-rejudge',
        },
        { storage, vector: collectorVector, account: tenantTriple, request_id: `req_l0frej_${now}`, now, l0: vault, l0Backup: l0BackupStore },
      );
      if (r.dedup.action === 'new' || r.dedup.action === 'grafted') {
        // 重判已有效落库（新增或嫁接）→ 收掉标记条目；原文已在主库有自己的 L0 密文
        await l0BackupStore.delete(id);
        await storage.appendAudit({
          request_id: `req_l0frej_${now}`, action: 'memory_op', ts: now, project_id: blob.project_id,
          user_id: gate.ctx.user_id, detail: { op: 'l0_filtered_rejudge', backup_id: id, mem_id: r.mem_id, dedup: r.dedup.action },
        } as never);
        actionLog('kernel', 'l0:filtered-rejudge-done', { backup_id: id, mem_id: r.mem_id, dedup: r.dedup.action, user: gate.ctx.user_id });
        return { ok: true, mem_id: r.mem_id, dedup: r.dedup.action };
      }
      actionLog('kernel', 'l0:filtered-rejudge-rejected', { backup_id: id, dedup: r.dedup.action, user: gate.ctx.user_id });
      return { ok: false, error: `重判写入被内核拒绝（${r.dedup.action}），标记条目保留` };
    } catch (e) { return l0Fail(e); }
  });

  // ── 口径一本人直读（2026-11-17 用户拍板）：解锁写密钥后免审批直读本人 L0 原文 ──────────
  // 与拦截卡同一模式：归属校验在主进程（blob.owner_user_id === 当前登录账号），密钥 gate 在 vault
  // （decryptWithKey：两把密钥都不在内存 → E_L0_LOCKED fail-closed）。查阅他人一律拒（§4.4.2）。
  handleIpc(IPC.l0SelfView, async (_e, memId?: string, sessionId?: string) => {
    const gate = requireSession(sessionId, IPC.l0SelfView);
    if (!gate.ok) return { ok: false, error: gate.error };
    const id = typeof memId === 'string' ? memId.trim() : '';
    try {
      if (!id || id.startsWith('bak_')) return { ok: false, error: '记忆 id 形状不合法（拦截标记条目请用拦截记录卡查阅）' };
      const blob = await l0Store.get(id);
      if (!blob) return { ok: false, error: '该记忆没有 L0 密文（可能早于拆库落成，或 L0 已随删除清理）' };
      if (!blob.owner_user_id) {
        return { ok: false, error: '该记录缺少归属元数据（历史数据）：本人直读不可用，请走授权申请（§4.4.2）' };
      }
      if (blob.owner_user_id !== gate.ctx.user_id) {
        actionLog('kernel', 'l0:self-view-denied', { mem_id: id, user: gate.ctx.user_id, owner: blob.owner_user_id });
        return { ok: false, error: '该 L0 记录不属于当前账号：查阅他人原文须先申请授权（§4.4.2）' };
      }
      const content = await vault.decryptWithKey(blob.envelope);
      await storage.appendAudit({
        request_id: `req_l0self_${Date.now()}`, action: 'l0_view', ts: Date.now(),
        project_id: blob.project_id, user_id: gate.ctx.user_id,
        detail: { source: 'self_read', mem_id: id },
      } as never);
      return { ok: true, content };
    } catch (e) { return l0Fail(e); }
  });

  handleIpc(IPC.l0SelfBrowse, async (_e, sessionId?: string) => {
    const gate = requireSession(sessionId, IPC.l0SelfBrowse);
    if (!gate.ok) return { ok: false, error: gate.error };
    try {
      const all = l0Store.listAll ? await l0Store.listAll() : new Map<string, L0Blob>();
      const rows: Array<{ mem_id: string; content: string }> = [];
      let mine = 0;
      let no_owner = 0;
      let locked = false;
      for (const [id, blob] of all) {
        if (id.startsWith('bak_')) continue; // 拦截标记走专用卡，不混进本人列表
        if (!blob.owner_user_id) { no_owner++; continue; } // 存量无归属 → fail-closed 跳过（可在安全页回填）
        if (blob.owner_user_id !== gate.ctx.user_id) continue;
        mine++;
        try {
          rows.push({ mem_id: id, content: await vault.decryptWithKey(blob.envelope) });
        } catch (e) {
          // 密钥没解锁（E_L0_LOCKED）→ 整页如实报锁定；个别坏条目只跳过不拖垮全页
          if ((e as Error)?.message?.includes('E_L0_LOCKED') || (e as { code?: string })?.code === 'E_L0_LOCKED') locked = true;
        }
      }
      if (locked && rows.length === 0) {
        return { ok: false, locked: true, error: 'L0 密钥未解锁：请先在安全页解锁写密钥，再直读本人原文（§4.4.4）' };
      }
      await storage.appendAudit({
        request_id: `req_l0selfb_${Date.now()}`, action: 'l0_view', ts: Date.now(),
        user_id: gate.ctx.user_id,
        detail: { source: 'self_browse', mine, decrypted: rows.length, locked, no_owner },
      } as never);
      return { ok: true, mine, decrypted: rows.length, locked, no_owner, rows };
    } catch (e) { return l0Fail(e); }
  });

  // ── 存量 L0 归属回填（2026-11-17 用户拍板）────────────────────────────────────────
  // 预览：登录即可，只回数字统计（不含任何正文/密钥材料）。
  handleIpc(IPC.l0OwnerBackfillPreview, async (_e, sessionId?: string) => {
    const gate = requireSession(sessionId, IPC.l0OwnerBackfillPreview);
    if (!gate.ok) return { ok: false, error: gate.error };
    try {
      const all = l0Store.listAll ? await l0Store.listAll() : new Map<string, L0Blob>();
      let total = 0, no_owner = 0, mine = 0, others = 0;
      for (const [id, blob] of all) {
        if (id.startsWith('bak_')) continue;
        total++;
        if (!blob.owner_user_id) no_owner++;
        else if (blob.owner_user_id === gate.ctx.user_id) mine++;
        else others++;
      }
      return { ok: true, total, no_owner, mine, others };
    } catch (e) { return l0Fail(e); }
  });

  // 执行：管理员 + 写密钥已解锁（现场确认闸门）+ 先给 L0 库文件做 .bak 备份；
  // 归属目标 = **管理员显式指定的账号**（home 账号表的 account 字段，通常选成员账号）——
  // 不再用执行者自己的账号：admin 与成员是两个账号，归给 admin 会让成员直读依旧读不到。
  handleIpc(IPC.l0OwnerBackfillRun, async (_e, sessionId?: string, targetUserId?: string) => {
    const gate = requireAdmin(sessionId, IPC.l0OwnerBackfillRun);
    if (!gate.ok) return { ok: false, error: gate.error };
    const target = typeof targetUserId === 'string' ? targetUserId.trim() : '';
    try {
      if (!target || /[\s"'`]/.test(target)) {
        return { ok: false, error: '归属目标账号无效：请从账号列表中选择（不猜、不接受自由输入）' };
      }
      if (!vault.isWriteUnlocked()) {
        return { ok: false, error: 'L0 写密钥未解锁：请先在安全页解锁写密钥再执行回填（§4.4.4）' };
      }
      const all = l0Store.listAll ? await l0Store.listAll() : new Map<string, L0Blob>();
      const targets: Array<{ id: string; blob: L0Blob }> = [];
      for (const [id, blob] of all) {
        if (id.startsWith('bak_')) continue;
        if (!blob.owner_user_id) targets.push({ id, blob });
      }
      if (targets.length === 0) return { ok: true, backfilled: 0, backup: null, target };
      // 批量改写前先备份（项目不变量）：L0 库文件原样复制一份
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const backupPath = `${L0_DB_PATH}.before-owner-backfill-${stamp}.bak`;
      await copyFile(L0_DB_PATH, backupPath);
      let backfilled = 0;
      for (const { id, blob } of targets) {
        await l0Store.put(id, { ...blob, owner_user_id: target });
        backfilled++;
      }
      await storage.appendAudit({
        request_id: `req_l0bfill_${Date.now()}`, action: 'memory_op', ts: Date.now(),
        user_id: gate.ctx.user_id,
        detail: { op: 'l0_owner_backfill', backfilled, total: targets.length, target, backup: backupPath },
      } as never);
      actionLog('kernel', 'l0:owner-backfill-done', { backfilled, target, user: gate.ctx.user_id, backup: backupPath });
      return { ok: true, backfilled, backup: backupPath, target };
    } catch (e) { return l0Fail(e); }
  });

  // ── 批次37-G：L0 恢复码（忘记管理密码的唯一找回通道，一次性） ──────────────────
  // 卡面正文只能在主进程拼：l0Recovery.ts 引了 node:crypto，渲染层打包不了。
  // 码明文只在「发码那一次」的返回值里出现一次，之后任何接口都只回状态，绝不回显。
  handleIpc(IPC.l0RecoveryStatus, async (_e, sessionId?: string) => {
    const gate = requireAdmin(sessionId, IPC.l0RecoveryStatus);
    if (!gate.ok) return { ok: false, error: gate.error };
    try {
      return { ok: true, ...(await vault.recoveryStatus()), has_pending_card: Boolean(getPendingRecoveryCard()) };
    } catch (e) { return l0Fail(e); }
  });

  /** 首启向导：一次建好 DEK + 管理密码包 + 恢复码包（已设过密码的库走「换发恢复码」） */
  handleIpc(IPC.l0RecoveryInit, async (_e, password?: string, sessionId?: string) => {
    const gate = requireAdmin(sessionId, IPC.l0RecoveryInit);
    if (!gate.ok) return { ok: false, error: gate.error };
    try {
      const issued = await vault.initL0WithRecovery({ password: password ?? '', admin_user_id: gate.ctx.user_id });
      actionLog('kernel', 'l0:recovery-issued', { op: 'init', fingerprint: issued.fingerprint, user: gate.ctx.user_id });
      return { ok: true, ...issueRecoveryCard(issued) };
    } catch (e) { return l0Fail(e); }
  });

  /** 换发一张新卡（卡被人看过 / 旧库首次发码）：需已解锁 L0 写密钥，否则等于给拿到文件的人免密发码 */
  handleIpc(IPC.l0RecoveryIssue, async (_e, sessionId?: string) => {
    const gate = requireAdmin(sessionId, IPC.l0RecoveryIssue);
    if (!gate.ok) return { ok: false, error: gate.error };
    try {
      const issued = await vault.rotateRecoveryCode({ admin_user_id: gate.ctx.user_id });
      actionLog('kernel', 'l0:recovery-issued', { op: 'rotate', fingerprint: issued.fingerprint, user: gate.ctx.user_id });
      return { ok: true, ...issueRecoveryCard(issued) };
    } catch (e) { return l0Fail(e); }
  });

  /** 忘记管理密码 → 恢复码找回并当场设新密码；旧码当场作废，返回的是**新**码，必须重新导出卡 */
  handleIpc(IPC.l0Recover, async (_e, req?: { code?: string; newPassword?: string }, sessionId?: string) => {
    const gate = requireAdmin(sessionId, IPC.l0Recover);
    if (!gate.ok) return { ok: false, error: gate.error };
    try {
      const issued = await vault.recoverWithCode({
        code: typeof req?.code === 'string' ? req.code : '',
        newPassword: typeof req?.newPassword === 'string' ? req.newPassword : '',
        admin_user_id: gate.ctx.user_id,
      });
      actionLog('kernel', 'l0:recovery-issued', { op: 'recover', fingerprint: issued.fingerprint, user: gate.ctx.user_id });
      return { ok: true, ...issueRecoveryCard(issued) };
    } catch (e) { return l0Fail(e); }
  });

  /**
   * 导出恢复卡：实现抽到 `exportPendingRecoveryCard`（首启向导的强制导出走的是同一段真实现）。
   */
  handleIpc(IPC.l0RecoveryExport, async (_e, sessionId?: string) => {
    const gate = requireAdmin(sessionId, IPC.l0RecoveryExport);
    if (!gate.ok) return { ok: false, error: gate.error };
    return exportPendingRecoveryCard(gate.ctx.user_id);
  });
}
