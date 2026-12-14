// 出站策略（KB-MOUNT v1 §5.1 / §5.2）：默认全关 + 逐目标开启 + 永不出口。
// 三条铁律：
// 1) 新装/升级后所有目标 enabled=false，mode=preview，require_confirm=true —— 无显式配置绝不出站（C1）；
// 2) private / L0 密文 / 令牌 / 私钥 / 用户绝对路径 100% 拦截，命中即整条拒（C2），复用 share 三道闸；
// 3) 白名单双闸：allow_sensitivity + allow_categories，再有 max_items 上限。
// 设计上不依赖任何网络/云：本模块只做纯判定，不产生任何外部写入。
import { guardItem, type GuardResult } from '../share/guard.ts';
import { isSealedL0 } from '../l0Store.ts';
import type { Category } from '../types.ts';
import type { EgressMode, Sensitivity } from './types.ts';

/** 出站目标（P3 只实现 obsidian 的 preview/apply POC；其余仅 preview，不接 apply） */
export type EgressTarget = 'obsidian' | 'feishu' | 'notion' | 'ima';

/** 目标能力（§5.3 capabilities）：不支持的动作 UI 置灰 */
export interface EgressCapabilities {
  write: boolean;
  update: boolean;
  delete: boolean;
  move: boolean;
}

/** 单目标配置（§5.2） */
export interface EgressTargetConfig {
  enabled: boolean;
  mode: EgressMode;
  allow_sensitivity: Sensitivity[];
  allow_categories: Category[];
  max_items: number;
}

/** 全局出站配置（§5.2） */
export interface EgressConfig {
  targets: Partial<Record<EgressTarget, EgressTargetConfig>>;
  require_confirm: boolean;
  confirm_ttl_sec: number;
  redact: string[];
}

/** 待出站条目（调用方从已入库的 Memory / KbItem 投影而来，本模块不查库） */
export interface EgressCandidate {
  /** 条目 id（mem_id 或 item_id），只用于审计与 job.items，不进正文 */
  id: string;
  /** 出站正文（结论句）；永不把 L0 原文或整篇笔记放进来 */
  text: string;
  sensitivity: Sensitivity;
  category: Category;
  /** 来源标记，形如 `kb:<source_id>`；缺省由上层补 */
  origin?: string;
}

export type EgressBlockCode =
  | 'E_EGRESS_DISABLED'
  | 'E_EGRESS_MODE'
  | 'E_EGRESS_SENSITIVITY'
  | 'E_EGRESS_CATEGORY'
  | 'E_EGRESS_SECRET'
  | 'E_EGRESS_PATH'
  | 'E_EGRESS_INJECTION'
  | 'E_EGRESS_L0'
  | 'E_EGRESS_EMPTY'
  | 'E_EGRESS_LIMIT';

export interface EgressAllow {
  ok: true;
  /** 脱敏后的正文（已 trim）：写回/预览只用这个，不用原始 text */
  text: string;
}

export interface EgressBlock {
  ok: false;
  code: EgressBlockCode;
  /** 命中的规则 id（不含命中原文，避免把密钥带进审计） */
  hits: string[];
}

export type EgressGuardResult = EgressAllow | EgressBlock;

/** 默认单目标配置（§5.2 原文） */
export function defaultTargetConfig(): EgressTargetConfig {
  return {
    enabled: false,
    mode: 'preview',
    allow_sensitivity: ['team'],
    allow_categories: ['decision', 'pitfall', 'insight'],
    max_items: 50,
  };
}

/**
 * 默认全局配置（C1）。规格 §5.2 示例含 public，本系统 Sensitivity 仅 team|private，
 * 故白名单只放 team；private 永远不在白名单（见 policyCheck 硬拦），public 为未来扩展位暂不落。
 */
export function defaultEgressConfig(): EgressConfig {
  return {
    targets: {
      obsidian: defaultTargetConfig(),
      feishu: defaultTargetConfig(),
      notion: defaultTargetConfig(),
      ima: defaultTargetConfig(),
    },
    require_confirm: true,
    confirm_ttl_sec: 600,
    redact: ['token', 'authorization', 'cookie', 'email', 'abs_path'],
  };
}

/**
 * 规整外部配置（升级/手工编辑 sources.json 后调用）：缺失字段回落默认，
 * **强制把 auto 降级为 confirm**（P3 不开自动写回，§5.5），
 * **强制 private 从白名单剔除**（§5.1 永不出口）。
 * 返回新对象，不改入参。
 */
