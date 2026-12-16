// 全局参数快照（params:v1: preference 记忆）的共享读取口。
// Web 参数页负责写入；主进程遗忘调度读取普通配置（AC-14 / 17.6）。
// 批次48 A17：此前只读 auto_organize，遗忘速度/保留时长/重要程度保存后不改变任何行为；
// 现由 forgettingPrefsFromSnapshot 统一折算成内核调度参数（折算表在 shared/normalParams.ts）。
import type { Memory, StorageBackend, Form } from './types.ts';
import { ulid } from './ulid.ts';
import { autoArchiveDaysOf, halfLifeDaysOf } from '../../shared/normalParams.ts';
import {
  UNSET_PROXY_ACCOUNTING, UNSET_PROXY_CAPS, normalizeAccountingPrice, normalizeAccountingQuota,
  normalizeProxyCap, type ProxyAccounting, type ProxyCaps,
} from '../../shared/proxyAccounting.ts';
import { normalizeGrowthConfig, normalizeModeDispatch, type GrowthConfig, type ModeDispatchSnapshot } from '../../shared/growthConfig.ts';
import { DIRECTIVE_PREFIX } from './reflectDirectives.ts';

export const PARAMS_PREF_PREFIX = 'params:v1:';
/**
 * 批次48 A23：生长配置（权重/阈值/调度）独立 preference 记录。
 * 不塞进 params:v1: 的理由：参数页保存是「整条 delete + put」，两个页面共用一条记录会互相覆盖；
 * 独立前缀让生长页只读写自己那段，参数页与生长页任一保存都不会清掉对方的数据。
 */
export const GROWTH_PREF_PREFIX = 'growth:v1:';

/**
 * M3 版本化：采纳前把上一版配置存成 `growth:v1:history:<ulid>` 的独立 preference 记录。
 * 关键：它比 GROWTH_PREF_PREFIX 更长，若不显式排除，`findGrowthMemory` 会把历史记录误当现行配置。
 */
export const GROWTH_HISTORY_PREFIX = 'growth:v1:history:';

/** 内部配置前缀：这些行只服务参数页/生长页读取配置，不是用户记忆 */
const INTERNAL_PREF_PREFIXES = [PARAMS_PREF_PREFIX, GROWTH_PREF_PREFIX, GROWTH_HISTORY_PREFIX, DIRECTIVE_PREFIX];

/**
 * 内部配置快照行（system 用户 + params/growth 前缀）。
 * 2026-11-22 用户实机反馈：`params_…` 落进 L1 记忆列表毫无意义。根因是参数页把配置快照
 * 当普通记忆写进账本；现统一在展示与统计侧过滤（记忆列表 / 层级页 / 生命周期 / 首页分层读数 /
 * 反馈下拉 / 对账计数），账本行保留不篡改（历史脏行也不删，配置读取仍走原始 listMemories）。
 */
export function isInternalPrefRow(m: Pick<Memory, 'user_id' | 'content'>): boolean {
  if (m.user_id !== 'system') return false;
  return isInternalPrefContent(m.content);
}

/** 仅凭正文前缀判断（层级页 browse 行只回 mem_id/content，没有 user_id 字段） */
export function isInternalPrefContent(content: unknown): boolean {
  if (typeof content !== 'string' || !content) return false;
  return INTERNAL_PREF_PREFIXES.some((p) => content.startsWith(p));
}

