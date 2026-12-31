// memagent-core 契约类型（REQ-007 §1/§2/§3/§5/§6 直译，19.10/19.11）
// 内核 = 唯一事实源；端壳只调用不实现业务（19.11 红线①）。
import type { L0BlobStore, L0BlobMeta } from './l0Store.ts';
import type { PendingStore, WriteKnobs } from './pendingWrites.ts';
import type { LayerViolationCode } from './layerRules.ts';
import type { AuditDigest, AuditDigestOpts } from './ledgerView.ts';
export type { AuditDigest, AuditDigestOpts } from './ledgerView.ts';

/** 端形态（19.10 端谱） */
export type Form = 'desktop' | 'web' | 'mobile' | 'mac' | 'linux' | 'cli';

/** 同步身份（18.2-A，全局注入禁手填） */
export interface Account {
  user_id: string;
  team_id: string;
  enterprise_id: string;
}

/** 精炼层（附录 A） */
export type Layer = 'L0' | 'L1' | 'L2' | 'L3' | 'L4' | 'L5' | 'L6';

/** 衰减分层（17.7） */
export type DecayClass = 'hot' | 'warm' | 'cold' | 'archived' | 'dormant';

/** 记忆六类（17.6）—— 运行时校验唯一真源 */
export const CATEGORIES = ['fact', 'decision', 'pitfall', 'insight', 'preference', 'context'] as const;
export type Category = (typeof CATEGORIES)[number];
export function isCategory(v: unknown): v is Category {
  return typeof v === 'string' && (CATEGORIES as readonly string[]).includes(v);
}

/** 真实 LLM 精炼产物（§2.2）：L1 必有，L2–L6 可选；由 Provider 的结构化 refine 返回 */
export interface RefinedLayers {
  content_l1: string;
  content_l2?: string;
  content_l3?: string;
  content_l4?: string;
  content_l5?: string;
  content_l6?: string;
}

/**
 * 召回模式（16.5）。
 *   - null / 'auto' = 自动（Agent 按 scene×关键词 自动分配具体模式，见 recallModes.ts §2.4.4）；
 *   - 其余 5 个为「手动」具体模式（用户/宿主显式指定，强制采用）。
 * 顶层开关即「自动 / 手动」：手动必须给出下面 5 个之一，否则边界校验报错。
 */
export type RecallMode = 'top_insight' | 'fact_first' | 'event_replay' | 'pattern_reasoning' | 'minimal' | 'auto' | null;

/** 召回场景（19.4 / 2.4.4） */
export type Scene = 'task_start' | 'critical' | 'default' | 'history_query';

/** 错误码（§6，各端统一处理） */
export type ErrorCode =
  | 'E_AUTH_L0'        // L0 未授权/密码错/换账号/解密失败
  | 'E_L0_KEYRING_IO'      // 密钥环不可读（IO/权限）
  | 'E_L0_KEYRING_CORRUPT' // 密钥环结构损坏（fail-closed，绝不当空环）
  | 'E_L0_KEYRING_LOST'    // 密钥环缺失但已有 L0 密文（禁止生成新 DEK）
  | 'E_PENDING_NO_CODEC'   // pending 落盘未注入加密器（拒绝明文）
  | 'E_PENDING_KEY_IO'     // pending 密钥不可读
  | 'E_PENDING_KEY_MISSING'// pending 密钥缺失（drain 端禁止新建）
  | 'E_PENDING_KEY_CORRUPT'// pending 密钥损坏
  | 'E_PENDING_SEALED_INVALID' // pending 密文格式不合法
  | 'E_PENDING_DECRYPT_FAILED' // pending 密文校验失败
  | 'E_L0_LOCKED'      // L0 写密钥未解锁（§4.4.4）
  | 'E_L0_SEAL_FAILED' // 批次149（BUG-05）：写密钥在内存但加密本身失败（磁盘满/DEK 损坏/crypto 内部错误）
                       // 必须与 E_L0_LOCKED 分开：混用会让重放把它当「仍锁定」→ 不计次、不留原因、永不进死信
  | 'E_L0_NO_GRANT'    // 非管理员未申请/未获授权（§4.4）
  | 'E_L0_EXPIRED'     // 授权/连续会话已过期（5min 无操作、重启、锁屏、撤销）
  | 'E_L0_MISSING_BLOB'// 批次37：行说有自己的 L0（has_l0），L0 原数据库里却取不到信封（断链，绝不当空正文）
  | 'E_CRYPTO'         // L0 加解密失败（环境缺 WebCrypto / 密文非法）
  | 'E_BUDGET_FUSE'    // 召回预算硬熔断（3000t）
  | 'E_LLM_FALLBACK'   // 反代理超限，已回退本地
  | 'E_SYNC_CONFLICT'  // 版本冲突待裁决
  | 'E_SYNC_NOT_AUTHORIZED' // 团队上行缺显式授权（个人记忆默认仅本机+本人）
  | 'E_SYNC_STATE'     // 当前状态不允许该同步动作（未确认/已同步/墓碑）
  | 'E_SYNC_NO_TEAM'   // 缺少上行目标团队（会话三元组无 team_id）
  | 'E_SYNC_TEAM_MISMATCH' // 上行目标与会话团队不一致（拒绝跨团队）
  | 'E_NOT_IMPLEMENTED'// 能力尚未接线（诚实报错，禁止伪造成功）
  | 'E_FORM_DISABLED'  // 当前端能力不可用（19.9 R⑥）
  | 'E_QUOTA'          // 免费额度耗尽
  | 'E_VECTOR';        // 向量后端报错

/** ---------- 召回（§2.1 / 2.4） ---------- */
export interface RecallReq {
  query: string;
  top_k?: number;                 // 1–14，默认 5；scope='session' 时即「最近 N 条」上限（阶段C 放宽）
  project_id: string;             // 必填（19.4 跨 Agent 共享锚）
  user_id?: string;               // 个人偏好才用（19.4 / 9.2）
  scene?: Scene;
  mode?: RecallMode;
  /** 调用方标识（批次15）：MCP initialize.clientInfo 或 User-Agent 识别，落 recall 审计用于按 Agent 核验 */
  client?: string;
  /** 批次44-D5-4：'project'（缺省）= 项目内语义检索；'session' = 本会话工作记忆，不走向量 */
  scope?: 'project' | 'session';
  /** scope='session' 时必填：写入时用的同一个 session_id；历史行无该字段不进会话视图 */
  session_id?: string;
  /** S5-H11：按时间点检索。'off'（缺省）= 旧行为；'as_of' = 只取在 query_timestamp 有效的记忆 */
  time_filter?: 'off' | 'as_of';
  /** S5-H11：查询时点（毫秒）。缺省 = 现在；仅 time_filter='as_of' 时参与过滤 */
  query_timestamp?: number;
  /** S5-H12：本次是否允许 1 跳实体图扩展；缺省按参数开关 cfg.graph_expand */
  graph_expand?: boolean;
}

export interface Hit {
  mem_id: string;
  content: string;                // 该层可读内容
  layer: Layer;
  decay_class: DecayClass;
  pinned: boolean;
  locked: boolean;
  score: number;                  // 相关度 0–1
  evidence_ref: string;           // 证据链接（原始对话引用）
  /**
   * 批次59（方案 C）：本次 query 与正文的共有 token = 这条记忆「凭什么被召回」。
   * 由 hitHighlight.matchedTerms 用**召回打分同一套 tokenize** 算出，供回显高亮与审计追溯。
   * 可选：会话视图（scope=session，不走语义检索）不填——不把「最近 N 条」伪装成「相关命中」。
   */
  matched_terms?: string[];
  /**
   * 批次 A3（记忆闭环方案）：该记忆累计被用户确认/强化的次数（含 implicit 弱信号）。
   * 回显卡片据此展示「进化状态」；个人记忆命中（pm: 前缀）无此字段则省略。
   */
  reinforce_count?: number;
  /**
   * REQ-014 / T1（C6-A）：本条是「合并后的最新版」。
   * 由 recallSupersede 的影子探测补带时置 true（命中行本就被直接命中、且有 merged_from 时也会置 true）；
   * 值为 undefined 表示与既有口径完全一致，回显不额外标注。
   */
  superseded?: boolean;
  /** 触发本次补带的合并影子 id（只做溯源，不注入影子正文） */
  superseded_from?: string[];
  /** 本条吸收了多少条旧记录（merged_from 长度，供标注显示；无合并历史时缺省） */
  merged_from_count?: number;
  /**
   * REQ-014 / T3（C6-B）：脱敏原文摘录（≤200 字），与 content（可能是 L2 摘要）配对下发，
   * 让 Agent 同时拿到「摘要」与「原文片段」。L0 密文永不进入此字段。
   */
  source_excerpt?: string;
  /** P2-9-①：本条作为显式冲突对 winner 时附带的仲裁说明（与 prompt 内置行同源） */
  conflict_note?: string;
  /** S5-H11：本条在时间轴上的角色（仅 time_filter='as_of' 时出现，旧行为不带该字段） */
  temporal_state?: 'current' | 'historical' | 'future';
  /** S5-H11：本条的有效期（与账本一致；仅时间过滤开启时带出，便于调用方判断新旧） */
  valid_from?: number;
  valid_to?: number | null;
  /** S5-H12：本条由哪条命中经实体图扩展而来（人工补入时为空） */
  graph_expanded_from?: string;
  /** S5-H12：扩展所经由的共享实体 */
  graph_via?: string;
}

export interface Budget {
  soft: 1500; warn: 2000; hard: 3000;
  status: 'ok' | 'warn' | 'fused';
}

/** 召回携带的项目背景条目（批次11）：与命中去重，供聊天窗口展示项目上下文 */
export interface RecallBackgroundItem {
  mem_id: string;
  category: Category;
  content: string;
  tokens: number;
  pinned: boolean;
  created_at: number;
  truncated: boolean;
}

