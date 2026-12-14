// 分块与分类回归锁（KB-MOUNT v1 §3.3.2 / §3.4 / §4.2）。
// 变异锚点：把 KB_CHUNK_TOKENS 改成 4096 → 「超长段落必须分块」红灯；
// 把代码块分支改成按句切 → 「代码块不切」红灯。
import { describe, expect, it } from 'vitest';
import { chunkDocument, chunkIdOf, chunkSection, estimateTokens } from '../chunker.ts';
import { splitByHeadings } from '../obsidianParse.ts';
import {
  classifyDocument,
  isOptOut,
  isPrivate,
  mapCategory,
  producesItems,
  resolveProjectId,
  sensitivityOf,
} from '../classify.ts';
import { KB_CHUNK_TOKENS } from '../types.ts';

describe('estimateTokens', () => {
  it('中文按 chars/1.8、英文按 chars/4 估算', () => {
    // 180 个汉字 ≈ 100 token
    expect(estimateTokens('中'.repeat(180))).toBe(100);
    // 400 个 ASCII ≈ 100 token
    expect(estimateTokens('a'.repeat(400))).toBe(100);
  });

  it('空串也给 1（避免 0 token 块被当成无内容）', () => {
    expect(estimateTokens('')).toBe(1);
  });
});

describe('chunkSection', () => {
  it('短段单块，heading_path 与 ordinal 正确', () => {
    const sections = splitByHeadings('# 标题\n短正文', 'f');
    const chunks = chunkSection(sections[0], 0);
    expect(chunks).toHaveLength(1);
    expect(chunks[0].heading_path).toBe('标题');
    expect(chunks[0].ordinal).toBe(0);
    expect(chunks[0].chunker_v).toBe('kb-chunk-v1');
  });

  it('超过 256 token 的段落必须切成多块', () => {
    // 每句 30 字，重复 40 句 ≈ 667 token
    const sentence = '这是一个用来测试分块长度上限的句子，每句大约三十个汉字左右。';
    const body = Array.from({ length: 40 }, () => sentence).join('');
    const sections = splitByHeadings(`# 长文\n${body}`, 'f');
    const chunks = chunkSection(sections[0], 0);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      // 代码块不切是唯一例外；纯文本块不得超上限
      expect(chunk.token_count).toBeLessThanOrEqual(KB_CHUNK_TOKENS);
    }
  });

  it('相邻块有重叠（后块包含前块结尾内容）', () => {
    const sentence = '这是一个用于验证重叠窗口的测试句子，内容足够长以便触发切分。';
    const body = Array.from({ length: 40 }, () => sentence).join('');
    const sections = splitByHeadings(`# 长文\n${body}`, 'f');
    const chunks = chunkSection(sections[0], 0);
    expect(chunks.length).toBeGreaterThan(1);
    const firstTail = chunks[0].text.slice(-40);
    expect(chunks[1].text).toContain(firstTail.slice(0, 20));
  });

  it('代码块整块保留，不在代码内部断开', () => {
    const code = ['```ts', ...Array.from({ length: 60 }, (_, i) => `const v${i} = ${i};`), '```'].join('\n');
    const body = `${'说明文字。'.repeat(200)}\n${code}`;
    const sections = splitByHeadings(`# 带代码\n${body}`, 'f');
    const chunks = chunkSection(sections[0], 0);
    const codeChunks = chunks.filter((c) => c.text.includes('const v0'));
    expect(codeChunks).toHaveLength(1);
    // 整块代码完整落在同一个 chunk 里
    expect(codeChunks[0].text).toContain('const v59');
  });
});

describe('chunkDocument', () => {
  it('ordinal 全文连续递增', () => {
    const body = ['# A', '内容一', '# B', '内容二', '# C', '内容三'].join('\n');
    const sections = splitByHeadings(body, 'f');
    const chunks = chunkDocument(sections);
    expect(chunks.map((c) => c.ordinal)).toEqual([0, 1, 2]);
  });

  it('跳过空正文段', () => {
    const body = ['# 有内容', '正文', '# 空段', '# 又有', '内容'].join('\n');
    const sections = splitByHeadings(body, 'f');
    const chunks = chunkDocument(sections);
    expect(chunks.map((c) => c.heading_path)).not.toContain('空段');
  });
});

