// @vitest-environment node
// P5 飞书只读内核回归锁（KB-MOUNT v1 §6.8 验收 D1–D7）。
import { describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  emptyFeishuStats, feishuDocId, feishuExternalId, feishuSourceId, feishuTokenStatus,
  isFeishuReadonlyScopes, FEISHU_MAX_TREE_DEPTH, FEISHU_REFRESH_AHEAD_MS,
  type FeishuNodeProjection, type FeishuTokenEnvelope,
} from '../feishuTypes.ts';
import {
  decideRefresh, feishuTokenFingerprint, loadFeishuEnvelope, openFeishuTokens, saveFeishuToken,
} from '../feishuAuth.ts';
import {
  callFeishu, classifyFeishuBizCode, classifyFeishuStatus, paginateFeishu, readPage, retryAfterMs,
  type FeishuHttp, type FeishuHttpResponse,
} from '../feishuApi.ts';
import {
  FEISHU_PARSER_V, blocksToMarkdown, feishuRevOf, nodeToDocument, nodeUnchanged, walkFeishuTree,
} from '../feishuMap.ts';
import { scanFeishuSpace, shouldDeleteFeishuDoc } from '../feishuScan.ts';
import { REFUSING_CIPHER, type TokenCipher } from '../notionAuth.ts';
import { defaultPolicy } from '../sourceConfig.ts';
import type { KbSource } from '../types.ts';

const DAY = 86400000;
const NOW = Date.parse('2026-12-14T20:00:00+08:00');

/** 可逆的假加密器：明文包一层 base64 + 标记，用来验证「落盘无明文」 */
function fakeCipher(): TokenCipher {
  return {
    encrypt: (plaintext) => ({ ciphertext: `enc:${Buffer.from(plaintext, 'utf8').toString('base64')}`, cipher: 'test/v1' }),
    decrypt: (ciphertext, cipher) => {
      if (cipher !== 'test/v1') throw new Error('cipher mismatch');
      if (!ciphertext.startsWith('enc:')) throw new Error('bad ciphertext');
      return Buffer.from(ciphertext.slice(4), 'base64').toString('utf8');
    },
  };
}

function tmpRoot(): string {
  return mkdtempSync(join(tmpdir(), 'kb-feishu-'));
}

function node(over: Partial<FeishuNodeProjection> = {}): FeishuNodeProjection {
  const base: FeishuNodeProjection = {
    space_id: 'sp1',
    node_token: 'n1',
    obj_token: 'd1',
    obj_type: 'docx',
    title: '节点一',
    parent_node_token: null,
    path: '空间/节点一',
    obj_edit_time: '2026-12-14T10:00:00Z',
    revision_id: 1,
    markdown: '# 一\n\n正文',
    in_trash: false,
    depth: 0,
  };
  return { ...base, ...over };
}

function source(): KbSource {
  return {
    source_id: feishuSourceId('tk1', 'sp1'),
    kind: 'feishu',
    root: 'feishu:tk1:sp1',
    auth_ref: 'feishu-tk1',
    include: [],
    exclude: [],
    policy: defaultPolicy({}),
    cursor: { last_commit_seq: 0, path: null, scanned_at: null },
    enabled: true,
    created_at: NOW,
  };
}

// ---------------------------------------------------------------- D1 鉴权