export function normalizeEgressConfig(input: unknown): EgressConfig {
  const base = defaultEgressConfig();
  if (!input || typeof input !== 'object') return base;
  const raw = input as Partial<EgressConfig>;
  const targets: EgressConfig['targets'] = {};
  for (const name of Object.keys(base.targets) as EgressTarget[]) {
    const t = raw.targets?.[name];
    if (!t || typeof t !== 'object') continue;
    targets[name] = {
      enabled: t.enabled === true,
      mode: t.mode === 'confirm' ? 'confirm' : 'preview',
      allow_sensitivity: Array.isArray(t.allow_sensitivity)
        ? t.allow_sensitivity.filter((s): s is Sensitivity => s === 'team')
        : [...defaultTargetConfig().allow_sensitivity],
      allow_categories: Array.isArray(t.allow_categories)
        ? t.allow_categories.filter((c): c is Category =>
            c === 'decision' || c === 'pitfall' || c === 'insight' || c === 'fact' || c === 'context' || c === 'preference')
        : [...defaultTargetConfig().allow_categories],
      max_items: typeof t.max_items === 'number' && Number.isFinite(t.max_items) && t.max_items > 0
        ? Math.floor(t.max_items)
        : base.targets[name]!.max_items,
    };
  }
  return {
    targets: Object.keys(targets).length > 0 ? targets : base.targets,
    // P3 只做 preview + confirm（§5.5）：确认闸恒开，关闭即等于无 token 可写，违反不变量 5。
    require_confirm: true,
    confirm_ttl_sec: typeof raw.confirm_ttl_sec === 'number' && raw.confirm_ttl_sec > 0
      ? Math.floor(raw.confirm_ttl_sec)
      : base.confirm_ttl_sec,
    redact: Array.isArray(raw.redact) && raw.redact.length > 0 ? [...raw.redact] : base.redact,
  };
}

/** 能力矩阵（§5.3）：Obsidian 支持标记块写回；飞书/Notion/IMA 只有 preview（§5.5） */
export function capabilitiesOf(target: EgressTarget): EgressCapabilities {
  if (target === 'obsidian') return { write: true, update: true, delete: false, move: false };
  return { write: false, update: false, delete: false, move: false };
}

/** 单条策略闸（白名单 + 上限之外，敏感/密文/密钥/路径由 guardItem 统一处理） */
export function policyCheck(
  config: EgressConfig,
  target: EgressTarget,
  item: EgressCandidate,
): EgressGuardResult {
  const cfg = config.targets[target];
  if (!cfg || !cfg.enabled) return { ok: false, code: 'E_EGRESS_DISABLED', hits: [] };
  if (item.sensitivity === 'private') return { ok: false, code: 'E_EGRESS_SENSITIVITY', hits: ['private'] };
  if (!cfg.allow_sensitivity.includes(item.sensitivity)) {
    return { ok: false, code: 'E_EGRESS_SENSITIVITY', hits: [item.sensitivity] };
  }
  if (!cfg.allow_categories.includes(item.category)) {
    return { ok: false, code: 'E_EGRESS_CATEGORY', hits: [item.category] };
  }
  return { ok: true, text: item.text.trim() };
}

/** 三道闸 + L0 密文（§5.1 / §5.4）：命中即整条拦，不做半遮 */
export function guardForEgress(item: EgressCandidate): EgressGuardResult {
  if (typeof item.text !== 'string' || item.text.trim() === '') {
    return { ok: false, code: 'E_EGRESS_EMPTY', hits: [] };
  }
  if (isSealedL0(item.text)) return { ok: false, code: 'E_EGRESS_L0', hits: ['l0_envelope'] };
  const g: GuardResult = guardItem(item.text);
  if (g.ok) return { ok: true, text: g.text };
  // share 的错误码映射到 egress 的错误码（保持 hits 规则 id，不带命中原文）
  const code: EgressBlockCode =
    g.code === 'E_SHARE_SECRET_BLOCKED' ? 'E_EGRESS_SECRET'
      : g.code === 'E_SHARE_REDACT_BLOCKED' ? 'E_EGRESS_PATH'
        : 'E_EGRESS_INJECTION';
  return { ok: false, code, hits: g.hits };
}

/** 一条完整准入：策略闸 → 三道闸；顺序固定，先便宜后昂贵 */
export function screenCandidate(
  config: EgressConfig,
  target: EgressTarget,
  item: EgressCandidate,
): EgressGuardResult {
  const p = policyCheck(config, target, item);
  if (!p.ok) return p;
  return guardForEgress(item);
}

/** 上限判定（§5.2 max_items）：超出即拦，不静默截断 */
export function withinLimit(config: EgressConfig, target: EgressTarget, count: number): boolean {
  const cfg = config.targets[target];
  return !!cfg && cfg.enabled && count <= cfg.max_items;
}
