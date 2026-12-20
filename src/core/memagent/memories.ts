// 内核记忆业务（§3 schema + 行为红线）：write 逐层生成/查重/分支嫁接 / browse L0 授权 / gc 衰减 / memoryOp 17.3 操作
import { isCategory } from './types.ts';
import type {
  AuditRef, BrowseReq, BrowseResult, BrowseRow, Category, DecayClass, Form,
  FeedbackKind, FeedbackResult,
  GcFullReport, GcFullReq, GcReq, GcReport, L0Port, LayerDecision, LlmProvider,
  MemOp, MemOpPatch, MemOpResult, Memory,
  StorageBackend, VectorBackend, WriteResult,
} from './types.ts';
import {
  downgradeClass, feedbackPolicyFromLedger, findConflictCounterpart, tallyRejects,
  type ConflictPairing,
} from './feedbackSignal.ts';
import type { FeedbackPolicy } from '../../shared/growthConfig.ts';
import { MemAgentError } from './errors.ts';
import type { L0Blob, L0BlobStore } from './l0Store.ts';
import { embedSync, DEFAULT_VECTOR_DIM } from './vector.ts';
import {
  checkL0ToL1QualityWithModel, filteredAuditDetail, QUALITY_GATE_VERSION,
} from './qualityGate.ts';
import {
  LAYER_ORDER, checkLayerSpecDetailed, headlineLayer, layerMaxOutputTokens, layerSpecOf,
  isFullyRefined, meaningfulLength, targetLayers,
  type RefineLayer,
} from './layerRules.ts';
import {
  DEDUP_EVAL_SCHEMA_V, digestNormalizedKey, EXACT_DEDUP_MIN_KEY, findDuplicate, memoryExactDigest,
  normalizeExactKey, type DedupPolicy, type DimensionScores,
} from './dedup.ts';
import { growthConfigFromLedger } from './paramsSnapshot.ts';
import { ulid } from './ulid.ts';
import { sha256hex } from './sync.ts';
import { classifyLayer, runForgettingCycle } from './forgetting.ts';
import {
  computeGraftDelta, graftActionFor, graftConfidenceStep, GRAFT_DELTA_MODE,
  type GraftAction, type GraftDelta,
} from './graftDelta.ts';
import { CONFLICT_VERDICTS, coreListConflicts, coreResolveConflict } from './conflict.ts';
import { sanitizeL1 } from './layerRules.ts';

export {
  LAYER_SPECS, checkLayerSpec, checkLayerSpecDetailed, sanitizeL1, layerSpecOf, meaningfulLength,
  depthCapFor, headlineLayer, layerBand, targetLayers,
} from './layerRules.ts';
export type { LayerSpec, LayerViolation, LayerViolationCode, RefineLayer } from './layerRules.ts';

/** 17.4 钳制：importance 下限 0.1 / confidence 下限 0.05（2.4.2 规则4） */
const CLAMP = { importance: [0.1, 1] as const, confidence: [0.05, 1] as const };
const clamp = (v: number, [lo, hi]: readonly [number, number]) => Math.max(lo, Math.min(hi, v));

/** REQ-014 / T3（C6-B）：原文摘录上限，与任务规格一致（≤200 字） */
export const SOURCE_EXCERPT_MAX_CHARS = 200;

/**
 * 生成「脱敏后的原文摘录」——召回时与摘要配对下发，实现摘要 + 原文双保真。
 *
 * 安全边界（硬约束）：
 * - 只从**明文正文**取，`content_l0_enc`（L0 密文信封）永不参与；
 * - 复用 `sanitizeL1` 同一套脱敏规则（URL / Authorization / Cookie / curl -u / 私钥…），
 *   不另立一套"轻量脱敏"，否则两套口径必然漂移；
 * - 空内容 → undefined，不写空串。
 *
 * 为什么**不**在「摘录 == 摘要」时返回 undefined：无 LLM 时 L1 = 清洗后的原文，
 * 摘录与摘要天然同文；此时若丢掉摘录，将来补上 L2 摘要就没有原文可配，
 * 而"同一段话印两遍"的问题由 `recallPrelude` 在拼装时去重解决（那里能同时看到两者）。
 */
export function buildSourceExcerpt(raw: string): string | undefined {
  const clean = sanitizeL1(raw ?? '').trim();
  if (!clean) return undefined;
  return clean.length > SOURCE_EXCERPT_MAX_CHARS
    ? `${clean.slice(0, SOURCE_EXCERPT_MAX_CHARS - 1)}…`
    : clean;
}

/** 向量后端维度（未声明 → JS 起步实现默认维度） */
function dimOf(vector: { readonly dim?: number }): number {
  return vector.dim ?? DEFAULT_VECTOR_DIM;
}

const round3 = (v: number) => Math.round(v * 1000) / 1000;

// ─── §2.2 逐层管道：L0 加密 → L1 脱敏 → L2…L6 逐层生成/校验/查重 ────────────────

/** 已生成层 → layer_specs 版本记录（只记录真实产出的层） */
export function layerSpecsFrom(generated: Partial<Record<RefineLayer, string>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const id of LAYER_ORDER) {
    if (generated[id] !== undefined) out[id] = `v1:${layerSpecOf(id).name}`;
  }
  return out;
}

/** L6 输入：L1–L5 全部已生成层（阶梯收敛，不把 L0 送进 LLM） */
export function buildL6Input(generated: Partial<Record<RefineLayer, string>>): string {
  return LAYER_ORDER
    .filter((id) => id !== 'L6' && generated[id] !== undefined)
    .map((id) => `[${id}] ${generated[id]}`)
    .join('\n');
}

interface LayerGenerator {
  /** 是否有真实 LLM 可生成 L2–L6（stub/无模型/未实现 → false） */
  readonly canLlm: boolean;
  /** OPT-2：`opts.temperature` 只给重试用（bad_json 用 0.2），缺省沿用供应商默认。 */
  call(layer: RefineLayer, input: string, opts?: { temperature?: number }): Promise<string>;
  calls(): number;
}

/**
 * 逐层 LLM 调用器（§2.2 不变量 1）：L2–L6 每层一次，输入只能是上一层。
 * 旧 Provider 只实现 refine（一次返回多层）时，仅以 L1 调用一次并按层取用，
 * 保证 L0 原文永不送 LLM；新 Provider 应实现 refineLayer。
 */
export function makeLayerGenerator(
  llm: LlmProvider | undefined,
  model: string | undefined,
  category: Category,
  request_id: string,
): LayerGenerator {
  const canLlm = Boolean(
    llm && llm.isStub === false && model
    && (typeof llm.refineLayer === 'function' || typeof llm.refine === 'function'),
  );
  let calls = 0;
  let legacy: Promise<Partial<Record<RefineLayer, string>>> | null = null;
  return {
    canLlm,
    calls: () => calls,
    async call(layer, input, opts) {
      if (!llm || !model) return '';
      if (typeof llm.refineLayer === 'function') {
        calls++;
        const out = await llm.refineLayer(model, layer, input, category, {
          request_id, usage: 'write', max_tokens: layerMaxOutputTokens(layer),
          ...(opts?.temperature === undefined ? {} : { temperature: opts.temperature }),
        });
        return typeof out === 'string' ? out.trim() : '';
      }
      if (!legacy) {
        calls++;
        legacy = llm.refine!(model, input, category, { request_id, usage: 'write' }).then((all) => {
          const out: Partial<Record<RefineLayer, string>> = {};
          for (const id of LAYER_ORDER) {
            const v = all[`content_${id.toLowerCase()}` as keyof typeof all];
            if (typeof v === 'string' && v.trim()) out[id] = v.trim();
          }
          return out;
        });
      }
      const all = await legacy;
      return all[layer] ?? '';
    },
  };
}

