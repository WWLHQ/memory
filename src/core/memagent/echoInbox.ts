// 回执收件箱（ECHO-LOOP v2 · E6 侧栏，specs/tasks/ECHO-LOOP-V2.md §4.7）：
// 与 Agent 无关的系统级只读视图——对话内回显负责「本轮看到什么」，这里负责
// 「今天谁给了回执、缺口在哪、自动动作做了什么、能不能撤销」。
//
// 数据全部来自真实审计（recall / echo_receipt / coverage_gap / echo_state / echo_action /
// auto_feedback_decision / reflection_feedback）；本模块零写入、零 I/O、不重算七段数字：
// 命中数、注入/节省 Token 直接取 recall 审计行，侧栏只做展示与分组。
import type { AuditRecord } from './types.ts';

const HOUR = 3600_000;
const DAY = 24 * HOUR;

/** 回执流窗口：今日（24h） */
export const INBOX_RECALL_WINDOW_MS = DAY;
/** 动作流水与信号窗口：30 天（与看板一致） */
export const INBOX_ACTION_WINDOW_MS = 30 * DAY;
export const INBOX_MAX_ROWS = 50;
export const INBOX_MAX_ACTIONS = 30;

export interface ReceiptInboxRow {
  recall_id: string;
  ts: number;
  project_id: string;
  client: string;
  hits: number;
  state: string | null;
  /** 回执通道（按真实回执 kind 归纳；无回执时给缺口原因，不冒充已归因） */
  channel: string;
  receipt_kinds: string[];
  /** 七段里的可核对数字（取审计原值，缺字段就不写） */
  summary: string;
}

export interface InboxActionItem {
  proposal_id: string;
  mem_id: string;
  project_id: string;
  action: string;
  tier: string;
  status: string;
  ts: number;
  undo_until: number | null;
  can_undo: boolean;
}

export interface ReceiptInboxModel {
  generated_at: number;
  recall_window_ms: number;
  action_window_ms: number;
  coverage: { recalls: number; with_receipt: number; percent: number | null };
  zero_click: { auto: number; explicit: number; percent: number | null };
  pending_undo: number;
  auto_success: { applied: number; rolled_back: number; percent: number | null };
  rows: ReceiptInboxRow[];
  actions: InboxActionItem[];
}

const KIND_CHANNEL: Record<string, string> = {
  cited: '钩子',
  session_end: '钩子',
  turn_continued: '桥接',
  detail_view: '明细页',
  text_feedback: '文字口令',
  correction: '纠错',
  downstream_overlap: '写入回溯',
};

const GAP_CHANNEL: Record<string, string> = {
  no_hook: '无钩子',
  no_bridge: '无桥接',
  expired: '过期未回执',
  cross_project: '跨项目',
  unknown_receipt: '回执不可归因',
  invalid: '回执无效',
};

function detailOf(a: AuditRecord): Record<string, unknown> {
  return (a.detail ?? {}) as Record<string, unknown>;
}

function pct(n: number, d: number): number | null {
  if (d <= 0) return null;
  return Math.round((n / d) * 1000) / 10;
}

/** 七段摘要（只拼审计里真实存在的字段；绝不补零） */
function summaryOf(detail: Record<string, unknown>, hits: number): string {
  const parts: string[] = [`命中 ${hits} 条`];
  if (typeof detail.injected_tokens === 'number') parts.push(`注入 ${detail.injected_tokens}t`);
  if (typeof detail.saved_tokens === 'number') parts.push(`省 ${detail.saved_tokens}t`);
  if (typeof detail.background_tokens === 'number' && detail.background_tokens > 0) {
    parts.push(`背景 ${detail.background_tokens}t`);
  }
  return parts.join(' · ');
}

/**
 * 构建收件箱模型（纯函数）。
 * 回执行与缺口行都按 `request_id` 对齐同一次召回；没有回执也没有缺口 = 「未上报」，
 * 如实显示为缺口（不回退成「已归因」）。
 */
