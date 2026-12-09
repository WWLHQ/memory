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

/** 动作代号 → 人话（页面「审结」列不再露出 apply_recall_weights 这类内部名） */
const ACTION_TEXT: Record<string, string> = {
  apply_recall_weights: '采纳召回权重建议',
  enable_feedback_downgrade: '启用拒绝降档',
  disable_feedback_downgrade: '停用拒绝降档',
  save_evolution_settings: '保存进化设置',
  save_growth_config: '保存判重参数',
  weight_tuned: '采纳权重调优',
  keyword_refined: '精炼关键词规则',
};

/**
 * 2026-12-09 修：真实账本里的旧 growth_op 条目可能没有 action 字段（只有 event/at），
 * 直接调 startsWith 会让整页渲染崩溃成白屏。缺失/非字符串一律按「已记录」处理，不猜动作。
 */
function actionText(action: unknown): string {
  const a = typeof action === 'string' ? action : '';
  if (!a) return '已记录';
  if (ACTION_TEXT[a]) return ACTION_TEXT[a];
  if (a.startsWith('toggle_')) return `切换调度（${a.slice(7)}）`;
  return '已记录';
}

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
      result: actionText(e.action),
      target: '本机配置',
      requestId: e.requestId ?? '账本未带',
    });
  }

  for (const r of regression) {
    const hasF1 = Number.isFinite(r.before?.f1) && Number.isFinite(r.after?.f1);
    const f1 = hasF1 ? `F1 ${r.before!.f1.toFixed(3)} → ${r.after!.f1.toFixed(3)}` : 'F1 未记录';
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
