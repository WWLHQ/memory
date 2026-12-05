// REQ-011 T3 日志列表（§2.2）+ 异常聚合卡（§2.3）+ 审计 modal（R-LOG6，按 request_id 真查内核账本）+ L0 授权卡（§2.4）
// 批次24：列表固定表头 + 可拖拽列宽（宽度固化到 localStorage，重登/刷新后保持）；分页在卡内表底。
import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import type { LogEntry } from './types.ts';
import { ACTION_LABEL, FORM_LABEL, LEVEL_LABEL, actionCategory } from './labels.ts';
import { aggrErrorsAll, unclassifiedErrors } from './logic.ts';
import { coreAuditChain } from './coreLogs.ts';
import { formatLogClock, formatLogDate } from '../Home/programLog.ts';
import { formatRemaining } from '../shared/useL0Session.ts';
import { DEFAULT_PROJECT_ID, listProjectIds } from '../shared/kernelProjects.ts';
import { humanErrorText } from '../shared/kernelLoad.tsx';
import { ColResizeHandle, useColWidths } from '../shared/useColWidths.tsx';
import '../shared/tableResize.css';

/** 7 列默认宽度（px，内容列吃掉剩余宽度）；固化键 logsColWidths */
const LOG_COL_DEFAULTS = [94, 72, 64, 118, 300, 152, 84] as const;
const LOG_COL_KEY = 'logsColWidths';
const LOG_COL_LABELS = ['时间', '级别', '端', '动作', '内容', '请求 ID', '操作'];

const DETAIL_KEY: Record<string, string> = {
  kind: '类型', agent: 'Agent', hits: '命中', payload_tokens: '载荷', tokens: '令牌',
  layer: '层级', quota: '额度', reason: '原因', memory_id: '记忆', count: '条数',
  conflict: '对象', scope: '范围', source: '来源', error: '错误', status: '状态',
  mem_id: '记忆', tool: '工具', task: '任务', ms: '耗时', latency_ms: '延迟',
  dedup: '去重', category: '分类', session_id: '会话', first_call: '首调',
};

function detailText(v: unknown): string {
  if (v === null || v === undefined || v === '') return '未记录';
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (typeof v === 'string') return v;
  if (Array.isArray(v)) return `已记录 ${v.length} 项`;
  return '已记录';
}

export interface LogTableProps {
  /** 当前页要渲染的日志（分页在父组件完成） */
  logs: LogEntry[];
  onAudit: (rid: string) => void;
  /** 首页偏移：行 testid / 详情展开按全局序号，翻页后不串位 */
  indexOffset?: number;
  /** 过滤后总条数与当前页范围（卡内表底） */
  total?: number;
  rangeStart?: number;
  rangeEnd?: number;
  /** error / 常规事件分组计数（当前筛选全量，不只本页） */
  errorTotal?: number;
  normalTotal?: number;
  /** 卡内表底（分页） */
  footer?: ReactNode;
  /** 空态：加载中 / 账本为空 / 筛选无结果 / 读取失败 */
  emptyKind?: 'loading' | 'ledger' | 'filter' | 'error';
  errorText?: string;
  onRetry?: () => void;
}

