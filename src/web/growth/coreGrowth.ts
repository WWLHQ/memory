// 自我净化与生长页（REQ-009 / P14）接真内核：优化/调度动作审计真写 storage 账本
// （action='growth_op'，detail.entry 保真），挂载回放。
// 与记忆库管理页一致：复用 InMemoryStorage 单例（桌面 Electron 下自动绑定主进程
// FileStorage 持久账本；浏览器降级内存态）。数据真相 = 内核账本，无种子兜底。
import type { MemAgent } from '../../core/memagent/types.ts';
import type { StorageBackend } from '../../core/memagent/types.ts';
import { getKernel, getKernelStorage, getTenant, newRequestId } from '../kernel.ts';
import {
  growthConfigFromLedger, saveGrowthConfigToLedger,
} from '../../core/memagent/paramsSnapshot.ts';
import {
  runGrowthRegression, type RegressionRunResult,
} from '../../core/memagent/regression.ts';
import {
  runEvolutionRound, runRollbackCheck,
  type LoopResult, type RollbackCheckResult,
} from '../../core/memagent/evolution/loop.ts';
import type { EvolutionMode, EchoLoopConfig, GrowthConfig } from '../../shared/growthConfig.ts';
import type { GrowthAuditEntry } from './types.ts';
interface GrowthCtx {
  ma: MemAgent;
  storage: StorageBackend;
}

function getCtx(): GrowthCtx {
  return { ma: getKernel(), storage: getKernelStorage() };
}

/** 动作审计真写内核账本（weight_tuned / schedule_changed / …），返回回执 */
export async function coreGrowthAudit(
  entry: GrowthAuditEntry, requestId: string,
): Promise<{ request_id: string; total: number }> {
  const { storage } = await getCtx();
  await storage.appendAudit({
    request_id: requestId, action: 'growth_op', form: 'web', project_id: 'P1',
    ts: Date.now(), detail: { entry },
  });
  const total = (await storage.queryAudit({ action: 'growth_op' })).length;
  return { request_id: requestId, total };
}

/** 挂载回放：内核账本中的 growth_op 审计（P14 重进页面不丢历史） */
export async function coreLoadGrowthAudit(): Promise<GrowthAuditEntry[]> {
  const { storage } = await getCtx();
  const audits = await storage.queryAudit({ action: 'growth_op' });
  return audits
    .map((a) => (a.detail as { entry?: GrowthAuditEntry }).entry)
    .filter((e): e is GrowthAuditEntry => Boolean(e));
}

/** 加载生长配置：账本 preference 记录（无记录 → 默认值，不伪造“已保存”状态） */
export async function coreLoadGrowthConfig(): Promise<GrowthConfig> {
  const { storage } = await getCtx();
  return growthConfigFromLedger(await storage.listMemories({}));
}

/**
 * ECHO-LOOP v2 上线开关（E4 收尾）：读账本现值。
 * 读的是 growth:v1 归一后的 echo（旧账本无该段 → 默认值），不额外造默认表。
 */
export async function coreLoadEchoConfig(): Promise<EchoLoopConfig> {
  const { storage } = getCtx();
  return growthConfigFromLedger(await storage.listMemories({})).echo;
}

/**
 * 保存回显闭环开关：走唯一写入口 saveGrowthConfigToLedger（param_save 审计 + version+1），
 * 其余配置块整份继承账本现值，改开关不会顺带重置权重/调度/分流。
 */
export async function coreSaveEchoConfig(
  echo: EchoLoopConfig, requestId: string,
): Promise<{ request_id: string; version: number }> {
  const { storage } = getCtx();
  const tenant = getTenant();
  const ledger = growthConfigFromLedger(await storage.listMemories({}));
  const saved = await saveGrowthConfigToLedger(storage, { ...ledger, echo }, {
    requestId, form: 'web', enterpriseId: tenant.enterprise_id, teamId: tenant.team_id,
  });
  return { request_id: requestId, version: saved.version };
}

/**
 * 保存生长配置：唯一写入口在 core（saveGrowthConfigToLedger），页面与主进程回归采纳共用。
 * 写 growth:v1: preference 记录（旧记录 delete + 新记录 put，pinned 豁免 gc）+ param_save 审计。
 */
