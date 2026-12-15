// REQ-010 遗忘机制后台任务（17.4–17.11）：新鲜度/打分/层迁移/合并摘要/周期任务
// 约束：不物理删除（AC-01）、locked 豁免（AC-04）、失败不伤原文（AC-10）、可审计可关闭（AC-14）
import { ulid } from './ulid.ts';
import { checkL0ToL1Quality, QUALITY_GATE_VERSION } from './qualityGate.ts';
import { layerSpecOf } from './layerRules.ts';
import { DEFAULT_VECTOR_DIM, cosine, embedSync, tokenize, isIdentifierToken } from './vector.ts';
import { sha256hex } from './sync.ts';
import type {
  AuditAction, AuditRecord, Category, DecayClass, Filter, Memory, StorageBackend, VectorBackend,
} from './types.ts';
import { DEFAULT_RECALL_WEIGHTS, DEFAULT_SCORE_SHAPE, type RecallWeights, type ScoreShape } from '../../shared/growthConfig.ts';
import { readFeedbackSignals, type FeedbackSignalRead } from './feedbackSignal.ts';
// E2：utility 冷热裁决（纯函数）。forgetting 只依赖它的判定，不反向被 echoUtility 引用。
import { UTILITY_UPGRADE_GUARD_MS, utilityTargetClass } from './echoUtility.ts';

const DAY = 24 * 3600 * 1000;

/** 下限钳制（17.5） */
const CLAMP = { freshness: 0.05, importance: 0.1, confidence: 0.05 } as const;

/**
 * 默认打分权重（17.5 顶层洞察优先基准；其他模式按 2.4.3 权重向量）。
 * 批次61 GAP-1：真源移到 `shared/growthConfig.ts:DEFAULT_RECALL_WEIGHTS`（growth:v1 可配置），
 * 此处保留同名导出供既有调用方与测试使用，避免两处常量漂移。
 */
export const SCORE_WEIGHTS: RecallWeights = { ...DEFAULT_RECALL_WEIGHTS };

/** 17.6 不同知识库默认策略 */
export interface ForgettingPolicy {
  half_life_days: number;
  auto_archive_days: number;
  auto_merge: boolean | 'cautious';
}

const POLICIES: Record<Category, ForgettingPolicy> = {
  fact: { half_life_days: 365, auto_archive_days: 730, auto_merge: false },             // 关键事实
  preference: { half_life_days: 180, auto_archive_days: 365, auto_merge: 'cautious' },  // 个人偏好
  decision: { half_life_days: 30, auto_archive_days: 90, auto_merge: true },            // 工作项目/决策
  pitfall: { half_life_days: 14, auto_archive_days: 30, auto_merge: true },             // 任务状态/坑
  insight: { half_life_days: 30, auto_archive_days: 90, auto_merge: true },             // 洞察（工作项目档）
  context: { half_life_days: 2, auto_archive_days: 14, auto_merge: false },             // 对话上下文
};

export function policyFor(category: Category): ForgettingPolicy {
  return { ...POLICIES[category] };
}

/** 17.5 新鲜度：0.5^(age_days / half_life_days)，钳制 ≥0.05。
 *  halfLifeOverride：批次48 A17 参数页「遗忘速度」全局折算值（天）；行上 half_life_days 仍优先。 */
export function freshnessOf(m: Memory, now: number, halfLifeOverride?: number): number {
  const last = m.last_access_time ?? m.created_at;
  const ageDays = Math.max(0, (now - last) / DAY);
  const hl = m.half_life_days ?? halfLifeOverride ?? policyFor(m.category).half_life_days;
  return Math.max(CLAMP.freshness, Math.pow(0.5, ageDays / hl));
}

/**
 * M1（可验证自动进化）打分拆分：
 * 把 17.5/17.8 的打分拆成「算四分量」与「按权重合成」两步，
 * 让 `mems_detail` 埋点（M1-2）与离线 NDCG 重算（M2）能复用同一组分量。
 * 拆分**逐位不变**——`scoreMemory` 仅是薄包装，既有调用点与测试用例一行不改。
 */

/** 17.5 四分量（f/imp/conf/boost），relevance 不在此算（由召回/嫁接各自提供） */
export interface ScoreParts {
  f: number;
  imp: number;
  conf: number;
  boost: number;
}

