// 记忆反馈（按设计稿「反馈页_设计稿_按功能重构」重建）：
// 页头 → 提交反馈 / 反馈记录 / 召回回显三页签；提交走内核真实信任变化，记录与回显全部读审计。
import { useEffect, useMemo, useState } from 'react';
import { composeRecord, statShare, validateDraft } from './logic.ts';
import { useFeedbackMirror } from './useFeedbackMirror.ts';
import { coreSubmitFeedback, coreLoadFeedbackRecords, coreLoadRecallEchoes, type RecallEchoRow } from './coreFeedback.ts';
import { FeedbackForm } from './FeedbackForm.tsx';
import { useHostTheme } from '../shared/hostTheme.ts';
import { StatCards } from './StatCards.tsx';
import { useToast } from './useToast.tsx';
import { PageNav } from '../shared/PageNav.tsx';
import { DEFAULT_PAGE_SIZE, paginate } from '../shared/paginate.ts';
import type { FeedbackAction, FeedbackDraft, FeedbackRecord } from './types.ts';

const clipText = (s: string, n = 60): string => (s.length > n ? `${s.slice(0, n)}…` : s);
const actionLabel = (a: FeedbackAction) => (a === 'confirm' ? '确认' : a === 'reject' ? '拒绝' : '争议');
const actionTone = (a: FeedbackAction) => (a === 'confirm' ? 'ok' : a === 'reject' ? 'bad' : 'warn');
const actionDot = (a: FeedbackAction) => (a === 'confirm' ? 'var(--ok)' : a === 'reject' ? 'var(--err)' : 'var(--warn)');

function clock(iso: string): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '时间不可读';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

const MODE_LABEL: Record<string, string> = {
  auto: '自动分流', top_insight: '顶层洞察', fact_first: '事实优先',
  event_replay: '事件复盘', pattern_reasoning: '模式推理', minimal: '极简轻量',
};
const modeText = (m: string) => MODE_LABEL[m] ?? (m === '（审计未记录）' ? '未记录' : '其他模式');

/** token 用量列：真实 injected/saved 组合展示；账本没记 → 写原因，不造假数 */
function tokenText(r: RecallEchoRow): string {
  const parts: string[] = [];
  if (r.injected_tokens !== null) parts.push(`注入 ${r.injected_tokens}t`);
  if (r.saved_tokens !== null) parts.push(`省 ${r.saved_tokens}t`);
  return parts.length ? parts.join(' · ') : '未记录';
}

type Tab = 'submit' | 'records' | 'echoes';
type RecordFilter = 'all' | FeedbackAction;

