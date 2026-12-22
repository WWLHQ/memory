// 统一周期调度（批次48 A23.2）：单 tick 驱动 cron 任务（decay / verdict_reminder / self_growth / archive / sleep）。
// （批次163 QUAL-07 第四批：从 main.ts bootstrap 抽出；调度语义、审计字段、日志文案与之前逐字一致）
//
// 旧实现（批次4 起）：setTimeout(10min) + setInterval(6h) 只跑 runForgettingCycle，
// 该周期把「层迁移 + 到龄归档 + 合并摘要 + 每周冷压缩」塞在同一轮里。
// 新实现：同一批内核函数按 cron 拆成任务，由**一个** 60s tick 统一评估到期；不存在两套调度器并跑。
//
// 等价迁移（逐项说清）：
//   · decay   ← 旧周期的「层迁移 + 合并摘要 + 每周冷压缩」。现在每日 02:00 执行（13.3 口径，
//     旧的 6h 频率按调度规格收口；weeklyCompress 仍按 7 天窗口判定，不受频率变化影响）。
//   · archive ← 旧周期里的 autoArchiveDays 段。现在每月 1 日 04:00 单独执行；decay 不再传
//     autoArchiveDays → 同一 tick 内绝不会两处归档（无双跑）。
//   · 漏跑补跑：到期判定 = 「上次真实 schedule_run 记录的 next_due_at」。应用关闭期间错过的
//     时间点在启动后首个 tick 立即补跑一次；补跑写完新的 next_due_at 后不会在同一周期重复。
//   · 开关：growth:v1 快照的 schedule 四项（decay 恒开 R5）。用户停用某项 → 到期只推进内存中
//     的下次到期，不写运行审计；页面据「无 schedule_run 记录」显示未运行，不伪造已执行。
//   · MAM_FORGETTING_DISABLED=1 仍只停 decay/archive/sleep（旧语义）；MAM_SCHEDULE_DISABLED=1 停整个 tick。
//   · 每条真实执行（含 skipped/error）都写 action='schedule_run' 审计，detail 含
//     task / host / expr / tz_offset_min / trigger / started_at / duration_ms / status / result / next_due_at。
import { classifiedPath } from '../shared/dataLayout.ts';
import { archiveAgedMemories, runForgettingCycle } from '../core/memagent/forgetting.ts';
import { refreshUtilityProjection } from '../core/memagent/echoUtility.ts';
import { runSleepCycle } from '../core/memagent/sleepCycle.ts';
import { forgettingPrefsFromSnapshot, growthConfigFromLedger } from '../core/memagent/paramsSnapshot.ts';
import { SCHEDULE_TASKS, resolveScheduleExpr, type ScheduleKey, type ScheduleTaskSpec } from '../shared/growthConfig.ts';
import { advanceNextDue, planNextDue } from '../shared/growthSchedule.ts';
import { ulid } from '../core/memagent/ulid.ts';
import { regressionRequestId, runGrowthRegression } from '../core/memagent/regression.ts';
import { runDedupRollbackCheck, runEvolutionRound, runRollbackCheck } from '../core/memagent/evolution/loop.ts';
import type { SqliteStorage } from '../core/memagent/sqliteStorage.ts';
import type { JsVectorBackend } from '../core/memagent/vector.ts';
import type { PgSyncHub } from '../core/memagent/pgSyncHub.ts';
import type { TenantTriple } from '../shared/tenantDefaults.ts';
import type { actionLog as actionLogFn } from './actionLog.ts';

export const SCHEDULE_HOST = 'electron-main';

export type ScheduleTaskOutcome = {
  status: 'ok' | 'skipped' | 'error';
  result?: Record<string, unknown>;
  error?: string;
};

