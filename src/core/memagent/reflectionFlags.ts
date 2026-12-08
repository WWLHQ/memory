// S0（2026-12-07）：Reflect 开关骨架。
//
// 只做「读取 + 钳制 + 默认兼容」，不新增参数页控件；参数页写入后下一次请求生效。
// 纪律：缺省必须保持现有行为（enabled=true、writeback=off），显式非法值回默认而不是猜。
import type { ParamsSnapshot } from './paramsSnapshot.ts';

export interface ReflectFlags {
  /** 总开关；关闭时明确拒绝，不静默降级 */
  enabled: boolean;
  /** 单次 Reflect 允许的最大检索轮数（1–3）；与 budget 档位取小 */
  roundsMax: number;
  /** 写回策略上限；off = 只读，suggest = 只给建议，persist = 允许审批后持久化（S2 才真正开放） */
  writeback: 'off' | 'suggest' | 'persist';
  /** 会话结束异步复盘（R5，S3 接线） */
  autoReview: boolean;
  /** 兼容旧行为：强制单轮（灰度期可开） */
  compatV1: boolean;
  /** S1：成功运行落 reflect_runs（桌面默认开）；关闭时只写审计，不产生可回放记录 */
  persistRuns: boolean;
  /** S1-B：每次 Reflect 前做派生记录 stale 校验（读路径兜底，规格 G06）；关闭 = 不校验、不标 stale */
  staleSweep: boolean;
  /**
   * S1-B2：把派生知识（观察/心理模型）注入 Reflect prompt（规格 §7.3 / §10.1）。
   * 默认关——关闭时 Reflect 行为与注入前逐字一致；开启仍需 input.include_derived 未显式置 false。
   */
  derivedInReflect: boolean;
  /**
   * S1-B2（参数页接入）：调用侧 include_derived 的服务端总闸，默认开。
   * 关掉后即使调用方没显式关、derived_in_reflect 也开着，仍不注入——参数页能一处关死观点层。
   */
  includeDerived: boolean;
}

export const DEFAULT_REFLECT_FLAGS: ReflectFlags = {
  enabled: true,
  roundsMax: 3,
  writeback: 'off',
  autoReview: false,
  compatV1: false,
  persistRuns: true,
  staleSweep: true,
  derivedInReflect: false,
  includeDerived: true,
};

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

/** 参数快照 cfg.reflect 的容错解析；未知字段忽略，越界钳制，绝不抛错阻断 Reflect。 */
export function resolveReflectFlags(cfg: ParamsSnapshot['cfg'] | Record<string, unknown> | null | undefined): ReflectFlags {
  const raw = cfg && typeof cfg === 'object'
    ? (cfg as Record<string, unknown>).reflect
    : undefined;
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const rounds = typeof r.rounds_max === 'number' && Number.isFinite(r.rounds_max)
    ? Math.round(r.rounds_max)
    : DEFAULT_REFLECT_FLAGS.roundsMax;
  const writeback = r.writeback === 'suggest' || r.writeback === 'persist' || r.writeback === 'off'
    ? r.writeback
    : DEFAULT_REFLECT_FLAGS.writeback;
  return {
    enabled: bool(r.enabled, DEFAULT_REFLECT_FLAGS.enabled),
    roundsMax: Math.min(3, Math.max(1, rounds)),
    writeback,
    autoReview: bool(r.auto_review, DEFAULT_REFLECT_FLAGS.autoReview),
    compatV1: bool(r.compat_v1, DEFAULT_REFLECT_FLAGS.compatV1),
    persistRuns: bool(r.persist_runs, DEFAULT_REFLECT_FLAGS.persistRuns),
    staleSweep: bool(r.stale_sweep, DEFAULT_REFLECT_FLAGS.staleSweep),
    derivedInReflect: bool(r.derived_in_reflect, DEFAULT_REFLECT_FLAGS.derivedInReflect),
    includeDerived: bool(r.include_derived, DEFAULT_REFLECT_FLAGS.includeDerived),
  };
}
