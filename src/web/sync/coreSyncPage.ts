// 同步与裁决页（批次42-C / 批次64）数据逻辑：内核 agent.sync 真跑 + §9.7 裁决队列经 HostSyncHub 代理。
// 页面数据真相 = 内核引擎 + 主进程 PgSyncHub；空队列 → 诚实空态，绝不伪造冲突。
// 批次64：错误态不再回落 0；墓碑单独计数；sync_fail 只表示「平局入队」；resolve 返回明确状态。
import { getKernel, getKernelStorage, getTenant, type KernelOverrides } from '../kernel.ts';
import { HostSyncHub } from '../shared/syncHub.ts';
import { reconcile as reconcileEngine } from '../../core/memagent/sync.ts';
import type { MemAgent, Memory, SyncReport } from '../../core/memagent/types.ts';
import type { AnySyncHub } from '../../core/memagent/sync.ts';
import type {
  ResolveResult, ResolveWinner, SyncAudit, SyncConflict,
} from '../../core/memagent/sync.ts';
import { isInternalPrefRow } from '../../core/memagent/paramsSnapshot.ts';

/** 页面依赖的中枢最小面（结构化）：内存 SyncHub（同步返回）/ HostSyncHub 代理（异步）双兼容 */
export interface SyncPageHub {
  listConflicts(team_id?: string): Promise<SyncConflict[]> | SyncConflict[];
  resolve(conflict_id: string, winner: ResolveWinner): Promise<ResolveResult> | ResolveResult;
  reconcile(scope: { team_id: string }):
    Promise<{ items: Memory[]; losers: Memory[]; missing_local: string[] }> | { items: Memory[]; losers: Memory[]; missing_local: string[] };
  /** 游标与通道状态读取（PgSyncHub / HostSyncHub 均有真实实现） */
  getCursor?(): Promise<number> | number;
  auditCount?(): Promise<number> | number;
  auditsFrom?(start: number, team_id?: string): Promise<SyncAudit[]> | SyncAudit[];
  auditsTail?(limit: number, team_id?: string): Promise<SyncAudit[]> | SyncAudit[];
  /** P2：节点真实状态与已处理冲突历史；旧中枢/测试替身可缺省 */
  info?(): Promise<SyncNodeInfoView> | SyncNodeInfoView;
  listResolved?(team_id?: string, limit?: number): Promise<SyncConflict[]> | SyncConflict[];
  rebuildMirror?(team_id: string): Promise<{ memories: number; losers: number; conflicts: number; seen: number }>;
}

export interface SyncPageCtx {
  agent?: Pick<MemAgent, 'sync'>;
  hub?: SyncPageHub;
  team_id?: string;
  overrides?: KernelOverrides;
}

function getCtx(overrides: SyncPageCtx = {}): Required<Omit<SyncPageCtx, 'overrides'>> {
  return {
    agent: overrides.agent ?? getKernel(overrides.overrides),
    hub: overrides.hub ?? new HostSyncHub(),
    // 45-A1：kernel tenant 是规范三元组真值（桌面壳经 IPC 下发 / 浏览器缺省 u1/t1/e1）
    team_id: overrides.team_id ?? getTenant().team_id,
  };
}

function errOf(e: unknown, fallback: string): { code: string; error: string } {
  const o = e as { code?: string; message?: string };
  return {
    code: o?.code ?? fallback,
    error: String(o?.message ?? e).replace(/^\[[A-Z0-9_]+\]\s*/, ''),
  };
}