export interface ScheduleServiceDeps {
  storage: SqliteStorage;
  vector: JsVectorBackend;
  tenantTriple: TenantTriple;
  /** 运行期读取：syncHub 到启动中段才赋值，不能用值快照 */
  getSyncHub: () => PgSyncHub | null;
  userData: string;
  mlog: (step: string, detail?: unknown) => void | Promise<void>;
  actionLog: typeof actionLogFn;
  /** 会话结束钩子的自动反思扫描（定义在 bootstrap 中段） */
  runAutoReflectSweep: () => Promise<Record<string, unknown>>;
  /** 仅测试注入：替换单个任务执行器，验证调度器编排本身 */
  runnerOverrides?: Partial<Record<ScheduleKey, () => Promise<ScheduleTaskOutcome>>>;
  /** 缺省 process.env；测试可传独立环境，不污染全局 */
  env?: NodeJS.ProcessEnv;
}

export interface ScheduleService {
  /** 启动定时器与首次加载（语义同原 bootstrap 尾部接线）；幂等——重复调用不重复排定时器（R-04） */
  start(): void;
  /** R-04：停掉全部定时器并允许重新 start（应用 shutdown / 测试 teardown 调用） */
  stop(): void;
  /** 单轮 tick（why 只用于日志） */
  runTick(why: string): Promise<void>;
  /** 从审计恢复调度态（幂等） */
  ensureReady(): Promise<void>;
}