export async function coreSaveGrowthConfig(
  cfg: Omit<GrowthConfig, 'recall_weights' | 'feedback_policy' | 'evolution' | 'schedule_exprs' | 'score_shape' | 'echo'>
    & Partial<Pick<GrowthConfig, 'recall_weights' | 'feedback_policy' | 'evolution' | 'schedule_exprs' | 'score_shape' | 'echo'>>,
  requestId: string,
): Promise<{ request_id: string; mem_id: string; version: number }> {
  const { storage } = await getCtx();
  const tenant = getTenant();
  // 批次61 GAP-1/GAP-2：页面保存判重参数时不传这两块 → 一律继承账本现值。
  // 否则「改判重权重」会顺手把召回权重清回默认、还能把用户已启用的反馈策略悄悄关掉。
  // M0：evolution / schedule_exprs 同一规则——只改权阈的保存不得重置进化设置与调度节奏。
  // 7.2：mode_dispatch 同理——页面根本没有它的输入口（由进化轮/采纳通道写），
  // 若不在这里继承，用户随手点一次「保存进化设置」就会把刚采纳的分流快照抹掉（静默退回内核基线）。
  const ledger = growthConfigFromLedger(await storage.listMemories({}));
  const merged: GrowthConfig = {
    ...cfg,
    recall_weights: cfg.recall_weights ?? ledger.recall_weights,
    // 2026-12-05：打分形状同样是「页面没有输入口」的块——不继承的话，任何一次保存
    // （含采纳召回权重建议）都会把 δ/κ 静默重置成默认，等于用户调过的门控白调。
    score_shape: cfg.score_shape ?? ledger.score_shape,
    feedback_policy: cfg.feedback_policy ?? ledger.feedback_policy,
    evolution: cfg.evolution ?? ledger.evolution,
    schedule_exprs: cfg.schedule_exprs ?? ledger.schedule_exprs,
    mode_dispatch: cfg.mode_dispatch ?? ledger.mode_dispatch,
    // ECHO-LOOP v2：页面没有回执/能力档案/自动执行层的输入口 → 一律继承账本现值，
    // 避免「保存判重参数」把用户调好的开关（或刚验收的 glance-v2）静默打回默认。
    echo: cfg.echo ?? ledger.echo,
  };
  const saved = await saveGrowthConfigToLedger(storage, merged, {
    requestId, form: 'web', enterpriseId: tenant.enterprise_id, teamId: tenant.team_id,
  });
  return { request_id: requestId, mem_id: saved.mem_id, version: saved.version };
}

/**
 * 批次48 A23.3：页面「立即执行」= 跑**真实**回归（同一核心算法，与主进程 cron 一致），
 * 结果由 core 写 insufficient_samples / weight_regression / weight_tuned 审计；
 * 采纳时才落新配置。页面据返回 status 如实提示，不再写假的 weight_tuned。
 * 同时回传真实审计回执（request_id / 写入的 action / 该动作账本累计条数）。
 */
export interface RegressionReceipt {
  requestId: string;
  action: 'insufficient_samples' | 'weight_regression' | 'weight_tuned';
  total: number;
  at: number;
}

export async function coreRunGrowthRegression(): Promise<{
  result: RegressionRunResult;
  receipt: RegressionReceipt;
}> {
  const { storage } = await getCtx();
  const tenant = getTenant();
  const requestId = newRequestId('reg');
  const result = await runGrowthRegression(storage, {
    requestId, form: 'web',
    enterpriseId: tenant.enterprise_id, teamId: tenant.team_id,
  });
  const action = result.status === 'insufficient_samples'
    ? 'insufficient_samples'
    : result.status === 'not_adopted' ? 'weight_regression' : 'weight_tuned';
  const total = (await storage.queryAudit({ action })).length;
  return { result, receipt: { requestId, action, total, at: Date.now() } };
}

/**
 * M5-2：页面「手动跑一轮进化」= 走与主进程 cron **同一个** `runEvolutionRound` + `runRollbackCheck`。
 * 只读真实账本、只写真实审计；不伪造结论。`force=true` = 立即回诊（跳过 due_at，仍受 min_recalls 约束）。
 * `mode='off'` 时两者都不产审计（返回 added=0，页面据此提示「进化已关闭」）。
 */
export interface EvolutionRunReceipt {
  requestId: string;
  mode: EvolutionMode;
  round: LoopResult;
  rollback: RollbackCheckResult;
  /** 本轮真实新增的 growth_op 审计条数（前后计数差，不是估算） */
  added: number;
  at: number;
}

export async function coreRunEvolution(opts?: { force?: boolean }): Promise<EvolutionRunReceipt> {
  const { storage } = await getCtx();
  const tenant = getTenant();
  const requestId = newRequestId('evo');
  const before = (await storage.queryAudit({ action: 'growth_op' })).length;
  const common = {
    requestId, form: 'web' as const,
    enterpriseId: tenant.enterprise_id, teamId: tenant.team_id, now: Date.now(),
  };
  const round = await runEvolutionRound(storage, common);
  const rollback = await runRollbackCheck(storage, { ...common, force: opts?.force });
  const added = (await storage.queryAudit({ action: 'growth_op' })).length - before;
  return { requestId, mode: round.mode, round, rollback, added, at: Date.now() };
}
