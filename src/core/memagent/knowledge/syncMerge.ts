// 三方合并（KB-MOUNT v1 §7.1 字段归属 + §7.2 冲突）。
// 关键纪律：
// 1) 正文只改 `<!-- memagent:begin -->…<!-- memagent:end -->` 区块，正文其余部分一律取外部（不整篇覆盖）；
// 2) 标题与 frontmatter 自定义键归外部：本地改了也不写，只进 suggestions（建议队列）；
// 3) tags 共享：外部标签原样保留，本地新增标签强制加 `local:` 前缀；
// 4) 三方合并做「行级 hunk 合并」：base→local 与 base→external 的改动区间不重叠才自动合，重叠加冲突。
//    重叠=冲突时**绝不择一**，调用方必须登记冲突并暂停该文档写回。
import {
  FIELD_OWNERSHIP, LOCAL_TAG_PREFIX, MEMAGENT_FM_PREFIX,
  SYNC_BLOCK_BEGIN, SYNC_BLOCK_END,
  type FieldMerge, type MergeResult, type SyncSuggestion,
} from './syncTypes.ts';

/** 极简 frontmatter 解析：只认 `key: value` 单行标量与逗号列表（不引入 YAML 依赖） */
export interface ParsedDoc {
  frontmatter: Map<string, string>;
  keys: string[];
  body: string;
  hasFrontmatter: boolean;
}

export function parseDoc(text: string): ParsedDoc {
  const norm = text.replace(/\r\n?/g, '\n');
  if (!norm.startsWith('---\n')) {
    return { frontmatter: new Map(), keys: [], body: norm, hasFrontmatter: false };
  }
  const end = norm.indexOf('\n---', 4);
  if (end < 0) {
    return { frontmatter: new Map(), keys: [], body: norm, hasFrontmatter: false };
  }
  const raw = norm.slice(4, end);
  const fm = new Map<string, string>();
  const keys: string[] = [];
  for (const line of raw.split('\n')) {
    const m = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line.trimEnd());
    if (!m) continue;
    const key = m[1]!;
    if (!fm.has(key)) keys.push(key);
    fm.set(key, m[2]!.trim());
  }
  const bodyStart = norm.indexOf('\n', end + 1);
  const body = bodyStart < 0 ? '' : norm.slice(bodyStart + 1);
  return { frontmatter: fm, keys, body, hasFrontmatter: true };
}

export function serializeDoc(doc: ParsedDoc): string {
  if (!doc.hasFrontmatter) return doc.body;
  const lines = doc.keys.map((k) => `${k}: ${doc.frontmatter.get(k) ?? ''}`);
  return `---\n${lines.join('\n')}\n---\n${doc.body}`;
}

