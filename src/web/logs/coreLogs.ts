// 日志记录页（REQ-011 / P15）接真内核：审计流存内核 InMemoryStorage（append-only），
// L0 解锁走 ma.browse（真实写 l0_view 审计 → 日志流实时可见）。
// ⚠ 禁止注入演示/种子数据：日志完全来自真实操作（l0_view / 其他 audit 动作），空库即空列表。
import type { MemAgent } from '../../core/memagent/types.ts';
import type { AuditRecord } from '../../core/memagent/types.ts';
import type { StorageBackend } from '../../core/memagent/types.ts';
import { getKernel, getKernelStorage } from '../kernel.ts';
import type { LogEntry, LogForm } from './types.ts';
import { ACTION_LABEL } from './labels.ts';

interface LogsCtx {
  ma: MemAgent;
  storage: StorageBackend;
}

function getCtx(): LogsCtx {
  return { ma: getKernel(), storage: getKernelStorage() };
}

const FORMS = new Set<LogForm>(['desktop', 'web', 'mobile', 'mac', 'linux', 'cli', 'collector', 'unknown']);
const LEVELS = new Set<LogEntry['level']>(['info', 'warn', 'error']);
const ERROR_ACTIONS = new Set(['sync_fail', 'l0_auth_fail', 'login_fail', 'recall_breach']);
const WARN_ACTIONS = new Set([
  'llm_fallback', 'rerank_fallback', 'dispatch_config_fallback', 'cold_recall', 'evidence_thin',
]);

/** 审计 detail 里的值 → 一行短文本；对象/数组不展开，避免消息列重新变成 JSON */
function scalar(v: unknown): string | null {
  if (typeof v === 'string') {
    const s = v.trim();
    return s ? s : null;
  }
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  if (typeof v === 'boolean') return v ? '是' : '否';
  return null;
}

function first(d: Record<string, unknown>, keys: string[]): string | null {
  for (const k of keys) {
    const v = scalar(d[k]);
    if (v !== null) return v;
  }
  return null;
}

const DEDUP_LABEL: Record<string, string> = {
  exact_duplicate: '完全重复', duplicated: '重复', new: '新写入', similar: '相似', skip: '跳过',
};

const MODE_LABEL: Record<string, string> = {
  fact_first: '事实优先', balanced: '均衡', fast: '快速', critical: '关键', auto: '自动',
};

/** 从真实 detail 生成一条可读消息；缺字段时不用 JSON 原文，也不补假值 */
function summarize(action: string, d: Record<string, unknown>, label: string): string {
  switch (action) {
    case 'recall': {
      const hits = first(d, ['hits', 'count']);
      const ms = first(d, ['latency_ms', 'ms']);
      const mode = first(d, ['mode']);
      const hitText = hits == null ? '召回命中未记录' : `召回命中 ${hits} 条`;
      return `${hitText}${mode ? ` · ${MODE_LABEL[mode] ?? mode}` : ''}${ms ? ` · ${ms}ms` : ''}`;
    }
    case 'write': {
      const mem = first(d, ['mem_id', 'memory_id', 'duplicate_of']);
      const category = first(d, ['category']);
      const dedup = first(d, ['dedup']);
      const ms = first(d, ['cost_ms', 'ms']);
      return `写入${mem ? ` ${mem}` : ''}${category ? ` · ${category}` : ''}${dedup ? ` · ${DEDUP_LABEL[dedup] ?? dedup}` : ''}${ms ? ` · ${ms}ms` : ''}`;
    }
    case 'mcp_call': {
      const tool = first(d, ['tool', 'name']);
      const firstCall = d.first_call === true ? ' · 首调' : '';
      return `MCP ${tool ?? '调用'}${firstCall}`;
    }
    case 'log_view': {
      const count = first(d, ['count', 'rows']);
      return `日志查阅${count ? ` · ${count} 行` : ''}`;
    }
    case 'agent_probe': {
      const status = first(d, ['status', 'result']);
      const ms = first(d, ['ms', 'latency_ms']);
      return `Agent 探测${status ? ` · ${status}` : ''}${ms ? ` · ${ms}ms` : ''}`;
    }
    case 'schedule_run': {
      const task = first(d, ['task', 'name']);
      const status = first(d, ['status']);
      return `定时任务${task ? ` · ${task}` : ''}${status ? ` · ${status}` : ''}`;
    }
    case 'l0_view': {
      const mem = first(d, ['memory_id', 'mem_id']);
      return `L0 查阅${mem ? ` · ${mem}` : ''}`;
    }
    case 'sync_fail':
    case 'llm_fallback':
    case 'rerank_fallback': {
      const reason = first(d, ['reason', 'error', 'message']);
      return `${label}${reason ? ` · ${reason}` : ''}`;
    }
    default: {
      const v = first(d, ['reason', 'error', 'status', 'source', 'tool', 'task', 'count', 'mem_id', 'memory_id', 'ms']);
      return v ? `${label} · ${v}` : `${label} · 未记录详情`;
    }
  }
}

