// 冲突裁决 · 按功能重构设计稿：待裁决（队列 + 旧/新对照 + 四动作）与处理记录。
// 队列、历史、裁决全部走真实内核账本；读不到就是错误态，绝不用演示冲突冒充。
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useHostTheme } from '../shared/hostTheme.ts';
import { KernelLoadError, kernelErrorText, useKernelLoad } from '../shared/kernelLoad.tsx';
import { publishSelection } from '../shared/selectionChannel.ts';
import { coreConflictHistory, coreConflicts, coreVerdict, type ConflictHistoryRow, type VerdictOutcome } from './coreDispute.ts';
import { auditPair, overdueDays } from './logic.ts';
import { useDisputeMirror } from './useDisputeMirror.ts';
import type { ConflictRecord, Verdict } from './types.ts';
import '../shared/p7Dispute.css';

const VERDICTS: { key: Verdict; label: string; desc: string; note: string; cls: string }[] = [
  { key: 'auto_override', label: '自动覆盖', desc: '旧值归档，新值置信 +0.1', note: '将旧值归档，新值置信 +0.1；冲突出队。', cls: '' },
  { key: 'user_confirm', label: '人工确认', desc: '保留旧值，新值挂争议', note: '保留旧值，新值挂争议；冲突仍待后续裁决。', cls: 'primary' },
  { key: 'merge', label: '合并', desc: '两条归档，生成合并记忆', note: '两条记忆归档，生成一条合并记忆；冲突出队。', cls: 'danger' },
  { key: 'hold', label: '挂起', desc: '维持争议，等待后续', note: '维持争议，等待后续处理；冲突仍待裁决。', cls: 'danger' },
];
const TYPE_LABEL: Record<string, string> = {
  direct_contradiction: '直接矛盾',
  partial_overlap: '部分重叠',
  context_dependent: '语境相关',
  uncertain: '不确定',
};
const TYPE_CLASS: Record<string, string> = {
  direct_contradiction: 'direct',
  partial_overlap: 'partial',
  context_dependent: 'context',
  uncertain: '',
};