describe('D1 鉴权：令牌加密、刷新提前量、只读 scope', () => {
  it('信封落盘可往返，且文件里搜不到明文 token', () => {
    const root = tmpRoot();
    try {
      const cipher = fakeCipher();
      const env = saveFeishuToken(root, 'feishu-tk1', {
        accessToken: 'u-abcdefghijklmnop',
        refreshToken: 'r-qrstuvwxyz012345',
        accessExpiresAt: NOW + 7200000,
        refreshExpiresAt: NOW + 30 * DAY,
      }, cipher, { scopes: ['wiki:wiki:readonly'], obtainedAt: NOW });

      expect(env.schema).toBe('feishu-token/v1');
      const raw = readFileSync(join(root, 'knowledge', 'keys', 'feishu-tk1.json'), 'utf8');
      expect(raw).not.toContain('u-abcdefghijklmnop');
      expect(raw).not.toContain('r-qrstuvwxyz012345');

      const loaded = loadFeishuEnvelope(root, 'feishu-tk1');
      expect(loaded).not.toBeNull();
      const pair = openFeishuTokens(loaded as FeishuTokenEnvelope, cipher);
      expect(pair?.accessToken).toBe('u-abcdefghijklmnop');
      expect(pair?.refreshToken).toBe('r-qrstuvwxyz012345');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('未装配加密器时拒绝保存（fail-closed，不留明文）', () => {
    const root = tmpRoot();
    try {
      expect(() =>
        saveFeishuToken(root, 'feishu-tk1', {
          accessToken: 'a', refreshToken: 'b', accessExpiresAt: NOW + 1, refreshExpiresAt: NOW + 2,
        }, REFUSING_CIPHER, { scopes: ['wiki:wiki:readonly'], obtainedAt: NOW }),
      ).toThrow(/未装配 safeStorage/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('只读 scope 判定：写标记一律拒，空列表 fail-closed', () => {
    expect(isFeishuReadonlyScopes(['wiki:wiki:readonly', 'docx:document:readonly'])).toBe(true);
    expect(isFeishuReadonlyScopes(['docx:document:readonly', 'docx:document:write'])).toBe(false);
    expect(isFeishuReadonlyScopes([])).toBe(false);
  });

  it('刷新决策：到期前 5 分钟就刷，refresh 也过期必须重新授权', () => {
    const fresh = (accessIn: number, refreshIn: number | null): FeishuTokenEnvelope => ({
      schema: 'feishu-token/v1', access_ciphertext: 'enc:x', refresh_ciphertext: 'enc:y', cipher: 'test/v1',
      access_expires_at: NOW + accessIn, refresh_expires_at: refreshIn === null ? null : NOW + refreshIn,
      scopes: ['wiki:wiki:readonly'], obtained_at: NOW,
    });
    expect(decideRefresh({ envelope: fresh(3600000, DAY), decryptable: true, now: NOW })).toEqual({ action: 'use', reason: 'fresh' });
    expect(decideRefresh({ envelope: fresh(FEISHU_REFRESH_AHEAD_MS - 1000, DAY), decryptable: true, now: NOW }))
      .toEqual({ action: 'refresh', reason: 'expiring' });
    expect(decideRefresh({ envelope: fresh(-1000, DAY), decryptable: true, now: NOW }))
      .toEqual({ action: 'refresh', reason: 'expired' });
    expect(decideRefresh({ envelope: fresh(-1000, -1000), decryptable: true, now: NOW }))
      .toEqual({ action: 'reauth', reason: 'refresh_expired' });
    expect(decideRefresh({ envelope: null, decryptable: true, now: NOW })).toEqual({ action: 'reauth', reason: 'no_token' });
    expect(decideRefresh({ envelope: fresh(3600000, DAY), decryptable: false, now: NOW }))
      .toEqual({ action: 'reauth', reason: 'undecryptable' });
    expect(feishuTokenStatus(null, NOW)).toBe('missing');
  });

  it('令牌指纹只回显密文前缀与 scope 数，不含任何 token 片段', () => {
    const env: FeishuTokenEnvelope = {
      schema: 'feishu-token/v1', access_ciphertext: 'enc:ABCDEFGHxxxx', refresh_ciphertext: 'enc:yyyy', cipher: 'test/v1',
      access_expires_at: NOW + 1000, refresh_expires_at: null, scopes: ['wiki:wiki:readonly'], obtained_at: NOW,
    };
    const line = feishuTokenFingerprint(env);
    expect(line).toContain('enc:ABCD');
    expect(line).not.toContain('yyyy');
    expect(feishuTokenFingerprint(null)).toBe('未授权');
  });
});

// ---------------------------------------------------------------- D2 树

describe('D2 树：1000 节点、深度闸、防环、无重复', () => {
  it('1000 节点空间内核遍历在 10 分钟内完成且无重复', () => {
    const rootNode = node({ node_token: 'n0', path: '空间' });
    const kids: FeishuNodeProjection[] = [];
    for (let i = 1; i < 1000; i += 1) {
      kids.push(node({ node_token: `n${i}`, obj_token: `d${i}`, title: `节点${i}`, parent_node_token: i < 10 ? 'n0' : `n${i - 1}`, path: `空间/节点${i}`, depth: 1 }));
    }
    const t0 = Date.now();
    const walked = walkFeishuTree([rootNode, ...kids]);
    const cost = Date.now() - t0;
    expect(cost).toBeLessThan(600000);
    expect(walked.cycles).toBe(0);
    // 链式父链超过深度上限 20，必须被裁而不是无限钻
    expect(walked.depthClipped).toBeGreaterThan(0);
    const ids = walked.ordered.map((n) => n.node_token);
    expect(new Set(ids).size).toBe(ids.length);
    // 顶层 10 个孩子必在（深度 1 内）
    for (let i = 1; i < 10; i += 1) expect(ids).toContain(`n${i}`);
  });

  it('深度上限按 maxDepth 生效，超深只计数不抛错', () => {
    const chain = [node({ node_token: 'a', depth: 0 })];
    for (let i = 1; i <= 5; i += 1) {
      chain.push(node({ node_token: `c${i}`, parent_node_token: i === 1 ? 'a' : `c${i - 1}` }));
    }
    const shallow = walkFeishuTree(chain, 2);
    expect(shallow.ordered.map((n) => n.node_token)).toEqual(['a', 'c1', 'c2']);
    expect(shallow.depthClipped).toBe(3);
    expect(FEISHU_MAX_TREE_DEPTH).toBe(20);
  });

  it('父子成环被识别为环，不无限递归', () => {
    const a = node({ node_token: 'a', parent_node_token: 'b' });
    const b = node({ node_token: 'b', parent_node_token: 'a' });
    const walked = walkFeishuTree([a, b]);
    expect(walked.cycles).toBeGreaterThan(0);
    // 环内节点不可达（无根），不应被当成正常节点下钻
    expect(walked.ordered).toHaveLength(0);
  });
});

// ---------------------------------------------------------------- D3 增量

describe('D3 增量：改 5 篇只重扫 5 篇', () => {
  it('1000 节点首扫后改 5 篇，updated=5 且 unchanged 覆盖其余', () => {
    const root = tmpRoot();
    try {
      const src = source();
      const nodes: FeishuNodeProjection[] = [];
      for (let i = 0; i < 1000; i += 1) {
        nodes.push(node({
          node_token: `n${i}`, obj_token: `d${i}`, title: `节点${i}`, path: `空间/节点${i}`,
          obj_edit_time: '2026-12-14T10:00:00Z', revision_id: 1, markdown: `# 节点${i}\n\n原始正文`,
        }));
      }
      const first = scanFeishuSpace({ dataRoot: root, source: src, nodes, now: NOW });
      expect(first.stats.created).toBe(1000);
      expect(first.stats.unchanged).toBe(0);

      const second = scanFeishuSpace({ dataRoot: root, source: src, nodes, now: NOW + 60000 });
      expect(second.stats.unchanged).toBe(1000);
      expect(second.stats.updated).toBe(0);

      const changed = nodes.map((n, i) =>
        i < 5 ? { ...n, obj_edit_time: '2026-12-14T11:00:00Z', revision_id: 2, markdown: `# 节点${i}\n\n改过的正文` } : n,
      );
      const third = scanFeishuSpace({ dataRoot: root, source: src, nodes: changed, now: NOW + 120000 });
      expect(third.stats.updated).toBe(5);
      expect(third.stats.unchanged).toBe(995);
      expect(third.changedDocs).toHaveLength(5);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('rev 与 hash 双命中才 skip：正文改了但 rev 没变也要重扫', () => {
    const prev = { rev: feishuRevOf(node()), content_hash: 'h1' };
    expect(nodeUnchanged(prev, node())).toBe(false); // hash 不符
    expect(nodeUnchanged({ rev: 'other', content_hash: 'h1' }, node())).toBe(false); // rev 不符
    const same = nodeToDocument({
      sourceId: 'feishu:tk1:sp1', node: node(), docClass: 'note', projectId: 'p', sensitivity: 'team',
      categoryHint: null, now: NOW,
    });
    expect(nodeUnchanged(same, node())).toBe(true);
    // 本批只拿元数据（markdown=null）不许判未变
    expect(nodeUnchanged(same, node({ markdown: null }))).toBe(false);
  });

  it('只拿元数据的批次保留旧正文与 hash，不把正文洗成空', () => {
    const root = tmpRoot();
    try {
      const src = source();
      const first = scanFeishuSpace({ dataRoot: root, source: src, nodes: [node()], now: NOW });
      const firstDoc = first.changedDocs[0];
      const metaOnly = scanFeishuSpace({
        dataRoot: root, source: src,
        nodes: [node({ markdown: null, obj_edit_time: '2026-12-14T12:00:00Z', revision_id: 3 })],
        now: NOW + 60000,
      });
      expect(metaOnly.stats.updated).toBe(1);
      expect(metaOnly.changedDocs[0].content_hash).toBe(firstDoc.content_hash);
      expect(metaOnly.changedDocs[0].size).toBe(firstDoc.size);
      expect(metaOnly.changedDocs[0].rev).not.toBe(firstDoc.rev);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------- D4 删除

describe('D4 删除：7 天后标 deleted，Memory 不删', () => {
  it('连续 2 次缺失或首缺满 7 天才转 deleted（与 P1/P4 同口径）', () => {
    expect(shouldDeleteFeishuDoc({ missing_count: 0, last_seen_at: NOW }, NOW + 2 * DAY)).toBe(false);
    expect(shouldDeleteFeishuDoc({ missing_count: 0, last_seen_at: NOW }, NOW + 8 * DAY)).toBe(true);
    expect(shouldDeleteFeishuDoc({ missing_count: 1, last_seen_at: NOW }, NOW + 1000)).toBe(true);
  });

  it('节点消失首扫标 missing，7 天后转 deleted 且条目只降权', () => {
    const root = tmpRoot();
    try {
      const src = source();
      const first = scanFeishuSpace({ dataRoot: root, source: src, nodes: [node()], now: NOW });
      expect(first.stats.created).toBe(1);

      const gone = scanFeishuSpace({ dataRoot: root, source: src, nodes: [], now: NOW + DAY });
      expect(gone.stats.missing).toBe(1);
      expect(gone.staleDocIds).toHaveLength(0);

      const later = scanFeishuSpace({ dataRoot: root, source: src, nodes: [], now: NOW + 8 * DAY });
      expect(later.stats.deleted).toBe(1);
      expect(later.staleDocIds).toContain(feishuDocId('sp1', 'n1'));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('进回收站的节点直接 deleted + purge_after，并进 stale 列表', () => {
    const root = tmpRoot();
    try {
      const src = source();
      scanFeishuSpace({ dataRoot: root, source: src, nodes: [node()], now: NOW });
      const trashed = scanFeishuSpace({
        dataRoot: root, source: src, nodes: [node({ in_trash: true })], now: NOW + 1000,
      });
      expect(trashed.stats.trashed).toBe(1);
      expect(trashed.staleDocIds).toContain(feishuDocId('sp1', 'n1'));
      expect(trashed.changedDocs).toHaveLength(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('dryRun 不写 catalog 但仍回报将降权的条目', () => {
    const root = tmpRoot();
    try {
      const src = source();
      scanFeishuSpace({ dataRoot: root, source: src, nodes: [node()], now: NOW });
      const dry = scanFeishuSpace({ dataRoot: root, source: src, nodes: [], now: NOW + 9 * DAY, dryRun: true });
      expect(dry.stats.deleted).toBe(1);
      expect(dry.staleDocIds).toHaveLength(1);
      // 再真扫一次：若 dryRun 落过盘，这里就会变成「已 deleted 不再计」
      const real = scanFeishuSpace({ dataRoot: root, source: src, nodes: [], now: NOW + 9 * DAY });
      expect(real.stats.deleted).toBe(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------- D5 权限

describe('D5 权限：403 单文档标状态，其他文档正常', () => {
  it('被拒节点不产变更、不计缺失，兄弟节点照常入库', () => {
    const root = tmpRoot();
    try {
      const src = source();
      scanFeishuSpace({ dataRoot: root, source: src, nodes: [node({ node_token: 'n1' })], now: NOW });

      const out = scanFeishuSpace({
        dataRoot: root, source: src, now: NOW + 60000,
        nodes: [
          node({ node_token: 'n1', obj_edit_time: '2026-12-14T13:00:00Z', revision_id: 9, permission_denied: true }),
          node({ node_token: 'n2', obj_token: 'd2', title: '新节点', path: '空间/新节点' }),
        ],
      });
      expect(out.stats.permission_denied).toBe(1);
      expect(out.stats.created).toBe(1);
      expect(out.stats.updated).toBe(0);
      // 被拒节点不是「缺失」也不是「删除」：不产生 stale
      expect(out.stats.missing).toBe(0);
      expect(out.staleDocIds).toHaveLength(0);
      expect(out.changedIds).toEqual([feishuDocId('sp1', 'n2')]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('HTTP 403 不发起重试（避免轰炸），401 交给上层刷新', async () => {
    let calls = 0;
    const api: FeishuHttp = {
      request: async () => {
        calls += 1;
        return { status: 403, body: { code: 1254000 } };
      },
    };
    const res = await callFeishu(api, { method: 'GET', path: '/wiki/v2/spaces' }, {
      maxRetries: 3, baseMs: 1, capMs: 2, sleep: async () => {}, token: 't',
    });
    expect(res.ok).toBe(false);
    expect(res.code).toBe('permission_denied');
    expect(calls).toBe(1);

    calls = 0;
    const unauth: FeishuHttp = { request: async () => { calls += 1; return { status: 401, body: {} }; } };
    const r2 = await callFeishu(unauth, { method: 'GET', path: '/x' }, {
      maxRetries: 3, baseMs: 1, capMs: 2, sleep: async () => {}, token: 't',
    });
    expect(r2.code).toBe('auth_expired');
    expect(calls).toBe(1);
  });
});

// ---------------------------------------------------------------- D6 内容

describe('D6 内容：blocks → Markdown 结构不失真', () => {
  it('标题/段落/列表/引用/代码/todo/分割线逐类正确', () => {
    const out = blocksToMarkdown([
      { block_id: 'h1', block_type: 3, heading1: { elements: [{ text_run: { content: '一级' } }] } },
      { block_id: 'h2', block_type: 4, heading2: { elements: [{ text_run: { content: '二级' } }] } },
      { block_id: 'p1', block_type: 2, text: { elements: [{ text_run: { content: '段落正文' } }] } },
      { block_id: 'b1', block_type: 9, bullet: { elements: [{ text_run: { content: '要点' } }] } },
      { block_id: 'o1', block_type: 10, ordered: { elements: [{ text_run: { content: '步骤' } }] } },
      { block_id: 'q1', block_type: 12, quote: { elements: [{ text_run: { content: '引用' } }] } },
      { block_id: 'c1', block_type: 11, code: { elements: [{ text_run: { content: 'const a = 1;' } }] } },
      { block_id: 't1', block_type: 13, todo: { elements: [{ text_run: { content: '待办' } }], style: { done: true } } },
      { block_id: 'd1', block_type: 18 },
    ]);
    expect(out.markdown).toContain('# 一级');
    expect(out.markdown).toContain('## 二级');
    expect(out.markdown).toContain('段落正文');
    expect(out.markdown).toContain('- 要点');
    expect(out.markdown).toContain('1. 步骤');
    expect(out.markdown).toContain('> 引用');
    expect(out.markdown).toContain('```\nconst a = 1;\n```');
    expect(out.markdown).toContain('- [x] 待办');
    expect(out.markdown).toContain('---');
    expect(out.truncated).toBe(false);
  });

  it('表格按 column_size 切行，单元格文字来自 children', () => {
    const out = blocksToMarkdown([
      { block_id: 'tb', block_type: 27, table: { property: { row_size: 2, column_size: 2 }, cells: ['c00', 'c01', 'c10', 'c11'] } },
      { block_id: 'c00', block_type: 28, children: ['t00'] },
      { block_id: 't00', block_type: 2, text: { elements: [{ text_run: { content: '列A' } }] } },
      { block_id: 'c01', block_type: 28, children: ['t01'] },
      { block_id: 't01', block_type: 2, text: { elements: [{ text_run: { content: '列B' } }] } },
      { block_id: 'c10', block_type: 28, children: ['t10'] },
      { block_id: 't10', block_type: 2, text: { elements: [{ text_run: { content: '值1' } }] } },
      { block_id: 'c11', block_type: 28, children: ['t11'] },
      { block_id: 't11', block_type: 2, text: { elements: [{ text_run: { content: '值2' } }] } },
    ]);
    expect(out.markdown).toContain('| 列A | 列B |');
    expect(out.markdown).toContain('| --- | --- |');
    expect(out.markdown).toContain('| 值1 | 值2 |');
  });

  it('超 2 MiB 截断并标 truncated；未支持类型计数不静默吞', () => {
    const big = blocksToMarkdown(
      [{ block_type: 2, text: { elements: [{ text_run: { content: 'x'.repeat(3000) } }] } }],
      { maxBytes: 1024 },
    );
    expect(big.truncated).toBe(true);
    expect(big.markdown.length).toBe(0); // 单块超限直接不写入，不写半块

    const mixed = blocksToMarkdown([
      { block_type: 2, text: { elements: [{ text_run: { content: 'ok' } }] } },
      { block_type: 999, text: {} },
      { block_type: 15 },
    ]);
    expect(mixed.markdown).toContain('ok');
    expect(mixed.unsupported.block_type_999).toBe(1);
    expect(mixed.unsupported.block_type_15).toBe(1);
  });

  it('document 映射：external_id=space:node、rev 双取、parser 独立', () => {
    const doc = nodeToDocument({
      sourceId: 'feishu:tk1:sp1', node: node({ revision_id: 7 }), docClass: 'spec', projectId: 'feishu:sp1',
      sensitivity: 'team', categoryHint: 'decision', now: NOW,
    });
    expect(doc.external_id).toBe(feishuExternalId('sp1', 'n1'));
    expect(doc.doc_id).toBe(feishuDocId('sp1', 'n1'));
    expect(doc.rev).toBe('2026-12-14T10:00:00Z|7');
    expect(doc.parser_v).toBe(FEISHU_PARSER_V);
    expect(doc.status).toBe('active');
    expect(doc.mtime_ms).toBe(Date.parse('2026-12-14T10:00:00Z'));
  });
});

// ---------------------------------------------------------------- D7 限流

describe('D7 限流：429 退避后续跑，5xx 重试 3 次，分页续取', () => {
  it('429 带 Retry-After 时按提示退避，之后成功', async () => {
    let n = 0;
    const slept: number[] = [];
    const api: FeishuHttp = {
      request: async (): Promise<FeishuHttpResponse> => {
        n += 1;
        if (n === 1) return { status: 429, headers: { 'retry-after': '2' }, body: {} };
        return { status: 200, body: { code: 0, data: { ok: 1 } } };
      },
    };
    const res = await callFeishu<{ ok: number }>(api, { method: 'GET', path: '/wiki/v2/spaces' }, {
      maxRetries: 3, baseMs: 5, capMs: 10, token: 't',
      sleep: async (ms) => { slept.push(ms); },
    });
    expect(res.ok).toBe(true);
    expect(res.data?.ok).toBe(1);
    expect(slept[0]).toBe(2000);
    expect(retryAfterMs({ 'retry-after': '2' }, 9)).toBe(2000);
    expect(retryAfterMs({ 'retry-after': 'abc' }, 9)).toBe(9);
    expect(retryAfterMs(undefined, 9)).toBe(9);
  });

  it('5xx 重试 3 次后仍失败返回 server_error（不无限重试）', async () => {
    let calls = 0;
    const api: FeishuHttp = { request: async () => { calls += 1; return { status: 503, body: {} }; } };
    const res = await callFeishu(api, { method: 'GET', path: '/x' }, {
      maxRetries: 3, baseMs: 1, capMs: 2, sleep: async () => {}, token: 't',
    });
    expect(res.ok).toBe(false);
    expect(res.code).toBe('server_error');
    expect(calls).toBe(4); // 1 次 + 3 次重试
  });

  it('分页串行续取：三页拿全，游标停在最后一页', async () => {
    const pages: Record<string, unknown> = {
      '': { code: 0, data: { items: [{ id: 1 }], has_more: true, page_token: 'p2' } },
      p2: { code: 0, data: { items: [{ id: 2 }], has_more: true, page_token: 'p3' } },
      p3: { code: 0, data: { items: [{ id: 3 }], has_more: false } },
    };
    const api: FeishuHttp = {
      request: async (req) => {
        const token = String(req.query?.page_token ?? '');
        return { status: 200, body: pages[token] };
      },
    };
    const out = await paginateFeishu<{ id: number }>(
      api, { method: 'GET', path: '/wiki/v2/spaces/sp1/nodes' },
      (d) => (d.items as unknown[]) ?? [],
      { maxRetries: 1, baseMs: 1, capMs: 1, sleep: async () => {}, token: 't' },
    );
    expect(out.ok).toBe(true);
    expect(out.data?.items.map((i) => i.id)).toEqual([1, 2, 3]);
    expect(out.data?.pages).toBe(3);
  });

  it('分页上限硬封顶：服务端 has_more 恒 true 也不会无限翻', async () => {
    let calls = 0;
    const api: FeishuHttp = {
      request: async () => { calls += 1; return { status: 200, body: { code: 0, data: { items: [], has_more: true, page_token: `t${calls}` } } }; },
    };
    const out = await paginateFeishu(api, { method: 'GET', path: '/x' }, () => [], {
      maxRetries: 0, baseMs: 1, capMs: 1, sleep: async () => {}, token: 't', maxPages: 5,
    });
    expect(out.data?.pages).toBe(5);
    expect(calls).toBe(5);
  });

  it('状态码与业务码分类符合 §6.7', () => {
    expect(classifyFeishuStatus(200)).toBeNull();
    expect(classifyFeishuStatus(401)).toBe('auth_expired');
    expect(classifyFeishuStatus(403)).toBe('permission_denied');
    expect(classifyFeishuStatus(429)).toBe('rate_limited');
    expect(classifyFeishuStatus(502)).toBe('server_error');
    expect(classifyFeishuBizCode(0)).toBeNull();
    expect(classifyFeishuBizCode(99991668)).toBe('auth_expired');
    expect(classifyFeishuBizCode(1254001)).toBe('permission_denied');
    expect(classifyFeishuBizCode(123456)).toBe('invalid_response');
  });

  it('readPage 只认 has_more=true 才给游标', () => {
    expect(readPage({ items: [1], has_more: true, page_token: 'x' }, (d) => d.items as unknown[]))
      .toEqual({ items: [1], nextToken: 'x' });
    expect(readPage({ items: [1], has_more: false, page_token: 'x' }, (d) => d.items as unknown[]).nextToken)
      .toBeNull();
    expect(readPage({}, () => [] as unknown[])).toEqual({ items: [], nextToken: null });
  });

  it('空统计对象字段齐全（UI 不会因缺字段显示 undefined）', () => {
    const s = emptyFeishuStats();
    for (const key of Object.keys(s) as Array<keyof typeof s>) expect(s[key]).toBe(0);
  });
});
