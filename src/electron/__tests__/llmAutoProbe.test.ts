// LLM 精炼引擎自动拨测单测：目标筛选（启用/前提/熔断/高峰限用/周期）+ 写回落盘 + 定时器节奏
import { describe, expect, it, vi } from 'vitest';
import { UNSET_MANUAL_BILLING } from '../../shared/billing.ts';
import { LLM_AUTO_PROBE_FIRST_DELAY_MS, LLM_AUTO_PROBE_INTERVAL_MS, autoProbeTargets, createLlmAutoProbe, startLlmAutoProbe } from '../llmAutoProbe.ts';
import type { EngineTestResult, LlmEngineConfig, LlmGatewayConfig } from '../llmGateway.ts';

// 北京时间 2026-12-26 10:00（高峰）与 12:00（高峰窗口右开 → 非高峰）
const PEAK = Date.parse('2026-12-26T02:00:00.000Z');
const OFF_PEAK = Date.parse('2026-12-26T04:00:00.000Z');

function engine(over: Partial<LlmEngineConfig> = {}): LlmEngineConfig {
  return {
    id: 'deepseek', name: 'DeepSeek', enabled: true, baseURL: 'https://api.deepseek.com', model: 'deepseek-chat',
    needsKey: true, lastLatencyMs: null, lastProbeAt: null, lastProbeOk: null,
    billing: { ...UNSET_MANUAL_BILLING }, ...over,
  };
}
const cfgOf = (...engines: LlmEngineConfig[]): LlmGatewayConfig => ({ engines });
const KEYS = { deepseek: 'sk-1', kimi: 'sk-2' };

describe('autoProbeTargets：自动拨测目标筛选', () => {
  it('只测启用且前提齐备（模型名 + 需密钥已有密钥）的引擎', () => {
    const cfg = cfgOf(
      engine({ id: 'ok' }),
      engine({ id: 'disabled', enabled: false }),
      engine({ id: 'no-model', model: '' }),
      engine({ id: 'no-key', needsKey: true }),
      engine({ id: 'local-no-key', needsKey: false }),
    );
    const ids = autoProbeTargets(cfg, { ok: 'sk', 'no-model': 'sk', 'local-no-key': '' }, OFF_PEAK, LLM_AUTO_PROBE_INTERVAL_MS)
      .map((e) => e.id);
    expect(ids).toEqual(['ok', 'local-no-key']);
  });

  it('熔断中的引擎不自动测；距上次拨测未到周期的不重复测', () => {
    const cfg: LlmGatewayConfig = {
      engines: [
        engine({ id: 'blocked' }),
        engine({ id: 'fresh', lastProbeAt: OFF_PEAK - 60_000 }),
        engine({ id: 'stale', lastProbeAt: OFF_PEAK - LLM_AUTO_PROBE_INTERVAL_MS - 1 }),
      ],
      blocked: [{ engine_id: 'blocked', model: 'deepseek-chat', reason: 'CITATION_INVALID', at: OFF_PEAK - 1000, until: OFF_PEAK + 60_000 }],
    };
    const ids = autoProbeTargets(cfg, { blocked: 'sk', fresh: 'sk', stale: 'sk' }, OFF_PEAK, LLM_AUTO_PROBE_INTERVAL_MS)
      .map((e) => e.id);
    expect(ids).toEqual(['stale']);
  });

  it('高峰时段限用的引擎在高峰时段不自动拨测；非高峰照常', () => {
    const cfg = cfgOf(
      engine({ id: 'peak-limited', peakLimit: true }),
      engine({ id: 'peak-unlimited', peakLimit: false }),
      engine({ id: 'kimi', needsKey: true }),
    );
    const keys = { 'peak-limited': 'sk', 'peak-unlimited': 'sk', kimi: 'sk' };
    expect(autoProbeTargets(cfg, keys, PEAK, LLM_AUTO_PROBE_INTERVAL_MS).map((e) => e.id)).toEqual(['peak-unlimited', 'kimi']);
    expect(autoProbeTargets(cfg, keys, OFF_PEAK, LLM_AUTO_PROBE_INTERVAL_MS).map((e) => e.id)).toEqual(['peak-limited', 'peak-unlimited', 'kimi']);
  });
});