/** 第一步：只算四分量，含 17.5 下限钳制；relevance / pinned 加分都不在此处 */
export function scoreParts(m: Memory, now: number): ScoreParts {
  return {
    f: freshnessOf(m, now),
    imp: Math.max(CLAMP.importance, m.importance ?? 0.5),
    conf: Math.max(CLAMP.confidence, m.confidence ?? 0.5),
    boost: Math.min(1, (m.access_count ?? 0) / 10),
  };
}

/** 第二步：按权重 + 打分形状 + pinned 加分合成最终分并千分位取整 */
export function scoreFromParts(
  relevance: number,
  parts: ScoreParts,
  w: RecallWeights = SCORE_WEIGHTS,
  pinned = false,
  shape: ScoreShape = DEFAULT_SCORE_SHAPE,
): number {
  // 线性加权和（旧公式的系数项，值域 [0,1]）
  const lin = w.w_f * parts.f + w.w_i * parts.imp + w.w_c * parts.conf + w.w_a * parts.boost;
  // 2026-12-05：四分量从「乘性主权重」降为「门控微调」——δ=1 是全幅（旧口径），δ=0 是元数据完全退出。
  // 原因（audit.mems_detail 实测）：语义口径下 rel 极差中位仅 0.054–0.134，而系数极差 0.07–0.21，
  // 四分之三的召回里 rel 最高的条目被元数据挤出 top1；δ 把系数压到 [1-δ, 1]，让 rel 重新主导。
  const coef = 1 - shape.gate_delta + shape.gate_delta * lin;
  // rel 指数：κ>0 时 boost 越饱和、rel 差距被放大越多（boost 从「降低系数」改为「放大相关性」）
  const kappa = shape.rel_exp_boost;
  const base = kappa > 0 && parts.boost > 0
    ? Math.pow(Math.max(0, Math.min(1, relevance)), 1 + kappa * parts.boost)
    : relevance;
  let score = base * coef;
  if (pinned) score += 0.15; // 置顶加分
  return Math.round(score * 1000) / 1000;
}

/**
 * 17.5/17.8 打分（2026-12-05 起形状可配）：
 *   score = rel^(1+κ·boost) × ((1-δ) + δ·(w_f·f + w_i·imp + w_c·conf + w_a·boost))
 * 默认 δ=0.10 / κ=0（κ 保留旋钮但不放大 rel，见 growthConfig 注释）；传 LEGACY_SCORE_SHAPE
 * （δ=1、κ=0）即逐位回到改造前的
 * `rel × 线性加权和`。pinned +0.15 且免检进候选集（AC-03）；下限钳制防清零。
 */
export function scoreMemory(
  m: Memory, relevance: number, now: number,
  w: RecallWeights = SCORE_WEIGHTS,
  shape: ScoreShape = DEFAULT_SCORE_SHAPE,
): number {
  return scoreFromParts(relevance, scoreParts(m, now), w, m.pinned, shape);
}

/**
 * M1-2：per-hit 分量埋点的一行（紧凑元组，字段顺序固定）：
 * `[mem_id, relevance, f, imp, conf, boost]`，数值统一 3 位小数（千分位四舍五入）。
 * 供 M2 离线 NDCG 重算复用「同一批召回的同一组分量」，禁止重跑向量检索。
 */
export type MemDetailRow = [string, number, number, number, number, number];

/**
 * M1-2：把召回排名候选（已按分数倒序）截断为埋点数组。
 * `limit` = `min(topK, evolution.sample_top_n)`，条数严格 = `min(scored.length, limit)`。
 * relevance 直接取召回阶段算好的值；四分量由 `scoreParts` 提供（与 scoreMemory 同源，逐位一致）。
 */
export function buildMemsDetail(
  scored: Array<{ m: Memory; relevance: number }>,
  now: number,
  limit: number,
): MemDetailRow[] {
  const round3 = (v: number): number => Math.round(v * 1000) / 1000;
  return scored.slice(0, Math.max(0, limit)).map(({ m, relevance }) => {
    const p = scoreParts(m, now);
    return [m.mem_id, round3(relevance), round3(p.f), round3(p.imp), round3(p.conf), round3(p.boost)];
  });
}