/** 一次完整同步 = push（上行）+ pull（下行），返回真实报告（绝不伪造数字） */
export async function runSync(ctx: SyncPageCtx = {}): Promise<SyncRunView> {
  const { agent, team_id } = getCtx(ctx);
  const started_at = Date.now();
  let up: SyncReport | null = null;
  let phase: 'push' | 'pull' = 'push';
  try {
    // project_id 在内核 sync() 中仅用于审计归因，不参与同步过滤（引擎按 team_id 隔离）；
    // 全库同步语义用 '*'，与引擎口径一致（syncUp/syncDown 不看 project_id）。
    up = await agent.sync({ direction: 'push', project_id: '*' });
    phase = 'pull';
    const down: SyncReport = await agent.sync({ direction: 'pull', project_id: '*' });
    return {
      ok: true,
      pushed: up.pushed, pulled: down.pulled, conflicts: up.conflicts,
      dedup: up.dedup ?? null, behind: up.behind ?? null, lww: up.lww ?? null,
      l0_skipped: up.l0_skipped ?? null, cursor: down.cursor ?? null, team_id,
      started_at, duration_ms: Date.now() - started_at,
    };
  } catch (e) {
    const x = errOf(e, 'E_SYNC_FAILED');
    return {
      ok: false,
      // 上行未返回时不能拿 0 冒充「处理了 0 条」；下行未跑/未返回同理
      pushed: phase === 'push' ? null : (up?.pushed ?? null),
      pulled: null,
      conflicts: up?.conflicts ?? null,
      dedup: up?.dedup ?? null,
      behind: up?.behind ?? null,
      lww: up?.lww ?? null,
      l0_skipped: up?.l0_skipped ?? null,
      team_id,
      phase,
      started_at, duration_ms: Date.now() - started_at,
      code: x.code,
      error: x.error,
    };
  }
}

export interface SyncRunView {
  ok: boolean;
  pushed: number | null;
  pulled: number | null;
  conflicts: number | null;
  dedup?: number | null;
  behind?: number | null;
  lww?: number | null;
  l0_skipped?: number | null;
  cursor?: number | null;
  team_id: string;
  /** 失败发生的阶段：push=上行未完成 / pull=上行已完成但下行失败 */
  phase?: 'push' | 'pull';
  /** 内核/主进程错误码（如实展示，不吞） */
  code?: string;
  error?: string;
  started_at?: number;
  duration_ms?: number;
}

/** 仅对账：中枢全量比对 + 本端补缺（不覆盖、不推回、不删行） */
export interface ReconcileRunView {
  ok: boolean;
  backfilled: number | null;
  integrity_issues: string[] | null;
  duration_ms: number;
  error?: string;
  code?: string;
}

export async function runReconcile(ctx: SyncPageCtx = {}): Promise<ReconcileRunView> {
  const { hub, team_id } = getCtx(ctx);
  const started = Date.now();
  try {
    const tenant = getTenant();
    const storage = getKernelStorage();
    const r = await reconcileEngine(hub as unknown as AnySyncHub, storage, { team_id, user_id: tenant.user_id });
    return {
      ok: true,
      backfilled: r.backfilled,
      integrity_issues: r.integrity_issues,
      duration_ms: Date.now() - started,
    };
  } catch (e) {
    const x = errOf(e, 'E_SYNC_RECONCILE');
    return {
      ok: false, backfilled: null, integrity_issues: null,
      duration_ms: Date.now() - started, code: x.code, error: x.error,
    };
  }
}

/** §9.7 裁决队列（pending）：中枢侧真实状态 */
export async function listSyncConflicts(ctx: SyncPageCtx = {}): Promise<SyncConflict[]> {
  const { hub, team_id } = getCtx(ctx);
  return hub.listConflicts(team_id);
}

/** 人工裁决：主进程 requireAdmin 门禁 + 中枢 resolve 落 conflict_resolve 审计；失败如实上抛 */
export async function resolveConflict(
  conflict_id: string, winner: ResolveWinner, ctx: SyncPageCtx = {},
): Promise<ResolveResult> {
  const { hub } = getCtx(ctx);
  const r = await hub.resolve(conflict_id, winner);
  if (r.status !== 'resolved') {
    const reason = r.status === 'already_resolved' ? '该冲突已被处理，请刷新队列' : '冲突不存在或已失效，请刷新队列';
    throw Object.assign(new Error(reason), { code: 'E_SYNC_STATE' });
  }
  return r;
}

