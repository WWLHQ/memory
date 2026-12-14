// P6 写回与裁决面板：plan → confirm → apply → undo 全走真 op，冲突只由人工裁决。
// 与页面其余部分一样零演示数据：没有任务就写「没有任务」，没有冲突就写「没有冲突」。
import { useCallback, useEffect, useState } from 'react';
import { fmtTime, kbInvoke } from './knowledgeApi.ts';

interface DocRow {
  doc_id: string;
  title: string;
  path: string;
  source_id: string;
}

interface JobRow {
  job_id: string;
  doc_id: string;
  status: string;
  verify: string | null;
  human_confirmed: boolean;
  created_at: number;
  applied_at: number | null;
}

interface ConflictRow {
  conflict_id: string;
  doc_id: string;
  kind: string;
  status: string;
  sidecar: string | null;
  created_at: number;
}

interface SyncStatus {
  writebackTotal: number;
  confirmFirstN: number;
  jobs: JobRow[];
  compensation: Array<{ job_id: string; doc_id: string; reason: string; created_at: number }>;
  suspended: Array<{ doc_id: string; reason: string | null }>;
  conflicts: ConflictRow[];
  openCount: number;
  pendingPlans: number;
}

interface PlanView {
  planId: string;
  docId: string;
  changed: boolean;
  bytes: number;
  requireHuman: boolean;
  whitelisted: boolean;
  blockCreated: boolean;
  gate: { allow: boolean; reason?: string };
  preview: string | null;
  suggestions: Array<{ key: string; note: string }>;
}

const JOB_TEXT: Record<string, string> = {
  planned: '计划中', confirmed: '已确认', applied: '已写入', verify_failed: '校验失败', undone: '已撤销',
};

const DECISIONS: Array<{ key: string; label: string; hint: string }> = [
  { key: 'resolved_external', label: '以外部为准', hint: '丢掉本地改动' },
  { key: 'resolved_local', label: '以本地为准', hint: '保本地标记块' },
  { key: 'resolved_merge', label: '已手工合并', hint: '你自己改好文件后再点' },
  { key: 'ignored', label: '暂不处理', hint: '关闭但不改文件' },
];

