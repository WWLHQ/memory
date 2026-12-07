// 审计日志页（REQ-006 / P11）接真内核：审计流存内核 InMemoryStorage（append-only），
// 查询经 storage.queryAudit（§3.2 全动作可查）。⚠ 禁止注入演示/种子数据：
// 审计完全来自真实操作（内核写账本）；空库即空列表。
import type { AuditAction as CoreAuditAction, AuditQueryFilter, AuditRecord, MemAgent } from '../../core/memagent/types.ts';
import type { StorageBackend } from '../../core/memagent/types.ts';
import { resolveEvidenceThin } from '../../core/memagent/evidenceThin.ts';
import { getKernel, getKernelStorage } from '../kernel.ts';
import type { AuditEntry, AuditFilter } from './types.ts';

interface AuditCtx {
  ma: MemAgent;
  storage: StorageBackend;
}

function getCtx(): AuditCtx {
  return { ma: getKernel(), storage: getKernelStorage() };
}

/** 只取真实出现的字符串；空白不当作值 */
function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

/** 只取有限数字；0 是真实值，保留 */
function fin(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

function firstStr(d: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const v = str(d[key]);
    if (v) return v;
  }
  return undefined;
}

function firstNum(d: Record<string, unknown>, keys: string[]): number | undefined {
  for (const key of keys) {
    const v = fin(d[key]);
    if (v !== undefined) return v;
  }
  return undefined;
}

/** 动作 → 对象类型（仅用于展示；detail 明确给出 resource_type 时以真实值为准） */
function inferredResourceType(action: string): string {
  if (['write', 'verify', 'dispute', 'archive', 'ban', 'merge', 'graft', 'memory_op', 'recall', 'cold_recall', 'filtered_l0_to_l1'].includes(action)) return 'memory';
  if (['recall_skip', 'recall_breach', 'rerank_on', 'rerank_fallback', 'mode_dispatch', 'mode_feedback', 'dispatch_config_applied', 'dispatch_config_fallback', 'depth_guard', 'conflict_arbitrated', 'mode_fallback', 'evidence_thin'].includes(action)) return 'recall';
  if (action.startsWith('l0_')) return 'l0';
  if (action === 'security_change') return 'policy';
  if (action.startsWith('agent_') || action === 'auto_bind' || action === 'unbound' || action === 'agent_probe') return 'agent';
  if (action === 'log_view') return 'log';
  if (action.startsWith('mcp_')) return 'mcp';
  if (action === 'schedule_run') return 'schedule';
  return '';
}

/** 真实对象 id：只从 detail 已有字段取，取不到留空（页面显示「未记录」） */
function resourceIdOf(action: string, d: Record<string, unknown>): string {
  const direct = firstStr(d, ['mem_id', 'resource_id', 'grant_id', 'auth_id', 'id', 'task', 'tool', 'layer', 'applied_mode', 'mode', 'agent']);
  if (direct) return direct;
  const mems = Array.isArray(d.mems) ? d.mems : [];
  for (const v of mems) {
    if (typeof v === 'string' && v.trim()) return v;
  }
  if (action === 'agent_probe') return firstStr(d, ['agent', 'source_agent']) ?? '';
  return '';
}

/** 结果码统一成可读数据源；页面再用 resultLabel 转中文，导出保留原码 */
function resultOf(d: Record<string, unknown>): string | undefined {
  const raw = firstStr(d, ['result', 'status', 'outcome']);
  if (raw) return raw;
  if (d.error) return 'error';
  if (d.ok === false) return 'failed';
  if (d.ok === true) return 'ok';
  return undefined;
}

/** 备注只取真实字段；缺省时用同一行真实计数拼一句短说明，不补造 */
function noteOf(action: string, d: Record<string, unknown>): string | undefined {
  const explicit = firstStr(d, ['message', 'note', 'reason']);
  if (explicit) return explicit;
  const error = firstStr(d, ['error']);
  if (error) return error;
  if (action === 'agent_probe') {
    const rate = fin(d.connectivityRate);
    const latency = fin(d.avgLatencyMs);
    const parts = [rate !== undefined ? `连通 ${rate}%` : '', latency !== undefined ? `平均 ${latency} ms` : ''].filter(Boolean);
    return parts.length ? parts.join(' · ') : undefined;
  }
  if (action === 'mcp_call' || action === 'mcp_timing') {
    const tool = firstStr(d, ['tool']);
    return tool ? `工具 ${tool}` : undefined;
  }
  if (action === 'schedule_run') {
    const task = firstStr(d, ['task']);
    return task ? `任务 ${task}` : undefined;
  }
  return undefined;
}

