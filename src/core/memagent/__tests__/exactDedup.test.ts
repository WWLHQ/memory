// 2026-12-01 用户拍板「只要入库就去重」：coreWrite 精确去重层（入库唯一咽喉）回归
//
// 为什么必须钉在 coreWrite 上：会话采集 / 网页导出 / MCP write_memory / Web 写入页 / webhook
// 五条入库路径全部经 coreWrite，只有钉在这一层才谈得上「只要入库就去重」；
// 写在任何一个调用方都只是覆盖一部分。
//
// 与五维查重的分工：五维判「意思像不像」（阈值 0.7，会把逐字重复的短句放过），
// 精确键判「归一化后是不是同一段文字」，命中即短路、不新建行、只刷新访问时间。
import { describe, expect, it } from 'vitest';
import { coreWrite } from '../memories.ts';
import { InMemoryStorage } from '../storage.ts';
import { InMemoryL0BlobStore } from '../l0Store.ts';
import { JsVectorBackend } from '../vector.ts';
import { EXACT_DEDUP_MIN_KEY, normalizeExactKey } from '../dedup.ts';
import { createTestVault } from './l0Kit.ts';
import type { Memory } from '../types.ts';

const ACCOUNT = { user_id: 'u1', team_id: 't1', enterprise_id: 'e1' };
const VEC = (): JsVectorBackend => new JsVectorBackend();

// 注意：这两段必须**能过质量门 v5**（≥30 有效字或含硬事实/技术证据），否则会先被质量门拦成
// filtered，测不到去重层——用真技术名词（coreWrite / normalizeExactKey / 日期）稳定放行。
const TEXT = 'coreWrite 入库前先用 normalizeExactKey 归一化，键相同的直接短路不新建行（2026-12-01 落地）';
const TEXT_STYLED = 'coreWrite 入库前先用 **normalizeExactKey** 归一化：键相同的直接短路，不新建行 ——（2026-12-01 落地）！';

async function setup() {
  const { vault } = await createTestVault();
  return { vault, storage: new InMemoryStorage(), l0: new InMemoryL0BlobStore() };
}

/** 一次 coreWrite 的最短装配（now 可注入，用来断言 last_access_time 真被刷新） */
async function write(
  env: Awaited<ReturnType<typeof setup>>,
  content: string,
  opts: { now?: number; request_id?: string; source_agent?: string } = {},
) {
  return coreWrite(
    { content, category: 'fact', project_id: 'P1', source_agent: opts.source_agent ?? 'collector:test' },
    {
      storage: env.storage, vector: VEC(), account: ACCOUNT,
      request_id: opts.request_id ?? 'req_x', now: opts.now ?? 1, l0: env.vault, l0Backup: env.l0,
    },
  );
}

describe('normalizeExactKey（精确去重键）', () => {
  it('全角/半角、大小写、标点、Markdown 装饰、emoji 一律归一', () => {
    expect(normalizeExactKey('ＡＢＣ １２３')).toBe(normalizeExactKey('abc 123'));
    expect(normalizeExactKey('## 标题\n\n- 要点一')).toBe(normalizeExactKey('标题 要点一'));
    expect(normalizeExactKey('好的，收到！')).toBe(normalizeExactKey('好的收到'));
    expect(normalizeExactKey('部署完成 🎉')).toBe(normalizeExactKey('部署完成'));
  });

  it('不同内容不撞键', () => {
    expect(normalizeExactKey('端口 8204 已监听')).not.toBe(normalizeExactKey('端口 8202 已监听'));
  });

  it('阈值是 20 个归一化字符（短句不参与精确去重）', () => {
    expect(EXACT_DEDUP_MIN_KEY).toBe(20);
    expect(normalizeExactKey('P1 端口 8204 已连通').length).toBeLessThan(EXACT_DEDUP_MIN_KEY);
    expect(normalizeExactKey(TEXT).length).toBeGreaterThanOrEqual(EXACT_DEDUP_MIN_KEY);
  });
});