// ─── coreWrite ─────────────────────────────────────────────────────────────────

export interface WriteInput {
  content: string;
  category: Category;
  project_id: string;
  user_id?: string;
  session_id?: string;
  source_agent?: string;
  /** 写入通道（页面来源）；审计用，不冒充 created_by_agent */
  source_kind?: string;
  /** 调用方标识（MCP initialize.clientInfo / 显式身份头 / 本机页面固定标识）；只落审计，旧行缺省即未记录 */
  client?: string;
  /** A4（§2.3）扩展打分旋钮：显式传入才落库；未传 → scoreMemory 走默认 0.5（兼容存量） */
  importance?: number;
  confidence?: number;
  half_life_days?: number;
  tags?: string[];
}

export interface WriteCtx {
  storage: StorageBackend;
  vector: VectorBackend;
  account: { user_id: string; team_id: string; enterprise_id: string };
  request_id: string;
  now: number;
  /** 仅当明确非 stub 的 Provider 注入时才生成 L2–L6；缺省/stub → 只落 L1 */
  llm?: LlmProvider;
  /** 反代理选中的模型（与 llm.refineLayer/refine 配对；缺省 = 不走 LLM） */
  llmModel?: string;
  /** L0 写密钥端口（§4.4.4）：缺省/未解锁 → E_L0_LOCKED，绝不落明文 */
  l0?: L0Port;
  /**
   * L0-first 拦截标记写入口（2026-11-17 用户拍板：不建独立备份文件）：质量门拦截的条目不再纯丢弃——
   * 原文密文以 bak_* 键落主 L0 库（status=filtered + 归属人），统计可区分、可显示、可人工重判生成 L1。
   * 未接端口 → 保留旧行为（只写拦截审计，不落标记条目）。
   */
  l0Backup?: { put(mem_id: string, blob: L0Blob): Promise<void> };
  /**
   * 批次91（2026-12-12）：模型判定器（规则门通过后再判「有没有可复用的实质信息」）。
   * 缺省 = 不注入 → 只跑规则门，结果里如实标 `model.used=false`，绝不假装判过。
   */
  gateJudge?: import('./modelGate.ts').ModelJudgeOptions;
  /** 批次91：模型判定策略（缺省 DEFAULT_MODEL_GATE：block + 0.7 门槛） */
  gateConfig?: Partial<import('./qualityGate.ts').ModelGateConfig>;
}

/**
 * A4（§2.3）：MCP `write_memory` 扩展打分旋钮的统一入参校验（TCP mcp.ts / HTTP mcpHttp.ts 共用）。
 * 全部可选；非法即返回带字段名的 error 文案（调用方回 -32602 / isError），合法则产出钳制前的原始值
 * （coreWrite 落库时再做 CLAMP 钳制）。未传入的字段不出现在 knobs 里 → 记录不带该字段，
 * scoreMemory 走默认 0.5（兼容存量，不引发分数漂移）。
 */
export function parseWriteKnobs(p: Record<string, unknown>): {
  knobs: Pick<WriteInput, 'importance' | 'confidence' | 'half_life_days' | 'tags'>;
  error?: string;
} {
  const knobs: Pick<WriteInput, 'importance' | 'confidence' | 'half_life_days' | 'tags'> = {};
  if (p.importance !== undefined) {
    const v = p.importance;
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1) {
      return { knobs, error: 'write_memory.importance 须为 0–1 的数字' };
    }
    knobs.importance = v;
  }
  if (p.confidence !== undefined) {
    const v = p.confidence;
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1) {
      return { knobs, error: 'write_memory.confidence 须为 0–1 的数字' };
    }
    knobs.confidence = v;
  }
  if (p.half_life_days !== undefined) {
    const v = p.half_life_days;
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) {
      return { knobs, error: 'write_memory.half_life_days 须为 ≥1 的整数（天）' };
    }
    knobs.half_life_days = v;
  }
  if (p.tags !== undefined) {
    if (!Array.isArray(p.tags) || p.tags.some((t) => typeof t !== 'string')) {
      return { knobs, error: 'write_memory.tags 须为字符串数组' };
    }
    const cleaned = (p.tags as string[]).map((t) => t.trim()).filter((t) => t.length > 0);
    if (cleaned.length > 0) knobs.tags = cleaned;
  }
  return { knobs };
}

/**
 * 写入主流程（§2.2 不变量 1–8 + 批次63）：
 *   写密钥校验 → 质量门（前置）→ L0 封存 → 通过者入 L0 主库并建 L1 → 逐层（生成 → 规格校验 → 该层查重）→ 命中即分支嫁接并停止。
 * 质量门未通过者：不入 L0 主库，仅以密文落 L0 备份库供重判 + 审计留痕。
 * 新记忆保留自己的 L0/L1..Lk；目标记忆只刷新 grafted_from/confidence/last_access，
 * L1–L6 文本一字不改（§6.2）。
 */
