// 检索页（REQ-012）纯逻辑层
// 全部为纯函数，便于单测覆盖（T2）。规格：§1.1/1.2 scene·mode 联动、§2.4.4 自动分流、§3 排序、
// §3.1 decay、§5/R9 预算三档、§7 校验、§8 红线。
import type { BudgetLevel, DecayClass, Mode, ModeSel, RetrievalHit, Scene, SceneBudget } from './types.ts';

const MODE_NAMES: Record<Mode, string> = {
  top_insight: '顶层洞察',
  fact_first: '事实优先',
  event_replay: '事件回放',
  pattern_reasoning: '模式推理',
  minimal: '极简',
};

export function modeName(m: Mode): string {
  return MODE_NAMES[m];
}

/** scene 中文（与设计稿统一：任务开始 / 关键决策） */
export function sceneName(s: Scene): string {
  return { default: '默认', task_start: '任务开始', history_query: '历史查询', critical: '关键决策' }[s];
}

/**
 * 审计历史行的 scene / mode 是裸字符串（可能含未知值或「无」），不保证在枚举内。
 * UI 铁律：不把原始枚举值打到界面上；但未知值也不能伪造中文，原样保留并标注，诚实优先。
 */
export function sceneLabel(s: string): string {
  return s === 'default' || s === 'task_start' || s === 'history_query' || s === 'critical'
    ? sceneName(s)
    : s === '无' ? s : `${s}（未知场景）`;
}

export function modeLabel(m: string): string {
  if (m === 'auto') return '自动';
  return m in MODE_NAMES ? modeName(m as Mode) : m === '无' ? m : `${m}（未知模式）`;
}

/**
 * §1.1 scene 联动表（2.4.1 场景化预算 + 2.4.4 候选集）。
 * 口径边界（2026-11-25）：这里 budget 800/1200/2000/2500 是**检索页前端注入上限**，
 * 只用于 coreEngine 对本次注入集的真实裁剪；**不下传内核**。
 * 内核自己的 BUDGET（soft 1500 / warn 2000 / hard 3000，见 agent.ts）是 3000t 硬熔断，
 * 两者不是同一数字、也不互相覆盖——UI 文案必须显式区分，避免「800t vs 3000t」认知冲突。
 */
const SCENE_TABLE: Record<Scene, SceneBudget> = {
  default: { budget: 800, defaultMode: 'minimal', backfillDepth: 'L3+L4', rerank: false, modes: ['top_insight', 'fact_first', 'event_replay', 'pattern_reasoning', 'minimal'] },
  task_start: { budget: 1200, defaultMode: 'top_insight', backfillDepth: '项目记忆+L5×1', rerank: false, modes: ['top_insight', 'fact_first', 'event_replay', 'pattern_reasoning', 'minimal'] },
  history_query: { budget: 2000, defaultMode: 'event_replay', backfillDepth: '允许L2占位', rerank: 'auto', modes: ['top_insight', 'fact_first', 'event_replay', 'pattern_reasoning', 'minimal'] },
  critical: { budget: 2500, defaultMode: 'fact_first', backfillDepth: 'L2+校验', rerank: true, modes: ['top_insight', 'fact_first', 'event_replay', 'pattern_reasoning'] },
};

/** scene 枚举回落（§7.3）：非法值 → default */
export function normalizeScene(s: string): Scene {
  return (s in SCENE_TABLE ? s : 'default') as Scene;
}

/** mode 枚举回落（§7.4）：非法值 → null（自动） */
export function normalizeMode(m: string): ModeSel {
  return (m in MODE_NAMES ? m : null) as ModeSel;
}

/** §1.1 scene 预算表 */
export function resolveSceneBudget(scene: Scene): SceneBudget {
  return SCENE_TABLE[scene];
}

/**
 * §1.2/§7.5 mode 联动：
 * - critical + minimal → 强制回落 null（自动）+ 标记 toast（16.5/2.4.4 约束5）
 * - mode 不在当前 scene 候选 → 回落为 scene 默认模式 + 标记 toast
 */
