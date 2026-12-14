// P5 · 飞书对象 → 统一 document/chunk 映射（KB-MOUNT v1 §6.4 / §6.5）。
// §6.4：external_id=`<space_id>:<node_token>`（移动不改）、rev 取 obj_edit_time 与 revision_id 两者；
// §6.5：Docx blocks → Markdown（标题/段落/列表/代码/引用/表格），超 2 MiB 截断标 truncated。
import { sha256Hex, normalizeContent, splitByHeadings, type HeadingSection } from './obsidianParse.ts';
import { FEISHU_MAX_DOC_BYTES, FEISHU_MAX_TREE_DEPTH, feishuDocId, feishuExternalId, type FeishuNodeProjection } from './feishuTypes.ts';
import type { DocumentClass, KbDocument, Sensitivity } from './types.ts';

/** 解析器版本：与 obsidian 分离，便于将来只重跑飞书侧分块 */
export const FEISHU_PARSER_V = 'kb-feishu-v1';

/** §6.4 rev：两个信号拼起来，任一变化即视为变更 */
export function feishuRevOf(node: Pick<FeishuNodeProjection, 'obj_edit_time' | 'revision_id'>): string {
  return `${node.obj_edit_time ?? '-'}|${node.revision_id === null ? '-' : node.revision_id}`;
}

export function feishuContentHash(markdown: string): string {
  return sha256Hex(normalizeContent(markdown));
}

/** 飞书 block 的最小结构（只取用得到的字段；其余原样忽略，不报错） */
export interface FeishuBlock {
  block_id?: string;
  block_type?: number;
  children?: string[];
  text?: { elements?: FeishuElement[]; style?: unknown };
  heading1?: { elements?: FeishuElement[] };
  heading2?: { elements?: FeishuElement[] };
  heading3?: { elements?: FeishuElement[] };
  heading4?: { elements?: FeishuElement[] };
  heading5?: { elements?: FeishuElement[] };
  heading6?: { elements?: FeishuElement[] };
  bullet?: { elements?: FeishuElement[] };
  ordered?: { elements?: FeishuElement[] };
  code?: { elements?: FeishuElement[]; style?: { language?: number } };
  quote?: { elements?: FeishuElement[] };
  todo?: { elements?: FeishuElement[]; style?: { done?: boolean } };
  table?: { property?: { row_size?: number; column_size?: number }; cells?: string[] };
  table_cell?: Record<string, unknown>;
  image?: { token?: string };
  file?: { token?: string; name?: string };
  [key: string]: unknown;
}

export interface FeishuElement {
  text_run?: { content?: string };
  mention_doc?: { title?: string };
  link_preview?: { url?: string };
  [key: string]: unknown;
}

/** 取 block 内纯文本；未知元素跳过（文档要能读出来，不能因一个 mention 整篇失败） */
export function blockTextOf(container: { elements?: FeishuElement[] } | undefined): string {
  const els = container?.elements;
  if (!Array.isArray(els)) return '';
  let out = '';
  for (const el of els) {
    if (!el || typeof el !== 'object') continue;
    if (el.text_run && typeof el.text_run.content === 'string') out += el.text_run.content;
    else if (el.mention_doc && typeof el.mention_doc.title === 'string') out += el.mention_doc.title;
    else if (el.link_preview && typeof el.link_preview.url === 'string') out += el.link_preview.url;
  }
  return out;
}

export interface BlocksToMarkdownResult {
  markdown: string;
  /** 未支持的 block 类型计数（不静默吞，供 D6 抽检与边界说明） */
  unsupported: Record<string, number>;
  truncated: boolean;
}

const HEADING_TYPES: Record<number, { key: keyof FeishuBlock; level: number }> = {
  3: { key: 'heading1', level: 1 },
  4: { key: 'heading2', level: 2 },
  5: { key: 'heading3', level: 3 },
  6: { key: 'heading4', level: 4 },
  7: { key: 'heading5', level: 5 },
  8: { key: 'heading6', level: 6 },
};

/**
 * Docx blocks → Markdown（§6.5）。
 * 表格按 `table.cells` 的 block_id 去 cells 里找 table_cell 的文字，按 column_size 切行；
 * 找不到就降级成「表格（N×M）」占位，不伪造单元格内容。
 */
