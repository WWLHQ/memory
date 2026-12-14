// 出站预览（KB-MOUNT v1 §5.3 plan(items)）：只读，不落盘、不写任何外部系统。
// C3 判据：preview 后源文件 mtime 不变 —— 本模块只有纯函数 + 内存 diff，不碰 fs。
// P3 范围（§5.5）：Obsidian 写回只做 POC —— 仅 `<!-- memagent:begin -->` 标记块，不整篇覆盖。
import type { EgressTarget } from './egressPolicy.ts';

/** 计划中的单条 diff（§5.3：diff、目标路径、预计字节） */
export interface EgressDiff {
  id: string;
  origin: string;
  target_path: string;
  /** 标记块正文（含边界标记），预览时原样展示 */
  block: string;
  bytes: number;
}

export interface EgressPlan {
  plan_id: string;
  target: EgressTarget;
  mode: 'preview' | 'confirm';
  diffs: EgressDiff[];
  /** 预计写入总字节（§5.3） */
  estimated_bytes: number;
  created_at: number;
}

/** 标记块边界（§5.5：只追加标记块，不覆盖原文） */
export const MEMAGENT_BEGIN = '<!-- memagent:begin -->';
export const MEMAGENT_END = '<!-- memagent:end -->';

/** 构造单条标记块：origin 与 job_id 随块写入，便于反查（§5.4） */
export function buildBlock(text: string, origin: string, jobId: string): string {
  const safeText = text.replace(/\r\n?/g, '\n').trim();
  return [
    MEMAGENT_BEGIN,
    `<!-- origin=${origin} job_id=${jobId} -->`,
    safeText,
    MEMAGENT_END,
  ].join('\n');
}

/**
 * 生成预览计划（纯函数，零 IO）。
 * 调用方应先逐条过 screenCandidate；被拦的条目不进 diffs（由 egress 主编排写 blocked 审计）。
 */
export function buildPlan(args: {
  planId: string;
  target: EgressTarget;
  mode: 'preview' | 'confirm';
  now: number;
  /** 目标路径解析：由上层按 target 提供（Obsidian 为 vault 内相对路径） */
  pathOf: (id: string) => string;
  /** 已过闸的条目（text 为脱敏后正文） */
  accepted: Array<{ id: string; text: string; origin: string }>;
  /** job_id 预览阶段尚未生成时可用 planId 占位，apply 时重算真块 */
  jobId?: string;
}): EgressPlan {
  const jobId = args.jobId ?? args.planId;
  const diffs = args.accepted.map((it) => {
    const block = buildBlock(it.text, it.origin, jobId);
    return {
      id: it.id,
      origin: it.origin,
      target_path: args.pathOf(it.id),
      block,
      bytes: Buffer.byteLength(block, 'utf8'),
    };
  });
  return {
    plan_id: args.planId,
    target: args.target,
    mode: args.mode,
    diffs,
    estimated_bytes: diffs.reduce((sum, d) => sum + d.bytes, 0),
    created_at: args.now,
  };
}

/** 把标记块追加到原文末尾（apply 用；不覆盖原文）。已存在同一 job_id 的块则幂等跳过。 */
export function appendBlockToNote(note: string, block: string, jobId: string): { text: string; changed: boolean } {
  if (note.includes(`job_id=${jobId} -->`)) return { text: note, changed: false };
  const sep = note.endsWith('\n') || note === '' ? '' : '\n';
  return { text: `${note}${sep}${block}\n`, changed: true };
}