/**
 * 批次60（A 方案）query 覆盖率：query 的 token 有多少比例在该条正文里出现过。
 * 为什么需要它：纯余弦的分母含正文模长，长文被系统性稀释——在真实 2911 条账本上实测
 * （`node tools/eval-recall.mjs`），长文（>1500 字）Recall@5 仅 1.6%、中位排名 986，
 * 短文（<500 字）46.3%、中位排名 13。也就是「写得越详细，越搜不到自己」。
 * 覆盖率与余弦互补：余弦看「整体像不像」，覆盖率看「提问里的概念被覆盖了多少」。
 */
export function tokenCoverage(queryTokens: Iterable<string>, docTokens: Set<string>): number {
  let total = 0;
  let hit = 0;
  for (const t of queryTokens) {
    total += 1;
    if (docTokens.has(t)) hit += 1;
  }
  return total === 0 ? 0 : hit / total;
}

/**
 * REQ-013 / C3：加权覆盖率——标识符（路径/符号/ID）权重 3、普通词权重 1（借鉴 Hindsight 精确词加权）。
 * 无标识符时与 tokenCoverage 逐字一致（普通词权重恒 1），保证既有行为不变；含标识符时才拉开差距。
 * 与 fuseRelevance 组合使用（λ 不变），只作打分修正项，不新增召回模式（recallModes.ts 单一真源不动）。
 */
export function tokenCoverageWeighted(queryTokens: Iterable<string>, docTokens: Set<string>): number {
  let total = 0;
  let hit = 0;
  for (const t of queryTokens) {
    const w = isIdentifierToken(t) ? 3 : 1;
    total += w;
    if (docTokens.has(t)) hit += w;
  }
  return total === 0 ? 0 : hit / total;
}

/**
 * 默认融合强度（A 方案）。λ=0 退化为纯余弦（旧行为，可回退）；λ=1 退化为纯覆盖率。
 * 取值依据见 specs/tasks/RECALL-SCORE-FIX.md：用 leave-one-out 评测扫 0.2–0.8，
 * 但该评测天然偏袒覆盖率（query 取自本条目正文），故不取饱和值，留 40% 余弦语义权重。
 */
export const RELEVANCE_FUSION_LAMBDA = 0.6;

/**
 * 相关度融合：cos^(1-λ) × coverage^λ（几何平均，两项都在 [0,1] 内）。
 * λ=0 时**逐字返回传入的 cosine**——保证一键回退到旧口径，也让既有测试可原样对照。
 * 任一项为 0 则整体为 0：没有共有词就不该凭空得高分（与回显「无命中词不高亮」同一口径）。
 */
export function fuseRelevance(
  cosineValue: number,
  coverage: number,
  lambda: number = RELEVANCE_FUSION_LAMBDA,
): number {
  if (lambda <= 0) return cosineValue;
  const c = Math.max(0, Math.min(1, cosineValue));
  const v = Math.max(0, Math.min(1, coverage));
  if (c <= 0 || v <= 0) return 0;
  return Math.pow(c, 1 - lambda) * Math.pow(v, lambda);
}

/** 便捷封装：直接用 query / 正文原文算融合相关度（tokenize 与召回打分同源）。 */
export function fusedRelevanceOf(
  query: string,
  content: string,
  cosineValue: number,
  lambda: number = RELEVANCE_FUSION_LAMBDA,
): number {
  if (lambda <= 0) return cosineValue;
  const qTokens = new Set(tokenize(query));
  return fuseRelevance(cosineValue, tokenCoverage(qTokens, new Set(tokenize(content))), lambda);
}

/** pinned 免检：直接进候选集（17.8 第一层 / AC-03） */
export function hardFilter(m: Memory): boolean {
  // 批次61 GAP-1（规格 A4）：墓碑与合并影子必须在最前排除，且优先于 pinned 免检——
  // 否则「已删除」或「已并入摘要」的原始行仍会作为命中出现（与摘要行重复，且让用户看到已删内容）。
  if (m.deleted) return false;
  if (m.merged_into) return false;
  if (m.pinned) return true;                          // 免检直进候选
  if (m.confidence !== undefined && m.confidence <= 0.05) return false;
  return m.decay_class === 'hot' || m.decay_class === 'warm'; // 默认只扫 Hot/Warm（AC-11）
}

/**
 * 17.7 层迁移单条判定（返回新 decay_class 或 null = 不变）。
 * locked/pinned 只豁免降级方向；升级（命中/恢复/强化）不受 locked 影响（17.4：在线召回正常参与）。
 */