export interface ParamsSnapshot {
  cfg: {
    auto_organize?: boolean;
    /** 成本单价（¥ / 百万预算单位 t）；缺省/非法 = 未设置（旧快照兼容，不显示金额） */
    cost_cny_per_mtok?: number | null;
    /** 17.6 普通配置（旧快照可能缺字段 → 不覆盖内核默认） */
    forget_speed?: string;
    retention?: string;
    importance?: string;
    /** 批次48 A16 反代理记账（旧快照可能缺字段 → 未设置） */
    proxy_price_cny_per_kcall?: number | null;
    proxy_daily_quota?: number | null;
    /** 批次48 A24 反代理封顶（旧快照可能缺字段 → 未设置，不回落 0.01 / 2） */
    proxy_price_cap?: number | null;
    /** S0/S1：Reflect 开关骨架（参数页已接入；缺省 = 开启 / 最多 3 轮 / 只读） */
    reflect?: {
      enabled?: boolean;
      rounds_max?: number;
      writeback?: 'off' | 'suggest' | 'persist';
      auto_review?: boolean;
      compat_v1?: boolean;
      /** S1-A：成功运行落 reflect_runs，缺省开 */
      persist_runs?: boolean;
      /** S1-B1：反思前校验派生记录是否失效，缺省开 */
      stale_sweep?: boolean;
      /** S1-B2：把观点层注入 prompt，缺省关 */
      derived_in_reflect?: boolean;
      /** S1-B2：允许调用方携带观点层的服务端总闸，缺省开 */
      include_derived?: boolean;
      /** S4：灰度档位 off/canary/full，缺省 full */
      ring?: 'off' | 'canary' | 'full';
      /** S4：上一次档位（一键回退目标） */
      ring_prev?: 'off' | 'canary' | 'full';
      /** S4：后台 shadow 抽样百分比（0–100），缺省 0 */
      shadow_sample?: number;
      /** S5-H20：回答风格默认值（neutral / concise / detailed），缺省 neutral */
      answer_style?: 'neutral' | 'concise' | 'detailed';
      /** S5-H14：是否注入项目指令（只作约束；缺省开） */
      directives?: boolean;
      /** S5-H15：反思完成通知的 webhook 地址；缺省空 = 只留本机 outbox 不投递 */
      webhook_url?: string;
    };
    /** S5-H11：时间索引独立开关（缺省开；关闭 = query_timestamp 过滤被忽略并如实审计） */
    time_index?: boolean;
    /** S5-H12：实体图 1 跳扩展独立开关（缺省关；关闭 = 召回逐字回到未接入前） */
    graph_expand?: boolean;
    proxy_cost_cap?: number | null;
    /**
     * T6（2026-12-04）hybrid 双路召回开关：缺省开（用户拍板「默认开」），仅显式 false 关闭；
     * hybrid_mmr 是阶段 D 实验层，缺省关、显式 true 才开（且仅 critical 场景生效）。
     * 主进程 storagePutMemory 挂点热刷（refreshHybridFlags），保存后无需重启。
     */
    hybrid_enabled?: boolean;
    hybrid_mmr?: boolean;
    [key: string]: unknown;
  };
  kbs: unknown[];
  dev: unknown;
}

export function parseParamsSnapshot(content: string): ParamsSnapshot | null {
  if (!content.startsWith(PARAMS_PREF_PREFIX)) return null;
  try {
    return JSON.parse(content.slice(PARAMS_PREF_PREFIX.length)) as ParamsSnapshot;
  } catch {
    return null;
  }
}

export function findParamsSnapshot(mems: Memory[]): ParamsSnapshot | null {
  const pref = mems.find(
    (m) => m.category === 'preference' && m.user_id === 'system' && m.content.startsWith(PARAMS_PREF_PREFIX),
  );
  return pref ? parseParamsSnapshot(pref.content) : null;
}

/** 无快照 = 默认开启（与参数页默认值一致）；显式 false 才停用 */
export function autoOrganizeEnabled(mems: Memory[]): boolean {
  return forgettingPrefsFromSnapshot(mems).enabled;
}

/** 遗忘调度真实生效的普通配置（批次48 A17） */
export interface ForgettingPrefs {
  /** auto_organize=false → 调度只记 skipped 审计（AC-14） */
  enabled: boolean;
  /** 全局半衰期覆盖（天）；undefined = 按类别内核默认（17.5） */
  halfLifeDays?: number;
  /** 全局归档阈值（天）；undefined = 按类别内核默认 */
  autoArchiveDays?: number;
  /** 重要程度=locked → 全局豁免后台任务（17.6 文案承诺） */
  exemptAll: boolean;
}

export function forgettingPrefsFromSnapshot(mems: Memory[]): ForgettingPrefs {
  const cfg = findParamsSnapshot(mems)?.cfg;
  return {
    enabled: cfg?.auto_organize !== false,
    halfLifeDays: halfLifeDaysOf(cfg?.forget_speed),
    autoArchiveDays: autoArchiveDaysOf(cfg?.retention),
    exemptAll: cfg?.importance === 'locked',
  };
}

/**
 * 批次48 A16：反代理记账单价/配额 —— 参数页写入、模型页/内核路由读取（同一份参数快照）。
 * 无快照或字段缺失 → 未设置（不伪造 0.01 / 100000 之类占位数字）。
 */
export function proxyAccountingFromSnapshot(mems: Memory[]): ProxyAccounting {
  const cfg = findParamsSnapshot(mems)?.cfg;
  if (!cfg) return { ...UNSET_PROXY_ACCOUNTING };
  return {
    price_cny_per_kcall: normalizeAccountingPrice(cfg.proxy_price_cny_per_kcall),
    daily_quota: normalizeAccountingQuota(cfg.proxy_daily_quota),
  };
}

/**
 * 批次48 A24：反代理封顶 —— 页面模拟与内核真实路由共用这一份快照取值。
 * 无快照/字段缺失 → 未设置（null），不回落到旧的 0.01 / 2。
 */
