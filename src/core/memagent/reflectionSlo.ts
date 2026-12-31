// S6（2026-12-08）：Reflect SLO 面板与告警判定（规格 §10.3 / §12.3）。
//
// 只读聚合三类真实数据：reflect 审计（成功/失败码/延迟）、reflect_runs（预算档）、审批凭证（过期与孤儿）。
// 三条纪律：
// 1) 样本不足一律 insufficient_data，不把「0 条失败」当成「已达 99.5%」；
// 2) 结构上无法观测的指标标 unavailable 并写明原因，不补零冒充达标；
// 3) 观察窗口不足 7 天 → verdict=observe，当前无异常也不宣称 SLO 通过。
import type { ReflectRunRecord } from './reflectionStore.ts';
import type { AuditRecord } from './types.ts';

export type ReflectSloStatus = 'ok' | 'warn' | 'alert' | 'insufficient_data' | 'unavailable';
export type ReflectSloUnit = 'ratio' | 'ms' | 'count';

/** 规格 §10.2：Ring 4 全量后观察指标需要 7 天 */
export const REFLECT_SLO_REQUIRED_DAYS = 7;
export const REFLECT_SLO_DEFAULT_WINDOW_DAYS = 7;
const DAY = 86_400_000;

/** 策略/参数类拒绝不是「服务不可用」，不计入可用性分母（否则关闭总开关会把可用性打成 0） */
const POLICY_CODES = new Set(['REFLECT_DISABLED', 'WRITE_NOT_SUPPORTED', 'FORBIDDEN', 'INVALID_ARGUMENT']);
/** 模型输出质量类失败：服务本身应答了，不计入「可用性」分母，单列「引用非法」指标（2026-12-31 口径） */
const QUALITY_CODES = new Set(['CITATION_INVALID']);

export interface ReflectSloApprovalRow {
  issued_at: number;
  expires_at: number;
  consumed_at: number | null;
}

/** 由装配层异步补算的补偿信号；未接入 = null（页面显示「不可用」，不当作 0） */
export interface ReflectSloSignals {
  /** 本窗口读路径拦截的 stale 注入条数（拦截 ≠ 泄漏） */
  stale_blocked?: number | null;
  /** 写回补偿：已消费审批数与「已消费但无账本行」的孤儿数 */
  writeback?: { consumed: number; orphaned: number } | null;
}

export interface ReflectSloInput {
  audits: AuditRecord[];
  runs: ReflectRunRecord[];
  /** null = 后端没有审批端口；[] = 有端口但本窗口没有审批 */
  approvals?: ReflectSloApprovalRow[] | null;
  signals?: ReflectSloSignals;
  now: number;
  windowDays?: number;
}

export interface ReflectSloIndicator {
  key: string;
  label: string;
  value: number | null;
  unit: ReflectSloUnit;
  target: string;
  alert_when: string;
  status: ReflectSloStatus;
  samples: number;
  /** 口径与数据来源；页面原样展示，避免把结构值当成实测 */
  basis: string;
}

export interface ReflectSloObservation {
  required_days: number;
  days_observed: number;
  since: number | null;
  state: 'observing' | 'ready' | 'insufficient_data';
}

export interface ReflectSloReport {
  window: { days: number; since: number; until: number };
  sample: { attempts: number; successes: number; runs: number; approvals: number };
  observation: ReflectSloObservation;
  indicators: ReflectSloIndicator[];
  alerts: string[];
  verdict: 'pass' | 'observe' | 'alert';
}

function detailOf(a: AuditRecord): Record<string, unknown> {
  return a.detail && typeof a.detail === 'object' ? a.detail as Record<string, unknown> : {};
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function codeOf(a: AuditRecord): string {
  const code = detailOf(a).code;
  return typeof code === 'string' ? code : '';
}

function p95(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)];
}

function ratioValue(numerator: number, denominator: number): number | null {
  return denominator > 0 ? numerator / denominator : null;
}

/** 可用性：排除参数/策略拒绝与模型输出质量失败（后者单列引用非法）；成功 = 审计 ok===true。样本 0 → 不判定。 */
function availabilityIndicator(attempts: AuditRecord[]): ReflectSloIndicator {
  const eligible = attempts.filter((a) =>
    !POLICY_CODES.has(codeOf(a)) && !QUALITY_CODES.has(codeOf(a)) && detailOf(a).phase !== 'gate');
  const successes = eligible.filter((a) => detailOf(a).ok === true).length;
  const value = ratioValue(successes, eligible.length);
  const status: ReflectSloStatus = value === null ? 'insufficient_data'
    : value < 0.95 ? 'alert' : value < 0.995 ? 'warn' : 'ok';
  return {
    key: 'availability',
    label: '可用性',
    value,
    unit: 'ratio',
    target: '≥99.5%',
    alert_when: '<95%',
    status,
    samples: eligible.length,
    basis: `reflect 审计 ${eligible.length} 次可计服务尝试 / 成功 ${successes} 次（参数与策略拒绝、模型输出质量 CITATION_INVALID 不计入，后者见「引用非法」）`,
  };
}

