// 标题感知分块（KB-MOUNT v1 §3.3.2 / §4.2）。
// 硬参数：256 tokens、重叠 64；与 bge-m3-int8 `maxLength=256` 对齐，避免「600 块被截到 256」的静默丢尾。
// 规则：按标题切；超长按句滑窗；代码块不切（整块保留，即使超过 256，也不在半截代码里断开）；
// 模型未就绪时 token 用估算并在 `token_count_src='estimate'` 标记（§4.2）。
import { sha256Hex } from './obsidianParse.ts';
import { KB_CHUNKER_V, KB_CHUNK_OVERLAP, KB_CHUNK_TOKENS } from './types.ts';
import type { HeadingSection } from './obsidianParse.ts';

/**
 * 估算 token 数（模型未就绪时的口径，§3.3.2）：
 * 中日韩字符按 chars/1.8，其余字符按 chars/4。这是保守估算，宁大不小。
 */
export function estimateTokens(text: string): number {
  let cjk = 0;
  let other = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    // CJK 统一表意文字 + 扩展 A + 兼容 + 假名 + 韩文
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0x3040 && code <= 0x30ff) ||
      (code >= 0xac00 && code <= 0xd7af)
    ) {
      cjk += 1;
    } else {
      other += 1;
    }
  }
  return Math.max(1, Math.ceil(cjk / 1.8 + other / 4));
}

/** 分块草案（写入 chunks.jsonl 前的最小单元，§3.3.2） */
export interface ChunkDraft {
  ordinal: number;
  heading_path: string;
  heading_level: 1 | 2 | 3;
  text: string;
  text_hash: string;
  token_count: number;
  /** token 来源：estimate = 未接模型（§4.2）；tokenizer = bge-m3 tokenizer 实测 */
  token_count_src: 'estimate' | 'tokenizer';
  chunker_v: string;
}

/** 正文单元：普通段落或代码块 */
interface Unit {
  text: string;
  isCode: boolean;
}