export function proxyCapsFromSnapshot(mems: Memory[]): ProxyCaps {
  const cfg = findParamsSnapshot(mems)?.cfg;
  if (!cfg) return { ...UNSET_PROXY_CAPS };
  return { price_cap: normalizeProxyCap(cfg.proxy_price_cap), cost_cap: normalizeProxyCap(cfg.proxy_cost_cap) };
}

export interface ProxyCapsSaveOptions {
  requestId: string;
  form: Form;
  enterpriseId?: string;
  teamId?: string;
}

/**
 * A24：封顶落参数快照（读旧快照 → 只改 cfg 两个字段 → delete + put，保留 kbs/dev 等其它字段）。
 * 单条不累积；写 `param_save` 审计（kind='proxy_caps'）便于回放与排查。
 */
export async function saveProxyCapsToLedger(
  storage: StorageBackend, caps: ProxyCaps, opts: ProxyCapsSaveOptions,
): Promise<{ mem_id: string; version: number }> {
  const mems = await storage.listMemories({});
  const old = mems.find(
    (m) => m.category === 'preference' && m.user_id === 'system' && m.content.startsWith(PARAMS_PREF_PREFIX),
  );
  let snapshot: ParamsSnapshot;
  if (old) {
    snapshot = parseParamsSnapshot(old.content) ?? { cfg: {}, kbs: [], dev: {} };
    await storage.deleteMemory(old.mem_id);
  } else {
    snapshot = { cfg: {}, kbs: [], dev: {} };
  }
  const price_cap = normalizeProxyCap(caps.price_cap);
  const cost_cap = normalizeProxyCap(caps.cost_cap);
  snapshot.cfg = { ...snapshot.cfg, proxy_price_cap: price_cap, proxy_cost_cap: cost_cap };
  const now = Date.now();
  const mem: Memory = {
    mem_id: `params_${ulid(now)}`,
    project_id: 'P_SYSTEM', user_id: 'system',
    enterprise_id: opts.enterpriseId ?? '', team_id: opts.teamId ?? '',
    // 配置快照只落 L1 原文：写 L2 却没有 L2 正文会被 legacyLayers 判为层标注不实反复降级（2026-11-22）
    category: 'preference', layer: 'L1',
    content: `${PARAMS_PREF_PREFIX}${JSON.stringify(snapshot)}`,
    decay_class: 'hot', pinned: true, locked: false,
    version: (old?.version ?? 0) + 1, created_at: old?.created_at ?? now, updated_at: now,
  };
  await storage.putMemory(mem);
  await storage.appendAudit({
    request_id: opts.requestId, action: 'param_save', form: opts.form,
    project_id: 'P_SYSTEM', user_id: 'system', ts: now,
    detail: { kind: 'proxy_caps', price_cap, cost_cap, version: mem.version },
  });
  return { mem_id: mem.mem_id, version: mem.version };
}

/** 生长页只认自己的 preference 记录（preference / system / growth:v1: 前缀）。
 *  历史版本不是现行配置；同前缀出现多行（并发保存/旧数据残留）时**取最新**（updated_at，其次 version），
 *  绝不按 listMemories 的返回顺序取第一行——那会让旧配置复活（2026-12-16 实测：3 行残留导致 glance-v2 不生效）。 */
export function findGrowthMemory(mems: Memory[]): Memory | null {
  const primaries = mems.filter(
    (m) => m.category === 'preference' && m.user_id === 'system'
      && m.content.startsWith(GROWTH_PREF_PREFIX)
      && !m.content.startsWith(GROWTH_HISTORY_PREFIX),
  );
  primaries.sort((a, b) => (b.updated_at ?? 0) - (a.updated_at ?? 0)
    || (b.version ?? 0) - (a.version ?? 0));
  return primaries[0] ?? null;
}

/** 账本记录 → 合法生长配置；无记录/坏记录一律回退默认（旧账本兼容，不做猜测性迁移） */
export function growthConfigFromLedger(mems: Memory[]): GrowthConfig {
  const m = findGrowthMemory(mems);
  if (!m) return normalizeGrowthConfig(null);
  try {
    return normalizeGrowthConfig(JSON.parse(m.content.slice(GROWTH_PREF_PREFIX.length)));
  } catch {
    return normalizeGrowthConfig(null);
  }
}

/**
 * P2-9-③：growth:v1.mode_dispatch 的读取态。
 * applied = 快照存在且整块合法；fallback = 快照存在但整块非法（回退内核基线）；
 * absent = 旧账本无该命名空间（行为逐字不变）。审计据此写 applied/fallback。
 */