/** 中枢对账视图（§3.4 镜像全景）：活行/墓碑分开，失败时全部留 null（页面显示「未取数」） */
export async function hubOverview(ctx: SyncPageCtx = {}): Promise<HubOverviewView> {
  const { hub, team_id } = getCtx(ctx);
  let local_memories: number | null = null;
  let local_tombstones: number | null = null;
  let local_pending: number | null = null;
  let local_audits: number | null = null;
  try {
    const storage = getKernelStorage();
    const all = await storage.listMemories({ include_deleted: true });
    const rows = all.filter((m) => !isInternalPrefRow(m));
    local_memories = rows.filter((m) => !m.deleted).length;
    local_tombstones = rows.filter((m) => m.deleted).length;
    local_pending = rows.filter((m) => m.pending_sync).length;
    local_audits = (await storage.queryAudit({})).length;
  } catch {
    local_memories = null;
    local_tombstones = null;
    local_pending = null;
    local_audits = null;
  }
  try {
    const r = await hub.reconcile({ team_id });
    const live = r.items.filter((m) => !m.deleted).length;
    return {
      ok: true,
      mirror_rows: r.items.length,
      mirror_live: live,
      mirror_tombstones: r.items.length - live,
      losers: r.losers.length,
      integrity_issues: r.missing_local,
      local_memories,
      local_tombstones,
      local_pending,
      local_audits,
      team_id,
    };
  } catch (e) {
    const x = errOf(e, 'E_SYNC_HUB_UNREACHABLE');
    return {
      ok: false,
      mirror_rows: null, mirror_live: null, mirror_tombstones: null,
      losers: null, integrity_issues: null,
      local_memories, local_tombstones, local_pending, local_audits,
      team_id, code: x.code, error: x.error,
    };
  }
}

export interface HubOverviewView {
  ok: boolean;
  /** 镜像记忆行总数（含墓碑；null = 未取数） */
  mirror_rows: number | null;
  /** 镜像活行（不含墓碑；与 local_memories 同口径） */
  mirror_live: number | null;
  /** 镜像删除墓碑 */
  mirror_tombstones: number | null;
  losers: number | null;
  integrity_issues: string[] | null;
  /** 本端内核账本活行（null = 存储不可读） */
  local_memories?: number | null;
  local_tombstones?: number | null;
  /** 本端待回传行数 */
  local_pending?: number | null;
  local_audits?: number | null;
  team_id: string;
  error?: string;
  code?: string;
}

/** 通道与游标（真实中枢状态）：游标、审计游标、上行/下行/对账/裁决最近动作；绝不出现演示节点 */
export interface SyncChannelRow {
  channel: string;
  direction: '双向' | '上行' | '下行' | '人工' | '未接线';
  cursor: number | string | null;
  /** 滞后条数（null = 未取数 / 不可计算） */
  lag: number | null;
  last_at: number | null;
  last_action: string | null;
  status: 'ok' | 'warn' | 'fail' | 'idle' | 'info';
  detail: string;
}

export interface SyncNodeInfoView {
  backend: 'pglite' | 'postgres';
  endpoint: string;
  version: string | null;
  database: string | null;
  latency_ms: number | null;
  connections: { active: number; max: number } | null;
  checked_at: number;
  multi_tenant: boolean;
}

export interface SyncChannelsView {
  ok: boolean;
  node: {
    name: string;
    status: 'ok' | 'fail';
    detail: string;
    info?: SyncNodeInfoView | null;
  };
  cursor: number | null;
  audit_count: number | null;
  pending_conflicts: number | null;
  last_sync_at: number | null;
  last_success_at: number | null;
  last_success_duration_ms: number | null;
  last_up_count: number | null;
  last_down_count: number | null;
  /** 最近同步事件（真实 hub 审计，最多 6 条，时间正序） */
  recent: SyncRecentRow[];
  channels: SyncChannelRow[];
  error?: string;
  code?: string;
}

const ACTION_LABEL: Record<string, string> = {
  sync_up: '上行',
  sync_down: '下行',
  sync_reconcile: '对账',
  conflict_resolve: '人工裁决',
  sync_fail: '平局入队',
};

function latest(list: SyncAudit[], action: SyncAudit['action']): SyncAudit | undefined {
  for (let i = list.length - 1; i >= 0; i--) if (list[i].action === action) return list[i];
  return undefined;
}

function latestTs(...items: Array<SyncAudit | undefined>): number | null {
  const ts = items.filter(Boolean).map((a) => a!.ts);
  return ts.length ? Math.max(...ts) : null;
}

export interface SyncRecentRow {
  action: SyncAudit['action'];
  label: string;
  ts: number;
  count: number | null;
  status: 'ok' | 'warn' | 'info';
}

function recentRows(audits: SyncAudit[]): SyncRecentRow[] {
  return audits
    .filter((a) => ['sync_up', 'sync_down', 'sync_reconcile', 'conflict_resolve', 'sync_fail'].includes(a.action))
    .slice(-6)
    .map((a) => {
      const queued = a.action === 'sync_fail' && String(a.detail?.reason ?? '') === 'concurrent_unresolvable';
      return {
        action: a.action,
        label: ACTION_LABEL[a.action] ?? a.action,
        ts: a.ts,
        count: Array.isArray(a.mem_ids) ? a.mem_ids.length : null,
        status: a.action === 'sync_fail' && !queued ? 'warn' : queued ? 'warn' : 'ok',
      } as SyncRecentRow;
    });
}