/** 内核 AuditRecord → 页面 AuditEntry 映射；缺值留空，绝不回退当前租户/默认 memory/0。 */
function toAuditEntry(a: AuditRecord): AuditEntry {
  const d = a.detail as Record<string, unknown>;
  const action = str(d.action) ?? a.action;
  const type = str(d.resource_type) ?? inferredResourceType(action);
  return {
    enterprise_id: str(a.enterprise_id) ?? str(d.enterprise_id) ?? '',
    user_id: str(a.user_id) ?? str(d.user_id) ?? '',
    ip_address: str(d.ip_address) ?? '',
    device_info: str(d.device_info) ?? '',
    action: action as AuditEntry['action'],
    resource_type: type,
    resource_id: resourceIdOf(action, d),
    old_status: str(d.old_status),
    new_status: str(d.new_status),
    old_id: str(d.old_id),
    new_id: str(d.new_id),
    // #46：审计页展示按口径归一（corrected → relevance → legacy），不把旧 score 口径假象显示成真实证据质量。
    evidence_thin: resolveEvidenceThin(d).thin ?? undefined,
    request_id: a.request_id,
    payload_tokens: fin(d.payload_tokens),
    pipeline_llm_tokens: fin(d.pipeline_llm_tokens),
    created_at: new Date(a.ts).toISOString(),
    // Agent 来源：顶层 agent → detail.agent → 采集器 source_agent → detail.client（MCP/页面调用方身份）
    // 逐行取本行真实字段，缺值留空（页面显示「未记录」），不跨行借用、不补猜。
    agent: str(a.agent) ?? str(d.agent) ?? str(d.source_agent) ?? str(d.client),
    result: resultOf(d),
    source: str(d.source) ?? str(a.form),
    duration_ms: firstNum(d, ['duration_ms', 'cost_ms', 'latency_ms', 'total_ms', 'avgLatencyMs', 'ms']),
    note: noteOf(action, d),
  };
}

/** datetime-local / ISO → 毫秒；解析失败不传后端（不静默改变筛选语义） */
function toMs(v?: string): number | undefined {
  if (!v) return undefined;
  const t = Date.parse(v);
  return Number.isNaN(t) ? undefined : t;
}

function toQueryFilter(filter: AuditFilter): AuditQueryFilter {
  return {
    request_id: filter.request_id || undefined,
    action: filter.action ? (filter.action as unknown as CoreAuditAction) : undefined,
    since: toMs(filter.from),
    until: toMs(filter.to),
    agent: filter.agent || undefined,
  };
}

/** 审计页的「动作」是展示动作：detail.action 优先，不能拿内核实体 action 顶替（mode_dispatch 会被误筛成 recall）。 */
function toPageQueryFilter(filter: AuditFilter): AuditQueryFilter {
  const query = toQueryFilter(filter);
  if (query.action) {
    query.display_action = query.action;
    delete query.action;
  }
  return query;
}

/**
 * 内核审计账本 → 页面 AuditEntry。
 * 动作 / 时间 / request_id / agent 四维全部下推真实 queryAudit；
 * 过滤后的展示仍走页面纯逻辑（同一份语义），空库即空列表。
 */
export async function coreLoadAudit(filter: AuditFilter = {}): Promise<AuditEntry[]> {
  const { storage } = await getCtx();
  const audits = await storage.queryAudit(toPageQueryFilter(filter));
  // 事件流按时间倒序（最新在前），分页由页面层在倒序结果上切片。
  // 链路视图仍由 chainByRequest 单独升序排列（看一次请求的先后因果），两者互不影响。
  return audits
    .map(toAuditEntry)
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
}

export interface CoreAuditPage {
  items: AuditEntry[];
  /** 过滤后可查总条数（服务端计数；不是本页条数） */
  total: number;
  /** 未加筛选的账本总条数；用于区分「账本为空」与「筛选无命中」 */
  ledgerTotal: number;
  page: number;
  pageSize: number;
}

/**
 * 分页读取审计：limit/offset 下推数据面，服务端在「会话可见集合」上倒序后切片。
 * 页面不再把整本账本拉进内存；总条数单独计数，保证页脚「共 N 条」仍是真值。
 */
export async function coreLoadAuditPage(
  filter: AuditFilter = {},
  page = 1,
  pageSize = 10,
): Promise<CoreAuditPage> {
  const { storage } = await getCtx();
  const size = Math.max(1, Math.floor(pageSize));
  const current = Math.max(1, Math.floor(page));
  const query = toPageQueryFilter(filter);
  const offset = (current - 1) * size;
  const [audits, total, ledgerTotal] = await Promise.all([
    storage.queryAudit({ ...query, limit: size, offset }),
    storage.countAudit
      ? storage.countAudit(query)
      : storage.queryAudit(query).then((rows) => rows.length),
    storage.countAudit
      ? storage.countAudit({})
      : storage.queryAudit({}).then((rows) => rows.length),
  ]);
  const items = audits
    .map(toAuditEntry)
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
  return { items, total, ledgerTotal, page: current, pageSize: size };
}
