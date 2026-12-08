// OPT-1：嫁接差异校验（影子模式）——回答「这条命中的目标，真的装得下新内容吗」。
//
// 背景：`coreWrite` 原先只看五维综合分 `score >= threshold` 就嫁接（memories.ts），
// 审计只留 score/threshold，没有任何「新内容有多少被目标覆盖」的度量。两条都在讲同一主题、
// 但一条是成功路径、一条是失败教训时，五维分同样可能很高——误并后目标的 grafted_from 持续膨胀，
// 而新记忆的独立信息不再出现在目标里。
//
// 本模块只做「度量 + 判定」，不改打分、不改阈值、不写库：
//   · 首次上线固定 `GRAFT_DELTA_MODE='shadow'`：只把 graft_delta 写进审计，行为与改造前逐字一致；
//   · 影子期用真实覆盖率分布校准后，才允许把常量改成 'enforce' 并启用 detach/weak。
//
// 度量口径（双向覆盖，min 才算重复）：
//   cov_new_in_target = 新内容 token 被目标覆盖的比例（标识符权重 3）
//   cov_target_in_new = 目标 token 被新内容覆盖的比例
//   containment       = min(两者) —— 单向覆盖高只说明「一方包含另一方」，不说明是同一件事
import type { Memory } from './types.ts';
import { LAYER_ORDER, type RefineLayer } from './layerRules.ts';
import { tokenize } from './vector.ts';
import { tokenCoverageWeighted } from './forgetting.ts';

/** graft_delta 审计结构版本；新增字段只加版本，不回头改历史行 */
export const GRAFT_DELTA_SCHEMA_V = 1;

export type GraftDeltaMode = 'shadow' | 'enforce';

/**
 * 首批只允许影子模式（2026-12-08 用户拍板：先看真实分布再定阈值）。
 * 改成 'enforce' 前必须用 `npm run audit:graft-delta` 的分布证据过评审，
 * 不能在没数据的情况下直接打开拦截。
 */
export const GRAFT_DELTA_MODE: GraftDeltaMode = 'shadow';

/** enforce 下的判定边界：containment < 0.35 判「不是同一件事」，0.35–0.55 判「弱重复」 */
export const GRAFT_DETACH_BELOW = 0.35;
export const GRAFT_WEAK_BELOW = 0.55;

/** 目标语料上限：L1–L6 全拼可能很长，截断只为控成本；截断事实必须写进审计 */
export const GRAFT_TARGET_MAX_CHARS = 8000;

export type GraftVerdict = 'ok' | 'weak' | 'detach';
export type GraftAction = 'graft' | 'graft_weak' | 'detach';

export interface GraftDelta {
  schema_v: typeof GRAFT_DELTA_SCHEMA_V;
  /** 计算时的模式：影子期一律 'shadow'，审计据此区分「只记录」与「真拦截」 */
  mode: GraftDeltaMode;
  cov_new_in_target: number;
  cov_target_in_new: number;
  containment: number;
  novelty: number;
  len_ratio: number;
  new_chars: number;
  target_chars: number;
  /** 目标语料是否被 GRAFT_TARGET_MAX_CHARS 截断（true 时覆盖率只代表截断后文本） */
  truncated: boolean;
  verdict: GraftVerdict;
}

const round3 = (v: number): number => Math.round(v * 1000) / 1000;

/**
 * 目标语料：默认 L1–L6 非空层按层级顺序拼接。
 * 传 `layer` 时只取**命中那一层**——查重本来就是「新 Lk vs 目标 Lk」的同类比较；
 * 若拿新 L1 去比目标的 L1+L2+…，目标天生更“丰富”，min 双向覆盖会把真重复也压到 0.5 左右，
 * 属于口径错误（2026-12-08 单测当场暴露：同文 L1 只得 0.517）。
 * 不拼 `content`（它就是最深层的副本，拼进去会让同一段文字出现两次，污染覆盖率）。
 */
