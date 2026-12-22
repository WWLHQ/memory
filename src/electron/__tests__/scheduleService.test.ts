// 批次163（QUAL-07 第四批）：统一周期调度抽到 scheduleService.ts 后的行为契约。
// 用假存储 + 注入 runner 验证：首次到期/审计字段、二次 tick 不重复、补跑判定、停用只推进不写审计、
// 遗忘总闸只停 decay/archive/sleep、runner 抛错如实落 error、tick 重入跳过、从审计恢复 next_due。
import { describe, expect, it, vi } from 'vitest';
import {
  createScheduleService, SCHEDULE_HOST, type ScheduleTaskOutcome,
} from '../scheduleService.ts';
import { SCHEDULE_TASKS } from '../../shared/growthConfig.ts';

function makeStorage(opts: { memories?: unknown[]; audits?: unknown[] } = {}) {
  const memories = opts.memories ?? [];
  const audits: Array<Record<string, unknown>> = (opts.audits ?? []) as Array<Record<string, unknown>>;
  const storage = {
    listMemories: vi.fn(async () => memories),
    queryAudit: vi.fn(async (f?: { action?: string }) =>
      audits.filter((a) => !f?.action || a.action === f.action)),
    appendAudit: vi.fn(async (a: Record<string, unknown>) => { audits.push(a); }),
    beginBatch: vi.fn(),
    commitBatch: vi.fn(),
  };
  return { storage, audits, memories };
}

function makeService(opts: {
  storage: ReturnType<typeof makeStorage>['storage'];
  runners?: Record<string, () => Promise<ScheduleTaskOutcome>>;
  env?: NodeJS.ProcessEnv;
  syncHub?: unknown;
}) {
  const logs: Array<{ step: string; detail?: unknown }> = [];
  const actions: Array<{ scope: string; action: string; detail?: unknown; level?: string }> = [];
  const mlog = vi.fn((step: string, detail?: unknown) => { logs.push({ step, detail }); });
  const actionLog = vi.fn((scope: string, action: string, detail?: unknown, o?: { level?: string }) => {
    actions.push({ scope, action, detail, level: o?.level });
    return true;
  });
  const sweep = vi.fn(async () => ({ ran: 0 }));
  const svc = createScheduleService({
    storage: opts.storage as never,
    vector: {} as never,
    tenantTriple: { user_id: 'kernel', team_id: 't1', enterprise_id: 'e1' },
    getSyncHub: () => (opts.syncHub ?? null) as never,
    userData: 'C:/d/root',
    mlog,
    actionLog: actionLog as never,
    runAutoReflectSweep: sweep,
    runnerOverrides: (opts.runners ?? {}) as never,
    env: opts.env ?? {},
  });
  return { svc, logs, actions, mlog, actionLog, sweep };
}

function allOkRunners(calls: string[]) {
  const keys = ['decay', 'verdict_reminder', 'self_growth', 'archive', 'sleep'];
  return Object.fromEntries(keys.map((k) => [k, async () => {
    calls.push(k);
    return { status: 'ok' as const, result: { done: k } };
  }]));
}

