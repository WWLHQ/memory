// 批次81 验收：列表页只读投影 + 主进程聚合（ledgerView）口径守卫。
// 这些用例钉住的是「投影不许悄悄改变语义」：白名单之外整字段丢弃、超限必带截断标注、
// 内部配置行必须保全文、digest 必须与全量逐行算出的口径一模一样。
import { describe, it, expect } from 'vitest';
import {
  AUDIT_DETAIL_DROP_KEYS,
  AUDIT_LITE_ARRAY_MAX,
  AUDIT_LITE_OBJECT_MAX,
  AUDIT_LITE_STRING_MAX,
  AUDIT_LITE_NESTED_STRING_MAX,
  MEMORY_LITE_CONTENT_MAX,
  MEMORY_LEAN_CONTENT_MAX,
  TRUNCATED_MARK,
  digestAuditRows,
  projectAuditRow,
  projectAuditRows,
  projectMemoryRow,
  projectMemoryRowConflict,
  projectMemoryRowLean,
} from '../ledgerView.ts';
import type { AuditRecord, Memory } from '../types.ts';

function audit(over: Partial<AuditRecord> & { detail?: Record<string, unknown> } = {}): AuditRecord {
  return {
    request_id: over.request_id ?? 'req_1',
    action: over.action ?? 'recall',
    ts: over.ts ?? 1_000,
    detail: over.detail ?? {},
    ...over,
  } as AuditRecord;
}

const baseMem: Memory = {
  mem_id: 'm1', project_id: 'P1', enterprise_id: 'e1', team_id: 't1', user_id: 'u1',
  category: 'fact', layer: 'L1', content: 'hello', decay_class: 'hot',
  pinned: false, locked: false, version: 1, created_at: 1,
};

describe('审计列表投影（projectAuditRow）', () => {
  it('只丢实测零读取的黑洞块（dedup_eval / layer_decisions），其余 detail 字段一个不少', () => {
    const row = audit({
      request_id: 'r1',
      detail: {
        ok: true,
        latency_ms: 12,
        dedup_eval: { checked: 900, skipped: 12 },
        layer_decisions: [{ layer: 'L1', why: 'x' }],
        // 接入台账走 str(d.xxx) 间接读这些字段：漏一个就是租户过滤全空、状态回放不出来
        enterprise_id: 'e1', team_id: 't1', status: 'CONNECTED',
        rev: 3, keyTail: 'abcd', durationMs: 12, config: { enforcement: 'archived_only' },
        priority: 'high', circuit: 'CLOSED', decay_exempt: true,
      },
    });
    const out = projectAuditRow(row);
    expect(out.request_id).toBe('r1');
    const d = out.detail as Record<string, unknown>;
    for (const k of AUDIT_DETAIL_DROP_KEYS) expect(d).not.toHaveProperty(k);
    for (const k of ['ok', 'latency_ms', 'enterprise_id', 'team_id', 'status', 'rev', 'keyTail',
      'durationMs', 'config', 'priority', 'circuit', 'decay_exempt']) {
      expect(d).toHaveProperty(k);
    }
    // 黑洞块确实掉了字节：投影后的 detail 键数正好少两个
    expect(Object.keys(d)).toHaveLength(Object.keys(row.detail as object).length - AUDIT_DETAIL_DROP_KEYS.length);
  });

  it('顶层字符串超 160 截断并显式标注，嵌套字符串超 60 同样标注', () => {
    const long = 'a'.repeat(400);
    const out = projectAuditRow(audit({
      detail: { query: long, extra: { note: long }, error: 'short' },
    }));
    const q = out.detail.query as string;
    expect(q.length).toBe(AUDIT_LITE_STRING_MAX + TRUNCATED_MARK.length);
    expect(q.endsWith(TRUNCATED_MARK)).toBe(true);
    const nested = (out.detail.extra as Record<string, unknown>).note as string;
    expect(nested.endsWith(TRUNCATED_MARK)).toBe(true);
    expect(nested.length).toBe(AUDIT_LITE_NESTED_STRING_MAX + TRUNCATED_MARK.length);
    // 未超限的字不许动
    expect(out.detail.error).toBe('short');
  });

  it('超长数组只留前 12 项 + 「另有 n 项」；超宽对象只留 12 字段 + 「另有 n 个字段」', () => {
    const arr = Array.from({ length: AUDIT_LITE_ARRAY_MAX + 5 }, (_, i) => i);
    const wide: Record<string, unknown> = {};
    for (let i = 0; i < AUDIT_LITE_OBJECT_MAX + 3; i += 1) wide[`k${i}`] = i;

    const out = projectAuditRow(audit({ detail: { hits: arr, extra: wide } }));
    const hits = out.detail.hits as unknown[];
    expect(hits).toHaveLength(AUDIT_LITE_ARRAY_MAX + 1);
    expect((hits[hits.length - 1] as { omitted: string }).omitted).toBe('另有 5 项');
    const extra = out.detail.extra as Record<string, unknown>;
    expect(Object.keys(extra)).toHaveLength(AUDIT_LITE_OBJECT_MAX + 1);
    expect(extra.omitted).toBe('另有 3 个字段');
  });

  it('JSON 载荷整段保留：截断会让读取方 parse 失败（生长页权重建议曾因此整块消失）', () => {
    const payload = JSON.stringify({
      suggestion: { from: { w_f: 0.35, w_i: 0.3, w_c: 0.15, w_a: 0.2 }, to: { w_f: 0.3, w_i: 0.3, w_c: 0.2, w_a: 0.2 }, reason: 'reject 占比过高' },
      metrics: { recalls: 42 },
      applied: false,
    });
    expect(payload.length).toBeGreaterThan(AUDIT_LITE_NESTED_STRING_MAX);
    const out = projectAuditRow(audit({ detail: { entry: { event: 'recall_weight_suggested', payload } } }));
    const entry = out.detail.entry as Record<string, unknown>;
    expect(entry.payload).toBe(payload);
    // 普通长文本仍按上限截断（不许因为「可能是 JSON」就整段放行）
    const prose = '这不是 JSON，只是一段很长的说明文字。'.repeat(20);
    expect(String((projectAuditRow(audit({ detail: { note: prose } })).detail.note)).endsWith(TRUNCATED_MARK)).toBe(true);
  });

  it('投影不改入参（同一行可反复投影，原对象仍是全量）', () => {
    const row = audit({ detail: { query: 'q'.repeat(300), dedup_eval: { a: 1 } } });
    const out = projectAuditRow(row);
    expect(out).not.toBe(row);
    expect(row.detail.query).toHaveLength(300);
    expect(row.detail).toHaveProperty('dedup_eval');
    expect(projectAuditRows([row])[0].detail.query).toBe(out.detail.query);
  });
});