export function LogTable({
  logs,
  onAudit,
  indexOffset = 0,
  total,
  rangeStart,
  rangeEnd,
  errorTotal,
  normalTotal,
  footer,
  emptyKind = logs.length ? 'filter' : 'ledger',
  errorText,
  onRetry,
}: LogTableProps) {
  const [open, setOpen] = useState<number | null>(null);
  const { widths, startResize, reset, isDefault } = useColWidths(LOG_COL_KEY, LOG_COL_DEFAULTS);
  const count = total ?? logs.length;
  const start = rangeStart ?? (logs.length ? indexOffset + 1 : 0);
  const end = rangeEnd ?? indexOffset + logs.length;
  const errs = errorTotal ?? logs.filter((l) => l.level === 'error').length;
  const normals = normalTotal ?? logs.length - errs;
  const bodyRows: ReactNode[] = [];
  let lastGroup: 'err' | 'normal' | null = null;
  logs.forEach((l, n) => {
    const i = indexOffset + n;
    const group = l.level === 'error' ? 'err' : 'normal';
    if (group !== lastGroup) {
      bodyRows.push(
        <tr className={`grp-row ${group === 'err' ? 'err' : ''}`} key={`grp-${i}`}>
          <td colSpan={7}>
            <span className="gdot" />
            <span className="gname">{group === 'err' ? '异常置顶' : '常规事件'}</span>
            <span className="gc">{group === 'err' ? errs : normals}</span>
            <span className="gh">{group === 'err' ? '不受时间窗限制' : '时间倒序'}</span>
          </td>
        </tr>,
      );
      lastGroup = group;
    }
    const sub = l.agent
      ?? (typeof l.extra?.layer === 'string' ? `层级 ${l.extra.layer}` : null);
    const detailRows = l.extra
      ? Object.entries(l.extra).filter(([k]) => k !== 'message' && k !== 'level').slice(0, 24)
      : [];
    bodyRows.push(
      <tr
        key={i}
        className={`${l.level === 'error' ? 'err-row is-err' : ''}`}
        data-testid={`log-${i}`}
        data-group={group}
      >
        <td className="logs-time">
          <span className="tm">{formatLogClock(l.ts)}</span>
          <span className="d">{formatLogDate(l.ts).slice(5)}</span>
        </td>
        <td>
          <span className={`lv ${l.level}`}><i />{LEVEL_LABEL[l.level]}</span>
        </td>
        <td><span className="ftag">{FORM_LABEL[l.form] ?? l.form}</span></td>
        <td>
          <span className="act">
            <i className={`cat-${actionCategory(l.action)}`} />
            <span>{ACTION_LABEL[l.action] ?? l.action}</span>
          </span>
        </td>
        <td>
          <span className="msg" title={l.message}>{l.message}</span>
          {sub && <span className="msg-sub">{sub}</span>}
        </td>
        <td>
          {l.request_id === 'n/a'
            ? <span className="miss" data-testid={`na-${i}`}>缺链</span>
            : (
              <button
                type="button" className="ridtext" data-testid={`rid-${i}`}
                title="查看该请求的审计链路"
                onClick={() => onAudit(l.request_id)}
              >
                {l.request_id}
              </button>
            )}
        </td>
        <td>
          <span className="ops">
            {l.request_id !== 'n/a' && (
              <button type="button" className="op" data-testid={`audit-${i}`} onClick={() => onAudit(l.request_id)}>链路</button>
            )}
            {detailRows.length > 0 && (
              <button
                type="button" className="op muted" data-testid={`detail-${i}`}
                onClick={() => setOpen(open === i ? null : i)}
              >详情</button>
            )}
            {l.request_id === 'n/a' && detailRows.length === 0 && <span className="mini">—</span>}
          </span>
        </td>
      </tr>,
    );
    if (open === i && detailRows.length > 0) {
      bodyRows.push(
        <tr className="detail-row" data-testid={`extra-${i}`} key={`extra-${i}`}>
          <td colSpan={7}>
            <div className="kv">
              {detailRows.map(([k, v]) => (
                <span key={k}>
                  <span className="k">{DETAIL_KEY[k] ?? k}</span> <b>{detailText(v)}</b>
                </span>
              ))}
            </div>
          </td>
        </tr>,
      );
    }
  });

  return (
    <div className="cx-panel logs-table-card" data-testid="log-table">
      <div className="cx-ph">
        <h2>事件流</h2>
        <span className="logs-count" data-testid="log-table-count">{count} 条</span>
        <div className="cx-ph-right">
          {!isDefault && (
            <button type="button" className="cx-link" data-testid="log-col-reset" onClick={reset}>恢复列宽</button>
          )}
          <span className="cx-badge logs-scroll-hint" title="横向滚动查看更多">横向滚动</span>
        </div>
      </div>

      {emptyKind === 'loading' && (
        <div className="logs-empty" data-testid="log-empty">
          <span className="logs-loading" />
          <b>正在读取本机账本</b>
        </div>
      )}
      {emptyKind === 'error' && (
        <div className="logs-empty" data-testid="log-empty">
          <b>账本读取失败</b>
          <span>{errorText ?? '本机内核不可用'}</span>
          {onRetry && <button type="button" className="cx-btn" onClick={onRetry}>重试</button>}
        </div>
      )}
      {emptyKind === 'ledger' && (
        <div className="logs-empty" data-testid="log-empty">
          <b>账本暂无审计事件</b>
          <span>执行一次写入、召回或查阅后自动出现。</span>
        </div>
      )}
      {emptyKind === 'filter' && logs.length === 0 && (
        <div className="logs-empty" data-testid="log-empty">
          <b>无匹配日志</b>
          <span>当前筛选没有命中，调整条件后重试。</span>
        </div>
      )}

      {logs.length > 0 && (
        <div className="tbl-scroll">
          <table className="ltable col-fixed logs-table" data-testid="log-table-node">
            <colgroup>
              {widths.map((w, i) => <col key={i} style={{ width: w }} />)}
            </colgroup>
            <thead>
              <tr>
                {LOG_COL_LABELS.map((h, i) => (
                  <th key={h} style={{ width: widths[i] }} data-testid={`log-th-${i}`} data-w={widths[i]}>
                    <span>{h}</span>
                    <ColResizeHandle col={i} onCol={startResize} />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>{bodyRows}</tbody>
          </table>
        </div>
      )}

      {logs.length > 0 && (
        <div className="tblft" data-testid="log-tblft">
          <span>显示 <b>{start}–{end}</b> / 共 <b>{count}</b> 条</span>
          <span className="right">{footer}</span>
        </div>
      )}
    </div>
  );
}

/** L0 类异常点击真实滚动到本页 L0 查阅卡 */
function jumpL0() {
  const card = document.querySelector('[data-testid="l0-card"]') as HTMLElement | null;
  card?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  const pwd = card?.querySelector('[data-testid="l0-pwd"]') as HTMLInputElement | null;
  pwd?.focus();
}

/** 阶段5-B：有真实处置页的分类渲染真链接；确无对应页面的分类只给诚实说明，不伪造跳转。
 *  定稿 6 类全量列出（0× 也保留），计数如实标「当前样本 N 行」；L0 类点击真实滚动到本页 L0 授权卡。 */
export function ErrorAggr({ logs, onViewStream }: { logs: LogEntry[]; onViewStream?: () => void }) {
  const aggr = aggrErrorsAll(logs);
  const unclassified = unclassifiedErrors(logs);
  const kindLabel: Record<string, string> = {
    breaker_open: '熔断开启',
    sync_fail: '同步失败',
    quota_exceed: '额度超限',
    l0_decrypt_fail: 'L0 解密失败',
    vector_error: '向量错误',
    conflict_pending: '冲突挂起',
  };
  const errors = logs.filter((l) => l.level === 'error').length;
  return (
    <div className="cx-panel ab-card" data-testid="error-aggr">
      <div className="ab-head">
        <h2>异常分类</h2>
        <span className="ab-sample">样本范围：当前筛选 <b>{logs.length}</b> 行</span>
        <span className="cx-badge err">错误 <b>{errors}</b></span>
      </div>
      <div className="ab-grid">
        {aggr.map((a) => {
          const body = (
            <>
              <div className="ab-name">{kindLabel[a.kind] ?? a.kind}</div>
              <div className="ab-num"><span>×</span> <b>{a.count}</b></div>
              <div className="ab-target">{a.target}</div>
              <div className="ab-note">{a.note ?? '打开处置页'}</div>
            </>
          );
          return a.href ? (
            <a
              key={a.kind}
              href={a.href}
              className={`p0-aggr-item ab-item${a.count ? '' : ' zero'}`}
              data-testid={`aggr-${a.kind}`}
              title={`打开处置页：${a.target}`}
            >
              {body}
            </a>
          ) : (
            <span
              key={a.kind}
              className={`p0-aggr-item ab-item${a.count ? '' : ' zero'}${a.kind === 'l0_decrypt_fail' ? ' clickable' : ''}`}
              data-testid={`aggr-${a.kind}`}
              title={a.note ?? ''}
              onClick={a.kind === 'l0_decrypt_fail' ? jumpL0 : undefined}
            >
              {body}
            </span>
          );
        })}
      </div>
      <div className="ab-foot">
        <span>
          {unclassified > 0
            ? `另有 ${unclassified} 条错误未归入 6 类。`
            : '未归类错误不计入以上 6 类。'}
        </span>
        {onViewStream && (
          <button type="button" className="cx-link" onClick={onViewStream}>查看事件流 →</button>
        )}
      </div>
    </div>
  );
}

/** 审计全链路 modal（R-LOG6，非常驻）：打开即按 request_id 真查内核账本。
 *  批次25 P0-2 前它一次都不查，只把 request_id 印成「（真实审计记录）」——假展示。
 *  四种结果分开显示：查询中 / 命中 N 行 / 账本查无该行 / 查询失败（带原因，绝不并入「查无」）。
 *  `load` 有默认实现，测试用它注入失败路径。 */
export function AuditModal({
  requestId,
  onClose,
  load = coreAuditChain,
}: {
  requestId: string;
  onClose: () => void;
  load?: (requestId: string) => Promise<LogEntry[]>;
}) {
  const [rows, setRows] = useState<LogEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setRows(null);
    setError(null);
    load(requestId)
      .then((r) => { if (alive) setRows(r); })
      .catch((e) => { if (alive) setError(humanErrorText(e)); });
    return () => { alive = false; };
  }, [requestId, load]);

  const status = error !== null ? 'failed' : rows === null ? 'loading' : rows.length === 0 ? 'empty' : 'ready';

  return (
    <div className="modal-mask" data-testid="audit-modal" onClick={onClose}>
      <div className="modal logs-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-hd">
          <div>
            <h3 data-testid="modal-title">链路 · {requestId}</h3>
            <div className="sub">按请求 ID 查本机审计账本</div>
          </div>
          <button type="button" className="x" data-testid="modal-close" onClick={onClose} aria-label="关闭">×</button>
        </div>
        <div className="modal-body">
          {status === 'loading' && <div className="logs-empty" data-testid="modal-loading">正在查询账本…</div>}
          {status === 'failed' && (
            <div className="logs-empty err" data-testid="modal-error">
              <b>账本查询失败</b>
              <span>{error}。这是「查不了」，不是「没有记录」。</span>
            </div>
          )}
          {status === 'empty' && (
            <div className="logs-empty" data-testid="modal-empty">
              <b>查无审计行</b>
              <span>本机 append-only 账本中没有该请求的链路。</span>
            </div>
          )}
          {status === 'ready' && (
            <>
              <div className="logs-chain" data-testid="modal-chain">
                本机账本命中 <b>{rows!.length}</b> 行 · 时间升序（UTC+08:00）
              </div>
              <div className="tbl-scroll">
                <table className="ltable logs-modal-table" data-testid="modal-table">
                  <thead>
                    <tr><th>时间</th><th>动作</th><th>内容</th><th>端</th></tr>
                  </thead>
                  <tbody>
                    {rows!.map((r, i) => (
                      <tr key={`${r.request_id}-${i}`} data-testid="modal-row">
                        <td className="logs-time">
                          <span className="tm">{formatLogClock(r.ts)}</span>
                          <span className="d">{formatLogDate(r.ts).slice(5)}</span>
                        </td>
                        <td><span className="act"><i className={`cat-${actionCategory(r.action)}`} />{ACTION_LABEL[r.action] ?? r.action}</span></td>
                        <td>
                          <span className="msg">{r.message}</span>
                          <span className="logs-sr">{r.request_id}</span>
                        </td>
                        <td><span className="ftag">{FORM_LABEL[r.form] ?? r.form}</span></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
        <div className="modal-ft">
          <span>审计只追加 · 无删除入口</span>
          <span className="right"><button type="button" className="cx-btn" onClick={onClose}>关闭</button></span>
        </div>
      </div>
    </div>
  );
}

export interface L0AuthCardProps {
  role: 'admin' | 'member' | null;
  unlocked: boolean;
  message: string | null;
  /** 解锁后的 L0 原文（内核 browse 回填；缺省显示「无 L0 内容」，不注入演示文本） */
  sample?: string;
  /** 连续会话剩余毫秒（5 分钟空闲自动上锁） */
  remainingMs: number;
  lockedUntil: number | null;
  busy: boolean;
  grantId: string;
  onGrantIdChange: (v: string) => void;
  onAuth: (pwd: string, grantId?: string) => void;
  onLock: () => void;
  requestMsg: string | null;
  onRequest: (projectIds: string, reason: string) => void;
  /** 最近一次真实 l0_view 审计时间（ISO）；无记录显示「未记录」 */
  lastViewedAt?: string | null;
}

/** L0 查阅授权卡（§4.4.3）：左侧身份/密文/解锁，右侧会话与审计；5 分钟无操作自动锁定。 */
export function L0AuthCard(props: L0AuthCardProps) {
  const { role, unlocked, message, sample, remainingMs, lockedUntil, busy, grantId } = props;
  const [pwd, setPwd] = useState('');
  const [reason, setReason] = useState('');
  // 批次27 P2-7：默认申请项目从账本真实派生；空账本回落默认占位项目
  const [projects, setProjects] = useState(DEFAULT_PROJECT_ID);
  useEffect(() => {
    void listProjectIds().then((ps) => {
      if (ps.length > 0) setProjects(ps.join(', '));
    });
  }, []);
  const roleText = role === 'admin' ? '管理员'
    : role === 'member' ? '成员账号' : '未登录（登录后生效）';
  const badge = unlocked ? '已解锁' : lockedUntil ? '已锁定' : role === 'member' ? '成员 · 未授权' : '未解锁';
  const remain = formatRemaining(remainingMs);
  const lastView = props.lastViewedAt
    ? `${formatLogDate(props.lastViewedAt).slice(5)} ${formatLogClock(props.lastViewedAt).slice(0, 5)}`
    : '未记录';
  const rules = unlocked
    ? ['空闲 5 分钟上锁']
    : role === 'member'
      ? ['一次性有效', '5 次失败锁 15 分钟', '需管理员发放']
      : ['≥ 8 位', '5 次失败锁 15 分钟', '空闲 5 分钟上锁'];

  return (
    <div className="cx-panel l0-card" data-testid="l0-card">
      <div className="cx-ph">
        <h2>L0 查阅</h2>
        <span className={`cx-badge ${unlocked ? 'ok' : lockedUntil ? 'err' : 'warn'}`}>{badge}</span>
      </div>

      <div className="l0-body">
        <div className="l0-main">
          <div className="l0-id"><span className="k">当前身份</span><b>{roleText}</b></div>

          <div className={`l0-secret${unlocked ? ' ok' : ''}`}>
            <div className="l0-secret-hd">
              <span>L0 原文</span>
              <span className={`cx-badge${unlocked ? ' ok' : ''}`}>{unlocked ? '已解密' : '已加密'}</span>
            </div>
            <div className="l0-secret-val" data-testid="l0-sample">
              {unlocked ? (sample ?? '[无 L0 内容]') : '••••••••••••'}
              {!unlocked && <span className="logs-sr">[L0 已加密 · 需授权]</span>}
            </div>
          </div>

          {unlocked ? (
            <div className="l0-actions">
              <span className="cx-badge ok" data-testid="l0-countdown">已解锁 · 剩余 {remain}（空闲 5 分钟自动锁定）</span>
              <button type="button" className="cx-btn" data-testid="l0-lock-btn" disabled={busy} onClick={props.onLock}>立即锁定</button>
            </div>
          ) : role === null ? (
            <div className="l0-note">登录后可查阅。</div>
          ) : (
            <div className="l0-form">
              {role === 'member' && (
                <label className="cx-field">
                  <span>授权编号</span>
                  <input
                    type="text" className="cx-input" data-testid="l0-grant-id" value={grantId}
                    placeholder="管理员发放" autoComplete="off"
                    onChange={(e) => props.onGrantIdChange(e.target.value)}
                  />
                </label>
              )}
              <label className="cx-field">
                <span>{role === 'admin' ? '管理密码' : '一次性密码'}</span>
                <input
                  type="password" className="cx-input" data-testid="l0-pwd" value={pwd}
                  placeholder={role === 'admin' ? '输入管理密码' : '输入一次性密码'} autoComplete="off"
                  onChange={(e) => setPwd(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') { props.onAuth(pwd, grantId); setPwd(''); } }}
                />
              </label>
              <button
                type="button" className="cx-btn primary" data-testid="l0-submit" disabled={busy}
                onClick={() => { props.onAuth(pwd, grantId); setPwd(''); }}
              >解锁</button>
            </div>
          )}

          <div className="l0-rules">
            {rules.map((r) => <span className="cx-badge" key={r}>{r}</span>)}
          </div>

          {message && <div className="l0-msg" data-testid="l0-msg">{message}</div>}
          {lockedUntil && <div className="l0-msg bad">锁定中 · l0_auth_fail 已记审计</div>}

          {role === 'member' && !unlocked && (
            <div className="l0-req" data-testid="l0-request">
              <h4>提交查阅申请</h4>
              <div className="l0-req-row">
                <input
                  type="text" className="cx-input" data-testid="l0-req-projects" value={projects}
                  placeholder="项目 ID（逗号分隔）" onChange={(e) => setProjects(e.target.value)}
                />
                <input
                  type="text" className="cx-input" data-testid="l0-req-reason" value={reason}
                  placeholder="理由（可选）" onChange={(e) => setReason(e.target.value)}
                />
                <button
                  type="button" className="cx-btn primary" data-testid="l0-req-submit"
                  onClick={() => props.onRequest(projects, reason)}
                >提交</button>
              </div>
            </div>
          )}
          {props.requestMsg && <div className="l0-msg" data-testid="l0-req-msg">{props.requestMsg}</div>}
        </div>

        <aside className="l0-side">
          <div className="side-row"><span className="k">会话</span><b>{unlocked ? `剩余 ${remain}` : lockedUntil ? '已锁定' : '未开始'}</b></div>
          <div className="side-row"><span className="k">上次查阅</span><b>{lastView}</b></div>
          <div className="side-row"><span className="k">审计</span><b>{unlocked ? '已记审计' : '每次查阅入账'}</b></div>
          <a className="side-link" href="/security.html">账号与安全 · 授权管理 →</a>
        </aside>
      </div>
    </div>
  );
}