export function createScheduleService(deps: ScheduleServiceDeps): ScheduleService {
  const {
    storage, vector: collectorVector, tenantTriple, getSyncHub, userData,
    mlog, actionLog, runAutoReflectSweep,
  } = deps;
  const env = deps.env ?? process.env;
  const SCHEDULE_TICK_MS = Number(env.MAM_SCHEDULE_TICK_MS) || 60_000;
  const SCHEDULE_FIRST_DELAY_MS = Number(
    env.MAM_SCHEDULE_FIRST_DELAY_MS || env.MAM_FORGETTING_FIRST_DELAY_MS,
  ) || 60_000;
  // 固定时区偏移（分钟，东为正）。Asia/Shanghai = +480；不读系统时区/夏令时表，调度计算是纯函数。
  const SCHEDULE_TZ_OFFSET_MIN = -new Date().getTimezoneOffset();
  const SCHEDULE_DISABLED = env.MAM_SCHEDULE_DISABLED === '1';
  const FORGETTING_DISABLED = env.MAM_FORGETTING_DISABLED === '1';

  /** decay：层迁移 + 合并摘要 + 每周冷压缩（**不带 autoArchiveDays**，归档归 archive 任务） */
  const runDecayTask = async (): Promise<ScheduleTaskOutcome> => {
    const now = Date.now();
    const prefs = forgettingPrefsFromSnapshot(await storage.listMemories({}));
    // E2：utility 投影。shadow 只补快照（不改冷热），active 才把提示交给层迁移；
    // off 时整段不执行，冷却/迁移与改造前逐字一致。
    const echoProjection = growthConfigFromLedger(await storage.listMemories({})).echo.projection;
    const utility = echoProjection === 'active'
      ? (await refreshUtilityProjection(storage, { mode: 'active', now, force: true })).hints
      : undefined;
    const gcAudits = await storage.queryAudit({ action: 'gc' });
    const lastCompress = Math.max(
      0, ...gcAudits.filter((a) => a.detail?.weeklyCompress === true).map((a) => a.ts),
    );
    const weeklyCompress = now - lastCompress >= 7 * 24 * 3600_000;
    storage.beginBatch?.();
    try {
      const report = await runForgettingCycle(storage, now, {
        enabled: prefs.enabled, weeklyCompress, vector: collectorVector,
        halfLifeDays: prefs.halfLifeDays,
        exemptAll: prefs.exemptAll,
        ...(utility ? { utility } : {}),
      });
      void mlog('forgetting:cycle:done', { why: 'cron', prefs, weeklyCompress, ...report });
      actionLog('kernel', 'forgetting:cycle:done', { why: 'cron', prefs, weeklyCompress, ...report });
      const skipped = !prefs.enabled ? 'auto_policy_disabled'
        : prefs.exemptAll ? 'global_importance_locked' : null;
      return {
        status: skipped ? 'skipped' : 'ok',
        result: { ...report, weeklyCompress, skipped_reason: skipped, enabled: prefs.enabled },
      };
    } finally {
      storage.commitBatch();
    }
  };

  /** archive：只做到龄归档（与 decay 拆开，避免同一轮重复执行） */
  const runArchiveTask = async (): Promise<ScheduleTaskOutcome> => {
    const now = Date.now();
    const prefs = forgettingPrefsFromSnapshot(await storage.listMemories({}));
    if (prefs.exemptAll) return { status: 'skipped', result: { reason: 'global_importance_locked' } };
    if (typeof prefs.autoArchiveDays !== 'number' || prefs.autoArchiveDays <= 0) {
      return { status: 'skipped', result: { reason: 'retention_not_configured' } };
    }
    storage.beginBatch?.();
    try {
      const archived = await archiveAgedMemories(storage, now, { autoArchiveDays: prefs.autoArchiveDays });
      if (archived > 0) {
        await storage.appendAudit({
          request_id: `req_${ulid(now)}`, action: 'archive', form: 'desktop', project_id: 'P_SYSTEM',
          ts: now, detail: { archived, source: 'schedule', threshold_days: prefs.autoArchiveDays },
        });
      }
      return { status: 'ok', result: { archived, threshold_days: prefs.autoArchiveDays } };
    } finally {
      storage.commitBatch();
    }
  };

  /**
   * sleep：每日 03:00 睡眠闭环（ECHO-LOOP v2 · E5，specs/tasks/ECHO-LOOP-V2.md §7.1）。
   * 八步全部复用既有内核函数（不新增判定）：回执补偿 → utility 重算 → T1 合并/归档 →
   * 冲突候选 → 复活 → GC 演算 → 到期验证/回滚。三个总闸全 off 时整轮零写入、零审计。
   * 与 decay（02:00）错开：decay 先按年龄口径推进冷热，睡眠轮再按新状态收敛。
   */
  const runSleepTask = async (): Promise<ScheduleTaskOutcome> => {
    const now = Date.now();
    const echo = growthConfigFromLedger(await storage.listMemories({})).echo;
    storage.beginBatch?.();
    try {
      const report = await runSleepCycle(storage, {
        now,
        receiptMode: echo.receipt_mode,
        projection: echo.projection,
        lifecycle: echo.lifecycle_auto,
        approvalKeyFile: classifiedPath(userData, 'lifecycle-approval.key'),
        profileDerive: echo.profile_derive,
        force: true,
      });
      const failed = typeof report.error === 'string' && report.error.length > 0;
      void mlog('echo:sleep-cycle:done', { ...report });
      actionLog('kernel', 'echo:sleep-cycle:done', { ...report }, failed ? { level: 'error' } : undefined);
      return {
        status: failed ? 'error' : 'ok',
        result: { ...report } as unknown as Record<string, unknown>,
        ...(failed ? { error: report.error } : {}),
      };
    } finally {
      storage.commitBatch();
    }
  };

  /** verdict_reminder：真实查一次待裁决冲突数（中枢未装配 → 如实 skipped，不伪造提醒） */
  const runVerdictReminderTask = async (): Promise<ScheduleTaskOutcome> => {
    const syncHub = getSyncHub();
    if (!syncHub) return { status: 'skipped', result: { reason: 'sync_hub_unavailable' } };
    try {
      const conflicts = await syncHub.listConflicts(tenantTriple.team_id);
      return { status: 'ok', result: { team_id: tenantTriple.team_id, pending_conflicts: conflicts.length } };
    } catch (e) {
      return { status: 'error', error: String((e as Error)?.message ?? e) };
    }
  };

  /**
   * self_growth：跑真实回归（目标函数 = 写入期合并/不合并的 F1，门槛见 core/regression.ts）。
   * 三种结果都如实落账：insufficient_samples / weight_regression(not_adopted) / weight_tuned(adopted)，
   * schedule_run 的 status 同步区分「样本不足 / 未达门槛 / 已采纳」。
   */
  const runSelfGrowthTask = async (): Promise<ScheduleTaskOutcome> => {
    const now = Date.now();
    const result = await runGrowthRegression(storage, {
      now, requestId: regressionRequestId(now), form: 'desktop',
      enterpriseId: tenantTriple.enterprise_id, teamId: tenantTriple.team_id,
    });
    // M3：读取期进化轮（recall_weights / feedback_policy）+ 到期回诊回滚。
    // 与判重回归相互独立：进化轮抛错只放弃本轮，绝不改变写入期闭环的既有结论。
    let evolution: Record<string, unknown> | undefined;
    try {
      const round = await runEvolutionRound(storage, {
        now, requestId: `req_evo_${ulid(now)}`, form: 'desktop',
        enterpriseId: tenantTriple.enterprise_id, teamId: tenantTriple.team_id,
      });
      const rollback = await runRollbackCheck(storage, {
        now, requestId: `req_evorb_${ulid(now)}`, form: 'desktop',
        enterpriseId: tenantTriple.enterprise_id, teamId: tenantTriple.team_id,
      });
      // M5-4：判重族的回诊（同一套 due_at / max_drop 口径，指标换成测试集 F1）
      const dedupRollback = await runDedupRollbackCheck(storage, {
        now, requestId: `req_evodrb_${ulid(now)}`, form: 'desktop',
        enterpriseId: tenantTriple.enterprise_id, teamId: tenantTriple.team_id,
      });
      evolution = { round, rollback, dedupRollback };
    } catch (e) {
      evolution = { error: String(e) };
    }
    let autoReflect: Record<string, unknown> | undefined;
    try {
      autoReflect = await runAutoReflectSweep();
    } catch (e) {
      autoReflect = { error: String(e) };
    }
    if (result.status === 'insufficient_samples') {
      return {
        status: 'skipped',
        result: { reason: 'insufficient_samples', counts: result.counts, accumulating: true, evolution, auto_reflect: autoReflect },
      };
    }
    if (result.status === 'not_adopted') {
      return {
        status: 'skipped',
        result: {
          reason: result.reason, not_adopted: true, counts: result.counts,
          before_f1: result.before.test.f1, after_f1: result.after.test.f1, evolution, auto_reflect: autoReflect,
        },
      };
    }
    return {
      status: 'ok',
      result: {
        adopted: true, counts: result.counts,
        before_f1: result.before.test.f1, after_f1: result.after.test.f1, evolution, auto_reflect: autoReflect,
      },
    };
  };

  const defaultRunners: Record<ScheduleKey, () => Promise<ScheduleTaskOutcome>> = {
    decay: runDecayTask,
    verdict_reminder: runVerdictReminderTask,
    self_growth: runSelfGrowthTask,
    archive: runArchiveTask,
    sleep: runSleepTask,
  };
  const scheduleRunners: Record<ScheduleKey, () => Promise<ScheduleTaskOutcome>> = Object.assign(
    {}, defaultRunners, deps.runnerOverrides,
  );

  // 调度态只放内存：启动时从真实 schedule_run 审计恢复，运行后更新并落审计。
  /** 某任务的下次到期（毫秒）；无记录 = 立即到期（首跑/补跑） */
  const nextDueByTask = new Map<ScheduleKey, number>();
  const lastRunByTask = new Map<ScheduleKey, number>();
  let scheduleReady: Promise<void> | null = null;
  let tickBusy = false;

  const bootstrapScheduleState = async (): Promise<void> => {
    // M0：先取当前调度表达式（读失败 → null，resolveScheduleExpr 会回退各任务默认）。
    // 单独 try 是刻意的：配置读不到不应该让「从审计恢复调度态」也一起失败。
    let exprs: Awaited<ReturnType<typeof growthConfigFromLedger>>['schedule_exprs'] | null = null;
    try {
      exprs = growthConfigFromLedger(await storage.listMemories({})).schedule_exprs;
    } catch (e) {
      void mlog('schedule:bootstrap-config-error', { error: String((e as Error)?.message ?? e) });
    }
    try {
      const rows = await storage.queryAudit({ action: 'schedule_run' });
      for (const row of rows) {
        const d = row.detail as { task?: unknown; expr?: unknown; next_due_at?: unknown };
        if (typeof d?.task !== 'string') continue;
        const task = SCHEDULE_TASKS.find((t) => t.key === d.task);
        if (!task) continue;
        if (row.ts <= (lastRunByTask.get(task.key) ?? 0)) continue;
        lastRunByTask.set(task.key, row.ts);
        // M0：表达式以**当前配置**为准；历史审计里的 expr 只用来判断它的 next_due 是否还可信。
        // 不一致 → 旧 next_due 作废，按新表达式重算（否则重启后「改了频率却不生效」）。
        nextDueByTask.set(task.key, planNextDue({
          key: task.key,
          expr: resolveScheduleExpr(task.key, exprs),
          audit_expr: typeof d.expr === 'string' ? d.expr : null,
          audit_next_due: typeof d.next_due_at === 'number' && Number.isFinite(d.next_due_at)
            ? d.next_due_at : null,
          last_run_ts: row.ts,
          tz_offset_min: SCHEDULE_TZ_OFFSET_MIN,
        }));
      }
    } catch (e) {
      void mlog('schedule:bootstrap-error', { error: String((e as Error)?.message ?? e) });
    }
    const now = Date.now();
    for (const t of SCHEDULE_TASKS) if (!nextDueByTask.has(t.key)) nextDueByTask.set(t.key, now);
  };
  const ensureScheduleReady = (): Promise<void> => (scheduleReady ??= bootstrapScheduleState());

  const runScheduledTask = async (
    task: ScheduleTaskSpec, trigger: 'first' | 'cron' | 'catch_up', expr: string,
  ): Promise<void> => {
    const startedAt = Date.now();
    let outcome: ScheduleTaskOutcome;
    try {
      outcome = await scheduleRunners[task.key]();
    } catch (e) {
      outcome = { status: 'error', error: String((e as Error)?.message ?? e) };
    }
    const finishedAt = Date.now();
    // M0：推进用**本次实际执行的表达式**（= 当前配置），不是 SCHEDULE_TASKS 里的静态值
    const next = advanceNextDue(expr, finishedAt, SCHEDULE_TZ_OFFSET_MIN);
    lastRunByTask.set(task.key, finishedAt);
    nextDueByTask.set(task.key, next);
    const detail = {
      task: task.key, host: SCHEDULE_HOST, expr, tz_offset_min: SCHEDULE_TZ_OFFSET_MIN,
      trigger, started_at: startedAt, duration_ms: finishedAt - startedAt,
      status: outcome.status, result: outcome.result ?? {}, error: outcome.error ?? null,
      next_due_at: next,
    };
    try {
      await storage.appendAudit({
        request_id: `req_${ulid(finishedAt)}`, action: 'schedule_run', form: 'desktop',
        project_id: 'P_SYSTEM', ts: finishedAt, detail,
      });
    } catch (e) {
      // 审计写盘失败：内存态仍前进（避免每分钟重跑），但必须留痕，页面会继续显示旧记录
      void mlog('schedule:audit-error', { task: task.key, error: String((e as Error)?.message ?? e) });
      actionLog('kernel', 'schedule:audit-error', { task: task.key, error: String((e as Error)?.message ?? e) }, { level: 'error' });
    }
    void mlog('schedule:run', detail);
    actionLog('kernel', 'schedule:run', detail, outcome.status === 'error' ? { level: 'error' } : undefined);
  };

  const runScheduleTick = async (why: string): Promise<void> => {
    if (tickBusy) {
      void mlog('schedule:tick-skip', { why, reason: 'busy' });
      return;
    }
    tickBusy = true;
    try {
      await ensureScheduleReady();
      const now = Date.now();
      const due = SCHEDULE_TASKS.filter((t) => (nextDueByTask.get(t.key) ?? now) <= now);
      if (due.length === 0) return;
      // 只有真有到期任务时才读一次 growth:v1 快照（避免每 60s 全库扫描）
      const cfg = growthConfigFromLedger(await storage.listMemories({}));
      for (const task of due) {
        // M0：每个任务的实际表达式只在这里解析一次（配置 → 脏值/缺字段回退该任务默认）
        const expr = resolveScheduleExpr(task.key, cfg.schedule_exprs);
        // 旧环境变量语义：只停遗忘相关三项（decay/archive/sleep）；其余任务照常
        if (FORGETTING_DISABLED && (task.key === 'decay' || task.key === 'archive' || task.key === 'sleep')) {
          nextDueByTask.set(task.key, advanceNextDue(expr, now, SCHEDULE_TZ_OFFSET_MIN));
          continue;
        }
        // 用户停用（decay 恒开）：只推进下次到期，不写运行审计（页面显示「未运行」而非伪造）
        if (task.key !== 'decay' && !cfg.schedule[task.key]) {
          nextDueByTask.set(task.key, advanceNextDue(expr, now, SCHEDULE_TZ_OFFSET_MIN));
          void mlog('schedule:task-disabled', { task: task.key, next_due_at: nextDueByTask.get(task.key) });
          continue;
        }
        const scheduledAt = nextDueByTask.get(task.key) ?? now;
        const hasRun = lastRunByTask.has(task.key);
        const trigger: 'first' | 'cron' | 'catch_up' = !hasRun ? 'first'
          : (now - scheduledAt >= 10 * 60_000 ? 'catch_up' : 'cron');
        await runScheduledTask(task, trigger, expr);
      }
    } catch (e) {
      const err = String((e as Error)?.message ?? e);
      void mlog('schedule:tick-error', { why, error: err });
      actionLog('kernel', 'schedule:tick-error', { why, error: err }, { level: 'error' });
    } finally {
      tickBusy = false;
    }
  };

  // R-04：生命周期句柄——start 幂等（重复调用只记日志不重复排定时器），stop 清理全部句柄
  let firstTimer: ReturnType<typeof setTimeout> | null = null;
  let intervalTimer: ReturnType<typeof setInterval> | null = null;
  let started = false;

  const start = (): void => {
    if (started) {
      void mlog('schedule:start-duplicate', { note: 'start 已调用过，本次忽略（R-04 幂等保护）' });
      return;
    }
    started = true;
    if (SCHEDULE_DISABLED) {
      void mlog('schedule:scheduler-disabled', { reason: 'MAM_SCHEDULE_DISABLED=1' });
    } else {
      void ensureScheduleReady();
      firstTimer = setTimeout(() => {
        void runScheduleTick('first');
        intervalTimer = setInterval(() => void runScheduleTick('interval'), SCHEDULE_TICK_MS);
      }, SCHEDULE_FIRST_DELAY_MS);
      void mlog('bootstrap:schedule-created', {
        host: SCHEDULE_HOST, tickMs: SCHEDULE_TICK_MS, firstDelayMs: SCHEDULE_FIRST_DELAY_MS,
        tzOffsetMin: SCHEDULE_TZ_OFFSET_MIN, tasks: SCHEDULE_TASKS.map((t) => t.key),
      });
    }
    if (FORGETTING_DISABLED) {
      void mlog('forgetting:scheduler-disabled', { reason: 'MAM_FORGETTING_DISABLED=1' });
    }
  };

  const stop = (): void => {
    if (firstTimer) { clearTimeout(firstTimer); firstTimer = null; }
    if (intervalTimer) { clearInterval(intervalTimer); intervalTimer = null; }
    started = false;
  };

  return { start, stop, runTick: runScheduleTick, ensureReady: ensureScheduleReady };
}