export interface RecallBackground {
  items: RecallBackgroundItem[];
  tokens: number;
  /** 参与背景筛选的记忆条数（已排除命中项与合并影子） */
  candidates: number;
}

/** 省量核算（批次11）：与「全量注入」基线对比，数字全部由真实账本算出 */
export interface RecallSavings {
  /** 项目全部可读记忆直接注入的 token 估算（基线） */
  corpus_tokens: number;
  /** 本次命中注入（= RecallResult.payload_tokens） */
  payload_tokens: number;
  /** 项目背景注入 */
  background_tokens: number;
  /** payload_tokens + background_tokens（永不超过硬熔断 3000t） */
  injected_tokens: number;
  /** 硬熔断（3000t）裁掉的 token */
  budget_trimmed_tokens: number;
  /** corpus_tokens − injected_tokens（≥0） */
  saved_tokens: number;
}

/** A1（召回模式接线）：次模式降级注入提示；content 为按次模式截取的摘要正文 */
export interface RecallSecondaryHint {
  mode: Exclude<RecallMode, null | 'auto'>;
  content: string;
  note?: string;
}

/**
 * A6（回显贯通）：本次召回的模式分流事实。
 * 与 `mode_dispatch` 审计**同一份对象**——回显里说的「为什么选这个模式」必须能按 request_id
 * 在审计里一字不差地查回来，否则就是两套口径各自编故事。
 * 会话视图（scope=session）不参与分流，`RecallResult.dispatch` 显式 null，不拿 auto 冒充。
 */
export interface RecallDispatchInfo {
  /** manual = 调用方显式指定；auto = 按 scene × 关键词自动分流 */
  source: 'manual' | 'auto';
  /** 分流建议模式（manual 时等于 applied 的具体模式） */
  suggested: Exclude<RecallMode, null | 'auto'>;
  /** 实际执行模式；'auto' = 建议未套用（自动极简观测档，见 specs §2.6 A2） */
  applied: Exclude<RecallMode, null | 'auto'> | 'auto';
  /** 次模式（降级注入用）；无则 null（与 secondary_mode_hint.mode 恒一致） */
  secondary: Exclude<RecallMode, null | 'auto'> | null;
  /** 分流依据（人话，与审计 reason 同一份字符串） */
  reason: string;
  /** 本次打分用的权重来源 */
  weights_source: 'manual' | 'growth:v1';
}

export interface RecallResult {
  hits: Hit[];
  payload_tokens: number;         // 返回宿主 Agent 的 token（2.4.1）
  pipeline_llm_tokens: number;    // 召回链路自身 LLM 消耗（2.4.1）
  budget: Budget;
  evidence_thin?: boolean;        // 逃生阀（2.4.3）
  mode: Exclude<RecallMode, null> | 'auto';
  /** 本次自动分流命中的特征词；手动模式或零命中为空数组。恒在，不用 undefined 冒充「没有」 */
  hit_keywords: string[];
  /** 次模式降级注入提示；无次模式（含极简主模式）显式 null */
  secondary_mode_hint: RecallSecondaryHint | null;
  /** A6：模式分流事实（回显与审计同源）；会话视图恒 null（不分流，不冒充） */
  dispatch: RecallDispatchInfo | null;
  request_id: string;
  /** 本次扫描的项目记忆总数（审计/提示口径） */
  scanned_memories: number;
  /** 与命中去重的项目背景（minimal 模式为空） */
  background: RecallBackground;
  /** 省量核算（真实账本口径） */
  savings: RecallSavings;
  /** P2-9-① 显式冲突对仲裁说明（与 prompt 内置行同源；无冲突对时为空数组） */
  conflict_notes?: import('./recallModeKernel.ts').ConflictNote[];
  /** P2-9-② critical 深度下限守卫结果（非 critical 场景 triggered=false） */
  depth_guard?: import('./recallModeKernel.ts').DepthGuardInfo;
  /** P2-9-③ 本次分流配置来源：内核基线 / growth:v1.mode_dispatch */
  dispatch_config_source?: 'baseline' | 'growth:v1.mode_dispatch';
  /** S5-H11：时间过滤事实（仅 time_filter='as_of' 真正执行时出现；关闭/未请求时逐字不变） */
  time_filter?: import('./timeIndex.ts').TimeFilterInfo;
  /** S5-H12：实体图扩展事实（仅真正补入邻居时出现） */
  graph_expansion?: import('./entityGraph.ts').GraphExpansionInfo;
}

/** ---------- 写入（§2.2 / 2.2 / 6.1） ---------- */
export interface MemReq {
  content: string;
  category: Category;
  project_id: string;
  user_id?: string;
  session_id?: string;
  source_agent?: string;
  /** 写入通道（conversation/api/mcp 等）；与 source_agent 分离，不进 created_by_agent */
  source_kind?: string;
  /** 调用方标识（MCP clientInfo / 显式身份头 / 本机页面）；只落审计，不参与打分与查重 */
  client?: string;
  /** 标签集合（可选） */
  tags?: string[];
}

export interface WriteResult {
  mem_id: string;
  dedup: {
    action: 'new' | 'grafted' | 'duplicated' | 'filtered';
    sim: number;
    /** 分支嫁接目标（action='grafted' 时必填） */
    graft_to?: string;
    /** 分支嫁接命中层（action='grafted' 时必填） */
    graft_layer?: Exclude<Layer, 'L0'>;
  };
  /** 实际生成的精炼层（§2.2）；未接入 LLM 时仅 content_l1 */
  layers?: Record<string, string>;
  /** 精炼来源（stub = 未接入 LLM，仅 L1） */
  refined_by?: 'stub' | 'llm' | 'llm_partial';
  /** 各层规格自检违规项（§16.1；空数组 = 全部合规） */
  spec_violations?: string[];
  /** LLM 精炼调用失败原因（已回退到已生成层；未失败则缺省） */
  refine_error?: string;
  /** 逐层决策（生成/校验/查重/嫁接），供审计与排查 */
  layer_decisions?: LayerDecision[];
  audit: AuditRef;
}

/** 逐层决策（§2.2 不变量 8） */
export interface LayerDecision {
  layer: Exclude<Layer, 'L0'>;
  action: 'generated' | 'duplicate' | 'invalid' | 'skipped' | 'stopped';
  by: 'local' | 'llm' | 'none';
  /** 批次40-C：判废时的稳定原因码（中文 reason 可改，码不换） */
  code?: LayerViolationCode;
  score?: number;
  threshold?: number;
  candidates?: number;
  reason?: string;
}

/** ---------- 生命周期（9.7 / 6.2） ---------- */
export interface GcReq {
  project_id: string;
  /**
   * 批次46-3：是否同时处理已排队的显式冲突裁决。
   * `coreGc` **不读**（D2 一行未改，恒回 conflicts_resolved=0）；
   * 真实接线在 `coreGcFull()`：必须与 `verdict` 同时给才落定，未给 verdict 明确拒绝。
   */
  resolve_conflicts?: boolean;
  /**
   * 批次44-D5-3：true = 只演算不落库（不改记忆、不写审计），用于 gc_report 的默认只读报告。
   * 未传 / false = 原有行为（真实衰减并落审计）——内核 API ma.gc() 默认行为不变。
   * MCP 入口由工具层默认置 true，见 mcpGcTools.ts。
   */
  dry_run?: boolean;
}

export interface GcReport {
  decayed: number;                // hot→warm→cold 推进条数
  merged: number;                 // 短路嫁接合并条数
  conflicts_resolved: number;
  request_id: string;
  /**
   * 批次44-D5-3：dry_run=true 时为 null——演算没有落审计，不伪造审计回执；
   * 非 dry_run 仍返回原有 AuditRef。
   */
  audit: AuditRef | null;
}

/**
 * 批次46-2（方案 C 薄编排）：完整遗忘周期编排 `coreGcFull()` 的输入。
 * `coreGc` / `ma.gc()` 一行未改；这是与它们并列的另一条入口，勿在同一次执行里同时调用。
 */
export interface GcFullReq extends GcReq {
  /** 是否执行冷压缩（17.10 每周）；缺省 false = 不动向量索引 */
  weeklyCompress?: boolean;
  /** 向量后端：给了才有可压缩对象 / 摘要索引；缺省 = 诚实不压缩 */
  vector?: VectorBackend;
  /** 自动策略开关（AC-14），透传 runForgettingCycle；缺省 = 启用 */
  enabled?: boolean;
  /**
   * 批次46-3：本周期对已排队冲突对该用的**显式** verdict。
   * 必须与 `resolve_conflicts=true` 同时给才落定；只给其一不落定或明确拒绝（D3/D8）。
   */
  verdict?: ConflictVerdict;
}

/**
 * 批次46-2：分层报告。三段数字来自同一次 runForgettingCycle 调用，禁止双计。
 * D6：保留 GcReport 既有三项 + 新增六项真实字段，不删字段、不重命名既有字段。
 */
export interface GcFullReport {
  project_id: string;
  dry_run: boolean;
  request_id: string;
  // ── 衰减段（兼容 GcReport 既有三项，不删、不改名）──
  /** = migrated 的兼容别名（D5：同一事件只出一个数，严禁双计） */
  decayed: number;
  /** 历史占位恒 0；由 summaries_created 取代，deprecated，不冒充统计 */
  merged: number;
  /** 批次46-3：只数本周期经 coreResolveConflict() **真实落定**的冲突对；未落定 / dry_run 诚实 0 */
  conflicts_resolved: number;
  // ── 摘要合并段（契约 §7 六字段，均有真实事件源）──
  /** 诚实语义 = 本轮扫描条数，**不是**「新鲜度更新条数」（D4）；另见 scanned */
  freshness_updated: number;
  /** 如实命名，恒等于 freshness_updated（D4） */
  scanned: number;
  migrated: number;
  summaries_created: number;
  summaries_filtered: number;
  merged_originals: number;
  /** 真清掉向量索引副本并写回的冷层行数（无 vector 后端诚实 0） */
  compressed: number;
  /** dry_run=true 恒 null：演算未落审计，不伪造回执（沿用 D5-3 口径） */
  audit: AuditRef | null;
  /** 分层口径说明（D6），不是统计量 */
  note: string;
}

