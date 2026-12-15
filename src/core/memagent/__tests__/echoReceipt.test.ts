// E0 · ERP-1 回执协议验收（V2-1 / V2-2 / V2-3）。
// 覆盖：确定性签发、幂等、过期零写入、跨项目拒绝、cited 序号映射、隐私（不落回答原文）。
// 变异点（C 闸门会临时改这些判定并确认本文件红灯）：
//  · 去掉幂等键比较 → 重复上报不再 duplicate；
//  · 去掉过期判断 → 过期回执被接受；
//  · 把 payload 原文写进审计 → 隐私断言失败。
import { describe, expect, it } from 'vitest';
import { InMemoryStorage } from '../storage.ts';
import {
  ECHO_RECEIPT_TTL_MS, consumeEchoReceipt, hitsDigest, issueEchoReceipt, makeReceiptId, signalPolicyOf,
  type EchoReceipt,
} from '../echoReceipt.ts';

const NOW = Date.UTC(2026, 11, 15, 10, 0, 0);
const PROJECT = 'P1';

async function seedRecall(storage: InMemoryStorage, recallId = 'req_recall_1', ts = NOW, extra: Record<string, unknown> = {}) {
  await storage.appendAudit({
    request_id: recallId,
    action: 'recall',
    project_id: PROJECT,
    ts,
    detail: {
      query: '回执协议验证',
      hits: 2,
      mems: ['mem_a', 'mem_b'],
      evidence_objects: [
        { mem_id: 'mem_a', version: 3, content_hash: 'h1' },
        { mem_id: 'mem_b', version: 1, content_hash: 'h2' },
      ],
      evidence_thin: false,
      injected_tokens: 100,
      ...extra,
    },
  });
}

function issued(recallId = 'req_recall_1'): EchoReceipt {
  return issueEchoReceipt({
    recallId,
    projectId: PROJECT,
    hits: [{ mem_id: 'mem_a', version: 3 }, { mem_id: 'mem_b', version: 1 }],
    now: NOW,
  });
}

describe('ERP-1 签发：确定性', () => {
  it('同一 recall_id 回执 id 恒等；命中摘要与顺序无关', () => {
    expect(makeReceiptId('req_x')).toBe(makeReceiptId('req_x'));
    expect(makeReceiptId('req_x')).not.toBe(makeReceiptId('req_y'));
    const a = hitsDigest(PROJECT, [{ mem_id: 'm1', version: 1 }, { mem_id: 'm2', version: 2 }]);
    const b = hitsDigest(PROJECT, [{ mem_id: 'm2', version: 2 }, { mem_id: 'm1', version: 1 }]);
    expect(a).toBe(b);
    expect(a).not.toBe(hitsDigest('P2', [{ mem_id: 'm1', version: 1 }, { mem_id: 'm2', version: 2 }]));
  });

  it('回执字段：一对一、2h 过期、未命中为 silent', () => {
    const r = issued();
    expect(r.recall_id).toBe('req_recall_1');
    expect(r.receipt_id).toBe(makeReceiptId('req_recall_1'));
    expect(r.expires_at - r.issued_at).toBe(ECHO_RECEIPT_TTL_MS);
    expect(r.signal_policy).toBe('auto');
    expect(signalPolicyOf(0, false)).toBe('silent');
    expect(signalPolicyOf(2, true)).toBe('ask');
  });
});