export async function coreWrite(input: WriteInput, ctx: WriteCtx): Promise<WriteResult> {
  if (!isCategory(input.category)) {
    throw new Error(`非法 category：${String(input.category)}（允许：fact/decision/pitfall/insight/preference/context）`);
  }
  const { storage, vector, account, request_id, now } = ctx;
  // 批次48 A12：真实耗时采样（不含渲染/网络，只覆盖本条写入的内核路径：质量门→加密→查重→分层）
  const costStart = Date.now();
  const dim = dimOf(vector);
  const auditRef: AuditRef = { request_id, action: 'write' };

  // 1) 写密钥先确认（§4.4.4 + L0-first 落库口径）：无写密钥 → E_L0_LOCKED。
  //    必须在质量门之前 fail-closed：拦截条目也要封存密文落备份库，没有写密钥就无法留下重判凭据。
  if (!ctx.l0) {
    throw new MemAgentError('E_L0_LOCKED', 'L0 写密钥未解锁：请输入 L0 管理密码解锁写密钥后再写入（桌面端安全页「L0 管理」，或写入被挡处的解锁框；§4.4.4）');
  }

  // 2) 质量门前置（批次63，用户 2026-11-19 拍板）：先判定，再决定是否加密入 L0 主库。
  //    通过 → 封存密文入 L0 主库并建 L1 行；不通过 → 拒绝入 L0 主库，仅以密文落 L0 备份库供重判。
  //    批次91：规则门之后接模型判定（用户 2026-12-12 拍板）——规则先挡确定噪声，模型再判语义。
  const quality = await checkL0ToL1QualityWithModel(input.content, {
    judge: ctx.gateJudge ?? {},
    config: ctx.gateConfig,
  });

  // 原文先封存为密文：两条分支共用（通过者入主库、拦截者落备份库）；备份库只收 v2/v1 信封。
  let content_l0_enc: string;
  try {
    content_l0_enc = await ctx.l0.seal(input.content);
  } catch (e) {
    if (e instanceof MemAgentError) throw e;
    // 批次149（BUG-05）：加密**失败**不等于「密钥未解锁」，绝不能复用 E_L0_LOCKED。
    // 旧实现重包成 E_L0_LOCKED + `isL0LockedError` 按文本匹配 → pending 重放把磁盘满/DEK 损坏
    // 一律当「仍锁定」（不计 attempts、不留 last_error），条目既不暴露原因也永不进死信，
    // 每次 flush 都静默重试一次，用户永远看不到真正的病因。
    throw new MemAgentError('E_L0_SEAL_FAILED', `L0 加密失败：${String((e as Error)?.message ?? e)}`);
  }

  // 2b) 质量门未通过：不建 L1 行、不入 L0 主库，原文密文落备份库（可重判），审计留痕，绝不静默丢弃。
  if (!quality.ok) {
    const owner = input.user_id ?? ctx.account.user_id;
    let backup_id: string | undefined;
    if (ctx.l0Backup) {
      try {
        backup_id = `bak_${ulid()}`;
        await ctx.l0Backup.put(backup_id, {
          envelope: content_l0_enc,
          sealed_at: now,
          owner_user_id: owner,
          project_id: input.project_id,
          status: 'filtered',
          filter_code: quality.code ?? 'unspecified',
          filter_reason: quality.reason,
          source_agent: input.source_agent,
        });
      } catch (e) {
        // 备份写失败不掩盖拦截事实：如实记进审计（backup_error），仍按 filtered 返回，绝不假装已备份
        await storage.appendAudit({
          ...auditRef, project_id: input.project_id, user_id: input.user_id, ts: now,
          detail: {
            ...filteredAuditDetail(input.content, quality),
            source_agent: input.source_agent, source_kind: input.source_kind,
            session_id: input.session_id,
            client: input.client,
            backup_error: String((e as Error)?.message ?? e),
          },
        });
        return {
          mem_id: '',
          dedup: { action: 'filtered', sim: -1 },
          spec_violations: [`L0→L1 质量门拦截: ${quality.reason}`],
          audit: auditRef,
        };
      }
    }
    await storage.appendAudit({
      ...auditRef, project_id: input.project_id, user_id: input.user_id, ts: now,
      detail: {
        ...filteredAuditDetail(input.content, quality),
        source_agent: input.source_agent, source_kind: input.source_kind,
        session_id: input.session_id,
            client: input.client,
        ...(backup_id ? { backup_id, l0_backup: true } : {}),
      },
    });
    return {
      mem_id: '',
      dedup: { action: 'filtered', sim: -1 },
      spec_violations: [`L0→L1 质量门拦截: ${quality.reason}`],
      audit: auditRef,
    };
  }
  const contentL1 = quality.content!;

  // 2) 查重候选：同 project、未删除；层文本由 findDuplicate 按层过滤（深层记忆也含浅层）
  const candidates = (await storage.listMemories({ project_id: input.project_id })).filter((m) => !m.deleted);

  // 2c) 精确去重（2026-12-01 用户拍板：**只要入库就去重**，不止采集导出这一路）。
  //     这是全部入库路径的唯一咽喉（会话采集 / 网页导出 / MCP write_memory / Web 写入页 / webhook
  //     都经 coreWrite），因此放在这里就能一次覆盖，不需要在每个调用方各写一套。
  //     判据：归一化后逐字相同（见 dedup.normalizeExactKey）→ 不新建行，只把已有行的访问时间刷新到今天，
  //     返回 dedup.action='duplicated'，并写一条审计（旧行为：完全重复也新建一行，真实库因此积了约 20% 重复）。
  //     键太短（< EXACT_DEDUP_MIN_KEY）不参与，宁可放过也不误杀，交回五层查重与质量门。
  //     性能：比对走 memoryExactDigest 的逐行摘要缓存（首次建索引 ~395ms，之后每次 1–3ms），
  //     否则 8000 行全量归一化会让每次写入多花 ~395ms（实测）。
  const exactKey = normalizeExactKey(contentL1);
  if (exactKey.length >= EXACT_DEDUP_MIN_KEY) {
    const digest = digestNormalizedKey(exactKey);
    const hit = candidates.find((m) => memoryExactDigest(storage, m) === digest);
    if (hit) {
      const refreshed: Memory = { ...hit, last_access_time: now, updated_at: now };
      try {
        await storage.putMemory(refreshed, {
          owner_user_id: input.user_id ?? ctx.account.user_id,
          project_id: input.project_id,
          status: 'accepted',
          source_agent: input.source_agent,
        });
      } catch (e) {
        // 刷新失败不改变「这条已经存在」的事实：仍按重复返回，但把失败如实记进审计
        await storage.appendAudit({
          ...auditRef, project_id: input.project_id, user_id: input.user_id, ts: now,
          detail: {
            dedup: 'exact_duplicate', duplicate_of: hit.mem_id,
            touch_error: String((e as Error)?.message ?? e),
            source_agent: input.source_agent, source_kind: input.source_kind,
            session_id: input.session_id,
            client: input.client,
            cost_ms: Math.max(0, Date.now() - costStart),
          },
        });
        return {
          mem_id: hit.mem_id,
          dedup: { action: 'duplicated', sim: 1 },
          audit: auditRef,
        };
      }
      await storage.appendAudit({
        ...auditRef, project_id: input.project_id, user_id: input.user_id, ts: now,
        detail: {
          dedup: 'exact_duplicate',
          category: input.category,
          mem_id: hit.mem_id,
          duplicate_of: hit.mem_id,
          source_agent: input.source_agent,
          source_kind: input.source_kind,
          session_id: input.session_id,
            client: input.client,
          cost_ms: Math.max(0, Date.now() - costStart),
        },
      });
      return {
        mem_id: hit.mem_id,
        dedup: { action: 'duplicated', sim: 1 },
        audit: auditRef,
      };
    }
  }

  // 批次48 A23：查重权重/阈值以账本生长配置为准（无记录/坏记录 → 默认常量；旧账本无需迁移）
  const growth = growthConfigFromLedger(await storage.listMemories({}));
  const dedupPolicy: DedupPolicy = { weights: growth.weights, thresholds: growth.thresholds };

  // 3) 逐层生成 → 校验 → 查重；命中即嫁接停止（不再生成下一层）
  const generator = makeLayerGenerator(ctx.llm, ctx.llmModel, input.category, request_id);
  // 批次40-C：这一行该炼到哪几层由 L1 的有效字数决定（料不够不硬凑深层，见 targetLayers）
  const targets = targetLayers(meaningfulLength(contentL1));
  const generated: Partial<Record<RefineLayer, string>> = {};
  const decisions: LayerDecision[] = [];
  const violations: string[] = [];
  let refineError: string | undefined;
  let graft: { target: Memory; layer: RefineLayer; score: number; threshold: number } | null = null;
  // OPT-1（影子模式）：只在「分数过阈值、真要嫁接」时计算，只写审计、不参与任何行为分支。
  // 历史行没有这个字段 = 当时未计算，绝不回填（回填等于伪造）。
  let graftDelta: (GraftDelta & { target_id: string; layer: RefineLayer; action: GraftAction }) | null = null;
  // 批次48 A23.3：写入期决策埋点 —— 最优候选的五维分 + 当时阈值 + 是否合并。
  // 只记「真正参与决策的那一对」（每层覆盖为最深一层/命中层），旧记录没有这段就不参与回归
  // （规则 6：冷启动不回溯推断历史五维分）。
  let dedupEval: {
    schema_v: number; layer: RefineLayer; dims: DimensionScores;
    score: number; threshold: number; merged: boolean;
    policy: { weights: DedupPolicy['weights']; thresholds: DedupPolicy['thresholds'] };
  } | null = null;

  for (let i = 0; i < targets.length; i++) {
    const layer = targets[i];
    let text: string;
    let by: 'local' | 'llm';

    if (layer === 'L1') {
      text = contentL1;
      by = 'local';
    } else {
      if (!generator.canLlm) {
        decisions.push({ layer, action: 'skipped', by: 'none', reason: '未接入真实 LLM：只落 L1（refined_by=stub）' });
        break;
      }
      const upstream = layer === 'L6' ? buildL6Input(generated) : generated[targets[i - 1]];
      if (!upstream) {
        decisions.push({ layer, action: 'stopped', by: 'none', reason: `缺少上游 ${targets[i - 1]}，阶梯中断` });
        break;
      }
      try {
        text = await generator.call(layer, upstream);
      } catch (e) {
        refineError = String((e as Error)?.message ?? e);
        decisions.push({ layer, action: 'invalid', by: 'llm', reason: `LLM 调用失败：${refineError}` });
        break;  // 传输失败 = 该行的引擎预算已用完，不再往下烧
      }
      const bad = checkLayerSpecDetailed(layerSpecOf(layer), text, upstream);
      if (bad.length > 0) {
        violations.push(...bad.map((v) => v.reason));
        decisions.push({ layer, action: 'invalid', by: 'llm', code: bad[0].code, reason: bad.map((v) => v.reason).join('；') });
        // L6 是独立通道（检索索引，不吃上游连续性）：中间层判废也要跳过去再试它一次
        const l6 = targets.indexOf('L6');
        if (layer !== 'L6' && l6 > i) { i = l6 - 1; continue; }
        break;
      }
      by = 'llm';
    }

    generated[layer] = text;
    // 每层查重：命中 → 分支嫁接并停止；未命中 → 记录分数继续下一层
    const dup = await findDuplicate(text, layer, candidates, {
      dim, request_id, llm: ctx.llm, model: ctx.llmModel, policy: dedupPolicy,
    });
    if (dup.best) {
      dedupEval = {
        schema_v: DEDUP_EVAL_SCHEMA_V, layer, dims: { ...dup.best.dims },
        score: round3(dup.best.score), threshold: dup.threshold,
        merged: dup.best.score >= dup.threshold,
        policy: { weights: { ...dedupPolicy.weights }, thresholds: { ...dedupPolicy.thresholds } },
      };
    }
    if (dup.best && dup.best.score >= dup.threshold) {
      const delta = computeGraftDelta(text, dup.best.mem, { layer });
      const action = graftActionFor(delta, GRAFT_DELTA_MODE);
      graftDelta = { ...delta, target_id: dup.best.mem.mem_id, layer, action };
      if (action === 'detach') {
        // 影子模式不会走到这里（graftActionFor 恒返回 graft）；enforce 下拒绝嫁接：
        // 目标一字不改、新行独立保留，审计用 graft_skipped 说明原因。
        dedupEval = dedupEval ? { ...dedupEval, merged: false } : dedupEval;
        decisions.push({
          layer, action: 'generated', by, score: dup.best.score, threshold: dup.threshold,
          candidates: dup.evaluated, reason: `差异过大（containment=${delta.containment}），拒绝嫁接`,
        });
        break;
      }
      decisions.push({
        layer, action: 'duplicate', by, score: dup.best.score, threshold: dup.threshold,
        candidates: dup.evaluated, reason: `命中 ${dup.best.mem.mem_id}（分支嫁接）`,
      });
      graft = { target: dup.best.mem, layer, score: dup.best.score, threshold: dup.threshold };
      break;
    }
    decisions.push({
      layer, action: 'generated', by, score: dup.best?.score, threshold: dup.threshold,
      candidates: dup.evaluated,
    });
  }

  const produced = LAYER_ORDER.filter((id) => generated[id] !== undefined);
  const deepest = headlineLayer(produced, targets);
  const mainContent = generated[deepest]!;
  // 批次27 P2-4 + 批次40-C：refined_by 诚实化。llm = 本行该炼的层全炼到了（深度按料给，
  // 不再要求每条都到 L6）；中途失败/违规的残缺产物标 llm_partial，不冒充全量精炼。
  const llmTouched = produced.some((id) => id !== 'L1');
  const refinedBy: 'stub' | 'llm' | 'llm_partial' = !llmTouched
    ? 'stub'
    : !graft && !isFullyRefined(produced, targets)
      ? 'llm_partial'
      : 'llm';

  const mem: Memory = {
    mem_id: `mem_${ulid()}`,
    project_id: input.project_id,
    user_id: input.category === 'preference' ? input.user_id : undefined,
    enterprise_id: account.enterprise_id,
    team_id: account.team_id,
    category: input.category,
    layer: deepest,
    content_l0_enc,
    // §4.4.6：v2 只存密文，content_orig 永不写入（旧数据走 l0MigrateLegacy）
    content: mainContent,
    // REQ-014 / T3：原文摘录（脱敏后 ≤200 字）；与摘要同文时仍保留，拼装侧负责去重
    ...(() => {
      const excerpt = buildSourceExcerpt(input.content);
      return excerpt ? { source_excerpt: excerpt } : {};
    })(),
    content_l1: contentL1,
    content_l2: generated.L2,
    content_l3: generated.L3,
    content_l4: generated.L4,
    content_l5: generated.L5,
    content_l6: generated.L6,
    refined_by: refinedBy,
    layer_specs: layerSpecsFrom(generated),
    layers_generated_at: now,
    // 批次36-A：这一行是按哪一版质量门放进来的（历史行无字段 → 回放/重判按 v1 处理）
    quality_gate_v: QUALITY_GATE_VERSION,
    graft_to: graft?.target.mem_id,
    graft_layer: graft?.layer,
    decay_class: 'hot',
    pinned: false,
    locked: false,
    version: 1,
    created_by_agent: input.source_agent,
    created_at: now,
    last_access_time: now,
    updated_at: now,
    sha256: sha256hex(mainContent),
  };
  mem.embedding = embedSync(contentL1, dim); // 语义向量从 L1 生成（§2.2 不变量 7）
  // A4（§2.3）：显式传入的打分旋钮才落库；未传 → 不带该字段，scoreMemory 走默认 0.5（兼容存量）
  if (input.importance !== undefined) mem.importance = clamp(input.importance, CLAMP.importance);
  if (input.confidence !== undefined) mem.confidence = clamp(input.confidence, CLAMP.confidence);
  if (input.half_life_days !== undefined) mem.half_life_days = Math.max(1, input.half_life_days);
  if (input.tags !== undefined && input.tags.length > 0) {
    mem.tags = input.tags.map((t) => String(t).trim()).filter((t) => t.length > 0);
  }
  // 批次44-D5-4：显式传入才落库（历史行不带该字段 → 不进 session 视图，绝不拿 created_at 冒充）
  if (input.session_id !== undefined && input.session_id.trim()) {
    mem.session_id = input.session_id.trim();
  }
  // L0-first：主行密文拆行进原数据库时，随行带上归属/状态元数据（租户隔离 + 备份语义）
  await storage.putMemory(mem, {
    owner_user_id: input.user_id ?? ctx.account.user_id,
    project_id: input.project_id,
    status: 'accepted',
    source_agent: input.source_agent,
  });
  await vector.upsert(mem.mem_id, contentL1, { project_id: input.project_id, layer: deepest });

  if (graft) {
    // RISK-07（批次157）：目标刷新走 CAS（version + content 双匹配），并发改写同一目标时重读重试；
    // 绝不用旧内存快照盲写覆盖并发的 grafted_from/confidence 更新。文本仍一字不改。
    const action = graftDelta?.action ?? 'graft';
    const buildTarget = (t: Memory): Memory => ({
      ...t,
      grafted_from: (t.grafted_from ?? []).includes(mem.mem_id)
        ? [...(t.grafted_from ?? [])]
        : [...(t.grafted_from ?? []), mem.mem_id],
      confidence: clamp((t.confidence ?? 0.5) + graftConfidenceStep(action), CLAMP.confidence),
      last_access_time: now,
      version: t.version + 1,
      updated_at: now,
    });
    if (!storage.compareAndSwapMemory) {
      await storage.putMemory(buildTarget(graft.target));
    } else {
      let cur = graft.target;
      let applied = false;
      for (let attempt = 0; attempt < 5; attempt++) {
        if (await storage.compareAndSwapMemory(cur, buildTarget(cur))) { applied = true; break; }
        const latest = await storage.getMemory(cur.mem_id);
        if (!latest || latest.deleted) break; // 目标已删：不复活
        cur = latest;
      }
      // 多轮仍冲突：保留并发写者结果，不盲写覆盖（新行 graft_to 已落，反向缺失交完整性核对）
      void applied;
    }
  }

  // 层键沿用 Memory 字段名（content_l1..l6），与写入回执/Webhook 预览同一口径
  const layersOut: Record<string, string> = {};
  for (const id of produced) layersOut[`content_${id.toLowerCase()}`] = generated[id]!;

  await storage.appendAudit({
    ...auditRef, project_id: input.project_id, user_id: input.user_id, ts: now,
    enterprise_id: account.enterprise_id,
    team_id: account.team_id,
    detail: {
      dedup: graft ? 'grafted' : 'new',
      category: input.category,
      source_agent: input.source_agent,
      source_kind: input.source_kind,
      client: input.client,
      l0_encrypted: true,
      l0_envelope_v: 2,
      layers: produced,
      refined_by: refinedBy,
      llm_calls: generator.calls(),
      layer_decisions: decisions,
      spec_violations: violations,
      refine_error: refineError,
      graft_to: graft?.target.mem_id,
      graft_layer: graft?.layer,
      // OPT-1：影子期只记录；enforce 拒绝嫁接时这里为空 + graft_skipped 说明原因
      ...(graftDelta ? { graft_delta: graftDelta } : {}),
      ...(graftDelta?.action === 'detach' ? { graft_skipped: 'low_containment' } : {}),
      score: graft ? round3(graft.score) : 0,
      threshold: graft?.threshold,
      mem_id: mem.mem_id,
      cost_ms: Math.max(0, Date.now() - costStart),
      // 批次48 A23.3：回归样本埋点（schema_v=1；无候选时 null，绝不事后补算）
      dedup_eval: dedupEval,
    },
  });
  if (graft) {
    await storage.appendAudit({
      request_id, action: 'graft', ts: now, project_id: input.project_id, user_id: input.user_id,
      enterprise_id: account.enterprise_id,
      team_id: account.team_id,
      detail: {
        new_id: mem.mem_id, target_id: graft.target.mem_id, layer: graft.layer,
        score: round3(graft.score), threshold: graft.threshold,
        client: input.client,
      },
    });
  }

  return {
    mem_id: mem.mem_id,
    dedup: graft
      ? { action: 'grafted', sim: round3(graft.score), graft_to: graft.target.mem_id, graft_layer: graft.layer }
      : { action: 'new', sim: 0 },
    layers: layersOut,
    refined_by: refinedBy,
    spec_violations: violations,
    refine_error: refineError,
    layer_decisions: decisions,
    audit: auditRef,
  };
}