describe('coreWrite 精确去重（入库咽喉）', () => {
  it('同一段内容二次入库 → duplicated、不新建行、审计打 exact_duplicate', async () => {
    const env = await setup();
    const a = await write(env, TEXT, { now: 100, request_id: 'req_a' });
    expect(a.dedup.action).toBe('new');
    expect(env.storage.size).toBe(1);

    const b = await write(env, TEXT, { now: 200, request_id: 'req_b' });
    expect(b.dedup).toEqual({ action: 'duplicated', sim: 1 });
    expect(b.mem_id).toBe(a.mem_id); // 返回已有行 id，不产生新行
    expect(env.storage.size).toBe(1); // 行数不变 —— 这是「不新建行」的硬断言

    const audits = await env.storage.queryAudit({});
    const dup = audits.filter((x) => x.detail?.dedup === 'exact_duplicate');
    expect(dup).toHaveLength(1);
    expect(dup[0]?.detail?.duplicate_of).toBe(a.mem_id);
    expect(dup[0]?.detail?.session_id).toBeUndefined(); // 无 session 时不伪造字段
  });

  it('只差标点/Markdown 装饰也算同一段（归一化后同键）', async () => {
    const env = await setup();
    const a = await write(env, TEXT, { now: 100 });
    const b = await write(env, TEXT_STYLED, { now: 200 });
    expect(b.dedup.action).toBe('duplicated');
    expect(b.mem_id).toBe(a.mem_id);
    expect(env.storage.size).toBe(1);
  });

  it('命中去重时刷新 last_access_time / updated_at（旧行不是死的）', async () => {
    const env = await setup();
    const a = await write(env, TEXT, { now: 100 });
    await write(env, TEXT, { now: 9_999 });
    const row = (await env.storage.getMemory(a.mem_id)) as Memory | null;
    expect(row?.last_access_time).toBe(9_999);
    expect(row?.updated_at).toBe(9_999);
  });

  it('不同内容照常新建行（去重不误杀）', async () => {
    const env = await setup();
    const a = await write(env, TEXT, { now: 100 });
    const b = await write(env, 'collector 游标改用 writeFileSync 原子落盘，写入失败保留旧游标下轮重采', { now: 200 });
    expect(b.dedup.action).toBe('new');
    expect(b.mem_id).not.toBe(a.mem_id);
    expect(env.storage.size).toBe(2);
  });

  it('归一化键过短（< 20）不参与精确去重——宁可放过也不误杀', async () => {
    const env = await setup();
    const short = 'P1 端口 8204 已连通';
    expect(normalizeExactKey(short).length).toBeLessThan(EXACT_DEDUP_MIN_KEY);
    const a = await write(env, short, { now: 100 });
    const b = await write(env, short, { now: 200 });
    // 短句交回质量门与五维查重：既不能被精确层判成 duplicated，也不能凭空吞掉
    expect(a.dedup.action).not.toBe('duplicated');
    expect(b.dedup.action).not.toBe('duplicated');
  });

  it('跨来源（采集 vs MCP 写入）同样命中——去重与来源无关', async () => {
    const env = await setup();
    const a = await write(env, TEXT, { now: 100, source_agent: 'collector:webchat' });
    const b = await write(env, TEXT, { now: 200, source_agent: 'mcp:write_memory' });
    expect(b.dedup.action).toBe('duplicated');
    expect(b.mem_id).toBe(a.mem_id);
    expect(env.storage.size).toBe(1);
  });

  // 摘要缓存必须按签名失效：写「缓存被读到」和「缓存被更新」两个方向，
  // 否则 mutating 掉签名比较（if (hit) return hit.digest）测试仍然全绿 —— 等于没测缓存。
  it('已有行被改过正文后缓存失效：旧正文不再判重复，新正文照样判重复', async () => {
    const env = await setup();
    const NEW_BODY = 'PostgreSQL 16 逻辑复制支持并行 apply，wal_level=logical';
    const a = await write(env, TEXT, { now: 100 });
    // 第二次写入让 a 这一行真正进缓存（首次写入时没有候选，根本不会读缓存）
    await write(env, 'nginx 反代 8204 端口，keepalive 60s，上游超时 30s', { now: 150 });
    const row = (await env.storage.getMemory(a.mem_id)) as Memory;
    // 模拟另一条路径（编辑/回填）把该行正文整体换掉并推进版本
    await env.storage.putMemory({ ...row, content_l1: NEW_BODY, updated_at: 500, version: (row.version ?? 1) + 1 });

    // ① 旧正文已经不存在 → 再写旧正文必须新建，不能拿缓存里的旧摘要把它当重复吞掉
    const b = await write(env, TEXT, { now: 600 });
    expect(b.dedup.action).toBe('new');

    // ② 改动后的新正文本身重复一次 → 必须命中（缓存已被①刷新，不能还拿旧摘要比对）
    const c = await write(env, NEW_BODY, { now: 700 });
    expect(c.dedup.action).toBe('duplicated');
    expect(c.mem_id).toBe(a.mem_id);
  });
});
