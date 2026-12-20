// 桌面端数据面 IPC（storage:* / host:* / tenant:* / owner-bindings:*）
// （批次161 QUAL-07 第三批：从 main.ts 抽出；main.ts 的 registerStorageIpc() 调用点未改）
//
// 读写通道复用 ../storageIpc.ts#createStorageReadWriteHandlers，本模块只做 IPC 装配、
// 会话/权限闸门、管理员留痕与租户配置通道。运行期常量（storage/tenantTriple/USER_DATA/DB_PATH）
// 在 bootstrap 就绪后由 main.ts 传入；这些值注册后不再变化。homeServerRef 在 registerStorageIpc 之后才赋值，走 getter。
import { shell } from 'electron';
import type { IpcMainInvokeEvent } from 'electron';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { IPC } from '../ipcChannels.ts';
import { actionLog } from '../actionLog.ts';
import { ulid } from '../../core/memagent/ulid.ts';
import { authorizeStorageMutation } from '../../shared/storageMutationAuth.ts';
import { memoryVisibleToSession, projectVisibleToSession } from '../../shared/memoryOwnership.ts';
import { classifiedDir } from '../../shared/dataLayout.ts';
import { PARAMS_PREF_PREFIX } from '../../core/memagent/paramsSnapshot.ts';
import { loadShareConfig } from '../../core/memagent/share/config.ts';
import { exportShare } from '../../core/memagent/share/index.ts';
import { parsePersonalOwnerBindings } from '../../core/memagent/personalStore.ts';
import { normalizeTenantFields, scanRowsForTenantNormalize } from '../../core/memagent/tenantNormalize.ts';
import { loadOwnerBindings, normalizeOwnerBindingsInput, writeOwnerBindings } from '../ownerBindings.ts';
import { readTenantFile, writeTenant } from '../tenantSource.ts';
import { scanHost } from '../hostScan.ts';
import { detectLocalAgents, hostAgentConfig } from '../agentDetect.ts';
import { createStorageReadWriteHandlers } from '../storageIpc.ts';
import type { TenantContext } from '../../types/home.ts';
import type { TenantTriple } from '../../shared/tenantDefaults.ts';
import type { HomeServer } from '../../home/server.ts';
import type { SqliteStorage } from '../../core/memagent/sqliteStorage.ts';

type Gate = { ok: true; ctx: TenantContext } | { ok: false; error: string; code?: string };

export interface StorageMainIpcDeps {
  handleIpc: <A extends unknown[], R>(channel: string, fn: (event: IpcMainInvokeEvent, ...args: A) => R) => void;
  requireAdmin: (sessionId: unknown, channel: string) => Gate;
  requireSession: (sessionId: unknown, channel: string, level?: 'warn' | 'info') => Gate;
  requireDataUse: (sessionId: unknown, channel: string) => Gate;
  requireDataPlaneSession: (sessionId: unknown, channel: string) => void;
  requireSessionContext: (sessionId: unknown, channel: string) => TenantContext;
  validateAuditRecord: (r: unknown) => void;
  backupBeforeKernelChange: (dirPrefix: string, logAction: string) => Promise<string>;
  refreshProxyAccounting: () => Promise<void>;
  refreshHybridFlags: () => Promise<void>;
  removeRefineQueueRow: (id: string) => void;
  storage: SqliteStorage;
  tenantTriple: TenantTriple;
  getHomeServerRef: () => HomeServer | null;
  USER_DATA: string;
  DB_PATH: string;
}