export function graftTargetCorpus(
  target: Pick<Memory, 'content' | 'content_l1' | 'content_l2' | 'content_l3' | 'content_l4' | 'content_l5' | 'content_l6'>,
  maxChars: number = GRAFT_TARGET_MAX_CHARS,
  layer?: RefineLayer,
): { text: string; truncated: boolean } {
  const layerText = layer ? target[`content_${layer.toLowerCase()}` as 'content_l1'] : undefined;
  const parts: string[] = [];
  if (typeof layerText === 'string' && layerText.trim()) {
    parts.push(layerText.trim());
  } else {
    for (const id of LAYER_ORDER) {
      const key = `content_${id.toLowerCase()}` as 'content_l1';
      const v = target[key];
      if (typeof v === 'string' && v.trim()) parts.push(v.trim());
    }
  }
  const joined = parts.length > 0 ? parts.join('\n') : (target.content ?? '').trim();
  if (joined.length <= maxChars) return { text: joined, truncated: false };
  return { text: joined.slice(0, maxChars), truncated: true };
}

/** 覆盖率 → 判定。边界包含关系固定：<0.35 detach、[0.35,0.55) weak、≥0.55 ok。 */
export function graftVerdict(containment: number): GraftVerdict {
  if (!Number.isFinite(containment)) return 'detach';
  if (containment < GRAFT_DETACH_BELOW) return 'detach';
  if (containment < GRAFT_WEAK_BELOW) return 'weak';
  return 'ok';
}

/**
 * 计算一条候选嫁接的差异度量。纯函数、不写库；空文本一律覆盖率 0（不猜、不补）。
 */
export function computeGraftDelta(
  newText: string,
  target: Memory,
  opts: { maxTargetChars?: number; mode?: GraftDeltaMode; layer?: RefineLayer } = {},
): GraftDelta {
  const mode = opts.mode ?? GRAFT_DELTA_MODE;
  const { text: targetText, truncated } = graftTargetCorpus(
    target, opts.maxTargetChars ?? GRAFT_TARGET_MAX_CHARS, opts.layer,
  );
  const newClean = (newText ?? '').trim();
  const newTokens = new Set(tokenize(newClean));
  const targetTokens = new Set(tokenize(targetText));
  const covNewInTarget = newTokens.size === 0 ? 0 : tokenCoverageWeighted(newTokens, targetTokens);
  const covTargetInNew = targetTokens.size === 0 ? 0 : tokenCoverageWeighted(targetTokens, newTokens);
  const containment = round3(Math.min(covNewInTarget, covTargetInNew));
  const newChars = newClean.length;
  const targetChars = targetText.length;
  return {
    schema_v: GRAFT_DELTA_SCHEMA_V,
    mode,
    cov_new_in_target: round3(covNewInTarget),
    cov_target_in_new: round3(covTargetInNew),
    containment,
    novelty: round3(1 - containment),
    len_ratio: targetChars === 0 ? 0 : round3(newChars / targetChars),
    new_chars: newChars,
    target_chars: targetChars,
    truncated,
    verdict: graftVerdict(containment),
  };
}

/**
 * 度量 → 实际动作。影子模式**无条件返回 graft**，保证行为与改造前一致；
 * enforce 才按 verdict 分流。这个函数是 C 闸门（变异验证）的关键点：
 * 把 shadow 分支删掉，影子用例必须立刻红。
 */
export function graftActionFor(
  delta: Pick<GraftDelta, 'verdict'>,
  mode: GraftDeltaMode = GRAFT_DELTA_MODE,
): GraftAction {
  if (mode === 'shadow') return 'graft';
  if (delta.verdict === 'detach') return 'detach';
  if (delta.verdict === 'weak') return 'graft_weak';
  return 'graft';
}

/** 嫁接时目标 confidence 的增量：影子/正常 0.01，弱重复减半。 */
export function graftConfidenceStep(action: GraftAction): number {
  return action === 'graft_weak' ? 0.005 : 0.01;
}