export function classifyLayer(m: Memory, now: number, halfLifeOverride?: number): DecayClass | null {
  if (m.locked || m.pinned) return null; // AC-04：锁定/置顶不参与自动迁移
  const last = m.last_access_time ?? m.created_at;
  const ageDays = (now - last) / DAY;
  const f = freshnessOf(m, now, halfLifeOverride);
  const conf = m.confidence ?? 0.5;

  switch (m.decay_class) {
    case 'hot':
      if (ageDays > 3) return 'warm';
      return null;
    case 'warm':
      if (ageDays > 30 || f < 0.1 || conf < 0.3) return 'cold';
      return null;
    case 'cold':
      // freshnessOf 已钳制 ≥0.05：钳制值触底 = 真实新鲜度 ≤0.05
      if (f <= CLAMP.freshness && ageDays > 90) return 'dormant';
      return null;
    default:
      return null; // archived/dormant 只能被显式找回（恢复操作），不自动迁
  }
}

/** 「忘记这条」= 降权不删除（17.3 / AC-05） */
export function forgetOne(m: Memory): Memory {
  return {
    ...m,
    confidence: Math.max(0, (m.confidence ?? 0.5) - 0.2),
    importance: Math.max(0, (m.importance ?? 0.5) - 0.1),
    decay_class: m.decay_class === 'hot' ? 'warm' : 'cold',
    version: m.version + 1,
  };
}

/** 「恢复」= 从 Cold/Archived/Dormant 拉回 Warm（17.3 / AC-06） */
export function restoreOne(m: Memory, now: number): Memory {
  return {
    ...m,
    confidence: Math.min(1, (m.confidence ?? 0.5) + 0.1),
    decay_class: 'warm',
    last_access_time: now,
    version: m.version + 1,
  };
}

/** 「记住这条」= 提升优先级进 Hot（17.3） */
export function reinforceOne(m: Memory, now: number): Memory {
  return {
    ...m,
    importance: Math.min(1, (m.importance ?? 0.5) + 0.1),
    confidence: Math.min(1, (m.confidence ?? 0.5) + 0.1),
    reinforce_count: (m.reinforce_count ?? 0) + 1,
    last_access_time: now,
    decay_class: 'hot',
    version: m.version + 1,
  };
}

/** buildSummary 结果：null = 条件不满足；ok:false = 质量门拦截（原文保持不动） */
export type SummaryBuildResult =
  | { ok: true; summary: Memory; originals: Memory[] }
  | { ok: false; reason: string }
  | null;

/**
 * 17.9 合并组 → 摘要记忆（importance 取最高、merged_from 记来源、原文降 Cold 保留；失败不影响原文）
 * 批次10：自动摘要与手动写入共用 L0→L1 质量门——成员内容与聚合产物都必须过门，
 * 否则跳过合并（原文不降级、不删除），由周期审计记录拦截原因。
 * 批次41-B：摘要行与写入路径同字段口径（`sha256` + `embedding` 都在这里算出来，纯函数、无 I/O）。
 */