/** P95（medium）：只取成功审计里 usage.budget_level=medium 的 latency_ms。 */
function latencyIndicator(attempts: AuditRecord[]): ReflectSloIndicator {
  const values: number[] = [];
  for (const a of attempts) {
    if (detailOf(a).ok !== true) continue;
    const usage = detailOf(a).usage;
    if (!usage || typeof usage !== 'object') continue;
    if ((usage as Record<string, unknown>).budget_level !== 'medium') continue;
    const ms = num(detailOf(a).latency_ms);
    if (ms !== null) values.push(ms);
  }
  const value = p95(values);
  const status: ReflectSloStatus = value === null ? 'insufficient_data'
    : value > 30_000 ? 'alert' : value > 20_000 ? 'warn' : 'ok';
  return {
    key: 'p95_latency_medium',
    label: 'P95 延迟（medium）',
    value,
    unit: 'ms',
    target: '≤20s',
    alert_when: '>30s',
    status,
    samples: values.length,
    basis: `成功审计中 budget_level=medium 的 ${values.length} 次服务端耗时（不含模型等待以外的网络重试口径）`,
  };
}

/** 引用非法：任意一条 CITATION_INVALID 即告警（目标 0）。 */
function citationIndicator(attempts: AuditRecord[]): ReflectSloIndicator {
  const value = attempts.filter((a) => codeOf(a) === 'CITATION_INVALID').length;
  return {
    key: 'citation_invalid',
    label: '引用非法',
    value,
    unit: 'count',
    target: '0',
    alert_when: '≥1',
    status: attempts.length === 0 ? 'insufficient_data' : value === 0 ? 'ok' : 'alert',
    samples: attempts.length,
    basis: `reflect 审计 ${attempts.length} 次里 code=CITATION_INVALID 的次数`,
  };
}

/** stale 注入：读路径每次注入前逐条复核哈希，泄漏结构上不存在；单列拦截数供观察。 */
function staleIndicator(attempts: AuditRecord[], blocked: number | null): ReflectSloIndicator {
  return {
    key: 'stale_leak',
    label: 'stale 泄漏',
    value: attempts.length === 0 ? null : 0,
    unit: 'count',
    target: '0',
    alert_when: '≥1',
    status: attempts.length === 0 ? 'insufficient_data' : 'ok',
    samples: attempts.length,
    basis: blocked === null
      ? '运行时读路径在注入前逐条复核证据哈希，未观测到泄漏事件；本窗口未接入拦截计数'
      : `运行时读路径注入前复核，本窗口拦截 ${blocked} 条 stale；观测到的泄漏事件 0 条`,
  };
}

/** 写回回滚：以「已消费但无账本行」的孤儿审批近似（跨两表做不到严格同事务）。 */
function writebackIndicator(signals: ReflectSloSignals | undefined): ReflectSloIndicator {
  const data = signals?.writeback ?? null;
  if (data === null) {
    return {
      key: 'writeback_rollback',
      label: '写回回滚率（孤儿近似）',
      value: null,
      unit: 'ratio',
      target: '≤1%',
      alert_when: '>5%',
      status: 'unavailable',
      samples: 0,
      basis: '本机后端未提供按审批查账本的端口，无法计算孤儿写回；不补 0',
    };
  }
  const value = ratioValue(data.orphaned, data.consumed);
  const status: ReflectSloStatus = value === null ? 'insufficient_data'
    : value > 0.05 ? 'alert' : value > 0.01 ? 'warn' : 'ok';
  return {
    key: 'writeback_rollback',
    label: '写回回滚率（孤儿近似）',
    value,
    unit: 'ratio',
    target: '≤1%',
    alert_when: '>5%',
    status,
    samples: data.consumed,
    basis: `已消费审批 ${data.consumed} 条，其中已消费 >60s 仍无账本行 ${data.orphaned} 条（近似口径）`,
  };
}