/** 读真实中枢：PgSyncHub 游标/审计/节点信息；不可达如实返回错误码（浏览器降级 E_NOT_IMPLEMENTED） */
export async function syncChannels(ctx: SyncPageCtx = {}): Promise<SyncChannelsView> {
  const { hub, team_id } = getCtx(ctx);
  const nodeBase = { name: '本机同步中枢（PgSyncHub）', status: 'ok' as const, detail: '' };
  try {
    const cursor = hub.getCursor ? Number(await hub.getCursor()) : null;
    const count = hub.auditCount ? Number(await hub.auditCount()) : null;
    const info = hub.info ? await Promise.resolve(hub.info()).catch(() => null) : null;
    const audits = hub.auditsTail
      ? await hub.auditsTail(200, team_id)
      : hub.auditsFrom ? await hub.auditsFrom(0, team_id) : [];
    let pending: number | null = null;
    try { pending = (await hub.listConflicts(team_id)).length; } catch { pending = null; }

    const lastUp = latest(audits, 'sync_up');
    const lastDown = latest(audits, 'sync_down');
    const lastResolve = latest(audits, 'conflict_resolve');
    const lastFail = latest(audits, 'sync_fail');
    const lastFailQueued = lastFail && String(lastFail.detail?.reason ?? '') === 'concurrent_unresolvable' ? lastFail : undefined;
    const lastFailReal = lastFail && lastFail !== lastFailQueued ? lastFail : undefined;

    const lastSyncAt = latestTs(lastUp, lastDown);
    const lastSuccessAt = lastDown?.ts ?? null;
    const lastUpBeforeDown = lastDown ? [...audits].reverse().find((a) => a.action === 'sync_up' && a.ts <= lastDown.ts) : undefined;
    const duration = lastDown && lastUpBeforeDown ? Math.max(0, lastDown.ts - lastUpBeforeDown.ts) : null;
    const downCursor = Number(lastDown?.detail?.cursor);
    const downLag = Number.isFinite(downCursor) && cursor !== null ? Math.max(0, cursor - downCursor) : null;

    let pendingLocal: number | null = null;
    try {
      const all = await getKernelStorage().listMemories({ include_deleted: true });
      pendingLocal = all.filter((m) => !isInternalPrefRow(m) && m.pending_sync).length;
    } catch { pendingLocal = null; }

    const memoryLag = pendingLocal === null && downLag === null ? null : Math.max(pendingLocal ?? 0, downLag ?? 0);
    const memoryStatus: SyncChannelRow['status'] =
      lastFailReal ? 'fail' : memoryLag && memoryLag > 0 ? 'warn' : (lastUp || lastDown) ? 'ok' : 'idle';
    const memoryDetail = lastFailReal
      ? `最近失败：${String(lastFailReal.detail?.reason ?? '原因未记录')}`
      : `${pendingLocal === null ? '待回传未取数' : `待回传 ${pendingLocal}`} · ${downLag === null ? '下行滞后未取数' : `下行落后 ${downLag}`}`;

    const lastAny = audits.length ? audits[audits.length - 1] : undefined;
    const channels: SyncChannelRow[] = [
      {
        channel: '团队记忆',
        direction: '双向',
        cursor,
        lag: memoryLag,
        last_at: lastSyncAt,
        last_action: lastUp || lastDown ? (lastSyncAt === lastUp?.ts ? ACTION_LABEL.sync_up : ACTION_LABEL.sync_down) : null,
        status: memoryStatus,
        detail: memoryDetail,
      },
      {
        channel: '同步审计',
        direction: '上行',
        cursor: count,
        lag: count === null ? null : 0,
        last_at: lastAny?.ts ?? null,
        last_action: lastAny ? (ACTION_LABEL[lastAny.action] ?? lastAny.action) : null,
        status: count === null ? 'fail' : 'ok',
        detail: count === null ? '审计游标不可读' : '随同步事务写入',
      },
      {
        channel: '冲突裁决',
        direction: '人工',
        cursor: pending,
        lag: pending,
        last_at: lastResolve?.ts ?? lastFailQueued?.ts ?? null,
        last_action: lastResolve ? ACTION_LABEL.conflict_resolve : lastFailQueued ? ACTION_LABEL.sync_fail : null,
        status: pending === null ? 'fail' : pending > 0 ? 'warn' : 'ok',
        detail: pending === null
          ? '队列不可读'
          : pending > 0
            ? `${pending} 条待裁决`
            : lastFailQueued
              ? '平局已入队并处理'
              : '无待裁决',
      },
    ];

    const nodeDetail = info
      ? `${info.backend === 'postgres' ? 'Postgres' : '进程内 pglite'}${info.latency_ms !== null ? ` · ${info.latency_ms}ms` : ''}`
      : '直读本机中枢';
    return {
      ok: true,
      node: { ...nodeBase, detail: nodeDetail, info },
      cursor, audit_count: count, pending_conflicts: pending,
      last_sync_at: lastSyncAt,
      last_success_at: lastSuccessAt,
      last_success_duration_ms: duration,
      last_up_count: lastUp?.mem_ids.length ?? null,
      last_down_count: lastDown?.mem_ids.length ?? null,
      recent: recentRows(audits),
      channels,
    };
  } catch (e) {
    const x = errOf(e, 'E_SYNC_HUB_UNREACHABLE');
    const detail = x.error;
    return {
      ok: false,
      node: { ...nodeBase, status: 'fail', detail, info: null },
      cursor: null,
      audit_count: null,
      pending_conflicts: null,
      last_sync_at: null,
      last_success_at: null,
      last_success_duration_ms: null,
      last_up_count: null,
      last_down_count: null,
      recent: [],
      channels: [
        { channel: '团队记忆', direction: '双向', cursor: null, lag: null, last_at: null, last_action: null, status: 'fail', detail },
        { channel: '同步审计', direction: '上行', cursor: null, lag: null, last_at: null, last_action: null, status: 'fail', detail },
        { channel: '冲突裁决', direction: '人工', cursor: null, lag: null, last_at: null, last_action: null, status: 'fail', detail },
      ],
      error: detail,
      code: x.code,
    };
  }
}