describe('ERP-1 消费：幂等 / 过期 / 跨项目 / 隐私', () => {
  it('首次 accepted，重复上报 duplicate 且只计一次（V2-1）', async () => {
    const storage = new InMemoryStorage();
    await seedRecall(storage);
    const r = issued();
    const first = await consumeEchoReceipt(storage, {
      receipt_id: r.receipt_id, recall_id: r.recall_id, kind: 'cited', cited: [1],
      payload: { answer_hash: 'a'.repeat(32), overlap_bits: 5 },
    }, NOW + 1000);
    expect(first.status).toBe('accepted');
    expect(first.cited).toEqual(['mem_a']);
    const second = await consumeEchoReceipt(storage, {
      receipt_id: r.receipt_id, recall_id: r.recall_id, kind: 'cited', cited: [1],
      payload: { answer_hash: 'a'.repeat(32), overlap_bits: 5 },
    }, NOW + 2000);
    expect(second.status).toBe('duplicate');
    const audits = await storage.queryAudit({ action: 'echo_receipt' });
    expect(audits.length).toBe(1);
  });

  it('载荷不同 → 幂等键不同，可再计一次', async () => {
    const storage = new InMemoryStorage();
    await seedRecall(storage);
    const r = issued();
    const a = await consumeEchoReceipt(storage, {
      receipt_id: r.receipt_id, recall_id: r.recall_id, kind: 'cited', cited: [2],
      payload: { answer_hash: 'b'.repeat(32) },
    }, NOW + 1000);
    const b = await consumeEchoReceipt(storage, {
      receipt_id: r.receipt_id, recall_id: r.recall_id, kind: 'cited', cited: [2],
      payload: { answer_hash: 'c'.repeat(32) },
    }, NOW + 2000);
    expect(a.status).toBe('accepted');
    expect(b.status).toBe('accepted');
  });

  it('过期回执 → expired 且零写入（V2-2）', async () => {
    const storage = new InMemoryStorage();
    await seedRecall(storage);
    const r = issued();
    const res = await consumeEchoReceipt(storage, {
      receipt_id: r.receipt_id, recall_id: r.recall_id, kind: 'cited', cited: [1],
    }, NOW + ECHO_RECEIPT_TTL_MS + 1);
    expect(res.status).toBe('expired');
    expect((await storage.queryAudit({ action: 'echo_receipt' })).length).toBe(0);
  });

  it('跨项目回执 → cross_project 且零写入', async () => {
    const storage = new InMemoryStorage();
    await seedRecall(storage);
    const r = issued();
    const res = await consumeEchoReceipt(storage, {
      receipt_id: r.receipt_id, recall_id: r.recall_id, kind: 'cited', project_id: 'P9', cited: [1],
    }, NOW + 1000);
    expect(res.status).toBe('cross_project');
    expect((await storage.queryAudit({ action: 'echo_receipt' })).length).toBe(0);
  });

  it('未知回执（无对应 recall 审计 / id 对不上）→ unknown_receipt', async () => {
    const storage = new InMemoryStorage();
    const missing = await consumeEchoReceipt(storage, {
      receipt_id: makeReceiptId('req_missing'), recall_id: 'req_missing', kind: 'cited',
    }, NOW);
    expect(missing.status).toBe('unknown_receipt');
    await seedRecall(storage);
    const mismatched = await consumeEchoReceipt(storage, {
      receipt_id: makeReceiptId('other_recall'), recall_id: 'req_recall_1', kind: 'cited',
    }, NOW + 1000);
    expect(mismatched.status).toBe('unknown_receipt');
  });

  it('cited 越界/不认识的 mem_id → invalid，不猜', async () => {
    const storage = new InMemoryStorage();
    await seedRecall(storage);
    const r = issued();
    const res = await consumeEchoReceipt(storage, {
      receipt_id: r.receipt_id, recall_id: r.recall_id, kind: 'cited', cited: [9],
    }, NOW + 1000);
    expect(res.status).toBe('invalid');
    expect(res.reason).toBe('cited_unknown');
  });

  it('审计不含回答原文，只落哈希与编号（V2-3）', async () => {
    const storage = new InMemoryStorage();
    await seedRecall(storage);
    const r = issued();
    const secret = '这是回答正文，绝不能进审计';
    await consumeEchoReceipt(storage, {
      receipt_id: r.receipt_id, recall_id: r.recall_id, kind: 'cited', cited: ['mem_b'],
      payload: { answer: secret, overlap_bits: 7, answer_hash: 'd'.repeat(64) },
    }, NOW + 1000);
    const audits = await storage.queryAudit({ action: 'echo_receipt' });
    expect(audits.length).toBe(1);
    const text = JSON.stringify(audits[0].detail);
    expect(text).not.toContain(secret);
    expect(text).not.toContain('answer"');
    expect(audits[0].detail.payload_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(audits[0].detail.cited).toEqual(['mem_b']);
  });

  it('kind 非法 → invalid，零写入', async () => {
    const storage = new InMemoryStorage();
    await seedRecall(storage);
    const r = issued();
    const res = await consumeEchoReceipt(storage, {
      receipt_id: r.receipt_id, recall_id: r.recall_id, kind: 'delete_everything',
    }, NOW + 1000);
    expect(res.status).toBe('invalid');
    expect((await storage.queryAudit({ action: 'echo_receipt' })).length).toBe(0);
  });
});
