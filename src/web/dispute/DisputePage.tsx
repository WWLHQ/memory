// 冲突裁决 · 按功能重构设计稿：待裁决（队列 + 旧/新对照 + 四动作）与处理记录。
// 队列、历史、裁决全部走真实内核账本；读不到就是错误态，绝不用演示冲突冒充。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { publishNavCount } from '../shared/navCountChannel.ts';
import { useHostTheme } from '../shared/hostTheme.ts';
import { kernelErrorText, useKernelLoad } from '../shared/kernelLoad.tsx';
import { publishSelection } from '../shared/selectionChannel.ts';
import {
  coreConflictHistory,
  coreConflicts,
  coreVerdict,
  verdictNote,
  type ConflictHistoryRow,
  type VerdictOutcome,
} from './coreDispute.ts';
import { initialConflictId } from './logic.ts';
import { useDisputeMirror } from './useDisputeMirror.ts';
import type { ConflictRecord, Verdict } from './types.ts';
import '../shared/p7Dispute.css';

const VERDICTS: { key: Verdict; label: string; desc: string; confirm: string; cls: string }[] = [
  { key: 'auto_override', label: '自动覆盖', desc: '旧值归档，新值置信 +0.1', confirm: '将旧值归档，新值置信 +0.1；冲突出队。', cls: 'danger' },
  { key: 'user_confirm', label: '人工确认', desc: '保留旧值，新值挂争议', confirm: '保留旧值，新值挂争议；冲突仍待后续裁决。', cls: 'primary' },
  { key: 'merge', label: '合并', desc: '两条归档，生成合并记忆', confirm: '两条记忆归档，生成一条合并记忆；冲突出队。', cls: 'danger' },
  { key: 'hold', label: '挂起', desc: '维持争议，等待后续', confirm: '维持争议，等待后续处理；冲突仍待裁决。', cls: 'warn' },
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

type ToastState = { title: string; text?: string; meta?: string; tone: 'ok' | 'warn' | 'err' };

function timeText(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function confText(v: number | null): string {
  return typeof v === 'number' && Number.isFinite(v) ? v.toFixed(2) : '未记录';
}

function shortReceipt(id: string): string {
  if (!id) return '未记录';
  return id.length > 17 ? `${id.slice(0, 14)}…` : id;
}

function isOverdueRecord(c: ConflictRecord): boolean {
  return typeof c.overdue_days === 'number' && c.overdue_days > 7;
}

function ageText(c: ConflictRecord): string {
  if (typeof c.overdue_days !== 'number') return '未记录';
  if (c.overdue_days <= 0) return '今天';
  return c.overdue_days > 7 ? `超期 ${c.overdue_days} 天` : `等待 ${c.overdue_days} 天`;
}

function createdText(c: ConflictRecord | null): string {
  if (!c?.created_at) return '未记录';
  const d = new Date(c.created_at);
  return Number.isNaN(d.getTime()) ? '未记录' : d.toLocaleString('zh-CN', { hour12: false });
}

export function DisputePage({ load = coreConflicts, loadHistory = coreConflictHistory, verdict = coreVerdict }: {
  load?: () => Promise<ConflictRecord[]>;
  loadHistory?: () => Promise<ConflictHistoryRow[]>;
  verdict?: (rec: ConflictRecord, v: Verdict) => Promise<VerdictOutcome>;
} = {}) {
  useHostTheme();
  // 页面注入的 loader 每次渲染都可能是新函数；用 ref 固定给 useKernelLoad，避免重复重拉。
  const loadRef = useRef(load);
  loadRef.current = load;
  const stableLoad = useCallback(() => loadRef.current(), []);
  const ledger = useKernelLoad<ConflictRecord[]>('dispute', stableLoad);
  const { phase, data, error: loadError, retry } = ledger;
  const conflicts = useMemo(() => data ?? [], [data]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [tab, setTab] = useState<'pending' | 'history'>('pending');
  const [filter, setFilter] = useState<'all' | 'overdue'>('all');
  const [histFilter, setHistFilter] = useState<'all' | 'resolved' | 'pending'>('all');
  const [history, setHistory] = useState<ConflictHistoryRow[]>([]);
  const [liveHistory, setLiveHistory] = useState<ConflictHistoryRow[]>([]);
  const [historyErr, setHistoryErr] = useState<string | null>(null);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [histOpen, setHistOpen] = useState<string | null>(null);
  const [pendingVerdict, setPendingVerdict] = useState<Verdict | null>(null);
  const [busy, setBusy] = useState(false);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [toast, setToast] = useState<ToastState | null>(null);
  const mirror = useDisputeMirror();
  const presetId = useMemo(
    () => initialConflictId(typeof window === 'undefined' ? '' : window.location.search),
    [],
  );

  const historyLoadRef = useRef(loadHistory);
  historyLoadRef.current = loadHistory;
  const reloadHistory = useCallback(async () => {
    setHistoryLoading(true);
    try {
      const rows = await historyLoadRef.current();
      setHistory(rows);
      setHistoryErr(null);
    } catch (e) {
      setHistoryErr(kernelErrorText(e));
    } finally {
      setHistoryLoading(false);
    }
  }, []);

  useEffect(() => { if (phase === 'ok') void reloadHistory(); }, [phase, reloadHistory]);

  const sorted = useMemo(
    () => [...conflicts].sort((a, b) => (b.overdue_days ?? -1) - (a.overdue_days ?? -1)),
    [conflicts],
  );
  const overdue = useMemo(() => sorted.filter(isOverdueRecord), [sorted]);
  const unknownAge = useMemo(() => sorted.filter((c) => typeof c.overdue_days !== 'number').length, [sorted]);
  const visible = filter === 'overdue' ? overdue : sorted;
  const selected = conflicts.find((c) => c.id === selectedId) ?? null;
  const allHistory = useMemo(() => {
    if (!liveHistory.length) return history;
    const liveIds = new Set(liveHistory.map((h) => h.request_id).filter(Boolean));
    return [...liveHistory, ...history.filter((h) => !liveIds.has(h.request_id))];
  }, [liveHistory, history]);
  const histRows = allHistory.filter(
    (h) => histFilter === 'all' || (histFilter === 'resolved' ? !h.pending : h.pending),
  );
  const pendingMeta = pendingVerdict ? VERDICTS.find((v) => v.key === pendingVerdict) ?? null : null;

  useEffect(() => {
    if (phase !== 'ok') return;
    setSelectedId((cur) => {
      if (cur && conflicts.some((r) => r.id === cur)) return cur;
      if (presetId && conflicts.some((r) => r.id === presetId)) return presetId;
      const list = filter === 'overdue' ? conflicts.filter(isOverdueRecord) : conflicts;
      return list[0]?.id ?? null;
    });
  }, [phase, conflicts, filter, presetId]);

  useEffect(() => {
    if (!selected) { publishSelection(null); return; }
    publishSelection({
      v: 1, page: 'dispute.html', title: `冲突 ${selected.id}`, subtitle: '真实账本待裁决冲突',
      fields: [
        { k: '旧记忆', v: selected.old_id, mono: true },
        { k: '新记忆', v: selected.new_id, mono: true },
        { k: '旧置信度', v: confText(selected.old_confidence) },
        { k: '新置信度', v: confText(selected.new_confidence) },
        { k: '创建时间', v: createdText(selected) },
        { k: '超期', v: ageText(selected) },
      ],
    });
  }, [selected]);

  useEffect(() => {
    // 加载中保留壳层上一次的真实角标，不能先闪成 0；只有明确失败才清零。
    if (phase === 'loading') return;
    publishNavCount('dispute', phase === 'ok' ? sorted.length : 0);
  }, [phase, sorted.length]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 4200);
    return () => window.clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setRulesOpen(false);
      setPendingVerdict(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  function chooseFilter(next: 'all' | 'overdue') {
    setFilter(next);
    setPendingVerdict(null);
    const list = next === 'overdue' ? sorted.filter(isOverdueRecord) : sorted;
    setSelectedId((cur) => (list.some((c) => c.id === cur) ? cur : list[0]?.id ?? null));
  }

  function showTab(next: 'pending' | 'history') {
    setTab(next);
    if (next === 'pending' && !selectedId) {
      const list = filter === 'overdue' ? sorted.filter(isOverdueRecord) : sorted;
      setSelectedId(list[0]?.id ?? null);
    }
  }

  async function executeVerdict() {
    if (!selected || !pendingVerdict || busy) return;
    setBusy(true);
    try {
      const out = await verdict(selected, pendingVerdict);
      const reqId = out.kernel_request_ids?.[0] ?? '';
      const expectedPending = pendingVerdict === 'user_confirm' || pendingVerdict === 'hold';

      // 内核拒绝：只展示真实原因，不写即时历史、不返回假成功、不发镜像回执。
      if (!out.ok) {
        setToast({
          title: '裁决未执行',
          text: out.reason || '内核拒绝本次裁决',
          ...(reqId ? { meta: `回执 ${reqId}` } : {}),
          tone: 'warn',
        });
        return;
      }
      // 非 pending 动作必须真实落定；否则同样按未落定处理，不能显示成功。
      if (!expectedPending && !out.resolved) {
        setToast({
          title: '裁决未落定',
          text: out.reason || '内核未确认本次裁决已生效',
          ...(reqId ? { meta: `回执 ${reqId}` } : {}),
          tone: 'warn',
        });
        return;
      }

      const pending = !out.resolved;
      const note = verdictNote(pendingVerdict, out.merged_mem_id);
      if (reqId) {
        setLiveHistory((prev) => [{
          request_id: reqId,
          verdict: pendingVerdict,
          pending,
          resolved: !pending,
          conflict_id: selected.id,
          old_id: selected.old_id,
          new_id: selected.new_id,
          ...(out.merged_mem_id ? { merged_mem_id: out.merged_mem_id } : {}),
          ts: Date.now(),
          note,
        }, ...prev]);
        mirror.audit('dispute', selected, pendingVerdict, reqId);
      }
      setToast({
        title: pending ? '已记录，仍待裁决' : `已${VERDICTS.find((v) => v.key === pendingVerdict)?.label ?? '处理'}`,
        text: note,
        meta: reqId ? `回执 ${reqId}` : '内核未返回请求号',
        tone: pending ? 'warn' : 'ok',
      });
      setPendingVerdict(null);

      // 回读失败是刷新失败，不得把已经落定的裁决改写成「裁决失败」。
      try {
        ledger.replace(await loadRef.current());
      } catch (e) {
        setToast({
          title: '裁决已提交，队列刷新失败',
          text: kernelErrorText(e),
          meta: reqId ? `回执 ${reqId}` : '回执未记录',
          tone: 'warn',
        });
      }
      await reloadHistory();
    } catch (e) {
      setToast({ title: '裁决失败', text: kernelErrorText(e), tone: 'err' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="p7-page cv-page" data-testid="dispute-page">
      <div className="page">
        <div className="page-head" data-testid="dispute-head">
          <div>
            <h1>冲突裁决</h1>
            <div className="page-sub">
              <span className={`live ${phase === 'loading' ? 'wait' : phase === 'error' ? 'bad' : overdue.length ? 'wait' : ''}`} />
              <span>{phase === 'ok' ? `${sorted.length} 条待裁决` : phase === 'loading' ? '读取中' : '队列不可用'}</span>
              <span className="sep" /><span>{phase === 'ok' ? `${overdue.length} 条超期` : phase === 'loading' ? '超期读取中' : '超期不可用'}</span>
              <span className="sep" /><span>本机账本</span>
              <span className="sr-only" data-testid="dispute-count">
                {phase === 'ok' ? `${sorted.length} 条待裁决 · ${overdue.length} 条超期` : phase === 'loading' ? '队列读取中' : '队列不可用'}
              </span>
            </div>
          </div>
          <div className="ph-actions">
            <button
              className="btn ghost"
              type="button"
              data-testid="dispute-rules-btn"
              aria-expanded={rulesOpen}
              aria-controls="dispute-rules"
              onClick={() => setRulesOpen((v) => !v)}
            >口径</button>
            <button className="iconbtn" type="button" title="刷新" aria-label="刷新" data-testid="dispute-refresh" onClick={() => retry()} disabled={phase === 'loading'}>↻</button>
            {rulesOpen && (
              <div className="pop" id="dispute-rules" role="dialog" aria-label="裁决口径" data-testid="dispute-rules">
                <div className="pop-hd">裁决口径 <button className="iconbtn close" type="button" aria-label="关闭" onClick={() => setRulesOpen(false)}>×</button></div>
                <div className="pop-row"><span className="k">队列</span><span className="v">只读真实待裁决冲突；等待超过 7 天标为超期。</span></div>
                <div className="pop-row"><span className="k">覆盖 / 合并</span><span className="v">旧值归档；覆盖使新值置信 +0.1，合并生成新记忆，均出队。</span></div>
                <div className="pop-row"><span className="k">确认 / 挂起</span><span className="v">保留旧值，新值挂争议；冲突仍待后续裁决。</span></div>
                <div className="pop-row"><span className="k">不可用</span><span className="v">AI 裁决与类型筛选；内核未提供，不展示假动作。</span></div>
                <div className="pop-note">回执由内核返回，按旧 / 新成对写入审计。</div>
              </div>
            )}
          </div>
        </div>

        <div className="tabs" role="tablist" aria-label="冲突裁决工作区">
          <button className={`tab${tab === 'pending' ? ' active' : ''}`} type="button" role="tab" aria-selected={tab === 'pending'} data-testid="dispute-tab-pending" disabled={phase !== 'ok'} onClick={() => showTab('pending')}>待裁决<span className="num">{phase === 'ok' ? sorted.length : phase === 'loading' ? '…' : '不可用'}</span></button>
          <button className={`tab${tab === 'history' ? ' active' : ''}`} type="button" role="tab" aria-selected={tab === 'history'} data-testid="dispute-tab-history" disabled={phase !== 'ok'} onClick={() => showTab('history')}>处理记录<span className="num">{phase !== 'ok' ? '不可用' : historyErr ? '失败' : historyLoading ? '…' : allHistory.length}</span></button>
        </div>

        {phase === 'loading' && (
          <section aria-label="待裁决冲突">
            <div className="toolbar">
              <div className="seg" data-testid="dispute-filter" aria-label="筛选待裁决冲突">
                <button type="button" disabled>全部 <b>…</b></button>
                <button type="button" disabled>超期 &gt;7 天 <b>…</b></button>
              </div>
              <div className="right"><span className="mini">读取中</span></div>
            </div>
            <div className="case-shell">
              <aside className="side" aria-label="待裁决队列">
                <div className="side-hd"><b>待裁决</b><span className="n">…</span></div>
                <div className="side-scroll">
                  {[0, 1, 2].map((i) => <div className="skeleton" style={{ padding: '10px 8px' }} key={i}><div className="sk w80" /><div className="sk w100" /><div className="sk w40" /></div>)}
                </div>
              </aside>
              <section className="detail" aria-label="冲突详情">
                <div className="skeleton"><div className="sk w40" /><div className="sk w60" style={{ marginTop: 14 }} /><div className="sk h72" style={{ marginTop: 12 }} /><div className="sk h72" /><div className="sk w40" style={{ marginTop: 16 }} /><div className="sk h44" /></div>
              </section>
            </div>
          </section>
        )}

        {phase === 'error' && (
          <section aria-label="待裁决冲突">
            <div className="toolbar">
              <div className="seg" data-testid="dispute-filter" aria-label="筛选待裁决冲突">
                <button type="button" disabled>全部 <b>不可用</b></button>
                <button type="button" disabled>超期 &gt;7 天 <b>不可用</b></button>
              </div>
              <div className="right"><span className="mini">队列不可用</span></div>
            </div>
            <div className="case-shell is-error">
              <section className="detail" aria-label="冲突详情">
                <div className="state-block" data-testid="kernel-error" style={{ border: 0, minHeight: '100%' }}>
                  <div className="ec">!</div>
                  <b>冲突队列不可用</b>
                  <span data-testid="kernel-error-reason">{loadError ?? '本机服务响应超时，请重试'}</span>
                  <button className="btn primary" type="button" data-testid="kernel-retry" onClick={() => retry()}>重试</button>
                </div>
              </section>
            </div>
          </section>
        )}

        {phase === 'ok' && tab === 'pending' && (
          <section aria-label="待裁决冲突">
            <div className="toolbar">
              <div className="seg" data-testid="dispute-filter" aria-label="筛选待裁决冲突">
                <button className={filter === 'all' ? 'on' : ''} type="button" aria-pressed={filter === 'all'} data-testid="dispute-filter-all" onClick={() => chooseFilter('all')}>全部 <b>{sorted.length}</b><span className="sr-only">待裁决队列（{sorted.length}）</span></button>
                <button className={filter === 'overdue' ? 'on' : ''} type="button" aria-pressed={filter === 'overdue'} data-testid="dispute-filter-overdue" onClick={() => chooseFilter('overdue')}>超期 &gt;7 天 <b>{overdue.length}</b></button>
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
                      <li><div className="side-empty" data-testid="queue-filter-empty"><div className="ec">✓</div><b>{unknownAge ? '没有可判定的超期冲突' : '没有超期冲突'}</b><span>{unknownAge ? `账本共 ${sorted.length} 条待裁决，其中 ${unknownAge} 条未记录冲突时间，无法判定超期。` : `账本共 ${sorted.length} 条待裁决，均未超过 7 天。`}</span><button className="btn sm" type="button" onClick={() => chooseFilter('all')}>查看全部</button></div></li>
                    ) : visible.map((c, i) => (
                      <li className={`cq-li${c.id === selectedId ? ' selected' : ''}${isOverdueRecord(c) ? ' overdue' : ''}`} key={c.id}>
                        <button className="cq" type="button" data-testid={`queue-item-${i}`} aria-current={c.id === selectedId ? 'true' : undefined} onClick={() => { setSelectedId(c.id); setPendingVerdict(null); }}>
                          <span className="cq-top"><span className={`cq-type ${c.conflict_type ? TYPE_CLASS[c.conflict_type] : ''}`}>{c.conflict_type ? TYPE_LABEL[c.conflict_type] : '未检测'}</span><span className={`cq-age${isOverdueRecord(c) ? ' bad' : ''}`}>{ageText(c)}</span></span>
                          <span className="cq-content"><span className="cq-val old" title={c.old_content}>{c.old_content}</span><span className="cq-arrow">→</span><span className="cq-val new" title={c.new_content}>{c.new_content}</span></span>
                          <span className="cq-meta"><span className="id">{c.id}</span><span className="conf">置信 {confText(c.old_confidence)} / {confText(c.new_confidence)}</span><span className="sr-only">{c.old_id} {c.new_id}</span></span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              </aside>
              <section className="detail" id="detail" data-testid="detail" aria-label="冲突对比与裁决">
                <div className="detail-inner">
                  <div className="detail-hd">
                    <h2>冲突详情{selected ? <> <span className="id">{selected.id}</span></> : null}</h2>
                    {selected && <div className="detail-badges"><span className={`badge ${isOverdueRecord(selected) ? 'bad' : 'plain'}`}>{ageText(selected)}</span><span className={`badge ${selected.conflict_type === 'direct_contradiction' ? 'bad' : selected.conflict_type === 'partial_overlap' ? 'warn' : selected.conflict_type ? 'info' : ''}`}>{selected.conflict_type ? TYPE_LABEL[selected.conflict_type] : '未检测'}</span></div>}
                  </div>
                  <div className="detail-note">
                    {selected ? <><span>来源</span><span className="mono">{selected.old_id} → {selected.new_id}</span><span className="sep" /><span>创建 {createdText(selected)}</span></> : <span>{filter === 'overdue' && !visible.length ? (unknownAge ? '当前筛选没有可判定的超期冲突' : '当前筛选没有超期冲突') : '从左侧选择一条冲突开始'}</span>}
                  </div>
                  <div className="compare" data-testid="compare-panel">
                    {selected ? <span className="sr-only">{selected.old_id} → {selected.new_id} 候选</span> : null}
                    {selected ? (
                      <>
                        <article className="cmp old" data-testid="panel-old"><div className="cmp-hd"><span className="cmp-side">旧值</span><span className="cmp-conf">置信 {confText(selected.old_confidence)}</span></div><div className="cmp-bd"><p className="cmp-text"><del>{selected.old_content}</del></p></div><div className="cmp-ft"><span className="id" title={selected.old_id}>{selected.old_id}</span></div></article>
                        <article className="cmp new" data-testid="panel-new"><div className="cmp-hd"><span className="cmp-side">新值</span><span className="cmp-conf">置信 {confText(selected.new_confidence)}</span></div><div className="cmp-bd"><p className="cmp-text"><ins>{selected.new_content}</ins></p></div><div className="cmp-ft"><span className="id" title={selected.new_id}>{selected.new_id}</span></div></article>
                      </>
                    ) : <div className="cmp-empty" data-testid="compare-empty"><b>{filter === 'overdue' ? (unknownAge ? '没有可判定的超期冲突' : '没有超期冲突') : '选择左侧一条冲突'}</b><span>{filter === 'overdue' ? (unknownAge ? `账本共 ${sorted.length} 条待裁决，其中 ${unknownAge} 条未记录冲突时间。` : `切换到“全部”查看 ${sorted.length} 条待裁决。`) : '旧值与新值会在这里并排对照。'}</span></div>}
                  </div>
                  <div className="verdict" data-testid="verdict-panel">
                    <div className="verdict-hd"><b>如何处理</b><span className="mini">{selected ? '选择一种处理方式后确认' : '未选择冲突'}</span></div>
                    <div className="v-grid" data-testid="verdict-buttons">
                      {VERDICTS.map((v) => (
                        <button
                          className={`v-btn ${v.cls}${pendingVerdict === v.key ? ' on' : ''}`}
                          type="button"
                          key={v.key}
                          data-testid={`verdict-${v.key}`}
                          disabled={!selected || busy}
                          title={!selected ? '请先在左侧选择一条冲突' : busy ? '正在执行裁决' : undefined}
                          onClick={() => setPendingVerdict(v.key)}
                        >
                          <span className="v-label">{v.label}</span><span className="v-desc">{v.desc}</span>
                        </button>
                      ))}
                    </div>
                    {selected && pendingMeta && (
                      <div className="confirm" data-testid="verdict-confirm">
                        <div className="confirm-text"><b>{pendingMeta.label}</b> · {pendingMeta.confirm}</div>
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
                  const n = k === 'all' ? allHistory.length : k === 'resolved' ? allHistory.filter((h) => !h.pending).length : allHistory.filter((h) => h.pending).length;
                  return <button key={k} className={histFilter === k ? 'on' : ''} type="button" aria-pressed={histFilter === k} data-testid={`history-filter-${k}`} onClick={() => { setHistFilter(k); setHistOpen(null); }}>{label} <b>{historyErr ? '失败' : historyLoading ? '…' : n}</b></button>;
                })}
              </div>
              <div className="right"><span className="mini">账本回执</span></div>
            </div>
            <div className="hist-card" data-testid="audit-log">
              <div className="hist-head"><span>时间</span><span>处理方式</span><span>结果</span><span>说明</span><span>回执</span><span /></div>
              <div className="hist-body">
                {historyLoading && !allHistory.length ? (
                  <div className="skeleton"><div className="sk w40" /><div className="sk w80" /><div className="sk w60" /></div>
                ) : historyErr ? (
                  <div className="hist-empty" data-testid="dispute-history-error"><div className="ec">!</div><b>处理记录读取失败</b><span>{historyErr}</span></div>
                ) : histRows.length === 0 ? (
                  <div className="hist-empty" data-testid="history-empty"><div className="ec">○</div><b>{allHistory.length ? '没有符合条件的记录' : '还没有处理记录'}</b><span>{allHistory.length ? '切换筛选查看其他回执。' : '完成一次裁决后，账本回执会出现在这里。'}</span></div>
                ) : histRows.map((h, i) => {
                  const rowKey = h.request_id || `${h.ts}-${i}`;
                  const open = histOpen === rowKey;
                  return (
                    <div className="hist-item" key={`${rowKey}-${i}`}>
                      <div
                        className="hist-row"
                        role="button"
                        tabIndex={0}
                        data-testid={`audit-row-${i}`}
                        aria-expanded={open}
                        title={`冲突 ${h.conflict_id ?? '未记录'} · ${h.old_id || '未记录'} → ${h.new_id || '未记录'} · 回执 ${h.request_id || '未记录'}`}
                        onClick={() => setHistOpen(open ? null : rowKey)}
                        onKeyDown={(e) => {
                          if (e.key !== 'Enter' && e.key !== ' ') return;
                          e.preventDefault();
                          setHistOpen(open ? null : rowKey);
                        }}
                      >
                        <span className="h-time">{timeText(h.ts)}</span>
                        <span className="h-verdict">{VERDICTS.find((v) => v.key === h.verdict)?.label ?? h.verdict}</span>
                        <span className="h-state"><span className={`badge ${h.pending ? 'warn' : 'ok'}`}>{h.pending ? '保持待裁决' : '已落定'}</span></span>
                        <span className="h-note" title={h.note}>{h.note || '未记录'}</span>
                        <span className="h-receipt" title={h.request_id || '未记录'}>{shortReceipt(h.request_id)}</span>
                        <span className="h-arrow">{open ? '▾' : '›'}</span>
                      </div>
                      {open && (
                        <div className="hist-detail" data-testid="history-detail">
                          <span><span className="k">冲突</span><span className="v">{h.conflict_id || '未记录'}</span></span>
                          <span><span className="k">旧记忆</span><span className="v">{h.old_id || '未记录'}</span></span>
                          <span><span className="k">新记忆</span><span className="v">{h.new_id || '未记录'}</span></span>
                          {h.merged_mem_id ? <span><span className="k">合并为</span><span className="v">{h.merged_mem_id}</span></span> : null}
                          <span className="wide"><span className="k">回执</span><span className="v">{h.request_id || '未记录'}</span></span>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </section>
        )}

        {toast && <div className={`toast ${toast.tone}`} role="status" data-testid="toast"><span><b>{toast.title}</b>{toast.text ? ` · ${toast.text}` : ''}{toast.meta ? <span className="t-meta">{toast.meta}</span> : null}</span><button className="close" type="button" aria-label="关闭" onClick={() => setToast(null)}>×</button></div>}
        {!toast && <span data-testid="toast" hidden />}
      </div>
    </div>
  );
}