function timeText(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function DisputePage({ load = coreConflicts, loadHistory = coreConflictHistory, verdict = coreVerdict }: {
  load?: () => Promise<ConflictRecord[]>;
  loadHistory?: () => Promise<ConflictHistoryRow[]>;
  verdict?: (rec: ConflictRecord, v: Verdict) => Promise<VerdictOutcome>;
} = {}) {
  useHostTheme();
  const ledger = useKernelLoad<ConflictRecord[]>('dispute', load);
  const { phase, data, error: loadError, retry } = ledger;
  const conflicts = useMemo(() => data ?? [], [data]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [tab, setTab] = useState<'pending' | 'history'>('pending');
  const [filter, setFilter] = useState<'all' | 'overdue'>('all');
  const [histFilter, setHistFilter] = useState<'all' | 'resolved' | 'pending'>('all');
  const [history, setHistory] = useState<ConflictHistoryRow[]>([]);
  const [liveHistory, setLiveHistory] = useState<ConflictHistoryRow[]>([]);
  const [historyErr, setHistoryErr] = useState<string | null>(null);
  const [pendingVerdict, setPendingVerdict] = useState<Verdict | null>(null);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<{ text: string; bad?: boolean } | null>(null);
  const mirror = useDisputeMirror();

  const reloadHistory = useCallback(async () => {
    try {
      setHistory(await loadHistory());
      setHistoryErr(null);
    } catch (e) {
      setHistoryErr(kernelErrorText(e));
    }
  }, [loadHistory]);

  useEffect(() => { if (phase === 'ok') void reloadHistory(); }, [phase, reloadHistory]);
  useEffect(() => {
    if (phase === 'ok') setSelectedId((cur) => (conflicts.some((r) => r.id === cur) ? cur : conflicts[0]?.id ?? null));
  }, [phase, conflicts]);

  const now = Date.now();
  const sorted = useMemo(() => [...conflicts].sort((a, b) => b.overdue_days - a.overdue_days), [conflicts]);
  const overdue = sorted.filter((c) => c.overdue_days > 7);
  const visible = filter === 'overdue' ? overdue : sorted;
  const selected = conflicts.find((c) => c.id === selectedId) ?? null;

  useEffect(() => {
    if (!selected) { publishSelection(null); return; }
    publishSelection({
      v: 1, page: 'dispute.html', title: `冲突 ${selected.id}`, subtitle: '真实账本 pending 冲突 · 内核检测结果原样回传',
      fields: [
        { k: '旧记忆', v: selected.old_id, mono: true }, { k: '新记忆', v: selected.new_id, mono: true },
        { k: '旧置信度', v: String(selected.old_confidence) }, { k: '新置信度', v: String(selected.new_confidence) },
        { k: '创建时间', v: selected.created_at }, { k: '超期天数', v: `${overdueDays(selected.created_at, Date.now())} 天` },
      ],
    });
  }, [selected]);

  const histRows = (liveHistory.length
    ? [...liveHistory, ...history.filter((h) => !liveHistory.some((x) => x.request_id === h.request_id))]
    : history
  ).filter((h) => histFilter === 'all' || (histFilter === 'resolved' ? !h.pending : h.pending));

  async function executeVerdict() {
    if (!selected || !pendingVerdict || busy) return;
    setBusy(true);
    try {
      const out = await verdict(selected, pendingVerdict);
      const reqId = out.kernel_request_ids[0] ?? '';
      const evt = auditPair(selected, pendingVerdict, reqId);
      const pending = pendingVerdict === 'user_confirm' || pendingVerdict === 'hold';
      setLiveHistory((prev) => [{
        request_id: reqId, verdict: pendingVerdict, pending, resolved: !pending,
        conflict_id: selected.id, old_id: selected.old_id, new_id: selected.new_id,
        ts: Date.now(), note: `${evt.note}${out.merged_mem_id ? `（合并记忆 ${out.merged_mem_id}）` : ''}（本页即时）`,
      }, ...prev]);
      mirror.audit('dispute', selected, pendingVerdict, reqId);
      setToast({ text: reqId ? `${evt.note}（${reqId}）` : `${evt.note}（内核未返回请求号）` });
      setPendingVerdict(null);
      ledger.replace(await load());
      await reloadHistory();
    } catch (e) {
      setToast({ text: `裁决失败：${kernelErrorText(e)}`, bad: true });
    } finally {
      setBusy(false);
    }
  }

  const typeLabel = (c: ConflictRecord) => (c.conflict_type ? TYPE_LABEL[c.conflict_type] : '未检测');
  const ageText = (c: ConflictRecord) => c.overdue_days <= 0 ? '今天' : c.overdue_days > 7 ? `超期 ${c.overdue_days} 天` : `等待 ${c.overdue_days} 天`;

  return (
    <div className="p7-page cv-page" data-testid="dispute-page">
      <div className="page">
        <div className="page-head" data-testid="dispute-head">
          <div>
            <h1>冲突裁决</h1>
            <div className="page-sub">
              <span className={`live ${phase === 'loading' ? 'wait' : phase === 'error' ? 'bad' : overdue.length ? 'wait' : ''}`} />
              <span>{phase === 'ok' ? `${sorted.length} 条待裁决` : phase === 'loading' ? '读取中' : '队列不可用'}</span>
              <span className="sep" /><span>{phase === 'ok' ? `${overdue.length} 条超期` : '超期 —'}</span>
              <span className="sep" /><span>本机账本</span>
              <span className="sr-only" data-testid="dispute-count">{phase === 'ok' ? `${sorted.length} 条待裁决 · ${overdue.length} 条超期` : '队列不可用'}</span>
            </div>
          </div>
          <div className="ph-actions">
            <button className="btn ghost" type="button" data-testid="dispute-rules-btn">口径</button>
            <button className="iconbtn" type="button" title="刷新" aria-label="刷新" data-testid="dispute-refresh" onClick={() => retry()} disabled={phase === 'loading'}>↻</button>
          </div>
        </div>

        <div className="tabs" role="tablist" aria-label="冲突裁决工作区">
          <button className={`tab${tab === 'pending' ? ' active' : ''}`} type="button" role="tab" aria-selected={tab === 'pending'} data-testid="dispute-tab-pending" onClick={() => setTab('pending')}>待裁决<span className="num">{phase === 'ok' ? sorted.length : '…'}</span></button>
          <button className={`tab${tab === 'history' ? ' active' : ''}`} type="button" role="tab" aria-selected={tab === 'history'} data-testid="dispute-tab-history" onClick={() => setTab('history')}>处理记录<span className="num">{historyErr ? '…' : history.length}</span></button>
        </div>

        {phase === 'loading' && <div className="card"><div className="card-bd mini">加载真实账本中…</div></div>}
        {phase === 'error' && <KernelLoadError what="读取待裁决冲突队列" error={loadError} onRetry={retry} />}

        {phase === 'ok' && tab === 'pending' && (
          <section aria-label="待裁决冲突">
            <div className="toolbar">
              <div className="seg" data-testid="dispute-filter" aria-label="筛选待裁决冲突">
                <button className={filter === 'all' ? 'on' : ''} type="button" aria-pressed={filter === 'all'} data-testid="dispute-filter-all" onClick={() => setFilter('all')}>全部 <b>{sorted.length}</b><span className="sr-only">待裁决队列（{sorted.length}）</span></button>
                <button className={filter === 'overdue' ? 'on' : ''} type="button" aria-pressed={filter === 'overdue'} data-testid="dispute-filter-overdue" onClick={() => setFilter('overdue')}>超期 &gt;7 天 <b>{overdue.length}</b></button>
                <button type="button" className="badge" data-testid="dispute-filter-type" disabled title="内核无检测引擎，冲突类型未采样">类型：write / sync（不可用）</button>
              </div>
              <div className="right"><span className="mini">{filter === 'overdue' ? '只显示等待超过 7 天的冲突' : '按等待时长排序'}</span></div>
            </div>
            <div className="case-shell">
              <aside className="side" aria-label="待裁决队列">
                <div className="side-hd"><b>待裁决</b><span className="n">{sorted.length}</span></div>
                <div className="side-scroll">
                  <ul className="cq-list" id="queue" data-testid="queue">
                    {sorted.length === 0 ? (
                      <li><div className="side-empty" data-testid="dispute-empty"><div className="ec">⚖</div><b>没有待裁决冲突</b><span>本机账本当前没有待处理冲突。</span><span className="sr-only">当前账本无待裁决冲突</span></div></li>
                    ) : visible.length === 0 ? (
                      <li><div className="side-empty" data-testid="queue-filter-empty"><div className="ec">✓</div><b>没有超期冲突</b><span>账本共 {sorted.length} 条待裁决，均未超过 7 天。</span><button className="btn sm" type="button" onClick={() => setFilter('all')}>查看全部</button></div></li>
                    ) : visible.map((c, i) => (
                      <li className={`cq-li${c.id === selectedId ? ' selected' : ''}${c.overdue_days > 7 ? ' overdue' : ''}`} key={c.id}>
                        <button className="cq" type="button" data-testid={`queue-item-${i}`} aria-current={c.id === selectedId ? 'true' : undefined} onClick={() => { setSelectedId(c.id); setPendingVerdict(null); }}>
                          <span className="cq-top"><span className={`cq-type ${c.conflict_type ? TYPE_CLASS[c.conflict_type] : ''}`}>{typeLabel(c)}</span><span className={`cq-age${c.overdue_days > 7 ? ' bad' : ''}`}>{ageText(c)}</span></span>
                          <span className="cq-content"><span className="cq-val old" title={c.old_content}>{c.old_content}</span><span className="cq-arrow">→</span><span className="cq-val new" title={c.new_content}>{c.new_content}</span></span>
                          <span className="cq-meta"><span className="id">{c.id}</span><span className="conf">置信 {c.old_confidence.toFixed(2)} / {c.new_confidence.toFixed(2)}</span><span className="sr-only">{c.old_id} {c.new_id} {c.old_confidence}</span></span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              </aside>
              <section className="detail" id="detail" data-testid="detail" aria-label="冲突对比与裁决">
                <div className="detail-inner">
                  <div className="detail-hd">
                    <h2>双栏对比 · {selected ? selected.id : '未选中'}</h2>
                    {selected && <div className="detail-badges"><span className={`badge ${selected.overdue_days > 7 ? 'bad' : 'plain'}`}>{ageText(selected)}</span><span className={`badge ${selected.conflict_type === 'direct_contradiction' ? 'bad' : selected.conflict_type === 'partial_overlap' ? 'warn' : selected.conflict_type ? 'info' : ''}`}>{typeLabel(selected)}</span></div>}
                  </div>
                  <div className="detail-note"><span>来源</span><span className="mono">{selected ? `${selected.old_id} → ${selected.new_id}` : '未选中'}</span><span className="sep" /><span>{selected ? `创建 ${new Date(selected.created_at).toLocaleString('zh-CN', { hour12: false })}` : '从左侧选择一条冲突开始'}</span></div>
                  <div className="compare" data-testid="compare-panel">
                    <span className="sr-only">双栏对比</span>
                    {selected ? <span className="sr-only">{selected.old_id} → {selected.new_id} 候选</span> : null}
                    {selected ? (
                      <>
                        <article className="cmp old" data-testid="panel-old"><div className="cmp-hd"><span className="cmp-side">旧值</span><span className="cmp-conf">置信 {selected.old_confidence.toFixed(2)}</span></div><div className="cmp-bd"><p className="cmp-text"><del>{selected.old_content}</del></p></div><div className="cmp-ft"><span className="id" title={selected.old_id}>{selected.old_id}</span></div></article>
                        <article className="cmp new" data-testid="panel-new"><div className="cmp-hd"><span className="cmp-side">新值</span><span className="cmp-conf">置信 {selected.new_confidence.toFixed(2)}</span></div><div className="cmp-bd"><p className="cmp-text"><ins>{selected.new_content}</ins></p></div><div className="cmp-ft"><span className="id" title={selected.new_id}>{selected.new_id}</span></div></article>
                      </>
                    ) : <div className="cmp-empty" data-testid="compare-empty"><b>{filter === 'overdue' ? '没有超期冲突' : '选择左侧一条冲突'}</b><span>{filter === 'overdue' ? `切换到“全部”查看 ${sorted.length} 条待裁决。` : '旧值与新值会在这里并排对照。'}</span></div>}
                  </div>
                  <div className="verdict" data-testid="verdict-panel">
                    <div className="toolbar" data-testid="dispute-verdict-mode"><span className="mini">裁决方式</span><button type="button" className="badge info" aria-pressed="true" data-testid="dispute-mode-human">人工裁决</button><button type="button" className="badge" data-testid="dispute-mode-ai" disabled title="内核未提供 AI 裁决通道">AI 裁决（不可用）</button></div>
                    <div className="verdict-hd"><b>如何处理</b><span className="mini">{selected ? '选择一种处理方式后确认' : '未选择冲突'}</span></div>
                    <div className="v-grid" data-testid="verdict-buttons">
                      {VERDICTS.map((v) => (
                        <button className={`v-btn ${v.cls}${pendingVerdict === v.key ? ' on' : ''}`} type="button" key={v.key} data-testid={`verdict-${v.key}`} disabled={!selected || busy} onClick={() => setPendingVerdict(v.key)}>
                          <span className="v-label">{v.label}</span><span className="v-desc">{v.desc}</span>
                        </button>
                      ))}
                    </div>
                    {selected && pendingVerdict && (
                      <div className="confirm" data-testid="verdict-confirm">
                        <div className="confirm-text"><b>{VERDICTS.find((v) => v.key === pendingVerdict)?.label}</b> · {VERDICTS.find((v) => v.key === pendingVerdict)?.note}</div>
                        <div className="confirm-actions"><button className="btn sm" type="button" data-testid="verdict-confirm-cancel" onClick={() => setPendingVerdict(null)}>取消</button><button className="btn sm primary" type="button" data-testid="verdict-confirm-exec" disabled={busy} onClick={() => void executeVerdict()}>{busy ? '执行中…' : '确认执行'}</button></div>
                      </div>
                    )}
                    <div className="verdict-foot" data-testid="req-hint"><span className="dot" /><span>回执由内核返回，旧 / 新成对写入审计</span></div>
                  </div>
                </div>
              </section>
            </div>
          </section>
        )}

        {phase === 'ok' && (
          <section data-testid="dispute-history" aria-label="处理记录" hidden={tab !== 'history'}>
            <div className="toolbar">
              <div className="seg" data-testid="history-filter" aria-label="筛选处理记录">
                {([['all', '全部'], ['resolved', '已落定'], ['pending', '保持待裁决']] as const).map(([k, label]) => {
                  const n = k === 'all' ? history.length : k === 'resolved' ? history.filter((h) => !h.pending).length : history.filter((h) => h.pending).length;
                  return <button key={k} className={histFilter === k ? 'on' : ''} type="button" aria-pressed={histFilter === k} data-testid={`history-filter-${k}`} onClick={() => setHistFilter(k)}>{label} <b>{n}</b></button>;
                })}
              </div>
              <div className="right"><span className="mini">账本回执</span></div>
            </div>
            <div className="hist-card" data-testid="audit-log">
              <div className="hist-head"><span>时间</span><span>处理方式</span><span>结果</span><span>说明</span><span>回执</span><span /></div>
              <div className="hist-body">
                {historyErr ? (
                  <div className="hist-empty" data-testid="dispute-history-error"><div className="ec">!</div><b>处理记录读取失败</b><span>{historyErr}</span></div>
                ) : histRows.length === 0 ? (
                  <div className="hist-empty" data-testid="history-empty"><div className="ec">○</div><b>{history.length ? '没有符合条件的记录' : '还没有处理记录'}</b><span>{history.length ? '切换筛选查看其他回执。' : '完成一次裁决后，账本回执会出现在这里。'}</span></div>
                ) : histRows.map((h, i) => (
                  <div className="hist-item" key={`${h.request_id}-${i}`} data-testid={`audit-row-${i}`}>
                    <div className="hist-row">
                      <span className="h-time">{timeText(h.ts)}</span>
                      <span className="h-verdict">{VERDICTS.find((v) => v.key === h.verdict)?.label ?? h.verdict}</span>
                      <span className="h-state"><span className={`badge ${h.pending ? 'warn' : 'ok'}`}>{h.pending ? '保持待裁决' : '已落定'}</span></span>
                      <span className="h-note" title={h.note}>{h.note || '未记录'}</span>
                      <span className="h-receipt" title={h.request_id}>{h.request_id || '未记录'}</span>
                      <span className="h-arrow">›</span>
                    </div>
                    <div className="hist-detail"><span><span className="k">冲突</span><span className="v">{h.conflict_id ?? '未记录'}</span></span><span><span className="k">旧记忆</span><span className="v">{h.old_id || '未记录'}</span></span><span><span className="k">新记忆</span><span className="v">{h.new_id || '未记录'}</span></span>{h.merged_mem_id ? <span><span className="k">合并为</span><span className="v">{h.merged_mem_id}</span></span> : null}<span className="wide"><span className="k">回执</span><span className="v">{h.request_id || '未记录'}</span></span></div>
                  </div>
                ))}
              </div>
            </div>
          </section>
        )}

        {toast && <div className={`toast ${toast.bad ? 'bad' : 'ok'}`} role="status" data-testid="toast" style={{ position: 'fixed', right: 18, bottom: 18, zIndex: 30 }}><span><b>{toast.text}</b></span><button className="close" type="button" aria-label="关闭" onClick={() => setToast(null)}>×</button></div>}
        {!toast && <span data-testid="toast" hidden />}
        <span className="sr-only">{timeText(now)}</span>
      </div>
    </div>
  );
}
