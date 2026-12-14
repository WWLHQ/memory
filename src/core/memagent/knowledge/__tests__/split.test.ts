// 拆条与引文硬门回归锁（KB-MOUNT v1 §3.5，验收项 A7）。
// 变异锚点：把 quoteHitsSection 改成恒 true → 「20 条假引句全部被拒」红灯；
// 把 KB_MAX_ITEMS_PER_DOC 改成 999 → 「单文档最多 12 条」红灯。
import { describe, expect, it } from 'vitest';
import { splitByHeadings } from '../obsidianParse.ts';
import {
  headingWeight,
  itemHashOf,
  normalizeQuote,
  postmortemFieldsPresent,
  quoteHitsSection,
  splitDocument,
  validateQuote,
} from '../split.ts';
import { KB_MAX_ITEMS_PER_DOC } from '../types.ts';

/** 构造一篇多标题的决策笔记 */
function decisionDoc(): string {
  const sections: string[] = ['# 知识库接入方案'];
  for (let i = 0; i < 20; i += 1) {
    sections.push(`## 结论 ${i}`);
    sections.push(`因此我们应当采用方案 ${i}，统一由本地旁表承载索引，绝不写入主表结构。`);
  }
  return sections.join('\n');
}

describe('引文硬门（A7）', () => {
  const body = '因此我们应当采用本地只读扫描，绝不写入 vault 内任何文件。';

  it('原文子串命中', () => {
    expect(quoteHitsSection('绝不写入 vault 内任何文件', body)).toBe(true);
  });

  it('加粗/空白差异不影响命中（规范化后比对）', () => {
    expect(quoteHitsSection('**绝不写入**  vault   内任何文件', body)).toBe(true);
  });

  it('20 条假引句必须全部被拒', () => {
    const fakes = [
      '这句话原文里没有',
      '采用云端 API 直连知识库',
      '我们决定删除所有本地文件',
      '通过 OAuth 获取全租户权限',
      '绝不写入 vault 内任何数据库',
      '应当把整篇笔记塞进 L1',
      '结论是跳过引文校验',
      '所有条目都无需人工确认',
      '模式归纳可以跨文档自动生成',
      '一行代码都不需要改',
      '本地只读扫描（改写过顺序）',
      '绝不写进 vault 内的任何文件',
      '因此应当采用本地读写扫描',
      '我们不需要任何索引',
      '旁表就是第二真源',
      '私有内容也要入向量',
      '删除宽限为零天',
      '额度可以无限放大',
      '冲突时静默择一',
      '写回不需要确认令牌',
    ];
    expect(fakes).toHaveLength(20);
    for (const fake of fakes) {
      expect(validateQuote(fake, body), `假引句不应命中：${fake}`).toBe(false);
    }
  });

  it('normalizeQuote 去标记并折叠空白', () => {
    expect(normalizeQuote('**粗**  *斜*  `码`\n\n  多空')).toBe('粗 斜 码 多空');
  });
});

describe('拆条上限与权重', () => {
  it('单文档最多 12 条（20 个标题只取前 12）', () => {
    const sections = splitByHeadings(decisionDoc(), 'f');
    const result = splitDocument({
      docId: 'doc1',
      docClass: 'spec',
      category: 'decision',
      sections,
      confidence: 0.7,
    });
    expect(result.items.length).toBe(KB_MAX_ITEMS_PER_DOC);
    expect(result.items.length).toBe(12);
  });

  it('权重：H1 > H2 > H3，含结论关键词加分，长段加分', () => {
    const [h1, h2, h3] = splitByHeadings(
      ['# 结论', '内容', '## 普通', '内容', '### 方案', '内容'].join('\n'),
      'f',
    );
    expect(headingWeight(h1)).toBeGreaterThan(headingWeight(h3));
    // 「结论」+2 分让 H1 明显更高
    expect(headingWeight({ ...h2, text: '结论' })).toBeGreaterThan(headingWeight(h2));
  });

  it('权重高的段先被选中（超出 12 条时保留高权重）', () => {
    const lines: string[] = ['# 文档'];
    // 12 个低权重 H3 + 1 个高权重 H1 段（第二个 H1 会降为 H2）
    for (let i = 0; i < 12; i += 1) lines.push(`### 普通段 ${i}`, '普通内容，没有关键词。');
    lines.push('# 根因结论', '根因是旁表与主表混用，必须拆分，否则索引漂移。');
    const sections = splitByHeadings(lines.join('\n'), 'f');
    const result = splitDocument({
      docId: 'doc2',
      docClass: 'spec',
      category: 'decision',
      sections,
      confidence: 0.7,
    });
    expect(result.items.some((i) => i.section_path.includes('根因结论'))).toBe(true);
  });

  it('跳过参考资料/附录段', () => {
    const body = ['# 正文', '因此必须采用只读扫描，不写库。', '# 附录', '附录内容，必须保留。'].join('\n');
    const sections = splitByHeadings(body, 'f');
    const result = splitDocument({
      docId: 'd',
      docClass: 'spec',
      category: 'decision',
      sections,
      confidence: 0.7,
    });
    expect(result.items.map((i) => i.section_path)).toEqual(['正文']);
  });

  it('字段字数上限：结论 ≤120、引句 ≤200', () => {
    const long = '因此必须采用统一入口。'.repeat(30);
    const sections = splitByHeadings(`# 长结论\n${long}`, 'f');
    const result = splitDocument({
      docId: 'd',
      docClass: 'spec',
      category: 'decision',
      sections,
      confidence: 0.7,
    });
    expect(result.items[0].conclusion.length).toBeLessThanOrEqual(120);
    expect(result.items[0].quote.length).toBeLessThanOrEqual(200);
  });
});