export function FeedbackPage() {
  useHostTheme();
  const [tab, setTab] = useState<Tab>('submit');
  const [filter, setFilter] = useState<RecordFilter>('all');
  const [draft, setDraft] = useState<FeedbackDraft>({ memory_id: '', action: 'confirm', rating: 0, comment: '' });
  const [records, setRecords] = useState<FeedbackRecord[]>([]);
  const [echoes, setEchoes] = useState<RecallEchoRow[]>([]);
  const [echoError, setEchoError] = useState('');
  const [recordsError, setRecordsError] = useState('');
  const [formError, setFormError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  // 2027-01-01：召回回显分页（默认每页 10 条），与日志/审计/记忆库/反思运行记录共用 shared/paginate + PageNav
  const [pager, setPager] = useState({ page: 1, pageSize: DEFAULT_PAGE_SIZE });
  const [submitted, setSubmitted] = useState<{ action: FeedbackAction; delta: number; linked: boolean } | null>(null);
  const { node: toast, show } = useToast();
  const mirror = useFeedbackMirror();

  const loadAll = () => {
    setRecordsError('');
    setEchoError('');
    coreLoadFeedbackRecords()
      .then(setRecords)
      .catch((e) => { setRecords([]); setRecordsError(e instanceof Error ? e.message : String(e)); });
    coreLoadRecallEchoes()
      .then(setEchoes)
      .catch((e) => { setEchoes([]); setEchoError(e instanceof Error ? e.message : String(e)); });
    setReloadKey((k) => k + 1);
  };

  useEffect(() => {
    let alive = true;
    coreLoadFeedbackRecords()
      .then((list) => { if (alive) { setRecords(list); setRecordsError(''); } })
      .catch((e) => { if (alive) { setRecords([]); setRecordsError(e instanceof Error ? e.message : String(e)); } });
    coreLoadRecallEchoes()
      .then((rows) => { if (alive) { setEchoes(rows); setEchoError(''); } })
      .catch((e) => { if (alive) { setEchoes([]); setEchoError(e instanceof Error ? e.message : String(e)); } });
    return () => { alive = false; };
  }, []);

  const stats = statShare(records);
  const v = validateDraft(draft);
  const shownRecords = useMemo(
    () => (filter === 'all' ? records : records.filter((r) => r.action === filter)),
    [filter, records],
  );
  const pagedEchoes = useMemo(() => paginate(echoes, pager), [echoes, pager]);
  const todayCount = records.filter((r) => {
    const d = new Date(r.created_at);
    return Number.isFinite(d.getTime()) && d.toDateString() === new Date().toDateString();
  }).length;
  const todayEchoes = echoes.filter((r) => {
    const d = new Date(r.created_at);
    return Number.isFinite(d.getTime()) && d.toDateString() === new Date().toDateString();
  }).length;
  const rated = stats.ratingDist.reduce((s, n) => s + n, 0);

  const updateDraft = (next: FeedbackDraft) => {
    setDraft(next);
    if (formError) setFormError('');
  };

  const handleSubmit = async () => {
    if (v.error) {
      setFormError(v.error);
      show(v.error);
      return;
    }
    setFormError('');
    let out: Awaited<ReturnType<typeof coreSubmitFeedback>>;
    try {
      out = await coreSubmitFeedback(draft);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setFormError(`提交失败：${msg}`);
      return;
    }
    if (!out.ok) {
      setFormError('内核未找到该记忆，反馈未记录');
      return;
    }
    const rec = composeRecord(draft, out.request_id, out.trust_delta);
    setRecords([rec, ...records]);
    setSubmitted({ action: draft.action, delta: out.trust_delta, linked: out.recall_link?.linked === true });
    setReloadKey((k) => k + 1);
    mirror.audit('feedback', rec, out.request_id);
    show(
      draft.action === 'disputed'
        ? '已转冲突裁决队列'
        : `已记录：信任 ${out.trust_delta >= 0 ? '+' : ''}${out.trust_delta}`,
    );
    setDraft({ memory_id: '', action: 'confirm', rating: 0, comment: '' });
  };

  const resetDraft = () => {
    setDraft({ memory_id: '', action: 'confirm', rating: 0, comment: '' });
    setFormError('');
  };
  const deltaPreview = draft.action === 'confirm' ? '+0.1' : draft.action === 'reject' ? '−0.05' : '0';

  return (
    <div className="p5-page" data-testid="feedback-page">
      <div className="page">
        <div className="page-head" data-testid="feedback-head">
          <div>
            <h1>记忆反馈</h1>
            <div className="page-sub">
              <span className={`live${echoError || recordsError ? ' bad' : ''}`} />
              <span>账本只读回显</span>
              <span className="sep" />
              <span>今日 <b>{recordsError ? '未取数' : `${todayCount} 条`}</b></span>
              <span className="sep" />
              <span>未评分不计均分</span>
              <span className="sep" />
              <span>争议转人工</span>
            </div>
          </div>
          <div className="ph-actions">
            <button type="button" className="btn ghost" onClick={() => setTab('records')}>查看记录</button>
            <button type="button" className="btn" onClick={loadAll}>刷新</button>
          </div>
        </div>

        <div className="tabs" role="tablist" aria-label="反馈子页面">
          <button type="button" role="tab" aria-selected={tab === 'submit'} className={`tab${tab === 'submit' ? ' active' : ''}`} onClick={() => setTab('submit')}>提交反馈</button>
          <button type="button" role="tab" aria-selected={tab === 'records'} className={`tab${tab === 'records' ? ' active' : ''}`} onClick={() => setTab('records')}>反馈记录 <span className="num">{records.length}</span></button>
          <button type="button" role="tab" aria-selected={tab === 'echoes'} className={`tab${tab === 'echoes' ? ' active' : ''}`} onClick={() => setTab('echoes')}>召回回显 <span className="num">{echoes.length}</span></button>
        </div>

        <div hidden={tab !== 'submit'}>
          {submitted && (
            <div className="notice ok" style={{ borderLeftColor: 'var(--ok)', background: 'var(--ok-soft)', marginBottom: 10 }}>
              <span className="ni" style={{ color: 'var(--ok)' }}>✓</span>
              <span><b>已记录。</b>信任 {submitted.delta >= 0 ? '+' : ''}{submitted.delta} · {submitted.linked ? '已关联召回' : '未关联召回'}</span>
              <button type="button" className="btn xs" style={{ marginLeft: 'auto' }} onClick={() => setTab('records')}>查看记录</button>
            </div>
          )}

          <div className="split">
            <FeedbackForm draft={draft} onChange={updateDraft} onSubmit={() => void handleSubmit()} onReset={resetDraft} error={formError} reloadKey={reloadKey} />
            {v.warning && <div className="notice warn" data-testid="fb-warning"><span className="ni">!</span><span>{v.warning}</span></div>}

            <aside className="rail">
              <section className="card">
                <div className="card-hd"><h2>这次反馈会影响什么</h2><span className="right badge plain">预览</span></div>
                <div className="card-bd">
                  <div className="impact">
                    <div className="ir"><span>信任变化</span><b className={draft.action === 'reject' ? 'bad' : 'good'}>{deltaPreview}</b></div>
                    <div className="ir"><span>后续排序</span><b>{draft.action === 'confirm' ? '略微提升' : draft.action === 'reject' ? '略微降低' : '等待裁决'}</b></div>
                    <div className="ir"><span>记忆原文</span><b>不修改</b></div>
                    <div className="ir"><span>审计</span><b>写入一条</b></div>
                    {draft.action === 'disputed' && <div className="ir"><span>人工裁决</span><b className="bad">新增待办</b></div>}
                  </div>
                  <div className="note mt8">只调整权重，不改原文与版本。</div>
                </div>
                <div className="card-ft"><span>信任变化由内核计算</span></div>
              </section>

              <section className="card">
                <div className="card-hd"><h2>最近反馈</h2><div className="right"><button type="button" className="btn xs ghost" onClick={() => setTab('records')}>全部</button></div></div>
                <div className="card-bd">
                  {records.length === 0 ? (
                    <div className="note">暂无反馈记录。</div>
                  ) : records.slice(0, 4).map((r) => (
                    <div className="recent-row" key={r.id}>
                      <span className="dot" style={{ background: actionDot(r.action) }} />
                      <b>{r.memory_id}</b>
                      <span>{actionLabel(r.action)} · {r.rating > 0 ? `${r.rating}★` : '未评分'}</span>
                    </div>
                  ))}
                </div>
                <div className="card-ft"><span>账本回显</span></div>
              </section>

              <section className="card">
                <div className="card-hd"><h2>评分口径</h2></div>
                <div className="card-bd">
                  <div className="rule-list">
                    <div className="rr"><i>1–2</i><div>内容有问题，不建议继续使用</div></div>
                    <div className="rr"><i>3</i><div>部分可用，需要人工再核对</div></div>
                    <div className="rr"><i>4–5</i><div>内容可靠，可以直接复用</div></div>
                  </div>
                  <div className="note mt8">未评分不计入均分与分布。</div>
                </div>
              </section>
            </aside>
          </div>
        </div>

        <div hidden={tab !== 'records'}>
          <StatCards stats={stats} />
          {recordsError && (
            <div className="notice bad mt8" data-testid="feedback-records-error">
              <span className="ni">!</span><span>反馈记录读取失败：{recordsError}</span>
              <button type="button" className="btn xs" style={{ marginLeft: 'auto' }} onClick={loadAll}>重试</button>
            </div>
          )}
          <div className="split">
            <section className="card" data-testid="feedback-history-card">
              <div className="card-hd">
                <h2>反馈记录</h2><span className="badge">{records.length} 条</span>
                <div className="right">
                  <div className="seg" role="group" aria-label="反馈筛选">
                    {([['all', '全部'], ['confirm', '确认'], ['reject', '拒绝'], ['disputed', '争议']] as const).map(([id, label]) => (
                      <button key={id} type="button" className={filter === id ? 'on' : ''} aria-pressed={filter === id} onClick={() => setFilter(id)}>{label}</button>
                    ))}
                  </div>
                  <button type="button" className="btn xs" onClick={loadAll}>刷新</button>
                </div>
              </div>
              {records.length === 0 ? (
                <div className="empty" data-testid="feedback-history-empty">
                  <div className="ec">0</div><b>还没有反馈记录</b><span>提交后这里显示审计行。</span>
                  <button type="button" className="btn sm" onClick={() => setTab('submit')}>去提交</button>
                </div>
              ) : shownRecords.length === 0 ? (
                <div className="empty" data-testid="feedback-history-filter-empty">
                  <div className="ec">0</div><b>当前筛选没有记录</b><span>切回「全部」。</span>
                </div>
              ) : (
                <div className="table-wrap">
                  <table className="table" data-testid="feedback-history">
                    <thead><tr><th style={{ width: 92 }}>时间</th><th style={{ width: 140 }}>记忆</th><th style={{ width: 64 }}>判断</th><th style={{ width: 58 }}>评分</th><th style={{ width: 76 }}>信任</th><th>原因</th></tr></thead>
                    <tbody>
                      {shownRecords.slice(0, 10).map((r, i) => (
                        <tr key={`${r.id}-${i}`} data-testid={`fb-row-${i}`} data-action={r.action}>
                          <td className="num">{clock(r.created_at)}</td>
                          <td className="mono trunc" title={r.memory_id}>{r.memory_id}</td>
                          <td><span className={`badge ${actionTone(r.action)}`}>{actionLabel(r.action)}</span></td>
                          <td>{r.rating > 0 ? `${r.rating}★` : '未评分'}</td>
                          <td className="num" style={{ color: r.trust_delta > 0 ? 'var(--ok)' : r.trust_delta < 0 ? 'var(--err)' : undefined }}>
                            {r.trust_delta >= 0 ? `+${r.trust_delta}` : r.trust_delta}
                          </td>
                          <td className="trunc" data-testid={`fb-comment-${i}`}>{r.comment || '无评论'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <div className="card-ft"><span>原因与评分从审计读回</span><span className="right">显示 {Math.min(shownRecords.length, 10)} / {records.length} 条</span></div>
            </section>

            <aside className="rail">
              <section className="card">
                <div className="card-hd"><h2>评分分布</h2><span className="mini">已评分 {rated} 条</span></div>
                <div className="card-bd">
                  <div className="dist">
                    {[5, 4, 3, 2, 1].map((n) => {
                      const count = stats.ratingDist[n - 1] ?? 0;
                      return (
                        <div className="dr" key={n}>
                          <span data-testid={`dist-${n}`}>{n}★<span className="sr-only">×{count}</span></span>
                          <div className="meter"><i style={{ width: `${rated ? Math.round((count / rated) * 100) : 0}%`, background: n <= 2 ? 'var(--err)' : n === 3 ? 'var(--warn)' : undefined }} /></div>
                          <span className="n">{count}</span>
                        </div>
                      );
                    })}
                  </div>
                </div>
                <div className="card-ft"><span>未评分不计入</span></div>
              </section>

              <section className="card">
                <div className="card-hd"><h2>口碑最高</h2></div>
                <div className="card-bd">
                  {stats.topLiked.length === 0 ? <div className="note">暂无满 3 次评分的记忆。</div> : stats.topLiked.map((r) => (
                    <div className="recent-row" key={r.memory_id}><span className="dot" style={{ background: 'var(--ok)' }} /><b>{r.memory_id}</b><span>{r.avgRating.toFixed(1)}★ · {r.count} 次</span></div>
                  ))}
                </div>
                <div className="card-ft"><span>至少 3 次评分入榜</span></div>
              </section>

              <section className="card">
                <div className="card-hd"><h2>口碑最低</h2></div>
                <div className="card-bd">
                  {stats.topDisliked.length === 0 ? <div className="note">暂无满 3 次评分的记忆。</div> : stats.topDisliked.map((r) => (
                    <div className="recent-row" key={r.memory_id}><span className="dot" style={{ background: 'var(--err)' }} /><b>{r.memory_id}</b><span>{r.avgRating.toFixed(1)}★ · {r.count} 次</span></div>
                  ))}
                </div>
                <div className="card-ft"><span>仅提示，不自动删除</span></div>
              </section>
            </aside>
          </div>
        </div>

        <div hidden={tab !== 'echoes'}>
          {echoError ? (
            <div className="card" data-testid="recall-echo-error">
              <div className="empty"><div className="ec">!</div><b>召回审计读取失败</b><span>{echoError}</span></div>
            </div>
          ) : echoes.length === 0 ? (
            <div className="card" data-testid="recall-echo-empty">
              <div className="empty"><div className="ec">0</div><b>暂无召回审计</b><span>Agent 调用记忆后这里才有记录。</span></div>
            </div>
          ) : (
            <section className="card" data-testid="recall-echo-table">
              <div className="card-hd">
                <h2>召回回显</h2><span className="badge">{echoes.length} 条</span><span className="mini">今日 {echoError ? '未取数' : `${todayEchoes} 次`}</span>
                <div className="right"><button type="button" className="btn xs" onClick={loadAll}>刷新</button></div>
              </div>
              <div className="table-wrap">
                <table className="table">
                  <thead><tr><th style={{ width: 92 }}>时间</th><th>查询</th><th style={{ width: 64 }}>命中</th><th>模式</th><th style={{ width: 256 }}>用量</th><th>客户端</th><th>链路</th></tr></thead>
                  <tbody>
                    {pagedEchoes.items.map((r, i) => (
                      <tr key={r.request_id} data-testid={`recall-echo-row-${i}`}>
                        <td className="num">{clock(r.created_at)}</td>
                        <td className="trunc" title={r.query}><b>{clipText(r.query)}</b></td>
                        <td className="num">{r.hits !== null ? r.hits : '未取数'}</td>
                        <td>{modeText(r.mode)}</td>
                        <td className="num">{tokenText(r)}</td>
                        <td className="trunc" title={r.client ?? '未记录'}>{r.client ?? '未记录'}</td>
                        <td><a className="btn xs ghost" href={`audit.html?chain=${encodeURIComponent(r.request_id)}`} target="_blank" rel="noreferrer">查看</a></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="card-ft" data-testid="recall-echo-foot">
                <span>召回审计，不含反馈或写操作 · 显示 <b>{pagedEchoes.total ? (pagedEchoes.page - 1) * pagedEchoes.pageSize + 1 : 0}–{Math.min(pagedEchoes.page * pagedEchoes.pageSize, pagedEchoes.total)}</b> / 共 <b>{pagedEchoes.total}</b> 条</span>
                <PageNav
                  paged={pagedEchoes}
                  onPage={(page) => setPager((p) => ({ ...p, page }))}
                  onPageSize={(pageSize) => setPager({ page: 1, pageSize })}
                />
                <span className="right">缺失字段写「未记录」</span>
              </div>
            </section>
          )}
        </div>
      </div>
      {toast}
    </div>
  );
}