export function resolveModeLinkage(scene: Scene, mode: ModeSel): { mode: ModeSel; toast: string | null } {
  const table = SCENE_TABLE[scene];
  if (mode === 'minimal' && !table.modes.includes('minimal')) {
    return { mode: null, toast: '合规场景禁用极简（16.5），已切回自动分流' };
  }
  if (mode !== null && !table.modes.includes(mode)) {
    return { mode: table.defaultMode, toast: `mode 已按场景调整（${sceneName(scene)} 不支持该模式）` };
  }
  return { mode, toast: null };
}

/**
 * §7.2 语言长度：中文去标点 <30 字 / 英文 <12 词 → 极简候选信号。
 * **只是查询栏的输入提示**（validateQuery 的 minimalHint），不参与任何模式裁决——
 * 分流真源在内核 `core/memagent/recallModes.ts:resolveMode`（A6 删除了本文件原有的第三套 autoDispatch 词表）。
 */
export function isMinimalCandidate(query: string): boolean {
  const q = query.trim();
  const cjk = (q.match(/[\u4e00-\u9fff]/g) ?? []).length;
  const latinWords = (q.match(/[A-Za-z]+/g) ?? []).length;
  // 与内核 recallModes.measureQuery 同口径：纯中文按字、纯英文按词，混排不触发极简。
  // 用户已批准此偏离原型（原型 isShort 把混排按中文算，会给出误导性提示）。
  if (cjk > 0 && latinWords === 0) return cjk < 30;
  if (latinWords > 0 && cjk === 0) return latinWords < 12;
  return false;
}

/** §3 排序：pinned 置顶（R3）→ score 降序 → confidence 次级降序 */
export function sortHits(hits: RetrievalHit[]): RetrievalHit[] {
  return [...hits].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    if (b.score !== a.score) return b.score - a.score;
    return b.confidence - a.confidence;
  });
}

/** §3.1/17.5 freshness = 0.5^(age/half_life)，下限 0.05 */
export function freshness(ageDays: number, halfLifeDays: number): number {
  const hl = Math.max(1, halfLifeDays);
  return Math.max(0.05, Math.pow(0.5, ageDays / hl));
}

/** 15.3 温度徽标（与生命周期页口径一致：hot≥0.5 / warm≥0.2） */
export function decayClass(ageDays: number, halfLifeDays: number): DecayClass {
  const f = freshness(ageDays, halfLifeDays);
  if (f >= 0.5) return 'hot';
  if (f >= 0.2) return 'warm';
  return 'cold';
}

export const BUDGET_SOFT = 1500;
export const BUDGET_WARN = 2000;
export const BUDGET_HARD = 3000;

/** 预算使用率三档（场景上限卡）：<60% 安全 / 60–85% 警戒 / >85% 熔断 */
export function budgetUsageLevel(pct: number): 'ok' | 'warn' | 'breach' {
  if (pct > 85) return 'breach';
  if (pct >= 60) return 'warn';
  return 'ok';
}

/** R9 预算三档：≤1500 ok / ≤2000 trim / ≤3000 warn / >3000 breach（硬熔断） */
export function budgetLevel(payload: number): BudgetLevel {
  if (payload <= 1500) return 'ok';
  if (payload <= 2000) return 'trim';
  if (payload <= 3000) return 'warn';
  return 'breach';
}

/** 注入 token 估算（与写入页同口径：CJK ≈ 2 token/字，其它 ≈ 1.3 token/词） */
export function approxTokens(text: string): number {
  const cjk = (text.match(/[一-鿿]/g) || []).length;
  const other = (text.replace(/[一-鿿\s]/g, '').match(/[a-zA-Z0-9]+/g) || []).length;
  return Math.round(cjk * 2 + other * 1.3);
}

/** §7.1 query 校验：trim 非空 + 极简提示信号（不阻止提交） */
export function validateQuery(query: string): { error: string | null; minimalHint: boolean } {
  const q = query.trim();
  if (!q) return { error: '查询内容不能为空', minimalHint: false };
  return { error: null, minimalHint: isMinimalCandidate(q) };
}