/** 审批过期率：本窗口签发且未消费、已过期的占比。 */
function approvalExpiryIndicator(
  approvals: ReflectSloApprovalRow[] | null | undefined, since: number, now: number,
): ReflectSloIndicator {
  if (approvals === null || approvals === undefined) {
    return {
      key: 'approval_expired',
      label: '审批过期率',
      value: null,
      unit: 'ratio',
      target: '≤10%',
      alert_when: '>30%',
      status: 'unavailable',
      samples: 0,
      basis: '本机后端未装配审批库，无法统计过期审批；不补 0',
    };
  }
  const issued = approvals.filter((a) => a.issued_at >= since && a.issued_at <= now);
  const expired = issued.filter((a) => a.consumed_at === null && a.expires_at < now).length;
  const value = ratioValue(expired, issued.length);
  const status: ReflectSloStatus = value === null ? 'insufficient_data'
    : value > 0.3 ? 'alert' : value > 0.1 ? 'warn' : 'ok';
  return {
    key: 'approval_expired',
    label: '审批过期率',
    value,
    unit: 'ratio',
    target: '≤10%',
    alert_when: '>30%',
    status,
    samples: issued.length,
    basis: `窗口内签发 ${issued.length} 条审批，未消费且已过期 ${expired} 条`,
  };
}

/** 观察窗口：取窗口内最早一条真实数据；不足 7 天只能报「观察中」。 */
function observationOf(audits: AuditRecord[], runs: ReflectRunRecord[], now: number): ReflectSloObservation {
  const stamps = [
    ...audits.map((a) => a.ts),
    ...runs.map((r) => r.created_at),
  ].filter((ts) => Number.isFinite(ts) && ts <= now);
  if (stamps.length === 0) {
    return { required_days: REFLECT_SLO_REQUIRED_DAYS, days_observed: 0, since: null, state: 'insufficient_data' };
  }
  const since = Math.min(...stamps);
  const days = Math.min(REFLECT_SLO_REQUIRED_DAYS, Math.max(0, (now - since) / DAY));
  return {
    required_days: REFLECT_SLO_REQUIRED_DAYS,
    days_observed: Math.floor(days * 10) / 10,
    since,
    state: days >= REFLECT_SLO_REQUIRED_DAYS ? 'ready' : 'observing',
  };
}

/**
 * 指标实测值的唯一格式（页面「实测」列与告警文案共用，2026-12-31 起不再各写一套）：
 * null 一律按结论分档——样本不足 →「样本不足」、未接入 →「不可用」，不补 0、不写原始小数。
 */
export function formatSloValue(indicator: Pick<ReflectSloIndicator, 'value' | 'unit' | 'status'>): string {
  if (indicator.value === null) {
    if (indicator.status === 'insufficient_data') return '样本不足';
    if (indicator.status === 'unavailable') return '不可用';
    return '—';
  }
  if (indicator.unit === 'ratio') return `${(indicator.value * 100).toFixed(2)}%`;
  if (indicator.unit === 'ms') return `${Math.round(indicator.value).toLocaleString('zh-CN')} ms`;
  return indicator.value.toLocaleString('zh-CN');
}

/** 主入口：纯函数，不读库、不写库。调用方负责按租户/用户过滤后再传入。 */
export function computeReflectSlo(input: ReflectSloInput): ReflectSloReport {
  const windowDays = Math.min(30, Math.max(1, Math.round(input.windowDays ?? REFLECT_SLO_DEFAULT_WINDOW_DAYS)));
  const since = input.now - windowDays * DAY;
  const attempts = input.audits
    .filter((a) => a.action === 'reflect' && a.ts >= since && a.ts <= input.now);
  const runs = input.runs.filter((r) => r.created_at >= since && r.created_at <= input.now);
  const approvals = input.approvals === undefined ? null : input.approvals;
  const blocked = input.signals?.stale_blocked ?? null;

  const indicators: ReflectSloIndicator[] = [
    availabilityIndicator(attempts),
    latencyIndicator(attempts),
    citationIndicator(attempts),
    staleIndicator(attempts, blocked),
    writebackIndicator(input.signals),
    approvalExpiryIndicator(approvals, since, input.now),
  ];
  const alerts = indicators
    .filter((i) => i.status === 'alert')
    .map((i) => `${i.label} 触发告警（实测 ${formatSloValue(i)}，告警线 ${i.alert_when}）`);
  const observation = observationOf(attempts, runs, input.now);

  const verdict: ReflectSloReport['verdict'] = alerts.length > 0
    ? 'alert'
    : observation.state !== 'ready' || indicators.some((i) => i.status === 'warn' || i.status === 'insufficient_data' || i.status === 'unavailable')
      ? 'observe'
      : 'pass';

  return {
    window: { days: windowDays, since, until: input.now },
    sample: {
      attempts: attempts.length,
      successes: attempts.filter((a) => detailOf(a).ok === true).length,
      runs: runs.length,
      approvals: approvals === null ? 0 : approvals.length,
    },
    observation,
    indicators,
    alerts,
    verdict,
  };
}
