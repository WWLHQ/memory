// S0（2026-12-07）：Reflect 开关骨架；S4（2026-12-08）补灰度档位与 shadow 抽样。
//
// 只做「读取 + 钳制 + 默认兼容」，不新增参数页控件；参数页写入后下一次请求生效。
// 纪律：缺省必须保持现有行为（enabled=true、writeback=off、ring=full、shadow=0），显式非法值回默认而不是猜。
import type { ParamsSnapshot } from './paramsSnapshot.ts';

/** S4：灰度档位。off = 一律拒绝；canary = 只读（强制关写回/自动复盘）；full = 按其它开关执行 */
export type ReflectRing = 'off' | 'canary' | 'full';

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
  /** S4：灰度档位；canary 把写回与自动复盘压成只读，off 等于全局停用 */
  ring: ReflectRing;
  /** S4：上一次的档位（参数页「一键回退」读它；没有历史 = null） */
  ringPrev: ReflectRing | null;
  /** S4：后台 shadow 反思抽样百分比（0–100）；0 = 不抽样 */
  shadowSample: number;
  /** S5-H20：回答风格默认值（只改文风；显式请求可覆盖） */
  answerStyle: 'neutral' | 'concise' | 'detailed';
  /** S5-H14：是否把项目指令注入 prompt（只作约束、绝不作证据） */
  directives: boolean;
  /**
   * 2026-12-08（用户要求「人工审批太麻烦」）：反思成功后自动把结论落为派生知识（reflections 四表），
   * 不要求 approval_id。默认**开**；关掉则回到「必须先审批再写回」的旧路径。
   * 证据门槛、冲突门槛、审计与失败降级一条不改——自动只是省掉人工签名这一步。
   */
  autoPersist: boolean;
}

export const DEFAULT_REFLECT_FLAGS: ReflectFlags = {
  enabled: true,
  roundsMax: 3,
  writeback: 'off',
  autoReview: true,
  compatV1: false,
  persistRuns: true,
  staleSweep: true,
  derivedInReflect: false,
  includeDerived: true,
  ring: 'full',
  ringPrev: null,
  shadowSample: 0,
  answerStyle: 'neutral',
  directives: true,
  autoPersist: true,
};

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function ringOf(value: unknown): ReflectRing | null {
  return value === 'off' || value === 'canary' || value === 'full' ? value : null;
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
  const ring = ringOf(r.ring) ?? DEFAULT_REFLECT_FLAGS.ring;
  const shadowSample = typeof r.shadow_sample === 'number' && Number.isFinite(r.shadow_sample)
    ? Math.min(100, Math.max(0, r.shadow_sample))
    : DEFAULT_REFLECT_FLAGS.shadowSample;
  const answerStyle = r.answer_style === 'concise' || r.answer_style === 'detailed' || r.answer_style === 'neutral'
    ? r.answer_style
    : DEFAULT_REFLECT_FLAGS.answerStyle;
  return {
    // S4：ring=off 是总停用；ring=canary 只压写回与自动复盘，不改变只读综合能力
    enabled: bool(r.enabled, DEFAULT_REFLECT_FLAGS.enabled) && ring !== 'off',
    roundsMax: Math.min(3, Math.max(1, rounds)),
    writeback: ring === 'canary' ? 'off' : writeback,
    autoReview: ring === 'canary' ? false : bool(r.auto_review, DEFAULT_REFLECT_FLAGS.autoReview),
    compatV1: bool(r.compat_v1, DEFAULT_REFLECT_FLAGS.compatV1),
    persistRuns: bool(r.persist_runs, DEFAULT_REFLECT_FLAGS.persistRuns),
    staleSweep: bool(r.stale_sweep, DEFAULT_REFLECT_FLAGS.staleSweep),
    derivedInReflect: bool(r.derived_in_reflect, DEFAULT_REFLECT_FLAGS.derivedInReflect),
    includeDerived: bool(r.include_derived, DEFAULT_REFLECT_FLAGS.includeDerived),
    ring,
    ringPrev: ringOf(r.ring_prev),
    shadowSample,
    answerStyle,
    directives: bool(r.directives, DEFAULT_REFLECT_FLAGS.directives),
    autoPersist: bool(r.auto_persist, DEFAULT_REFLECT_FLAGS.autoPersist),
  };
}