describe('批次163：scheduleService 行为契约', () => {
  it('首轮 tick：五个到期任务各执行一次并写 schedule_run 审计；同周期再 tick 不重复执行', async () => {
    const { storage, audits } = makeStorage();
    const calls: string[] = [];
    const { svc, logs } = makeService({ storage, runners: allOkRunners(calls) });

    await svc.runTick('first');
    expect(calls.sort()).toEqual(['archive', 'decay', 'self_growth', 'sleep', 'verdict_reminder']);
    const runs = audits.filter((a) => a.action === 'schedule_run');
    expect(runs).toHaveLength(5);
    for (const row of runs) {
      const d = row.detail as Record<string, unknown>;
      expect(row.project_id).toBe('P_SYSTEM');
      expect(row.form).toBe('desktop');
      expect(d.host).toBe(SCHEDULE_HOST);
      expect(d.trigger).toBe('first');
      expect(d.status).toBe('ok');
      expect(typeof d.next_due_at).toBe('number');
      expect(typeof d.duration_ms).toBe('number');
      expect(d.tz_offset_min).toBe(-new Date().getTimezoneOffset());
      expect(d.result).toEqual({ done: d.task });
    }
    expect(logs.some((l) => l.step === 'schedule:run')).toBe(true);

    await svc.runTick('interval');
    expect(calls).toHaveLength(5);
    expect(audits.filter((a) => a.action === 'schedule_run')).toHaveLength(5);
  });

  it('MAM_FORGETTING_DISABLED=1：只推进 decay/archive/sleep 的下次到期，不执行也不写运行审计', async () => {
    const { storage, audits } = makeStorage();
    const calls: string[] = [];
    const { svc } = makeService({
      storage, runners: allOkRunners(calls), env: { MAM_FORGETTING_DISABLED: '1' },
    });
    await svc.runTick('first');
    expect(calls.sort()).toEqual(['self_growth', 'verdict_reminder']);
    const tasks = audits.filter((a) => a.action === 'schedule_run').map((a) => (a.detail as { task: string }).task);
    expect(tasks.sort()).toEqual(['self_growth', 'verdict_reminder']);
  });

  it('配置停用 self_growth / verdict_reminder：不执行、不写审计，但记录 task-disabled', async () => {
    const growthRow = {
      mem_id: 'growth_1', user_id: 'system', category: 'preference', project_id: 'P_SYSTEM',
      content: `growth:v1:${JSON.stringify({ schedule: { self_growth: false, verdict_reminder: false } })}`,
      updated_at: 10, version: 1,
    };
    const { storage, audits } = makeStorage({ memories: [growthRow] });
    const calls: string[] = [];
    const { svc, logs } = makeService({ storage, runners: allOkRunners(calls) });
    await svc.runTick('first');
    expect(calls.sort()).toEqual(['archive', 'decay', 'sleep']);
    const disabled = logs.filter((l) => l.step === 'schedule:task-disabled').map((l) => (l.detail as { task: string }).task);
    expect(disabled.sort()).toEqual(['self_growth', 'verdict_reminder']);
    expect(audits.filter((a) => a.action === 'schedule_run')).toHaveLength(3);
  });

  it('首发 tick 与补跑判定：历史审计 next_due 已过期 ≥10 分钟 → trigger=catch_up', async () => {
    const now = Date.now();
    const decayExpr = SCHEDULE_TASKS.find((t) => t.key === 'decay')!.expr;
    const { storage, audits } = makeStorage({
      audits: [{
        action: 'schedule_run', ts: now - 2 * 3600_000, project_id: 'P_SYSTEM', form: 'desktop',
        detail: { task: 'decay', expr: decayExpr, next_due_at: now - 20 * 60_000 },
      }],
    });
    const calls: string[] = [];
    const { svc } = makeService({ storage, runners: allOkRunners(calls) });
    await svc.runTick('interval');
    const decayRun = audits.filter((a) => a.action === 'schedule_run')
      .map((a) => a.detail as { task: string; trigger?: string })
      .find((d) => d.task === 'decay' && d.trigger !== undefined);
    expect(decayRun?.trigger).toBe('catch_up');
    expect(calls).toContain('decay');
  });

  it('历史审计 next_due 仍在未来：该任务不执行', async () => {
    const now = Date.now();
    const decayExpr = SCHEDULE_TASKS.find((t) => t.key === 'decay')!.expr;
    const { storage, audits } = makeStorage({
      audits: [{
        action: 'schedule_run', ts: now - 1000, project_id: 'P_SYSTEM', form: 'desktop',
        detail: { task: 'decay', expr: decayExpr, next_due_at: now + 3600_000 },
      }],
    });
    const calls: string[] = [];
    const { svc } = makeService({ storage, runners: allOkRunners(calls) });
    await svc.runTick('interval');
    expect(calls).not.toContain('decay');
    expect(calls.sort()).toEqual(['archive', 'self_growth', 'sleep', 'verdict_reminder']);
    // 初始审计 1 条 + 本轮新写 4 条（decay 未执行）
    expect(audits.filter((a) => a.action === 'schedule_run')).toHaveLength(1 + 4);
  });

  it('runner 抛错：审计 status=error 且带 error 文案，其余任务继续执行', async () => {
    const { storage, audits } = makeStorage();
    const runners = {
      ...allOkRunners([]),
      decay: async () => { throw new Error('boom'); },
    };
    const { svc, actions } = makeService({ storage, runners });
    await svc.runTick('first');
    const runs = audits.filter((a) => a.action === 'schedule_run');
    expect(runs).toHaveLength(5);
    const decay = runs.map((r) => r.detail as Record<string, unknown>).find((d) => d.task === 'decay');
    expect(decay?.status).toBe('error');
    expect(decay?.error).toBe('boom');
    expect(actions.some((a) => a.action === 'schedule:run' && a.level === 'error')).toBe(true);
  });

  it('tick 重入：上一轮未结束时跳过并记 tick-skip busy', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const decay = vi.fn(async (): Promise<ScheduleTaskOutcome> => {
      await gate;
      return { status: 'ok', result: {} };
    });
    const { storage } = makeStorage();
    const { svc, logs } = makeService({ storage, runners: { ...allOkRunners([]), decay } });
    const p1 = svc.runTick('first');
    await new Promise((r) => setTimeout(r, 0));
    await svc.runTick('interval');
    expect(logs.some((l) => l.step === 'schedule:tick-skip' && (l.detail as { reason?: string }).reason === 'busy')).toBe(true);
    release();
    await p1;
    expect(decay).toHaveBeenCalledTimes(1);
  });

  it('MAM_SCHEDULE_DISABLED=1：start 只记 disabled，不创建定时器也不记 schedule-created', () => {
    const { storage } = makeStorage();
    const { svc, mlog } = makeService({ storage, env: { MAM_SCHEDULE_DISABLED: '1' } });
    const before = process.env.MAM_SCHEDULE_DISABLED;
    const origSetTimeout = globalThis.setTimeout;
    const spy = vi.spyOn(globalThis, 'setTimeout');
    try {
      svc.start();
      expect(mlog).toHaveBeenCalledWith('schedule:scheduler-disabled', { reason: 'MAM_SCHEDULE_DISABLED=1' });
      expect(mlog).not.toHaveBeenCalledWith('bootstrap:schedule-created', expect.anything());
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
      void origSetTimeout; void before;
    }
  });

  it('ensureReady 幂等：多次调用只从审计恢复一次', async () => {
    const { storage } = makeStorage();
    const { svc } = makeService({ storage });
    await svc.ensureReady();
    await svc.ensureReady();
    expect(storage.queryAudit).toHaveBeenCalledTimes(1);
  });
});