export function blocksToMarkdown(
  blocks: readonly FeishuBlock[],
  opts: { maxBytes?: number } = {},
): BlocksToMarkdownResult {
  const maxBytes = opts.maxBytes ?? FEISHU_MAX_DOC_BYTES;
  const byId = new Map<string, FeishuBlock>();
  for (const b of blocks) if (b.block_id) byId.set(b.block_id, b);
  const unsupported: Record<string, number> = {};
  const lines: string[] = [];
  let bytes = 0;
  let truncated = false;

  const push = (line: string): boolean => {
    const add = Buffer.byteLength(line, 'utf8') + 1;
    if (bytes + add > maxBytes) {
      truncated = true;
      return false;
    }
    lines.push(line);
    bytes += add;
    return true;
  };

  for (const block of blocks) {
    if (truncated) break;
    const type = block.block_type ?? 0;
    if (type === 1 || type === 2) {
      const text = blockTextOf(block.text);
      if (text.trim()) {
        if (!push('') || !push(text.trim())) break;
      }
      continue;
    }
    const heading = HEADING_TYPES[type];
    if (heading) {
      const text = blockTextOf(block[heading.key] as { elements?: FeishuElement[] } | undefined);
      if (text.trim()) {
        if (!push('') || !push(`${'#'.repeat(heading.level)} ${text.trim()}`)) break;
      }
      continue;
    }
    if (type === 9 || type === 10) {
      const text = blockTextOf((block.bullet ?? block.ordered) as { elements?: FeishuElement[] } | undefined);
      if (text.trim()) {
        const marker = type === 9 ? '-' : '1.';
        if (!push(`${marker} ${text.trim()}`)) break;
      }
      continue;
    }
    if (type === 11) {
      const text = blockTextOf(block.code);
      if (!push('```') || !push(text.replace(/\n+$/, '')) || !push('```')) break;
      continue;
    }
    if (type === 12) {
      const text = blockTextOf(block.quote);
      if (text.trim() && !push(`> ${text.trim()}`)) break;
      continue;
    }
    if (type === 13) {
      const text = blockTextOf(block.todo);
      const done = block.todo?.style?.done === true;
      if (text.trim() && !push(`- [${done ? 'x' : ' '}] ${text.trim()}`)) break;
      continue;
    }
    if (type === 18) {
      if (!push('---')) break;
      continue;
    }
    if (type === 23) {
      // 图片：只登记 token，落 cache 与下载在宿主层（§6.5）
      if (!push(`![image](feishu:${block.image?.token ?? 'unknown'})`)) break;
      continue;
    }
    if (type === 27) {
      const rows = block.table?.property?.row_size ?? 0;
      const cols = block.table?.property?.column_size ?? 0;
      const cellIds = block.table?.cells ?? [];
      const grid: string[][] = [];
      for (let r = 0; r < rows; r += 1) {
        const row: string[] = [];
        for (let c = 0; c < cols; c += 1) {
          const cellId = cellIds[r * cols + c];
          const cell = cellId ? byId.get(cellId) : undefined;
          const kids = cell?.children ?? [];
          const text = kids
            .map((kid) => blockTextOf((byId.get(kid)?.text ?? {}) as { elements?: FeishuElement[] }))
            .join(' ')
            .replace(/\|/g, '\\|')
            .trim();
          row.push(text);
        }
        grid.push(row);
      }
      if (grid.length === 0 || cols === 0) {
        const key = 'table:empty';
        unsupported[key] = (unsupported[key] ?? 0) + 1;
        continue;
      }
      if (!push('')) break;
      if (!push(`| ${grid[0].join(' | ')} |`)) break;
      if (!push(`| ${grid[0].map(() => '---').join(' | ')} |`)) break;
      for (const row of grid.slice(1)) {
        if (!push(`| ${row.join(' | ')} |`)) break;
      }
      continue;
    }
    if (type === 15 || type === 19 || type === 26 || type === 30 || type === 31) {
      // callout/file/sheet/quote_container/task：P5 不解析（§6.5 附件只登记）
      const key = `block_type_${type}`;
      unsupported[key] = (unsupported[key] ?? 0) + 1;
      continue;
    }
    const key = `block_type_${type}`;
    unsupported[key] = (unsupported[key] ?? 0) + 1;
  }

  const markdown = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return { markdown, unsupported, truncated };
}

export interface FeishuDocInput {
  sourceId: string;
  node: FeishuNodeProjection;
  docClass: DocumentClass;
  projectId: string;
  sensitivity: Sensitivity;
  categoryHint: string | null;
  now: number;
  truncated?: boolean;
}