describe('createLlmAutoProbe：拨测结果真实写回', () => {
  it('逐个拨测启用引擎：成功写延时、失败如实记失败，每次测完落盘并重载', async () => {
    let cfg = cfgOf(
      engine({ id: 'a', lastLatencyMs: 999 }),
      engine({ id: 'b', lastLatencyMs: 50 }),
    );
    const saved: LlmGatewayConfig[] = [];
    const probed: string[] = [];
    const log = vi.fn();
    const runner = createLlmAutoProbe({
      loadConfig: () => cfg,
      loadKeys: () => ({ a: 'sk', b: 'sk' }),
      saveConfig: (c) => { cfg = c; saved.push(c); },
      probe: async (_c, _k, id): Promise<EngineTestResult> => {
        probed.push(id);
        if (id === 'b') return { ok: false, model: 'deepseek-chat', latencyMs: 12, error: 'HTTP 500' };
        return { ok: true, model: 'deepseek-chat', latencyMs: 321, enabled: true };
      },
      onConfigSaved: vi.fn(),
      now: () => OFF_PEAK,
      log,
    });
    const s = await runner.runOnce();
    expect(probed).toEqual(['a', 'b']);
    expect(s).toMatchObject({ targets: 2, ok: 1, failed: 1 });
    expect(s.results[0]).toMatchObject({ id: 'a', ok: true, latencyMs: 321 });
    expect(s.results[1]).toMatchObject({ id: 'b', ok: false, error: 'HTTP 500' });
    // 成功：延时写回；失败：不把失败延时塞进排序（latency null）且 lastProbeOk=false
    const a = cfg.engines.find((e) => e.id === 'a')!;
    const b = cfg.engines.find((e) => e.id === 'b')!;
    expect(a).toMatchObject({ lastProbeOk: true, lastLatencyMs: 321, lastProbeAt: OFF_PEAK });
    expect(b).toMatchObject({ lastProbeOk: false, lastLatencyMs: null, lastProbeAt: OFF_PEAK });
    expect(saved).toHaveLength(2);
    expect(log).toHaveBeenCalledWith('auto-probe', expect.objectContaining({ targets: 2, ok: 1, failed: 1 }));
  });

  it('无可拨测目标 → 不发任何请求、不落盘', async () => {
    const probe = vi.fn();
    const saveConfig = vi.fn();
    const runner = createLlmAutoProbe({
      loadConfig: () => cfgOf(engine({ enabled: false })),
      loadKeys: () => KEYS, saveConfig, probe, now: () => OFF_PEAK,
    });
    const s = await runner.runOnce();
    expect(s.targets).toBe(0);
    expect(probe).not.toHaveBeenCalled();
    expect(saveConfig).not.toHaveBeenCalled();
  });

  it('拨测抛错被收敛为该引擎失败，不中断后续引擎', async () => {
    const cfg = cfgOf(engine({ id: 'a' }), engine({ id: 'b' }));
    let saved = cfg;
    const runner = createLlmAutoProbe({
      loadConfig: () => saved, loadKeys: () => ({ a: 'sk', b: 'sk' }),
      saveConfig: (c) => { saved = c; },
      probe: async (_c, _k, id) => {
        if (id === 'a') throw new Error('network down');
        return { ok: true, latencyMs: 10 };
      },
      now: () => OFF_PEAK,
    });
    const s = await runner.runOnce();
    expect(s).toMatchObject({ targets: 2, ok: 1, failed: 1 });
    expect(saved.engines.find((e) => e.id === 'a')).toMatchObject({ lastProbeOk: false, lastLatencyMs: null });
    expect(saved.engines.find((e) => e.id === 'b')).toMatchObject({ lastProbeOk: true, lastLatencyMs: 10 });
  });
});

describe('startLlmAutoProbe：定时节奏与停表', () => {
  it('启动后按首轮延迟起跑，然后每 10 分钟一轮；stop 清掉定时器不再跑', async () => {
    const timers: Array<{ fn: () => void; ms: number; cleared: boolean }> = [];
    const setTimeoutFn = (fn: () => void, ms: number) => {
      const t = { fn, ms, cleared: false };
      timers.push(t);
      return t as unknown as ReturnType<typeof setTimeout>;
    };
    const clearTimeoutFn = (t: ReturnType<typeof setTimeout>) => { (t as unknown as { cleared: boolean }).cleared = true; };
    const probe = vi.fn(async (): Promise<EngineTestResult> => ({ ok: true, latencyMs: 5 }));
    let cfg = cfgOf(engine({ id: 'a' }));
    const handle = startLlmAutoProbe({
      loadConfig: () => cfg,
      loadKeys: () => ({ a: 'sk' }),
      saveConfig: (c) => { cfg = c; },
      probe,
      onConfigSaved: () => {},
      now: () => OFF_PEAK,
      setTimeoutFn, clearTimeoutFn,
    });
    expect(timers).toHaveLength(1);
    expect(timers[0].ms).toBe(LLM_AUTO_PROBE_FIRST_DELAY_MS);
    timers[0].fn();
    await vi.waitFor(() => expect(probe).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(timers).toHaveLength(2));
    expect(timers[1].ms).toBe(LLM_AUTO_PROBE_INTERVAL_MS);
    expect(handle.getLastSummary()).toMatchObject({ targets: 1, ok: 1 });
    handle.stop();
    expect(timers[1].cleared).toBe(true);
    // 已停表：即使旧回调被触发也不再拨测
    timers[1].fn();
    await new Promise((r) => setTimeout(r, 5));
    expect(probe).toHaveBeenCalledTimes(1);
  });
});
