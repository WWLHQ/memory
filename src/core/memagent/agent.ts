// createMemAgent（§1 入口）：内核装配 + 9 核心API + 全动作审计（§3.2）
import { EVIDENCE_THIN_RULE } from './evidenceThin.ts';
import { MemAgentError } from './errors.ts';
import { routeProxy } from './llm.ts';
import { coreBrowse, coreFeedback, coreGc, coreGcFull, coreMemoryOp, coreWrite } from './memories.ts';
import { syncDown, syncUp, sha256hex } from './sync.ts';
import { MemoryPendingStore, PendingWrites, type WriteKnobs } from './pendingWrites.ts';
import {
  buildMemsDetail, fuseRelevance, hardFilter, scoreMemory, tokenCoverageWeighted, RELEVANCE_FUSION_LAMBDA,
} from './forgetting.ts';
import { findParamsSnapshot, graphExpandEnabled, growthConfigFromLedger, modeDispatchFromLedger, proxyCapsFromSnapshot, timeIndexEnabled } from './paramsSnapshot.ts';
import { applyDepthGuard, buildConflictNotes } from './recallModeKernel.ts';
import { proxyCostToday } from '../../shared/proxyAccounting.ts';
import { extractQueryTimestamp, hitTimeWindow, TIME_WINDOW_MARGIN_MS, TIME_WINDOW_BONUS } from '../../shared/timeWindow.ts';
// S5-H11/H12：时间索引与实体图扩展（纯函数 + 可选存储端口；关闭时一行不执行）
import {
  filterAsOf, isValidAt, memoryValidity, parseQueryTimestampValue, parseTimeFilterMode, timeCounterparts,
  type TimeFilterInfo,
} from './timeIndex.ts';
import type { GraphExpansionInfo } from './entityGraph.ts';
import {
  BACKGROUND_MAX_TOKENS, CHARS_PER_BUDGET_UNIT, computeRecallSavings, estTokens, normalizeUnitPrice,
  selectRecallBackground,
} from './recallInsight.ts';
import { cosine, embedSync, tokenize, DEFAULT_VECTOR_DIM } from './vector.ts';
// E6 收尾：画像注入召回（默认关；只作背景、不参与排序/[n]，硬上限 200t）
import {
  PROFILE_INJECT_MAX_STATEMENTS, PROFILE_INJECT_MAX_TOKENS, readLatestUserProfile,
} from './echoProfileCard.ts';
// P1-8′：正文 tokenSet 缓存——把 5686 条候选的 tokenize+Set 从每次召回的热路径移走。
// 失效绑正文原文相等（不是有损哈希），命中与分数逐条不变；详见 docTokenSet.ts。
import { docTokenSet } from './docTokenSet.ts';
// 阶段C（2026-12-03）：混合召回唯一接线点。未注入 / enabled=false 时本分支一行不执行，
// 全部既有打分、分层、熔断、影子探测、三系统审计逐字不变。
import { DEFAULT_HYBRID_RANK_CONFIG, DEFAULT_HYBRID_COARSE_TOP_K, blendUnrankedRel, hybridRelevance, sparseDot } from './hybridRank.ts';
import { matchedTerms } from './hitHighlight.ts';
import { buildSupersedeHit, mergeSupersededHits, probeSupersededTargets } from './recallSupersede.ts';
import { isConcreteMode, modeSpec, modeWeights, normalizeScene, resolveMode, type LayerKey, type ModeDispatchConfig } from './recallModes.ts';
import type { RecallWeights } from '../../shared/growthConfig.ts';
import { LEGACY_SCORE_SHAPE } from '../../shared/growthConfig.ts';
// ECHO-LOOP v2（E2）：效用分只做 ±0.03 有界加分 + 5% 探索流量；projection!=active 时一行不执行。
import { isExploreRecall, utilityBonus, utilityHintsForRecall } from './echoUtility.ts';
import type { L0BlobStore } from './l0Store.ts';
import { ulid } from './ulid.ts';
import { createPersonalApi, selectPersonalRecall } from './personal.ts';
import type { PersonalApi } from './personal.ts';
import type {
  AuditRecord, BrowseResult, DiscoverReq, DiscoverResult, DiscoverSignal, FeedbackKind, FeedbackResult, Form,
  GcFullReport, GcFullReq, GcReq, GcReport,
  Hit, L0AccessRequest, L0AccessRequestResult, L0AdminPort, L0GrantReq, L0GrantResult, L0GrantView, L0HeartbeatResult,
  HybridEmbedding,
  L0MigrationResult, L0RequestView, L0UnlockReq, L0UnlockResult, L0VaultStatus,
  LogItem, LogPage, LogReq, MemAgent, MemAgentOptions, MemAgentSeedHooks, MemOp, MemOpPatch, MemOpResult, MemReq, Memory, Pref, RecallReq,
  RecallResult, RecallDispatchInfo, RecallSecondaryHint, SyncReq, SyncReport, WriteResult,
} from './types.ts';

/** form 能力矩阵（19.9 R⑥ / 19.10）：proc 信号仅本地端可用 */
const SIGNAL_CAPABILITY: Record<DiscoverSignal, Form[]> = {
  mcp: ['desktop', 'web', 'mobile', 'mac', 'linux', 'cli'],
  proc: ['desktop', 'mac', 'linux', 'cli'],   // web/mobile 不渲染"扫本机进程"
  hb: ['desktop', 'web', 'mobile', 'mac', 'linux', 'cli'],
  manual: ['desktop', 'web', 'mobile', 'mac', 'linux', 'cli'],
};

/** 召回预算（2.4.1）：soft 1500 / warn 2000 / hard 3000 */
const BUDGET = { soft: 1500, warn: 2000, hard: 3000 } as const;

/** A5：次模式参考摘要上限（§2.4.3「次模式 ≤200t」） */
const SECONDARY_MAX_TOKENS = 200;

/**
 * 证据不足（evidence_thin）判定口径（档位B 2026-11-22）：用纯相关度 relevance，不用 score。
 * 理由：score = relevance × 四分量乘数，而 importance 99.5% / half_life_days 100% /
 * confidence 74% 缺失让乘数中位塌到 0.774，把 82.3% 的相关命中误判成 thin（真零命中仅 5.3%）。
 * relevance 不受字段缺失污染；真实账本模拟：score<0.3 → 61.4%，relevance<0.3 → 4.0%。
 * scored 为空（零命中）时 every=true 仍判 thin，与旧口径一致；不触碰打分与排序逻辑。
 */
export const EVIDENCE_THIN_RELEVANCE = 0.3;
export function isEvidenceThin(scored: ReadonlyArray<{ relevance: number }>): boolean {
  return scored.every((s) => s.relevance < EVIDENCE_THIN_RELEVANCE);
}

