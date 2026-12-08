import { describe, expect, it } from 'vitest';
import { computeReflectSlo, REFLECT_SLO_REQUIRED_DAYS } from '../reflectionSlo.ts';
import type { ReflectRunRecord } from '../reflectionStore.ts';
import type { AuditRecord } from '../types.ts';

const NOW = Date.UTC(2026, 11, 8, 4, 0);
const DAY = 86_400_000;

function reflectAudit(ts: number, detail: Record<string, unknown>): AuditRecord {
  return { request_id: `req_${ts}_${String(detail.code ?? 'ok')}`, action: 'reflect', ts, project_id: 'P1', detail } as AuditRecord;
}

function success(ts: number, latency = 1_000, budget: 'low' | 'medium' | 'high' = 'medium'): AuditRecord {
  return reflectAudit(ts, { ok: true, latency_ms: latency, usage: { budget_level: budget } });
}

function run(createdAt: number): ReflectRunRecord {
  return { request_id: `run_${createdAt}`, created_at: createdAt, status: 'ok', budget_level: 'medium' } as unknown as ReflectRunRecord;
}

describe('S6 SLO 面板：样本不足与不可用不得冒充达标', () => {
  it('窗口内没有任何数据 → 指标 insufficient_data、观察 insufficient_data、判定 observe', () => {
    const report = computeReflectSlo({ audits: [], runs: [], approvals: [], now: NOW });
    expect(report.verdict).toBe('observe');
    expect(report.observation.state).toBe('insufficient_data');
    expect(report.observation.days_observed).toBe(0);
    expect(report.indicators.every((i) => i.status !== 'ok')).toBe(true);
    expect(report.indicators.find((i) => i.key === 'availability')!.value).toBeNull();
    expect(report.indicators.find((i) => i.key === 'writeback_rollback')!.status).toBe('unavailable');
  });

  it('可用性排除参数/策略拒绝：关闭总开关不会把可用性打成 0', () => {
    const report = computeReflectSlo({
      audits: [
        success(NOW - 1_000),
        reflectAudit(NOW - 2_000, { ok: false, code: 'REFLECT_DISABLED' }),
        reflectAudit(NOW - 3_000, { ok: false, code: 'INVALID_ARGUMENT' }),
      ],
      runs: [], approvals: [], now: NOW,
    });
    const indicator = report.indicators.find((i) => i.key === 'availability')!;
    expect(indicator.samples).toBe(1);
    expect(indicator.value).toBe(1);
    expect(indicator.status).toBe('ok');
  });

  it('真实失败计入可用性并按阈值告警；引用非法任意一条即 alert', () => {
    const report = computeReflectSlo({
      audits: [
        success(NOW - 1_000), success(NOW - 2_000), success(NOW - 3_000),
        reflectAudit(NOW - 4_000, { ok: false, code: 'LLM_UNAVAILABLE' }),
        reflectAudit(NOW - 5_000, { ok: false, code: 'CITATION_INVALID' }),
      ],
      runs: [], approvals: [], now: NOW,
    });
    expect(report.indicators.find((i) => i.key === 'availability')!.status).toBe('alert');
    expect(report.indicators.find((i) => i.key === 'citation_invalid')!.value).toBe(1);
    expect(report.verdict).toBe('alert');
    expect(report.alerts.join('；')).toContain('引用非法');
  });

  it('P95 只取 medium 成功审计的延迟；超过 30s 才 alert', () => {
    const slow = computeReflectSlo({
      audits: [success(NOW - 1_000, 25_000, 'medium')],
      runs: [], approvals: [], now: NOW,
    });
    expect(slow.indicators.find((i) => i.key === 'p95_latency_medium')!.status).toBe('warn');
    const worse = computeReflectSlo({
      audits: [success(NOW - 1_000, 31_000, 'medium')],
      runs: [], approvals: [], now: NOW,
    });
    expect(worse.indicators.find((i) => i.key === 'p95_latency_medium')!.status).toBe('alert');
    const other = computeReflectSlo({
      audits: [success(NOW - 1_000, 60_000, 'high')],
      runs: [], approvals: [], now: NOW,
    });
    expect(other.indicators.find((i) => i.key === 'p95_latency_medium')!.status).toBe('insufficient_data');
  });

  it('写回孤儿率与审批过期率按告警线生效；端口缺失报 unavailable 不补 0', () => {
    const report = computeReflectSlo({
      audits: [success(NOW - 1_000)],
      runs: [],
      approvals: [
        { issued_at: NOW - DAY, expires_at: NOW - 1, consumed_at: null },
        { issued_at: NOW - DAY, expires_at: NOW + DAY, consumed_at: NOW - 100 },
      ],
      signals: { writeback: { consumed: 100, orphaned: 6 }, stale_blocked: 2 },
      now: NOW,
    });
    expect(report.indicators.find((i) => i.key === 'writeback_rollback')!.status).toBe('alert');
    expect(report.indicators.find((i) => i.key === 'approval_expired')!.value).toBe(0.5);
    expect(report.indicators.find((i) => i.key === 'approval_expired')!.status).toBe('alert');
    expect(report.indicators.find((i) => i.key === 'stale_leak')!.basis).toContain('拦截 2 条');

    const missing = computeReflectSlo({ audits: [success(NOW - 1_000)], runs: [], approvals: null, now: NOW });
    expect(missing.indicators.find((i) => i.key === 'approval_expired')!.status).toBe('unavailable');
  });

  it('观察满 7 天且六项均达标才 pass；不足 7 天即便全绿也只能 observe', () => {
    const allGood = {
      audits: [success(NOW - REFLECT_SLO_REQUIRED_DAYS * DAY)],
      runs: [run(NOW - REFLECT_SLO_REQUIRED_DAYS * DAY)],
      approvals: Array.from({ length: 10 }, () => ({
        issued_at: NOW - DAY, expires_at: NOW + DAY, consumed_at: NOW - 1_000,
      })),
      signals: { writeback: { consumed: 10, orphaned: 0 }, stale_blocked: 0 },
      now: NOW,
    };
    const ready = computeReflectSlo(allGood);
    expect(ready.observation.state).toBe('ready');
    expect(ready.indicators.every((i) => i.status === 'ok')).toBe(true);
    expect(ready.verdict).toBe('pass');

    const fresh = computeReflectSlo({
      ...allGood,
      audits: [success(NOW - 2 * DAY)],
      runs: [run(NOW - 2 * DAY)],
    });
    expect(fresh.observation.state).toBe('observing');
    expect(fresh.verdict).toBe('observe');
  });
});
