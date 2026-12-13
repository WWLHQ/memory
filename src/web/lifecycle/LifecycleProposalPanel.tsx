// 生命周期执行器：候选 → 审批 → 生效 → 回滚 + outbox 队列。
// 全部数字来自主进程；审批只在本页会话有效，因此明确写「本页」，不冒充持久队列。
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  applyLifecycle, approveLifecycle, loadLifecycleOutbox, planLifecycle,
  type LifecycleApproval, type LifecycleApplyResult, type LifecycleOutboxState, type LifecyclePlan,
} from './lifecycleOpApi.ts';
import { LIFECYCLE_DEFAULT_PAGE_SIZE, LIFECYCLE_PAGE_SIZES, pagedList } from './lifecycleFilter.ts';
import { uiLog } from '../shared/actionLog.ts';
import './lifecycleProposalPanel.css';

type Busy = 'idle' | 'plan' | 'approve' | 'apply' | 'outbox';

export interface GovernanceStats {
  candidate: number | null;
  approved: number;
  applied: number | null;
  rolledBack: number | null;
  pending: number | null;
  available: boolean;
}

/** F2：候选默认按「反馈驱动/高风险」优先排序，避免 2,000+ 条冷记忆 merge/archive 把
 * 唯一一条反馈驱动的 revoke/quarantine 埋到第 2,000 行。这只是展示顺序，不改提案本身。 */
const ACTION_RANK: Record<string, number> = {
  revoke: 0, quarantine: 0, trust_adjustment: 0, supersede: 1, refresh: 2, archive: 3, merge: 4,
};
const FEEDBACK_DRIVEN = new Set(['revoke', 'quarantine', 'trust_adjustment', 'supersede']);

function candidateRank(a: LifecyclePlan['candidates'][number], b: LifecyclePlan['candidates'][number]): number {
  const byAction = (ACTION_RANK[a.action] ?? 9) - (ACTION_RANK[b.action] ?? 9);
  if (byAction !== 0) return byAction;
  if (a.risk !== b.risk) return a.risk === 'high' ? -1 : 1;
  if (a.evidence_count !== b.evidence_count) return b.evidence_count - a.evidence_count;
  return a.proposal_id.localeCompare(b.proposal_id);
}

const STATUS_LABEL: Record<LifecycleApplyResult['status'], string> = {
  applied: '已生效', blocked: '已阻断', conflict: '冲突（版本已变）', rolled_back: '已回滚',
};

/** S3-2：动作中文标签只在这一处维护；未知动作也不上屏英文代号（2026-12-09 用户要求）。 */
const ACTION_LABEL: Record<string, string> = {
  refresh: '复核激活', supersede: '取代旧版', revoke: '撤销',
  quarantine: '隔离', merge: '合并', archive: '归档', trust_adjustment: '调整信任度',
};

/** 温度/生命周期状态的人话标签；未知值也不上屏英文代号。 */
const DECAY_LABEL: Record<string, string> = {
  hot: '活跃', warm: '常温', cold: '降温', dormant: '休眠', archived: '已归档',
};

function actionText(action: string): string {
  return ACTION_LABEL[action] ?? '其他调整';
}

/** 变更列只展示人能读懂的结果，不铺原始 JSON / 长小数 / 英文状态码。 */
function patchText(patch: { confidence?: number; decay_class?: string }): string {
  if (typeof patch.confidence === 'number' && Number.isFinite(patch.confidence)) {
    return `信任度 ${Math.round(patch.confidence * 100)}%`;
  }
  if (patch.decay_class) return `生命周期：${DECAY_LABEL[patch.decay_class] ?? '其他状态'}`;
  return '无需改动';
}

/** 判定「读取/操作被挡住」——未登录/会话失效时，把不可用如实解释成「需登录」。 */
function isPermissionError(raw: string): boolean {
  return /仅管理员|非\s*admin|E_FORBIDDEN|forbidden|权限/i.test(String(raw ?? ''));
}

/**
 * 2026-12-09 用户要求：界面禁止输出代码/英文异常。
 * 原始错误只进动作日志（uiLog），页面只显示人话；不认识的一律给「重试 + 报维护者」话术，不铺原文。
 */