/** tags 字符串 → 数组（`, ` 或 `,` 分隔，去空） */
export function splitTags(value: string | null | undefined): string[] {
  if (!value) return [];
  return value
    .replace(/^\[|\]$/g, '')
    .split(',')
    .map((t) => t.trim().replace(/^["']|["']$/g, ''))
    .filter((t) => t !== '');
}

/** 数组 → tags 字符串（保持顺序、去重） */
export function joinTags(tags: string[]): string {
  return Array.from(new Set(tags)).join(', ');
}

/** 共享 tags 合并：外部优先保留顺序；本地标签加 `local:` 前缀后补入（§7.1） */
export function mergeTags(base: string | null, local: string | null, external: string | null): {
  value: string;
  outcome: FieldMerge['outcome'];
  added: string[];
} {
  const extTags = splitTags(external);
  const localTags = splitTags(local);
  const baseTags = splitTags(base);
  const baseSet = new Set(baseTags);
  /** 本地相对 base 的新增标签才需要写回（未改动的老标签不重复加前缀） */
  const added = localTags
    .filter((t) => !baseSet.has(t))
    .map((t) => (t.startsWith(LOCAL_TAG_PREFIX) ? t : `${LOCAL_TAG_PREFIX}${t}`))
    .filter((t) => !extTags.includes(t));
  const value = joinTags([...extTags, ...added]);
  const same = joinTags(extTags) === joinTags(splitTags(local));
  return { value, outcome: same ? 'same' : 'merged', added };
}

/** 单行 diff hunk：`[start, end)` 区间内 base 被替换为 lines */
interface Hunk {
  start: number;
  end: number;
  lines: string[];
}

function hunksOf(base: string[], side: string[]): Hunk[] {
  let p = 0;
  while (p < base.length && p < side.length && base[p] === side[p]) p += 1;
  let s = 0;
  while (s < base.length - p && s < side.length - p && base[base.length - 1 - s] === side[side.length - 1 - s]) s += 1;
  if (p === base.length && p === side.length) return [];
  return [{ start: p, end: base.length - s, lines: side.slice(p, side.length - s) }];
}

function overlap(a: Hunk, b: Hunk): boolean {
  // 零长区间（纯插入）落在同一位置也算重叠：顺序不确定，宁可让人裁决
  if (a.start === a.end && b.start === b.end) return a.start === b.start;
  if (a.start === a.end) return b.start < a.start && a.start < b.end;
  if (b.start === b.end) return a.start < b.start && b.start < a.end;
  return a.start < b.end && b.start < a.end;
}

/**
 * 行级三方合并（diff3 的保守子集）。
 * 返回 null 表示改动区间重叠 → 冲突，调用方不得自行择一。
 */
export function merge3Lines(base: string, local: string, external: string): {
  ok: boolean;
  text?: string;
  reason?: 'overlap';
} {
  const b = base.replace(/\r\n?/g, '\n').split('\n');
  const l = local.replace(/\r\n?/g, '\n').split('\n');
  const e = external.replace(/\r\n?/g, '\n').split('\n');
  if (local === external) return { ok: true, text: local };
  if (local === base) return { ok: true, text: external };
  if (external === base) return { ok: true, text: local };

  const lh = hunksOf(b, l);
  const eh = hunksOf(b, e);
  const h1 = lh[0];
  const h2 = eh[0];
  if (!h1) return { ok: true, text: external };
  if (!h2) return { ok: true, text: local };
  if (overlap(h1, h2)) return { ok: false, reason: 'overlap' };
  const [first, second] = h1.start <= h2.start ? [h1, h2] : [h2, h1];
  const out = [
    ...b.slice(0, first.start),
    ...first.lines,
    ...b.slice(first.end, second.start),
    ...second.lines,
    ...b.slice(second.end),
  ];
  return { ok: true, text: out.join('\n') };
}

/** 提取标记块（含边界）；无块返回 null。只取第一个块，多块场景属异常，由调用方按冲突处理 */
export function extractBlock(text: string): string | null {
  const s = text.indexOf(SYNC_BLOCK_BEGIN);
  if (s < 0) return null;
  const e = text.indexOf(SYNC_BLOCK_END, s);
  if (e < 0) return null;
  return text.slice(s, e + SYNC_BLOCK_END.length);
}

/**
 * 正文合并：以外部正文为底，只把本地标记块替换进去（§7.1「正文外部所有，本地只写标记块」）。
 * 外部正文存在块 → 原位替换；不存在 → 追加到末尾。正文其它字节不动。
 */
export function mergeBody(baseBody: string, localBody: string, externalBody: string): {
  body: string;
  changed: boolean;
  conflict: boolean;
} {
  const localBlock = extractBlock(localBody);
  const extBlock = extractBlock(externalBody);
  if (localBlock === null) {
    // 本地没有块：正文完全取外部，无本地写回意图 → changed=false（外部变更由扫描侧入库，不走写回）
    return { body: externalBody, changed: false, conflict: false };
  }
  if (localBlock === extBlock) return { body: externalBody, changed: false, conflict: false };

  // 判「外部是否也改了同一块」只看块内容本身：块外的正文差异是外部自己的改动，必须保留，
  // 不能拿「去掉块后的整篇文本」比较（那会把外部改正文误判成改块 → 凭空造冲突）。
  const baseBlock = extractBlock(baseBody);
  if (extBlock !== baseBlock) {
    // 两边都改了标记块内容 → 冲突，不猜
    return { body: externalBody, changed: false, conflict: true };
  }
  if (extBlock !== null) {
    const s = externalBody.indexOf(SYNC_BLOCK_BEGIN);
    const e = externalBody.indexOf(SYNC_BLOCK_END) + SYNC_BLOCK_END.length;
    return {
      body: externalBody.slice(0, s) + localBlock + externalBody.slice(e),
      changed: true,
      conflict: false,
    };
  }
  const sep = externalBody.endsWith('\n') || externalBody === '' ? '' : '\n';
  return { body: `${externalBody}${sep}${localBlock}\n`, changed: true, conflict: false };
}

/**
 * 文档级三方合并（§7.2）：frontmatter 逐键归属 + 正文/标记块合并 + 三方行合并兜底。
 * conflict=true 时 text=null：调用方必须 openConflict，禁止择一写回。
 */
export function mergeDocument(args: {
  baseText: string;
  localText: string;
  externalText: string;
  /** 外部标题（外部所有；本地标题改动只进建议） */
  externalTitle?: string;
  localTitle?: string;
}): MergeResult {
  const base = parseDoc(args.baseText);
  const local = parseDoc(args.localText);
  const ext = parseDoc(args.externalText);
  const fields: FieldMerge[] = [];
  const suggestions: SyncSuggestion[] = [];

  // ① 标题：外部所有；本地改动进建议
  if (args.externalTitle !== undefined && args.localTitle !== undefined && args.externalTitle !== args.localTitle) {
    const owner = FIELD_OWNERSHIP.title!;
    fields.push({
      key: 'title', owner, base: null, local: args.localTitle, external: args.externalTitle, outcome: 'suggest',
    });
    suggestions.push({ key: 'title', value: args.localTitle, reason: 'title_locked' });
  }

  // ② frontmatter 逐键
  const fm = new Map(ext.frontmatter);
  const keys = [...ext.keys];
  const allKeys = new Set<string>([...base.keys, ...local.keys, ...ext.keys]);
  for (const key of allKeys) {
    const b = base.frontmatter.get(key) ?? null;
    const l = local.frontmatter.get(key) ?? null;
    const e = ext.frontmatter.get(key) ?? null;

    if (key.startsWith(MEMAGENT_FM_PREFIX)) {
      // 本地命名空间：本地为准（本地没值就不动）
      if (l !== null && l !== e) {
        fm.set(key, l);
        if (!keys.includes(key)) keys.push(key);
        fields.push({ key, owner: 'local', base: b, local: l, external: e, outcome: 'keep_local' });
      } else {
        fields.push({ key, owner: 'local', base: b, local: l, external: e, outcome: 'same' });
      }
      continue;
    }

    if (key === 'tags') {
      const merged = mergeTags(b, l, e);
      fm.set('tags', merged.value);
      if (!keys.includes('tags')) keys.push('tags');
      fields.push({ key, owner: 'shared', base: b, local: l, external: e, outcome: merged.outcome });
      continue;
    }

    // 外部所有键：外部改了 → 外部为准；只有本地改了 → 建议队列
    const localChanged = l !== b;
    const extChanged = e !== b;
    if (localChanged && extChanged && l !== e) {
      // 同一外部键双改 → 冲突（不静默择一）
      return {
        conflict: true,
        conflictKind: 'frontmatter',
        text: null,
        fields: [...fields, { key, owner: 'external', base: b, local: l, external: e, outcome: 'take_external' }],
        suggestions,
        changed: false,
      };
    }
    if (localChanged && !extChanged && l !== null) {
      fields.push({ key, owner: 'external', base: b, local: l, external: e, outcome: 'suggest' });
      suggestions.push({ key, value: l, reason: 'frontmatter_locked' });
      continue;
    }
    fields.push({
      key, owner: 'external', base: b, local: l, external: e, outcome: e === b ? 'same' : 'take_external',
    });
  }

  // ③ 正文：本地只贡献标记块，其余一律取外部 —— 这一步就是正文的三方合并结果。
  //    不额外对「合并后正文」再跑一次行级合并：那会把外部自己的正文改动误算成本地改动（实测会凭空造冲突）。
  const blockMerge = mergeBody(base.body, local.body, ext.body);
  if (blockMerge.conflict) {
    return { conflict: true, conflictKind: 'body', text: null, fields, suggestions, changed: false };
  }

  const text = serializeDoc({ frontmatter: fm, keys, body: blockMerge.body, hasFrontmatter: ext.hasFrontmatter });
  const changed = text !== args.externalText;
  return { conflict: false, conflictKind: null, text, fields, suggestions, changed };
}