/** 节点 → KbDocument（§6.4；status 由扫描层按 in_trash/权限覆盖） */
export function nodeToDocument(input: FeishuDocInput): KbDocument {
  const { node, sourceId, now } = input;
  const raw = node.markdown ?? '';
  const normalized = normalizeContent(raw);
  return {
    doc_id: feishuDocId(node.space_id, node.node_token),
    source_id: sourceId,
    external_id: feishuExternalId(node.space_id, node.node_token),
    path: node.path,
    title: node.title || node.node_token,
    class: input.docClass,
    project_id: input.projectId,
    category_hint: input.categoryHint,
    sensitivity: input.sensitivity,
    content_hash: feishuContentHash(raw),
    rev: feishuRevOf(node),
    size: Buffer.byteLength(normalized, 'utf8'),
    mtime_ms: node.obj_edit_time ? Date.parse(node.obj_edit_time) || now : now,
    status: 'active',
    missing_count: 0,
    first_seen_at: now,
    last_seen_at: now,
    deleted_at: null,
    purge_after: null,
    parser_v: FEISHU_PARSER_V,
  };
}

/** 复用 P1 splitter：飞书正文与 Obsidian 分块口径必须一致，否则跨源检索不可比 */
export function nodeToSections(node: FeishuNodeProjection): HeadingSection[] {
  return splitByHeadings(normalizeContent(node.markdown ?? ''), node.title || node.node_token);
}

/**
 * 增量判定（§6.4）：rev 与 hash 双命中才 skip。
 * 只判 rev 会在「obj_edit_time 刷了但正文没变」时白重扫；只判 hash 会漏掉元数据变更（标题/路径）。
 * markdown 为 null（本批只取元数据）时不许判未变——否则正文永不再取。
 */
export function nodeUnchanged(
  prev: Pick<KbDocument, 'rev' | 'content_hash'> | undefined,
  node: FeishuNodeProjection,
): boolean {
  if (!prev) return false;
  if (node.markdown === null) return false;
  return prev.rev === feishuRevOf(node) && prev.content_hash === feishuContentHash(node.markdown);
}

export interface TreeWalkResult {
  ordered: FeishuNodeProjection[];
  /** 超深被裁掉的节点数 */
  depthClipped: number;
  /** 重复访问（环）次数 */
  cycles: number;
}

/**
 * 树遍历（§6.3 深度上限 20、防环）。
 * 按 parent_node_token 建邻接；从无父（或父不在本批）的节点起 DFS。
 * 已访问过的节点再次出现即计一次环，不再下钻——避免脏数据把扫描挂死。
 */
export function walkFeishuTree(
  nodes: readonly FeishuNodeProjection[],
  maxDepth: number = FEISHU_MAX_TREE_DEPTH,
): TreeWalkResult {
  const byParent = new Map<string | null, FeishuNodeProjection[]>();
  const known = new Set(nodes.map((n) => n.node_token));
  for (const n of nodes) {
    const parent = n.parent_node_token && known.has(n.parent_node_token) ? n.parent_node_token : null;
    const list = byParent.get(parent) ?? [];
    list.push(n);
    byParent.set(parent, list);
  }
  const ordered: FeishuNodeProjection[] = [];
  const seen = new Set<string>();
  let depthClipped = 0;
  let cycles = 0;

  /** 超深时统计整棵子树规模：只数「被截的那一个」会把 998 个真实节点瞒成 1 */
  const subtreeTokens = (start: FeishuNodeProjection): Set<string> => {
    const local = new Set<string>();
    const stack: FeishuNodeProjection[] = [start];
    while (stack.length > 0) {
      const cur = stack.pop() as FeishuNodeProjection;
      if (local.has(cur.node_token)) continue;
      local.add(cur.node_token);
      for (const child of byParent.get(cur.node_token) ?? []) stack.push(child);
    }
    return local;
  };

  const visit = (node: FeishuNodeProjection, depth: number): void => {
    if (seen.has(node.node_token)) {
      cycles += 1;
      return;
    }
    if (depth > maxDepth) {
      // 记入 seen：被深度裁掉的节点是「已知但不再下钻」，不能被末尾的孤岛统计误判成环
      const subtree = subtreeTokens(node);
      depthClipped += subtree.size;
      for (const token of subtree) seen.add(token);
      return;
    }
    seen.add(node.node_token);
    ordered.push({ ...node, depth });
    for (const child of byParent.get(node.node_token) ?? []) visit(child, depth + 1);
  };

  for (const root of byParent.get(null) ?? []) visit(root, 0);
  // 父链成环的孤岛：整体不可达，也算环，不静默丢
  for (const n of nodes) if (!seen.has(n.node_token)) cycles += 1;
  return { ordered, depthClipped, cycles };
}