describe('chunkIdOf', () => {
  it('相同输入稳定，任一字段变化即变（含 ordinal：结构变更必重嵌）', () => {
    const a = chunkIdOf('doc1', 'H1 > H2', 0, 'hashA');
    expect(chunkIdOf('doc1', 'H1 > H2', 0, 'hashA')).toBe(a);
    expect(chunkIdOf('doc1', 'H1 > H2', 1, 'hashA')).not.toBe(a);
    expect(chunkIdOf('doc1', 'H1 > H3', 0, 'hashA')).not.toBe(a);
    expect(chunkIdOf('doc2', 'H1 > H2', 0, 'hashA')).not.toBe(a);
    expect(a).toHaveLength(32);
  });
});

describe('classifyDocument', () => {
  const classify = (path: string, title = 'x', fm: Record<string, unknown> = {}) =>
    classifyDocument({ path, title, frontmatter: fm as never });

  it('路径关键词判定五类', () => {
    expect(classify('specs/tasks/a.md').class).toBe('spec');
    expect(classify('docs/事故复盘-1.md').class).toBe('postmortem');
    expect(classify('docs/操作手册.md').class).toBe('manual');
    expect(classify('日志/2026-12-14.md').class).toBe('note');
    expect(classify('随笔/草稿-未完成.md').class).toBe('draft');
  });

  it('kb_class 显式覆盖路径判定', () => {
    const r = classify('日志/2026-12-14.md', 'x', { kb_class: 'spec' });
    expect(r.class).toBe('spec');
    expect(r.basis).toBe('frontmatter.kb_class');
  });

  it('非法 kb_class 不回退成脏值，按路径判定', () => {
    expect(classify('specs/a.md', 'x', { kb_class: 'nonsense' }).class).toBe('spec');
  });

  it('draft: true 视同草稿', () => {
    expect(classify('随便/a.md', 'x', { draft: true }).class).toBe('draft');
  });

  it('判不出时落 note（最保守：只出 1 条摘要）', () => {
    const r = classify('随便/a.md');
    expect(r.class).toBe('note');
    expect(r.basis).toBe('default');
  });

  it('只登记不产条目的分类：manual / draft', () => {
    expect(producesItems('manual')).toBe(false);
    expect(producesItems('draft')).toBe(false);
    expect(producesItems('spec')).toBe(true);
    expect(producesItems('postmortem')).toBe(true);
    expect(producesItems('note')).toBe(true);
  });
});

describe('optOut / private / category / project', () => {
  it('kb:false 与 memagent:false 都要跳过', () => {
    expect(isOptOut({ kb: false })).toBe(true);
    expect(isOptOut({ memagent: false })).toBe(true);
    expect(isOptOut({})).toBe(false);
  });

  it('private 两种写法都识别', () => {
    expect(isPrivate({ sensitivity: 'private' })).toBe(true);
    expect(isPrivate({ private: true })).toBe(true);
    expect(isPrivate({ sensitivity: 'team' })).toBe(false);
    expect(sensitivityOf({ private: true })).toBe('private');
    expect(sensitivityOf({})).toBe('team');
  });

  it('category 映射六类', () => {
    expect(mapCategory({ type: 'decision' }, 'spec')).toBe('decision');
    expect(mapCategory({ type: 'postmortem' }, 'postmortem')).toBe('pitfall');
    expect(mapCategory({ type: 'reference' }, 'manual')).toBe('fact');
    expect(mapCategory({ type: 'insight' }, 'spec')).toBe('insight');
    expect(mapCategory({ type: 'convention' }, 'spec')).toBe('preference');
    // 无 type → 按 class 兜底
    expect(mapCategory({}, 'note')).toBe('context');
    expect(mapCategory({}, 'postmortem')).toBe('pitfall');
  });

  it('project_id：frontmatter 优先 > 顶层目录 > inbox', () => {
    expect(resolveProjectId({ project: 'P1' }, 'a/b.md')).toBe('p1');
    expect(resolveProjectId({}, 'Alpha/notes/b.md')).toBe('alpha');
    expect(resolveProjectId({}, 'root-note.md')).toBe('inbox');
  });
});
