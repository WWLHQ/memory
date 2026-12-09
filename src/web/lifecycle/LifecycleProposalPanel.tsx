// 生命周期执行器：候选 → 审批 → 生效 → 回滚 + outbox 队列。
// 全部数字来自主进程；审批只在本页会话有效，因此明确写「本页」，不冒充持久队列。
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  applyLifecycle, approveLifecycle, loadLifecycleOutbox, planLifecycle,
  type LifecycleApproval, type LifecycleApplyResult, type LifecycleOutboxState, type LifecyclePlan,
} from './lifecycleOpApi.ts';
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

/** 单页最多渲染的候选行数（真实账本可达四位数）；总数仍按 plan.count 展示 */
const VISIBLE_CANDIDATES = 200;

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

/** S3-2：六类动作的中文标签只在这一处维护；未知动作原样显示，不猜。 */
const ACTION_LABEL: Record<string, string> = {
  refresh: '复核激活', supersede: '取代旧版', revoke: '撤销',
  quarantine: '隔离', merge: '合并', archive: '归档',
};

/** S3-3：派生记录候选没有 mem_id，用真实 target_reflection_id 展示，绝不补造 id。 */
function targetLabel(row: { mem_id?: string; target_reflection_id?: string | null; proposal_id: string }): string {
  return row.mem_id || row.target_reflection_id || row.proposal_id;
}

