// 生命周期执行器面板（2026-11-30）：候选 → 审批 → 生效 → 回滚 + outbox 队列
// 全部按钮打真 IPC（lifecycle:op），数字全部来自主进程返回；取不到就写「不可用 / 未装配」，不补 0。
import { useCallback, useEffect, useState } from 'react';
import {
  applyLifecycle, approveLifecycle, loadLifecycleOutbox, planLifecycle,
  type LifecycleApproval, type LifecycleApplyResult, type LifecycleOutboxState, type LifecyclePlan,
} from './lifecycleOpApi.ts';
import './lifecycleProposalPanel.css';

type Busy = 'idle' | 'plan' | 'approve' | 'apply' | 'outbox';

const STATUS_LABEL: Record<LifecycleApplyResult['status'], string> = {
  applied: '已生效', blocked: '已阻断', conflict: '冲突（目标版本已变）', rolled_back: '已回滚',
};

export function LifecycleProposalPanel() {
  const [plan, setPlan] = useState<LifecyclePlan | null>(null);
  const [outbox, setOutbox] = useState<LifecycleOutboxState | null>(null);
  const [approvals, setApprovals] = useState<Record<string, LifecycleApproval>>({});
  const [applied, setApplied] = useState<Record<string, LifecycleApplyResult>>({});
  const [busy, setBusy] = useState<Busy>('idle');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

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

  async function onApprove(row: LifecyclePlan['candidates'][number]) {
    setBusy('approve');
    setError(null);
    setNotice(null);
    try {
      const r = await approveLifecycle(row.proposal_id, row.project_id);
      setApprovals((prev) => ({ ...prev, [row.proposal_id]: r.approval }));
      setNotice(r.signature_status === 'signed'
        ? `已审批（HMAC 已签名）：${row.mem_id}`
        : `已审批（未装配签名密钥：unsigned_no_key，不冒充已签名）：${row.mem_id}`);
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
      setNotice(`执行结果：${STATUS_LABEL[r.status]}（${row.mem_id} · 审计 ${r.audit_request_id}）`);
      setPlan(await planLifecycle());
      await loadOutbox();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy('idle');
    }
  }

  const summary = outbox?.summary;
  const columns = [
    { key: 'candidate', label: '候选', value: plan ? plan.count : null },
    { key: 'approved', label: '已审批（本页）', value: Object.keys(approvals).length },
    { key: 'applied', label: '生效', value: summary ? summary.applied : null },
    { key: 'rolled_back', label: '回滚', value: summary ? summary.rolled_back : null },
  ];

  return (
    <section className="lp-panel">
      <header className="lp-head">
        <div>
          <h2>生命周期执行器</h2>
          <p>
            候选来自真实账本演算（显式 reject ≥2 次不同召回才入列，零写入）；审批与执行均由主进程内核判定，
            审批与执行必须同一主体（当前设计：单主体，无需第二人）。
          </p>
        </div>
        <div className="lp-actions">
          <button type="button" onClick={() => void refresh()} disabled={busy !== 'idle'}>
            {busy === 'plan' ? '演算中…' : '刷新候选'}
          </button>
          <button type="button" onClick={() => void loadOutbox()} disabled={busy !== 'idle'}>
            刷新队列
          </button>
        </div>
      </header>

      {error && <p className="lp-error" role="alert">操作失败：{error}</p>}
      {notice && <p className="lp-notice">{notice}</p>}

      <div className="lp-cols">
        {columns.map((c) => (
          <div key={c.key} className={`lp-col lp-col-${c.key}`}>
            <span className="lp-col-label">{c.label}</span>
            <strong className="lp-col-value">{c.value === null ? '不可用' : c.value}</strong>
          </div>
        ))}
      </div>
      {!outbox?.available && (
        <p className="lp-muted">outbox：{outbox ? (outbox.reason ?? '未装配') : '读取失败（原因见上）'}</p>
      )}

      {!plan && !error && <p className="lp-muted">正在读取账本…</p>}
      {plan && plan.count === 0 && (
        <p className="lp-muted">当前没有候选：需要同一记忆在 ≥2 次不同召回的显式 reject 才会入列。</p>
      )}

      {plan && plan.count > 0 && (
        <table className="lp-table">
          <thead>
            <tr>
              <th>记忆</th><th>阶段</th><th>目标版本</th><th>补丁</th><th>依据</th><th>操作</th>
            </tr>
          </thead>
          <tbody>
            {plan.candidates.map((row) => {
              const approval = approvals[row.proposal_id];
              const result = applied[row.proposal_id];
              return (
                <tr key={row.proposal_id}>
                  <td className="lp-mono" title={row.proposal_id}>{row.mem_id}</td>
                  <td>{row.stage === 'blocked' ? '阻断（locked/pinned）' : '候选'}</td>
                  <td className="lp-mono">v{row.target_version}</td>
                  <td className="lp-mono">
                    {typeof row.proposed_patch.confidence === 'number'
                      ? `confidence → ${row.proposed_patch.confidence}`
                      : row.proposed_patch.decay_class ?? '无补丁字段'}
                  </td>
                  <td>{row.evidence_count} 条反馈</td>
                  <td className="lp-ops">
                    <button
                      type="button"
                      onClick={() => void onApprove(row)}
                      disabled={busy !== 'idle' || row.stage === 'blocked' || Boolean(result) || Boolean(approval)}
                    >
                      {approval ? '已审批' : '审批'}
                    </button>
                    <button
                      type="button"
                      onClick={() => void onApply(row)}
                      disabled={busy !== 'idle' || !approval || Boolean(result)}
                    >
                      {result ? STATUS_LABEL[result.status] : '执行'}
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}

      <section className="lp-outbox">
        <h3>outbox 队列</h3>
        {!outbox?.available && <p className="lp-muted">{outbox?.reason ?? '不可用'}</p>}
        {outbox?.available && (
          <>
            <p className="lp-muted">
              {Object.entries(outbox.summary ?? {}).map(([k, v]) => `${k} ${v}`).join(' · ')}
            </p>
            {outbox.pending?.length ? (
              <ul className="lp-pending">
                {outbox.pending.map((p) => (
                  <li key={p.outbox_id}>
                    <span className="lp-mono">{p.mem_id}</span> · {p.action} · 尝试 {p.attempts} 次
                    {p.reason ? ` · ${p.reason}` : ''}
                  </li>
                ))}
              </ul>
            ) : <p className="lp-muted">没有未完成条目。</p>}
          </>
        )}
      </section>
    </section>
  );
}