/** 代码围栏起始/结束行判定 */
function isFenceLine(line: string): boolean {
  return /^\s*(```+|~~~+)/.test(line);
}

/** 把一段正文拆成「代码块整块 + 普通段落」两类单元（代码块内部不再拆） */
function toUnits(body: string): Unit[] {
  const lines = body.split('\n');
  const units: Unit[] = [];
  let buf: string[] = [];
  let inCode = false;

  const flushPlain = (): void => {
    if (buf.length === 0) return;
    const text = buf.join('\n').trim();
    if (text !== '') units.push({ text, isCode: false });
    buf = [];
  };

  for (const line of lines) {
    if (isFenceLine(line)) {
      if (inCode) {
        buf.push(line);
        const text = buf.join('\n').trim();
        if (text !== '') units.push({ text, isCode: true });
        buf = [];
        inCode = false;
      } else {
        flushPlain();
        buf.push(line);
        inCode = true;
      }
      continue;
    }
    buf.push(line);
  }
  if (buf.length > 0) {
    const text = buf.join('\n').trim();
    if (text !== '') units.push({ text, isCode: inCode });
  }
  return units;
}

/**
 * 按句切分普通文本（§4.2「超长按句切」）。
 * 只在句末标点与空行处断，不在句中断；切不出句子时退化为整段。
 */
function splitSentences(text: string): string[] {
  const out: string[] = [];
  let buf = '';
  const isSentenceEnd = (ch: string): boolean => {
    return '。！？；!?;'.includes(ch);
  };

  const flush = (): void => {
    const s = buf.trim();
    if (s !== '') out.push(s);
    buf = '';
  };

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    buf += ch;
    if (isSentenceEnd(ch)) {
      // 句末标点后紧跟引号/括号时一并收进本句
      while (i + 1 < text.length && '”’）」』】)]'.includes(text[i + 1])) {
        i += 1;
        buf += text[i];
      }
      flush();
      continue;
    }
    // 段落空行也当断点
    if (ch === '\n' && text.slice(i).startsWith('\n\n')) {
      flush();
    }
  }
  flush();
  return out.length > 0 ? out : [text];
}

/**
 * 组装一块：拼接 pieces，估算 token。
 * 超长普通块的回退：按句继续塞，塞不下就开新块。
 */
function packPieces(
  pieces: string[],
  heading_path: string,
  heading_level: 1 | 2 | 3,
  startOrdinal: number,
): ChunkDraft[] {
  const drafts: ChunkDraft[] = [];
  let ordinal = startOrdinal;
  let current: string[] = [];
  let currentTokens = 0;

  const emit = (): void => {
    if (current.length === 0) return;
    const text = current.join('\n').trim();
    if (text === '') {
      current = [];
      currentTokens = 0;
      return;
    }
    drafts.push({
      ordinal: ordinal++,
      heading_path,
      heading_level,
      text,
      text_hash: sha256Hex(text),
      token_count: estimateTokens(text),
      token_count_src: 'estimate',
      chunker_v: KB_CHUNKER_V,
    });
    current = [];
    currentTokens = 0;
  };

  for (const piece of pieces) {
    const pieceTokens = estimateTokens(piece);
    if (currentTokens > 0 && currentTokens + pieceTokens > KB_CHUNK_TOKENS) {
      // 先落当前块，再用「上一块末尾片段」做重叠（重叠按 token 回退，取整句）
      const overlap: string[] = [];
      let overlapTokens = 0;
      for (let i = current.length - 1; i >= 0; i -= 1) {
        const t = estimateTokens(current[i]);
        if (overlapTokens + t > KB_CHUNK_OVERLAP) break;
        overlap.unshift(current[i]);
        overlapTokens += t;
      }
      emit();
      current = [...overlap];
      currentTokens = overlap.reduce((sum, s) => sum + estimateTokens(s), 0);
    }
    current.push(piece);
    currentTokens += pieceTokens;
  }
  emit();
  return drafts;
}

/**
 * 一个标题段 → 0..N 个分块。
 * - 段内先分「代码块 / 普通段落」单元；
 * - 普通段落按句切，代码块整块；
 * - 整段不超 256 → 单块（最常见路径，避免无意义碎片）。
 */
export function chunkSection(section: HeadingSection, startOrdinal = 0): ChunkDraft[] {
  const body = section.body.trim();
  if (body === '') return [];

  if (estimateTokens(body) <= KB_CHUNK_TOKENS) {
    return [
      {
        ordinal: startOrdinal,
        heading_path: section.path,
        heading_level: section.level,
        text: body,
        text_hash: sha256Hex(body),
        token_count: estimateTokens(body),
        token_count_src: 'estimate',
        chunker_v: KB_CHUNKER_V,
      },
    ];
  }

  const units = toUnits(body);
  const pieces: string[] = [];
  for (const unit of units) {
    if (unit.isCode) {
      // 代码块不切：整块入列
      pieces.push(unit.text);
      continue;
    }
    pieces.push(...splitSentences(unit.text));
  }
  return packPieces(pieces, section.path, section.level, startOrdinal);
}

/** 整篇文档 → 全部 chunk（ordinal 全篇连续递增，§3.3.2） */
export function chunkDocument(sections: HeadingSection[]): ChunkDraft[] {
  const out: ChunkDraft[] = [];
  let ordinal = 0;
  for (const section of sections) {
    if (section.body.trim() === '') continue;
    const drafts = chunkSection(section, ordinal);
    out.push(...drafts);
    ordinal += drafts.length;
  }
  return out;
}

/**
 * chunk_id（§2.3）：`sha256(doc_id | heading_path | ordinal | text_hash)` 取前 32 位。
 * 注意 ordinal 参与哈希：同文档内插入新块会让后续块 id 变化，这是「结构变更必须重嵌」的有意取舍。
 */
export function chunkIdOf(
  docId: string,
  headingPath: string,
  ordinal: number,
  textHash: string,
): string {
  return sha256Hex(`${docId}|${headingPath}|${ordinal}|${textHash}`).slice(0, 32);
}
