// 文档分类白名单与类别映射（KB-MOUNT v1 §3.4 / §3.3.3 类别映射）。
// 判定顺序：frontmatter.kb_class 显式覆盖 > 草稿标记 > 路径/标题关键词 > 缺省「过程记录」。
// 纪律：不猜内容语义，只看路径与显式标记；判不出就落 note（最保守的「只出 1 条摘要」）。
import type { DocumentClass, KbCategory, Sensitivity } from './types.ts';
import type { FrontmatterValue } from './obsidianParse.ts';

/** 分类关键词表（§3.4），按判定优先级排列 */
const CLASS_RULES: { cls: DocumentClass; re: RegExp }[] = [
  {
    cls: 'draft',
    re: /(草稿|待定|未完成|draft|wip)/i,
  },
  {
    cls: 'spec',
    re: /(specs?\/|决策|决议|方案|架构|设计文档|adr|architecture|decision|rfc)/i,
  },
  {
    cls: 'postmortem',
    re: /(复盘|事故|故障|incident|postmortem|post-mortem|rca|根因分析)/i,
  },
  {
    cls: 'manual',
    re: /(手册|指南|说明书|参考|readme|manual|reference|guide|handbook|cheat-?sheet)/i,
  },
  {
    cls: 'note',
    re: /(日志|日报|周报|月报|会议|纪要|meeting|minutes|daily|weekly|journal|log)/i,
  },
];

/** 合法 class 集合，用于校验 frontmatter.kb_class */
const VALID_CLASSES: ReadonlySet<string> = new Set(['spec', 'postmortem', 'manual', 'note', 'draft']);

/** frontmatter 是否要求跳过（§3.4：kb:false 一律跳过；memagent:false 同义，§3.1 跳过表） */
export function isOptOut(fm: Record<string, FrontmatterValue>): boolean {
  return fm.kb === false || fm.memagent === false;
}

/** frontmatter 是否声明 private（§3.1 跳过表：sensitivity: private） */
export function isPrivate(fm: Record<string, FrontmatterValue>): boolean {
  if (typeof fm.sensitivity === 'string' && fm.sensitivity.trim().toLowerCase() === 'private') return true;
  if (fm.private === true) return true;
  return false;
}

/** 敏感级：显式 private 优先，否则 team（§3.3.1 缺省 team） */
export function sensitivityOf(fm: Record<string, FrontmatterValue>): Sensitivity {
  return isPrivate(fm) ? 'private' : 'team';
}

/** 分类判定输入 */
export interface ClassifyInput {
  /** 相对路径（统一 `/`） */
  path: string;
  /** 文档标题（frontmatter.title > 首个 H1 > 文件名） */
  title: string;
  frontmatter: Record<string, FrontmatterValue>;
}

/** 分类判定结果：class + 判定依据（供 UI 展示「为什么这么分类」，不静默） */
export interface ClassifyResult {
  class: DocumentClass;
  /** 判定依据：`frontmatter.kb_class` / `path-keyword` / `title-keyword` / `default` */
  basis: 'frontmatter.kb_class' | 'draft-flag' | 'path-keyword' | 'title-keyword' | 'default';
}

/**
 * 判定文档分类（§3.4）。
 * - `frontmatter.kb_class` 合法时直接覆盖路径判定；
 * - `draft: true` 视同草稿；
 * - 关键词同时出现在路径与标题时，路径优先（§3.8「路径优先」）。
 */
export function classifyDocument(input: ClassifyInput): ClassifyResult {
  const { path, title, frontmatter } = input;

  const explicit = frontmatter.kb_class;
  if (typeof explicit === 'string' && VALID_CLASSES.has(explicit.trim().toLowerCase())) {
    return { class: explicit.trim().toLowerCase() as DocumentClass, basis: 'frontmatter.kb_class' };
  }

  if (frontmatter.draft === true) return { class: 'draft', basis: 'draft-flag' };

  const lowerPath = path.toLowerCase();
  for (const rule of CLASS_RULES) {
    if (rule.re.test(path)) return { class: rule.cls, basis: 'path-keyword' };
  }
  // 路径只作小写补充匹配：Windows 大小写不敏感（§3.8）
  for (const rule of CLASS_RULES) {
    if (rule.re.test(lowerPath)) return { class: rule.cls, basis: 'path-keyword' };
  }
  for (const rule of CLASS_RULES) {
    if (rule.re.test(title)) return { class: rule.cls, basis: 'title-keyword' };
  }

  return { class: 'note', basis: 'default' };
}

/** frontmatter.type / class → 记忆类别（§3.3.3 类别映射表） */
const CATEGORY_MAP: { re: RegExp; category: KbCategory }[] = [
  { re: /^(decision|adr|architecture|决策|架构)$/i, category: 'decision' },
  { re: /^(incident|postmortem|post-mortem|复盘|事故)$/i, category: 'pitfall' },
  { re: /^(fact|reference|manual|事实|参考|手册)$/i, category: 'fact' },
  { re: /^(insight|lesson|洞察|教训)$/i, category: 'insight' },
  { re: /^(preference|convention|偏好|约定)$/i, category: 'preference' },
];

/** class 缺省类别（frontmatter.type 缺失时按分类兜底） */
const CLASS_DEFAULT_CATEGORY: Record<DocumentClass, KbCategory> = {
  spec: 'decision',
  postmortem: 'pitfall',
  manual: 'fact',
  note: 'context',
  draft: 'context',
};

/**
 * 映射记忆类别（§3.3.3）：`frontmatter.type` 优先，其次按 class 兜底，最后 `context`。
 */
export function mapCategory(
  frontmatter: Record<string, FrontmatterValue>,
  cls: DocumentClass,
): KbCategory {
  const raw = frontmatter.type;
  const typeValue = typeof raw === 'string' ? raw.trim() : '';
  if (typeValue !== '') {
    for (const entry of CATEGORY_MAP) {
      if (entry.re.test(typeValue)) return entry.category;
    }
  }
  return CLASS_DEFAULT_CATEGORY[cls] ?? 'context';
}

/**
 * 项目归属（§3.3.1）：`frontmatter.project` > 顶层目录 > 缺省 `inbox`。
 * 顶层目录只有一层时视为项目名；文件在 vault 根则落 inbox。
 */
export function resolveProjectId(
  frontmatter: Record<string, FrontmatterValue>,
  path: string,
): string {
  const raw = frontmatter.project;
  if (typeof raw === 'string' && raw.trim() !== '') return raw.trim().toLowerCase();

  const segments = path.split('/').filter((s) => s !== '');
  if (segments.length >= 2) return segments[0].toLowerCase();
  return 'inbox';
}

/** 该 class 是否产出记忆条目（§3.4：手册只登记 + 分块向量，不产条目） */
export function producesItems(cls: DocumentClass): boolean {
  return cls === 'spec' || cls === 'postmortem' || cls === 'note';
}

/** 该 class 是否走六项模板（§3.4：事故复盘全链 + 六项模板） */
export function usesPostmortemTemplate(cls: DocumentClass): boolean {
  return cls === 'postmortem';
}