export function LifecycleProposalPanel({ onStats }: { onStats?: (s: GovernanceStats) => void }) {
  const [plan, setPlan] = useState<LifecyclePlan | null>(null);
  const [outbox, setOutbox] = useState<LifecycleOutboxState | null>(null);
  const [approvals, setApprovals] = useState<Record<string, LifecycleApproval>>({});
  const [applied, setApplied] = useState<Record<string, LifecycleApplyResult>>({});
  const [busy, setBusy] = useState<Busy>('idle');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // F2：只排展示序，plan.candidates 本体与 plan.count 原样保留
  const ordered = useMemo(() => [...(plan?.candidates ?? [])].sort(candidateRank), [plan]);
  const feedbackDriven = ordered.filter((r) => FEEDBACK_DRIVEN.has(r.action)).length;

  const loadOutbox = useCallback(async () => {
    try {
      setOutbox(await loadLifecycleOutbox());
    } catch (err) {
      setOutbox(null);
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  const refresh = useCallback(async () => {
    setBusy('plan');
    setError(null);
    try {
      setPlan(await planLifecycle());
      await loadOutbox();
    } catch (err) {
      setPlan(null);
      setError(err instanceof Error ? err.message : String(err));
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
        ? `已审批：${targetLabel(row)}`
        : `已审批（未装配签名密钥）：${targetLabel(row)}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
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
      setNotice(`${STATUS_LABEL[r.status]}：${targetLabel(row)} · ${r.audit_request_id}`);
      setPlan(await planLifecycle());
      await loadOutbox();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy('idle');
    }
  }

  const summary = outbox?.summary;
  const value = (n: number | undefined | null) => (typeof n === 'number' ? n : '不可用');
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
              <b>{c.n === null ? '不可用' : c.n}</b>
              <small>{c.hint}</small>
            </div>
          ))}
        </div>
        <div className="pipe-foot">
          <span className={`badge ${outbox?.available ? 'ok' : 'warn'}`}>{outbox?.available ? '队列正常' : '队列不可用'}</span>
          <span className="badge plain">审批与执行同一主体</span>
          <div className="right"><span>{pendingN === null ? '待重试不可用' : `${pendingN} 待重试`}</span></div>
        </div>
      </section>

      <section className="card">
        <div className="card-hd">
          <h2>候选</h2><span className="count">{plan ? plan.count : '未取数'}</span>
          <span className="badge plain">拒绝 ≥2 或派生规则</span><span className="badge plain">零写入</span>
          <div className="right"><span className="badge plain">审批后执行</span></div>
        </div>

        {error && <p className="lp-error" role="alert">操作失败：{error}</p>}
        {notice && <p className="lp-notice">{notice}</p>}
        {!plan && !error && <p className="lp-muted">正在读取账本…</p>}
        {/* F2：作用域过滤要可见——否则「候选 0」分不清是没数据还是被边界挡掉 */}
        {plan && (plan.filtered_by_scope ?? 0) > 0 && (
          <p className="lp-muted" data-testid="lp-scope-filtered">
            租户/私有池边界过滤 {plan.filtered_by_scope} 条记忆（口径 {plan.scope_rule === 'admin_all' ? '管理员全账本' : '本租户'}）。
          </p>
        )}
        {plan && plan.count === 0 && (
          <p className="lp-muted">当前没有候选：同一记忆需在 ≥2 次不同召回被显式拒绝，或派生记录命中 stale/TTL/未决冲突规则，才入列。</p>
        )}
        {/* F2：真实账本候选可达四位数（冷记忆归档/合并），全量渲染会卡死页面；
            先按反馈驱动/高风险排序，再取前 N 条，并如实标总数与其中反馈驱动条数 */}
        {plan && plan.count > 0 && (
          <p className="lp-muted" data-testid="lp-order-note">
            排序：反馈驱动（撤销/隔离/置信调整/取代）→ 复核激活 → 归档 → 合并；同类高风险优先。
            共 {plan.count} 条，其中反馈驱动 {feedbackDriven} 条。
          </p>
        )}
        {plan && plan.count > VISIBLE_CANDIDATES && (
          <p className="lp-muted" data-testid="lp-truncated">
            候选共 {plan.count} 条，本页按上述顺序只渲染前 {VISIBLE_CANDIDATES} 条。
          </p>
        )}

        {plan && plan.count > 0 && (
          <div className="table-wrap">
            <table className="cand-table">
              <thead>
                <tr><th>目标</th><th>动作</th><th>阶段</th><th>变更</th><th>依据</th><th>审批</th><th>执行</th></tr>
              </thead>
              <tbody>
                {ordered.slice(0, VISIBLE_CANDIDATES).map((row) => {
                  const approval = approvals[row.proposal_id];
                  const result = applied[row.proposal_id];
                  return (
                    <tr key={row.proposal_id}>
                      <td>
                        <div className="mem-cell">
                          <div className="mid">
                            <span>{targetLabel(row)}</span>
                            {!row.mem_id && <span className="badge plain">派生</span>}
                            <span className="ver">v{row.target_version}</span>
                          </div>
                          <div className="snippet" title={row.proposal_id}>{row.reason}</div>
                        </div>
                      </td>
                      <td>
                        <span className="badge plain">{ACTION_LABEL[row.action] ?? row.action}</span>
                        {row.risk === 'high' && <span className="badge warn">高风险</span>}
                      </td>
                      <td>{row.stage === 'blocked' ? <span className="badge warn">阻断</span> : <span className="badge info">候选</span>}</td>
                      <td>
                        <span className="patch">
                          <span>置信度</span><span className="arrow">→</span>
                          <span className="to">{typeof row.proposed_patch.confidence === 'number' ? row.proposed_patch.confidence : row.proposed_patch.decay_class ?? '无补丁'}</span>
                        </span>
                      </td>
                      <td><span className="evidence">{row.evidence_count} 条证据</span></td>
                      <td>
                        {approval ? <span className="badge ok">已审批</span> : (
                          <button type="button" className="btn xs" onClick={() => void onApprove(row)}
                            disabled={busy !== 'idle' || row.stage === 'blocked' || Boolean(result)}>审批</button>
                        )}
                      </td>
                      <td>
                        <button type="button" className="btn primary xs" onClick={() => void onApply(row)}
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
        <div className="table-foot"><span className="badge plain">零写入演算</span><span className="badge plain">审计回执</span><span className="badge plain">锁定/置顶自动阻断</span></div>
      </section>

      <div className="cols-2">
        <section className="card">
          <div className="card-hd">
            <h2>执行队列</h2>
            <span className={`badge ${outbox?.available ? 'ok' : 'warn'}`}>{outbox?.available ? '正常' : '不可用'}</span>
            <div className="right"><span>{pendingN === null ? '待重试不可用' : `${pendingN} 待重试`}</span></div>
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
                  <span className="lp-mono">{p.mem_id}</span> · {p.action} · 尝试 {p.attempts} 次
                  {p.reason ? ` · ${p.reason}` : ''}
                </li>
              ))}
            </ul>
          ) : (
            <div className="outbox-empty"><span className="tick">✓</span><span>{outbox?.available ? '没有未完成条目' : (outbox?.reason ?? '未装配')}</span></div>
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
    </>
  );
}