describe('R-04：start 幂等 + stop 清理', () => {
  it('start 两次只排一轮定时器（bootstrap:schedule-created 只记一次）；stop 后可重新 start', () => {
    vi.useFakeTimers();
    try {
      const { storage } = makeStorage();
      const { svc, mlog } = makeService({ storage, env: {} });
      svc.start();
      svc.start(); // 重复调用必须被忽略（R-04 幂等）
      const created = mlog.mock.calls.filter(([step]) => step === 'bootstrap:schedule-created');
      expect(created).toHaveLength(1);
      const dup = mlog.mock.calls.filter(([step]) => step === 'schedule:start-duplicate');
      expect(dup).toHaveLength(1);
      // stop 后重建定时器：再次 start 不再报 duplicate
      svc.stop();
      svc.start();
      expect(mlog.mock.calls.filter(([step]) => step === 'bootstrap:schedule-created')).toHaveLength(2);
      svc.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('stop 清掉 first 与 interval 句柄：tick 不再被定时触发', () => {
    vi.useFakeTimers();
    try {
      const { storage } = makeStorage();
      const calls: string[] = [];
      const { svc } = makeService({ storage, runners: allOkRunners(calls) });
      svc.start();
      vi.advanceTimersByTime(120_000); // 越过 first delay，首次 tick 触发
      svc.stop();
      const ranAfterStop = calls.length;
      vi.advanceTimersByTime(600_000); // stop 后推进 10 分钟：不得再有新 tick
      expect(calls.length).toBe(ranAfterStop);
    } finally {
      vi.useRealTimers();
    }
  });
});