// ─── 批次46-3：冲突裁决（§9.7 三模式 + P7 hold） ──────────────────────────────

/** 四值语义：用户显式选定才落定；禁止自动 auto_override */
export type ConflictVerdict = 'auto_override' | 'user_confirm' | 'merge' | 'hold';

/**
 * 真实冲突配对。来源含确定性检测（同项目/同类别 + 否定极性相反 + 词面 Jaccard≥阈值）；
 * 检测不到时 `conflict_score` / `conflict_type` 仍为 `null`，不硬编码、不猜。
 */
export interface ConflictPair {
  conflict_id: string;
  old_id: string;
  new_id: string;
  /** 两条必须同项目，且落在调用方作用域内 */
  project_id: string;
  /** 自动检测命中时为 Jaccard（0–1）；仅人工/账本配对且未检测时为 null */
  conflict_score: number | null;
  /** 自动检测固定 polarity_mismatch；未检测为 null */
  conflict_type: string | null;
  /** 冲突首次被账本记录的时间；没有真实审计记录时为 null，不回退成记忆创建时间 */
  first_seen_at: number | null;
  /** 口径说明（不伪造分数/类型） */
  note: string;
}

export interface ConflictResolveReq {
  old_id: string;
  new_id: string;
  conflict_id: string;
  /** 调用方作用域内的项目；与两条记忆的真实归属必须一致 */
  project_id: string;
  verdict: ConflictVerdict;
  /** true = 只演算：零写入、audit=null、conflicts_resolved=0 */
  dry_run?: boolean;
}

export interface ConflictResolveResult {
  ok: boolean;
  /** 是否真实落定（dry_run / pending / 拒绝 一律 false） */
  resolved: boolean;
  /** 本周期内真实落定的冲突对数：1 或 0，历史审计不回放计数 */
  conflicts_resolved: number;
  verdict: ConflictVerdict;
  conflict_id: string;
  old_id: string;
  new_id: string;
  project_id: string;
  dry_run: boolean;
  request_id: string;
  audit: AuditRef | null;
  merged_mem_id?: string;
  /** G4：locked 行仅 unlock 放行 */
  blocked_locked?: boolean;
  /** merge 正文逐条未过 L0→L1 质量门 → 整组回滚、保持 pending */
  quality_gate_blocked?: boolean;
  /** 被拦的逐条门码（如 old:identity / new:short_low_signal），供 UI 与审计对账 */
  quality_gate_codes?: string[];
  reason?: string;
  note: string;
}

/** ---------- 偏好（19.4） ---------- */
export interface Pref {
  user_id: string;
  key: string;
  value: string;
}

/** ---------- 一键接入（19.9） ---------- */
export type DiscoverSignal = 'mcp' | 'proc' | 'hb' | 'manual';

export interface DiscoverReq {
  form: Form;
  signals: DiscoverSignal[];
  /**
   * 真实扫描到的候选 Agent（宿主进程表 / MCP 注册表 / 心跳）。
   * 缺省 = 无真实候选：内核不做任何虚构绑定。
   */
  found?: { name: string; signal: DiscoverSignal }[];
}

export interface DiscoveredAgent {
  name: string;
  signal: DiscoverSignal;
  bound: boolean;
}

export interface DiscoverResult {
  agents: DiscoveredAgent[];
  skipped: DiscoverSignal[];      // 因 form 能力被剔除的信号（E_FORM_DISABLED）
  audit: AuditRef;
}

/** ---------- 同步（19.11 / 5.1，REQ-008 详细设计） ---------- */
export interface SyncReq {
  direction: 'push' | 'pull';
  project_id: string;
  /** 42-A：下行游标（上次 syncDown 返回的 cursor）。缺省 0 = 全量下行，靠版本比对去重，游标优化属端壳职责 */
  since?: number;
}

export interface SyncReport {
  pushed: number;
  pulled: number;
  conflicts: number;
  request_id: string;
  audit: AuditRef;
  /** 42-A：上行细分 —— 幂等跳过 / 中枢更新本端落后 / LWW 本端胜（push 时回传，如实不冒充） */
  dedup?: number;
  behind?: number;
  lww?: number;
  /** 42-A 红线：L0 密文行被引擎跳过未上行的条数（如实回报，不静默） */
  l0_skipped?: number;
  /** 42-A：下行新游标（pull 时回传，端壳可保存作下次 since） */
  cursor?: number;
}

/** ---------- 查阅（§4.1 / §4.4） ---------- */
export interface BrowseReq {
  layer: Layer;
  project_id: string;
  session_id?: string;
  /** L0 查阅必须带连续会话；首次解锁走 l0Unlock（端壳主进程持有 DEK） */
  l0_auth?: { l0_session_id: string };
}

export interface BrowseRow {
  mem_id: string;
  content: string;                // L0 未授权时为遮罩占位
}

export interface BrowseResult {
  rows: BrowseRow[];
  l0_masked: boolean;
  audit: AuditRef;
}

/** ---------- L0 端口与授权（§4.4；DEK 只在主进程，内核只经端口加密/解密） ---------- */
/** 内核 L0 端口：seal 供写入加密 L0；decrypt 供连续会话查阅 */
export interface L0Port {
  /** 返回 v2 信封；写密钥未解锁抛 E_L0_LOCKED（绝不落明文/不伪造加密标记） */
  seal(plain: string): Promise<string>;
  /** 按连续会话解密；会话无效/过期抛 E_L0_EXPIRED，密钥不匹配抛 E_AUTH_L0；owner_user_id = 归属人（租户隔离判定用） */
  decrypt(req: { l0_session_id: string; project_id: string; mem_id: string; envelope: string; owner_user_id?: string }): Promise<string>;
  /** 会话归属（审计 l0_view 用 grant_id/user_id/scope；端壳实现） */
  sessionInfo?(l0_session_id: string): Promise<{
    grant_id?: string;
    user_id: string;
    scope_project_ids: string[];
    expires_at: number;
  }>;
  /**
   * 批次44-D4：写密钥当前是否在内存（用于 get_write_status 探锁）。
   * 同步（主进程 L0Vault）或异步（渲染层 HostL0Port 走会话窄口子）都可；
   * 未实现时内核退到 `l0Admin.myWriteWrap(当前账号)`，再退到 `status()`，
   * 绝不因为「端口没实现」就把成员判成未解锁（否则安全页已解锁、写入页仍报未解锁）。
   */
  isWriteUnlocked?(): boolean | Promise<boolean>;
}

export interface L0AccessRequest {
  project_ids: string[];
  reason?: string;
}

export interface L0AccessRequestResult {
  request_id: string;
  status: 'pending';
}

export interface L0GrantReq {
  request_id?: string;
  grantee_user_id: string;
  scope_project_ids: string[];
  /** 缺省 = 系统随机生成，仅在发放结果中一次性返回 */
  password?: string;
}

export type L0GrantStatus = 'active' | 'expired' | 'revoked' | 'consumed';

export interface L0GrantView {
  grant_id: string;
  grantee_user_id: string;
  scope_project_ids: string[];
  status: L0GrantStatus;
  created_at: number;
  last_view_at?: number;
  expires_at?: number;
  request_id?: string;
}

/** 发放结果：password 仅一次性返回，绝不落盘/进日志 */
export interface L0GrantResult extends L0GrantView {
  password?: string;
}

export interface L0RequestView {
  request_id: string;
  user_id: string;
  project_ids: string[];
  reason?: string;
  status: 'pending' | 'granted' | 'denied';
  created_at: number;
  decided_by?: string;
  decided_at?: number;
  grant_id?: string;
}

export interface L0UnlockReq {
  /** 缺省 = 管理员用管理密码直接查阅 */
  grant_id?: string;
  password: string;
}

export interface L0UnlockResult {
  l0_session_id: string;
  grant_id?: string;
  expires_at: number;
  idle_timeout_ms: number;
}

export interface L0HeartbeatResult {
  expires_at: number;
  idle_timeout_ms: number;
}

export interface L0VaultStatus {
  has_admin_wrap: boolean;
  write_unlocked: boolean;
  active_sessions: number;
  active_grants: number;
  /** 已发放写解锁口令的成员数（§4.4.4-B） */
  member_write_wraps: number;
  /**
   * 已发放写解锁口令的成员账号列表（§4.4.4-B，仅管理员可见，按字典序）。
   * 只回 member_id —— 绝不回 salt/iv/ct 等包裹材料；页面靠它显示「发给了谁」并可逐个撤销。
   */
  member_wrap_ids: string[];
  /** 密钥环损坏/不可读时的如实错误（存在时所有写路径都会拒绝，绝不当成空环） */
  keyring_error?: string;
}

/** 旧数据迁移报告（§4.4.6；内容为计数，绝不携带任何明文） */
export interface L0MigrationReport {
  scanned: number;
  /** content_orig 明文 → v2 */
  migrated_orig: number;
  /** v1 信封 → v2（需旧密码） */
  migrated_v1: number;
  /** 无法迁移，保留并标记 l0_migration_pending */
  pending: number;
  /** 已是 v2 / 无 L0 */
  skipped: number;
}

/** 迁移结果：report 为计数；backup_dir 仅桌面端（迁移前自动备份，§4.4.6） */
export interface L0MigrationResult {
  report: L0MigrationReport;
  backup_dir?: string;
}