/** 真实账本的级别判定：detail.error / 失败状态 / 失败动作 → error；回退类 → warn。
 *  旧实现只认 detail.level（真实账本 0 行），把所有写失败都显示成 info。 */
function levelOf(a: AuditRecord, d: Record<string, unknown>): LogEntry['level'] {
  const raw = d.level;
  if (typeof raw === 'string' && LEVELS.has(raw as LogEntry['level'])) return raw as LogEntry['level'];
  const status = typeof d.status === 'string' ? d.status.toLowerCase() : '';
  if (d.error !== undefined && d.error !== null && d.error !== '') return 'error';
  if (d.ok === false || status === 'error' || status === 'failed' || status === 'failure') return 'error';
  if (ERROR_ACTIONS.has(a.action)) return 'error';
  if (d.warn === true || status === 'warn' || status === 'warning' || WARN_ACTIONS.has(a.action)) return 'warn';
  return 'info';
}

/** 内核审计行 → 页面 LogEntry（展示映射，列表与链路查询共用） */
export function toLogEntry(a: AuditRecord): LogEntry {
  const d = (a.detail ?? {}) as Record<string, unknown>;
  const rawMessage = scalar(d.message);
  const rawError = scalar(d.error);
  const action = String(a.action);
  const label = ACTION_LABEL[action] ?? action;
  const agent = scalar(a.agent) ?? scalar(d.agent) ?? scalar(d.source_agent) ?? undefined;
  // 端：优先行内 form；历史行缺 form 时从 detail.source 兜底（采集器写入行 source=collector）。
  // 仅当 source 命中已知 form 取值才采纳，其余仍 unknown，绝不伪造 web。
  const rowForm = a.form && FORMS.has(a.form as LogForm) ? (a.form as LogForm) : undefined;
  const srcValue = scalar(d.source);
  const sourceForm = srcValue && FORMS.has(srcValue as LogForm) ? (srcValue as LogForm) : undefined;
  const form = rowForm ?? sourceForm ?? 'unknown';
  return {
    ts: new Date(a.ts).toISOString(),
    level: levelOf(a, d),
    form,
    action: action as LogEntry['action'],
    agent,
    request_id: a.request_id,
    message: rawMessage ?? rawError ?? summarize(action, d, label),
    ref_audit: a.request_id || undefined,
    // 真实账本没有 detail.extra；整段 detail 才是详情来源（对象值在详情里显示「已记录」）
    extra: Object.keys(d).length ? d : undefined,
  };
}

/** 内核审计流 → 页面 LogEntry（展示映射） */
export async function coreLoadLogs(): Promise<LogEntry[]> {
  const { storage } = await getCtx();
  // 批次81：日志列表走只读投影（动作/时间/来源/说明/错误都在白名单）；全链路按 request_id 仍取全量
  const audits = await (storage.queryAuditLite ? storage.queryAuditLite({}) : storage.queryAudit({}));
  return audits.map(toLogEntry);
}

/**
 * 审计全链路（18.2-E / R-LOG6）：按 request_id 真查内核账本，时间升序。
 * 查无 → 空数组；内核不可达 → 原样上抛（调用方须区分「查无记录」与「查不了」，
 * 旧 modal 两者都不查、只把 request_id 印成「（真实审计记录）」。
 */
export async function coreAuditChain(requestId: string): Promise<LogEntry[]> {
  const { storage } = await getCtx();
  const audits = await storage.queryAudit({ request_id: requestId });
  return audits.map(toLogEntry).sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts));
}

/** 用已建立的连续 L0 会话真读 L0（每次查阅内核写 l0_view 审计）。
 *  - ok：有解密内容；empty：L0 层真实为空；null：会话过期/被撤销/读取失败（内核已写审计） */
export async function coreL0Browse(
  l0SessionId: string,
): Promise<{ status: 'ok' | 'empty'; sample?: string } | null> {
  const { ma } = await getCtx();
  try {
    const r = await ma.browse({ layer: 'L0', project_id: 'P1', l0_auth: { l0_session_id: l0SessionId } });
    if (!r.rows || r.rows.length === 0) return { status: 'empty' };
    return { status: 'ok', sample: r.rows[0]?.content };
  } catch {
    return null; // E_AUTH_L0 / E_L0_EXPIRED / E_L0_NO_GRANT：内核已写审计
  }
}