export function buildSummary(group: Memory[], now: number): SummaryBuildResult {
  if (group.length < 3) return null; // 17.9 触发条件：≥3 条相似
  // 跨项目/跨团队/跨租户绝不合并（摘要会继承首个成员的归属，混组会造成数据串档）
  const scope = group[0];
  const sameScope = group.filter(
    (m) => m.project_id === scope.project_id
      && m.team_id === scope.team_id
      && m.enterprise_id === scope.enterprise_id,
  );
  if (sameScope.length !== group.length) return null;
  const keepLocked = sameScope.filter((m) => !m.locked);  // 锁定原文不参与合并
  if (keepLocked.length < 3) return null;

  const snippets: string[] = [];
  for (const m of keepLocked) {
    const q = checkL0ToL1Quality(m.content ?? '');
    if (!q.ok) return { ok: false, reason: `成员内容未通过质量门：${q.reason}` };
    snippets.push(q.content!.slice(0, 20));
  }
  const composed = `【摘要】${snippets.join(' / ')}`;
  const gate = checkL0ToL1Quality(composed);
  if (!gate.ok) return { ok: false, reason: `摘要聚合内容未通过质量门：${gate.reason}` };

  const maxImp = Math.max(...keepLocked.map((m) => m.importance ?? 0.5));
  const contentL1 = gate.content!;
  // 批次28-C：摘要行曾打 layer:'L3' 且不带 content_l1/refined_by —— 未接 LLM 的本地摘要
  // 却以深层身份出现，正是「没有 LLM 却有 L2-L6」的直接来源之一。本地合成属 L1 产物：
  // layer=L1、正文落 content_l1、refined_by=stub，与写入路径同一口径。
  // 批次41-B（评审 P1-4 的另一半）：同一口径还包括**sha256 与语义向量**——摘要行此前既不落
  // sha256 也不带 embedding，于是语义召回对它恒 0 分、按 sha256 查重永远匹配不到它、
  // reconcile 把它判成「缺失」（违反需求规格书 §2.2 不变量 7「向量源自 L1」）。
  // 与 memories.ts 写入路径同源：sha256 取行上报正文（这里 = L1），向量取 content_l1。
  const summary: Memory = {
    mem_id: `sum_${ulid(now)}`,
    project_id: keepLocked[0].project_id,
    enterprise_id: keepLocked[0].enterprise_id,
    team_id: keepLocked[0].team_id,
    category: keepLocked[0].category,
    layer: 'L1',
    content: contentL1,
    content_l1: contentL1,
    layer_specs: { L1: `v1:${layerSpecOf('L1').name}` },
    refined_by: 'stub',
    decay_class: 'warm',
    pinned: false,
    locked: false,
    importance: maxImp,
    confidence: 0.6,
    merged_from: keepLocked.map((m) => m.mem_id),
    layers_generated_at: now,
    quality_gate_v: QUALITY_GATE_VERSION,
    sha256: sha256hex(contentL1),
    embedding: embedSync(contentL1, DEFAULT_VECTOR_DIM),
    version: 1,
    created_at: now,
  };
  // 原文保留：降 Cold，不删除（AC-09）
  const originals = keepLocked.map((m) => ({
    ...m, decay_class: 'cold' as DecayClass, merged_into: summary.mem_id, version: m.version + 1,
  }));
  return { ok: true, summary, originals };
}

export interface ForgettingCycleReport {
  freshness_updated: number;
  migrated: number;
  summaries_created: number;
  /** 批次10：被 L0→L1 质量门拦下的合并组数（原文保持原状） */
  summaries_filtered: number;
  merged_originals: number;
  /** 本轮真实清掉向量索引副本并写回的冷层行数（无 vector 后端时为 0；7 天内对同一行幂等） */
  compressed: number;
  /** 批次48 A17：参数页「保留时长」全局阈值触发、真实归档的行数（无该配置时为 0） */
  archived: number;
  /**
   * 批次61 GAP-2（AC B4）：窗口内的 recall / verdict 只读聚合。
   * 只作观测与告警：**不参与打分、不参与层迁移**（写入路径不变）。
   * 读取失败时 ok:false + error 如实上报，净化照常跑完——读审计失败不得阻断遗忘。
   */
  signal_summary?: FeedbackSignalRead;
  request_id: string;
}

export interface ForgettingOptions {
  /** AC-14：自动策略可关闭 */
  enabled?: boolean;
  /** 是否执行冷压缩（17.10 每周） */
  weeklyCompress?: boolean;
  /**
   * 批次41-B：向量索引。给了它，摘要行落库后同步行 upsert（与写入/补炼/重建路径一致）；
   * 不给则只写行上的 `embedding`（纯函数测试、无向量后端的调用方）——行上是真向量，
   * 语义召回（读 `m.embedding`）照常命中，缺的只是那份可丢弃的索引。
   */
  vector?: VectorBackend;
  /**
   * 批次46-2：项目隔离。传入非空项目 ID 时，本轮三处 listMemories 都只扫该项目；
   * **缺省 = 全库**，main.ts 每 6h 的生产调度行为一字不变。
   */
  projectId?: string;
  /** 批次48 A17：参数页「遗忘速度」全局半衰期（天）；行上 half_life_days 优先 */
  halfLifeDays?: number;
  /** 批次48 A17：参数页「保留时长」全局归档阈值（天）；到龄且未锁定/置顶的行转 archived */
  autoArchiveDays?: number;
  /** 批次48 A17：参数页「重要程度=locked」→ 全局豁免后台遗忘任务（只写 skipped 审计） */
  exemptAll?: boolean;
  /**
   * 批次46-2：true = 只演算，不 putMemory / appendAudit / vector.upsert|remove。
   * 计数照常演算（诚实反映「若真实执行会发生什么」），缺省 = 原有真实落库行为。
   * 演算按**当前账本快照**进行，本轮内尚未落库的降档结果不计入压缩演算；
   * 真实执行以落库后状态为准，二者可能不同，`coreGcFull` 的 note 如实说明。
   */
  dryRun?: boolean;
  /**
   * ECHO-LOOP v2（E2）：utility 冷热提示。只有 `growth:v1.echo.projection='active'` 时由调用方传入；
   * 缺省 undefined → 层迁移逐字走年龄口径（与改造前完全一致）。
   * 给了提示时：utility 裁决优先；14 天内被 utility 升温过的条目不允许年龄口径再降回 cold（防抖）。
   */
  utility?: Map<string, { ewma: number; independent: number; upgraded_at: number | null }>;
}

