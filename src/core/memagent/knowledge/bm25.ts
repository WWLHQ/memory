// KB-MOUNT v1 P2（§4.5 混合检索 · BM25 路）。
// 纯内存倒排：不引依赖、不改 Memory 主表、不落盘（可随时用 kb_chunk 重建）。
//
// 分词口径（中文为主的知识库）：
//   - 拉丁/数字：按 `[a-z0-9_]+` 小写取词；
//   - CJK：整串取 bigram（1 字也保留单字），中文无空格，bigram 是最小可用的检索单元；
//   - 其余符号丢弃。

/** 单条待索引文档（chunk 粒度） */
export interface Bm25Doc {
  id: string;
  text: string;
  /** 标题路径：命中标题的分块在融合时加权（§4.5「标题命中」通道） */
  heading_path?: string;
}

export interface Bm25Index {
  /** 文档总数 */
  n: number;
  /** 平均文档长度（token 数） */
  avgdl: number;
  /** term → 含该词的文档数 */
  df: Map<string, number>;
  /** term → (docId → tf) */
  postings: Map<string, Map<string, number>>;
  /** docId → 文档长度 */
  dl: Map<string, number>;
}

export interface Bm25Hit {
  id: string;
  score: number;
}

/** BM25 自由参数（沿用常见默认值，不引入调参需求） */
const K1 = 1.2;
const B = 0.75;

function isCjk(code: number): boolean {
  return (
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0x3400 && code <= 0x4dbf) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0x3040 && code <= 0x30ff) ||
    (code >= 0xac00 && code <= 0xd7af)
  );
}

/**
 * 检索用分词：CJK 走 bigram，其余走词。
 * 注意与 `chunker.estimateTokens` 的口径不同——那是 token 预算估算，这是检索切分，不得混用。
 */
export function tokenizeForBm25(text: string): string[] {
  const out: string[] = [];
  let latin = '';
  let cjkRun = '';

  const flushLatin = (): void => {
    if (latin.length > 0) out.push(latin.toLowerCase());
    latin = '';
  };
  const flushCjk = (): void => {
    if (cjkRun.length === 0) return;
    if (cjkRun.length === 1) {
      out.push(cjkRun);
    } else {
      for (let i = 0; i + 1 < cjkRun.length; i += 1) out.push(cjkRun.slice(i, i + 2));
    }
    cjkRun = '';
  };

  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (isCjk(code)) {
      flushLatin();
      cjkRun += ch;
      continue;
    }
    if (/[0-9a-zA-Z_]/.test(ch)) {
      flushCjk();
      latin += ch;
      continue;
    }
    flushLatin();
    flushCjk();
  }
  flushLatin();
  flushCjk();
  return out;
}

/** 建倒排索引。空文档集合返回可用空索引（n=0）。 */
export function buildBm25Index(docs: Bm25Doc[]): Bm25Index {
  const df = new Map<string, number>();
  const postings = new Map<string, Map<string, number>>();
  const dl = new Map<string, number>();
  let totalLen = 0;

  for (const doc of docs) {
    const tokens = tokenizeForBm25(doc.text);
    dl.set(doc.id, tokens.length);
    totalLen += tokens.length;
    const tf = new Map<string, number>();
    for (const t of tokens) tf.set(t, (tf.get(t) ?? 0) + 1);
    for (const [term, count] of tf) {
      df.set(term, (df.get(term) ?? 0) + 1);
      let list = postings.get(term);
      if (!list) {
        list = new Map<string, number>();
        postings.set(term, list);
      }
      list.set(doc.id, count);
    }
  }

  return {
    n: docs.length,
    avgdl: docs.length === 0 ? 0 : totalLen / docs.length,
    df,
    postings,
    dl,
  };
}

/**
 * BM25 查询：返回按分数降序的前 topN 条（只返回分数 > 0 的）。
 * idf 用 `ln(1 + (N - df + 0.5)/(df + 0.5))`，恒正，避免高频词负分把结果挤掉。
 */
export function searchBm25(index: Bm25Index, query: string, topN: number): Bm25Hit[] {
  if (index.n === 0 || topN <= 0) return [];
  const terms = tokenizeForBm25(query);
  if (terms.length === 0) return [];

  const scores = new Map<string, number>();
  const avgdl = index.avgdl > 0 ? index.avgdl : 1;

  for (const term of terms) {
    const list = index.postings.get(term);
    if (!list) continue;
    const df = index.df.get(term) ?? 0;
    const idf = Math.log(1 + (index.n - df + 0.5) / (df + 0.5));
    for (const [docId, tf] of list) {
      const dlen = index.dl.get(docId) ?? 0;
      const denom = tf + K1 * (1 - B + (B * dlen) / avgdl);
      const add = denom === 0 ? 0 : (idf * (tf * (K1 + 1))) / denom;
      scores.set(docId, (scores.get(docId) ?? 0) + add);
    }
  }

  return [...scores.entries()]
    .map(([id, score]) => ({ id, score }))
    .filter((h) => h.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, topN);
}
