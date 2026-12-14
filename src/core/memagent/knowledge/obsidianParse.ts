// Obsidian 笔记解析（KB-MOUNT v1 §3.3.1/§3.3.2/§3.8）。
// 零新依赖：项目未装 YAML/Markdown 解析库，这里只覆盖 Obsidian 实战中真正出现的子集
// （标量、`- item` 数组、`[a, b]` 内联数组、布尔）。解析不了的写法记 frontmatter_error
// 并回退文件名，不阻塞整批（§3.6 第 3 条）——绝不猜结构。
// 纪律：本模块只读正文、不写任何文件。
import { createHash } from 'node:crypto';

/** 规范化正文：去 BOM、CRLF/CR→LF、行尾空白去重（§3.8 编码与换行；§3.3.1 content_hash 口径） */
export function normalizeContent(raw: string): string {
  let text = raw;
  // UTF-8 BOM
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  // 换行统一：先 CRLF 再孤立 CR，避免二次替换出 \r\r
  text = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  // 行尾空白去重（保留行首缩进：代码块与列表依赖缩进）
  text = text
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/, ''))
    .join('\n');
  return text;
}

/** 正文 hash：规范化后再算 SHA-256（§3.3.1） */
export function contentHash(normalized: string): string {
  return createHash('sha256').update(normalized, 'utf8').digest('hex');
}

/** 通用文本 hash（chunk.text_hash / item.item_hash 共用同一口径） */
export function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

/** frontmatter 标量值：字符串 / 字符串数组 / 布尔 */
export type FrontmatterValue = string | string[] | boolean;

export interface ParsedFrontmatter {
  data: Record<string, FrontmatterValue>;
  /** 去掉 frontmatter 之后的正文 */
  body: string;
  /** 命中无法解析的写法时为 true（记 frontmatter_error，不阻塞） */
  error: boolean;
}

/** 去掉包裹引号 */
function unquote(value: string): string {
  const v = value.trim();
  if (v.length >= 2) {
    const first = v[0];
    const last = v[v.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) return v.slice(1, -1);
  }
  return v;
}

/** 标量转换：true/false/null/数字保持字符串语义，数组另行处理 */
function toScalar(value: string): FrontmatterValue {
  const v = unquote(value);
  const lower = v.toLowerCase();
  if (lower === 'true') return true;
  if (lower === 'false') return false;
  return v;
}

/**
 * 解析 YAML frontmatter（首行 `---` 到下一个 `---`）。
 * 支持：`key: value`、`key:` + `- item` 行、`key: [a, b]`。
 * 不支持的嵌套/多行块 → error=true，该键丢弃；body 仍照常返回。
 */
export function parseFrontmatter(raw: string): ParsedFrontmatter {
  const lines = raw.split('\n');
  if (lines[0]?.trim() !== '---') return { data: {}, body: raw, error: false };

  let end = -1;
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i].trim() === '---') {
      end = i;
      break;
    }
  }
  // 未闭合：整篇当正文，不当 frontmatter（避免吞掉正文）
  if (end === -1) return { data: {}, body: raw, error: true };

  const data: Record<string, FrontmatterValue> = {};
  let error = false;
  let pendingListKey: string | null = null;

  for (let i = 1; i < end; i += 1) {
    const line = lines[i];
    if (line.trim() === '') continue;

    // 列表项：归属上一个 `key:` 空值
    const listMatch = /^\s*-\s+(.*)$/.exec(line);
    if (listMatch) {
      if (pendingListKey === null) {
        error = true;
        continue;
      }
      const prev = data[pendingListKey];
      const item = unquote(listMatch[1]);
      if (Array.isArray(prev)) prev.push(item);
      else data[pendingListKey] = [item];
      continue;
    }

    const kv = /^([A-Za-z0-9_.-]+)\s*:\s*(.*)$/.exec(line);
    if (!kv) {
      // 嵌套缩进、多文档分隔等本模块不支持的写法
      error = true;
      continue;
    }
    const key = kv[1].toLowerCase();
    const rest = kv[2].trim();

    if (rest === '') {
      // 可能是数组头，也可能是嵌套对象头；先记空串，列表项会就地转数组
      data[key] = '';
      pendingListKey = key;
      continue;
    }
    pendingListKey = null;

    // 内联数组 [a, b, c]
    if (rest.startsWith('[') && rest.endsWith(']')) {
      const inner = rest.slice(1, -1).trim();
      data[key] =
        inner === ''
          ? []
          : inner
              .split(',')
              .map((s) => unquote(s))
              .filter((s) => s !== '');
      continue;
    }

    data[key] = toScalar(rest);
  }

  return { data, body: lines.slice(end + 1).join('\n'), error };
}

/** 标题段（§3.3.2：H1–H3 建段，H4 以下并入最近 H3） */
export interface HeadingSection {
  level: 1 | 2 | 3;
  /** 标题文本（不含 # 号） */
  text: string;
  /** `H1 > H2 > H3` 路径；无标题文档用文件名（§3.3.2） */
  path: string;
  /** 该标题下的正文（到下一个平级或更高级标题为止），保留列表/表格/代码块 */
  body: string;
  /** 在规范化正文中的起始行号（0 起） */
  line: number;
  /** §3.5：跳过「参考资料/附录/更新日志/致谢」 */
  skipped: boolean;
}

/**
 * 拆条时要跳过的标题关键词（§3.5）。
 * 不加 `\b`：中文后接结尾/标点时不构成单词边界，`\b` 会让「附录」这类纯中文标题永远匹配不上。
 */