/**
 * 17.9「相似」判据：同行语义向量的余弦相似度阈值。
 * hash bag-of-words 起步向量下同主题碎片通常 ≥0.8，取 0.75 留出分词/浮点余量；
 * 与 15.3 冷层补查阈值 0.85 同族但更宽松——合并针对同主题碎片，不是精确召回。
 * 聚合产物仍要过 buildSummary 的 L0→L1 质量门，噪声不会因此被写进账本。
 */
export const MERGE_SIM_THRESHOLD = 0.75;

/** 行上向量优先；历史行缺向量时按 L1 正文现算（纯函数、不落盘，维度与写入路径一致） */
function vectorOf(m: Memory): number[] {
  if (m.embedding && m.embedding.length > 0) return m.embedding;
  return embedSync(m.content_l1 ?? m.content, DEFAULT_VECTOR_DIM);
}

/**
 * 17.9 重复识别：桶内按语义相似度聚类。以簇种子为中心做单遍贪心（不做链式传递，
 * 避免 A~B、B~C 但 A≁C 时被串成一组造成语义漂移）；按 mem_id 排序保证结果可复现。
 * 零向量（无正文历史行）与任何向量相似度都是 0，不会被误并。
 */
export function clusterSimilar(mems: Memory[], threshold = MERGE_SIM_THRESHOLD): Memory[][] {
  const sorted = [...mems].sort((a, b) => a.mem_id.localeCompare(b.mem_id));
  const vectors = new Map(sorted.map((m) => [m.mem_id, vectorOf(m)]));
  const used = new Set<string>();
  const clusters: Memory[][] = [];
  for (const seed of sorted) {
    if (used.has(seed.mem_id)) continue;
    const seedVec = vectors.get(seed.mem_id)!;
    const cluster = [seed];
    used.add(seed.mem_id);
    for (const m of sorted) {
      if (used.has(m.mem_id)) continue;
      if (cosine(seedVec, vectors.get(m.mem_id)!) >= threshold) {
        cluster.push(m);
        used.add(m.mem_id);
      }
    }
    clusters.push(cluster);
  }
  return clusters;
}

export interface ArchivePassOptions {
  /** 参数页「保留时长」全局归档阈值（天）；未配置/非正数 = 不归档（与旧行为一致） */
  autoArchiveDays?: number;
  /** 项目隔离（与 runForgettingCycle 同口径；缺省 = 全库） */
  projectId?: string;
  /** true = 只演算计数，不落库 */
  dryRun?: boolean;
}

/**
 * 批次48 A23.2：到龄归档**单独成趟**（供 cron 的 archive 任务独立驱动）。
 * 与中间层迁移/合并拆开的原因：旧实现把归档塞在 6h 遗忘周期里，若 cron 再按「每月 1 日」
 * 单独跑归档，同一 tick 会出现两处归档（双跑）。拆开后：
 *   · runForgettingCycle 仍在被调用时支持 autoArchiveDays（内部调用本函数，行为不变）；
 *   · 调度器只把 autoArchiveDays 交给 archive 任务，decay 任务不再顺带归档。
 * 幂等：已 archived/dormant、locked/pinned/merged_into 的行不动（重复调用不会重复计数）。
 */
