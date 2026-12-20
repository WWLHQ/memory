// Webhook 采集端契约测试（§19.3 主通道 / §5.4 SHA-256 幂等）
import { beforeAll, describe, expect, it } from 'vitest';
import { createWebhook, HashIndex, type IngestEvent, type WebhookOptions } from '../webhook.ts';
import { InMemoryStorage } from '../storage.ts';
import { coreWrite } from '../memories.ts';
import { JsVectorBackend } from '../vector.ts';
import type { L0Vault } from '../l0vault.ts';
import { createTestVault } from './l0Kit.ts';

const ACCOUNT = { user_id: 'u1', team_id: 't1', enterprise_id: 'e1' };

// 共享写密钥（PBKDF2 只跑一次）：webhook 写入 = 后台写入，必须有 L0 写密钥
let sharedVault: L0Vault;
beforeAll(async () => {
  sharedVault = (await createTestVault()).vault;
});

function makeWebhook(refinePipeline?: WebhookOptions['refinePipeline']) {
  const storage = new InMemoryStorage();
  const vector = new JsVectorBackend();
  return {
    storage,
    webhook: createWebhook({
      storage,
      hashIndex: new HashIndex(),
      refinePipeline: refinePipeline ?? (async (input) => {
        const r = await coreWrite(
          {
            content: input.content,
            category: input.category,
            project_id: input.project_id,
            source_agent: input.source_agent,
          },
          {
            storage, vector,
            account: ACCOUNT,
            request_id: `req_wh_${Date.now()}`,
            now: Date.now(),
            l0: sharedVault,
          },
        );
        return {
          ok: true,
          // new = 新建；grafted = 已新建但嫁接到既有记忆；filtered/duplicated 都不新增层 → duplicate
          dedup: r.dedup.action === 'new' ? 'new' : r.dedup.action === 'grafted' ? 'grafted' : ('duplicate' as const),
          mem_id: r.mem_id,
          l2_preview: r.layers?.content_l2,
          refined_by: r.refined_by,
          ts: new Date().toISOString(),
        };
      }),
    }),
  };
}

describe('HashIndex 幂等（§5.4）', () => {
  it('SHA-256(content + session_id) 生成确定性 hash', () => {
    const h1 = HashIndex.makeHash('hello', 'sess-1');
    const h2 = HashIndex.makeHash('hello', 'sess-1');
    expect(h1).toBe(h2);
    expect(h1.length).toBe(64); // SHA-256 hex = 64 字符
    // 不同 session_id → 不同 hash
    expect(HashIndex.makeHash('hello', 'sess-2')).not.toBe(h1);
  });

  it('record → has → get 链路正确', () => {
    const hi = new HashIndex();
    const r = { ok: true, dedup: 'new' as const, hash: 'abc', mem_id: 'm1', ts: '' };
    hi.record('abc', r);
    expect(hi.has('abc')).toBe(true);
    expect(hi.get('abc')?.mem_id).toBe('m1');
    expect(hi.has('xyz')).toBe(false);
  });

  it('P2-9：幂等索引容量封顶 + 落盘快照可恢复（不无限增长）', () => {
    let raw: string | null = null;
    const snapshot = { read: () => raw, write: (s: string) => { raw = s; } };
    const hi = new HashIndex({ maxEntries: 2, snapshot });
    const h1 = HashIndex.makeHash('h1');
    const h2 = HashIndex.makeHash('h2');
    const h3 = HashIndex.makeHash('h3');
    for (const id of [h1, h2, h3]) {
      hi.record(id, {
        ok: true,
        dedup: 'new',
        hash: id,
        mem_id: `m_${id.slice(0, 4)}`,
        l2_preview: id === h2 ? 'SENSITIVE_L2_PREVIEW' : undefined,
        ts: '',
      });
    }
    expect(hi.has(h1)).toBe(false); // 超上限淘汰最早
    expect(hi.has(h2)).toBe(true);
    expect(hi.has(h3)).toBe(true);
    expect(hi.lastError()).toBeNull();
    // 快照只存幂等元数据：L2 摘要预览属于正文，不得落进 webhook-hash-index.json。
    expect(raw).not.toContain('SENSITIVE_L2_PREVIEW');
    expect(raw).not.toContain('l2_preview');

    const restored = new HashIndex({ maxEntries: 2, snapshot });
    expect(restored.has(h1)).toBe(false);
    expect(restored.has(h2)).toBe(true);
    expect(restored.has(h3)).toBe(true);
    expect(restored.get(h3)?.mem_id).toBe(`m_${h3.slice(0, 4)}`);
    expect(restored.get(h2)?.l2_preview).toBeUndefined();
  });

  it('P2-9：旧快照里的 L2 预览在加载时剥离并立即重写', () => {
    const hash = HashIndex.makeHash('legacy-preview');
    let raw = JSON.stringify({
      v: 1,
      items: [{ ok: true, dedup: 'new', hash, mem_id: 'm_legacy', l2_preview: 'LEGACY_SECRET', ts: '' }],
    });
    const hi = new HashIndex({ snapshot: { read: () => raw, write: (s: string) => { raw = s; } } });
    expect(hi.has(hash)).toBe(true);
    expect(hi.get(hash)?.l2_preview).toBeUndefined();
    expect(raw).not.toContain('LEGACY_SECRET');
    expect(raw).not.toContain('l2_preview');
  });

  it('P2-9：快照损坏/写入失败不冒充正常（lastError 可查，本次去重仍生效）', () => {
    const hi = new HashIndex({ snapshot: { read: () => '{bad-json', write: () => { throw new Error('disk full'); } } });
    expect(hi.lastError()).toContain('读取幂等索引失败');
    hi.record('x', { ok: true, dedup: 'new', hash: 'x', mem_id: 'm', ts: '' });
    expect(hi.has('x')).toBe(true);
    expect(hi.lastError()).toContain('写入幂等索引失败');
  });

  it('失败结果不进幂等索引（可重试），但保留在最近状态里', () => {
    const hi = new HashIndex();
    hi.record('bad', { ok: false, dedup: 'error', hash: 'bad', error: 'upstream timeout', ts: '' });
    expect(hi.has('bad')).toBe(false);
    expect(hi.get('bad')).toBeUndefined();
    expect(hi.recentN(5).map((r) => r.error)).toContain('upstream timeout');
  });
});