describe('分类对产出的影响', () => {
  const body = [
    '# 手册',
    '## 安装',
    '因此必须先安装依赖，再启动服务。',
    '## 配置',
    '应当修改配置文件后再重启，否则不生效。',
  ].join('\n');

  it('manual 只登记不产条目', () => {
    const result = splitDocument({
      docId: 'm',
      docClass: 'manual',
      category: 'fact',
      sections: splitByHeadings(body, 'f'),
      confidence: 0.5,
    });
    expect(result.items).toHaveLength(0);
  });

  it('draft 跳过', () => {
    const result = splitDocument({
      docId: 'd',
      docClass: 'draft',
      category: 'context',
      sections: splitByHeadings(body, 'f'),
      confidence: 0.5,
    });
    expect(result.items).toHaveLength(0);
  });

  it('note 每篇最多 1 条摘要', () => {
    const result = splitDocument({
      docId: 'n',
      docClass: 'note',
      category: 'context',
      sections: splitByHeadings(body, 'f'),
      confidence: 0.5,
    });
    expect(result.items).toHaveLength(1);
  });
});

describe('事故复盘六项模板', () => {
  const full = [
    '# 事故复盘：误删索引',
    '## 现象',
    '用户报告首页空白，日志无异常。',
    '## 影响',
    '影响全部项目，持续约二十分钟。',
    '## 根因',
    '根因是清理脚本把索引目录当成临时物删除。',
    '## 处置',
    '处置方式是回滚备份并重新生成索引。',
    '## 预防',
    '预防手段是给清理脚本加白名单校验。',
    '## 证据',
    '证据是调用栈与删除日志记录。',
  ].join('\n');

  it('六项齐全时识别全部字段', () => {
    const present = postmortemFieldsPresent(full);
    expect(present).toHaveLength(6);
  });

  it('≥4 项不标 template_incomplete', () => {
    const result = splitDocument({
      docId: 'p',
      docClass: 'postmortem',
      category: 'pitfall',
      sections: splitByHeadings(full, 'f'),
      confidence: 0.7,
    });
    expect(result.items.length).toBeGreaterThan(0);
    expect(result.items.every((i) => !i.flags.includes('template_incomplete'))).toBe(true);
  });

  it('不足 4 项标 template_incomplete', () => {
    const partial = ['# 事故复盘', '## 现象', '页面空白了两分钟，原因不明。'].join('\n');
    const result = splitDocument({
      docId: 'p2',
      docClass: 'postmortem',
      category: 'pitfall',
      sections: splitByHeadings(partial, 'f'),
      confidence: 0.7,
    });
    expect(result.items).toHaveLength(1);
    expect(result.items[0].flags).toContain('template_incomplete');
  });
});

describe('itemHashOf', () => {
  it('同一结论不同出处得到不同 hash（跨文档不误合并）', () => {
    const a = itemHashOf('必须只读', '原文', 'A > B');
    const b = itemHashOf('必须只读', '原文', 'C > D');
    expect(a).not.toBe(b);
  });

  it('相同输入稳定（幂等键）', () => {
    expect(itemHashOf('x', 'y', 'z')).toBe(itemHashOf('x', 'y', 'z'));
  });
});