// ─── coreBrowse ────────────────────────────────────────────────────────────────

/**
 * browse（§4.1 / §4.4）：L0 查阅只认连续会话 `l0_session_id`（端壳主进程解密）。
 * 无会话 → 全遮罩 + l0_auth_fail(no_grant)；会话过期 → l0_auth_fail(expired) + E_L0_EXPIRED；
 * 任一命中记忆解密失败 → 整次 E_AUTH_L0（全有或全无），绝不返回部分明文。
 */
export async function coreBrowse(
  req: BrowseReq,
  ctx: {
    storage: StorageBackend; request_id: string; now: number; l0?: L0Port; user_id?: string; form?: Form;
    /** 批次37：L0 密文已拆到独立原数据库时，行只带 has_l0，信封从这里取 */
    l0Blobs?: L0BlobStore;
  },
): Promise<BrowseResult> {
  const { storage, request_id, now } = ctx;
  const mems = await storage.listMemories({ project_id: req.project_id });
  const isL0 = req.layer === 'L0';
  const sessionId = req.l0_auth?.l0_session_id;

  const FIELD: Record<string, keyof Memory> = {
    L1: 'content_l1', L2: 'content_l2', L3: 'content_l3',
    L4: 'content_l4', L5: 'content_l5', L6: 'content_l6',
  };

  if (!isL0) {
    // 批次27 P2-2：表外 layer 不再静默过滤成「空结果 + 成功审计」，直接报错
    if (!(req.layer in FIELD)) throw new Error(`E_BAD_LAYER: 非法 layer ${String(req.layer)}（允许 L0–L6）`);
    const rows = mems
      .filter((m) => {
        const v = m[FIELD[req.layer]] as string | undefined;
        return typeof v === 'string' && v.trim().length > 0;
      })
      .map((m) => ({ mem_id: m.mem_id, content: (m[FIELD[req.layer]] as string) ?? '' }));
    await storage.appendAudit({
      request_id, action: 'log_view', ts: now, project_id: req.project_id, user_id: ctx.user_id,
      detail: { layer: req.layer, form: ctx.form },
    });
    return { rows, l0_masked: false, audit: { request_id, action: 'log_view' } };
  }

  // 批次37：L0 密文可以在行上（未拆库/旧数据），也可以在**独立的 L0 原数据库**里（行只带 has_l0）。
  // 未授权时不取信封（省掉整库的 L0 库读取），只按「这条声明有自己的 L0」遮罩。
  const claims = mems.filter((m) => Boolean(m.content_l0_enc) || Boolean(m.has_l0)).map((m) => m.mem_id);
  const claimSet = new Set(claims);

  const maskedRows = (): BrowseRow[] => mems.map((m) => ({
    mem_id: m.mem_id,
    content: claimSet.has(m.mem_id) ? '[L0 已加密 · 需授权]' : '',
  }));

  if (!sessionId || !ctx.l0) {
    await storage.appendAudit({
      request_id, action: 'l0_auth_fail', ts: now, project_id: req.project_id, user_id: ctx.user_id,
      detail: { reason: 'no_grant', form: ctx.form },
    });
    return { rows: maskedRows(), l0_masked: true, audit: { request_id, action: 'l0_auth_fail' } };
  }

  let info: Awaited<ReturnType<NonNullable<L0Port['sessionInfo']>>> | undefined;
  try {
    info = await ctx.l0.sessionInfo?.(sessionId);
  } catch (e) {
    await storage.appendAudit({
      request_id, action: 'l0_auth_fail', ts: now, project_id: req.project_id, user_id: ctx.user_id,
      detail: { reason: 'expired', form: ctx.form },
    });
    throw e;
  }
  if (info && info.scope_project_ids[0] !== '*' && !info.scope_project_ids.includes(req.project_id)) {
    await storage.appendAudit({
      request_id, action: 'l0_auth_fail', ts: now, project_id: req.project_id, user_id: info.user_id,
      detail: { reason: 'no_grant', form: ctx.form, grant_id: info.grant_id },
    });
    return { rows: maskedRows(), l0_masked: true, audit: { request_id, action: 'l0_auth_fail' } };
  }

  // 已授权才取信封：行上的旧数据直接用，拆库后的行从 L0 原数据库取（有批量口就一次取完）
  const envelope = new Map<string, string>();
  for (const m of mems) if (m.content_l0_enc) envelope.set(m.mem_id, m.content_l0_enc);
  const need = claims.filter((id) => !envelope.has(id));
  if (need.length && ctx.l0Blobs) {
    if (ctx.l0Blobs.getAll) {
      for (const [id, env] of await ctx.l0Blobs.getAll(need)) envelope.set(id, env);
    } else {
      for (const id of need) {
        const blob = await ctx.l0Blobs.get(id);
        if (blob) envelope.set(id, blob.envelope);
      }
    }
  }
  // 断链（行说有 L0、库里取不到）绝不静默当空正文：记审计 + 显式报错（批次37）
  const missing = claims.filter((id) => !envelope.has(id));
  if (missing.length) {
    await storage.appendAudit({
      request_id, action: 'l0_auth_fail', ts: now, project_id: req.project_id, user_id: info?.user_id ?? ctx.user_id,
      detail: { reason: 'missing_blob', count: missing.length, mem_ids: missing.slice(0, 5), form: ctx.form },
    });
    throw new MemAgentError(
      'E_L0_MISSING_BLOB',
      `L0 原数据库取不到 ${missing.length} 条信封（记忆库行上带 has_l0）：绝不当作空正文返回`,
      { request_id, count: missing.length, mem_ids: missing.slice(0, 5) },
    );
  }

  // 租户隔离（2026-11-17）：把 L0 库里的归属元数据带给 decrypt（本人放行 / 他人须 grant / 管理员放行）
  const ownerOf = new Map<string, string | undefined>();
  if (ctx.l0Blobs) {
    if (ctx.l0Blobs.listAll) {
      for (const [id, blob] of await ctx.l0Blobs.listAll()) ownerOf.set(id, blob.owner_user_id);
    } else {
      for (const id of need) {
        const blob = await ctx.l0Blobs.get(id);
        ownerOf.set(id, blob?.owner_user_id);
      }
    }
  }

  const ids = [...envelope.keys()];
  const plain = new Map<string, string>();
  try {
    for (const mem_id of ids) {
      plain.set(mem_id, await ctx.l0.decrypt({
        l0_session_id: sessionId, project_id: req.project_id, mem_id, envelope: envelope.get(mem_id)!,
        owner_user_id: ownerOf.get(mem_id),
      }));
    }
  } catch (e) {
    const code = e instanceof MemAgentError ? e.code : 'E_AUTH_L0';
    await storage.appendAudit({
      request_id, action: 'l0_auth_fail', ts: now, project_id: req.project_id, user_id: info?.user_id ?? ctx.user_id,
      detail: {
        reason: code === 'E_L0_EXPIRED' ? 'expired' : 'decrypt_failed',
        count: ids.length, form: ctx.form, grant_id: info?.grant_id,
      },
    });
    throw e;
  }

  await storage.appendAudit({
    request_id, action: 'l0_view', ts: now, project_id: req.project_id, user_id: info?.user_id ?? ctx.user_id,
    detail: {
      grant_id: info?.grant_id, project_id: req.project_id,
      mem_ids: ids, form: ctx.form,
    },
  });
  const rows: BrowseRow[] = mems.map((m) => ({
    mem_id: m.mem_id,
    content: envelope.has(m.mem_id) ? (plain.get(m.mem_id) ?? '') : '',
  }));
  return { rows, l0_masked: false, audit: { request_id, action: 'l0_view' } };
}