export function createMemAgent(opts: MemAgentOptions): MemAgent & MemAgentSeedHooks {
  const { form, account, llm, vector, storage } = opts;
  // 批次44-D4：写入落盘兜底队列。缺省内存实现（进程内不丢），桌面可注入 FilePendingStore 持久化。
  const pending = new PendingWrites(opts.pending ?? new MemoryPendingStore());
  /** 第一轮个人记忆：与 Memory 主表完全独立的存储端口（未注入 = 诚实不可用，召回零改变） */
  const personal: PersonalApi = createPersonalApi({
    store: opts.personal,
    owner: account.user_id,
    form,
    enterprise_id: account.enterprise_id,
    team_id: account.team_id,
    appendAudit: (a) => storage.appendAudit(a),
  });

  function newRequestId(): string {
    return `req_${ulid()}`;
  }

  /** 单记忆操作（17.3/P4）：locked 约束 + 钳制 + 版本 + 审计，端壳状态变更唯一通道；client=调用方身份随审计落账本 */
  async function memoryOp(mem_id: string, op: MemOp, patch?: MemOpPatch, client?: string): Promise<MemOpResult> {
    return coreMemoryOp(mem_id, op, { storage, vector, request_id: newRequestId(), now: Date.now(), client }, patch);
  }

  /** 用户反馈（17.4）：trust_delta 内核计算（confirm +0.1 / reject −0.05 / disputed 挂裁决） */
  async function feedback(
    mem_id: string,
    kind: FeedbackKind,
    meta?: { rating?: number; comment?: string; client?: string; recall_id?: string },
  ): Promise<FeedbackResult> {
    return coreFeedback(mem_id, kind, {
      storage, request_id: newRequestId(), now: Date.now(),
      rating: meta?.rating, comment: meta?.comment, client: meta?.client,
      recall_id: meta?.recall_id,
    });
  }

  async function audit(
    request_id: string, action: AuditRecord['action'], detail: Record<string, unknown>,
    extra: { agent?: string; project_id?: string; user_id?: string } = {},
  ): Promise<void> {
    await storage.appendAudit({
      request_id, action, form, agent: extra.agent, project_id: extra.project_id,
      // 归属：租户始终取内核账号；user_id 只有调用方显式给出才写（缺省 = 本机共享动作）。
      // 这样成员读审计时不会因为「没有 user_id」被判成他人数据。
      enterprise_id: account.enterprise_id,
      team_id: account.team_id,
      user_id: extra.user_id, ts: Date.now(), detail,
    });
  }

  /**
   * 批次44-D5-4：会话工作记忆视图（scope='session'）。
   * 不走向量：按 session_id 精确过滤 → created_at 倒序 → 最近 top_k 条 → 3000t 硬熔断。
   * 不注入项目背景（避免别会话内容借道回灌）；历史行无 session_id 一律不进视图。
   * 审计 / 省量 / 命中计数沿用与项目召回同一口径，便于回显与监控不出现两套数字。
   */
  async function sessionRecall(req: RecallReq, request_id: string, now: number): Promise<RecallResult> {
    const sid = req.session_id?.trim();
    if (!sid) throw new MemAgentError('E_VECTOR', 'scope=session 必须提供非空 session_id');
    const topK = req.top_k ?? 5;
    if (!Number.isInteger(topK) || topK < 1 || topK > 14) {
      throw new MemAgentError('E_VECTOR', 'top_k 须在 1–14');
    }
    const all = await storage.listMemories({ project_id: req.project_id });
    // 新旧会话主键兼容：canonical `ses_` 可解析到旧 `agent:file`；两套 ID 都参与精确匹配。
    const resolved = opts.sessionRefResolver?.(sid) ?? null;
    const sessionIds = new Set<string>([sid]);
    if (resolved?.session_id) sessionIds.add(resolved.session_id);
    if (resolved?.legacy_key) sessionIds.add(resolved.legacy_key);
    const candidates = all
      .filter((m) => m.session_id !== undefined && sessionIds.has(m.session_id) && !m.deleted && !m.merged_into)
      .sort((a, b) => (b.created_at - a.created_at) || b.mem_id.localeCompare(a.mem_id));
    const limited = candidates.slice(0, topK);
    const preCapTokens = limited.reduce((n, m) => n + estTokens(m.content), 0);
    // 硬熔断：会话视图没有语义分数，按「最近优先」从尾部丢弃（确定性，不按 score 排序）
    const kept = [...limited];
    let payload_tokens = preCapTokens;
    while (payload_tokens > BUDGET.hard && kept.length > 0) {
      const dropped = kept.pop()!;
      payload_tokens -= estTokens(dropped.content);
    }
    const hits: Hit[] = kept.map((m) => ({
      mem_id: m.mem_id, content: m.content, layer: m.layer, decay_class: m.decay_class,
      pinned: m.pinned, locked: m.locked,
      score: 0, // 未做语义相关度计算，0 是诚实值，不冒充相关度
      evidence_ref: `l0:${m.mem_id}`,
      ...(m.reinforce_count !== undefined ? { reinforce_count: m.reinforce_count } : {}),
    }));
    const background = { items: [], tokens: 0, candidates: 0 };
    const savings = computeRecallSavings({ memories: all, hits, background, preCapTokens });
    const budgetStatus = payload_tokens >= BUDGET.hard ? 'fused' : payload_tokens >= BUDGET.warn ? 'warn' : 'ok';
    const result: RecallResult = {
      hits, payload_tokens, pipeline_llm_tokens: 0,
      budget: { ...BUDGET, status: budgetStatus },
      mode: 'auto',
      // 会话视图不参与模式分流（恒 auto），但契约字段必须存在且为空
      hit_keywords: [],
      secondary_mode_hint: null,
      // A6：会话视图没有分流动作，显式 null——不拿「auto」冒充「已分流到自动」
      dispatch: null,
      request_id,
      scanned_memories: candidates.length,
      background,
      savings,
    };
    for (const h of hits) {
      const m = await storage.getMemory(h.mem_id);
      if (!m) continue;
      // 命中计数回写是纯统计增强（影响 access_count/last_access_time），非召回语义；
      // 跨租户/权限校验失败时不得中断 recall 与审计落盘——降级为 warn 并继续（B-2026-11-22）。
      try { await storage.putMemory({ ...m, access_count: (m.access_count ?? 0) + 1, last_access_time: now }); }
      catch (e) { console.warn('[recall:access-count-backfill] putMemory 失败，不阻断会话视图', { mem_id: h.mem_id, error: String((e as Error)?.message ?? e) }); }
    }
    await audit(request_id, 'recall', {
      query: req.query, hits: hits.length, payload_tokens, scene: req.scene ?? 'default', mode: 'auto',
      scope: 'session', session_id: sid,
      evidence_thin: false, latency_ms: Date.now() - now, pipeline_llm_tokens: 0,
      ...(req.client ? { client: req.client } : {}),
      mems: hits.map((h) => h.mem_id), scanned_memories: candidates.length,
      background_tokens: 0, bg_mems: [], corpus_tokens: savings.corpus_tokens,
      injected_tokens: savings.injected_tokens, saved_tokens: savings.saved_tokens,
      budget_trimmed_tokens: savings.budget_trimmed_tokens,
    }, { project_id: req.project_id, user_id: req.user_id });
    return result;
  }

  async function recall(req: RecallReq): Promise<RecallResult> {
    const request_id = newRequestId();
    const now = Date.now();
    // P1-9 延迟分段埋点（2026-11-23）：只加计时，**不改任何业务分支与取值**。
    // 动因：audit 的 latency_ms 是端到端一段数字（p95 1983ms），无法回答「哪一段吃掉了时间」——
    // 而 P1-8′ 的隔离 A/B（416.8→38.3ms）又只覆盖纯管线，二者对不上时必须能分段看。
    // stage_ms 落 recall 审计 detail；各段之和 ≈ latency_ms（tail 兜住未单独命名的收尾开销）。
    const stage: Record<string, number> = {};
    let stageAt = now;
    const mark = (k: string): void => {
      const t = Date.now();
      stage[k] = t - stageAt;
      stageAt = t;
    };
    // 批次44-D5-4：会话视图走独立非向量分支，项目召回路径一行不改
    if (req.scope === 'session') return sessionRecall(req, request_id, now);
    const topK = req.top_k ?? 5;
    // A10：与 sessionRecall 分支同口径，非整数/越界都明确报错，不靠 slice 静默取整。
    if (!Number.isInteger(topK) || topK < 1 || topK > 14) {
      throw new MemAgentError('E_VECTOR', 'top_k 须为 1–14 的整数');
    }
    // A2（召回模式接线）：唯一裁决入口——手动（5 个具体模式）强制采用；auto/缺省按 scene × 关键词自动分流。
    // 16.5「critical 禁极简」由 resolveMode 内部处理，这里不再手搓，避免两处口径各自漂移。
    // A10：scene 归一化走内核真源 normalizeScene（与 resolveMode 同一份判定），
    // 审计/回显里也只出现合法 scene，不把空串等脏值落进账本。
    const { scene } = normalizeScene(req.scene);
    if (req.mode !== undefined && req.mode !== null && req.mode !== 'auto' && !isConcreteMode(req.mode)) {
      throw new MemAgentError('E_VECTOR', `非法的 mode：${String(req.mode)}（只能是 auto 或 5 个具体模式之一）`);
    }
    // P2-9-③：热更配置由调用方从 growth:v1.mode_dispatch 派生后注入，resolveMode 保持纯函数。
    // 无快照/快照非法 → 不传 config，逐字走内核基线（与改造前行为一致）。
    const pSystemMems = await storage.listMemories({ project_id: 'P_SYSTEM' });
    const growthCfg = growthConfigFromLedger(pSystemMems);
    const dispatchState = modeDispatchFromLedger(pSystemMems);
    mark('growth');
    const snapshot = dispatchState.snapshot;
    const dispatchConfig: ModeDispatchConfig | undefined = snapshot ? {
      minLenZh: snapshot.min_len_zh, minLenEn: snapshot.min_len_en, hitThreshold: snapshot.hit_threshold,
      // 整块已由 shared/normalizeModeDispatch 校验为五模式齐全，这里的强转只是把 Record<string,…> 收窄回枚举键。
      featureWords: Object.fromEntries(Object.entries(snapshot.feature_words).map(([m, w]) => [m, { words: w.words, highConf: w.high_conf }])) as ModeDispatchConfig['featureWords'],
      weights: Object.fromEntries(Object.entries(snapshot.mode_weights).map(([m, w]) => [m, { f: w.w_f, i: w.w_i, c: w.w_c, a: w.w_a }])) as ModeDispatchConfig['weights'],
    } : undefined;
    const resolved = resolveMode({ query: req.query, scene, explicitMode: req.mode, config: dispatchConfig });
    // A2 只做「分流观测」：自动分流到「极简」暂不生效。极简会关掉项目背景与冷层补查，
    // 属 A4 分层改造范围；在分层取用接上之前强行生效，会让存量短查询召回静默变差（A 闸门：既有行为逐条不变）。
    // 显式 minimal 不受影响——它一直是真执行的。分流建议与实际执行的差异，审计里用 mode / applied_mode 各记一份。
    const autoMinimal = resolved.mode === 'minimal' && !isConcreteMode(req.mode);
    const mode = autoMinimal ? 'auto' : resolved.mode;
    const [qvec] = await vector.embed([req.query]);
    mark('embed');
    const all = await storage.listMemories({ project_id: req.project_id });
    mark('list');
    const minimal = mode === 'minimal';

    // S5-H11 时间索引：只有调用方显式 `time_filter='as_of'` 才改变候选集；
    // 参数页开关关闭时明确记 skipped（不假装过滤过），非法参数一律拒绝而不是静默降级。
    const requestedTimeMode = parseTimeFilterMode(req.time_filter);
    if (requestedTimeMode === null) throw new MemAgentError('E_VECTOR', 'time_filter 非法（只接受 off / as_of）');
    let asOfTs: number | null = null;
    let timeSkip: 'disabled' | null = null;
    if (requestedTimeMode === 'as_of') {
      const parsedTs = parseQueryTimestampValue(req.query_timestamp, now);
      if (parsedTs === null) throw new MemAgentError('E_VECTOR', 'query_timestamp 非法（毫秒数或 ISO 时间字符串）');
      if (!timeIndexEnabled(pSystemMems)) timeSkip = 'disabled';
      else asOfTs = parsedTs;
    }
    const timeScope = asOfTs === null ? null : filterAsOf(all, asOfTs);
    const scopeAll = timeScope ? timeScope.kept : all;
    const allById = new Map(all.map((m) => [m.mem_id, m] as const));
    // A4（召回模式接线）：分层取用只对手动模式生效——auto 档的候选集与裁剪顺序保持改造前口径。
    // 模式一旦确定，就带着三张表：selectPriority（谁先被取用）/ trimOrder（超预算先删谁）/ disabledLayers（压根不取）。
    const modeSpecNow = isConcreteMode(req.mode) ? modeSpec(resolved.mode) : null;
    const disabledLayers = modeSpecNow?.disabledLayers ?? [];
    // 批次61 GAP-1：召回打分权重来自 growth:v1（自生长可调），缺省 = 历史常量（逐字不变）。
    // A3（召回模式接线）：手动模式改用该模式的权重向量；auto 档继续走 growth:v1——
    // 默认档是绝大多数调用，不拿一次模式改动推翻自生长出来的召回参数。
    // 字段名不同：recallModes 用 {f,i,c,a}，growthConfig 用 {w_f,w_i,w_c,w_a}，必须显式映射（展开会得 undefined）。
    const hotMw = dispatchConfig?.weights?.[resolved.mode];
    const manualMw = isConcreteMode(req.mode) ? (hotMw ?? modeWeights(resolved.mode)) : null;
    let recallWeights: RecallWeights;
    let weightsSource: 'manual' | 'growth:v1';
    // M1-2：同一份增长配置——既取召回权重（auto 档），也取 evolution.sample_top_n 用于 per-hit 埋点截断。
    // 只读 P_SYSTEM 下的 preference 记录，不做全库扫描（recall 本身已在 p95 1.3s 量级）。
    if (manualMw) {
      recallWeights = { w_f: manualMw.f, w_i: manualMw.i, w_c: manualMw.c, w_a: manualMw.a };
      weightsSource = 'manual';
    } else {
      recallWeights = growthCfg.recall_weights;
      weightsSource = 'growth:v1';
    }
    const sampleTopN = growthCfg.evolution.sample_top_n;
    // 2026-12-05：打分形状（δ 门控 / κ 的 rel 指数）与权重同源于 growth:v1；旧账本无该字段 → 默认新形状。
    //
    // 手动模式（5 个具体模式）保留 **全幅** 形状（LEGACY：δ=1、κ=0）：模式权重本身就是用户的显式排序
    // 偏好——「fact_first = 我要最可信的」「event_replay = 我要最近的」，此时元数据就该主导。
    // 实测依据：δ=0.10 会把 0.15 的置信度差压成 0.015，fact_first 的「高置信旧记忆胜出」直接不成立
    // （recallModeWeights 用例红），等于把 A3 特性做废。auto 档才是「语义应主导」的场景，走新形状。
    const scoreShape = manualMw ? LEGACY_SCORE_SHAPE : growthCfg.score_shape;

    // REQ-013 / C1：从 query 提取本地时区 query_timestamp（零命中回退到「现在」），仅当检测到时间意图时
    // 才对命中时间窗的记忆做温和加权（不打断既有排序；recallModes.ts 单一真源不变）。
    const { ts: queryTs, detected: timeDetected } = extractQueryTimestamp(req.query, new Date(now));

    // 17.8 第一层：硬过滤（pinned 免检直进候选；默认只扫 Hot/Warm，AC-11）
    // A4：手动模式的 disabledLayers（如 minimal 禁 L2/L5）在这一层直接剔除，连候选都不进。
    const candidates = scopeAll.filter((m) => hardFilter(m)
      && (!minimal || m.decay_class === 'hot' || m.decay_class === 'warm')
      && !disabledLayers.includes(m.layer as LayerKey));

    // 17.8 第二层：轻量打分（relevance × 17.5 四分量，pinned +0.15）
    // 批次60（A 方案）：relevance 由「纯余弦」改成「余弦 × query 覆盖率」几何融合。
    // 原因（实测）：纯余弦的分母含正文长度，长文被系统性稀释——真实 2911 条账本上
    // 长文（>1500 字）Recall@5 仅 1.6%、中位排名 986，短文 46.3%、中位排名 13。
    // λ=0 时 fuseRelevance 逐字返回余弦，等于旧行为（见 forgetting.ts 注释与评测脚本）。
    const qTokens = RELEVANCE_FUSION_LAMBDA > 0 ? new Set(tokenize(req.query)) : null;

    // 阶段C 唯一 hybrid 分支：未注入 / enabled=false / provider 无 embedHybrid → 整段跳过，
    // relevance 继续走原 fuseRelevance，后续 scoreMemory / 时间窗 / 影子探测 / 熔断逐字不变。
    let hybridRel: Map<string, number> | null = null;
    let hybridDiag: (ReturnType<typeof hybridRelevance>['diag'] & {
      coarse_rank?: { total: number; embedded: number; skipped: number };
      /** A 方案（2026-12-05）：粗排保底相关度的口径——dense-bge-m3 = 全库语义扫描；hash-cosine = 旧口径 */
      rel_basis?: 'dense-bge-m3' | 'hash-cosine';
      /** 全库语义扫描覆盖到的候选条数（缺失条目会回退 hash 余弦，故可能 < total） */
      dense_covered?: number;
    }) | undefined;
    let coarseBaseRel: Map<string, number> | null = null;
    const hybridOpt = opts.hybrid;
    if (hybridOpt?.enabled && typeof hybridOpt.provider.embedHybrid === 'function') {
      const cfg = hybridOpt.cfg ?? DEFAULT_HYBRID_RANK_CONFIG;
      // 粗排 top-K：只把保底相关度最高的 K 条送 ONNX。背景（2026-12-04 内存事故）：
      // 全库 ~8394 条一次性进模型（512 token 批）→ ORT 原生内存 +1.8GB 且不归还 → 桌面端 2.4GB 卡死。
      const topK = Math.max(1, hybridOpt.coarseTopK ?? DEFAULT_HYBRID_COARSE_TOP_K);

      // ── A 方案（2026-12-05）：全库 bge-m3 余弦粗排 ──
      // 旧口径 baseRel = hash cosine(qvec_hash, m.embedding) × 覆盖率——qvec 是 64 维 hash 向量，
      // 与正文的语义几乎无关，粗排只能靠词面重合，长文与同义改写被系统性排到后面。
      // 新口径：query 先用模型编码一次（持久缓存命中时不跑推理），再对常驻矩阵做全库余弦扫描，
      // 拿真实的语义相似度当保底相关度。三条降级纪律：
      //  1. provider 已降级（denseEnabled=false）→ 不扫描（hash 向量与 bge-m3 矩阵不同量纲）；
      //  2. 扫描结果为空（索引未就绪/重建中）→ 整段回退旧口径，绝不当成「都不相关」；
      //  3. 单条缺失（新写入还没编码）→ 该条回退 hash 余弦，不归 0（与旧实现同一纪律）。
      const denseProvider = hybridOpt.provider as { denseEnabled?: boolean };
      const scanDense = typeof hybridOpt.denseScan === 'function' && denseProvider.denseEnabled !== false
        ? hybridOpt.denseScan
        : null;
      let qHybridFirst: HybridEmbedding | undefined;
      let denseRel: Map<string, number> | null = null;
      if (scanDense) {
        const [qv] = await hybridOpt.provider.embedHybrid([req.query]);
        if (qv && Array.isArray(qv.dense) && qv.dense.length > 0) {
          const scanned = scanDense(qv.dense);
          // size=0 = 索引空（首次启动尚未 reload/预热）→ 视为不可用，回退旧口径
          if (scanned.size > 0) { denseRel = scanned; qHybridFirst = qv; }
        }
        mark('dense-scan');
      }

      const baseRel = new Map<string, number>();
      let denseCovered = 0;
      for (const m of candidates) {
        // 旧口径（hash cosine × 覆盖率）：未扫描到 / 未启用 denseScan 时的唯一来源
        const hashRel = (): number => {
          const cos0 = m.embedding ? cosine(qvec, m.embedding) : 0;
          return qTokens
            ? fuseRelevance(cos0, tokenCoverageWeighted(qTokens, docTokenSet(m.mem_id, m.content)), RELEVANCE_FUSION_LAMBDA)
            : cos0;
        };
        const d = denseRel?.get(m.mem_id);
        if (d !== undefined) {
          denseCovered += 1;
          // **不融合覆盖率**：覆盖率是给 hash 余弦打的补丁（词面噪声大、长文被稀释），
          // 而 bge-m3 余弦本身就是语义度量。若照搬 λ=0.6 的几何融合，覆盖率 0 会把
          // 「同义改写、零共有词」的高语义条目直接乘成 0——语义路的收益当场归零。
          // 硬标识符（错误码/配置键）不靠覆盖率惩罚语义候选，改由下面的词法补选与 sparse 路担保。
          baseRel.set(m.mem_id, d > 0 ? d : 0); // 负余弦按 0 计，与 hybrid dense 路 filter(score>0) 同口径
          continue;
        }
        baseRel.set(m.mem_id, hashRel());
      }
      // 粗排候选：语义 top-K ∪ 词法补选。
      // 只取语义 top-K 会漏掉「query 里有明确错误码、但语义最近的很泛」的硬命中——这些条目
      // 词面覆盖率高、语义分未必进前 16。补选按覆盖率取 top-K/2（覆盖率 0 的排在后面，等于不补），
      // 合并后仍去重；总条数 ≤ 1.5×topK，缓存命中时只多几毫秒词法运算。
      let coarse: Memory[];
      if (denseRel) {
        const byDense = [...candidates]
          .sort((a, b) => (baseRel.get(b.mem_id) ?? 0) - (baseRel.get(a.mem_id) ?? 0) || a.mem_id.localeCompare(b.mem_id))
          .slice(0, topK);
        const picked = new Set(byDense.map((m) => m.mem_id));
        const lexCap = Math.max(1, Math.floor(topK / 2));
        const lexExtra = qTokens
          ? [...candidates]
            .filter((m) => !picked.has(m.mem_id))
            .map((m) => ({ m, cov: tokenCoverageWeighted(qTokens, docTokenSet(m.mem_id, m.content)) }))
            .filter((x) => x.cov > 0)
            .sort((a, b) => b.cov - a.cov || a.m.mem_id.localeCompare(b.m.mem_id))
            .slice(0, lexCap)
            .map((x) => x.m)
          : [];
        coarse = [...byDense, ...lexExtra];
      } else {
        coarse = candidates.length > topK
          ? [...candidates]
            .sort((a, b) => (baseRel.get(b.mem_id) ?? 0) - (baseRel.get(a.mem_id) ?? 0) || a.mem_id.localeCompare(b.mem_id))
            .slice(0, topK)
          : candidates;
      }
      coarseBaseRel = baseRel;
      // query 已在扫描前编码过 → 只补候选正文（省一次 query 推理，且保证两段用的是同一份 query 向量）
      const inputs = [req.query, ...coarse.map((m) => m.content)];
      const vectors: HybridEmbedding[] = qHybridFirst
        ? [qHybridFirst, ...await hybridOpt.provider.embedHybrid(coarse.map((m) => m.content))]
        : await hybridOpt.provider.embedHybrid(inputs);
      if (vectors.length !== inputs.length) {
        throw new MemAgentError('E_VECTOR', `hybrid 双路输出条数 ${vectors.length} ≠ 输入 ${inputs.length}`);
      }
      const [qHybrid, ...docHybrids] = vectors;
      // dense 路：dense cosine；sparse 路：词法稀疏内积。两路各自降序，数组顺序即 RRF 名次。
      const dense = coarse
        .map((m, i) => ({ mem_id: m.mem_id, score: cosine(qHybrid!.dense, docHybrids[i]!.dense) }))
        .filter((s) => s.score > 0)
        .sort((a, b) => b.score - a.score || a.mem_id.localeCompare(b.mem_id));
      const sparse = coarse
        .map((m, i) => ({ mem_id: m.mem_id, score: sparseDot(qHybrid!.sparse, docHybrids[i]!.sparse) }))
        .filter((s) => s.score > 0)
        .sort((a, b) => b.score - a.score || a.mem_id.localeCompare(b.mem_id));
      // 阶段D：MMR 实验层——默认关；仅 scene='critical' 且显式 enabled=true 才运行。
      // sim 可注入（离线 A/B 可控）；缺省用本轮 dense 向量 cosine，零额外模型调用。
      // 不注入 mmr 时 hybridRelevance 的 diag.mmr_applied 如实为 false。
      const denseByMem = new Map(coarse.map((m, i) => [m.mem_id, docHybrids[i]!.dense]));
      const denseSim = (a: string, b: string): number => cosine(denseByMem.get(a) ?? [], denseByMem.get(b) ?? []);
      const mmrActive = scene === 'critical' && hybridOpt.mmr?.enabled === true;
      const out = hybridRelevance({
        dense, sparse, cfg,
        ...(mmrActive ? { mmr: { enabled: true, sim: hybridOpt.mmr!.sim ?? denseSim } } : {}),
      });
      hybridRel = denseRel
        // A 方案：语义保底分（0.5–0.9）与 RRF 归一化分不同量纲，未上榜者必须压到榜尾之下，
        // 否则「没进融合榜但语义像」的条目会大面积压过榜上命中，RRF 名次等于作废。
        ? blendUnrankedRel(out.rel, baseRel)
        : out.rel;
      // 粗排诊断如实落审计：候选总数、实际进模型条数、粗排跳过条数、保底相关度口径与覆盖数。
      // rel_basis 必须写：口径切换（hash 余弦 → bge-m3 余弦）会改变 relevance 的量纲与排名，
      // 离线评估/回溯要能一眼分清「这条审计是哪套口径算出来的」，不能只靠日期猜。
      hybridDiag = {
        ...out.diag,
        ...(denseRel
          ? { rel_basis: 'dense-bge-m3' as const, dense_covered: denseCovered }
          : { rel_basis: 'hash-cosine' as const }),
        ...(candidates.length > coarse.length
          ? { coarse_rank: { total: candidates.length, embedded: coarse.length, skipped: candidates.length - coarse.length } }
          : {}),
      };
      mark('hybrid');
    }

    const scoredBase = candidates
      .map((m) => {
        const cos = m.embedding ? cosine(qvec, m.embedding) : 0;
        // REQ-013 / C3：覆盖率用加权版（标识符权重 3、普通词 1）；无标识符时与 tokenCoverage 逐字一致。
        // 阶段C：hybrid 启用时只替换 relevance 入参；未入融合榜的候选沿用粗排保底相关度（不归 0）。
        const relevance = hybridRel
          ? (hybridRel.get(m.mem_id) ?? coarseBaseRel?.get(m.mem_id) ?? 0)
          : (qTokens
            ? fuseRelevance(cos, tokenCoverageWeighted(qTokens, docTokenSet(m.mem_id, m.content)), RELEVANCE_FUSION_LAMBDA)
            : cos);
        let score = scoreMemory(m, relevance, now, recallWeights, scoreShape);
        // REQ-013 / C1：仅当 query 检测到时间意图且记忆命中时间窗时温和加权（乘性，不破坏排序单调性）。
        if (timeDetected && hitTimeWindow(queryTs, m.created_at, TIME_WINDOW_MARGIN_MS)) score *= TIME_WINDOW_BONUS;
        return { m, relevance, score };
      });
    // ECHO-LOOP v2（E2）：utility 投影=active 时给排序加 ±0.03（`score + 0.03 × ewma`）。
    // 5% 探索流量（sha256(recall_id) 取模）不加投影，只写 explore:true 审计，用于估计无偏效果。
    // shadow/off 一个字段不读、一分不改——与改造前逐字一致（V2-5 反向断言）。
    let utilityStat: {
      mode: 'active'; explore: boolean; scored: number; applied: number; max_bonus: number;
    } | null = null;
    if (growthCfg.echo.projection === 'active' && scoredBase.length > 0) {
      const explore = isExploreRecall(request_id, growthCfg.echo.explore_ratio);
      let applied = 0;
      let maxBonus = 0;
      if (!explore) {
        const hints = await utilityHintsForRecall(storage, now);
        for (const item of scoredBase) {
          const ewma = hints.get(item.m.mem_id)?.ewma;
          if (typeof ewma !== 'number') continue;
          const bonus = utilityBonus(ewma);
          if (bonus === 0) continue;
          item.score += bonus;
          applied += 1;
          if (Math.abs(bonus) > maxBonus) maxBonus = Math.abs(bonus);
        }
      }
      utilityStat = {
        mode: 'active', explore, scored: scoredBase.length, applied,
        max_bonus: Math.round(maxBonus * 10000) / 10000,
      };
      mark('utility');
    }
    const scored = scoredBase
      .sort((a, b) => b.score - a.score)
      .slice(0, topK);
    mark('score');

    // M1-2：per-hit 分量埋点。把 topK 候选的 [mem_id, relevance, f, imp, conf, boost] 落审计，
    // 让 M2 的离线 NDCG 重算能复用「同一批召回的同一组分量」（禁止重跑向量检索）。
    // 按 evolution.sample_top_n 与 topK 二者取小截断（构建逻辑见 buildMemsDetail）；
    // 旧审计无此字段时评估侧如实跳过（M1-5）。
    const memsDetail = buildMemsDetail(scored, now, Math.min(topK, sampleTopN));

    let hits: Hit[] = scored.map(({ m, score }) => ({
      mem_id: m.mem_id, content: m.content, layer: m.layer, decay_class: m.decay_class,
      pinned: m.pinned, locked: m.locked, score: Math.round(score * 1000) / 1000,
      evidence_ref: `l0:${m.mem_id}`,
      // 批次59（方案 C）：这条「凭什么被召回」——回显据此高亮，审计据此追溯；无共有词时为空数组
      matched_terms: matchedTerms(req.query, m.content),
      // REQ-014 / T3（C6-B）：摘要 + 原文摘录双保真；无摘录时不带该字段（与改造前逐字一致）
      ...(m.source_excerpt ? { source_excerpt: m.source_excerpt } : {}),
      // 批次 A3：进化状态带出（个人记忆命中无记忆记录则省略）
      ...(m.reinforce_count !== undefined ? { reinforce_count: m.reinforce_count } : {}),
    }));
    // 背景去重口径：topK + 冷回填已考虑过的记忆都不得再以「背景」身份注入（防止被裁命中借道回灌）
    const consideredIds = new Set(scored.map(({ m }) => m.mem_id));

    // REQ-014 / T1（C6-A）：合并影子探测补带。
    // 影子本身仍不进候选、不进注入（hardFilter / 背景 / 次模式池口径一行不改），只用它的向量
    // 判断「用户问的是不是这件旧事」；强信号（sim ≥ 0.85）时把 merged_into 目标（合并后的
    // 最新版）补进命中并打 superseded 标，让 Agent 拿到「以最新为准」的那条。
    // 极简模式不探测：它本就关背景与冷层，不额外增加注入。
    if (!minimal) {
      const probes = probeSupersededTargets({
        queryVec: qvec,
        memories: scopeAll,
        cosine,
        // 目标若已在命中里也照样探测：那种情况由 mergeSupersededHits 打 superseded 标，
        // 不重复追加也不改正文。这里只排除「绝对不该再出现」的 id（当前为空）。
        excludeIds: new Set<string>(),
        disabledLayers,
      });
      if (probes.length > 0) {
        const byId = new Map(all.map((m) => [m.mem_id, m] as const));
        const extras: Hit[] = [];
        for (const p of probes) {
          const target = byId.get(p.target_id);
          if (!target) continue;
          extras.push(buildSupersedeHit({
            target,
            probe: p,
            // 口径不另立：目标分数仍走同一套 scoreMemory，relevance 取影子的相似度
            score: scoreMemory(target, p.sim, now, recallWeights, scoreShape),
            matched_terms: matchedTerms(req.query, target.content),
          }));
        }
        if (extras.length > 0) {
          const merged = mergeSupersededHits(hits, extras);
          hits = merged.hits;
          for (const extra of extras) consideredIds.add(extra.mem_id);
        }
      }
    }
    mark('probe');

    // S5-H12 实体图 1 跳扩展：只从本次前 3 条命中出发，按共享实体补 ≤2 条邻居。
    // 独立开关（请求显式 graph_expand 优先，否则 cfg.graph_expand 缺省关）；端口缺失时如实跳过。
    let graphInfo: GraphExpansionInfo | null = null;
    const graphWanted = req.graph_expand === undefined ? graphExpandEnabled(pSystemMems) : req.graph_expand === true;
    if (!minimal && graphWanted && storage.memoryLinks && hits.length > 0) {
      const parents = hits.slice(0, 3);
      const neighbors = await storage.memoryLinks.neighbors(req.project_id, parents.map((h) => h.mem_id), 6);
      const addedIds: string[] = [];
      const addedVia: string[] = [];
      for (const neighbor of neighbors) {
        if (addedIds.length >= 2) break;
        const m = allById.get(neighbor.mem_id);
        if (!m || !hardFilter(m) || hits.some((h) => h.mem_id === m.mem_id) || addedIds.includes(m.mem_id)) continue;
        if (asOfTs !== null && !isValidAt(m, asOfTs)) continue;
        const parent = parents[0];
        hits.push({
          mem_id: m.mem_id, content: m.content, layer: m.layer, decay_class: m.decay_class,
          pinned: m.pinned, locked: m.locked,
          // 图扩展命中只作「关联线索」：分数按父命中 0.6 折算，不压过直接语义命中。
          score: Math.round(parent.score * 0.6 * 1000) / 1000,
          evidence_ref: `l0:${m.mem_id}`,
          matched_terms: matchedTerms(req.query, m.content),
          graph_expanded_from: parent.mem_id,
          graph_via: neighbor.via,
          ...(m.source_excerpt ? { source_excerpt: m.source_excerpt } : {}),
          ...(m.reinforce_count !== undefined ? { reinforce_count: m.reinforce_count } : {}),
        });
        addedIds.push(m.mem_id);
        addedVia.push(neighbor.via);
        consideredIds.add(m.mem_id);
      }
      if (addedIds.length > 0) graphInfo = { expanded: addedIds.length, ids: addedIds, via: addedVia };
      // 只有真的走过图扩展才落该分段，关闭时 stage_ms 键集合与旧行为完全一致
      mark('graph');
    }

    // S5-H11 新旧并列：时间过滤开启时，把同冲突对/同合并血缘的另一版本补进来（≤2 条），
    // 标注 historical / future，让调用方看到「这条在查询时点已失效 / 当时尚未生效」。
    let timeInfo: TimeFilterInfo | null = null;
    if (asOfTs !== null) {
      const pairs = timeCounterparts({ hits, all, ts: asOfTs, limit: 2 });
      const historicalIds: string[] = [];
      for (const pair of pairs) {
        const parent = hits.find((h) => h.mem_id === pair.paired_with);
        if (!parent) continue;
        const validity = memoryValidity(pair.memory);
        hits.push({
          mem_id: pair.memory.mem_id, content: pair.memory.content, layer: pair.memory.layer,
          decay_class: pair.memory.decay_class, pinned: pair.memory.pinned, locked: pair.memory.locked,
          score: Math.round(parent.score * 0.9 * 1000) / 1000,
          evidence_ref: `l0:${pair.memory.mem_id}`,
          matched_terms: matchedTerms(req.query, pair.memory.content),
          temporal_state: pair.state,
          valid_from: validity.from,
          valid_to: validity.to,
          ...(pair.memory.source_excerpt ? { source_excerpt: pair.memory.source_excerpt } : {}),
        });
        historicalIds.push(pair.memory.mem_id);
        consideredIds.add(pair.memory.mem_id);
      }
      timeInfo = {
        mode: 'as_of',
        query_timestamp: asOfTs,
        excluded: timeScope?.excluded ?? 0,
        historical_included: historicalIds.length,
        historical_ids: historicalIds,
      };
      // 命中本身的时点角色也带出（current），与历史/未来版本形成可读的「新旧并列」。
      hits = hits.map((h) => {
        if (h.temporal_state) return h;
        const m = allById.get(h.mem_id);
        if (!m) return { ...h, temporal_state: 'current' as const };
        const v = memoryValidity(m);
        return { ...h, temporal_state: 'current' as const, valid_from: v.from, valid_to: v.to };
      });
      // 时间过滤真正执行才落该分段（关闭/未请求时键集合不变）
      mark('time');
    }

    // 2.4.1/R9：超硬熔断 3000t → 按分数从低到高丢弃直到预算内。
    // 初始命中与冷回填后都必须走同一裁剪，payload_tokens 必须按最终 hits 重算。
    const applyHardCap = (list: Hit[], protectedIds?: Set<string>): { hits: Hit[]; payload: number } => {
      let payload = list.reduce((a, h) => a + estTokens(h.content), 0);
      if (payload <= BUDGET.hard) return { hits: list, payload };
      const drop = new Set<string>();
      // A4：手动模式按 trimOrder 逐层丢（层内 score 升序）——低价值层先出局，高排位层最后才动；
      // trimOrder 未列出的层（L1/L6）作兜底排在最后。auto 档沿用全局 score 升序，行为逐字不变。
      const order: Hit[] = modeSpecNow
        ? [
          ...modeSpecNow.trimOrder.flatMap((layer) => list.filter((h) => h.layer === layer).sort((a, b) => a.score - b.score)),
          ...list.filter((h) => !modeSpecNow.trimOrder.includes(h.layer as LayerKey)).sort((a, b) => a.score - b.score),
        ]
        : [...list].sort((a, b) => a.score - b.score);
      for (const h of order) {
        if (payload <= BUDGET.hard) break;
        // 强制召回的个人记忆（pm:）不参与分数裁剪：预算不够时先丢项目记忆，个人记忆留到最后。
        if (protectedIds?.has(h.mem_id)) continue;
        payload -= estTokens(h.content);
        drop.add(h.mem_id);
      }
      let kept = list.filter((h) => !drop.has(h.mem_id));
      // 个人记忆自身超硬顶（项目记忆全丢后仍超）：逐条截短正文到剩余额度，条目仍保留。
      // 这样「强制包含」在条目层成立（每条都注入），代价是超长条目只注入前缀。
      if (payload > BUDGET.hard && protectedIds && protectedIds.size > 0) {
        const others = kept.filter((h) => !protectedIds.has(h.mem_id));
        const protectedHits = kept.filter((h) => protectedIds.has(h.mem_id));
        let remaining = BUDGET.hard - others.reduce((a, h) => a + estTokens(h.content), 0);
        const trimmed = protectedHits.map((h) => {
          const t = estTokens(h.content);
          if (t <= remaining) {
            remaining -= t;
            return h;
          }
          const maxChars = Math.max(0, remaining * CHARS_PER_BUDGET_UNIT - 1);
          const content = h.content.length > maxChars ? `${h.content.slice(0, maxChars)}…` : h.content;
          remaining = Math.max(0, remaining - estTokens(content));
          return { ...h, content, score: h.score };
        });
        kept = [...others, ...trimmed];
      }
      return { hits: kept, payload: kept.reduce((a, h) => a + estTokens(h.content), 0) };
    };
    // 省量口径：硬熔断前（topK）的 token 快照；冷回填后再累加
    let preCapTokens = hits.reduce((a, h) => a + estTokens(h.content), 0);
    let capped = applyHardCap(hits);
    hits = capped.hits;
    let payload_tokens = capped.payload;
    /** E5：冷层补查命中事实（mem_id + 相似度），供睡眠轮做「复活」判定；不改召回行为 */
    const coldBackfill: Array<{ mem_id: string; sim: number }> = [];

    // 2.4.3 逃生阀：零命中/全低相关 → 补查 cold（15.3：sim≥0.85 强信号放行）
    // 档位B（2026-11-22）：判定口径由 hits.score<0.3 改为 scored.relevance<0.3。
    // 用 scored 而非 hits：hits 经硬熔断/影子补带后 score 仍含四分量乘数；scored 的
    // relevance 是纯相关度信号，规避字段缺失导致的乘数塌陷假象（见 isEvidenceThin 注释）。
    let evidence_thin: boolean | undefined;
    if (isEvidenceThin(scored)) {
      evidence_thin = true;
      const backfill = scopeAll
        .filter((m) => !minimal && (m.decay_class === 'cold' || m.decay_class === 'archived' || m.decay_class === 'dormant') && m.embedding)
        .map((m) => ({ m, sim: cosine(qvec, m.embedding!) }))
        .filter(({ sim }) => sim >= 0.85)
        .sort((a, b) => b.sim - a.sim)
        .slice(0, 3);
      if (backfill.length > 0) {
        for (const { m, sim } of backfill) {
          coldBackfill.push({ mem_id: m.mem_id, sim: Math.round(sim * 1000) / 1000 });
          hits.push({
            mem_id: m.mem_id, content: m.content, layer: m.layer, decay_class: m.decay_class,
            pinned: m.pinned, locked: m.locked, score: Math.round(scoreMemory(m, sim, now, recallWeights, scoreShape) * 1000) / 1000,
            evidence_ref: `l0:${m.mem_id}`,
            matched_terms: matchedTerms(req.query, m.content),
            ...(m.source_excerpt ? { source_excerpt: m.source_excerpt } : {}),
            ...(m.reinforce_count !== undefined ? { reinforce_count: m.reinforce_count } : {}),
          });
          consideredIds.add(m.mem_id);
        }
        preCapTokens += backfill.reduce((a, { m }) => a + estTokens(m.content), 0);
        // 补查也要守 3000t 硬熔断：回填后重算并按同一规则裁剪（否则逃生阀可击穿预算）
        capped = applyHardCap(hits);
        hits = capped.hits;
        payload_tokens = capped.payload;
      }
    }
    mark('backfill');

    // 个人记忆强制召回（2026-11-21 用户拍板）：已确认且未删除的条目**全部**注入每次召回，
    // 不受关键词阈值、top_k 条数上限影响，也不因分数低被过滤（pending / rejected / 墓碑不进）。
    // 「强制」的保证层在这里：候选装配完成后直接并入 hits，并在 applyHardCap 里以 pm: 前缀
    // 受保护（预算不足先丢项目记忆；个人记忆自身超顶时逐条截短正文，条目不丢）。
    let personalHits: string[] = [];
    const forcedPersonalIds = new Set<string>();
    if (opts.personal) {
      const picks = await selectPersonalRecall(opts.personal, account.user_id, req.query);
      if (picks.length > 0) {
        for (const { entry, score } of picks) {
          const memId = `pm:${entry.id}`;
          forcedPersonalIds.add(memId);
          hits.push({
            mem_id: memId, content: entry.content, layer: entry.layer,
            decay_class: 'hot', pinned: false, locked: false, score,
            evidence_ref: `personal:${entry.id}`,
            matched_terms: matchedTerms(req.query, entry.content),
          });
        }
        preCapTokens += picks.reduce((a, { entry }) => a + estTokens(entry.content), 0);
        capped = applyHardCap(hits, forcedPersonalIds);
        hits = capped.hits;
        payload_tokens = capped.payload;
        personalHits = hits.filter((h) => h.mem_id.startsWith('pm:')).map((h) => h.mem_id.slice(3));
      }
    }
    mark('personal');

    // P2-9-② critical 硬下限守卫：裁剪后 L3/L4/L2 有候选的层至少各留 1 条。
    // 候选池取已通过硬过滤/打分的 topK（不是全库），避免把从未进入召回的层强行塞进 prompt。
    const guardCandidates: Hit[] = scored.map(({ m, score }) => ({
      mem_id: m.mem_id, content: m.content, layer: m.layer, decay_class: m.decay_class,
      pinned: m.pinned, locked: m.locked, score, evidence_ref: `l0:${m.mem_id}`,
    }));
    const guarded = applyDepthGuard(hits, guardCandidates, scene, BUDGET.hard, estTokens);
    hits = guarded.hits;
    payload_tokens = hits.reduce((a, h) => a + estTokens(h.content), 0);
    const depthGuard = guarded.guard;

    // P2-9-① 显式冲突对仲裁：只仲裁账本冲突_id 成对且双方都在本次命中里的条目。
    let conflictNotes = isConcreteMode(mode) ? buildConflictNotes(hits, all, mode) : [];
    let noteTokens = conflictNotes.reduce((a, n) => a + estTokens(n.text), 0);
    if (payload_tokens + noteTokens > BUDGET.hard) {
      // 说明行与 winner 一起裁剪：预算不足时整块不注入，不挤掉真实命中条目。
      noteTokens = 0;
      conflictNotes = [];
    } else {
      // 把说明挂到 winner 命中上，宿主钩子注入 prompt 时同一行进入上下文（单一真源）。
      const byWinner = new Map(conflictNotes.map((n) => [n.winner, n.text] as const));
      hits = hits.map((h) => byWinner.has(h.mem_id) ? { ...h, conflict_note: byWinner.get(h.mem_id) } : h);
    }
    payload_tokens += noteTokens;

    // A5（召回模式接线）：次模式降级注入——只作独立 hint 下发，不混进 hits、不计入 payload。
    // 理由：若偷偷把 200t 塞进 payload，硬熔断与省量口径会同时失真；hint 是「还能参考什么」，不是「已经注入了什么」。
    // 极简主模式无次模式（§2.4.3）；手动模式即定论，resolveMode 不会给 secondary。
    // A11：本块前移到项目背景之前——模式专属 hint 优先取材，background 随后让位（见下方 backgroundExcludeIds），
    // 保证同一条记忆不会在两处重复注入，同时不会把次模式的取材池饿死。
    let secondaryHint: RecallSecondaryHint | null = null;
    let secondaryMemId: string | null = null;
    if (resolved.secondary) {
      const secondarySpec = modeSpec(resolved.secondary);
      // A11：取材池复用主链路硬过滤（deleted / merged_into / 低置信 / 非 hot-warm），
      // 冷层或已淘汰的记忆不得借「次模式参考」绕开准入重新下发。
      const pool = scopeAll.filter((m) => hardFilter(m)
        && !consideredIds.has(m.mem_id)
        && !disabledLayers.includes(m.layer as LayerKey));
      let picked: Memory | undefined;
      for (const layer of secondarySpec.selectPriority) {
        picked = pool.filter((m) => m.layer === layer)
          .sort((a, b) => (b.confidence ?? 0.5) - (a.confidence ?? 0.5))[0];
        if (picked) break;
      }
      if (picked) {
        const maxChars = SECONDARY_MAX_TOKENS * CHARS_PER_BUDGET_UNIT;
        const content = picked.content.length > maxChars
          ? `${picked.content.slice(0, maxChars - 1)}…`   // 保留截断符也不越 200t
          : picked.content;
        secondaryHint = {
          mode: resolved.secondary,
          content,
          note: `次模式「${secondarySpec.name}」参考摘要（≤${SECONDARY_MAX_TOKENS}t，未并入命中、不计入 payload）`,
        };
        secondaryMemId = picked.mem_id;
      }
    }

    // 批次11：项目背景与省量（背景走硬熔断余量，payload + background 永不超过 3000t）
    // A4：被禁用的层也不得以「背景」身份回灌，否则 minimal 绕开候选过滤仍会看到 L2/L5
    // A11：已作为次模式 hint 下发的条目不再重复进背景。
    const backgroundPool = disabledLayers.length > 0
      ? scopeAll.filter((m) => !disabledLayers.includes(m.layer as LayerKey))
      : scopeAll;
    const backgroundExcludeIds = new Set(consideredIds);
    if (secondaryMemId) backgroundExcludeIds.add(secondaryMemId);
    const background = selectRecallBackground(backgroundPool, backgroundExcludeIds, {
      minimal,
      maxTokens: Math.min(BACKGROUND_MAX_TOKENS, Math.max(0, BUDGET.hard - payload_tokens)),
    });
    // E6 收尾：派生画像注入（profile_inject=true 才执行）。
    // 只追加为「背景」条目：不参与打分/排序、不占 [n] 引用、不写回记忆；
    // Token 计入 background.tokens，因此注入量与省钱口径同源，不虚报。
    let profileInjected: { project_id: string; tokens: number; statements: number } | null = null;
    if (growthCfg.echo.profile_inject && req.project_id) {
      try {
        const card = await readLatestUserProfile(storage);
        const mine = card?.cards.find((c) => c.project_id === req.project_id);
        if (card && mine && mine.statements.length > 0) {
          const room = Math.min(
            PROFILE_INJECT_MAX_TOKENS,
            Math.max(0, BUDGET.hard - payload_tokens - background.tokens),
          );
          let body = '';
          let picked = 0;
          for (const st of mine.statements.slice(0, PROFILE_INJECT_MAX_STATEMENTS)) {
            const line = `${st.category === 'preference' ? '偏好' : '决策'}：${st.text}`;
            const next = body ? `${body}；${line}` : line;
            if (estTokens(`派生画像（只读、非证据）：${next}`) > room) break;
            body = next;
            picked += 1;
          }
          if (body) {
            const content = `派生画像（只读、非证据）：${body}`;
            const tokens = estTokens(content);
            background.items.push({
              mem_id: `profile:${req.project_id}`,
              category: 'context',
              content,
              tokens,
              pinned: false,
              created_at: card.generated_at,
              truncated: false,
            });
            background.tokens += tokens;
            profileInjected = { project_id: req.project_id, tokens, statements: picked };
          }
        }
      } catch {
        // 画像读取失败不影响召回（旁路增强，失败即回到未注入形态）
      }
    }
    const savings = computeRecallSavings({ memories: all, hits, background, preCapTokens });
    mark('bg');

    // 17.4：召回命中计数（不含 confirm/reinforce）
    for (const h of hits) {
      const m = await storage.getMemory(h.mem_id);
      if (!m) continue;
      // 命中计数回写是纯统计增强（影响 access_count/last_access_time），非召回语义；
      // 跨租户/权限校验失败时不得中断 recall 与审计落盘——降级为 warn 并继续（B-2026-11-22）。
      try { await storage.putMemory({ ...m, access_count: (m.access_count ?? 0) + 1, last_access_time: now }); }
      catch (e) { console.warn('[recall:access-count-backfill] putMemory 失败，不阻断召回', { mem_id: h.mem_id, error: String((e as Error)?.message ?? e) }); }
    }
    // 命中计数回写 = 每条 hit 两次存储 IO（getMemory + putMemory）——端到端 p95 的头号嫌疑段
    mark('writeback');

    const budgetStatus = payload_tokens >= BUDGET.hard ? 'fused' : payload_tokens >= BUDGET.warn ? 'warn' : 'ok';
    // A6（回显贯通）：分流事实只构造**一次**，同时喂给返回体和 mode_dispatch 审计。
    // 两处各拼一份的后果是「回显说自动分流到事实优先，审计说手动指定」——事后无法判定谁对。
    const dispatch: RecallDispatchInfo = {
      source: isConcreteMode(req.mode) ? 'manual' : 'auto',
      suggested: resolved.mode,
      applied: mode,
      // A10：与 secondary_mode_hint.mode 恒一致（types.ts 契约注释）；A5 池子为空时不虚报次模式。
      secondary: secondaryHint?.mode ?? null,
      reason: resolved.reason,
      weights_source: weightsSource,
    };
    const result: RecallResult = {
      hits, payload_tokens, pipeline_llm_tokens: 0,
      budget: { ...BUDGET, status: budgetStatus },
      evidence_thin,
      mode,
      hit_keywords: resolved.hitKeywords,
      secondary_mode_hint: secondaryHint,
      dispatch,
      request_id,
      scanned_memories: all.length,
      background,
      savings,
      ...(conflictNotes.length ? { conflict_notes: conflictNotes } : {}),
      depth_guard: depthGuard,
      dispatch_config_source: snapshot ? 'growth:v1.mode_dispatch' : 'baseline',
      // S5：只在真正生效时出现（关闭/未请求时结果逐字不变）
      ...(timeInfo ? { time_filter: timeInfo } : {}),
      ...(graphInfo ? { graph_expansion: graphInfo } : {}),
    };
    // 阶段4-I / B8：把真实可采的监控字段写进审计 detail（监控页与审计页据此实算，历史缺字段的行不计入）。
    //  · evidence_thin：2.4.3 逃生阀的真实结果（undefined = 未触发，落 false，不拿「无字段」冒充 false 之外的语义）；
    //  · latency_ms：本次召回的真实墙钟耗时（业务侧，含 embed/扫描/打分/裁剪，不含审计写入本身）；
    //  · pipeline_llm_tokens：RecallResult 的诚实值（当前恒 0 —— 召回管线不调用 LLM，网关真实 usage 未接入）；
    //    监控页不得拿这些 0 算 p95 冒充「已接通」，见 useMonitorReal.ts 的未采集说明。
    mark('tail');
    const latency_ms = Date.now() - now;
    // A2：分流审计（§4.3）——与 recall 审计同 request_id，可按 request_id 关联出「为什么是这个模式」。
    // 手动/自动都记，理由写在 reason 里；会话视图不分流，不写这条。
    const auditAt = Date.now();
    // P2-9-③：热更生效/回退审计（与 mode_dispatch 同 request_id；absent = 旧账本，不写噪音审计）
    if (dispatchState.status !== 'absent') {
      await audit(
        request_id,
        dispatchState.status === 'applied' ? 'dispatch_config_applied' : 'dispatch_config_fallback',
        {
          source: 'growth:v1.mode_dispatch',
          status: dispatchState.status,
          ...(dispatchState.reason ? { reason: dispatchState.reason } : {}),
          min_len_zh: snapshot?.min_len_zh ?? null,
          min_len_en: snapshot?.min_len_en ?? null,
          hit_threshold: snapshot?.hit_threshold ?? null,
        },
        { project_id: req.project_id, user_id: req.user_id },
      );
    }
    // P2-9-②：守卫触发才写审计（非 critical / 无缺层不写噪音）
    if (depthGuard.triggered) {
      await audit(request_id, 'depth_guard', {
        scene, required: depthGuard.required, missing: depthGuard.missing,
        restored: depthGuard.restored, ...(depthGuard.reason ? { reason: depthGuard.reason } : {}),
      }, { project_id: req.project_id, user_id: req.user_id });
    }
    // P2-9-①：有显式冲突对才写仲裁审计（rationale 与回显同源）
    if (conflictNotes.length > 0) {
      await audit(request_id, 'conflict_arbitrated', {
        mode, count: conflictNotes.length,
        notes: conflictNotes.map((n) => ({ a: n.a, b: n.b, winner: n.winner, loser: n.loser, loser_role: n.loser_role, rationale: n.rationale })),
      }, { project_id: req.project_id, user_id: req.user_id });
    }
    await audit(request_id, 'mode_dispatch', {
      mode: dispatch.suggested,     // 分流结论（可能是「建议极简」）
      applied_mode: dispatch.applied, // 实际执行模式（自动极简观测档会与 mode 不同）
      source: dispatch.source,       // A9：手动/自动可按 request_id 查回，不再只能从 mode 反推
      secondary_mode: dispatch.secondary,
      hit_keywords: resolved.hitKeywords,
      reason: dispatch.reason,
      scene,
      weights_source: dispatch.weights_source,
      weights: recallWeights,
      // A10：曾是恒 false 的死字段；现在真实反映 16.5 降级 / 非法 scene 回落。
      via_fallback: resolved.viaFallback ?? false,
      ...(req.client ? { client: req.client } : {}),
    }, { project_id: req.project_id, user_id: req.user_id });
    // P1-9：mode_dispatch 审计写入耗时也算进分段——它在 latency_ms 之外，却是端到端的真实成本。
    stage.audit_mode_dispatch = Date.now() - auditAt;
    await audit(request_id, 'recall', {
      query: req.query, hits: hits.length, payload_tokens, scene, mode: result.mode,
      evidence_thin: evidence_thin ?? false,
      // #46：口径自证——新行明确标注 evidence_thin 用的是 relevance<0.3（18a404c 起），
      // 消费侧走 resolveEvidenceThin 按此字段归一，不再把老口径行误读成真实证据质量。
      evidence_thin_rule: EVIDENCE_THIN_RULE,
      latency_ms,
      // P1-9 延迟分段埋点：各段 ms（embed/list/growth/score/probe/backfill/personal/bg/writeback/tail/
      // audit_mode_dispatch）。只读字段，历史行无此字段时评估侧跳过；口径 = 冷热都真实计时，不做平滑。
      stage_ms: stage,
      // 阶段C：hybrid 诊断（仅启用时存在）；既有字段一个不删，旧审计无此字段评估侧跳过。
      ...(hybridDiag ? { hybrid: hybridDiag } : {}),
      pipeline_llm_tokens: result.pipeline_llm_tokens,
      // 批次15：区分是哪个 Agent 真的调用了召回（未识别时不写，避免伪归属）
      ...(req.client ? { client: req.client } : {}),
      mems: hits.map((h) => h.mem_id),
      evidence_objects: hits.map((hit) => {
        const source = scored.find(({ m }) => m.mem_id === hit.mem_id)?.m;
        return { mem_id: hit.mem_id, version: source?.version, content_hash: source ? sha256hex(source.content) : null };
      }).filter((row) => typeof row.version === 'number' && typeof row.content_hash === 'string'),
      // M1-2：per-hit 四分量（紧凑数组，供 M2 离线重算；空候选时为空数组）
      mems_detail: memsDetail,
      ...(personalHits.length ? { personal_mems: personalHits } : {}),
      scanned_memories: all.length,
      background_tokens: background.tokens,
      bg_mems: background.items.map((i) => i.mem_id),
      corpus_tokens: savings.corpus_tokens,
      injected_tokens: savings.injected_tokens,
      saved_tokens: savings.saved_tokens,
      budget_trimmed_tokens: savings.budget_trimmed_tokens,
      // S5-H11/H12：时间过滤与图扩展事实（与结果同源；未生效时一个字段都不多写）
      ...(timeInfo ? { time_index: timeInfo } : {}),
      ...(timeSkip ? { time_index_skip: timeSkip } : {}),
      ...(graphInfo ? { graph_expand: graphInfo } : {}),
      // E2：utility 投影事实（只在本轮 active 时写；explore=true 表示本轮是 5% 探索流量、未加投影）
      ...(utilityStat ? { utility_projection: utilityStat } : {}),
      // E5：冷层补查命中（只记 mem_id 与相似度；供睡眠轮复活判定，不参与回显与预算口径）
      ...(coldBackfill.length ? { cold_backfill: coldBackfill } : {}),
      // E6 收尾：画像注入事实（只记 project/tokens/陈述数；注入量已计入 background_tokens）
      ...(profileInjected ? { profile_inject: profileInjected } : {}),
      // REQ-013 / C1：时间窗解析结果——让监控/审计页能实算「时间词query占比」「时间窗命中率」
      ...(timeDetected ? {
        query_timestamp: queryTs,
        time_window: {
          detected: true,
          ts: queryTs,
          hitCount: scored.filter(({ m }) => hitTimeWindow(queryTs, m.created_at, TIME_WINDOW_MARGIN_MS)).length,
          bonusApplied: TIME_WINDOW_BONUS,
        },
      } : {}),
    }, { project_id: req.project_id, user_id: req.user_id });
    return result;
  }

  async function write(req: MemReq): Promise<WriteResult> {
    const request_id = newRequestId();
    // 批次48 A24：封顶（price_cap / cost_cap）与当日花费都取真实账本 —— 与模型页模拟同一份取值，
    // 未设置按「未设置」处理（不回落旧写死的 0.01 / 2）；usedToday 每次从审计实算，重启不归零。
    const [mems, audits] = await Promise.all([storage.listMemories({}), storage.queryAudit({})]);
    const caps = proxyCapsFromSnapshot(mems);
    const usedToday = proxyCostToday(audits);
    // LLM 用途（write 精炼）走反代理路由（19.8）；选中模型但精炼未产出 → 回退本地语义。
    const pick = routeProxy(llm.listModels(), caps.price_cap, caps.cost_cap, usedToday);
    llm.takeUsage?.(); // 丢弃与本条写入无关的残留 usage 计数
    let r: WriteResult;
    try {
      r = await coreWrite(req, {
        storage, vector, account, request_id, now: Date.now(), llm, llmModel: pick.model ?? undefined,
        l0: opts.l0,
        l0Backup: opts.l0Backup,
        // 批次91：质量门模型判定沿用本次写入选中的模型；宿主显式注入判定器时优先用它
        // （MCP 服务端内核是 stub，判定要借主进程网关）；stub 且无注入 → 如实标 unavailable。
        gateJudge: opts.gateJudge ?? { llm: llm.isStub === true ? undefined : llm, model: pick.model ?? undefined },
        gateConfig: opts.gateConfig,
      });
    } catch (e) {
      // 被拒写入也要能对账：把内核本次真实 request_id 带在错误详情上，界面不得伪造回执号
      if (e instanceof MemAgentError) e.detail.request_id = request_id;
      throw e;
    }
    const usage = llm.takeUsage?.() ?? null;
    // 显式 stub = 本就没有真实 LLM，不属于"代理失败回退"，不写 llm_fallback 噪音。
    // 逐层管道下只有真的调用过 LLM 却没产出 L2+ 才算回退（L1 层直接嫁接/过滤不算）。
    const realLlm = llm.isStub !== true;
    const attemptedLlm = (r.layer_decisions ?? []).some((d) => d.by === 'llm');
    // Provider 未实现 refine/refineLayer → 管道在 L2 前 skipped（L1 直接嫁接不产生该决策）
    const llmUnavailable = (r.layer_decisions ?? []).some((d) => d.action === 'skipped');
    if (realLlm && pick.model && r.refined_by === 'llm') {
      // 批次48 A24：tokens 取宿主网关真实 usage（无 usage → null，不估算）；cost = usage × 单价。
      // 单价未设置 → cost 也为 null（如实「未设置」，不拿 0 冒充已计费）。
      const price = normalizeUnitPrice(findParamsSnapshot(mems)?.cfg?.cost_cny_per_mtok);
      const tokens = usage ? usage.tokens : null;
      const cost = tokens !== null && price !== null ? (tokens * price) / 1_000_000 : null;
      await audit(request_id, 'llm_proxy', {
        llm_proxy_source: pick.source, source: pick.source, model: pick.model,
        cost, tokens, unit_price_cny_per_mtok: price, mode: 'auto',
        reason: pick.reason, layers: Object.keys(r.layers ?? {}),
      });
    } else if (realLlm && pick.model && (attemptedLlm || llmUnavailable)) {
      await audit(request_id, 'llm_fallback', {
        llm_proxy_source: pick.source, source: pick.source, model: pick.model,
        reason: r.refine_error ?? (llmUnavailable && !attemptedLlm
          ? 'Provider 未实现 refine/refineLayer，无法生成 L2–L6'
          : 'LLM 未产出合规的 L2–L6，已回退已生成层'),
        code: 'E_LLM_FALLBACK', spec_violations: r.spec_violations ?? [],
      });
    } else if (realLlm && !pick.model && r.dedup.action !== 'filtered') {
      await audit(request_id, 'llm_fallback', {
        llm_proxy_source: pick.source, source: pick.source, reason: pick.reason, code: 'E_LLM_FALLBACK',
      });
    }
    return {
      ...r,
      layers: r.layers ? { ...r.layers } : undefined,
      audit: { request_id, action: 'write' as const },
    };
  }

  // ─── 批次44-D4：写入落盘兜底（L0 锁定不丢 / 解锁自动重放） ──────────────────

  /**
   * 写密钥是否已解锁（三条来源依次退化，任一条都不猜）：
   *   ① L0Port.isWriteUnlocked —— 桌面主进程是同步布尔；渲染层 HostL0Port 走登录态窄口子（异步）
   *   ② l0Admin.myWriteWrap(当前账号) —— 只回布尔，**只需登录**，成员也能问
   *   ③ l0Admin.status() —— 老口径，`requireAdmin`，成员一调就抛
   *
   * 为什么不能只留 ③：成员调 status() 必抛 E_AUTH_ADMIN → 恒判 false，于是
   * 「安全页显示已解锁、写入页仍说未解锁」，且 getWriteStatus 里 `if (l0_unlocked) flush`
   * 永不成立 → 成员的待重放写入永远不重放。
   */
  async function writeUnlocked(): Promise<boolean> {
    if (opts.l0 && typeof opts.l0.isWriteUnlocked === 'function') {
      try {
        const v = opts.l0.isWriteUnlocked();
        const b = typeof v === 'boolean' ? v : await v;
        // 端口说已解锁就直接采信；说未解锁时继续用账号级窄口子复核（老端口可能缺实现或缺会话）
        if (b) return true;
      } catch { /* 端口不可用 → 往下退，不据此断言「已锁」 */ }
    }
    if (opts.l0Admin && typeof opts.l0Admin.myWriteWrap === 'function') {
      try { return (await opts.l0Admin.myWriteWrap(account.user_id)).write_unlocked; } catch { /* 老主进程无该通道 */ }
    }
    if (opts.l0Admin) {
      try { return (await opts.l0Admin.status()).write_unlocked; } catch { return false; }
    }
    return false;
  }

  /** L0 锁定时暂存一条写入（不伪造 mem_id、不落明文），返回 pending_id */
  async function enqueuePending(req: MemReq & WriteKnobs): Promise<string> {
    return pending.enqueue(req, account);
  }

  /** 解锁后重放全部 pending：队列空 → 零开销短路；仍锁定/出错 → 保留待下次，绝不丢 */
  async function flushPending(): Promise<{ flushed: number; failed: number; skipped: number; deferred: number }> {
    return pending.flush(write, account);
  }

  async function countPending(): Promise<number> {
    return pending.count(account);
  }

  /** 是否真的接了 L0 通道；没有通道时 getWriteStatus 的 false 只是「读不到」，不是「未解锁」 */
  function hasL0Channel(): boolean {
    return Boolean(opts.l0 || opts.l0Admin);
  }

  /** 写前探锁：已解锁则顺带重放历史 pending，回报重放后的剩余条数（批次44-D4 三字段口径） */
  async function getWriteStatus(): Promise<{ l0_unlocked: boolean; writeDek_present: boolean; pending_count: number }> {
    const l0_unlocked = await writeUnlocked();
    if (l0_unlocked) await pending.flush(write, account);
    return {
      l0_unlocked,
      // 写密钥（DEK）在内存 ⇔ 写入解锁：同一判据双命名，便于 Agent 与运维脚本对齐
      writeDek_present: l0_unlocked,
      pending_count: await pending.count(account),
    };
  }

  async function gc(req: GcReq): Promise<GcReport> {
    const request_id = newRequestId();
    return coreGc(req, { storage, request_id, now: Date.now() });
  }

  /**
   * 批次46-2：完整遗忘周期（项目隔离 / dry_run / 六字段真值）。
   * 与 gc() 并列、不共用同一轮执行；request_id 由 runForgettingCycle 自己生成并写进 gc 审计。
   */
  async function gcFull(req: GcFullReq): Promise<GcFullReport> {
    return coreGcFull(req, { storage, now: Date.now() });
  }

  async function getPrefs(user_id: string): Promise<Pref[]> {
    // 19.4：user_id 级跨 Agent 偏好（contract 级从存储读 preference 类）
    const mems = await storage.listMemories({});
    return mems
      .filter((m) => m.category === 'preference' && m.user_id === user_id)
      .map((m) => ({ user_id, key: m.content.slice(0, 12), value: m.content }));
  }

  async function discover(req: DiscoverReq): Promise<DiscoverResult> {
    const request_id = newRequestId();
    const skipped: DiscoverSignal[] = [];
    const agents: DiscoverResult['agents'] = [];
    // 只绑定调用方真实扫到的候选；能力不支持的信号整段剔除（E_FORM_DISABLED 语义）
    for (const sig of req.signals) {
      if (!SIGNAL_CAPABILITY[sig].includes(req.form)) skipped.push(sig);
    }
    for (const f of req.found ?? []) {
      if (skipped.includes(f.signal) || !req.signals.includes(f.signal)) continue;
      agents.push({ name: f.name, signal: f.signal, bound: true });
    }
    for (const a of agents) {
      await audit(request_id, 'auto_bind', { agent: a.name, signal: a.signal, form: req.form }, { agent: a.name });
    }
    return { agents, skipped, audit: { request_id, action: 'auto_bind' } };
  }

  async function sync(req: SyncReq): Promise<SyncReport> {
    const request_id = newRequestId();
    // 42-A 双分支：同步引擎已实现（sync.ts 的 SyncHub / syncUp / syncDown / reconcile +
    // pgSyncHub.ts 的 Postgres 中枢落地）。hub 未注入时如实报未接入内核 API（E_NOT_IMPLEMENTED，
    // 诚实降级，不是功能缺失）；注入后真调引擎 —— push = sha256 幂等上行 + 自动 LWW（仅语义
    // 互斥进 §9.7 队列），pull = since 增量下行（缺省 0 全量，靠版本比对去重）。
    // L0 密文层不进同步上行：红线在 syncUp 引擎层（l0_skipped 计数如实回报）。
    if (!opts.hub) {
      await audit(request_id, 'sync', {
        direction: req.direction, project_id: req.project_id,
        implemented: false, reason: 'sync engine implemented but hub not injected into kernel options',
      });
      throw new MemAgentError('E_NOT_IMPLEMENTED', '同步中枢未装配：引擎已实现且有集成测试，端壳未注入 hub（42-B 接线，§REQ-008）', {
        direction: req.direction, project_id: req.project_id, request_id,
      });
    }
    if (req.direction === 'push') {
      const up = await syncUp(storage, opts.hub, form);
      await audit(request_id, 'sync', {
        direction: 'push', project_id: req.project_id, implemented: true,
        pushed: up.applied + up.lww, dedup: up.dedup, behind: up.behind,
        lww: up.lww, conflicts: up.conflicts.length, l0_skipped: up.l0_skipped,
      }, { project_id: req.project_id });
      return {
        pushed: up.applied + up.lww, pulled: 0, conflicts: up.conflicts.length,
        request_id, audit: { request_id, action: 'sync' },
        dedup: up.dedup, behind: up.behind, lww: up.lww, l0_skipped: up.l0_skipped,
      };
    }
    const down = await syncDown(opts.hub, storage, { team_id: account.team_id, user_id: account.user_id }, req.since ?? 0, form);
    await audit(request_id, 'sync', {
      direction: 'pull', project_id: req.project_id, implemented: true,
      pulled: down.pulled, cursor: down.cursor,
    }, { project_id: req.project_id });
    return {
      pushed: 0, pulled: down.pulled, conflicts: 0,
      request_id, audit: { request_id, action: 'sync' },
      cursor: down.cursor,
    };
  }

  async function browse(req: Parameters<MemAgent['browse']>[0]): Promise<BrowseResult> {
    const request_id = newRequestId();
    // L0 只认连续会话（coreBrowse 内校验 + 审计），DEK 由端壳主进程持有
    return coreBrowse(req, {
      storage, request_id, now: Date.now(), l0: opts.l0, user_id: account.user_id, form,
      // 批次37：拆库后行上只有 has_l0，信封在 L0 原数据库；存储后端自带优先，其次显式注入
      l0Blobs: opts.l0Blobs ?? (storage as { l0Store?: L0BlobStore }).l0Store,
    });
  }

  async function logs(req: LogReq): Promise<LogPage> {
    const request_id = newRequestId();
    const audits = await storage.queryAudit({
      action: req.action as AuditRecord['action'], since: req.since,
    });
    let items: LogItem[] = audits.map((a) => {
      // 异常特指：熔断 OPEN、同步失败、反代理额度超限、L0 解密失败、向量后端报错（§4.2）
      const abnormal =
        String(a.detail.reason ?? '').includes('回退本地') ||
        String(a.detail.reason ?? '').includes('封顶') ||
        (a.action === 'sync' && a.detail.conflicts) ||
        a.action === 'llm_fallback';
      return {
        ts: a.ts, level: abnormal ? 'error' : 'info', form: a.form ?? form,
        action: a.action, agent: a.agent, request_id: a.request_id,
        message: JSON.stringify(a.detail).slice(0, 120), ref_audit: a.request_id,
      };
    });
    if (req.level) items = items.filter((i) => i.level === req.level);
    if (req.form) items = items.filter((i) => i.form === req.form);
    items.sort((a, b) => (a.level === 'error' ? -1 : 1) - (b.level === 'error' ? -1 : 1) || b.ts - a.ts); // error 置顶
    const limit = req.limit ?? 50;
    const cursor = req.cursor ? Number(req.cursor) : 0;
    const page = items.slice(cursor, cursor + limit);
    const result: LogPage = { items: page, next_cursor: cursor + limit < items.length ? String(cursor + limit) : undefined };
    await audit(request_id, 'log_view', { count: page.length, level: req.level ?? 'all' });
    return result;
  }

  async function unbind(agent: string): Promise<void> {
    const request_id = newRequestId();
    await audit(request_id, 'unbound', { agent, form }, { agent });
  }

  /** 种子写入的 L0 加密：必须注入 L0Port（测试假实现），绝不接受明文密码 */
  async function sealL0ForSeed(plain: string): Promise<string> {
    if (!opts.l0) {
      throw new MemAgentError('E_L0_LOCKED', 'L0 写密钥未接入：无法加密种子记忆（需注入 L0Port，§4.4.4）');
    }
    return opts.l0.seal(plain);
  }

  async function seedMemory(
    m: Partial<Memory> & Pick<Memory, 'content' | 'category' | 'project_id'> & { l0?: boolean },
  ): Promise<Memory> {
    // L0：仅在显式 l0=true 且注入 L0Port 时加密（v2）；绝不接受明文密码
    const l0Enc = m.content_l0_enc ?? (m.l0 ? await sealL0ForSeed(m.content) : undefined);
    const mem: Memory = {
      mem_id: m.mem_id ?? `mem_${ulid()}`,
      project_id: m.project_id,
      user_id: m.user_id,
      enterprise_id: account.enterprise_id,
      team_id: account.team_id,
      category: m.category,
      layer: m.layer ?? 'L2',
      content_l0_enc: l0Enc,
      content: m.content,
      decay_class: m.decay_class ?? 'hot',
      pinned: m.pinned ?? false,
      locked: m.locked ?? false,
      conflict_id: m.conflict_id,
      half_life_days: m.half_life_days,
      last_access_time: m.last_access_time,
      version: m.version ?? 1,
      created_by_agent: m.created_by_agent,
      created_at: m.created_at ?? Date.now(),
    };
    mem.embedding = embedSync(m.content, vector.dim ?? DEFAULT_VECTOR_DIM);
    await storage.putMemory(mem);
    await vector.upsert(mem.mem_id, m.content, { project_id: m.project_id, layer: mem.layer });
    return mem;
  }

  // ─── L0 授权与会话（§4.4）：桌面壳经 kernel.hostL0Ports() 真注入 HostL0Admin（主进程 L0Vault IPC）；
  //      仅当纯浏览器 / 测试未提供端口时才 E_NOT_IMPLEMENTED —— 这是诚实降级，不是功能缺失。 ───
  function l0Admin(): L0AdminPort {
    if (!opts.l0Admin) {
      throw new MemAgentError('E_NOT_IMPLEMENTED', 'L0 授权端口未注入：桌面壳由主进程 L0Vault 提供，纯浏览器不提供（§4.4）');
    }
    return opts.l0Admin;
  }

  async function l0RequestAccess(req: L0AccessRequest): Promise<L0AccessRequestResult> {
    return l0Admin().requestAccess({ ...req, user_id: account.user_id });
  }
  async function l0ListRequests(): Promise<L0RequestView[]> {
    return l0Admin().listRequests();
  }
  async function l0ListGrants(): Promise<L0GrantView[]> {
    return l0Admin().listGrants();
  }
  async function l0GrantAccess(req: L0GrantReq): Promise<L0GrantResult> {
    return l0Admin().grantAccess({ ...req, admin_user_id: account.user_id });
  }
  async function l0DenyRequest(request_id: string, reason?: string): Promise<void> {
    return l0Admin().denyRequest({ request_id, admin_user_id: account.user_id, reason });
  }
  async function l0RevokeGrant(grant_id: string, reason?: string): Promise<void> {
    return l0Admin().revokeGrant({ grant_id, admin_user_id: account.user_id, reason });
  }
  async function l0Unlock(req: L0UnlockReq): Promise<L0UnlockResult> {
    return l0Admin().unlock({ ...req, user_id: account.user_id });
  }
  async function l0Heartbeat(l0_session_id: string): Promise<L0HeartbeatResult> {
    return l0Admin().heartbeat(l0_session_id);
  }
  async function l0Lock(l0_session_id: string): Promise<void> {
    return l0Admin().lock(l0_session_id);
  }
  async function l0UnlockWrite(password: string): Promise<void> {
    return l0Admin().unlockWrite({ password, admin_user_id: account.user_id });
  }
  async function l0LockWrite(): Promise<void> {
    return l0Admin().lockWrite({ admin_user_id: account.user_id });
  }
  async function l0Status(): Promise<L0VaultStatus> {
    return l0Admin().status();
  }
  async function l0SetupAdminPassword(password: string): Promise<void> {
    return l0Admin().setupAdminPassword(password, account.user_id);
  }
  async function l0ChangeAdminPassword(oldPassword: string, newPassword: string): Promise<void> {
    return l0Admin().changeAdminPassword(oldPassword, newPassword, account.user_id);
  }
  async function l0Migrate(oldPassword?: string): Promise<L0MigrationResult> {
    return l0Admin().migrate({ admin_user_id: account.user_id, oldPassword });
  }
  // §4.4.4-B：成员写解锁口令 —— admin_user_id 一律取当前会话账号（管理员发放时即操作者；成员自解锁时即本人）
  async function l0AddMemberWriteWrap(req: { member_id: string; passphrase: string }): Promise<void> {
    return l0Admin().addMemberWriteWrap({ ...req, admin_user_id: account.user_id });
  }
  async function l0RemoveMemberWriteWrap(req: { member_id: string }): Promise<void> {
    return l0Admin().removeMemberWriteWrap({ ...req, admin_user_id: account.user_id });
  }
  async function l0UnlockWriteForMember(req: { password: string; member_id: string }): Promise<void> {
    // 成员自解锁：用本人账号同时作为 admin_user_id（仅用于审计归属），member_id 必须与账号一致
    return l0Admin().unlockWrite({ password: req.password, admin_user_id: req.member_id, member_id: req.member_id });
  }
  /** §4.4.4-B：本账号有没有写解锁口令 + 写密钥是否已解锁 —— member_id 一律取当前会话账号，页面不得自报他人 */
  async function l0MyWriteWrap(): Promise<{ has_wrap: boolean; write_unlocked: boolean }> {
    return l0Admin().myWriteWrap(account.user_id);
  }

  return {
    recall, write, gc, gcFull, getPrefs, discover, sync, browse, logs, unbind,
    l0RequestAccess, l0ListRequests, l0ListGrants, l0GrantAccess, l0DenyRequest, l0RevokeGrant,
    l0Unlock, l0Heartbeat, l0Lock, l0UnlockWrite, l0LockWrite, l0Status,
    l0SetupAdminPassword, l0ChangeAdminPassword, l0Migrate,
    l0AddMemberWriteWrap, l0RemoveMemberWriteWrap, l0UnlockWriteForMember, l0MyWriteWrap,
    // 批次44-D4：写入落盘兜底（L0 锁定不丢 / 解锁自动重放）
    enqueuePending, flushPending, countPending, getWriteStatus, hasL0Channel,
    // 批次44-D5-2：MCP 治理工具正式入口（与 core* 同源，非新实现）
    memoryOp, feedback,
    // 兼容钩子（批次27 P3-1 起供端壳/测试使用；_seedMemory 仅测试灌数，页面代码不得调用）
    _seedMemory: seedMemory, _memoryOp: memoryOp, _feedback: feedback,
    // 第一轮个人记忆本机闭环（独立存储；未注入时如实不可用）
    personal,
  };
}