export function SyncPanel() {
  const [docs, setDocs] = useState<DocRow[]>([]);
  const [status, setStatus] = useState<SyncStatus | null>(null);
  const [docId, setDocId] = useState('');
  const [blockText, setBlockText] = useState('');
  const [plan, setPlan] = useState<PlanView | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [msgOk, setMsgOk] = useState(false);

  const say = (text: string, ok: boolean) => { setMsg(text); setMsgOk(ok); };

  const load = useCallback(async () => {
    const [d, s] = await Promise.all([
      kbInvoke<{ docs: DocRow[] }>('docs'),
      kbInvoke<SyncStatus>('syncStatus'),
    ]);
    if (d.ok && d.data) setDocs(d.data.docs);
    if (s.ok && s.data) setStatus(s.data);
    if (!d.ok || !s.ok) say(d.error ?? s.error ?? '读取写回状态失败', false);
  }, []);

  useEffect(() => { void load(); }, [load]);

  const plan4 = async () => {
    if (!docId) { say('先选一份文档', false); return; }
    setBusy(true);
    const payload: Record<string, unknown> = { docId };
    if (blockText.trim()) payload.blockText = blockText;
    const r = await kbInvoke<PlanView>('syncPlan', payload);
    if (r.ok && r.data) {
      setPlan(r.data);
      setJobId(null);
      say(r.data.changed
        ? `计划已生成：${r.data.bytes} 字节${r.data.blockCreated ? '（将新建标记块）' : '（将更新标记块）'}${r.data.gate.allow ? '' : '；闸门当前拒绝'}`
        : '内容与目标一致，无需写回', r.data.changed);
    } else {
      setPlan(null);
      say(r.error ?? '生成计划失败', false);
    }
    await load();
    setBusy(false);
  };

  const confirm = async () => {
    if (!plan) return;
    setBusy(true);
    const r = await kbInvoke<{ job: JobRow }>('syncConfirm', { planId: plan.planId });
    if (r.ok && r.data) {
      setJobId(r.data.job.job_id);
      say(`已登记写回任务（${r.data.job.job_id}），下一步点「执行写入」`, true);
    } else say(r.error ?? '确认失败', false);
    await load();
    setBusy(false);
  };

  const apply = async () => {
    if (!plan || !jobId) return;
    setBusy(true);
    const r = await kbInvoke<{ verify: string; snapshot: string | null }>('syncApply', { jobId, planId: plan.planId });
    if (r.ok && r.data) {
      say(`写入完成，回读校验 ${r.data.verify === 'ok' ? '通过' : '失败（已进补偿队列）'}`, r.data.verify === 'ok');
      setPlan(null);
      setJobId(null);
    } else say(r.error ?? '写入失败', false);
    await load();
    setBusy(false);
  };

  const undo = async (id: string) => {
    setBusy(true);
    const r = await kbInvoke<{ restored: boolean }>('syncUndo', { jobId: id });
    say(r.ok ? '已从快照恢复原文' : (r.error ?? '撤销失败'), r.ok);
    await load();
    setBusy(false);
  };

  const resolve = async (conflictId: string, decision: string) => {
    setBusy(true);
    const r = await kbInvoke<{ resumed: boolean }>('conflictResolve', { conflictId, decision });
    say(r.ok
      ? (r.data?.resumed ? '已裁决；该文档没有其他冲突，写回已恢复' : '已裁决；该文档还有未裁决冲突，写回仍暂停')
      : (r.error ?? '裁决失败'), r.ok);
    await load();
    setBusy(false);
  };

  const open = status?.conflicts.filter((c) => c.status === 'open') ?? [];
  const jobs = status?.jobs ?? [];

  return (
    <>
      <div className="kpis">
        <div className="kpi">
          <div className="k">累计写回</div>
          <div className="v">{status ? status.writebackTotal : '未取数'}</div>
          <div className="d">前 {status?.confirmFirstN ?? 10} 次须逐次人工确认</div>
        </div>
        <div className={`kpi ${open.length > 0 ? 'warn' : 'ok'}`}>
          <div className="k">待裁决冲突</div>
          <div className="v" data-testid="kb-open-conflicts">{status ? open.length : '未取数'}</div>
          <div className="d">不静默择一；有冲突即暂停该文档</div>
        </div>
        <div className="kpi">
          <div className="k">写回任务</div>
          <div className="v">{status ? jobs.length : '未取数'}</div>
          <div className="d">保留最近 200 条，undo 按 job_id</div>
        </div>
        <div className={`kpi ${(status?.compensation.length ?? 0) > 0 ? 'warn' : ''}`}>
          <div className="k">补偿队列</div>
          <div className="v">{status ? status.compensation.length : '未取数'}</div>
          <div className="d">写入后回读不一致的进这里，不回滚</div>
        </div>
      </div>

      <div className="card mt14">
        <div className="card-hd"><h2>生成写回计划</h2><div className="right"><span className="badge warn">默认 deny · 逐源开启</span></div></div>
        <div className="card-bd">
          <div className="kb-form">
            <select className="kb-input" value={docId} data-testid="kb-sync-doc"
              onChange={(e) => { setDocId(e.target.value); setPlan(null); setJobId(null); }}>
              <option value="">选择要写回的文档（仅本地 Markdown 源）</option>
              {docs.map((d) => (
                <option key={d.doc_id} value={d.doc_id}>{d.title} — {d.source_id}</option>
              ))}
            </select>
            <textarea className="kb-input kb-textarea" rows={4} value={blockText}
              placeholder="标记块内容（留空＝用该文档已写入的 L1 结论自动生成）"
              data-testid="kb-sync-block" onChange={(e) => setBlockText(e.target.value)} />
            <div className="kb-form-actions">
              <button className="btn xs primary" type="button" data-testid="kb-sync-plan"
                disabled={busy || !docId} onClick={() => void plan4()}>生成计划</button>
              <button className="btn xs" type="button" data-testid="kb-sync-confirm"
                disabled={busy || !plan || !plan.changed} onClick={() => void confirm()}>确认写回</button>
              <button className="btn xs" type="button" data-testid="kb-sync-apply"
                disabled={busy || !jobId} onClick={() => void apply()}>执行写入</button>
            </div>
          </div>

          {plan ? (
            <div className="kb-plan" data-testid="kb-sync-plan-view">
              <div className="note">
                计划 <span className="kb-mono">{plan.planId}</span> · {plan.bytes} 字节 ·
                {plan.blockCreated ? ' 新建标记块' : ' 更新标记块'} ·
                <span className={`badge ${plan.whitelisted ? 'ok' : 'bad'}`}>{plan.whitelisted ? '白名单内' : '未开写回'}</span>
                {plan.requireHuman ? <span className="badge warn">需人工确认</span> : null}
              </div>
              {plan.gate.allow ? null : <div className="kb-inline-note bad">闸门拒绝：{plan.gate.reason}</div>}
              {plan.suggestions.length > 0 ? (
                <div className="note mt12">只进建议、不写回：{plan.suggestions.map((s) => s.key).join('、')}</div>
              ) : null}
              <pre className="kb-diff">{plan.preview ?? '（无可写文本）'}</pre>
            </div>
          ) : null}

          {msg ? <div className={`kb-inline-note ${msgOk ? 'ok' : 'bad'}`} data-testid="kb-sync-msg">{msg}</div> : null}
        </div>
        <div className="card-ft">写入前存快照（最多 5 版）；确认后目标被别人改过会拒写（E_TARGET_CHANGED），写入后回读不一致进补偿队列且不回滚。</div>
      </div>

      <div className="card mt14">
        <div className="card-hd"><h2>待裁决冲突</h2><div className="right"><span className="badge violet">人工裁决</span></div></div>
        <div className="card-bd">
          {open.length === 0 ? (
            <div className="kb-empty" data-testid="kb-conflict-empty">
              {status ? '当前没有待裁决冲突。' : '未取数：未连接桌面宿主。'}标记块畸形或双改重叠时会在这里出现，裁决前该文档暂停写回。
            </div>
          ) : (
            <div className="table-wrap">
              <table className="table" data-testid="kb-conflict-table">
                <thead><tr><th>冲突</th><th>文档</th><th>类型</th><th>旁车</th><th>产生时间</th><th className="act">裁决</th></tr></thead>
                <tbody>
                  {open.map((c) => (
                    <tr key={c.conflict_id} data-testid={`kb-conflict-${c.conflict_id}`}>
                      <td className="kb-mono">{c.conflict_id}</td>
                      <td className="kb-mono">{c.doc_id}</td>
                      <td>{c.kind}</td>
                      <td className="note">{c.sidecar ?? '仅记旁表'}</td>
                      <td>{fmtTime(c.created_at)}</td>
                      <td className="act">
                        {DECISIONS.map((d) => (
                          <button key={d.key} className="btn xs" type="button" title={d.hint}
                            disabled={busy} onClick={() => void resolve(c.conflict_id, d.key)}>{d.label}</button>
                        ))}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
        <div className="card-ft">裁决结果写回后双方来源都保留可追溯；「暂不处理」只关闭条目，不改文件。</div>
      </div>

      <div className="card mt14">
        <div className="card-hd"><h2>写回任务</h2><div className="right"><span className="note">最近的在前</span></div></div>
        <div className="card-bd">
          {jobs.length === 0 ? (
            <div className="kb-empty" data-testid="kb-job-empty">{status ? '还没有写回任务。' : '未取数：未连接桌面宿主。'}</div>
          ) : (
            <div className="table-wrap">
              <table className="table" data-testid="kb-job-table">
                <thead><tr><th>任务</th><th>文档</th><th>状态</th><th>回读</th><th>时间</th><th className="act">操作</th></tr></thead>
                <tbody>
                  {[...jobs].reverse().map((j) => (
                    <tr key={j.job_id}>
                      <td className="kb-mono">{j.job_id.slice(-12)}</td>
                      <td className="kb-mono">{j.doc_id}</td>
                      <td><span className={`badge ${j.status === 'applied' ? 'ok' : j.status === 'verify_failed' ? 'bad' : ''}`}>{JOB_TEXT[j.status] ?? j.status}</span></td>
                      <td>{j.verify === 'ok' ? '通过' : j.verify === 'failed' ? '不一致' : '未回读'}</td>
                      <td>{fmtTime(j.applied_at ?? j.created_at)}</td>
                      <td className="act">
                        <button className="btn xs" type="button" disabled={busy || j.status !== 'applied'}
                          onClick={() => void undo(j.job_id)}>撤销</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
        <div className="card-ft">撤销按 job_id 从快照恢复并同样回读校验；撤销会把「前 10 次」计数减 1。</div>
      </div>
    </>
  );
}