export async function registerStorageIpc(deps: StorageMainIpcDeps): Promise<void> {
  const {
    handleIpc, requireAdmin, requireSession, requireDataUse, requireDataPlaneSession, requireSessionContext,
    validateAuditRecord, backupBeforeKernelChange, refreshProxyAccounting, refreshHybridFlags, removeRefineQueueRow,
    storage, tenantTriple, getHomeServerRef, USER_DATA, DB_PATH,
  } = deps;
  // 批次47 P0-3：读写通道也需登录会话（此前只有删除/审计写有闸门，读与 putMemory 匿名可用）
  const rw = createStorageReadWriteHandlers({
    storage,
    requireSession: (sessionId, channel) => requireDataPlaneSession(sessionId, channel),
    // 批次48 A7：归属校验按 home server 会话真源判定（不接受渲染层自报租户）
    getSessionContext: (sessionId) => {
      const sid = typeof sessionId === 'string' ? sessionId.trim() : '';
      return sid ? getHomeServerRef()?.getSessionContext(sid) ?? null : null;
    },
  });
  // 统一写权限：deleteMemory / appendAudit / createProject 与 storageIpc.putMemory 共用同一判据。
  const authorize = (
    mutation: Parameters<typeof authorizeStorageMutation>[0]['mutation'],
    sessionId: unknown,
    channel: string,
    incoming?: unknown,
    existing?: unknown,
    project?: unknown,
    existingProject?: unknown,
  ) => {
    const ctx = requireSessionContext(sessionId, channel);
    const verdict = authorizeStorageMutation({ mutation, incoming, existing, project, existingProject, session: ctx });
    if (!verdict.ok) throw new Error(verdict.reason);
    return { ctx, verdict };
  };
  // P1-4：管理员普通数据读取留痕（IPC 数据面与 HTTP 同口径）。
  const recordAdminRead = async (
    ctx: TenantContext, method: string, count: number, target?: string,
  ): Promise<void> => {
    if (ctx.role !== 'admin') return;
    try {
      await storage.appendAudit({
        request_id: `req_admin_read_${ulid()}`,
        action: 'admin_read',
        form: 'desktop',
        enterprise_id: ctx.enterprise_id,
        team_id: ctx.team_id,
        user_id: ctx.user_id,
        ts: Date.now(),
        detail: { method, count, ...(target ? { target } : {}) },
      });
    } catch (e) {
      actionLog('ipc', 'admin-read-audit-failed', { method, error: String((e as Error)?.message ?? e) });
    }
  };
  handleIpc(IPC.storagePutMemory, async (_e, m, sessionId?: unknown) => {
    const r = await rw.putMemory(m, sessionId);
    // auto_export=all：桌面端任意写入后增量重投影（与 share_write 后触发同一条导出路径）
    try {
      const cfg = loadShareConfig(USER_DATA).config;
      if (cfg.enabled && cfg.auto_export === 'all') {
        setTimeout(() => {
          void exportShare({ root: USER_DATA, storage, config: cfg }, { mode: 'incremental' })
            .then((out) => {
              if (!out.ok) actionLog('kernel', 'share:auto-export-failed', { code: out.error?.code, message: out.error?.message }, { level: 'warn' });
            })
            .catch((e) => actionLog('kernel', 'share:auto-export-failed', { error: String((e as Error)?.message ?? e) }, { level: 'warn' }));
        }, 0).unref?.();
      }
    } catch {
      /* 自动导出失败不影响写入 */
    }
    // 批次48 A16：参数快照写入后立即刷新反代理记账（后续路由/审计用新值，无需重启）
    // T6：同挂点热刷 hybrid 开关（参数页保存即时生效，无需重启）
    const content = (m as { content?: unknown } | null)?.content;
    if (typeof content === 'string' && content.startsWith(PARAMS_PREF_PREFIX)) {
      await refreshProxyAccounting();
      await refreshHybridFlags();
    }
    return r;
  });
  handleIpc(IPC.storageGetMemory, async (_e, id, sessionId?: unknown) => {
    const row = await rw.getMemory(id, sessionId);
    const ctx = requireSessionContext(sessionId, IPC.storageGetMemory);
    await recordAdminRead(ctx, 'getMemory', row == null ? 0 : 1, typeof id === 'string' ? id : undefined);
    return row;
  });
  handleIpc(IPC.storageListMemories, async (_e, f, sessionId?: unknown) => {
    const rows = await rw.listMemories(f, sessionId);
    const ctx = requireSessionContext(sessionId, IPC.storageListMemories);
    await recordAdminRead(ctx, 'listMemories', rows.length);
    return rows;
  });
  handleIpc(IPC.storageDeleteMemory, async (_e, id, sessionId?: unknown) => {
    const { ctx } = authorize('deleteMemory', sessionId, IPC.storageDeleteMemory, undefined, undefined);
    const r = await storage.deleteMemory(id as string);
    // 硬删必须留审计：此前 IPC 删除无权限校验也无记录，成员可静默销毁任意记忆。
    try {
      await storage.appendAudit({
        request_id: `req_del_${ulid()}`,
        action: 'audit_delete',
        form: 'desktop',
        enterprise_id: ctx.enterprise_id,
        team_id: ctx.team_id,
        user_id: ctx.user_id,
        ts: Date.now(),
        detail: { op: 'delete_memory', mem_id: String(id) },
      });
    } catch (e) {
      actionLog('ipc', 'storage-delete-audit-failed', { mem_id: String(id), error: String((e as Error)?.message ?? e) });
    }
    // 批次41-C：硬删后同 id 的补炼队列条目即成幽灵，摘掉（热路径只删这一个，不触发全量对账）
    removeRefineQueueRow(id as string);
    return r;
  });
  handleIpc(IPC.storageAppendAudit, (_e, a, sessionId?: unknown) => {
    // 审计写权限统一：成员只允许普通内核动作，租户/user_id 强制取会话；
    // 管理/安全动作仍只允许 admin。修复 IPC 成员伪造 security_change 的缺口。
    const { verdict } = authorize('appendAudit', sessionId, IPC.storageAppendAudit, a);
    const stamped = verdict.record ?? a;
    validateAuditRecord(stamped);
    return storage.appendAudit(stamped as Parameters<typeof storage.appendAudit>[0]);
  });
  handleIpc(IPC.storageQueryAudit, async (_e, f, sessionId?: unknown) => {
    const rows = await rw.queryAudit(f, sessionId);
    const ctx = requireSessionContext(sessionId, IPC.storageQueryAudit);
    await recordAdminRead(ctx, 'queryAudit', rows.length);
    return rows;
  });
  handleIpc(IPC.storageCountAudit, async (_e, f, sessionId?: unknown) => {
    const n = await rw.countAudit(f, sessionId);
    const ctx = requireSessionContext(sessionId, IPC.storageCountAudit);
    await recordAdminRead(ctx, 'countAudit', n);
    return n;
  });
  // ── 批次81：列表页只读投影 / 审计聚合 / 记忆精简投影 ──
  // 目的：整本账本（audit 35.3MB / memories 53.1MB）不再每次跨进程搬，渲染层只拿投影/聚合。
  // 三通道与 queryAudit 同一会话闸门、同一租户可见性过滤；明细页仍走 storage:queryAudit 取全量。
  handleIpc(IPC.storageQueryAuditLite, async (_e, f, sessionId?: unknown) => {
    const rows = await rw.queryAuditLite(f, sessionId);
    const ctx = requireSessionContext(sessionId, IPC.storageQueryAuditLite);
    await recordAdminRead(ctx, 'queryAuditLite', rows.length);
    return rows;
  });
  handleIpc(IPC.storageAuditDigest, async (_e, o, sessionId?: unknown) => {
    const d = await rw.auditDigest(o, sessionId);
    const ctx = requireSessionContext(sessionId, IPC.storageAuditDigest);
    await recordAdminRead(ctx, 'auditDigest', d.total);
    return d;
  });
  handleIpc(IPC.storageListMemoriesLean, async (_e, f, mode?: unknown, sessionId?: unknown) => {
    const rows = await rw.listMemoriesLean(f, mode, sessionId);
    const ctx = requireSessionContext(sessionId, IPC.storageListMemoriesLean);
    await recordAdminRead(ctx, 'listMemoriesLean', rows.length);
    return rows;
  });
  // 2026-12-12：首页整页聚合 —— 主进程一次读全量账本并算好四卡/图谱/层级/最近入库，
  // 渲染层只收数字与最多 120 个图谱节点（不再为首页搬 9,209 行精简记忆）。
  handleIpc(IPC.storageHomeDigest, async (_e, o, sessionId?: unknown) => {
    const d = await rw.homeDigest(o, sessionId);
    const ctx = requireSessionContext(sessionId, IPC.storageHomeDigest);
    await recordAdminRead(ctx, 'homeDigest', d.facts.memories);
    return d;
  });
  // ── 批次46-D6 / 批次49 P1-9：项目注册表（多用户三池基础）──
  // 创建是全局注册表变更（可决定他人可见性），仅管理员；读按会话可见性过滤，避免成员枚举 user 私池。
  handleIpc(IPC.storageCreateProject, (_e, input, sessionId?: unknown) => {
    const { verdict } = authorize('createProject', sessionId, IPC.storageCreateProject, input);
    return storage.createProject((verdict.record ?? input) as Parameters<typeof storage.createProject>[0]);
  });
  handleIpc(IPC.storageGetProject, async (_e, id, sessionId?: unknown) => {
    const ctx = requireSessionContext(sessionId, IPC.storageGetProject);
    const p = await storage.getProject(id as string);
    const visible = p && projectVisibleToSession(p, ctx) ? p : null;
    await recordAdminRead(ctx, 'getProject', visible == null ? 0 : 1, typeof id === 'string' ? id : undefined);
    return visible;
  });
  handleIpc(IPC.storageListProjects, async (_e, f, sessionId?: unknown) => {
    const ctx = requireSessionContext(sessionId, IPC.storageListProjects);
    const rows = await storage.listProjects(f as Parameters<typeof storage.listProjects>[0]);
    const visible = rows.filter((p) => projectVisibleToSession(p, ctx));
    await recordAdminRead(ctx, 'listProjects', visible.length);
    return visible;
  });
  handleIpc(IPC.storageOpenMemoryFile, async (_e, memId: string, sessionId?: unknown) => {
    try {
      const ctx = requireSessionContext(sessionId, IPC.storageOpenMemoryFile);
      // 记忆 ID 仅允许安全字符（防路径穿越：memId 直接进导出文件名）
      if (typeof memId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(memId)) {
        return { ok: false, error: 'invalid memory id' };
      }
      const m = await storage.getMemory(memId);
      if (!m) return { ok: false, error: 'Memory not found (may have been deleted)' };
      // 导出等同于读取正文：必须与读通道同一套租户/用户边界，不能凭 memId 越权导出他人记忆。
      if (!memoryVisibleToSession(m, ctx)) return { ok: false, error: '无权导出该记忆' };
      const exportDir = classifiedDir(USER_DATA, 'memories-export');
      await mkdir(exportDir, { recursive: true });
      const filePath = join(exportDir, `${memId}.json`);
      await writeFile(filePath, JSON.stringify(m, null, 2), 'utf8');
      const err = await shell.openPath(filePath);
      if (err) return { ok: false, error: err };
      return { ok: true, path: filePath };
    } catch (e) {
      return { ok: false, error: String((e as Error)?.message ?? e) };
    }
  });
  // 账本位置（「记忆存储在哪」卡片）：真实路径 + 来源（全局数据根）
  // P1-9：本机绝对路径属环境信息，仅登录会话可读（不向匿名渲染层暴露数据根布局）。
  handleIpc(IPC.storageLocation, (_e, sessionId?: unknown) => {
    requireSessionContext(sessionId, IPC.storageLocation);
    return {
      path: DB_PATH,
      source: 'dataRoot',
    };
  });
  // 宿主真扫（discover 真实化）：主进程执行真实进程/配置探测，绝不返回伪造命中
  // P1-2：真扫一次最多返回 200 个真实进程名（本机信息面），纳入登录会话闸门
  handleIpc(IPC.hostScanRun, (_e, sessionId?: unknown) => {
    requireDataPlaneSession(sessionId, IPC.hostScanRun);
    return scanHost();
  });
  handleIpc(IPC.hostAgentDetectRun, (_e, sessionId?: unknown) => {
    requireDataPlaneSession(sessionId, IPC.hostAgentDetectRun);
    return detectLocalAgents();
  });
  // T1（数据使用门禁 · 按实际场景收缩）：读本机 Agent 配置属本机信息面 → 需登录会话
  // （admin/member 均放行，admin 强制打 admin_override 审计标）
  handleIpc(IPC.hostAgentDetectConfig, (_e, agentName, sessionId?: unknown) => {
    const gate = requireDataUse(sessionId, IPC.hostAgentDetectConfig);
    if (!gate.ok) return { ok: false, error: gate.error };
    return hostAgentConfig(agentName as string);
  });
  // 批次26-B P1-3：租户三元组由主进程按会话下发（真实源 = home server 会话），渲染层不再自报 mam.tenant.v1
  handleIpc(IPC.tenantGet, (_e, sessionId?: unknown) => {
    const gate = requireSession(sessionId, IPC.tenantGet);
    if (!gate.ok) return { ok: false, error: gate.error };
    return {
      ok: true,
      tenant: { user_id: gate.ctx.user_id, team_id: gate.ctx.team_id, enterprise_id: gate.ctx.enterprise_id },
    };
  });
  // ── T2（管理员与成员权限设计 §6.1）：机器级 tenant.json 三读一写 ─────────────
  // tenant:read：读机器级真源文件（与 tenant:get 的登录会话三元组是两套值，页面须各自标明，禁止合成一套）
  handleIpc(IPC.tenantRead, (_e, sessionId?: unknown) => {
    const gate = requireSession(sessionId, IPC.tenantRead);
    if (!gate.ok) return { ok: false, error: gate.error };
    try {
      return { ok: true, tenant: readTenantFile(USER_DATA) };
    } catch (e) {
      return { ok: false, error: String((e as Error)?.message ?? e) };
    }
  });
  // tenant:set：仅管理员 + 逐字口令 TENANT；入参只接受三元组（normalizeTenantTriple 过滤多余字段）；
  // 写前备份成功才允许写；审计 app:tenant-set 含新旧值 / 操作者 / request_id，不记任何密钥。重启后生效（tenantTriple 是启动期快照）。
  handleIpc(IPC.tenantSet, async (_e, next?: unknown, confirm?: unknown, requestId?: unknown, sessionId?: unknown) => {
    const gate = requireAdmin(sessionId, IPC.tenantSet);
    if (!gate.ok) return { ok: false, error: gate.error, code: gate.code };
    if (confirm !== 'TENANT') {
      actionLog('ipc', IPC.tenantSet, { denied: 'confirm_required' }, { level: 'warn' });
      return { ok: false, error: '二次确认未通过：需逐字输入 TENANT 才允许改写本机数据身份' };
    }
    try {
      const r = writeTenant(USER_DATA, next);
      actionLog('app', 'tenant-set', {
        old: r.prev, new: r.next, user: gate.ctx.user_id,
        request_id: typeof requestId === 'string' && requestId ? requestId : undefined,
        backup_file: r.backupFile, restart_required: true,
      });
      return { ok: true, prev: r.prev, next: r.next, backup_file: r.backupFile, restart_required: true };
    } catch (e) {
      return { ok: false, error: String((e as Error)?.message ?? e) };
    }
  });
  // tenant:normalize：仅管理员；按 45-A2 口径把存量账本 team_id/enterprise_id 归一到 tenant.json 规范值
  //（user_id 保留）。mismatched=0 零写盘；有差异必须先备份成功才动账本，绝不无备份改用户数据。
  handleIpc(IPC.tenantNormalize, async (_e, requestId?: unknown, sessionId?: unknown) => {
    const gate = requireAdmin(sessionId, IPC.tenantNormalize);
    if (!gate.ok) return { ok: false, error: gate.error, code: gate.code };
    const target = { team_id: tenantTriple.team_id, enterprise_id: tenantTriple.enterprise_id };
    try {
      const preview = await scanRowsForTenantNormalize(storage, target);
      if (preview.mismatched === 0) {
        actionLog('app', 'tenant-normalize-clean', { total: preview.total, target, user: gate.ctx.user_id });
        return { ok: true, total: preview.total, mismatched: 0, normalized: 0, backup_dir: null };
      }
      const dir = await backupBeforeKernelChange('tenant-normalize', 'ledger:tenant-backup');
      const now = Date.now();
      const report = await normalizeTenantFields({
        storage, target, admin_user_id: tenantTriple.user_id,
        request_id: typeof requestId === 'string' && requestId ? requestId : `req_tenant_norm_${now}`,
        now, backup_confirmed: true,
      });
      actionLog('app', 'tenant-normalize', {
        total: report.total, mismatched: report.mismatched, normalized: report.normalized,
        failed: report.failed, target, backup_dir: dir, user: gate.ctx.user_id,
      });
      return {
        ok: true, total: report.total, mismatched: report.mismatched, normalized: report.normalized,
        failed: report.failed, tombstones: report.tombstones, backup_dir: dir,
      };
    } catch (e) {
      return { ok: false, error: String((e as Error)?.message ?? e) };
    }
  });
  // ── OB（个人记忆账号绑定 UI 化）───────────────────────────────────────────
  // owner-bindings:read：登录即可读。绑定值本身非敏感（账号名 + 内核用户标识），且成员需要看到
  // 「自己绑没绑」才能理解个人记忆为什么 agent 召回不到。同时回报生效来源：env 覆盖优先于文件。
  handleIpc(IPC.ownerBindingsRead, (_e, sessionId?: unknown) => {
    const gate = requireSession(sessionId, IPC.ownerBindingsRead);
    if (!gate.ok) return { ok: false, error: gate.error };
    try {
      const bindings = loadOwnerBindings(USER_DATA);
      const envRaw = process.env.MAM_PERSONAL_OWNER_BINDINGS;
      const envOverride = typeof envRaw === 'string' && !!envRaw.trim();
      // env 接管时同时回传实际生效的 env 绑定：卡上必须显示「谁真的在生效」，
      // 不能只回文件空表让用户看到「暂无绑定」却不知道召回其实按 env 在走。
      let envBindings: { account: string; kernel_user_id: string }[] = [];
      if (envOverride) {
        try {
          envBindings = parsePersonalOwnerBindings(envRaw);
        } catch {
          envBindings = []; // env 值损坏：bootstrap 已有 bad 告警行，这里如实回空表
        }
      }
      return {
        ok: true,
        bindings,
        source: envOverride ? 'env' : 'file',
        kernel_user_id: tenantTriple.user_id,
        env_override: envOverride,
        env_bindings: envBindings,
      };
    } catch (e) {
      return { ok: false, error: String((e as Error)?.message ?? e) };
    }
  });
  // owner-bindings:set：仅管理员 + 逐字口令 BIND + 校验（重复账号/重复目标拒绝）+
  // 机器级归属校验（每条 kernel_user_id 必须等于本机 tenant.json 的 user_id，防绑到不存在的目标）+
  // 写前备份 + 审计 + 重启生效提示（绑定在 bootstrap 一次性加载进 personalOwnerBindings）。
  handleIpc(IPC.ownerBindingsSet, async (_e, next?: unknown, confirm?: unknown, requestId?: unknown, sessionId?: unknown) => {
    const gate = requireAdmin(sessionId, IPC.ownerBindingsSet);
    if (!gate.ok) return { ok: false, error: gate.error, code: gate.code };
    if (confirm !== 'BIND') {
      actionLog('ipc', IPC.ownerBindingsSet, { denied: 'confirm_required' }, { level: 'warn' });
      return { ok: false, error: '二次确认未通过：需逐字输入 BIND 才允许改写个人记忆账号绑定' };
    }
    try {
      const validated = normalizeOwnerBindingsInput(next);
      const bad = validated.find((b) => b.kernel_user_id !== tenantTriple.user_id);
      if (bad) {
        return { ok: false, error: `绑定目标「${bad.kernel_user_id}」不是本机内核用户标识（本机为 ${tenantTriple.user_id}）——绑到别的目标永远不会生效，已拒绝` };
      }
      const r = writeOwnerBindings(USER_DATA, validated);
      actionLog('app', 'owner-bindings-set', {
        old: r.prev, new: r.next, user: gate.ctx.user_id,
        request_id: typeof requestId === 'string' && requestId ? requestId : undefined,
        backup_file: r.backupFile || undefined, restart_required: true,
      });
      return { ok: true, prev: r.prev, next: r.next, backup_file: r.backupFile || undefined, restart_required: true };
    } catch (e) {
      return { ok: false, error: String((e as Error)?.message ?? e) };
    }
  });
}