function humanizeLifecycleError(raw: string): string {
  const s = String(raw ?? '');
  if (isPermissionError(s)) return '当前账号没有这项操作的权限（需要管理员，或该私有项目的所有者）。';
  if (/no_session|未登录|登录已失效|session/i.test(s)) return '登录状态已失效，请重新登录后再试。';
  if (/E_DISABLED|已关闭|disabled/i.test(s)) return '这项能力已被管理员关闭。';
  if (/TIMEOUT|超时|timeout/i.test(s)) return '处理超时了，请稍后重试。';
  if (/conflict|版本已变|STALE|stale|冲突/i.test(s)) return '这条记忆刚刚被改过（版本已变），请刷新候选后重试。';
  if (/store_missing|未装配|not.?implemented|E_NOT_IMPLEMENTED/i.test(s)) return '本机暂未开放这项能力（不是网络问题）。';
  if (/不可达|ECONNREFUSED|fetch failed|network|宿主桥/i.test(s)) return '连不上本机服务，请确认桌面端仍在运行。';
  return '操作没有完成。请点「刷新候选」后重试；若一直失败，请把当前时间和本页截图告诉维护者。';
}

/** 中文原因原样保留（本来就是给人看的），英文/代码类原因才翻译。 */
function humanizeNote(raw: string | null | undefined): string {
  const s = String(raw ?? '');
  if (!s) return '本机暂未开放这项能力（不是网络问题）。';
  return /[\u4e00-\u9fa5]/.test(s) ? s : humanizeLifecycleError(s);
}