// ─── coreGc ────────────────────────────────────────────────────────────────────

/**
 * gc（9.7/6.2）：单一衰减引擎 = forgetting.ts `classifyLayer`（17.7 规则）。
 * 半衰期解析统一为「显式 half_life_days 优先，否则 category policy」，
 * 由 classifyLayer → freshnessOf 内部完成；locked/pinned 豁免同源。
 * 同一时刻重复调用不会连续降档（时间未到 → 不推进）。
 *
 * 批次44-D5-3：req.dry_run=true 时只演算统计，**既不 putMemory 也不 appendAudit**，
 * 且回执 audit=null（不伪造审计引用）。未传 / false 保持原有真实落库行为不变。
 */
export async function coreGc(
  req: GcReq,
  ctx: { storage: StorageBackend; request_id: string; now: number },
): Promise<GcReport> {
  const { storage, request_id, now } = ctx;
  const dryRun = req.dry_run === true;
  const mems = await storage.listMemories({ project_id: req.project_id });
  let decayed = 0;
  for (const m of mems) {
    const next = classifyLayer(m, now);
    if (next && next !== m.decay_class) {
      if (!dryRun) await storage.putMemory({ ...m, decay_class: next, version: m.version + 1 });
      decayed++;
    }
  }
  if (dryRun) {
    return { decayed, merged: 0, conflicts_resolved: 0, request_id, audit: null };
  }
  const auditRef: AuditRef = { request_id, action: 'gc' };
  await storage.appendAudit({
    ...auditRef, ts: now, project_id: req.project_id,
    detail: { decayed, conflicts_resolved: 0 },
  });
  return { decayed, merged: 0, conflicts_resolved: 0, request_id, audit: auditRef };
}

