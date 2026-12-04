// 净化生长页 · 概览/使用审计共用的真实活动投影（只搬运账本字段，不补零、不造事件）。
import type { EvolutionTimelineEntry } from './evolutionTimeline.ts';
import type { GrowthAuditEntry, RegressionRecord, ScheduleItem } from './types.ts';
import { GROWTH_EVENT_LABEL } from './GrowthPanels.tsx';

export type ActivityKind = 'dedup' | 'regress' | 'evolve' | 'schedule';

export interface ActivityRow {
  id: string;
  ts: number;
  kind: ActivityKind;
  title: string;
  result: string;
  target: string;
  requestId: string;
}

const REGRESSION_RESULT: Record<RegressionRecord['kind'], string> = {
  insufficient_samples: '样本不足',
  not_adopted: '未采纳',
  adopted: '已采纳',
};

const REGRESSION_TARGET: Record<RegressionRecord['kind'], string> = {
  insufficient_samples: '判重窗口',
  not_adopted: '判重权重',
  adopted: '判重权重',
};

export function activityRows(
  growthAudit: GrowthAuditEntry[],
  regression: RegressionRecord[],
  timeline: EvolutionTimelineEntry[],
  schedule: ScheduleItem[],
): ActivityRow[] {
  const rows: ActivityRow[] = [];

  for (const e of growthAudit) {
    const title = GROWTH_EVENT_LABEL[e.event] ?? '未登记事件';
    const kind: ActivityKind = /recall|feedback|evolution/i.test(e.event)
      ? 'evolve'
      : /threshold|keyword|decay|index/i.test(e.event)
        ? 'dedup'
        : 'evolve';
    rows.push({
      id: `growth-${e.requestId ?? e.at}-${e.event}`,
      ts: e.at,
      kind,
      title,
      result: e.action || '已记录',
      target: 'growth:v1',
      requestId: e.requestId ?? '账本未带',
    });
  }

  for (const r of regression) {
    const f1 = r.before && r.after ? `F1 ${r.before.f1.toFixed(3)} → ${r.after.f1.toFixed(3)}` : 'F1 未记录';
    rows.push({
      id: `reg-${r.requestId}-${r.ts}`,
      ts: r.ts,
      kind: 'regress',
      title: '权重回归',
      result: `${REGRESSION_RESULT[r.kind]} · ${f1}`,
      target: REGRESSION_TARGET[r.kind],
      requestId: r.requestId,
    });
  }

  for (const t of timeline) {
    rows.push({
      id: `evo-${t.requestId}-${t.ts}`,
      ts: t.ts,
      kind: 'evolve',
      title: t.family === 'recall_weights' ? '召回权重进化' : '进化轮',
      result: t.decision,
      target: t.phase === 'rollback' ? '回诊' : '进化',
      requestId: t.requestId,
    });
  }

  for (const s of schedule) {
    if (!s.run) continue;
    rows.push({
      id: `sched-${s.key}-${s.run.ts}`,
      ts: s.run.ts,
      kind: 'schedule',
      title: s.label,
      result: s.run.status === 'ok' ? '成功' : s.run.status === 'error' ? '失败' : '跳过',
      target: s.cron,
      requestId: `schedule_run:${s.key}`,
    });
  }

  return rows.sort((a, b) => b.ts - a.ts);
}