export function LifecycleProposalPanel({ onStats }: { onStats?: (s: GovernanceStats) => void }) {
  const [plan, setPlan] = useState<LifecyclePlan | null>(null);
  const [outbox, setOutbox] = useState<LifecycleOutboxState | null>(null);
  const [approvals, setApprovals] = useState<Record<string, LifecycleApproval>>({});
  const [applied, setApplied] = useState<Record<string, LifecycleApplyResult>>({});
  const [busy, setBusy] = useState<Busy>('idle');
  const [error, setError] = useState<string | null>(null);
  // 执行队列读取失败与「操作失败」分开：队列读不到不影响候选/审批，不该顶到候选卡片上
  const [outboxError, setOutboxError] = useState<string | null>(null);
  const [outboxDenied, setOutboxDenied] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  // 治理队列表分页：默认每页 5 条（用户要求），每页条数可切换；真实账本可达四位数
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(LIFECYCLE_DEFAULT_PAGE_SIZE);
  // F2：只排展示序，plan.candidates 本体与 plan.count 原样保留
  const ordered = useMemo(() => [...(plan?.candidates ?? [])].sort(candidateRank), [plan]);
  const feedbackDriven = ordered.filter((r) => FEEDBACK_DRIVEN.has(r.action)).length;
  const paged = useMemo(() => pagedList(ordered, { page, pageSize }), [ordered, page, pageSize]);
  // 界面不显示 mem_xxx 这类代号：用全局稳定的「记忆 #序号」给人看，完整编号只留在审计里
  const orderNo = useMemo(() => new Map(ordered.map((r, i) => [r.proposal_id, i + 1])), [ordered]);
  const rowNo = useCallback((row: { proposal_id: string }) => orderNo.get(row.proposal_id) ?? 0, [orderNo]);
  // 审批/执行前先让人看清这一条是什么（2026-12-09 用户要求），确认后才真正调用内核
  const [confirmAction, setConfirmAction] = useState<{ row: LifecyclePlan['candidates'][number]; kind: 'approve' | 'apply' } | null>(null);

  const loadOutbox = useCallback(async () => {
    try {
      setOutbox(await loadLifecycleOutbox());
      setOutboxError(null);
      setOutboxDenied(false);
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      uiLog('ui', 'lifecycle:outbox:error', { raw });
      setOutbox(null);
      setOutboxError(humanizeLifecycleError(raw));
      setOutboxDenied(isPermissionError(raw));
    }
  }, []);

  const refresh = useCallback(async () => {
    setBusy('plan');
    setError(null);
    try {
      setPlan(await planLifecycle());
      await loadOutbox();
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      uiLog('ui', 'lifecycle:plan:error', { raw });
      setPlan(null);
      setError(humanizeLifecycleError(raw));
    } finally {
      setBusy('idle');
    }
  }, [loadOutbox]);

  useEffect(() => { void refresh(); }, [refresh]);

  useEffect(() => {
    const summary = outbox?.summary;
    onStats?.({
      candidate: plan ? plan.count : null,
      approved: Object.keys(approvals).length,
      applied: summary && typeof summary.applied === 'number' ? summary.applied : null,
      rolledBack: summary && typeof summary.rolled_back === 'number' ? summary.rolled_back : null,
      pending: outbox?.pending ? outbox.pending.length : null,
      available: Boolean(outbox?.available),
    });
  }, [plan, approvals, outbox, onStats]);

  async function onApprove(row: LifecyclePlan['candidates'][number]) {
    setBusy('approve');
    setError(null);
    setNotice(null);
    try {
      const r = await approveLifecycle(row.proposal_id, row.project_id);
      setApprovals((prev) => ({ ...prev, [row.proposal_id]: r.approval }));
      setNotice(r.signature_status === 'signed'
        ? `已审批：记忆 #${rowNo(row)}`
        : `已审批（本机未配置签名密钥，凭证仅本页有效）：记忆 #${rowNo(row)}`);
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      uiLog('ui', 'lifecycle:approve:error', { raw });
      setError(humanizeLifecycleError(raw));
    } finally {
      setBusy('idle');
    }
  }

  async function onApply(row: LifecyclePlan['candidates'][number]) {
    const approval = approvals[row.proposal_id];
    if (!approval) return;
    setBusy('apply');
    setError(null);
    setNotice(null);
    try {
      const r = await applyLifecycle(row.proposal_id, approval, row.project_id);
      setApplied((prev) => ({ ...prev, [row.proposal_id]: r }));
      setNotice(`${STATUS_LABEL[r.status]}：记忆 #${rowNo(row)}`);
      setPlan(await planLifecycle());
      await loadOutbox();
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      uiLog('ui', 'lifecycle:apply:error', { raw });
      setError(humanizeLifecycleError(raw));
    } finally {
      setBusy('idle');
    }
  }

  const summary = outbox?.summary;
  // 2026-12-13 用户口径：治理统计对所有人可读，正常情况一定能拿到数字；
  // 只有「未登录/会话失效」这种真的读不到时才降级，不再出现「需管理员」。
  const value = (n: number | undefined | null) => (typeof n === 'number' ? n : (outboxDenied ? '需登录' : '不可用'));
  const pendingN = outbox?.pending?.length ?? (summary && typeof summary.pending === 'number' ? summary.pending : null);
  const columns = [
    { label: '候选', n: plan ? plan.count : null, hint: '本页', cls: '' },
    { label: '已审批', n: Object.keys(approvals).length, hint: '本页', cls: '' },
    { label: '生效', n: summary?.applied ?? null, hint: '累计', cls: 'applied' },
    { label: '回滚', n: summary?.rolled_back ?? null, hint: '累计', cls: 'rolled_back' },
  ];

  return (
    <>
      <section className="card">
        <div className="card-hd">
          <h2>治理执行器</h2>
          <span className="badge plain">零写入演算</span>
          <span className="badge plain">单主体</span>
          <div className="right">
            <button type="button" className="btn xs" onClick={() => void refresh()} disabled={busy !== 'idle'}>
              {busy === 'plan' ? '演算中…' : '刷新候选'}
            </button>
            <button type="button" className="btn xs" onClick={() => void loadOutbox()} disabled={busy !== 'idle'}>
              刷新队列
            </button>
          </div>
        </div>
        <div className="pipe">
          {columns.map((c, i) => (
            <div className="pipe-cell" key={c.label}>
              <span className="step">0{i + 1}</span>
              <label>{c.label}</label>
              <b>{c.n === null ? (outboxDenied ? '需登录' : '不可用') : c.n}</b>
              <small>{c.hint}</small>
            </div>
          ))}
        </div>
        <div className="pipe-foot">
          <span className={`badge ${outbox?.available ? 'ok' : 'warn'}`}>{outbox?.available ? '队列正常' : '队列不可读'}</span>
          <span className="badge plain">审批与执行同一主体</span>
          <div className="right"><span>{pendingN === null ? (outboxDenied ? '待重试需登录' : '待重试不可用') : `${pendingN} 待重试`}</span></div>
        </div>
        {outboxDenied && (
          <p className="lp-muted" data-testid="lp-outbox-denied">
            读取治理队列需要登录：当前会话已失效或被拒绝，所以这三项显示「需登录」。候选查看与演算不受影响，重新登录后自动恢复。
          </p>
        )}
      </section>

      <section className="card">
        <div className="card-hd">
          <h2>候选</h2><span className="count">{plan ? plan.count : '未取数'}</span>
          <span className="badge plain">拒绝 ≥2 或派生规则</span><span className="badge plain">零写入</span>
          <div className="right"><span className="badge plain">审批后执行</span></div>
        </div>

        {error && <p className="lp-error" role="alert">这次操作没有完成：{error}</p>}
        {notice && <p className="lp-notice">{notice}</p>}
        {!plan && !error && <p className="lp-muted">正在读取账本…</p>}
        {/* F2：作用域过滤要可见——否则「候选 0」分不清是没数据还是被边界挡掉 */}
        {plan && (plan.filtered_by_scope ?? 0) > 0 && (
          <p className="lp-muted" data-testid="lp-scope-filtered">
            租户/私有池边界过滤 {plan.filtered_by_scope} 条记忆（口径 {plan.scope_rule === 'admin_all' ? '管理员全账本' : '本租户'}）。
          </p>
        )}
        {plan && plan.count === 0 && (
          <p className="lp-muted">当前没有候选：同一记忆需在 ≥2 次不同召回被明确拒绝，或派生记录命中过期、到期或未决冲突规则，才入列。</p>
        )}
        {/* F2：真实账本候选可达四位数（冷记忆归档/合并），全量渲染会卡死页面；
            先按反馈驱动/高风险排序，再取前 N 条，并如实标总数与其中反馈驱动条数 */}
        {plan && plan.count > 0 && (
          <p className="lp-muted" data-testid="lp-order-note">
            排序：反馈驱动（撤销/隔离/置信调整/取代）→ 复核激活 → 归档 → 合并；同类高风险优先。
            共 {plan.count} 条，其中反馈驱动 {feedbackDriven} 条。
          </p>
        )}

        {plan && plan.count > 0 && (
          <div className="table-wrap">
            <table className="cand-table">
              <thead>
                <tr><th>目标</th><th>动作</th><th>阶段</th><th>变更</th><th>依据</th><th>审批</th><th>执行</th></tr>
              </thead>
              <tbody>
                {paged.items.map((row) => {
                  const approval = approvals[row.proposal_id];
                  const result = applied[row.proposal_id];
                  return (
                    <tr key={row.proposal_id}>
                      <td>
                        <div className="mem-cell">
                          <div className="mid">
                            <span>记忆 #{rowNo(row)}</span>
                            {!row.mem_id && <span className="badge plain">派生</span>}
                            <span className="ver">v{row.target_version}</span>
                          </div>
                          <div className="snippet">{row.reason}</div>
                        </div>
                      </td>
                      <td>
                        <span className="badge plain">{actionText(row.action)}</span>
                        {row.risk === 'high' && <span className="badge warn">高风险</span>}
                      </td>
                      <td>{row.stage === 'blocked' ? <span className="badge warn">阻断</span> : <span className="badge info">候选</span>}</td>
                      <td>
                        <span className="patch">
                          <span>改为</span><span className="to">{patchText(row.proposed_patch)}</span>
                        </span>
                      </td>
                      <td><span className="evidence">{row.evidence_count} 条证据</span></td>
                      <td>
                        {approval ? <span className="badge ok">已审批</span> : (
                          <button type="button" className="btn xs" onClick={() => setConfirmAction({ row, kind: 'approve' })}
                            disabled={busy !== 'idle' || row.stage === 'blocked' || Boolean(result)}>审批</button>
                        )}
                      </td>
                      <td>
                        <button type="button" className="btn primary xs" onClick={() => setConfirmAction({ row, kind: 'apply' })}
                          disabled={busy !== 'idle' || !approval || Boolean(result)}>
                          {result ? STATUS_LABEL[result.status] : '执行'}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {plan && plan.count > 0 && (
          <div className="pager lp-pager" data-testid="lp-pagination">
            <span>
              {paged.items.length
                ? `${(paged.page - 1) * pageSize + 1}–${(paged.page - 1) * pageSize + paged.items.length}`
                : '0'} / {plan.count}
            </span>
            <div className="right">
              <select className="pagesize" data-testid="lp-pagesize" aria-label="每页条数"
                value={String(pageSize)} onChange={(e) => { setPageSize(Number(e.target.value)); setPage(1); }}>
                {LIFECYCLE_PAGE_SIZES.map((n) => <option key={n} value={n}>每页 {n}</option>)}
              </select>
              <button type="button" className="pg" data-testid="lp-pg-first" disabled={paged.page <= 1} onClick={() => setPage(1)} title="首页">⏮</button>
              <button type="button" className="pg" data-testid="lp-pg-prev" disabled={paged.page <= 1} onClick={() => setPage(paged.page - 1)} title="上一页">‹</button>
              <span>第 <b>{paged.page}</b> / <b>{paged.totalPages}</b> 页</span>
              <input type="number" min={1} max={paged.totalPages} data-testid="lp-pg-goto" value={paged.page}
                onChange={(e) => { const v = parseInt(e.target.value, 10); if (!Number.isNaN(v) && v >= 1 && v <= paged.totalPages) setPage(v); }} />
              <button type="button" className="pg" data-testid="lp-pg-next" disabled={paged.page >= paged.totalPages} onClick={() => setPage(paged.page + 1)} title="下一页">›</button>
              <button type="button" className="pg" data-testid="lp-pg-last" disabled={paged.page >= paged.totalPages} onClick={() => setPage(paged.totalPages)} title="尾页">⏭</button>
            </div>
          </div>
        )}
        <div className="table-foot"><span className="badge plain">零写入演算</span><span className="badge plain">审计回执</span><span className="badge plain">锁定/置顶自动阻断</span></div>
      </section>

      <div className="cols-2">
        <section className="card">
          <div className="card-hd">
            <h2>执行队列</h2>
            <span className={`badge ${outbox?.available ? 'ok' : 'warn'}`}>{outbox?.available ? '正常' : '不可读'}</span>
            <div className="right"><span>{pendingN === null ? (outboxDenied ? '待重试需登录' : '待重试不可用') : `${pendingN} 待重试`}</span></div>
          </div>
          <div className="outbox-grid">
            <div className="oc"><label>已生效</label><b>{value(summary?.applied)}</b></div>
            <div className="oc"><label>已回滚</label><b>{value(summary?.rolled_back)}</b></div>
            <div className="oc"><label>待重试</label><b>{value(pendingN)}</b></div>
          </div>
          {outbox?.pending?.length ? (
            <ul className="lp-pending">
              {outbox.pending.map((p) => (
                <li key={p.outbox_id}>
                  <span>一条记忆</span> · {actionText(p.action)} · 尝试 {p.attempts} 次
                  {p.reason ? ` · ${humanizeNote(p.reason)}` : ''}
                </li>
              ))}
            </ul>
          ) : (
            <div className="outbox-empty"><span className="tick">✓</span><span>
              {outbox?.available ? '没有未完成条目' : (outboxError ?? humanizeNote(outbox?.reason))}
            </span></div>
          )}
        </section>

        <section className="card">
          <div className="card-hd"><h2>执行约束</h2><span className="badge plain">只读</span></div>
          <div className="kv-row"><span className="k">审批</span><span className="v">管理员或项目 owner + 签名</span></div>
          <div className="kv-row"><span className="k">执行</span><span className="v">同一主体</span></div>
          <div className="kv-row"><span className="k">回滚</span><span className="v">同一提案</span></div>
          <div className="kv-row"><span className="k">写入</span><span className="v">队列 → 账本</span></div>
          <div className="pipe-foot"><span className="badge plain">锁定/置顶阻断</span><span className="badge plain">不复制判定</span></div>
        </section>
      </div>

      {confirmAction && (
        <div className="lp-modal-mask" role="presentation" onClick={() => setConfirmAction(null)}>
          <div className="lp-modal" role="dialog" aria-modal="true" aria-labelledby="lp-modal-title"
            data-testid="lp-confirm" onClick={(e) => e.stopPropagation()}>
            <h3 id="lp-modal-title">
              {confirmAction.kind === 'approve' ? '确认审批这条调整？' : '确认执行这条调整？'}
            </h3>
            <dl className="lp-confirm-list">
              <div><dt>记忆</dt><dd>#{rowNo(confirmAction.row)}（第 {confirmAction.row.target_version} 版）</dd></div>
              <div><dt>动作</dt><dd>{actionText(confirmAction.row.action)}{confirmAction.row.risk === 'high' ? ' · 高风险' : ''}</dd></div>
              <div><dt>改为</dt><dd>{patchText(confirmAction.row.proposed_patch)}</dd></div>
              <div><dt>依据</dt><dd>{confirmAction.row.evidence_count} 条证据</dd></div>
              <div><dt>原因</dt><dd>{confirmAction.row.reason}</dd></div>
            </dl>
            <p className="lp-muted">
              {confirmAction.kind === 'approve'
                ? '审批只是签一张「本页有效」的通行证，不会改动记忆；之后还要点「执行」才会真正写入。'
                : '执行会真正写入记忆账本，可能改变这条记忆的状态；成功后可在审计里查到这次操作。'}
            </p>
            <div className="lp-modal-actions">
              <button type="button" className="btn xs" onClick={() => setConfirmAction(null)}>取消</button>
              <button type="button" className="btn primary xs" data-testid="lp-confirm-yes"
                onClick={() => {
                  const p = confirmAction;
                  setConfirmAction(null);
                  void (p.kind === 'approve' ? onApprove(p.row) : onApply(p.row));
                }}>
                确认{confirmAction.kind === 'approve' ? '审批' : '执行'}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