const SKIP_HEADING_RE = /^(参考资料|参考文献|附录|更新日志|更新记录|变更记录|致谢|鸣谢|changelog|appendix|references?|acknowledge?ments?)/i;

/** 判断标题是否需要跳过 */
export function isSkippedHeading(text: string): boolean {
  return SKIP_HEADING_RE.test(text.trim());
}

/**
 * 按标题切段。
 * 规则（§3.3.2/§3.8）：
 * - 只认行首 `#`/`##`/`###`；代码围栏内不识别标题；
 * - 多个 H1 时首个作文档标题，其余按 H2 处理（§3.8 重复标题）；
 * - H4 及更深不建段，其内容留在当前段的 body；
 * - 没有任何标题时整篇作一段，path 用 fallbackTitle（文件名）。
 */
export function splitByHeadings(normalizedBody: string, fallbackTitle: string): HeadingSection[] {
  const lines = normalizedBody.split('\n');
  const sections: HeadingSection[] = [];
  const stack: { level: 1 | 2 | 3; text: string }[] = [];

  let current: HeadingSection | null = null;
  let buffer: string[] = [];
  let inFence = false;
  let seenH1 = false;

  const buildPath = (level: 1 | 2 | 3, text: string): string => {
    // 截断到 level-1，再压入本级：保证 H1 > H2 > H3 恒定
    while (stack.length > 0 && stack[stack.length - 1].level >= level) stack.pop();
    stack.push({ level, text });
    return stack.map((s) => s.text).join(' > ');
  };

  const flush = (): void => {
    if (current === null) return;
    current.body = buffer.join('\n').trim();
    sections.push(current);
    buffer = [];
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];

    // 代码围栏：``` 或 ~~~ 三种以上，闭合需同种字符
    const fence = /^\s*(```+|~~~+)/.exec(line);
    if (fence) {
      inFence = !inFence;
      buffer.push(line);
      continue;
    }

    if (!inFence) {
      const heading = /^(#{1,6})\s+(.*)$/.exec(line);
      if (heading) {
        const rawLevel = heading[1].length;
        const text = heading[2].trim();
        if (rawLevel <= 3) {
          flush();
          let level = rawLevel as 1 | 2 | 3;
          // 多个 H1：首个为文档标题，其余降为 H2
          if (level === 1) {
            if (seenH1) level = 2;
            seenH1 = true;
          }
          const path = buildPath(level, text);
          current = {
            level,
            text,
            path,
            body: '',
            line: i,
            skipped: isSkippedHeading(text),
          };
          continue;
        }
        // H4 及更深：不建段，原样留在当前段
      }
    }

    buffer.push(line);
  }
  flush();

  const usable = sections.filter((s) => s.body !== '');
  if (usable.length === 0) {
    const body = normalizedBody.trim();
    if (body === '') return [];
    return [
      { level: 1, text: fallbackTitle, path: fallbackTitle, body, line: 0, skipped: false },
    ];
  }
  return sections;
}

/** 双链与嵌入（§2.1 link；§3.8 解析口径） */
export interface ExtractedLinks {
  wikilinks: string[];
  embeds: string[];
}

/** 去掉代码围栏后的行（解析 `#tag` / `[[link]]` 时只看非代码区，§3.8） */
function nonCodeLines(normalizedBody: string): string[] {
  const out: string[] = [];
  let inFence = false;
  for (const line of normalizedBody.split('\n')) {
    if (/^\s*(```+|~~~+)/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (!inFence) out.push(line);
  }
  return out;
}

/** 提取 `[[path|alias]]` 与 `![[embed]]` */
export function extractLinks(normalizedBody: string): ExtractedLinks {
  const wikilinks: string[] = [];
  const embeds: string[] = [];
  const re = /(!?)\[\[([^\]]+)\]\]/g;
  for (const line of nonCodeLines(normalizedBody)) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(line)) !== null) {
      const isEmbed = m[1] === '!';
      // `path|alias` 取 path；`path#heading` 只取文件部分
      const target = m[2].split('|')[0].split('#')[0].trim();
      if (target === '') continue;
      if (isEmbed) embeds.push(target);
      else wikilinks.push(target);
    }
  }
  return { wikilinks: [...new Set(wikilinks)], embeds: [...new Set(embeds)] };
}

/** 提取行内 `#tag`（排除代码块、排除 `# 标题`、排除 URL 片段） */
export function extractInlineTags(normalizedBody: string): string[] {
  const tags = new Set<string>();
  const re = /(^|\s)#([\p{L}\p{N}_/-]{1,64})/gu;
  for (const line of nonCodeLines(normalizedBody)) {
    if (/^#{1,6}\s/.test(line)) continue;
    let m: RegExpExecArray | null;
    while ((m = re.exec(line)) !== null) {
      const tag = m[2].replace(/\/+$/, '');
      // 纯数字不当标签（`#123` 多为 issue 号）
      if (/^\d+$/.test(tag)) continue;
      tags.add(tag.toLowerCase());
    }
  }
  return [...tags];
}

/** 文档标题：frontmatter.title > 首个 H1 > 文件名（去扩展名、去首尾空白，§3.3.1） */
export function resolveTitle(
  frontmatter: Record<string, FrontmatterValue>,
  sections: HeadingSection[],
  filePath: string,
): string {
  const fmTitle = frontmatter.title;
  if (typeof fmTitle === 'string' && fmTitle.trim() !== '') return fmTitle.trim();

  const h1 = sections.find((s) => s.level === 1 && s.text.trim() !== '');
  if (h1) return h1.text.trim();

  const base = filePath.split('/').pop() ?? filePath;
  return base.replace(/\.(md|markdown|txt)$/i, '').trim();
}