/** P2：已处理冲突历史（真实中枢记录） */
export interface ResolvedConflictView {
  conflict_id: string;
  mem_id: string;
  winner: ResolveWinner | null;
  resolved_at: number | null;
  resolved_by: string | null;
  local_content: string;
  remote_content: string;
}

export interface ResolvedListView {
  ok: boolean;
  items: ResolvedConflictView[];
  error?: string;
  code?: string;
}

export async function listResolvedConflicts(ctx: SyncPageCtx = {}, limit = 20): Promise<ResolvedListView> {
  const { hub, team_id } = getCtx(ctx);
  if (!hub.listResolved) {
    return { ok: false, items: [], error: '当前中枢未提供已处理记录接口' };
  }
  try {
    const rows = await hub.listResolved(team_id, limit);
    return {
      ok: true,
      items: rows.map((c) => ({
        conflict_id: c.conflict_id,
        mem_id: c.mem_id,
        winner: c.resolution?.winner ?? null,
        resolved_at: c.resolved_at ?? c.resolution?.at ?? null,
        resolved_by: c.resolved_by ?? c.resolution?.by ?? null,
        local_content: c.local?.content ?? '',
        remote_content: c.remote?.content ?? '',
      })),
    };
  } catch (e) {
    const x = errOf(e, 'E_SYNC_HUB_UNREACHABLE');
    return { ok: false, items: [], code: x.code, error: x.error };
  }
}

/** P2：重建镜像（危险动作，主进程 requireAdmin + 页面二次确认） */
export interface RebuildResultView {
  ok: boolean;
  deleted?: { memories: number; losers: number; conflicts: number; seen: number };
  error?: string;
  code?: string;
}

export async function rebuildMirror(ctx: SyncPageCtx = {}): Promise<RebuildResultView> {
  const { hub, team_id } = getCtx(ctx);
  if (!hub.rebuildMirror) return { ok: false, error: '当前中枢未提供重建镜像接口' };
  try {
    const deleted = await hub.rebuildMirror(team_id);
    return { ok: true, deleted };
  } catch (e) {
    const x = errOf(e, 'E_SYNC_HUB_UNREACHABLE');
    return { ok: false, code: x.code, error: x.error };
  }
}