/** 端壳主进程注入的 L0 管理端（申请/发放/解锁/锁定/写密钥/迁移） */
export interface L0AdminPort {
  requestAccess(req: L0AccessRequest & { user_id: string }): Promise<L0AccessRequestResult>;
  listRequests(): Promise<L0RequestView[]>;
  listGrants(): Promise<L0GrantView[]>;
  grantAccess(req: L0GrantReq & { admin_user_id: string }): Promise<L0GrantResult>;
  denyRequest(req: { request_id: string; admin_user_id: string; reason?: string }): Promise<void>;
  revokeGrant(req: { grant_id: string; admin_user_id: string; reason?: string }): Promise<void>;
  unlock(req: L0UnlockReq & { user_id: string }): Promise<L0UnlockResult>;
  heartbeat(l0_session_id: string): Promise<L0HeartbeatResult>;
  lock(l0_session_id: string): Promise<void>;
  unlockWrite(req: { password: string; admin_user_id: string; member_id?: string }): Promise<void>;
  lockWrite(req: { admin_user_id: string }): Promise<void>;
  status(): Promise<L0VaultStatus>;
  /** 首次设置 / 轮换管理密码（§4.4.1；主进程再校验管理员） */
  setupAdminPassword(password: string, admin_user_id: string): Promise<void>;
  changeAdminPassword(oldPassword: string, newPassword: string, admin_user_id: string): Promise<void>;
  /** §4.4.4-B：管理员为成员发放写解锁口令（需先解锁写密钥） */
  addMemberWriteWrap(req: { member_id: string; passphrase: string; admin_user_id: string }): Promise<void>;
  /** §4.4.4-B：撤销某成员的写解锁口令 */
  removeMemberWriteWrap(req: { member_id: string; admin_user_id: string }): Promise<void>;
  /**
   * §4.4.4-B：查某成员是否已有写解锁口令 + 写密钥当前是否已解锁（只回两个布尔，不回任何包裹材料）。
   * 成员端靠它分清「有没有钥匙」与「现在是否已开锁」；主进程/端口负责把 member_id 换成会话账号，不由页面自报。
   */
  myWriteWrap(member_id: string): Promise<{ has_wrap: boolean; write_unlocked: boolean }>;
  /** 旧数据迁移（§4.4.6；桌面端迁移前自动备份） */
  migrate(req: { admin_user_id: string; oldPassword?: string }): Promise<L0MigrationResult>;
}

/** ---------- 日志（§4.2，日志页数据源） ---------- */
export interface LogReq {
  level?: 'info' | 'warn' | 'error';
  form?: Form;
  action?: string;
  since?: number;
  limit?: number;
  cursor?: string;
}

export interface LogItem {
  ts: number;
  level: 'info' | 'warn' | 'error';
  form: Form;
  action: string;
  agent?: string;
  request_id: string;
  message: string;
  ref_audit: string;
}

export interface LogPage {
  items: LogItem[];
  next_cursor?: string;
}

/** ---------- 审计（§3.2，全动作可查 4.3/18.2-E） ---------- */
export type AuditAction =
  | 'recall' | 'write' | 'graft' | 'gc' | 'auto_bind' | 'unbound' | 'sync'
  | 'reflect' | 'reflect_shadow'
  | 'reflection_feedback' | 'lifecycle_op'
  /** S2-4：Reflect 写回审批签发（detail = { ok, approval_id, proposal_hash, project_id, expires_at, role }） */
  | 'reflect_approve'
  /** S5-H15：反思完成通知的入队/投递结果（detail = { ok, event_id, status, attempt, http_status? }） */
  | 'reflect_notify'
  /** S1-1 / S6：reflect_runs TTL 清理（detail = { deleted, reason }），0 条不写 */
  | 'reflect_run_purge'
  // S1-4：stale outbox 消费结果（detail = { mem_id, deleted, new_content_hash, stale_marked }）
  | 'reflection_stale'
  | 'llm_proxy' | 'llm_fallback' | 'log_view' | 'l0_view'
  | 'l0_auth_request' | 'l0_auth_grant' | 'l0_auth_deny' | 'l0_auth_revoke' | 'l0_auth_expire'
  | 'memory_op'
  // M1-3：反馈归因到具体召回（detail = { recall_id, mem_id, verdict, ts }）；关联不到时不写本审计
  | 'recall_feedback'
  | 'param_save'
  | 'growth_op'
  // 批次48 A23.2：cron 周期任务的真实执行记录（task / next_due_at / duration_ms / status）
  | 'schedule_run'
  // 批次48 A23.3：判重权重回归的三种结果（样本不足 / 已评估未采纳 / 已采纳记 weight_tuned）
  | 'insufficient_samples'
  | 'weight_regression'
  | 'weight_tuned'
  // 批次49 A29：Agent 接入状态统一写内核审计（撤销沿用 unbound，一键接入沿用 auto_bind）
  | 'agent_onboard'
  | 'agent_test'
  | 'agent_rotate'
  | 'agent_revoke'
  | 'monitor_alert'
  | 'agent_probe'
  | 'security_change'
  // 真实质量/可靠性事件（监控仪表盘与冲突队列的真实口径来源）
  | 'recall_breach' | 'cold_recall' | 'evidence_thin' | 'sync_fail' | 'conflict_resolve' | 'merge'
  // 会话生命周期
  | 'login' | 'login_fail' | 'logout'
  // 页面真实动作（4.3 全动作可查：日志页/审计页按动作回放，不允许账本里出现未知动作）
  | 'mode_dispatch' | 'mode_feedback' | 'dispatch_config_applied' | 'dispatch_config_fallback' | 'depth_guard' | 'conflict_arbitrated' | 'sync_up' | 'sync_down' | 'sync_reconcile' | 'rerank_fallback'
  | 'team_assign' | 'audit_delete' | 'archive' | 'l0_auth_fail'
  // 第一轮个人记忆本机闭环：quick_add / confirm / reject / revoke / delete 各写一条
  | 'personal_memory'
  // 批次47（L3）：MCP(HTTP 8204) 每次工具调用写一条，供算「首调合规率」（本会话首个 tools/call 是否为 recall_memory）
  | 'mcp_call'
  // P1-9 延迟分段埋点（MCP 侧）：仅 recall_memory 落一条，detail = { gate_ms, tool_ms, render_ms, total_ms }。
  // 与内核 recall 审计的 stage_ms 分开：前者是端到端（含门禁/序列化），后者是纯管线。
  | 'mcp_timing'
  // P1-4：管理员普通数据读取留痕（不含正文，只记方法/条数/目标 id）
  | 'admin_read'
  // 跨 Agent 会话共享（Phase 1）：只记会话/轮次 id、计数、哈希；绝不记轮次正文。
  | 'session_ingest' | 'session_summary' | 'session_read'
  | 'session_handoff' | 'session_share' | 'session_forget' | 'session_retention'
  | 'session_export' | 'session_import'
  | 'session_backfill'
  // 跨 Agent 共享投影（agent-memory-share，2026-12-07）：只记 id / rev / 计数 / 哈希，绝不记正文。
  | 'share_read' | 'share_write' | 'share_export' | 'share_import' | 'share_conflict' | 'share_bootstrap'
  // 自动回显覆盖率每日真实快照（2026-12-10；只记计数，不含正文）
  | 'auto_feedback_coverage'
  // 自动回显反馈裁决（2026-12-13）：detail = 决策/分数/信号，不含正文；负向只作生命周期候选
  | 'auto_feedback_decision'
  // 自动回显反馈的独立信号（2026-12-13）：如明细页被打开（S5），只记 recall_id 与 mem_id 白名单
  | 'auto_feedback_signal'
  // ECHO-LOOP v2（2026-12-15）：
  //  · echo_receipt = ERP-1 回执被消费（detail 只含 receipt_id/kind/cited(mem_id)/idem_key/哈希，绝不含回答原文）
  //  · echo_profile_decision = 能力档案协商结果（client_id/source/confidence/display_mode/card/receipt_channels）
  //  · coverage_gap = 回执缺口（client_id + 原因），覆盖率分母用
  //  · echo_utility_snapshot = 效用分投影前后快照（before/after，可回滚）
  //  · echo_action = T0/T1 自动动作流水（含 rollback_plan 与绑定哈希）
  | 'echo_receipt' | 'echo_profile_decision' | 'coverage_gap' | 'echo_utility_snapshot' | 'echo_action'
  // E5 睡眠闭环：一晚一条汇总（八步计数 + 错误；不含正文），供看板与 schedule_run 对齐
  | 'sleep_cycle'
  // E6 看板：glance-v2 回显的六态快照（detail = { state, hits, verify, conflict, stale }；不含正文）
  | 'echo_state'
  // E6 画像：每周派生画像卡（detail = UserProfileSnapshot；只在 profile_derive=true 时追加）
  | 'echo_profile_card'
  // KB-MOUNT P3（出站预留，§5.4）：plan/apply/undo 各写一条，blocked 记被策略拦截的条数；detail 只含 id/哈希/计数，不含正文
  | 'kb.egress.plan' | 'kb.egress.apply' | 'kb.egress.undo' | 'kb.egress.blocked'
  // KB-MOUNT P6（双向同步，§7.6）：writeback/conflict/delete/undo 各一条；detail 只含 id/哈希/计数/快照，不含正文
  | 'kb.sync.writeback' | 'kb.sync.conflict' | 'kb.sync.delete' | 'kb.sync.undo'
  // 批次147（2026-12-18）写入兜底队列全链留痕：入队（未入库的凭据）/ 重放落库（入库的凭据）。
  // detail 只含 pending_id / mem_id / 计数 / 字数 / 原因，绝不含正文；「到底入库没有」以
  // pending_replay（成功，带 mem_id）为准，pending_enqueue 只代表暂存。
  | 'pending_enqueue' | 'pending_replay';

export interface AuditRef {
  request_id: string;
  action: AuditAction;
}

export interface AuditRecord extends AuditRef {
  agent?: string;
  form?: Form;
  project_id?: string;
  /** 归属租户（批次：审计按租户隔离；历史行可能缺省，由读侧兼容判定，不篡改历史） */
  enterprise_id?: string;
  team_id?: string;
  user_id?: string;
  ts: number;
  detail: Record<string, unknown>;
  /** 成员经客户端写入口提交的审计：服务端只保证租户/用户归属，不保证内容真实性。 */
  client_reported?: boolean;
}