describe('记忆列表/图谱投影', () => {
  it('列表投影丢弃 embedding / L0 密文 / L6，并把正文截到 120', () => {
    const m = {
      ...baseMem,
      content: 'c'.repeat(500),
      content_l1: 'l1'.repeat(200),
      embedding: [0.1, 0.2],
      content_l0_enc: 'enc',
      content_l6: 'l6',
      source_excerpt: 's'.repeat(300),
    } as unknown as Memory;
    const out = projectMemoryRow(m) as unknown as Record<string, unknown>;
    expect(out).not.toHaveProperty('embedding');
    expect(out).not.toHaveProperty('content_l0_enc');
    expect(out).not.toHaveProperty('content_l6');
    const content = out.content as string;
    expect(content.length).toBe(MEMORY_LITE_CONTENT_MAX + TRUNCATED_MARK.length);
    expect(content.endsWith(TRUNCATED_MARK)).toBe(true);
    expect((out.source_excerpt as string).endsWith(TRUNCATED_MARK)).toBe(true);
    // 小字段原样保留（列表要按 category/layer/decay 渲染）
    expect(out.category).toBe('fact');
    expect(out.layer).toBe('L1');
    expect(out.decay_class).toBe('hot');
  });

  it('图谱投影更狠：分层正文（l2–l5）与出处摘录一并丢掉，正文截到 60', () => {
    const m = {
      ...baseMem,
      content: 'c'.repeat(500),
      content_l2: 'x', content_l3: 'x', content_l4: 'x', content_l5: 'x',
      source_excerpt: 'x', layer_specs: { a: 1 }, session_id: 'sess',
    } as unknown as Memory;
    const out = projectMemoryRowLean(m) as unknown as Record<string, unknown>;
    for (const k of ['content_l2', 'content_l3', 'content_l4', 'content_l5', 'source_excerpt', 'layer_specs', 'session_id']) {
      expect(out).not.toHaveProperty(k);
    }
    expect((out.content as string).length).toBe(MEMORY_LEAN_CONTENT_MAX + TRUNCATED_MARK.length);
  });

  it('内部配置行（system + params/growth 前缀）两种投影都保全文——首页/参数页要解析 cfg', () => {
    const cfg = { memory: { maxItems: 500 }, recall: { topK: 5 } };
    const m = {
      ...baseMem,
      mem_id: 'cfg1', user_id: 'system', layer: 'L1',
      content: `params:v1:${JSON.stringify(cfg)}`,
      content_l2: 'x',
    } as unknown as Memory;
    expect((projectMemoryRow(m).content as string)).toBe(m.content);
    const lean = projectMemoryRowLean(m);
    // 精简投影对配置行是原样返回（引用相同），不许截断、不许丢字段
    expect(lean).toBe(m);
    expect((lean.content as string).endsWith('}')).toBe(true);
  });

  it('冲突投影：正文全文保留（检测要算极性/Jaccard），只丢向量与深层原文，关系字段一个不少', () => {
    const m = {
      ...baseMem,
      content: '正文'.repeat(250), // 500 字，远超列表投影的 60 字上限
      content_l1: 'l1', content_l2: 'l2', content_l6: '{"kw":1}',
      embedding: Array(1024).fill(0.1),
      source_excerpt: 'x', layer_specs: { a: 1 }, session_id: 'sess',
      confidence: 0.8, conflict_id: 'c1',
    } as unknown as Memory;
    const out = projectMemoryRowConflict(m) as unknown as Record<string, unknown>;
    // 截断会改判：detectConflicts 的极性与词面 Jaccard 都按 content 算，必须逐字保留
    expect(out.content).toBe(m.content);
    expect((out.content as string).length).toBe(500);
    for (const k of ['embedding', 'content_l1', 'content_l2', 'content_l6', 'source_excerpt', 'layer_specs', 'session_id']) {
      expect(out).not.toHaveProperty(k);
    }
    expect(out.confidence).toBe(0.8);
    expect(out.conflict_id).toBe('c1');
    expect(out.category).toBe('fact');
  });
});

