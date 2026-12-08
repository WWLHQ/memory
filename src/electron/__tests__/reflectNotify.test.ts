// S5-H15（2026-12-08）：反思通知投递端 —— 幂等入队、未配置不投递、失败退避与终态。
// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { InMemoryStorage } from '../../core/memagent/storage.ts';
import { PARAMS_PREF_PREFIX } from '../../core/memagent/paramsSnapshot.ts';
import { buildReflectNotifyEvent } from '../../core/memagent/reflectionNotify.ts';
import { createReflectNotifier } from '../reflectNotify.ts';
import type { Memory } from '../../core/memagent/types.ts';

const EVENT = buildReflectNotifyEvent({
  request_id: 'r1', project_id: 'P1', conclusions: 2, conflicts: 0, evidence_used: 3,
  answer_truncated: false, created_at: 1000,
});

function paramsRow(webhook: string): Memory {
  return {
    mem_id: 'params_h15', project_id: 'P_SYSTEM', user_id: 'system',
    enterprise_id: 'e1', team_id: 't1',
    category: 'preference', layer: 'L1',
    content: `${PARAMS_PREF_PREFIX}${JSON.stringify({ cfg: { reflect: { webhook_url: webhook } }, kbs: [], dev: {} })}`,
    decay_class: 'hot', pinned: true, locked: false, version: 1, created_at: 1, updated_at: 1,
  };
}

describe('S5-H15 reflect notifier', () => {
  let filePath: string;
  let storage: InMemoryStorage;
  let now: number;

  beforeEach(() => {
    filePath = join(tmpdir(), `reflect-notify-${randomUUID()}.jsonl`);
    storage = new InMemoryStorage();
    now = 10_000;
  });

  afterEach(() => {
    try { rmSync(filePath, { force: true }); } catch { /* 忽略 Windows 句柄占用 */ }
  });

  function make(fetchImpl: typeof fetch, maxAttempts = 3) {
    return createReflectNotifier({ filePath, storage, now: () => now, fetchImpl, maxAttempts });
  }

  it('同一 event_id 重复入队只留一行（幂等）；未配置地址不投递也不消耗重试', async () => {
    const n = make(async () => new Response('', { status: 200 }));
    expect(await n.enqueue(EVENT)).toBe(true);
    expect(await n.enqueue(EVENT)).toBe(true);
    expect(n.list()).toHaveLength(1);
    expect(await storage.queryAudit({ action: 'reflect_notify' })).toHaveLength(1);

    const r = await n.sweep();
    expect(r).toMatchObject({ not_configured: true, delivered: 0 });
    expect(n.list()[0]).toMatchObject({ status: 'pending', attempts: 0 });
    expect(readFileSync(filePath, 'utf8')).toContain('reflect_completed:r1');
  });

  it('配置地址后投递成功 → delivered，正文只含元数据', async () => {
    await storage.putMemory(paramsRow('https://example.com/hook'));
    let body = '';
    const n = make(async (_url, init) => {
      body = String(init?.body ?? '');
      return new Response(null, { status: 204 });
    });
    await n.enqueue(EVENT);
    const r = await n.sweep();
    expect(r).toMatchObject({ delivered: 1, retried: 0, failed: 0, not_configured: false });
    expect(n.list()[0].status).toBe('delivered');
    expect(JSON.parse(body)).toMatchObject({ event: 'reflect_completed', request_id: 'r1', conclusions: 2 });
    expect(body).not.toContain('密钥');
  });

  it('失败按退避重试，达到上限转 failed 且仍可查', async () => {
    await storage.putMemory(paramsRow('https://example.com/hook'));
    const n = make(async () => { throw new Error('ECONNREFUSED'); }, 2);
    await n.enqueue(EVENT);

    const first = await n.sweep();
    expect(first).toMatchObject({ retried: 1, failed: 0 });
    expect(n.list()[0].attempts).toBe(1);
    const nextAt = n.list()[0].next_at;
    expect(nextAt).toBeGreaterThan(now);

    now = nextAt;
    const second = await n.sweep();
    expect(second).toMatchObject({ retried: 0, failed: 1 });
    expect(n.list()[0]).toMatchObject({ status: 'failed', attempts: 2 });
    expect(n.list()[0].last_error).toContain('ECONNREFUSED');
    expect((await storage.queryAudit({ action: 'reflect_notify' }))
      .filter((a) => a.detail.status === 'failed')).toHaveLength(1);
  });
});