// ─── coreGcFull（批次46-2，方案 C 薄编排） ──────────────────────────────────────

/**
 * 完整遗忘周期编排：一次 `runForgettingCycle` 同时产出「衰减段 + 摘要合并段 + 压缩段」，
 * 报告保留 `GcReport` 既有三项以兼容已接入 Agent，并新增契约 §7 六字段真值。
 *
 * 红线：
 * - `coreGc` / `ma.gc()` **一行未改**；`runForgettingCycle` 只加可选 `projectId`/`dryRun`；
 *   `main.ts` 每 6h 的生产调度不动。本函数是与 `ma.gc()` 并列的另一条入口，
 *   **勿在同一次执行里同时调用**（两者都会做层迁移，会双计）。
 * - D5：`decayed` 只是 `migrated` 的兼容别名，同一事件只出一个数。
 * - 46-3：`conflicts_resolved` 只数本周期经 `coreResolveConflict()` **真实落定**的冲突对；
 *   `resolve_conflicts=true` 必须同时给合法 `verdict`（D3/D8），否则明确拒绝、绝不默认覆盖。
 * - `dry_run=true` 全程零写入，`audit` 以真实账本判定而非按入参猜。
 */
export const GC_FULL_NOTE =
  '衰减段：decayed 是 migrated 的兼容别名（同一事件只出一个数，未双计），merged 为历史占位恒 0、由 summaries_created 取代；'
  + '摘要段：freshness_updated 实为「本轮扫描条数」而非新鲜度更新条数，scanned 为同值如实命名，'
  + 'summaries_created/summaries_filtered/merged_originals/compressed 均来自 runForgettingCycle 真实事件，'
  + 'compressed 只清向量索引副本、不动磁盘正文；'
  + '裁决段：conflicts_resolved 只数本周期真实落定的冲突对（46-3 接真），未落定 / dry_run 诚实为 0，'
  + '须 resolve_conflicts=true 与合法 verdict 同时给才落定，历史 conflict_resolve 审计不回放计数；'
  + 'dry_run=true 按当前账本快照演算、全程零写入（不落记忆/审计/索引）且 audit=null；'
  + '本入口与 ma.gc() 是两条独立路径，勿同时执行以免双计。';