describe('审计聚合（digestAuditRows）', () => {
  const rows: AuditRecord[] = [
    audit({ request_id: 'r1', action: 'recall', ts: 100, detail: { hits: 3, saved_tokens: 100, injected_tokens: 20, mems: ['a', 'b'] } }),
    audit({ request_id: 'r2', action: 'recall', ts: 200, detail: { hits: 1, mems: ['a'] } }),
    audit({ request_id: 'r3', action: 'write', ts: 300, detail: {} }),
    audit({ request_id: 'r4', action: 'sync', ts: 400, detail: { implemented: false } }),
    audit({ request_id: 'r5', action: 'sync_up', ts: 250, detail: {} }),
    audit({ request_id: 'r6', action: 'write', ts: 50, detail: {} }),
  ];

  it('总量/分动作/窗口/今日一一对上全量行', () => {
    const d = digestAuditRows(rows, { since: 150, dayStart: 100 });
    expect(d.total).toBe(6);
    expect(d.byAction).toEqual({ recall: 2, write: 2, sync: 1, sync_up: 1 });
    expect(d.sinceTotal).toBe(4); // ts >= 150：r2 r3 r4 r5
    expect(d.sinceByAction).toEqual({ recall: 1, write: 1, sync: 1, sync_up: 1 });
    // today 从 dayStart=100 起算：r6(ts=50) 不进今日
    expect(d.todayByAction).toEqual({ recall: 2, write: 1, sync: 1, sync_up: 1 });
    expect(d.lastByAction.recall).toBe(200);
    expect(d.lastByAction.write).toBe(300);
  });

  it('召回聚合与逐行手算一致；只有同时带省量+注入的才计入 sampled', () => {
    const d = digestAuditRows(rows, { since: 0, dayStart: 0 });
    expect(d.recall.count).toBe(2);
    expect(d.recall.hitsSum).toBe(4);
    expect(d.recall.savedTokens).toBe(100);
    expect(d.recall.injectedTokens).toBe(20);
    // r3 没有 saved_tokens → 不进采样
    expect(d.recall.sampledCount).toBe(1);
    expect(d.recall.sampledSaved).toBe(100);
    expect(d.recall.sampledInjected).toBe(20);
    // recallTop 按命中次数降序，计数为真实条数
    expect(d.recallTop[0]).toEqual({ mem_id: 'a', count: 2, request_id: 'r2' });
    expect(d.recallTop[1]).toEqual({ mem_id: 'b', count: 1, request_id: 'r1' });
  });

  it('bytesToday：只累 dayStart 起的行，长度等于整行序列化（2027-01-01 审计日增体积真源）', () => {
    const d = digestAuditRows(rows, { since: 150, dayStart: 100 });
    // today 行 = r1/r2/r3/r4/r5（ts>=100），r6 不进
    const expectBytes = rows
      .filter((r) => r.ts >= 100)
      .reduce((s, r) => s + JSON.stringify(r).length, 0);
    expect(d.bytesToday).toBe(expectBytes);
    const empty = digestAuditRows([], { since: 0, dayStart: 0 });
    expect(empty.bytesToday).toBe(0);
  });

  it('lastSyncTs 只认真实同步：sync + implemented=false 的占位行不算对账证据', () => {
    expect(digestAuditRows(rows, { since: 0, dayStart: 0 }).lastSyncTs).toBe(250);
    const withReal = [...rows, audit({ request_id: 'r7', action: 'sync', ts: 500, detail: { ok: true } })];
    expect(digestAuditRows(withReal, { since: 0, dayStart: 0 }).lastSyncTs).toBe(500);
  });

  it('空账本不抛错、不给 NaN', () => {
    const d = digestAuditRows([], { since: 0, dayStart: 0 });
    expect(d.total).toBe(0);
    expect(d.recallTop).toEqual([]);
    expect(d.lastSyncTs).toBe(0);
    expect(d.recent).toEqual([]);
    expect(Number.isNaN(d.recall.hitsSum)).toBe(false);  });

  // 2026-12-12：首页三面板（最近审计 / 今日概览 / TOKEN 走势）改用 digest 的当日明细
  it('今日明细口径：write 去掉质量门拦下、recall 采样累计、payload 序列与旧实现同序', () => {
    const dayStart = 1_000;
    const rows = [
      audit({ request_id: 'w1', action: 'write', ts: 1_100, detail: {} }),
      audit({ request_id: 'w2', action: 'write', ts: 1_200, detail: { action: 'filtered_l0_to_l1' } }),
      audit({ request_id: 'w3', action: 'write', ts: 200, detail: {} }), // 昨天：不计今日
      audit({ request_id: 'g1', action: 'graft', ts: 1_150, detail: {} }),
      audit({ request_id: 'c1', action: 'recall', ts: 1_300, detail: { payload_tokens: 100, injected_tokens: 80, saved_tokens: 20 } }),
      audit({ request_id: 'c2', action: 'recall', ts: 1_400, detail: { payload_tokens: 200 } }),
      audit({ request_id: 'c3', action: 'recall', ts: 1_500, detail: { payload_tokens: 300, injected_tokens: 250, saved_tokens: 50 } }),
    ];
    const d = digestAuditRows(rows, { since: 1_000, dayStart, topN: 0 });
    expect(d.today).toMatchObject({ write: 1, filtered: 1, recall: 3, graft: 1 });
    expect(d.today.sampledCount).toBe(2);
    expect(d.today.sampledSaved).toBe(70);
    expect(d.today.sampledInjected).toBe(330);
    // 与旧实现逐字同序：[...payloads].reverse().slice(-12)
    expect(d.today.recallPayloadSeries).toEqual([300, 200, 100]);
    expect(d.recent).toEqual([]);
  });

  it('recentLimit>0 才下发最近 N 行（最新在前、按列表投影截断正文）', () => {
    const rows = [
      audit({ request_id: 'a1', action: 'write', ts: 1, detail: { query: 'q'.repeat(400) } }),
      audit({ request_id: 'a2', action: 'recall', ts: 2, detail: { query: 'q2' } }),
      audit({ request_id: 'a3', action: 'llm_fallback', ts: 3, detail: { reason: 'quota' } }),
    ];
    const d = digestAuditRows(rows, { since: 0, dayStart: 0, recentLimit: 2 });
    expect(d.recent.map((a) => a.request_id)).toEqual(['a3', 'a2']);
    expect(d.total).toBe(3);
    // 投影后长字符串必须带截断标注（未取到的行不改变语义）
    const full = digestAuditRows(rows, { since: 0, dayStart: 0, recentLimit: 3 });
    expect(String((full.recent[2].detail as Record<string, unknown>).query).endsWith(TRUNCATED_MARK)).toBe(true);
  });
});
