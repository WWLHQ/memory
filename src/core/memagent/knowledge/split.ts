// 拆条与引文硬门（KB-MOUNT v1 §3.5）。
// 三条硬纪律：
// 1) 一个标题一条，上限 12 条/文档（按标题权重取前 12）；
// 2) 引句必须逐字命中该标题正文，否则 rejected:quote_miss —— 这是防幻觉的唯一硬判据；
// 3) 事故复盘六项至少 4 项才算完整，不足只产 1 条摘要并标 template_incomplete。
// 未接 LLM 时走规则式抽取（结论句来自原文，天然满足引文门），只是「结论」的质量有限，
// UI 必须显示「引擎未接入 · 仅落第一层」，不得宣称全链完成（§3.5 无 LLM 降级）。
import { sha256Hex } from './obsidianParse.ts';
import { isSkippedHeading } from './obsidianParse.ts';
import type { HeadingSection } from './obsidianParse.ts';
import type { DocumentClass, KbCategory } from './types.ts';
import { KB_MAX_ITEMS_PER_DOC } from './types.ts';

/** 字段字数上限（§3.5 字段约束） */
const MAX_CONCLUSION = 120;
const MAX_REASON = 200;
const MAX_CONDITION = 120;
const MAX_QUOTE = 200;
/** 事故模板判定门槛（§3.5） */
const POSTMORTEM_MIN_FIELDS = 4;

/** 引句规范化：折叠空白、去 `**`/`*`/`_`（§3.5 引句硬门） */
export function normalizeQuote(text: string): string {
  return text
    .replace(/\*\*/g, '')
    .replace(/[*_`]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 引句硬门：规范化后必须是该标题正文的子串。
 * 双向规范化后比对，因此原文里的加粗/斜体标记不影响命中，但**改写过的句子一定不命中**。
 */
export function quoteHitsSection(quote: string, sectionBody: string): boolean {
  const q = normalizeQuote(quote);
  if (q === '') return false;
  return normalizeQuote(sectionBody).includes(q);
}

/** 按句切分（拆条用，比 chunker 更细：破折号/分号也断） */
function sentencesOf(body: string): string[] {
  const out: string[] = [];
  let buf = '';
  for (const line of body.split('\n')) {
    const trimmed = line.trim();
    if (trimmed === '') {
      if (buf.trim() !== '') out.push(buf.trim());
      buf = '';
      continue;
    }
    // 代码围栏整行保留，不与前后句合并
    if (/^(```|~~~)/.test(trimmed)) {
      if (buf.trim() !== '') out.push(buf.trim());
      buf = '';
      out.push(trimmed);
      continue;
    }
    // 列表项自带断点
    if (/^([-*+]|\d+\.)\s/.test(trimmed) && buf.trim() !== '') {
      out.push(buf.trim());
      buf = '';
    }
    buf += (buf === '' ? '' : ' ') + trimmed;
  }
  if (buf.trim() !== '') out.push(buf.trim());
  return out;
}

/** 结论句关键词打分表（规则式抽取，可复现；不引入模型判断） */
const CONCLUSION_KEYWORDS: { re: RegExp; weight: number }[] = [
  { re: /(结论|结论是|综上|因此|所以)/, weight: 3 },
  { re: /(必须|应当|应该|不得|禁止|不要|只能|统一|一律)/, weight: 3 },
  { re: /(决定|选择|采用|改用|弃用|保留|实施)/, weight: 2 },
  { re: /(根因|原因|因为|由于)/, weight: 2 },
  { re: /(教训|注意|风险|坑)/, weight: 2 },
];

/** 条件句关键词（抽 applies_when） */
const CONDITION_RE = /(适用|适用于|前提|条件|仅当|当.*时|注意|限制|不适用)/;