export async function coreGcFull(
  req: GcFullReq,
  ctx: { storage: StorageBackend; now: number },
): Promise<GcFullReport> {
  const projectId = (req.project_id ?? '').trim();
  // 内核层防御性校验：不猜项目、不越界演算。MCP 层已有 McpToolError 前置校验，
  // 这里不新增 ErrorCode 以免扩大 types.ts 错误码枚举的影响面。
  if (!projectId) throw new Error('coreGcFull.project_id 必填且须为非空字符串');
  const dryRun = req.dry_run === true;

  // 批次46-3：裁决参数校验必须**前置**，绝不「先写了库再报错」。
  // D3/D8：resolve_conflicts=true 与合法 verdict 二者都给才落定；只给前者明确拒绝、不默认覆盖。
  const shouldResolve = req.resolve_conflicts === true;
  if (shouldResolve && !req.verdict) {
    throw new Error('coreGcFull.resolve_conflicts=true 必须同时显式给出 verdict（禁止自动 auto_override）');
  }
  if (shouldResolve && !CONFLICT_VERDICTS.includes(req.verdict!)) {
    throw new Error(`coreGcFull.verdict 非法：须为 ${CONFLICT_VERDICTS.join('/')}`);
  }

  const cycle = await runForgettingCycle(ctx.storage, ctx.now, {
    projectId,
    dryRun,
    ...(req.enabled !== undefined ? { enabled: req.enabled } : {}),
    ...(req.weeklyCompress !== undefined ? { weeklyCompress: req.weeklyCompress } : {}),
    ...(req.vector ? { vector: req.vector } : {}),
  });

  // 裁决段：只对当前真实排队的冲突对执行用户显式选定的 verdict；每对单独写审计。
  // 未落定（pending / 拒绝 / dry_run）一律不计入，历史 conflict_resolve 审计不回放。
  let conflicts_resolved = 0;
  if (shouldResolve && req.verdict) {
    const pairs = await coreListConflicts(ctx.storage, { projectId });
    for (const pair of pairs) {
      const r = await coreResolveConflict({
        old_id: pair.old_id,
        new_id: pair.new_id,
        conflict_id: pair.conflict_id,
        project_id: projectId,
        verdict: req.verdict,
        dry_run: dryRun,
      }, ctx);
      if (r.resolved) conflicts_resolved += r.conflicts_resolved;
    }
  }

  // 以真实账本判定审计是否落盘，不按入参猜（沿用 D5-3「以内核真实回执判断」口径）
  const audits = await ctx.storage.queryAudit({ request_id: cycle.request_id });
  const audit: AuditRef | null = audits.length > 0
    ? { request_id: cycle.request_id, action: 'gc' }
    : null;
  return {
    project_id: projectId,
    dry_run: dryRun,
    request_id: cycle.request_id,
    decayed: cycle.migrated,           // D5：兼容别名，不双计
    merged: 0,                         // 历史占位，由 summaries_created 取代
    conflicts_resolved,                // 46-3：只数本周期真实落定的冲突对
    freshness_updated: cycle.freshness_updated,
    scanned: cycle.freshness_updated,  // D4：如实命名
    migrated: cycle.migrated,
    summaries_created: cycle.summaries_created,
    summaries_filtered: cycle.summaries_filtered,
    merged_originals: cycle.merged_originals,
    compressed: cycle.compressed,
    audit,
    note: GC_FULL_NOTE,
  };
}

// ─── coreMemoryOp ──────────────────────────────────────────────────────────────

/**
 * 单记忆操作（17.3 / P4 调参迁移）：端壳状态变更唯一通道。
 * G4：locked 仅可 unlock；每次变更新增审计 memory_op（detail.op 归因）+ 版本推进（同步用）。
 */
export async function coreMemoryOp(
  mem_id: string,
  op: MemOp,
  ctx: { storage: StorageBackend; vector: VectorBackend; request_id: string; now: number; /** 调用方身份（2026-12-06：随 memory_op 审计落账本；缺省不写字段，不伪造归因） */ client?: string },
  patch: MemOpPatch = {},
): Promise<MemOpResult> {
  const { storage, vector, request_id, now } = ctx;
  const m = await storage.getMemory(mem_id);
  if (!m) return { ok: false, mem: null, request_id };

  // G4：locked 豁免一切后台/手动操作，仅可解锁（17.7 迁移规则同源）
  if (m.locked && op !== 'unlock') {
    await storage.appendAudit({
      request_id, action: 'memory_op', ts: now, project_id: m.project_id,
      detail: { op, blocked: 'locked', mem_id, ...(ctx.client ? { client: ctx.client } : {}) },
    });
    return { ok: false, blocked_locked: true, mem: m, request_id };
  }

  const bump = (di: number, dc: number): Memory => ({
    ...m,
    importance: clamp((m.importance ?? 0.5) + di, CLAMP.importance),
    confidence: clamp((m.confidence ?? 0.5) + dc, CLAMP.confidence),
    reinforce_count: (m.reinforce_count ?? 0) + (di > 0 ? 1 : 0),
  });

  let next: Memory | null = m;
  switch (op) {
    case 'remember': next = bump(+0.2, +0.2); break;          // 强化：升权 + reinforce 分家（17.4）
    case 'forget': next = bump(-0.2, -0.2); break;            // 降权不删（17.3）
    case 'pin': next = { ...m, pinned: true }; break;
    case 'unpin': next = { ...m, pinned: false }; break;
    case 'lock': next = { ...m, locked: true }; break;
    case 'unlock': next = { ...m, locked: false }; break;
    case 'archive': next = { ...m, decay_class: 'archived' }; break;
    case 'restore': next = { ...m, decay_class: 'hot' }; break; // 恢复即回温（15.3）
    case 'param': {                                            // P4 调参：内核钳制兜底
      next = {
        ...m,
        importance: patch.importance !== undefined ? clamp(patch.importance, CLAMP.importance) : m.importance,
        confidence: patch.confidence !== undefined ? clamp(patch.confidence, CLAMP.confidence) : m.confidence,
        half_life_days: patch.half_life_days !== undefined ? Math.max(1, patch.half_life_days) : m.half_life_days,
        pinned: patch.pinned ?? m.pinned,
        locked: patch.locked ?? m.locked,
      };
      break;
    }
    case 'migrate':                                            // P4 层迁移：目标温度由端壳六态映射
      next = { ...m, decay_class: patch.decay_class ?? m.decay_class };
      break;
    case 'delete': {                                           // 删除墓碑（D2）：清正文 + 待同步，删除可跨端传播
      const tombstone: Memory = {
        ...m,
        content: '',
        content_orig: undefined,
        content_l0_enc: undefined,
        // 批次37：墓碑同样清掉 L0——标了 has_l0 会让 FileStorage 把密文留在 L0 库里，
        // 与批次36「删除即销毁 L0 正文」的语义不一致（删掉的原始对话不该还能解出来）。
        has_l0: undefined,
        content_l1: undefined,
        content_l2: undefined,
        content_l3: undefined,
        content_l4: undefined,
        content_l5: undefined,
        content_l6: undefined,
        embedding: undefined,
        sha256: undefined,
        deleted: true,
        deleted_at: now,
        pending_sync: true,
        version: m.version + 1,
        updated_at: now,
      };
      await storage.putMemory(tombstone);
      await vector.remove(mem_id);
      await storage.appendAudit({
        request_id, action: 'memory_op', ts: now, project_id: m.project_id,
        detail: { op, deleted: true, mem_id, tombstone: true, ...(ctx.client ? { client: ctx.client } : {}) },
      });
      return { ok: true, mem: null, request_id };
    }
  }

  if (next) {
    next = { ...next, version: m.version + 1, updated_at: now };
    await storage.putMemory(next);
  }
  await storage.appendAudit({
    request_id, action: 'memory_op', ts: now, project_id: m.project_id,
    detail: { op, mem_id, importance: next?.importance, confidence: next?.confidence, decay_class: next?.decay_class, ...(ctx.client ? { client: ctx.client } : {}) },
  });
  return { ok: true, mem: next, request_id };
}

