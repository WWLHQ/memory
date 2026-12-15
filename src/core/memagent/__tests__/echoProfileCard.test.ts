// E6 · 用户/项目画像（specs/tasks/ECHO-LOOP-V2.md §7.4）：
// 默认关零 I/O；只收「有 S3 采用 / S10 纠错证据 + 效用达标」的偏好与决策记忆；
// 每周一条 append-only 审计，读侧只取最新。
import { describe, expect, it } from 'vitest';
import { InMemoryStorage } from '../storage.ts';
import type { AuditRecord, Memory } from '../types.ts';
import {
  buildUserProfile, deriveUserProfile, PROFILE_DERIVE_INTERVAL_MS, readLatestUserProfile,
} from '../echoProfileCard.ts';

const DAY = 24 * 3600_000;
const NOW = 1_800_000_000_000;

function mem(over: Partial<Memory> = {}): Memory {
  return {
    mem_id: 'm1', project_id: 'P1', enterprise_id: 'e1', team_id: 't1',
    category: 'preference', layer: 'L2', content: '偏好在早上处理复杂代码评审',
    decay_class: 'warm', pinned: false, locked: false, version: 1,
    created_at: NOW - 3 * DAY, ...over,
  };
}

function audit(over: Partial<AuditRecord> & { detail?: Record<string, unknown> }): AuditRecord {
  return { request_id: `r-${Math.random().toString(36).slice(2, 8)}`, action: 'recall', ts: NOW - DAY, project_id: 'P1', ...over } as AuditRecord;
}

const graft = (memId: string, ts = NOW - DAY): AuditRecord => audit({
  action: 'write', ts, detail: { graft_to: memId },
});
/** utility 需要 ≥3 条独立信号才投影（UTILITY_MIN_INDEPENDENT），画像用例统一给 3 次采用 */
const grafts = (memId: string): AuditRecord[] => [
  graft(memId, NOW - DAY), graft(memId, NOW - 2 * DAY), graft(memId, NOW - 3 * DAY),
];

describe('E6 · buildUserProfile 入选门槛', () => {
  it('有 S3 采用证据 + 效用达标 → 进画像（带 adopted 与证据 id）', () => {
    const snap = buildUserProfile({
      memories: [mem()],
      audits: [...grafts('m1'), audit({ request_id: 'rc1', detail: { mems: ['m1'] } })],
      now: NOW, minUtility: 0.3,
    });
    expect(snap.cards).toHaveLength(1);
    expect(snap.cards[0].statements[0]).toMatchObject({
      mem_id: 'm1', category: 'preference', adopted: 3, corrected: 0,
    });
    expect(snap.cards[0].statements[0].last_recalled_at).toBe(NOW - DAY);
    expect(snap.evidence_rule).toBe('S3_adopt / S10_correct');
  });

  it('非偏好/决策类、无 S3·S10 证据、效用不足 → 都不进画像', () => {
    const facts = buildUserProfile({ memories: [mem({ category: 'fact' })], audits: grafts('m1'), now: NOW, minUtility: 0.3 });
    expect(facts.cards).toHaveLength(0);
    // 只有 S5（明细页查看）等独立信号、但没有 S3 采用 / S10 纠错：效用再高也不进画像
    const noEvidence = buildUserProfile({
      memories: [mem()],
      audits: [
        audit({ request_id: 'rc-view', ts: NOW - DAY, detail: { mems: ['m1'] } }),
        ...[1, 2, 3].map((i) => audit({
          request_id: 'rc-view', action: 'echo_receipt', ts: NOW - i * 3600_000,
          detail: { kind: 'detail_view' },
        })),
      ],
      now: NOW, minUtility: 0.01,
    });
    expect(noEvidence.cards).toHaveLength(0);
    const lowUtility = buildUserProfile({ memories: [mem()], audits: grafts('m1'), now: NOW, minUtility: 0.99 });
    expect(lowUtility.cards).toHaveLength(0);
  });

  it('纠错（S10）与采用（S3）并存时两条证据都进画像', () => {
    const snap = buildUserProfile({
      memories: [mem({ category: 'decision' })],
      audits: [...grafts('m1'), audit({ request_id: 'rc1', detail: { mems: ['m1'] } }),
        audit({ request_id: 'rc1', action: 'echo_receipt', detail: { kind: 'correction', cited: ['m1'] } })],
      now: NOW, minUtility: 0.01,
    });
    expect(snap.cards[0].statements[0]).toMatchObject({ corrected: 1, adopted: 3, category: 'decision' });
  });
});

describe('E6 · deriveUserProfile：默认关零 I/O、周闸门、落审计', () => {
  it('disabled → off 且不写任何审计', async () => {
    const storage = new InMemoryStorage();
    await storage.putMemory(mem());
    const before = (await storage.queryAudit({})).length;
    const r = await deriveUserProfile(storage, { now: NOW, enabled: false });
    expect(r.status).toBe('off');
    expect((await storage.queryAudit({})).length).toBe(before);
  });

  it('首次写入；1 天后 skipped；8 天后追加第二版；读侧取最新', async () => {
    const storage = new InMemoryStorage();
    await storage.putMemory(mem());
    for (const row of grafts('m1')) await storage.appendAudit(row);
    const first = await deriveUserProfile(storage, { now: NOW, enabled: true, minUtility: 0.3 });
    expect(first.status).toBe('written');
    expect(first.snapshot!.cards).toHaveLength(1);
    expect((await storage.queryAudit({ action: 'echo_profile_card' })).length).toBe(1);

    const skipped = await deriveUserProfile(storage, { now: NOW + DAY, enabled: true, minUtility: 0.3 });
    expect(skipped.status).toBe('skipped');
    expect(skipped.reason).toContain('weekly_not_due');

    const second = await deriveUserProfile(storage, { now: NOW + PROFILE_DERIVE_INTERVAL_MS + DAY, enabled: true, minUtility: 0.3 });
    expect(second.status).toBe('written');
    const rows = await storage.queryAudit({ action: 'echo_profile_card' });
    expect(rows).toHaveLength(2);
    const latest = await readLatestUserProfile(storage);
    expect(latest!.generated_at).toBe(NOW + PROFILE_DERIVE_INTERVAL_MS + DAY);
  });

  it('没有任何合格证据 → empty，不写画像审计（避免空卡污染）', async () => {
    const storage = new InMemoryStorage();
    await storage.putMemory(mem({ category: 'fact' }));
    const r = await deriveUserProfile(storage, { now: NOW, enabled: true });
    expect(r.status).toBe('empty');
    expect(await storage.queryAudit({ action: 'echo_profile_card' })).toHaveLength(0);
  });
});
