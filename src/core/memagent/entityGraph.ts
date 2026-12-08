// S5-H12（2026-12-08）：实体/标签图 —— 从 L1–L6 抽实体、写 `memory_links`、供 1 跳图扩展。
//
// 边界：
//  - 抽取是**确定性词法规则**（标签 + L6 关键词 + 蒸馏层里的拉丁词/中文二元组），不调模型、不猜语义；
//  - `memory_links` 是「记忆 ↔ 实体」的倒排表（同一行由 (mem_id, entity) 唯一），图扩展按共享实体做 1 跳；
//  - 独立开关在参数快照 `cfg.graph_expand`（默认关），关闭时召回逐字回到未接入前的行为。
import type { Memory } from './types.ts';

export const MEMORY_ENTITY_MAX = 12;

/** 高频但无区分度的词（中文二元组/英文词），避免全库都被同一条边连起来。 */
const STOP = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'have', 'has', 'not', 'are', 'was', 'were',
  'you', 'your', 'our', 'its', 'can', 'will', 'all', 'any', 'but', 'use', 'using', 'into', 'than',
  '一个', '这个', '那个', '我们', '他们', '可以', '需要', '已经', '就是', '不是', '没有', '以及',
  '因为', '所以', '如果', '但是', '并且', '然后', '现在', '目前', '通过', '进行', '实现', '问题',
]);

function norm(value: string): string {
  return value.trim().toLowerCase();
}

function pushToken(out: Set<string>, raw: unknown): void {
  if (typeof raw !== 'string') return;
  const t = norm(raw);
  if (t.length < 2 || t.length > 40 || STOP.has(t)) return;
  out.add(t);
}

/** 从 L6 投影 JSON 里取 keywords（解析失败静默跳过；旧行无 L6 也正常）。 */
function l6Keywords(contentL6: string | undefined): string[] {
  if (!contentL6) return [];
  try {
    const parsed: unknown = JSON.parse(contentL6);
    if (!parsed || typeof parsed !== 'object') return [];
    const keywords = (parsed as { keywords?: unknown }).keywords;
    return Array.isArray(keywords) ? keywords.filter((k): k is string => typeof k === 'string') : [];
  } catch {
    return [];
  }
}

/** 中文二元组：只从蒸馏层（L4/L5）取，量小、噪声低；滑窗覆盖连续中文片段。 */
function cjkBigrams(text: string | undefined, out: Set<string>): void {
  if (!text) return;
  const segments = text.match(/[\u4e00-\u9fa5]{2,}/g) ?? [];
  for (const seg of segments) {
    for (let i = 0; i + 2 <= seg.length; i += 1) pushToken(out, seg.slice(i, i + 2));
  }
}

/**
 * 抽取一条记忆的实体键（≤12 条，全部小写）。
 * 顺序：显式标签 → L6 关键词 → 拉丁词 → 蒸馏层中文二元组；去重后截断，保证同一条记忆的键稳定。
 */
export function extractEntities(m: Pick<Memory, 'tags' | 'content' | 'content_l4' | 'content_l5' | 'content_l6'>): string[] {
  const out = new Set<string>();
  for (const tag of m.tags ?? []) pushToken(out, tag);
  for (const keyword of l6Keywords(m.content_l6)) {
    if (out.size >= MEMORY_ENTITY_MAX) break;
    pushToken(out, keyword);
  }
  // 拉丁词（含连字符/下划线标识符）；CJK 不在这里切，避免正文长句把实体表撑爆
  for (const word of String(m.content ?? '').match(/[A-Za-z][A-Za-z0-9_-]{2,39}/g) ?? []) {
    if (out.size >= MEMORY_ENTITY_MAX) break;
    pushToken(out, word);
  }
  cjkBigrams(m.content_l4, out);
  cjkBigrams(m.content_l5, out);
  return [...out].slice(0, MEMORY_ENTITY_MAX);
}

export interface MemoryNeighbor {
  mem_id: string;
  /** 共享实体（多个时取权重最高的那个作为代表，仅作溯源） */
  via: string;
  /** 共享实体个数 */
  shared: number;
}

export interface MemoryLinkStore {
  /** 1 跳邻居：与给定记忆共享实体、同项目、且不在给定集合内；按共享数降序 */
  neighbors(project_id: string, memIds: readonly string[], limit: number): Promise<MemoryNeighbor[]>;
}

/** 召回结果里的图扩展事实（审计与结果同源；未扩展时不出现该字段）。 */
export interface GraphExpansionInfo {
  /** 本次补入的邻居条数 */
  expanded: number;
  /** 补入的 mem_id（按追加顺序） */
  ids: string[];
  /** 每条边经由的代表实体（与 ids 一一对应） */
  via: string[];
}