/** ---------- 记忆主表（§3.1） ---------- */
export interface Memory {
  mem_id: string;                 // ULID 主键
  project_id: string;
  user_id?: string;
  enterprise_id: string;
  team_id: string;
  category: Category;
  layer: Exclude<Layer, 'L0'>;    // 主内容所在精炼层（L0 为原始加密对话）
  content_l0_enc?: string;        // L0 原始加密对话（v2 信封 JSON，仅授权连续会话可解）
  /**
   * 批次37：本条的 L0 密文已搬进**独立的 L0 原数据库文件**（memories.l0.json），
   * 记忆库这一侧只留这个标记。为 true 时 `content_l0_enc` 必然为空——查阅/重建要经 L0BlobStore 取信封。
   */
  has_l0?: boolean;
  /** 旧 v1 信封无法迁移（缺旧密码）→ 保留并显式告警，不静默伪造成功 */
  l0_migration_pending?: boolean;
  content: string;                // 该层可读内容
  content_orig?: string;          // 写入时原始输入（供查重/溯源，不展示）
  /** 各层生成规格版本（§2.1/§16.1，便于回溯"这条是按哪版 spec 炼的"） */
  layer_specs?: Record<string, string>;
  // ---- L1–L6 精炼产物（§2.2 一次性精炼，写入时由 LLM 生成，可选向后兼容） ----
  content_l1?: string;            // L1 清洗脱敏（脱敏后的原文）
  content_l2?: string;            // L2 会话摘要（≤300 字）
  content_l3?: string;            // L3 得失分析（≤200 字：成功点/失败点/经验教训）
  content_l4?: string;            // L4 模式归纳（≤120 字：跨事件重复规律）
  content_l5?: string;            // L5 洞察提炼（≤60 字：本质理解）
  content_l6?: string;            // L6 关键字投影（{"keywords":[...],"projections":[...]}）
  /** 精炼来源：stub = 未接入 LLM（只落 L1，L2–L6 不生成）；llm = 真实 LLM 产出 */
  refined_by?: 'stub' | 'llm' | 'llm_partial';
  /**
   * 本组层内容（L1–L6）的生成时间（批次24 口径 2：一条记忆只记一个层级生成时间，不逐层记）。
   * 批次24 之前的历史行没有这个字段 → 页面显示「未记录」，绝不拿 created_at 冒充。
   */
  layers_generated_at?: number;
  /**
   * 通过 L0→L1 质量门时的规则版本（批次36-A，`QUALITY_GATE_VERSION`）。
   * 历史行缺失 → 按 v1（批次35 以前的口径），绝不猜它是最新版；
   * 「存量重判」（rejudge）据此回答「这行是被哪一版规则放进来的」。
   */
  quality_gate_v?: number;
  embedding?: number[];
  /**
   * 阶段A（2026-12-03）双向量旁字段：dense 1024 维。
   * 硬约束：绝不写回 `embedding`（hash 64 仍为权威相似度口径，三系统共用）；
   * 仅召回路径 lazy 生成 + 内存缓存，旧库/历史行无此字段时照旧走主向量。
   */
  embedding_dense?: number[];
  /** 阶段A（2026-12-03）词法稀疏旁字段：与 Qdrant sparse vector 同形 {indices,values} */
  embedding_sparse?: SparseVector;
  decay_class: DecayClass;
  pinned: boolean;
  locked: boolean;
  sim?: number;                   // 查重相似度（6.1）
  conflict_id?: string;           // 冲突（9.7）
  version: number;                // 同步用（REQ-008）
  created_by_agent?: string;
  /**
   * 批次44-D5-4：写入时的会话归属（scope='session' 工作记忆视图用）。
   * 可选向后兼容：历史行无该字段 = 不进任何会话视图，绝不拿 created_at / project_id 冒充。
   */
  session_id?: string;
  created_at: number;
  // ---- REQ-010 遗忘机制扩展（17.4，全部可选向后兼容） ----
  importance?: number;            // 知识重要程度 0–1
  confidence?: number;            // 可信度 0–1（confirm +0.1 / reject −0.05）
  access_count?: number;          // 召回命中次数（不含 confirm/reinforce）
  reinforce_count?: number;       // 用户确认/强化次数
  half_life_days?: number;        // 半衰期（17.6 按类别默认策略）
  last_access_time?: number;      // 最近访问
  tags?: string[];                // 标签集合
  merged_from?: string[];         // 被哪些原始记忆合并（17.9）
  merged_into?: string;           // 是否被合并到某条摘要
  /**
   * REQ-014 / T3（C6-B）：脱敏后的关键原文摘录（≤200 字），写入侧填充。
   * 用途：召回命中是 L2 摘要时，prelude 可附「原文片段」实现「摘要 + 原文」双保真。
   * 安全：只取明文正文的 sanitizeL1 结果，**L0 密文（content_l0_enc）永不进入**；
   * 无明文 / 摘录与摘要同文 / 空内容时缺省（不写空串，避免「有字段但没料」的假保真）。
   */
  source_excerpt?: string;
  /** 17.10 冷压缩：本行在向量索引中的副本被清除的时间（每周幂等；行上 embedding 始终保留） */
  compressed_at?: number;
  // ---- 分支嫁接（§6.2，2026-10-30） ----
  graft_to?: string;              // 本条新记忆嫁接到的目标记忆 ID
  graft_layer?: Exclude<Layer, 'L0'>; // 命中层（生成到该层即停止）
  grafted_from?: string[];        // 目标记忆记录：有哪些新记忆嫁接到我
  // ---- REQ-008 同步扩展（§3.1，全部可选向后兼容） ----
  pending_sync?: boolean;         // 离线先写待回传（移动端 §5）
  sha256?: string;                // 内容指纹（5.4 幂等）
  vclock?: Record<string, number>;// 向量时钟 {端: 版本}（§3.1）
  updated_at?: number;            // 最近修改（LWW 判序用，§4）
  /** 删除墓碑（D2）：删除不物理消失，置 deleted 并保留版本/时钟供同步传播；默认列表/读取不可见 */
  deleted?: boolean;
  deleted_at?: number;
  // ---- 跨 Agent 共享投影（2026-12-07）：全部可选，旧库零迁移、无校验器强约束 ----
  /** 稳定度（天）：缺省由 share/derive.stabilityOf 计算；≥180 才允许进 FACT.md */
  stability_days?: number;
  /** 事实有效期（ms）；过期不进投影，历史条目转 archive/facts-expired.md */
  valid_until?: number;
  /**
   * S5-H11 时间索引：事实生效时间（ms）；缺省 = created_at（旧账本零迁移）。
   * 与 `valid_to` 组成左闭右开区间，供 `query_timestamp` 过滤与新旧并列使用。
   */
  valid_from?: number;
  /** S5-H11：事实失效时间（ms）；缺省回落 `valid_until`。 */
  valid_to?: number;
  /** 共享敏感级；缺省按 'team'。'private' 一律不导出（整条排除，不做半遮） */
  sensitivity?: 'public' | 'team' | 'private';
  /** 来源：本地写入 / 共享回写 / 迁移包导入；缺省 'local' */
  origin?: 'local' | 'share' | 'share-import';
  /** 最近一次进入共享投影的 rev（便于溯源与冲突裁决） */
  share_rev?: number;
}

/** ---------- 记忆操作（17.3，P8 三操作/P4 调参共用一条内核通道） ---------- */
export type MemOp =
  | 'remember' | 'forget' | 'pin' | 'unpin' | 'lock' | 'unlock'
  | 'archive' | 'restore' | 'delete'
  | 'param'      // 调参（P4 面板）：patch 部分字段
  | 'migrate';   // 层迁移（P4）：patch.decay_class 目标温度

export interface MemOpPatch {
  importance?: number;
  confidence?: number;
  half_life_days?: number;
  pinned?: boolean;
  locked?: boolean;
  decay_class?: DecayClass;
}

export interface MemOpResult {
  ok: boolean;
  /** G4：locked 拒绝（仅 unlock 放行） */
  blocked_locked?: boolean;
  /** 操作后记录；delete 后为 null */
  mem: Memory | null;
  request_id: string;
}

/** ---------- 用户反馈（17.4 trust_delta，P9 端壳提交） ---------- */
export type FeedbackKind = 'confirm' | 'reject' | 'disputed';

export interface FeedbackResult {
  ok: boolean;
  mem: Memory | null;
  /** confirm +0.1 / reject −0.05 / disputed 0（内核计算，端壳不自行判定） */
  trust_delta: number;
  request_id: string;
}

/** ---------- Provider 注入（§5） ---------- */
export interface ModelInfo {
  model: string;
  tier: 'free' | 'cheap' | 'paid';
  price: number;                  // ¥/千次
  quota: number;                  // 声明日额度
  used: number;
}

export interface LlmCallCtx {
  request_id: string;
  usage: string;                  // write/judge/rerank/growth
  /** S0：输出 token 上限；缺省由 provider 保持历史默认 */
  max_tokens?: number;
  temperature?: number;
  timeoutSec?: number;
  /** RISK-02（2026-12-17）：调用方取消信号。超时/中断时中止在途 HTTP，避免 loser 调用继续占用额度。
   *  provider 缺省忽略即可（向后兼容）：只是「尽力取消」，不作为判定语义。 */
  signal?: AbortSignal;
  /** 2026-12-31：本次调用排除的引擎 id（输出判废后重试换引擎；缺省忽略 = 旧行为） */
  exclude_engines?: string[];
}

export interface LlmResp {
  text: string;
  tokens: number;
  /** 本次实际走的来源（审计 llm_proxy_source） */
  source: string;
  cost: number;
  fallback: boolean;
}

export interface LlmCallResponse {
  text: string;
  tokens: number;
  source?: string;
  fallback?: boolean;
  /** S0：供应商结束原因（length 表示被 max_tokens 截断） */
  finish_reason?: string;
  /**
   * 批次108：真正产出这段文本的引擎 id / 显示名（网关按延时排队，可以不是调用方点名的那个）。
   * 审计与「模型输出质量问题 → 熔断该模型」都以它为归因依据；缺省 = 单引擎或未实现。
   */
  engine?: string;
  engine_name?: string;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
}

