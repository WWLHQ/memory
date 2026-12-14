// Obsidian 解析回归锁（KB-MOUNT v1 §3.3/§3.8）。
// 变异锚点：把 normalizeContent 的 CRLF 替换去掉 → 「CRLF 与 LF 同 hash」必须红灯；
// 把 frontmatter 未闭合分支改成吞掉正文 → 「未闭合不吞正文」必须红灯。
import { describe, expect, it } from 'vitest';
import {
  contentHash,
  extractInlineTags,
  extractLinks,
  normalizeContent,
  parseFrontmatter,
  resolveTitle,
  splitByHeadings,
} from '../obsidianParse.ts';

describe('normalizeContent', () => {
  it('去掉 UTF-8 BOM', () => {
    expect(normalizeContent('\uFEFF# 标题')).toBe('# 标题');
  });

  it('CRLF / CR 统一为 LF（同一文档不同换行得到同一 hash）', () => {
    const a = normalizeContent('line1\r\nline2\rline3');
    const b = normalizeContent('line1\nline2\nline3');
    expect(a).toBe(b);
    expect(contentHash(a)).toBe(contentHash(b));
  });

  it('去行尾空白但保留行首缩进（代码块依赖缩进）', () => {
    expect(normalizeContent('  code   \n\ttab\t')).toBe('  code\n\ttab');
  });
});

describe('parseFrontmatter', () => {
  it('解析标量、布尔、内联数组、块数组', () => {
    const raw = [
      '---',
      'title: 接入方案',
      'type: decision',
      'kb: false',
      'tags: [a, b, "c d"]',
      'authors:',
      '  - 张三',
      '  - 李四',
      '---',
      '正文',
    ].join('\n');
    const { data, body, error } = parseFrontmatter(raw);
    expect(error).toBe(false);
    expect(data.title).toBe('接入方案');
    expect(data.type).toBe('decision');
    expect(data.kb).toBe(false);
    expect(data.tags).toEqual(['a', 'b', 'c d']);
    expect(data.authors).toEqual(['张三', '李四']);
    expect(body.trim()).toBe('正文');
  });

  it('首行不是 --- 时整篇当正文', () => {
    const { data, body, error } = parseFrontmatter('# 标题\n正文');
    expect(data).toEqual({});
    expect(error).toBe(false);
    expect(body).toContain('# 标题');
  });

  it('未闭合的 frontmatter 不吞掉正文', () => {
    const raw = '---\ntitle: x\n\n正文还在吗';
    const { body, error } = parseFrontmatter(raw);
    expect(error).toBe(true);
    expect(body).toBe(raw);
  });

  it('嵌套/无法解析的行记为 error 但不阻塞正文', () => {
    const raw = ['---', 'outer:', '  inner: 1', '---', '正文'].join('\n');
    const { body, error } = parseFrontmatter(raw);
    expect(error).toBe(true);
    expect(body.trim()).toBe('正文');
  });
});

describe('splitByHeadings', () => {
  it('按 H1/H2/H3 建段并生成路径', () => {
    const body = ['# 一级', '正文一', '## 二级', '正文二', '### 三级', '正文三'].join('\n');
    const sections = splitByHeadings(body, 'fallback');
    expect(sections.map((s) => s.path)).toEqual([
      '一级',
      '一级 > 二级',
      '一级 > 二级 > 三级',
    ]);
    expect(sections[0].body).toBe('正文一');
  });

  it('H4 以下不建段，内容并入最近 H3', () => {
    const body = ['# A', '## B', '### C', '#### D', '深内容'].join('\n');
    const sections = splitByHeadings(body, 'f');
    expect(sections).toHaveLength(3);
    expect(sections[2].body).toContain('深内容');
  });

  it('代码围栏内的 # 不当作标题', () => {
    const body = ['# 标题', '```', '# 不是标题', '```', '正文'].join('\n');
    const sections = splitByHeadings(body, 'f');
    expect(sections).toHaveLength(1);
    expect(sections[0].body).toContain('# 不是标题');
  });

  it('多个 H1 时首个为文档标题，其余降为 H2 并挂在首个 H1 下', () => {
    const body = ['# 首', '一', '# 次', '二'].join('\n');
    const sections = splitByHeadings(body, 'f');
    expect(sections.map((s) => s.level)).toEqual([1, 2]);
    expect(sections[1].path).toBe('首 > 次');
  });

  it('无标题文档整篇作一段，路径用 fallback', () => {
    const sections = splitByHeadings('只有正文没有标题', '笔记名');
    expect(sections).toHaveLength(1);
    expect(sections[0].path).toBe('笔记名');
    expect(sections[0].level).toBe(1);
  });

  it('参考资料/附录标记 skipped', () => {
    const body = ['# 正文', '内容', '## 附录', '附内容'].join('\n');
    const sections = splitByHeadings(body, 'f');
    expect(sections[1].skipped).toBe(true);
  });
});

describe('links / tags', () => {
  it('提取 wikilink 与 embed，忽略代码区', () => {
    const body = ['[[笔记A|别名]] 与 ![[图B]]', '```', '[[代码里的不算]]', '```'].join('\n');
    const { wikilinks, embeds } = extractLinks(body);
    expect(wikilinks).toEqual(['笔记A']);
    expect(embeds).toEqual(['图B']);
  });

  it('提取行内标签，排除标题行与纯数字', () => {
    const body = ['# 标题不是标签', '正文 #项目/子 #123 #Alpha'].join('\n');
    const tags = extractInlineTags(body);
    expect(tags).toContain('项目/子');
    expect(tags).toContain('alpha');
    expect(tags).not.toContain('123');
  });
});

describe('resolveTitle', () => {
  it('frontmatter.title 优先于 H1', () => {
    const sections = splitByHeadings('# 正文标题\n内容', 'f');
    expect(resolveTitle({ title: '显式标题' }, sections, 'a/b.md')).toBe('显式标题');
  });

  it('无 frontmatter.title 时取首个 H1', () => {
    const sections = splitByHeadings('# 正文标题\n内容', 'f');
    expect(resolveTitle({}, sections, 'a/b.md')).toBe('正文标题');
  });

  it('都没有时取文件名去扩展名', () => {
    expect(resolveTitle({}, [], 'x/我的笔记.md')).toBe('我的笔记');
  });
});