/** 结论句打分：关键词加分 + 长度适中加分；分数高者优先，同分取靠前 */
function scoreSentence(sentence: string): number {
  if (sentence.length < 8) return -1;
  let score = 0;
  for (const kw of CONCLUSION_KEYWORDS) {
    if (kw.re.test(sentence)) score += kw.weight;
  }
  if (sentence.length >= 20 && sentence.length <= MAX_CONCLUSION) score += 2;
  // 纯标题/纯列表符号/代码行不做结论
  if (/^(```|~~~|---|\|)/.test(sentence)) score -= 5;
  return score;
}

/** 截断到上限，不切断在半个词上（中文按字符，英文尽量在空格处断） */
function clamp(text: string, max: number): string {
  const t = text.trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const lastSpace = cut.lastIndexOf(' ');
  // 英文场景优先在空格处断，但不要因此丢掉大半句
  if (lastSpace > max * 0.7) return cut.slice(0, lastSpace).trim();
  return cut.trim();
}

/** 事故复盘六项（§3.5：现象/影响/根因/处置/预防/证据） */
const POSTMORTEM_FIELDS: { name: string; re: RegExp }[] = [
  { name: '现象', re: /(现象|表象|症状|表现|看到了什么)/ },
  { name: '影响', re: /(影响|范围|损失|波及)/ },
  { name: '根因', re: /(根因|根本原因|root\s*cause|真因)/i },
  { name: '处置', re: /(处置|止血|处理|恢复|修复)/ },
  { name: '预防', re: /(预防|防复发|改进|避免再次)/ },
  { name: '证据', re: /(证据|日志|调用栈|截图|实测|复现步骤)/ },
];

/** 事故模板覆盖度：命中的项名列表 */
export function postmortemFieldsPresent(body: string): string[] {
  const present: string[] = [];
  for (const field of POSTMORTEM_FIELDS) {
    if (field.re.test(body)) present.push(field.name);
  }
  return present;
}

/** 标题权重（§3.5）：H1 3 分、H2 2 分、H3 1 分 + 关键词 +2 + 段落 ≥80 字 +1 */
export function headingWeight(section: HeadingSection): number {
  let score = section.level === 1 ? 3 : section.level === 2 ? 2 : 1;
  if (/(结论|决策|根因|教训|方案)/.test(section.text)) score += 2;
  if (section.body.length >= 80) score += 1;
  return score;
}

/** 拆条草案（尚未落库，未分配 item_id / chunk_id / mem_id） */
export interface SplitDraft {
  doc_id: string;
  section_path: string;
  section_level: 1 | 2 | 3;
  conclusion: string;
  reason: string;
  conditions: string;
  quote: string;
  category: KbCategory;
  confidence: number;
  item_hash: string;
  /** 通过硬门 = validated；事故模板不完整时会附加标记 */
  gate_status: 'validated';
  /** 模板不完整标记（§3.5） */
  flags: string[];
}

/** 被拒条目（保留原因，供异常队列与审计，不写 Memory） */
export interface RejectedDraft {
  doc_id: string;
  section_path: string;
  quote: string;
  reason: 'quote_miss' | 'empty_conclusion' | 'section_skipped';
}

export interface SplitInput {
  docId: string;
  docClass: DocumentClass;
  category: KbCategory;
  sections: HeadingSection[];
  /** 决策/复盘 0.7；摘要 0.5；缺省 0.6（§3.3.3 confidence） */
  confidence: number;
}

export interface SplitResult {
  items: SplitDraft[];
  rejected: RejectedDraft[];
}

/** item_hash（§2.3）：`sha256(规范化 conclusion | quote | evidence_ref)` */
export function itemHashOf(conclusion: string, quote: string, evidenceRef: string): string {
  return sha256Hex(`${normalizeQuote(conclusion)}|${normalizeQuote(quote)}|${evidenceRef}`);
}

/**
 * 单段 → item 草案。
 * 抽取顺序：结论句（关键词打分最高）→ 缘由（次高）→ 条件（命中条件关键词）→ 引句（结论句原文）。
 * 引句就是结论句原文，因此必然命中；`quote_miss` 只会在「外部传入引句」时触发（A7 用假引句验证）。
 */
function draftFromSection(input: SplitInput, section: HeadingSection): SplitDraft | null {
  const body = section.body.trim();
  if (body === '') return null;

  const sentences = sentencesOf(body).filter((s) => s.length >= 8);
  if (sentences.length === 0) return null;

  const scored = sentences
    .map((text, index) => ({ text, index, score: scoreSentence(text) }))
    .sort((a, b) => (b.score === a.score ? a.index - b.index : b.score - a.score));

  const top = scored[0];
  if (!top || top.score < 0) return null;

  const conclusion = clamp(top.text, MAX_CONCLUSION);
  // 引句取结论句原文；它来自原文，规范化后必然命中
  const quote = clamp(top.text, MAX_QUOTE);
  const second = scored.find((s) => s.index !== top.index && s.score > 0);
  const reason = second ? clamp(second.text, MAX_REASON) : '';

  const conditionSentence = sentences.find((s) => CONDITION_RE.test(s) && s !== top.text);
  const conditions = conditionSentence ? clamp(conditionSentence, MAX_CONDITION) : '';

  const flags: string[] = [];

  return {
    doc_id: input.docId,
    section_path: section.path,
    section_level: section.level,
    conclusion,
    reason,
    conditions,
    quote,
    category: input.category,
    confidence: input.confidence,
    item_hash: itemHashOf(conclusion, quote, section.path),
    gate_status: 'validated',
    flags,
  };
}

/**
 * 整篇拆条（§3.5）。
 * - manual / draft：0 条（手册只登记 + 分块向量，不产条目）；
 * - note：最多 1 条摘要（context）；
 * - spec / postmortem：按标题权重取前 12；
 * - 引句硬门：每条都复核 quote 是否命中段正文，不命中直接进 rejected。
 */
export function splitDocument(input: SplitInput): SplitResult {
  const items: SplitDraft[] = [];
  const rejected: RejectedDraft[] = [];

  if (input.docClass === 'manual' || input.docClass === 'draft') {
    return { items, rejected };
  }

  // §3.5：跳过参考资料/附录/更新日志/致谢；手工再判一次，防止调用方漏标
  const candidates = input.sections.filter(
    (s) => !s.skipped && !isSkippedHeading(s.text) && s.body.trim() !== '',
  );

  if (input.docClass === 'note') {
    // 过程记录：每篇最多 1 条摘要，取权重最高的段
    const best = candidates.slice().sort((a, b) => headingWeight(b) - headingWeight(a))[0];
    if (!best) return { items, rejected };
    const draft = draftFromSection(input, best);
    if (!draft) return { items, rejected };
    if (!quoteHitsSection(draft.quote, best.body)) {
      rejected.push({
        doc_id: input.docId,
        section_path: best.path,
        quote: draft.quote,
        reason: 'quote_miss',
      });
      return { items, rejected };
    }
    items.push(draft);
    return { items, rejected };
  }

  // 事故复盘：六项按**整篇正文**判定（六项常分散在不同 H2 下，按段判定会误伤）。
  // 不足 4 项 → 只产 1 条摘要并标 template_incomplete（§3.5）。
  if (input.docClass === 'postmortem') {
    const wholeBody = candidates.map((s) => s.body).join('\n');
    const present = postmortemFieldsPresent(wholeBody);
    if (present.length < POSTMORTEM_MIN_FIELDS) {
      const best = candidates.slice().sort((a, b) => headingWeight(b) - headingWeight(a))[0];
      if (!best) return { items, rejected };
      const draft = draftFromSection(input, best);
      if (!draft) return { items, rejected };
      if (!quoteHitsSection(draft.quote, best.body)) {
        rejected.push({
          doc_id: input.docId,
          section_path: best.path,
          quote: draft.quote,
          reason: 'quote_miss',
        });
        return { items, rejected };
      }
      draft.flags.push('template_incomplete');
      items.push(draft);
      return { items, rejected };
    }
  }

  // spec / postmortem：按权重降序，同分按出现顺序（sort 稳定）
  const ranked = candidates
    .map((section, index) => ({ section, index, weight: headingWeight(section) }))
    .sort((a, b) => (b.weight === a.weight ? a.index - b.index : b.weight - a.weight))
    .slice(0, KB_MAX_ITEMS_PER_DOC);

  for (const entry of ranked) {
    const draft = draftFromSection(input, entry.section);
    if (!draft) {
      rejected.push({
        doc_id: input.docId,
        section_path: entry.section.path,
        quote: '',
        reason: 'empty_conclusion',
      });
      continue;
    }
    // 引句硬门复核
    if (!quoteHitsSection(draft.quote, entry.section.body)) {
      rejected.push({
        doc_id: input.docId,
        section_path: entry.section.path,
        quote: draft.quote,
        reason: 'quote_miss',
      });
      continue;
    }
    items.push(draft);
  }

  return { items, rejected };
}

/**
 * 外部引句校验入口（测试与异常队列共用）。
 * 用途：给任何「不是由本模块从原文抽出」的引句做硬门判定，
 * A7 用 20 条假引句验证全部返回 false。
 */
export function validateQuote(quote: string, sectionBody: string): boolean {
  return quoteHitsSection(quote, sectionBody);
}