export async function archiveAgedMemories(
  storage: StorageBackend, now: number, opts: ArchivePassOptions = {},
): Promise<number> {
  const days = opts.autoArchiveDays;
  if (typeof days !== 'number' || days <= 0) return 0;
  const listFilter: Filter = opts.projectId ? { project_id: opts.projectId } : {};
  const current = await storage.listMemories(listFilter);
  let archived = 0;
  for (const m of current) {
    if (m.locked || m.pinned || m.merged_into) continue;
    if (m.decay_class === 'archived' || m.decay_class === 'dormant') continue;
    if ((now - m.created_at) / DAY <= days) continue;
    if (opts.dryRun !== true) await storage.putMemory({ ...m, decay_class: 'archived', version: m.version + 1 });
    archived++;
  }
  return archived;
}

/** 17.10 一轮生命周期任务：新鲜度计算 → 层迁移 → 重复识别合并 → 冷压缩。
 * 不阻塞用户交互（纯内存计算 + 账本写回，不调用 LLM）；锁定项跳过；结果全审计。
 */
export async function runForgettingCycle(
  storage: StorageBackend,
  now: number,
  opts: ForgettingOptions = {},
): Promise<ForgettingCycleReport> {
  const request_id = `req_${ulid(now)}`;
  const dryRun = opts.dryRun === true;
  // 批次46-2：项目隔离。缺省为空对象 → 与原先 listMemories({}) 完全等价（main.ts 调度行为不变）。
  const listFilter: Filter = opts.projectId ? { project_id: opts.projectId } : {};
  const report: ForgettingCycleReport = {
    freshness_updated: 0, migrated: 0, summaries_created: 0, summaries_filtered: 0,
    merged_originals: 0, compressed: 0, archived: 0, request_id,
  };
  if (opts.enabled === false) {
    if (!dryRun) await auditWrite(storage, request_id, 'gc', { skipped: true, reason: 'auto_policy_disabled' }, now);
    return report; // AC-14：可关闭
  }
  // 批次48 A17：参数页「重要程度 = 锁定」→ 全局豁免后台任务（17.6 承诺；只写 skipped 审计）
  if (opts.exemptAll) {
    if (!dryRun) await auditWrite(storage, request_id, 'gc', { skipped: true, reason: 'global_importance_locked' }, now);
    return report;
  }

  const mems = await storage.listMemories(listFilter);
  report.freshness_updated = mems.length;

  // 1) 层迁移（locked/pinned 豁免在 classifyLayer 内）
  // E2：`utility` 提示存在时，utility 裁决优先（hot→warm→cold / cold→warm），
  // 且 14 天内被 utility 升温过的条目不再被年龄口径降回 cold——否则 02:00 的衰减会把白天的升温抵消。
  for (const m of mems) {
    const hint = opts.utility?.get(m.mem_id);
    let next: DecayClass | null = hint
      ? utilityTargetClass({
        decay_class: m.decay_class, ewma: hint.ewma, independent: hint.independent,
        locked: m.locked, pinned: m.pinned,
      })
      : null;
    if (next === null) {
      const aged = classifyLayer(m, now, opts.halfLifeDays);
      const upgradedRecently = hint?.upgraded_at != null
        && now - hint.upgraded_at < UTILITY_UPGRADE_GUARD_MS;
      next = upgradedRecently && aged === 'cold' ? null : aged;
    }
    if (next && next !== m.decay_class) {
      // 批次46-2：dryRun 只演算计数，不落库（计数仍诚实反映「会迁移几条」）
      if (!dryRun) await storage.putMemory({ ...m, decay_class: next, version: m.version + 1 });
      report.migrated++;
    }
  }

  // 1.5) 批次48 A17/A23.2：参数页「保留时长」→ 全局归档阈值，逻辑在 archiveAgedMemories
  // （cron 的 archive 任务也调用同一函数；调度器不会把该参数传给 decay，避免同一轮双跑）。
  // 未配置（undefined）时整段不执行 —— 与旧行为一字不差，只有用户显式保存保留时长才改变调度结果。
  report.archived = await archiveAgedMemories(storage, now, {
    autoArchiveDays: opts.autoArchiveDays, projectId: opts.projectId, dryRun,
  });

  // 2) 重复识别合并（17.9：同实体/主题「相似」≥3 → 摘要）
  // 批次42 阶段4：原按内容前 8 字符分组只是字符串前缀近似 —— 前缀相同但主题无关的行会被
  // 硬凑成一组，同主题换措辞的行又永远聚不到一起。现按行上语义向量的余弦相似度聚类（clusterSimilar）。
  // 分桶键必须含租户/团队/项目/类别：跨归属绝不合并（摘要继承首条归属，混组会串档），
  // buildSummary 内还有一道同归属二次校验。auto_merge=false 的类别不自动合并
  //（17.6；'cautious' 暂按不自动合并处理，需人工确认）。
  const live = (await storage.listMemories(listFilter)).filter((m) => !m.merged_into && !m.locked);
  const buckets = new Map<string, Memory[]>();
  for (const m of live) {
    if (policyFor(m.category).auto_merge !== true) continue;
    const key = [m.enterprise_id, m.team_id, m.project_id, m.category].join('\u0000');
    buckets.set(key, [...(buckets.get(key) ?? []), m]);
  }
  const filterReasons: string[] = [];
  for (const bucket of buckets.values()) {
    for (const group of clusterSimilar(bucket)) {
      if (group.length < 3) continue; // 17.9 触发条件：≥3 条相似
      const built = buildSummary(group, now);
      if (!built) continue;
      if (!built.ok) {
        report.summaries_filtered++;
        filterReasons.push(built.reason);
        continue;
      }
      // 批次46-2：dryRun 全程零写入（摘要行 / 向量索引 / 原文都不落盘），计数照常演算
      if (!dryRun) {
        await storage.putMemory(built.summary);
        // 批次41-B：摘要行也要进向量索引（与 memories.ts 写入路径同口径：按 content_l1 建索引）
        if (opts.vector) {
          await opts.vector.upsert(built.summary.mem_id, built.summary.content_l1!, {
            project_id: built.summary.project_id, layer: 'L1',
          });
        }
        for (const o of built.originals) await storage.putMemory(o);
      }
      report.summaries_created++;
      report.merged_originals += built.originals.length;
    }
  }

  // 3) 冷压缩（17.10 每周）：真实移除冷层在向量索引里的副本，降低索引内存占用。
  // 行上 embedding 一律保留 —— agent.ts 冷层补查读行上向量（§2.2 不变量 7「向量源自 L1」），
  // fieldBackfill（41-T）还会把缺向量的行判「缺失」并回填；清行上向量等于制造假删 + 反复回填。
  // 磁盘正文压缩（L0 分库 / 冷表折叠）尚未落地，此处不假装做了：见 specs/demo-data-baseline.md。
  // 只有给了 vector 后端才有可压缩对象；没后端时 compressed 诚实为 0，不拿冷层行数冒充成绩。
  if (opts.weeklyCompress && opts.vector) {
    const colds = (await storage.listMemories(listFilter)).filter(
      (m) => m.decay_class === 'cold' || m.decay_class === 'archived' || m.decay_class === 'dormant',
    );
    for (const m of colds) {
      // 幂等：7 天内已压过的行不重复 remove / 不重复计数 / 不重复写回（与每周调度同频）
      if (m.compressed_at !== undefined && now - m.compressed_at < 7 * DAY) continue;
      // 批次46-2：dryRun 不清索引、不写回；无 vector 后端时整个分支不进入，compressed 诚实为 0
      if (!dryRun) {
        await opts.vector.remove(m.mem_id);
        await storage.putMemory({ ...m, compressed_at: now, version: m.version + 1 });
      }
      report.compressed++;
    }
  }

  if (dryRun) return report; // 零审计：演算未落审计，不伪造回执（沿用 D5-3 口径）
  // 批次61 GAP-2（AC B4）：只读聚合 recall / verdict 审计，写进 gc 审计供生长页观测。
  // 读失败不阻断（readFeedbackSignals 内已兜住异常）；本段不参与打分与迁移，写入路径不变。
  report.signal_summary = await readFeedbackSignals(storage, now);
  await auditWrite(storage, request_id, 'gc', {
    ...report, task: 'forgetting_cycle', weeklyCompress: opts.weeklyCompress === true,
    ...(filterReasons.length > 0 ? { summary_filter_reasons: filterReasons.slice(0, 10) } : {}),
  }, now);
  return report;
}

async function auditWrite(
  storage: StorageBackend, request_id: string, action: AuditAction,
  detail: Record<string, unknown>, now: number,
): Promise<void> {
  const rec: AuditRecord = {
    request_id, action, ts: now, detail,
  };
  await storage.appendAudit(rec);
}
