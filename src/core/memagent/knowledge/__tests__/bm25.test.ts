// BM25 路回归锁（KB-MOUNT v1 §4.5）。
// 变异锚点：CJK 改成单字切（bigram 消失）→ 「索引方案 → 索引/引方/方案」红灯；
// idf 常数化 → 「专有词文档必须压过泛词文档」红灯。
import { describe, expect, it } from 'vitest';
import { buildBm25Index, searchBm25, tokenizeForBm25 } from '../bm25.ts';

describe('分词', () => {
  it('中文按 bigram 切，单字保留', () => {
    expect(tokenizeForBm25('索引方案')).toEqual(['索引', '引方', '方案']);
    expect(tokenizeForBm25('库')).toEqual(['库']);
  });

  it('拉丁与数字按词切且转小写', () => {
    expect(tokenizeForBm25('BM25 RRF 融合')).toEqual(['bm25', 'rrf', '融合']);
  });

  it('中英混排正确断开', () => {
    expect(tokenizeForBm25('用 bge-m3 编码')).toEqual(['用', 'bge', 'm3', '编码']);
  });

  it('标点与空白丢弃，纯符号得空数组', () => {
    expect(tokenizeForBm25('，。！  ——')).toEqual([]);
  });
});

describe('索引', () => {
  it('n / avgdl / df 口径正确', () => {
    const idx = buildBm25Index([
      { id: 'a', text: '只读扫描' },
      { id: 'b', text: '只读扫描 旁表' },
    ]);
    expect(idx.n).toBe(2);
    // a: 只读/读扫/扫描 = 3；b: 只读/读扫/扫描/旁表 = 4 → avg 3.5
    expect(idx.avgdl).toBeCloseTo(3.5, 5);
    expect(idx.df.get('只读')).toBe(2);
    expect(idx.df.get('旁表')).toBe(1);
    expect(idx.dl.get('b')).toBe(4);
  });

  it('空集合得到可用空索引', () => {
    const idx = buildBm25Index([]);
    expect(idx.n).toBe(0);
    expect(searchBm25(idx, '任意', 5)).toEqual([]);
  });
});

describe('检索', () => {
  const docs = [
    { id: 'obsidian', text: 'Obsidian vault 只读扫描，通过文件系统增量解析。' },
    { id: 'notion', text: 'Notion 通过远程 MCP 只读接入，需要 OAuth 授权。' },
    { id: 'vector', text: '向量化使用 bge-m3 编码，分块 256 tokens。' },
  ];
  const idx = buildBm25Index(docs);

  it('命中词出现在正确文档上，且降序', () => {
    const hits = searchBm25(idx, 'OAuth 授权', 10);
    expect(hits[0]!.id).toBe('notion');
    expect(hits.every((h) => h.score > 0)).toBe(true);
  });

  it('topN 截断生效', () => {
    const hits = searchBm25(idx, '只读 扫描 Notion 向量 分块 OAuth', 1);
    expect(hits).toHaveLength(1);
  });

  it('空查询 / 无命中返回空数组', () => {
    expect(searchBm25(idx, '', 10)).toEqual([]);
    expect(searchBm25(idx, '完全无关的词汇组合', 10)).toEqual([]);
  });

  it('专有词压过泛词（idf 生效）', () => {
    const corpus = [
      { id: 'common1', text: '记忆库 记忆库 记忆库' },
      { id: 'common2', text: '记忆库 记忆库' },
      { id: 'rare', text: '记忆库 引文硬门' },
    ];
    const i2 = buildBm25Index(corpus);
    const hits = searchBm25(i2, '记忆库 引文硬门', 3);
    expect(hits[0]!.id).toBe('rare');
  });
});
