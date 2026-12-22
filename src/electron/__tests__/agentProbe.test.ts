// 原子任务 B：主进程 Agent 健康定时拨测 + 熔断状态机纯函数契约。
// 落盘/定时器副作用不在单测里跑（避免真实 60s 定时器与写审计）；只锁纯函数 nextCircuitState 与初始结构。
import { describe, expect, it } from 'vitest';
import { nextCircuitState, getMonitorStats, classifyWriteRows, type CircuitState } from '../agentProbe.ts';

describe('agentProbe 熔断状态机（nextCircuitState 纯函数）', () => {
  it('CLOSED 连续失败累计，到第 5 次 → OPEN', () => {
    let s = { circuit: 'CLOSED' as CircuitState, failStreak: 0, openSince: 0 };
    for (let i = 1; i <= 5; i++) s = nextCircuitState(s.circuit, s.failStreak, true, i * 1000, s.openSince);
    expect(s.circuit).toBe('OPEN');
    expect(s.failStreak).toBe(5);
  });

  it('CLOSED 不足 5 次仍 CLOSED', () => {
    let s = { circuit: 'CLOSED' as CircuitState, failStreak: 0, openSince: 0 };
    for (let i = 1; i <= 4; i++) s = nextCircuitState(s.circuit, s.failStreak, true, i * 1000, s.openSince);
    expect(s.circuit).toBe('CLOSED');
  });

  it('CLOSED 不全失败 → 重置 streak', () => {
    const s = nextCircuitState('CLOSED', 3, false, 1000, 0);
    expect(s.circuit).toBe('CLOSED');
    expect(s.failStreak).toBe(0);
  });

  it('OPEN 满 60s → HALF_OPEN', () => {
    const s = nextCircuitState('OPEN', 5, true, 70_000, 0);
    expect(s.circuit).toBe('HALF_OPEN');
  });

  it('OPEN 不足 60s → 仍 OPEN', () => {
    const s = nextCircuitState('OPEN', 5, true, 30_000, 0);
    expect(s.circuit).toBe('OPEN');
  });

  it('HALF_OPEN 不全失败 → CLOSED 且重置', () => {
    const s = nextCircuitState('HALF_OPEN', 5, false, 80_000, 0);
    expect(s.circuit).toBe('CLOSED');
    expect(s.failStreak).toBe(0);
  });

  it('HALF_OPEN 仍全失败 → 重新 OPEN（刷新 openSince）', () => {
    const s = nextCircuitState('HALF_OPEN', 5, true, 80_000, 0);
    expect(s.circuit).toBe('OPEN');
    expect(s.openSince).toBe(80_000);
  });
});

describe('agentProbe getMonitorStats 初始结构', () => {
  it('未 init → 诚实空态（连通率为 null、熔断 CLOSED、无慢计算缓存）', () => {
    const s = getMonitorStats();
    expect(s.agent.connectivityRate).toBeNull();
    expect(s.agent.circuit).toBe('CLOSED');
    expect(s.agent.avgLatencyMs).toBeNull();
    expect(s.agent.windowSamples).toBe(0);
    expect(s.writeRate).toBeNull();
    expect(s.checksumFail).toBeNull();
  });
});

// 2026-11-15 用户拍板方案 1：写入率分母剔除质量门过滤
describe('classifyWriteRows 写入成功率口径（方案 1）', () => {
  const w = (detail: unknown) => ({ detail });

  it('真实形态：91 成功 + 27 质量门过滤 + 0 真失败 → 100%（不再是 77%）', () => {
    const rows = [
      ...Array.from({ length: 91 }, () => w({ dedup: 'new', mem_id: 'm' })),
      ...Array.from({ length: 27 }, () => w({ action: 'filtered_l0_to_l1', filter_code: 'thin' })),
    ];
    const r = classifyWriteRows(rows);
    expect(r).toEqual({ success: 91, filtered: 27, failed: 0, rate: 100 });
  });

  it('有真失败才进分母：9 成功 + 1 失败 + 5 过滤 → 90%', () => {
    const rows = [
      ...Array.from({ length: 9 }, () => w({ mem_id: 'm' })),
      w({ error: 'E_IO' }),
      ...Array.from({ length: 5 }, () => w({ action: 'filtered_l0_to_l1' })),
    ];
    expect(classifyWriteRows(rows)).toEqual({ success: 9, filtered: 5, failed: 1, rate: 90 });
  });

  it('ok=false 也算真失败', () => {
    const r = classifyWriteRows([w({ ok: false }), w({ mem_id: 'm' })]);
    expect(r.failed).toBe(1);
    expect(r.rate).toBe(50);
  });

  it('全是质量门过滤（无成功也无失败）→ rate=null（不伪造 100%/0%）', () => {
    const r = classifyWriteRows([w({ action: 'filtered_l0_to_l1' }), w({ action: 'filtered_l0_to_l1' })]);
    expect(r).toEqual({ success: 0, filtered: 2, failed: 0, rate: null });
  });

  it('空账本 → rate=null', () => {
    expect(classifyWriteRows([])).toEqual({ success: 0, filtered: 0, failed: 0, rate: null });
  });

  it('缺 detail 的旧行按成功计（历史兼容，不当作失败）', () => {
    const r = classifyWriteRows([{}, { detail: undefined }]);
    expect(r.success).toBe(2);
    expect(r.rate).toBe(100);
  });
});

describe('R-03：probe 调度在途保护', () => {
  it('上一轮未结束时 trigger 返回 false 跳过；结束后恢复 true；异常不产生未处理拒绝', async () => {
    const { createProbeScheduler } = await import('../agentProbe.ts');
    let resolveTick: () => void = () => {};
    let tickRuns = 0;
    let tickError: Error | null = null;
    const scheduler = createProbeScheduler(async () => {
      tickRuns += 1;
      if (tickError) throw tickError;
      await new Promise<void>((r) => { resolveTick = r; });
    });
    expect(scheduler.trigger()).toBe(true);
    expect(scheduler.trigger()).toBe(false); // 在途跳过
    expect(scheduler.trigger()).toBe(false);
    resolveTick();
    await new Promise((r) => setTimeout(r, 0));
    expect(scheduler.trigger()).toBe(true); // 上一轮结束后可再次启动
    resolveTick();
    await new Promise((r) => setTimeout(r, 0));
    // 异常轮：不得冒泡为未处理拒绝，且调度恢复
    tickError = new Error('probe boom');
    expect(scheduler.trigger()).toBe(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(scheduler.inFlight).toBe(false);
  });
});

describe('Q-03：resetAgentProbeState 显式重置', () => {
  it('重置后熔断/缓存/样本全部回初始态；再次 init 可重新装配（不跨用例泄漏）', async () => {
    const mod = await import('../agentProbe.ts');
    mod.resetAgentProbeState();
    const s0 = mod.getMonitorStats();
    expect(s0.agent.circuit).toBe('CLOSED');
    expect(s0.writeRate).toBeNull();
    expect(s0.checksumFail).toBeNull();
    // 注入 deps 再重置：确保状态真正被清（而不是只清了引用）
    mod.initAgentProbe({ storage: { queryAudit: async () => [] } as never, ledgerDir: '/nonexistent-q3', ports: [] });
    mod.resetAgentProbeState();
    const s1 = mod.getMonitorStats();
    expect(s1.agent.circuit).toBe('CLOSED');
    expect(s1.checksumFail).toBeNull();
  });
});