export interface LlmProvider {
  listModels(): ModelInfo[];
  /**
   * 2026-12-08：宿主网关自证「至少有一个可调用引擎」。
   * `listModels()` 是**路由台账**（云端引擎未配代理单价/配额时按批次48 A16 不入表），
   * 它为空不等于网关没有可调用模型；Reflect 这类不依赖计价台账的调用方据此区分两者。
   * 缺省 undefined = 只能按 listModels 判定（与旧行为一致）。
   */
  usable?(): boolean;
  /** 仅负责"这个 model 怎么调"；反代理路由由内核统一实现（19.8） */
  call(model: string, prompt: string, ctx: LlmCallCtx): Promise<LlmCallResponse>;
  /**
   * 批次108：熔断一个引擎（用户口径：CITATION_INVALID = 模型输出质量问题，发现即禁用该模型）。
   * 返回 true = 已生效（内存 + 落盘）；false = 未熔断（引擎不存在 / 已在熔断中 / 它是最后一个可用引擎）。
   * 缺省 undefined = 该 Provider 不支持熔断，调用方只记账不阻断（不假装已禁用）。
   */
  block?(engineId: string, reason: string): boolean;
  /**
   * 逐层精炼（首选，§2.2）：每层一次调用，input 只能是上一层（L6 为 L1–L5 + relevance）。
   * 返回该层文本；不合规由内核按 layerRules.checkLayerSpec 判定。
   */
  refineLayer?(
    model: string,
    layer: Exclude<Layer, 'L0'>,
    input: string,
    category: Category,
    ctx: LlmCallCtx,
  ): Promise<string>;
  /**
   * 结构化精炼（兼容旧 Provider）：返回多层产物；内核按层拆分，
   * 但每层调用仍只传上一层输入（逐层最多 5 次），不会一次性生成全部层。
   */
  refine?(model: string, raw: string, category: Category, ctx: LlmCallCtx): Promise<RefinedLayers>;
  /** 五维查重的 LLM 仲裁（§6.1，权重 20%）；缺省 = 四维归一化 */
  judgeDuplicate?(model: string, a: string, b: string, ctx: LlmCallCtx): Promise<number>;
  /** true = 显式本地 stub（不产生真实精炼产物；写入只落 L1） */
  readonly isStub?: boolean;
  /**
   * 批次48 A24：取用宿主网关自上次取用以来**精炼调用**的真实 usage。
   * 返回 `{ tokens: null }` = 上游未返回 usage（如实未知，绝不按文本长度估算）；
   * 返回 null = 本次没有精炼调用。未实现该方法的 Provider 一律按「无真实 usage」处理。
   */
  takeUsage?(): { tokens: number | null } | null;
}

export interface Filter {
  project_id?: string;
  layer?: Layer;
  decay_class?: DecayClass;
  /** 仅同步引擎使用：把删除墓碑也列出来以传播删除；UI/常规读取默认排除 */
  include_deleted?: boolean;
}

/**
 * 记忆精简投影模式（2026-12-13）：
 * · 'list'（缺省）——列表/图谱/统计：正文截断成一句，体积最小；
 * · 'conflict'——冲突检测/裁决：正文全文（检测按正文算极性与 Jaccard，截断会改判），
 *   只丢 embedding / 深层原文，跨进程体积仍比全量小一个量级。
 */
export type MemoryLeanMode = 'list' | 'conflict';

export interface Scored {
  mem_id: string;
  score: number;
}

export interface VectorBackend {
  /** 嵌入维度（模型配置页保存的 dims 注入这里；缺省 = 实现默认维度） */
  readonly dim?: number;
  embed(texts: string[]): Promise<number[][]>;
  search(vec: number[], k: number, filter: Filter): Promise<Scored[]>;
  /** 索引维护（write 后建索引 / 删除时清理） */
  upsert(mem_id: string, text: string, filter: Filter): Promise<void>;
  remove(mem_id: string): Promise<void>;
}

// ── 检索召回链路可插拔接口（2026-12-02 阶段1）──
// 规格真源：specs/检索召回链路改造-设计方案-2026-12-02.md §四。
// 阶段1 只定义接口与默认配置；recall() 尚未接线，默认行为与改造前逐字一致。
/**
 * dense 向量持久缓存（2026-12-05 召回提速）。
 * 召回侧只依赖这两个方法；实现放在宿主层（electron/denseVectorStore.ts 用 sqlite 落盘，
 * 测试用内存实现）。命中即跳过 ONNX 推理 —— bge-m3-int8 单条正文约 300ms，是召回耗时主项。
 */
export interface DenseVectorCache {
  get(text: string): number[] | null;
  set(text: string, vec: number[]): void;
  readonly count: number;
  /** 编码口径指纹（P1）；实现可选提供，供预热/诊断核对当前缓存属于哪套口径 */
  readonly fingerprint?: string;
  close(): void;
}

/** 向量化提供方：文本 → 向量。索引与检索仍由 VectorBackend 负责 */
export interface EmbeddingProvider {
  readonly id: string;
  readonly dim: number;
  readonly local: true; // 本地推理，零出网
  embed(texts: string[]): Promise<number[][]>;
  /**
   * 阶段B（2026-12-03）双路输出：可选方法，默认不实现。
   * 只在显式启用 hybrid 且模型/tokenizer 就位时调用；未实现时召回走单路 embed（逐字不变）。
   */
  embedHybrid?(texts: string[]): Promise<HybridEmbedding[]>;
}

/** 精排提供方：query + docs → 每篇相关性分数（cross-encoder，非向量模型、无嵌入维度） */
export interface RerankProvider {
  readonly id: string;
  score(query: string, docs: string[]): Promise<number[]>;
}

/** 精排配置：未接真模型时 enabled=false，超时/不可用走 hybrid 降级 */
export interface RerankConfig {
  enabled: boolean;
  timeout_ms: number;
  fallback: 'hybrid';
}

// ── 阶段A（2026-12-03）双向量混合检索类型（纯类型，零运行时）──
// 规格真源：specs/检索召回方案-gpahal-bge-m3-int8-2026-12-03.md §五。
// 硬约束：只服务旁路旁字段与纯算法层；不写回 Memory.embedding（hash 64 仍为权威口径），
// 不影响 lifecycle / feedbackSignal / dedup / evolution 的既有语义。
/** 稀疏向量：token id → 权重；与 Qdrant sparse vector 的 indices/values 同形 */
export interface SparseVector {
  indices: number[];
  values: number[];
}

/** 一次编码的稠密 + 稀疏双向量（bge-m3 双输出，阶段B 接入） */
export interface HybridEmbedding {
  dense: number[];
  sparse: SparseVector;
}

/**
 * 阶段C（2026-12-03）召回 hybrid 注入口：装配层显式给 provider 才启用。
 * 缺省 = 单路 hash 召回逐字不变；provider 必须有 embedHybrid（否则视作未启用）。
 */
export interface HybridRecallOptions {
  enabled: boolean;
  provider: EmbeddingProvider;
  /** 每路候选/RRF k/MMR λ；缺省取 hybridRank.DEFAULT_HYBRID_RANK_CONFIG */
  cfg?: HybridRankConfig;
  /**
   * 粗排 top-K（2026-12-04 内存事故修复，缺省 hybridRank.DEFAULT_HYBRID_COARSE_TOP_K=16）：
   * 候选超过该数时先按保底相关度（hash cosine × 覆盖率融合）粗排，只把 top-K 送 dense 编码；
   * 未进模型的候选沿用同一保底相关度，绝不归 0。
   */
  coarseTopK?: number;
  /**
   * 阶段D 实验层：默认关；仅 scene='critical' 且显式 enabled=true 才做 MMR。
   * sim 可注入（测试可控）；缺省由 agent 用本轮 dense 向量算 cosine，零额外模型调用。
   */
  mmr?: { enabled: boolean; sim?: (a: string, b: string) => number };
  /**
   * 可选预热（2026-12-05）：把模型加载挪出首次召回。
   * 装配层在启动空闲期调用一次；未注入/不支持时为空，调用方直接跳过。
   */
  warm?: () => void;
  /**
   * A 方案（2026-12-05）：全库 bge-m3 余弦粗排。
   *
   * 传入即把 hybrid 粗排的「保底相关度」从 hash 余弦（`cosine(qvec_hash, m.embedding)`）
   * 换成「query 的 bge-m3 向量 vs 全库已编码向量的余弦」——向量本体常驻在装配层
   * （`denseMemIndex` 的 Float32Array 矩阵），本层只拿一个同步扫描函数，不认识 sqlite。
   *
   * 契约（三层都必须是「如实、不伪造」）：
   *  - 返回 Map 里只有真实存在的条目；**未编码的记忆不出现**，调用方对缺失条目回退 hash 余弦。
   *  - 返回空 Map = 索引还没就绪（拒载/重建中），调用方必须整段回退旧口径，不得当成「全都不相关」。
   *  - 查询向量必须是 bge-m3 dense（1024 维）。provider 一旦降级为 hash，本函数的结果与矩阵不同量纲，
   *    因此调用方在 `provider.denseEnabled === false` 时不得调用本函数。
   */
  denseScan?: (queryDense: number[]) => Map<string, number>;
  /**
   * P2（2026-12-05）：持久向量预热的低层件——装配层提供，主进程用 storage 分页驱动
   * `denseWarmup.runDenseWarmup()`。内核不知道库文件在哪，装配层不知道记忆库怎么遍历，
   * 所以这段胶水只放这三个能力（编码 / 缓存读写 / 存活判定）。
   * 无持久缓存（未配 vectorCachePath）或装配降级时为空，调用方跳过即可。
   */
  denseWarmup?: {
    embed(texts: string[]): Promise<number[][]>;
    get(text: string): number[] | null;
    set(text: string, vec: number[]): void;
    /** 当前持久缓存行数（诊断/进度用） */
    cacheRows(): number;
    /** dense 是否仍存活；降级后必须停预热，否则会把 hash 向量写进 bge-m3 口径的缓存 */
    denseAlive(): boolean;
  };
}

