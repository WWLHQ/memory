// LLM 精炼引擎自动拨测：后台定期对「启用且可拨测」的引擎跑真实 testEngine，
// 把延时/成功失败写回 llm-config.json，让路由顺序不因一次旧测速长期失真。
//
// 口径：
//   · 只测启用引擎（未勾选「启用」的不测，不产生无谓调用）；需密钥但未配置的跳过；
//   · 已被熔断的引擎不自动测（熔断期间不参与路由，测了也不改熔断态）；
//   · 高峰时段限用（peakLimit=true）的引擎在高峰时段不自动测——「限用」期间不该再打 API；
//   · 距上次拨测（含手动「测试连通」写的 lastProbeAt）未到周期的不重复测；
//   · 每个引擎测完立刻落盘一次并回报 onConfigSaved（重载网关），中途失败如实记录不伪造成功。
import { activeBlocks, applyProbeResult, type EngineTestResult, type LlmEngineConfig, type LlmGatewayConfig } from './llmGateway.ts';
import { isPeakHours } from '../shared/llmPeakHours.ts';
import {
  LLM_AUTO_PROBE_FIRST_DELAY_MS,
  LLM_AUTO_PROBE_INTERVAL_MS,
} from '../shared/llmProbeSchedule.ts';

export { LLM_AUTO_PROBE_FIRST_DELAY_MS, LLM_AUTO_PROBE_INTERVAL_MS };

export interface AutoProbeResultBrief {
  id: string;
  ok: boolean;
  latencyMs?: number;
  error?: string;
}

export interface AutoProbeSummary {
  at: number;
  targets: number;
  ok: number;
  failed: number;
  results: AutoProbeResultBrief[];
}

export interface LlmAutoProbeDeps {
  loadConfig: () => LlmGatewayConfig;
  loadKeys: () => Record<string, string>;
  saveConfig: (cfg: LlmGatewayConfig) => void;
  probe: (cfg: LlmGatewayConfig, keys: Record<string, string>, id: string) => Promise<EngineTestResult>;
  /** 配置写回后回调（主进程重载 llmGateway） */
  onConfigSaved?: () => void;
  now?: () => number;
  intervalMs?: number;
  /** 结构化日志回调（只传 id/ok/延时/截断错误，不含密钥与正文） */
  log?: (action: string, detail: Record<string, unknown>) => void;
}

/** 本轮该自动拨测哪些引擎（纯函数，便于单测） */
export function autoProbeTargets(
  cfg: LlmGatewayConfig,
  keys: Record<string, string>,
  now: number,
  intervalMs: number = LLM_AUTO_PROBE_INTERVAL_MS,
): LlmEngineConfig[] {
  const blocked = new Set(activeBlocks(cfg, now).map((b) => b.engine_id));
  const peak = isPeakHours(now);
  return cfg.engines.filter((e) => {
    if (!e.enabled) return false;
    if (!e.model || !e.model.trim()) return false;
    if (e.needsKey && !(keys[e.id] ?? '')) return false;
    if (blocked.has(e.id)) return false;
    if (peak && e.peakLimit === true) return false;
    if (e.lastProbeAt !== null && now - e.lastProbeAt < intervalMs) return false;
    return true;
  });
}

export interface LlmAutoProbeRunner {
  runOnce: () => Promise<AutoProbeSummary>;
  isRunning: () => boolean;
  stop: () => void;
}

export function createLlmAutoProbe(deps: LlmAutoProbeDeps): LlmAutoProbeRunner {
  const intervalMs = deps.intervalMs ?? LLM_AUTO_PROBE_INTERVAL_MS;
  const now = deps.now ?? Date.now;
  let running = false;
  let stopped = false;

  async function runOnce(): Promise<AutoProbeSummary> {
    const at = now();
    const empty: AutoProbeSummary = { at, targets: 0, ok: 0, failed: 0, results: [] };
    if (running || stopped) return empty;
    running = true;
    try {
      const targets = autoProbeTargets(deps.loadConfig(), deps.loadKeys(), at, intervalMs);
      if (targets.length === 0) return empty;
      const results: AutoProbeResultBrief[] = [];
      let ok = 0;
      let failed = 0;
      for (const t of targets) {
        if (stopped) break;
        const cfgNow = deps.loadConfig();
        if (!cfgNow.engines.some((e) => e.id === t.id)) continue;
        let r: EngineTestResult;
        try {
          r = await deps.probe(cfgNow, deps.loadKeys(), t.id);
        } catch (e) {
          r = { ok: false, error: String((e as Error)?.message ?? e) };
        }
        if (stopped) break;
        // 重新读最新配置再合并：拨测期间管理员改了其它字段也不被旧快照覆盖
        const latest = deps.loadConfig();
        if (!latest.engines.some((e) => e.id === t.id)) continue;
        deps.saveConfig(applyProbeResult(latest, t.id, r, now()));
        deps.onConfigSaved?.();
        if (r.ok) ok += 1; else failed += 1;
        results.push({
          id: t.id, ok: r.ok,
          ...(r.latencyMs !== undefined ? { latencyMs: r.latencyMs } : {}),
          ...(r.error ? { error: String(r.error).slice(0, 120) } : {}),
        });
      }
      const summary: AutoProbeSummary = { at, targets: results.length, ok, failed, results };
      deps.log?.('auto-probe', summary as unknown as Record<string, unknown>);
      return summary;
    } catch (e) {
      deps.log?.('auto-probe-error', { error: String((e as Error)?.message ?? e).slice(0, 160) });
      return empty;
    } finally {
      running = false;
    }
  }

  return { runOnce, isRunning: () => running, stop: () => { stopped = true; } };
}

export interface LlmAutoProbeHandle {
  stop: () => void;
  runOnce: () => Promise<AutoProbeSummary>;
  getLastSummary: () => AutoProbeSummary | null;
}

export interface StartLlmAutoProbeOptions extends LlmAutoProbeDeps {
  firstDelayMs?: number;
  setTimeoutFn?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeoutFn?: (t: ReturnType<typeof setTimeout>) => void;
}

/** 启动定时自动拨测：启动后 firstDelayMs 首轮，此后每 intervalMs 一轮（串行、防重入） */
export function startLlmAutoProbe(opts: StartLlmAutoProbeOptions): LlmAutoProbeHandle {
  const runner = createLlmAutoProbe(opts);
  const intervalMs = opts.intervalMs ?? LLM_AUTO_PROBE_INTERVAL_MS;
  const firstDelayMs = opts.firstDelayMs ?? LLM_AUTO_PROBE_FIRST_DELAY_MS;
  const setT = opts.setTimeoutFn ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearT = opts.clearTimeoutFn ?? ((t: ReturnType<typeof setTimeout>) => clearTimeout(t));
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  let last: AutoProbeSummary | null = null;

  const schedule = (delay: number): void => {
    if (stopped) return;
    timer = setT(() => { void tick(); }, delay);
  };
  const tick = async (): Promise<void> => {
    if (stopped) return;
    const s = await runner.runOnce();
    if (stopped) return;
    last = s;
    schedule(intervalMs);
  };
  schedule(firstDelayMs);

  return {
    stop: () => {
      stopped = true;
      runner.stop();
      if (timer) clearT(timer);
      timer = null;
    },
    runOnce: async () => {
      const s = await runner.runOnce();
      last = s;
      return s;
    },
    getLastSummary: () => last,
  };
}