export function buildReceiptInbox(
  audits: AuditRecord[], now: number,
  opts: { recallWindowMs?: number; actionWindowMs?: number } = {},
): ReceiptInboxModel {
  const recallWindow = opts.recallWindowMs ?? INBOX_RECALL_WINDOW_MS;
  const actionWindow = opts.actionWindowMs ?? INBOX_ACTION_WINDOW_MS;
  const rows = audits.filter((a) => typeof a.ts === 'number' && (a.ts as number) <= now);
  const recalls = rows
    .filter((a) => a.action === 'recall' && (a.ts as number) >= now - recallWindow)
    .sort((a, b) => (b.ts as number) - (a.ts as number));
  const receipts = rows.filter((a) => a.action === 'echo_receipt');
  const gaps = rows.filter((a) => a.action === 'coverage_gap');
  const states = rows.filter((a) => a.action === 'echo_state');

  const receiptsByRecall = new Map<string, AuditRecord[]>();
  for (const r of receipts) {
    const list = receiptsByRecall.get(r.request_id) ?? [];
    list.push(r);
    receiptsByRecall.set(r.request_id, list);
  }
  const gapByRecall = new Map<string, Record<string, unknown>>();
  for (const g of gaps) {
    const id = detailOf(g).recall_id;
    if (typeof id === 'string' && id) gapByRecall.set(id, detailOf(g));
  }
  const stateByRecall = new Map<string, string>();
  for (const s of states) {
    const st = detailOf(s).state;
    if (typeof st === 'string' && st) stateByRecall.set(s.request_id, st);
  }

  const inboxRows: ReceiptInboxRow[] = recalls.slice(0, INBOX_MAX_ROWS).map((a) => {
    const d = detailOf(a);
    const hits = Array.isArray(d.mems) ? d.mems.length : (typeof d.hits === 'number' ? d.hits : 0);
    const rl = receiptsByRecall.get(a.request_id) ?? [];
    const kinds = rl.map((x) => String(detailOf(x).kind ?? '')).filter(Boolean);
    const gap = gapByRecall.get(a.request_id);
    const gapReason = gap && typeof gap.reason === 'string' ? gap.reason : '';
    const channel = kinds.length
      ? [...new Set(kinds.map((k) => KIND_CHANNEL[k] ?? k))].join(' / ')
      : (gapReason && GAP_CHANNEL[gapReason]) || (hits === 0 ? '静默（零命中）' : '未上报');
    return {
      recall_id: a.request_id,
      ts: a.ts as number,
      project_id: typeof a.project_id === 'string' ? a.project_id : '',
      client: typeof d.client === 'string' && d.client ? d.client : 'unknown',
      hits,
      state: stateByRecall.get(a.request_id) ?? null,
      channel,
      receipt_kinds: [...new Set(kinds)],
      summary: summaryOf(d, hits),
    };
  });

  const withReceipt = recalls.filter((a) => receiptsByRecall.has(a.request_id)).length;
  const autoDecisions = rows.filter((a) => a.action === 'auto_feedback_decision'
    && (a.ts as number) >= now - actionWindow);
  const auto = autoDecisions.filter((a) => detailOf(a).decision === 'confirm').length;
  const explicit = rows.filter((a) => a.action === 'reflection_feedback'
    && (detailOf(a).event as { signal?: unknown } | undefined)?.signal === 'explicit'
    && (a.ts as number) >= now - actionWindow).length;

  const actions = rows
    .filter((a) => a.action === 'echo_action' && (a.ts as number) >= now - actionWindow)
    .sort((a, b) => (b.ts as number) - (a.ts as number));
  const applied = actions.filter((a) => detailOf(a).status === 'applied');
  const rolled = actions.filter((a) => detailOf(a).status === 'rolled_back');
  const items: InboxActionItem[] = actions.slice(0, INBOX_MAX_ACTIONS).map((a) => {
    const d = detailOf(a);
    const plan = d.rollback_plan as { undo_until?: unknown } | undefined;
    const undoUntil = typeof plan?.undo_until === 'number' ? plan.undo_until : null;
    const status = String(d.status ?? '');
    return {
      proposal_id: String(d.proposal_id ?? ''),
      mem_id: String(d.mem_id ?? ''),
      project_id: typeof a.project_id === 'string' ? a.project_id : '',
      action: String(d.action ?? ''),
      tier: String(d.tier ?? ''),
      status,
      ts: a.ts as number,
      undo_until: undoUntil,
      can_undo: status === 'applied' && undoUntil !== null && undoUntil > now && d.tier !== 'T2',
    };
  });
  const pendingUndo = actions.filter((a) => {
    const d = detailOf(a);
    const plan = d.rollback_plan as { undo_until?: unknown } | undefined;
    return d.status === 'applied' && d.tier !== 'T2'
      && typeof plan?.undo_until === 'number' && plan.undo_until > now;
  }).length;

  return {
    generated_at: now,
    recall_window_ms: recallWindow,
    action_window_ms: actionWindow,
    coverage: { recalls: recalls.length, with_receipt: withReceipt, percent: pct(withReceipt, recalls.length) },
    zero_click: { auto, explicit, percent: pct(auto, auto + explicit) },
    pending_undo: pendingUndo,
    auto_success: {
      applied: applied.length, rolled_back: rolled.length,
      percent: applied.length > 0 ? Math.round(((applied.length - rolled.length) / applied.length) * 1000) / 10 : null,
    },
    rows: inboxRows,
    actions: items,
  };
}