/** 混合检索参数；默认值定义在 hybridRank.ts */
export interface HybridRankConfig {
  /** dense / sparse 各取候选数（默认 24） */
  per_route: number;
  /** RRF 平滑常数（默认 60） */
  rrf_k: number;
  /** MMR 多样性系数（默认 0.7；0=纯相关，1=纯多样） */
  mmr_lambda: number;
  /** 最终返回条数（默认 14；agent.ts 的 topK 校验待阶段C 放宽） */
  top_k: number;
}


// ── 批次46-D6：项目注册表（多用户三池 / create_project 基础）──
/** 项目池类型：shared=全员可见 / user=每用户私有（owner_user_id 必填）/ archive=归档隐藏池 / general=普通受管项目 */
export type ProjectKind = 'shared' | 'user' | 'archive' | 'general';

export interface ProjectRecord {
  project_id: string;
  kind: ProjectKind;
  /** 项目所属租户；历史行可能缺省（读侧按 legacy 共享池兼容，新写入必须落值） */
  enterprise_id?: string;
  team_id?: string;
  /** kind='user' 时必有：该池归属的用户 ID；shared/archive 可为空 */
  owner_user_id?: string;
  display_name?: string;
  created_at: number;
  /** 创建者标识（admin 令牌 label / user_id / 'system'） */
  created_by: string;
}

export interface CreateProjectInput {
  project_id: string;
  kind?: ProjectKind;
  /** 租户由服务端按会话强制写入；客户端传入值会被忽略 */
  enterprise_id?: string;
  team_id?: string;
  owner_user_id?: string;
  display_name?: string;
  created_by: string;
}

export interface ListProjectsFilter {
  kind?: ProjectKind;
  enterprise_id?: string;
  team_id?: string;
  owner_user_id?: string;
}

export interface AuditQueryFilter {
  request_id?: string;
  action?: AuditAction;
  /** 按页面展示动作过滤（detail.action 优先，缺省回落实体 action）；审计页的「动作」筛选走这里。 */
  display_action?: string;
  since?: number;
  until?: number;
  agent?: string;
  /** 分页：最多返回多少条（由数据面统一限幅；存储实现可忽略，仍以调用方切片为准） */
  limit?: number;
  /** 分页：跳过多少条（按存储返回顺序） */
  offset?: number;
}

export interface StorageBackend {
  /** 记忆主表；l0Meta = 拆行进 L0 原数据库时随密文落库的归属/状态元数据（L0-first 备份语义），实现可忽略 */
  putMemory(m: Memory, l0Meta?: L0BlobMeta): Promise<void>;
  /** 可选原子 CAS：版本与内容哈希均匹配才写入；后端未实现时生命周期执行必须拒绝而非退化为盲写 */
  compareAndSwapMemory?(expected: Memory, next: Memory): Promise<boolean>;
  getMemory(mem_id: string): Promise<Memory | null>;
  listMemories(filter: Filter): Promise<Memory[]>;
  deleteMemory(mem_id: string): Promise<void>;
  // ── 批次46-D6：项目注册表（多用户三池基础）──
  /** 创建/登记一个受管项目（幂等：已存在同名 project_id 显式拒绝）；命名规则由上层（create_project 工具）约束，本层只做存在性校验 */
  createProject(input: CreateProjectInput): Promise<ProjectRecord>;
  /** 取单个项目注册记录；未登记返回 null（隐式项目由上层按需兜底） */
  getProject(project_id: string): Promise<ProjectRecord | null>;
  /** 列出受管项目（可按 kind / owner_user_id 过滤）；不含隐式项目（由上层 list_projects 工具合并） */
  listProjects(filter?: ListProjectsFilter): Promise<ProjectRecord[]>;
  /** 审计（append-only） */
  appendAudit(a: AuditRecord): Promise<void>;
  queryAudit(filter: AuditQueryFilter): Promise<AuditRecord[]>;
  /**
   * 可选（S1-A）：Reflect 运行记录（reflect_runs）落盘与回读。
   * 未实现时 Reflect 照常可用，只是不持久化——调用方须把 run_persisted=false 写进审计，不得假装已存。
   * 同一 request_id 重复提交按更新处理（重放幂等），绝不产生两行。
   */
  saveReflectRun?(run: import('./reflectionStore.ts').ReflectRunRecord): Promise<void>;
  getReflectRun?(request_id: string): Promise<import('./reflectionStore.ts').ReflectRunRecord | null>;
  listReflectRuns?(filter: import('./reflectionStore.ts').ReflectRunFilter): Promise<import('./reflectionStore.ts').ReflectRunRecord[]>;
  /**
   * 可选（S1-1 TTL 清理）：删除 `expires_at < now` 的运行记录，返回真实删除条数。
   * 未实现的后端由调用方记 `supported=false` 并跳过，不把「没清」说成「已清」。
   */
  purgeExpiredReflectRuns?(now: number): Promise<number>;
  /**
   * 可选（S1-B）：派生知识（reflections + 版本 + 证据 + 链接，规格 §6.2 §6.3）。
   * 只给一个端口而不是四个平铺方法：版本、证据、链接必须与记录同事务落，
   * 拆开暴露会让调用方有机会只写一半。未实现 = 派生知识不可回放/不可追引用，
   * 调用方必须如实降级（reflect 审计写 stale 跳过原因），不得用内存 Map 冒充已持久化。
   */
  reflections?: import('./reflectionStore.ts').ReflectionDerivedStore;
  /**
   * 可选（S1-4）：stale outbox（规格 §6.4）。
   * 写路径在同一事务里登记「这条记忆变了」；后台 60s 消费后把相关派生记录标 stale_pending。
   * 未实现 = 该后端只靠读路径兜底（每次 Reflect 前校验），不假装有后台失效。
   */
  reflectOutbox?: import('./reflectionOutbox.ts').ReflectOutboxStore;
  /**
   * 可选（S2）：Reflect 写回审批与幂等账本（规格 §6.4，reflect_approvals / reflect_write_ledger）。
   * 签发/原子消费/幂等重放由 S2-2/S2-3 使用。未实现 = 该后端不支持审批写回，
   * 服务层把 write_policy=persist_observation 降级为「缺审批零写入」并如实写审计，不得假装已审批。
   */
  reflectApprovals?: import('./reflectionApproval.ts').ReflectApprovalStore;
  /**
   * 可选（S5-H12）：实体图 1 跳邻居读取口。
   * 写入侧由 SQLite 后端在 putMemory 同一事务维护 `memory_links`；未实现的后端图扩展如实跳过
   * （不拿内存 Map 冒充持久化，也不在召回时临时全库重扫）。
   */
  memoryLinks?: import('./entityGraph.ts').MemoryLinkStore;
  /**
   * 可选：列表页只读投影（批次81）。
   * 过滤语义与 queryAudit 完全一致，只是 detail 仅带白名单字段、超长值截断并标注；
   * 明细页必须按 request_id 用 queryAudit 重取全量，不得拿投影冒充原文。
   * 未实现时调用方回退 queryAudit（浏览器直连 HTTP 场景）。
   */
  queryAuditLite?(filter: AuditQueryFilter): Promise<AuditRecord[]>;
  /** 可选：审计聚合摘要（主进程一次算好；未实现时调用方用 queryAudit 本地算同一口径） */
  queryAuditDigest?(opts: AuditDigestOpts): Promise<AuditDigest>;
  /**
   * 可选：记忆列表精简投影（首页/图谱/统计用；正文只留一句摘要，分层与关系字段全保留）。
   * mode='conflict'（2026-12-13）：冲突检测/裁决专用——正文**全文保留**（detectConflicts 用正文
   * 做极性与词面 Jaccard，截断会改判），只去掉 embedding 与深层原文，体积仍降一个量级。
   */
  listMemoriesLean?(filter: Filter, mode?: MemoryLeanMode): Promise<Memory[]>;
  /**
   * 可选（2026-12-12）：首页整页聚合（主进程一次算好）。
   * 与 AuditDigest 同一思路：全量口径一个不少，但跨进程只下发数字与最多 120 个图谱节点，
   * 渲染层不再为首页拉 listMemoriesLean 全量（本机实测 9,209 行）。
   * 未实现的后端（纯浏览器直连 HTTP）回退旧的 queryAuditDigest + listMemoriesLean 组合。
   */
  queryHomeDigest?(opts: { sinceMs?: number; now?: number; topN?: number }): Promise<import('./homeDigest.ts').HomeDigest>;
  /** 可选：按同一过滤条件计数（分页页脚用）。未实现时调用方只可按 queryAudit 结果计数。 */
  countAudit?(filter: AuditQueryFilter): Promise<number>;
  /** 批量写入模式（会话采集等大批量入库）：begin 后写操作延迟落盘，commit 一次性持久化。
   *  无批量需求的后端可空实现（InMemory 直接 no-op，FileStorage 延迟同步写盘）。 */
  beginBatch?(): void;
  commitBatch?(): void;
}