export interface ModeDispatchLedgerState {
  status: 'applied' | 'fallback' | 'absent';
  snapshot: ModeDispatchSnapshot | null;
  reason?: string;
}
export function modeDispatchFromLedger(mems: Memory[]): ModeDispatchLedgerState {
  const m = findGrowthMemory(mems);
  if (!m) return { status: 'absent', snapshot: null };
  let raw: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(m.content.slice(GROWTH_PREF_PREFIX.length));
    if (!parsed || typeof parsed !== 'object') return { status: 'absent', snapshot: null };
    raw = parsed as Record<string, unknown>;
  } catch {
    return { status: 'fallback', snapshot: null, reason: 'growth:v1 快照解析失败' };
  }
  // 显式 null = 「没有自定义」：生长页整份保存会把默认值原样写成 mode_dispatch:null，
  // 若按 key 存在就判 fallback，每次召回都会报「整块校验失败」（2026-12-16 生产实测）。
  // 两者行为完全一致（都回退内核基线），故只修正审计口径，不算 applied。
  if (!Object.prototype.hasOwnProperty.call(raw, 'mode_dispatch') || raw.mode_dispatch == null) {
    return { status: 'absent', snapshot: null };
  }
  const snapshot = normalizeModeDispatch(raw.mode_dispatch);
  return snapshot
    ? { status: 'applied', snapshot }
    : { status: 'fallback', snapshot: null, reason: 'mode_dispatch 整块校验失败（词表/阈值/权重和/类型）' };
}

export interface GrowthConfigSaveOptions {
  requestId: string;
  /** 写入方形态（web 页面 / desktop 主进程回归任务） */
  form: Form;
  enterpriseId?: string;
  teamId?: string;
}

/**
 * 批次48 A23.3：生长配置落账本的**唯一写入口**（页面保存与主进程回归采纳共用）。
 * 语义与 A23.1 保持一致：旧记录 delete + 新记录 put（pinned 豁免 gc、单条不累积），
 * 并写 `param_save` 审计（detail.kind='growth_config' + 完整配置快照，可回放）。
 */
export async function saveGrowthConfigToLedger(
  storage: StorageBackend, cfg: GrowthConfig, opts: GrowthConfigSaveOptions,
): Promise<{ mem_id: string; version: number }> {
  const all = await storage.listMemories({});
  const old = findGrowthMemory(all);
  // 并发保存/旧数据可能留下多行现行配置：一次清干净，避免「删一行、旧行复活」。
  // 只删现行（growth:v1:）行，不动 growth:v1:history:*。
  const primaries = all.filter(
    (m) => m.category === 'preference' && m.user_id === 'system'
      && m.content.startsWith(GROWTH_PREF_PREFIX)
      && !m.content.startsWith(GROWTH_HISTORY_PREFIX),
  );
  for (const row of primaries) await storage.deleteMemory(row.mem_id);
  const now = Date.now();
  const mem: Memory = {
    mem_id: `growth_${ulid(now)}`,
    project_id: 'P_SYSTEM', user_id: 'system',
    enterprise_id: opts.enterpriseId ?? '', team_id: opts.teamId ?? '',
    // 同参数快照：配置不是分层记忆，只落 L1 原文，避免被误标层清理反复降级（2026-11-22）
    category: 'preference', layer: 'L1',
    content: `${GROWTH_PREF_PREFIX}${JSON.stringify(cfg)}`,
    decay_class: 'hot', pinned: true, locked: false,
    version: (old?.version ?? 0) + 1, created_at: now, updated_at: now,
  };
  await storage.putMemory(mem);
  await storage.appendAudit({
    request_id: opts.requestId, action: 'param_save', form: opts.form,
    project_id: 'P_SYSTEM', user_id: 'system', ts: now,
    detail: { kind: 'growth_config', growth: cfg, version: mem.version },
  });
  return { mem_id: mem.mem_id, version: mem.version };
}

// ── S5（2026-12-08）：召回增强 / 通知的开关读取（单一真源，页面与主进程共用） ──

/** S5-H11：时间索引独立开关；旧快照缺字段 = 开（只在调用方显式 time_filter='as_of' 时生效） */
export function timeIndexEnabled(mems: Memory[]): boolean {
  return findParamsSnapshot(mems)?.cfg?.time_index !== false;
}

/** S5-H12：实体图 1 跳扩展开关；缺省关，显式 true 才开（关闭 = 召回逐字回到未接入前） */
export function graphExpandEnabled(mems: Memory[]): boolean {
  return findParamsSnapshot(mems)?.cfg?.graph_expand === true;
}

/** S5-H15：通知地址归一；只接受 http(s)、≤2048 字符，其余一律 null（不猜、不改写） */
export function normalizeWebhookUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const url = raw.trim();
  if (!url || url.length > 2_048) return null;
  if (!/^https?:\/\//i.test(url)) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

/** S5-H15：当前配置的 webhook 地址（未配置/非法 = null，投递端只留本机 outbox） */
export function reflectWebhookUrl(mems: Memory[]): string | null {
  return normalizeWebhookUrl(findParamsSnapshot(mems)?.cfg?.reflect?.webhook_url);
}