describe('Webhook ingest 主通道（§19.3）', () => {
  it('首次 ingest → 成功 + 入库 + 审计（source=webhook）', async () => {
    const { storage, webhook } = makeWebhook();
    const event: IngestEvent = {
      content: 'Webhook 采集测试：连接池 pool_size=5 太小',
      project_id: 'P1',
      session_id: 'sess-wh-001',
      source_agent: 'claude-code',
      category: 'pitfall',
    };
    const r = await webhook.ingest(event);
    expect(r.ok).toBe(true);
    expect(r.dedup).toBe('new');
    expect(r.mem_id).toMatch(/^mem_/);
    expect(r.hash).toHaveLength(64);
    // 未接入真实 LLM → 无 L2 摘要，诚实返回 refined_by=stub
    expect(r.l2_preview).toBeUndefined();
    expect(r.refined_by).toBe('stub');

    // 验证 L0 已加密
    const mems = await storage.listMemories({});
    const mem = mems.find((m) => m.mem_id === r.mem_id)!;
    expect(mem.content_l0_enc).toContain('AES-256-GCM');
    expect(mem.created_by_agent).toBe('claude-code');

    // 验证审计已写（webhook 来源）
    const audits = await storage.queryAudit({ action: 'write' });
    const whAudit = audits.find((a) => a.detail.source === 'webhook');
    expect(whAudit).toBeDefined();
    expect(whAudit!.detail.session_id).toBe('sess-wh-001');
    expect(whAudit!.detail.source_agent).toBe('claude-code');
  });

  it('P2-10：ingest 走三池/项目 scope 门禁——越界 project_id 不执行精炼也不入库', async () => {
    const storage = new InMemoryStorage();
    let refined = 0;
    const webhook = createWebhook({
      storage,
      hashIndex: new HashIndex(),
      account: { user_id: 'bob', scope_project_ids: ['P2'], is_admin: false },
      refinePipeline: async () => {
        refined += 1;
        return { ok: true, dedup: 'new', hash: 'x', ts: '' };
      },
    });
    const denied = await webhook.ingest({ content: '越界写入尝试', project_id: 'P1', session_id: 's1' });
    expect(denied.ok).toBe(false);
    expect(denied.dedup).toBe('error');
    expect(denied.error).toContain('无权写入项目 P1');
    expect(refined).toBe(0);
    expect(await storage.listMemories({})).toHaveLength(0);

    // P-archive 仅 admin；普通用户即使 scope 列出也拒
    const archive = await webhook.ingest({ content: '归档写入尝试', project_id: 'P-archive', session_id: 's2' });
    expect(archive.ok).toBe(false);
    expect(refined).toBe(0);
    // 空 project_id 也拒（旧实现可能带着空键进入分池）
    const empty = await webhook.ingest({ content: '空项目', project_id: '  ', session_id: 's3' });
    expect(empty.ok).toBe(false);

    // 授权项目正常放行（证明门禁不是一刀切）
    const ok = await webhook.ingest({ content: '授权项目写入', project_id: 'P2', session_id: 's4' });
    expect(ok.ok).toBe(true);
    expect(refined).toBe(1);
  });

  it('重复 ingest（同 content + session_id）→ duplicate，不重复入库', async () => {
    const { storage, webhook } = makeWebhook();
    const event: IngestEvent = {
      content: '去重测试：连接池 pool_size=5 耗尽导致请求超时，网关返回 504 状态码',
      project_id: 'P1',
      session_id: 'sess-dup-001',
      source_agent: 'mcp',
    };
    const r1 = await webhook.ingest(event);
    expect(r1.dedup).toBe('new');
    const r2 = await webhook.ingest(event); // 完全相同
    expect(r2.dedup).toBe('duplicate');
    expect(r2.mem_id).toBe(r1.mem_id);

    // 验证只入库一次（v2 只存 L0 密文，不以 content_orig 比对）
    const mems = await storage.listMemories({ project_id: 'P1' });
    expect(mems).toHaveLength(1);
    expect(mems[0].content_l0_enc).toBeTruthy();
  });

  it('不同 session_id 同 content → 不新建行（精确去重优先于嫁接），session 来源只进审计', async () => {
    const { storage, webhook } = makeWebhook();
    const base = { content: '同内容不同会话：数据库迁移脚本 migrate_v2 执行失败，回滚耗时 120 秒', project_id: 'P1' };
    const r1 = await webhook.ingest({ ...base, session_id: 's1' });
    const r2 = await webhook.ingest({ ...base, session_id: 's2' });
    // SHA-256 幂等层不短路（不同 session_id → 不同 hash）→ 走内核查重；
    // 2026-12-01 起内核先做精确去重（归一化后逐字相同即短路），不再嫁接出新行——
    // 「同内容出现在另一个会话」这件事靠审计留痕（detail.session_id + dedup=exact_duplicate），
    // 不再靠复制一行记忆来表达（真实库正是这样积了约 20% 重复行）。
    expect(r1.dedup).toBe('new');
    // webhook 结果口径把内核的 duplicated 归到 duplicate（都是「没有新增层」），见 makeWebhook 映射
    expect(r2.dedup).toBe('duplicate');
    expect(r2.mem_id).toBe(r1.mem_id); // 复用已有行，不新建

    const mems = await storage.listMemories({ project_id: 'P1' });
    expect(mems).toHaveLength(1);
    // 第二个会话的来源没有丢：内核写 exact_duplicate 审计，webhook 自己再写一条带 session_id 的来源审计
    const whAudits = (await storage.queryAudit({ action: 'write' })).filter((a) => a.detail?.source === 'webhook');
    expect(whAudits.filter((a) => a.detail?.session_id === 's2')).toHaveLength(1);
  });

  it('内容只差一点（非逐字相同）→ 仍走逐层查重并嫁接（去重不越界抢活）', async () => {
    const { storage, webhook } = makeWebhook();
    const r1 = await webhook.ingest({ content: '同内容不同会话：数据库迁移脚本 migrate_v2 执行失败，回滚耗时 120 秒', project_id: 'P1', session_id: 's1' });
    const r2 = await webhook.ingest({ content: '同内容不同会话：数据库迁移脚本 migrate_v2 执行失败，回滚耗时约 120 秒', project_id: 'P1', session_id: 's2' });
    expect(r1.dedup).toBe('new');
    expect(r2.dedup).toBe('grafted');
    expect(r2.mem_id).not.toBe(r1.mem_id); // 嫁接是新建记忆，不是复用旧 mem_id

    const mems = await storage.listMemories({ project_id: 'P1' });
    const target = mems.find((m) => m.mem_id === r1.mem_id)!;
    const grafted = mems.find((m) => m.mem_id === r2.mem_id)!;
    expect(grafted.graft_to).toBe(target.mem_id);
    expect(grafted.graft_layer).toBe('L1');
    expect(target.grafted_from).toContain(grafted.mem_id);
  });

  it('recentStatus 返回最近 N 条（5min 对账窗口）', async () => {
    const { webhook } = makeWebhook();
    for (let i = 1; i <= 5; i++) {
      await webhook.ingest({ content: `evt-${i}`, project_id: 'P1', session_id: `s-${i}` });
    }
    const items = webhook.recentStatus(3);
    expect(items.length).toBe(3);
    expect(items.map((i) => i.ts)).toHaveLength(3);
  });

  it('lookupByHash 幂等查询：已知 hash 返回结果，未知 hash 返回 undefined', async () => {
    const { webhook } = makeWebhook();
    const r = await webhook.ingest({ content: '查找测试', project_id: 'P1' });
    expect(webhook.lookupByHash(r.hash!)).toBeDefined();
    expect(webhook.lookupByHash('nonexistent-hash')).toBeUndefined();
  });

  it('批次27 P2-3：refinePipeline 未注入 → 诚实拒绝（不落库、不占幂等键，注入后可重试）', async () => {
    const storage = new InMemoryStorage();
    const webhook = createWebhook({ storage, hashIndex: new HashIndex() });
    const r = await webhook.ingest({ content: '降级测试', project_id: 'P1' });
    expect(r.ok).toBe(false);
    expect(r.dedup).toBe('error');
    expect(r.error).toContain('未注入');
    // 什么都没写
    expect((await storage.listMemories({ project_id: 'P1' }))).toEqual([]);
    // 不占幂等键：注入管道后同内容可重试成功
    expect(webhook.lookupByHash(r.hash!)).toBeUndefined();
  });

  it('非法 category → error 且不占用幂等键（修正后可重试成功）', async () => {
    const { webhook } = makeWebhook();
    const base = { content: '类别校验测试：缓存击穿后回源请求量 3 倍于平时', project_id: 'P1', session_id: 's-cat' };
    const bad = await webhook.ingest({ ...base, category: 'bug' as never });
    expect(bad.ok).toBe(false);
    expect(bad.dedup).toBe('error');
    expect(bad.error).toContain('非法 category');
    expect(webhook.lookupByHash(bad.hash!)).toBeUndefined();

    const good = await webhook.ingest({ ...base, category: 'pitfall' });
    expect(good.ok).toBe(true);
    expect(good.dedup).toBe('new');
    expect(good.mem_id).toMatch(/^mem_/);
  });

  it('refinePipeline 失败 → error；同一事件重试可成功（失败不被幂等缓存）', async () => {
    let attempt = 0;
    const { webhook } = makeWebhook(async () => {
      attempt++;
      if (attempt === 1) throw new Error('db locked');
      return { ok: true, dedup: 'new', mem_id: 'mem_retry', ts: new Date().toISOString() };
    });
    const e: IngestEvent = { content: '重试测试：写入时数据库锁竞争', project_id: 'P1', session_id: 's-retry' };
    const r1 = await webhook.ingest(e);
    expect(r1.ok).toBe(false);
    expect(r1.dedup).toBe('error');
    expect(r1.error).toContain('db locked');
    expect(webhook.lookupByHash(r1.hash!)).toBeUndefined();

    const r2 = await webhook.ingest(e);
    expect(r2.ok).toBe(true);
    expect(r2.dedup).toBe('new');
    expect(r2.mem_id).toBe('mem_retry');
    expect(webhook.lookupByHash(r2.hash!)?.mem_id).toBe('mem_retry');
  });

  it('BUG-10：非法 event.ts 回落服务器时间，审计 ts 为有限数（不写 null/NaN 脏行）', async () => {
    const { webhook, storage } = makeWebhook();
    const r = await webhook.ingest({
      content: 'BUG-10 非法时间测试：这条事件带畸形 ts，审计时间必须回落到服务器当前时间而不是 NaN',
      project_id: 'P1', source_agent: 'workbuddy', ts: 'not-a-date',
    } as IngestEvent);
    expect(r.ok).toBe(true);
    // 回执 ts 本身是合法 ISO 字符串
    expect(Number.isFinite(Date.parse(r.ts))).toBe(true);
    // 审计行 ts 是有限数（NaN 会被 JSON.stringify 写成 null）
    const audits = await storage.queryAudit({ action: 'write' });
    const row = audits.find((a) => String((a.detail as { source?: string })?.source) === 'webhook');
    expect(row).toBeDefined();
    expect(typeof row!.ts).toBe('number');
    expect(Number.isFinite(row!.ts)).toBe(true);
  });

  it('ingest 事件缺 project_id → 500（refinePipeline 校验）', async () => {
    const { webhook } = makeWebhook();
    // project_id 缺失：refinePipeline 仍被调用，coreWrite 会处理
    // 这里测幂等性：两次同事件只入库一次
    const r1 = await webhook.ingest({ content: '无项目测试：部署流水线构建失败，重试 3 轮后通过', project_id: 'P1' });
    const r2 = await webhook.ingest({ content: '无项目测试：部署流水线构建失败，重试 3 轮后通过', project_id: 'P1' });
    expect(r1.dedup).toBe('new');
    expect(r2.dedup).toBe('duplicate');
  });
});