/** 内核装配参数（§1 入口） */
export interface MemAgentOptions {
  form: Form;
  account: Account;
  llm: LlmProvider;
  vector: VectorBackend;
  storage: StorageBackend;
  /** L0 加密/解密端口（桌面端由主进程 L0Vault 实现；缺省 = 写入返回 E_L0_LOCKED） */
  l0?: L0Port;
  /** L0 授权管理端（桌面端由主进程 L0Vault 实现） */
  l0Admin?: L0AdminPort;
  /**
   * 批次91：L0→L1 质量门的「模型判定」策略（用户 2026-12-12 拍板）。
   * 缺省 = 内核默认档（block + 0.7 门槛）；宿主按 `<数据根>/quality-gate.json` 传真实配置。
   */
  gateConfig?: Partial<{ mode: 'off' | 'observe' | 'block'; minConfidence: number; maxChars: number; timeoutMs: number; sensitiveScan: boolean }>;
  /**
   * 批次91：显式注入的质量门判定器（MCP 服务端这类「内核 llm 是 stub、但宿主另有网关」的装配点用）。
   * 缺省 = 用内核自己的 llm + 本次写入选中模型；两者都没有 → 判定层如实标 unavailable（fail-open）。
   */
  gateJudge?: { llm?: LlmProvider; model?: string; maxChars?: number; timeoutMs?: number };
  /**
   * 批次37：L0 原数据库（独立文件）。缺省 = L0 密文仍留在记忆库行上（旧口径）。
   * 传入时 FileStorage 会把写入行的信封搬进此库、行只留 `has_l0`，browse 也从这里回读信封。
   */
  l0Blobs?: L0BlobStore;
  /**
   * L0-first 拦截标记写入口（2026-11-17 用户拍板：不建独立备份文件）：质量门拦截条目的原文密文
   * 以 bak_* 键落**主 L0 库**（blob.status='filtered' + 归属人），统计可区分、可显示、可人工重判。
   * 缺省 = 保留旧行为（拦截条目只写审计，不落标记条目）。
   */
  l0Backup?: { put(mem_id: string, blob: import('./l0Store.ts').L0Blob): Promise<void> };
  /**
   * 批次44-D4：写入落盘兜底队列存储端口。L0 锁定时 write_memory 暂存于此，解锁后重放。
   * 缺省 = 内存实现（仅进程内有效，重启即清空）。批次147（2026-12-18）起桌面主进程已注入
   * FilePendingStore（AES 加密落盘持久化）并在解锁时主动重放；渲染层内核不传——页面写入
   * 被锁时直接报错，真队列只在主进程一条。
   */
  pending?: PendingStore;
  /**
   * 42-A：同步中枢注入口（内存 SyncHub 或进程内 pglite PgSyncHub）。
   * 缺省 = sync() 如实报 E_NOT_IMPLEMENTED（引擎已实现，缺中枢装配属诚实降级，不是功能缺失）；
   * 注入后 sync() 真调 syncUp/syncDown 引擎（sha256 幂等 + 自动 LWW + since 增量）。
   */
  hub?: import('./sync.ts').AnySyncHub;
  /**
   * 第一轮个人记忆（本机闭环）：独立存储端口，不与 Memory 主表混用。
   * 缺省 = 个人记忆 API 如实 E_NOT_IMPLEMENTED，召回也不追加个人条目（不改变任何现有行为）。
   */
  personal?: import('./personalStore.ts').PersonalMemoryStore;
  /**
   * 阶段C：混合召回注入口。缺省 / enabled=false / provider 无 embedHybrid → 单路逐字不变。
   * 装配点不自动构造 provider：真模型与 tokenizer 随包就位前，保持零行为变化。
   */
  hybrid?: HybridRecallOptions;
  /**
   * 会话 ID 解析口（scope='session'）：把 canonical `ses_...` 解析到旧版 `agent:file`，
   * 使新旧两套会话主键都能命中同一批会话工作记忆。缺省 = 只按传入 ID 精确匹配（零改变）。
   */
  sessionRefResolver?: (ref: string) => { session_id: string; legacy_key?: string } | null;
}

/** createMemAgent 返回的核心 API 面（§2） */
export interface MemAgent {
  recall(req: RecallReq): Promise<RecallResult>;
  write(req: MemReq): Promise<WriteResult>;
  gc(req: GcReq): Promise<GcReport>;
  /**
   * 批次46-2：完整遗忘周期（项目隔离 / dry_run / 六字段真值）。
   * 与 gc() 是两条独立入口，**勿在同一次执行里同时调用**（两者都会做层迁移，会双计）。
   */
  gcFull(req: GcFullReq): Promise<GcFullReport>;
  getPrefs(user_id: string): Promise<Pref[]>;
  discover(req: DiscoverReq): Promise<DiscoverResult>;
  sync(req: SyncReq): Promise<SyncReport>;
  browse(req: BrowseReq): Promise<BrowseResult>;
  logs(req: LogReq): Promise<LogPage>;
  unbind(agent: string): Promise<void>;
  // ---- L0 授权与会话（§4.4；桌面壳注入 L0AdminPort，未提供端口时显式 E_NOT_IMPLEMENTED） ----
  l0RequestAccess(req: L0AccessRequest): Promise<L0AccessRequestResult>;
  l0ListRequests(): Promise<L0RequestView[]>;
  l0ListGrants(): Promise<L0GrantView[]>;
  l0GrantAccess(req: L0GrantReq): Promise<L0GrantResult>;
  l0DenyRequest(request_id: string, reason?: string): Promise<void>;
  l0RevokeGrant(grant_id: string, reason?: string): Promise<void>;
  l0Unlock(req: L0UnlockReq): Promise<L0UnlockResult>;
  l0Heartbeat(l0_session_id: string): Promise<L0HeartbeatResult>;
  l0Lock(l0_session_id: string): Promise<void>;
  l0UnlockWrite(password: string): Promise<void>;
  l0LockWrite(): Promise<void>;
  l0Status(): Promise<L0VaultStatus>;
  /** 首次设置管理密码（§4.4.1；已存在则拒绝，轮换走 l0ChangeAdminPassword） */
  l0SetupAdminPassword(password: string): Promise<void>;
  l0ChangeAdminPassword(oldPassword: string, newPassword: string): Promise<void>;
  /** 旧数据迁移（§4.4.6；桌面端迁移前自动备份） */
  l0Migrate(oldPassword?: string): Promise<L0MigrationResult>;
  // ---- §4.4.4-B：成员写解锁口令（admin_user_id 取自当前会话，不暴露给页面） ----
  /** 管理员为成员发放写解锁口令（需先解锁本账号写密钥） */
  l0AddMemberWriteWrap(req: { member_id: string; passphrase: string }): Promise<void>;
  /** 撤销某成员的写解锁口令 */
  l0RemoveMemberWriteWrap(req: { member_id: string }): Promise<void>;
  /** 成员用自己口令自解锁写密钥（member_id 必须等于当前会话账号，越权由内核/主进程拒绝） */
  l0UnlockWriteForMember(req: { password: string; member_id: string }): Promise<void>;
  /** §4.4.4-B：本账号是否已有写解锁口令 + 写密钥当前是否已解锁（只回两个布尔；成员端自证「有没有授权 / 现在能不能写」用） */
  l0MyWriteWrap(): Promise<{ has_wrap: boolean; write_unlocked: boolean }>;
  // ---- 批次44-D4：写入落盘兜底（L0 锁定期间不丢，解锁后自动重放） ----
  /** 锁定时暂存一条写入，返回 pending_id */
  enqueuePending(req: MemReq & WriteKnobs): Promise<string>;
  /** 解锁后重放所有 pending（writeFn = 内核 write）；返回已重放 / 失败 / 已达上限跳过 / 退避中未试 的条数 */
  flushPending(): Promise<{ flushed: number; failed: number; skipped: number; deferred: number }>;
  /** 当前 pending 条数 */
  countPending(): Promise<number>;
  /**
   * 探锁 + 队列状态（批次44-D4 三字段口径）：
   * l0_unlocked / writeDek_present（写密钥是否在内存，同一判据双命名）/ pending_count（解锁时顺带重放）
   */
  getWriteStatus(): Promise<{ l0_unlocked: boolean; writeDek_present: boolean; pending_count: number }>;
  /**
   * 是否真的有 L0 通道（桌面端口或管理端口）。
   * 纯浏览器没有通道时 getWriteStatus 只能一路退到 false —— 那是「读不到」，不是「未解锁」；
   * 页面据此区分，避免把「没有通道」误报成写密钥告警。可选：老测试/AI 模拟内核不实现时按有通道处理。
   */
  hasL0Channel?(): boolean;
  // ---- 批次44-D5-2：MCP 治理工具正式入口（与下方测试钩子同源，均转发 coreMemoryOp / coreFeedback） ----
  /** 单记忆操作（17.3/P4）：端壳状态变更统一走内核（G4 约束 + 钳制 + 版本 + 审计）；client=调用方身份，随 memory_op 审计落账本 */
  memoryOp(mem_id: string, op: MemOp, patch?: MemOpPatch, client?: string): Promise<MemOpResult>;
  /** 用户反馈（17.4）：confirm +0.1 / reject −0.05 / disputed 挂 9.7 裁决 */
  feedback(mem_id: string, kind: FeedbackKind, meta?: { rating?: number; comment?: string; client?: string }): Promise<FeedbackResult>;
  /** 兼容别名：端壳历史代码与测试灌数仍走下划线钩子，不删不改行为 */
  _memoryOp(mem_id: string, op: MemOp, patch?: MemOpPatch, client?: string): Promise<MemOpResult>;
  /** 批次48 A13：meta.rating（1–5）与 comment 随反馈审计落账本（缺省则记为未评分） */
  _feedback(mem_id: string, kind: FeedbackKind, meta?: { rating?: number; comment?: string; client?: string }): Promise<FeedbackResult>;
  /**
   * 第一轮个人记忆本机闭环：独立存储的内核 API（owner = 内核账号 user_id）。
   * 存储未注入时 available=false，读写均如实 E_NOT_IMPLEMENTED。
   */
  personal: import('./personal.ts').PersonalApi;
}

/**
 * 批次27 P3-1：种子记忆钩子——不属于公开 MemAgent 接口（绕过质量门与查重，仅限测试灌数）。
 * 渲染层经 src/web/kernel.ts 拿到的是 MemAgent 类型，无法触达；测试直接用 createMemAgent 返回值。
 */
export interface MemAgentSeedHooks {
  _seedMemory(m: Partial<Memory> & Pick<Memory, 'content' | 'category' | 'project_id'> & { l0?: boolean }): Promise<Memory>;
}