// ─── coreFeedback ──────────────────────────────────────────────────────────────

/**
 * 用户反馈（17.4 trust_delta，P9 提交入口）：
 * confirm confidence +0.1（reinforce_count 分家计数）+ 批次 C2 延寿：显式 half_life_days +3（封顶 90 天，
 * 已 ≥90 不再动；未显式设置的不猜类别默认值，不固化策略）；
 * reject confidence −0.05（下限钳制 0.05）；disputed 不动分，挂 9.7 裁决（conflict_id）。
 */
export async function coreFeedback(
  mem_id: string,
  kind: FeedbackKind,
  ctx: {
    storage: StorageBackend; request_id: string; now: number;
    /** 批次48 A13：用户在反馈页打的真实评分（1–5）与原因，随 memory_op 审计落账本，供 P9 统计真实分布 */
    rating?: number; comment?: string;
    /** T2（2026-11-29）：调用方身份（MCP 客户端）。缺省不写字段，不伪造「已归因」。 */
    client?: string;
    /** F9（2026-12-09）：本次反馈归因到的召回 request_id；缺省不写字段。
     * 生命周期候选按「不同召回次数」判重，没有它就只能退回 request_id，永远只有 1 次。 */
    recall_id?: string;
  },
): Promise<FeedbackResult> {
  const { storage, request_id, now, rating, comment } = ctx;
  const m = await storage.getMemory(mem_id);
  if (!m) return { ok: false, mem: null, trust_delta: 0, request_id };

  let delta = 0;
  let next: Memory = m;
  // 批次61 GAP-2：两条回灌结果（降档 / 冲突配对）先收集，审计统一追加在最后，保持
  // 「先落记忆、再落审计」的既有顺序不变（历史审计序不得改变）。
  let rejectOutcome: { policy: FeedbackPolicy; rejects: number; reached: boolean; from: DecayClass; to: DecayClass | null } | null = null;
  let pairing: ConflictPairing | null = null;

  if (kind === 'confirm') {
    delta = 0.1;
    // 批次 C2：显式 confirm 延寿——已显式设置 half_life_days 的记忆 +3（封顶 90，已 ≥90 不再动）；
    // 未显式设置的不动（不猜类别默认值，避免把策略默认固化进记录）。implicit 弱信号不走本分支、永不延寿。
    const curHld = m.half_life_days;
    const nextHld = curHld !== undefined && curHld < 90 ? Math.min(curHld + 3, 90) : undefined;
    next = {
      ...m,
      confidence: clamp((m.confidence ?? 0.5) + delta, CLAMP.confidence),
      reinforce_count: (m.reinforce_count ?? 0) + 1, // 用户确认与召回命中分家（17.4）
      ...(nextHld !== undefined ? { half_life_days: nextHld } : {}),
    };
  } else if (kind === 'reject') {
    delta = -0.05;
    next = { ...m, confidence: clamp((m.confidence ?? 0.5) + delta, CLAMP.confidence) };
    // 默认 policy.enabled=false → 与改造前逐字一致（AC B1）；只有用户显式启用才可能降档
    const policy = feedbackPolicyFromLedger(await storage.listMemories({ project_id: 'P_SYSTEM' }));
    const tally = tallyRejects(await storage.queryAudit({ action: 'memory_op' }), mem_id, now, policy);
    const to = tally.reached ? downgradeClass(next.decay_class) : null;
    if (to) next = { ...next, decay_class: to };
    if (tally.reached) {
      rejectOutcome = { policy, rejects: tally.rejects, reached: true, from: m.decay_class, to };
    }
  } else {
    // disputed：转人工（P7 冲突裁决队列），trust 分不动。
    // 批次61 GAP-2（AC B3）：单条挂 id 时 conflict.ts 路径 1「恰好两条」永远不成立 →
    // 这里补一条真实对手（同项目、live、向量相似度 ≥ 0.75），找不到就如实保留单条。
    const cid = m.conflict_id ?? `cf_${request_id.slice(-8)}`;
    next = { ...m, conflict_id: cid };
    const scope = await storage.listMemories({ project_id: m.project_id });
    const found = findConflictCounterpart(m, scope, cid);
    if (found.counterpart && !found.counterpart.existing) {
      const mate = scope.find((x) => x.mem_id === found.counterpart!.mem_id);
      if (mate) {
        // 只改 conflict_id + 版本钟；正文/层级/分数一律不动——配对不是裁决，不能替用户下结论
        await storage.putMemory({ ...mate, conflict_id: cid, version: mate.version + 1, updated_at: now });
      }
    }
    pairing = { conflict_id: cid, counterpart: found.counterpart, ...(found.reason ? { reason: found.reason } : {}) };
  }
  next = { ...next, version: m.version + 1, updated_at: now };
  await storage.putMemory(next);
  // 评分只接受 1–5 整数；缺省/非法不落字段（历史与 MCP 入口没有评分 → 统计时按「未评分」处理，不补默认星）
  const rated = typeof rating === 'number' && Number.isInteger(rating) && rating >= 1 && rating <= 5 ? rating : undefined;
  const note = typeof comment === 'string' && comment.trim() ? comment.trim() : undefined;
  await storage.appendAudit({
    request_id, action: 'memory_op', ts: now, project_id: m.project_id,
    detail: {
      op: kind, trust_delta: delta, mem_id, confidence: next.confidence,
      ...(ctx.client ? { client: ctx.client } : {}),
      ...(ctx.recall_id ? { recall_id: ctx.recall_id } : {}),
      ...(next.half_life_days !== undefined && next.half_life_days !== m.half_life_days
        ? { half_life_days: next.half_life_days }
        : {}),
      ...(rated !== undefined ? { rating: rated } : {}),
      ...(note !== undefined ? { comment: note } : {}),
      ...(pairing ? { conflict_pair: pairing } : {}),
    },
  });
  // 降档单独落 growth_op：用户要能在生长页看到「为什么这条被降档」，混在 memory_op 里看不出来
  if (rejectOutcome) {
    await storage.appendAudit({
      request_id: `${request_id}_reject`, action: 'growth_op', ts: now, project_id: 'P_SYSTEM',
      detail: {
        entry: {
          event: 'reject_downgrade', action: 'feedback_reject_downgrade',
          payload: JSON.stringify({
            mem_id,
            project_id: m.project_id,
            rejects: rejectOutcome.rejects,
            threshold: rejectOutcome.policy.reject_downgrade_threshold,
            window_days: rejectOutcome.policy.window_days,
            from: rejectOutcome.from,
            to: rejectOutcome.to,
            // to=null（已是 cold）时如实标未生效，不假装降过档
            applied: rejectOutcome.to !== null,
          }),
          at: now,
        },
      },
    });
  }
  return { ok: true, mem: next, trust_delta: delta, request_id };
}
