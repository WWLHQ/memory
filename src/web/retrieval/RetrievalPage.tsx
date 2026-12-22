// 检索页（REQ-012）· 三标签：检索工作台 / 最近查询 / 规则
// 工作台 = 查询 + 场景/模式 + 生效带 + 结果列表 + 命中详情；右栏 Token 预算、召回漏斗、审计轨迹。
// 数据源 = 内核账本真实召回（禁止种子）。默认「全部项目」逐项目召回合并，结果行标明来源项目。
// 导出无后端接口 → 前端 CSV 并注明；历史/规则只读。
import { useEffect, useState } from 'react';
import { QueryBar, type QueryBarValue } from './QueryBar.tsx';
import { ModeBanner } from './ModeBanner.tsx';
import { ModeFeedbackCard } from './ModeFeedbackCard.tsx';
import { TokenBudgetCard, FunnelCard, TrimCard } from './BudgetPanel.tsx';
import { ContextPanel } from './ContextPanel.tsx';
import { ResultRow } from './ResultRow.tsx';
import { fmtClock, type RecentPhase } from './RecentRecallsCard.tsx';
import { useRetrieval } from './useRetrieval.ts';
import { ALL_PROJECTS_SCOPE, coreReorderMemory, coreRecallHistory, coreRecentRecalls, coreLastRecall, type LastRecallSnapshot } from './coreEngine.ts';
import { coreSubmitRankFeedback } from './coreRankFeedback.ts';
import { listProjectIds } from '../shared/kernelProjects.ts';
import { AuditTrailCard } from './AuditTrailCard.tsx';
import { useToast } from './useToast.tsx';
import { useHostTheme } from '../shared/hostTheme.ts';
import { requestShellView } from '../shared/shellNavigate.ts';
import { clientName, clientTitle } from '../shared/clientName.ts';
import { sceneName, modeName, sceneLabel, modeLabel, resolveSceneBudget, BUDGET_HARD, BUDGET_SOFT, BUDGET_WARN } from './logic.ts';
import type { Scene, Mode } from './types.ts';
import type { BudgetData, RecallHistoryRow, RecentRecallRow } from './types.ts';

type RetTab = 'work' | 'history' | 'rules';
const TABS: { id: RetTab; label: string }[] = [
  { id: 'work', label: '检索' },
  { id: 'history', label: '最近查询' },
  { id: 'rules', label: '规则' },
];

/** 统一按北京时间展示（账本与本机时区可能不同） */
function fmtTs(ts: number, withDate = true): string {
  if (!Number.isFinite(ts)) return '时间不可读';
  const d = new Date(ts + 8 * 3600 * 1000);
  if (!Number.isFinite(d.getTime())) return '时间不可读';
  const p = (n: number) => String(n).padStart(2, '0');
  return withDate
    ? `${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`
    : `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
}

const EMPTY_BUDGET: BudgetData = {
  payload_tokens: 0, pipeline_llm_tokens: 0, stage1_count: 0, stage2_count: 0,
  rerank_applied: false, budget_breach: false, hard_cap_tokens: BUDGET_HARD,
};

const MODE_DESC: Record<Mode, string> = {
  top_insight: '先给结论，再补证据',
  fact_first: '只取可核事实，不推断',
  event_replay: '按时间还原事件',
  pattern_reasoning: '归纳可复用模式',
  minimal: '最短上下文，低打扰',
};

const SCENES: Scene[] = ['default', 'task_start', 'history_query', 'critical'];

export function RetrievalPage() {
  useHostTheme();
  const [tab, setTab] = useState<RetTab>('work');
  const [qv, setQv] = useState<QueryBarValue>({
    query: '', scene: 'default', mode: null, project: ALL_PROJECTS_SCOPE,
  });
  const [projects, setProjects] = useState<string[]>([]);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [history, setHistory] = useState<{ phase: 'loading' | 'ready' | 'error'; rows: RecallHistoryRow[]; error?: string }>({
    phase: 'ready', rows: [],
  });
  const [recent, setRecent] = useState<{ phase: RecentPhase; rows: RecentRecallRow[]; today: number; error?: string }>({
    phase: 'loading', rows: [], today: 0,
  });
  /** 本次还没检索时，右栏用账本里最近一次召回的真实审计回填（不造数） */
  const [snapshot, setSnapshot] = useState<LastRecallSnapshot | null>(null);
  const { phase, errorKind, result, cooldown, search, reset } = useRetrieval();
  const { node: toast } = useToast();

  const flash = (m: string) => {
    setToastMsg(m);
    window.setTimeout(() => setToastMsg(null), 2200);
  };

  // 批次48 A26：项目选择器选项 = 账本真实项目（空账本只有「全部项目」）
  useEffect(() => {
    let alive = true;
    void listProjectIds().then((ps) => { if (alive) setProjects(ps); });
    return () => { alive = false; };
  }, []);

  const loadHistory = () => {
    setHistory((h) => ({ ...h, phase: 'loading' }));
    coreRecallHistory(10)
      .then((rows) => setHistory({ phase: 'ready', rows }))
      .catch((e: unknown) => setHistory({ phase: 'error', rows: [], error: e instanceof Error ? e.message : String(e) }));
  };

  const loadRecent = () => {
    setRecent((r) => ({ ...r, phase: 'loading' }));
    coreRecentRecalls(5)
      .then(({ rows, today }) => setRecent({ phase: 'ready', rows, today }))
      .catch((e: unknown) => setRecent({
        phase: 'error', rows: [], today: 0, error: e instanceof Error ? e.message : String(e),
      }));
  };

  const loadSnapshot = () => {
    coreLastRecall()
      .then(setSnapshot)
      .catch(() => setSnapshot(null));
  };

  useEffect(() => {
    if (tab === 'history') loadHistory();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  useEffect(() => {
    loadRecent();
    loadSnapshot();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (result) {
      loadRecent();
      loadSnapshot();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result?.banner.request_id]);

  // 结果出来后默认展开第一条真实命中（命中详情默认可见）
  useEffect(() => {
    if (!result || result.hits.length === 0) {
      setSelectedId(null);
      return;
    }
    setSelectedId((cur) => (cur && result.hits.some((h) => h.memory_id === cur) ? cur : result.hits[0].memory_id));
    // 与相邻 effect 同口径：仅随请求 ID 重跑（result.hits 是每渲染新数组，进依赖会自激）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result?.banner.request_id]);

  const doSearch = (v: QueryBarValue = qv) => {
    setSelectedId(null);
    search(
      v.query, v.scene, v.mode, v.project ?? ALL_PROJECTS_SCOPE,
      resolveSceneBudget(v.scene).budget, 'L1',
    );
  };

  const runSearch = (next: QueryBarValue) => {
    setQv(next);
    doSearch(next);
  };

  const refreshAll = () => {
    loadRecent();
    loadHistory();
    loadSnapshot();
  };

  // 记住/忘记 = 内核 17.3 真操作（写账本 + memory_op 审计），随后重查以反映真实权重
  const remember = (id: string) => {
    void coreReorderMemory(id, 'remember').then((r) => {
      flash(r.ok ? '已提升优先级' : '已锁定，无法调整');
      if (r.ok) doSearch();
    });
  };
  const forget = (id: string) => {
    void coreReorderMemory(id, 'forget').then((r) => {
      flash(r.ok ? '已降权' : '已锁定，无法调整');
      if (r.ok) doSearch();
    });
  };
  // 跳反馈页（真实导航，预填 memory_id）
  const feedback = (id: string) => { window.location.href = `/feedback.html?memory_id=${encodeURIComponent(id)}`; };
  /** 排序反馈：点某条「应该排第一」→ 真写 recall_feedback（rank_wrong + expected_first_id） */
  const rankFirst = (id: string) => {
    const rid = result?.banner.request_id;
    if (!rid) { flash('本次召回无 request_id'); return; }
    void coreSubmitRankFeedback({ request_id: rid, expected_first_id: id }).then((r) => {
      flash(r.ok ? '已记录排序反馈' : `排序反馈未能写入：${r.error}`);
    });
  };

  /** 导出 = 真实召回结果前端 CSV（无后端导出接口，按钮旁已注明） */
  const exportCsv = () => {
    const hits = result?.hits ?? [];
    if (hits.length === 0) { flash('本次没有可导出的结果'); return; }
    const head = ['记忆编号', '相关度', '项目', '层级', '温度', '重要度', '标签', '正文'];
    const esc = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;
    const lines = [head.join(','), ...hits.map((h) => [
      h.memory_id, h.score.toFixed(3), h.project_id ?? '', h.layer ?? '',
      h.decay_class === 'hot' ? '热' : h.decay_class === 'warm' ? '温' : '冷',
      h.importance.toFixed(2), h.tags.join('|'), h.content,
    ].map(esc).join(','))];
    const blob = new Blob([`\uFEFF${lines.join('\r\n')}`], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `检索结果-${Date.now()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const loading = phase === 'LOADING';
  const displayHits = result?.hits ?? [];
  const current = displayHits.find((h) => h.memory_id === selectedId) ?? null;
  const budgetView = result?.budget ?? {
    ...EMPTY_BUDGET,
    budget_tokens: resolveSceneBudget(qv.scene).budget,
    hard_cap_tokens: BUDGET_HARD,
    depth: 'L1',
  };
  const toggle = (id: string) => setSelectedId((cur) => (cur === id ? null : id));
  const todayText = recent.phase === 'ready' ? String(recent.today) : '未取数';

  return (
    <div className="p5-page ret-page" data-testid="retrieval-page">
      <div className="page">
        <div className="page-head" data-testid="ret-head">
          <div>
            <h1>检索记忆</h1>
            <div className="page-sub">
              <span className={`live${phase === 'ERROR' ? ' bad' : ''}`} />
              <span>本机账本</span>
              <span className="sep" />
              <span>范围 <b>{qv.project === ALL_PROJECTS_SCOPE ? '全部项目' : qv.project}</b></span>
              <span className="sep" />
              <span>今日召回 <b>{todayText} 次</b></span>
              <span className="sep" />
              <span>本地检索不调大模型</span>
            </div>
          </div>
          <div className="ph-actions">
            <span className="ret-note" data-testid="export-note">前端 CSV</span>
            <button type="button" className="btn" title="前端生成 CSV" data-testid="export-results" onClick={exportCsv} disabled={displayHits.length === 0}>导出结果</button>
            <button type="button" className="btn ghost" data-testid="ret-refresh" onClick={refreshAll}>刷新</button>
          </div>
        </div>

        <div className="tabs" role="tablist" aria-label="检索子页面">
          {TABS.map((t) => (
            <button
              type="button"
              key={t.id}
              role="tab"
              aria-selected={tab === t.id}
              className={`tab${tab === t.id ? ' active' : ''}`}
              data-testid={`ret-tab-${t.id}`}
              onClick={() => setTab(t.id)}
            >
              {t.label}
              {t.id === 'history' && history.rows.length > 0 ? <span className="num">{history.rows.length}</span> : null}
            </button>
          ))}
        </div>

        {/* 从审计页带 request_id 跳来时，真查账本回放该链路；无参数不渲染 */}
        <AuditTrailCard search={typeof window === 'undefined' ? '' : window.location.search} />

        {tab === 'work' && (
          <>
            <QueryBar
              value={qv}
              projects={projects}
              loading={loading}
              disabled={cooldown}
              summary={
                loading ? '检索中…'
                  : result ? `命中 ${displayHits.length} · ${result.latency_ms} ms`
                    : phase === 'EMPTY' ? '0 条 · 未命中'
                      : phase === 'ERROR' ? '检索失败'
                        : '尚未检索'
              }
              onChange={(v, t) => { setQv(v); if (t) flash(t); }}
              onClear={() => { setSelectedId(null); reset(); }}
              onSubmit={() => doSearch()}
            />

            {phase === 'RESULT' && result && (
              <ModeBanner
                data={result.banner}
                onRequestId={(id) => { window.location.href = `/audit.html?request_id=${encodeURIComponent(id)}`; }}
                onFactRetry={() => runSearch({ ...qv, mode: 'fact_first' })}
              />
            )}

            {phase === 'ERROR' && (
              <div className="ret-stage" data-testid="error-panel">
                <b>检索失败</b>
                <span className={`ret-tag ${errorKind === 'breach' ? 'err' : 'warn'}`}>{errorKind === 'breach' ? '硬熔断' : '超时'}</span>
                <span className="ret-note">
                  {errorKind === 'breach'
                    ? '本次注入超内核硬熔断 3000t，已拒绝本次结果。'
                    : '内核未返回结果；没有用旧结果冒充本次。'}
                </span>
                <button type="button" className="ret-btn" data-testid="retry-btn" onClick={() => doSearch()}>重试</button>
                {cooldown && <span className="ret-note">3 秒内不可重试</span>}
              </div>
            )}

            <div className="split">
              <div className="stack">
                <section className="ret-card ret-reslist-card" data-testid="result-list">
                  <div className="ret-sec-hd">
                    <h3>结果</h3>
                    <span className="ret-note" data-testid="result-summary">
                      {loading
                        ? '召回中…'
                        : phase === 'RESULT'
                          ? `${displayHits.length} 条 · 按相关度`
                          : phase === 'EMPTY'
                            ? '0 条'
                            : '尚未检索'}
                    </span>
                  </div>

                  {loading && (
                    <div data-testid="result-loading">
                      {[0, 1, 2].map((i) => <div key={i} className="ret-skel" />)}
                    </div>
                  )}

                  {!loading && phase === 'IDLE' && (
                    <div className="ret-empty" data-testid="result-empty">输入查询后检索真实账本。</div>
                  )}

                  {!loading && phase === 'ERROR' && (
                    <div className="ret-empty" data-testid="result-empty">检索失败，暂无结果。</div>
                  )}

                  {!loading && phase === 'EMPTY' && (
                    <div className="ret-empty" data-testid="empty-panel">
                      <b>没有可靠的记忆证据</b>
                      <div className="ret-note">换个说法，或切事实优先重试。</div>
                      <button
                        type="button" className="ret-btn" data-testid="empty-fact-retry"
                        onClick={() => runSearch({ ...qv, mode: 'fact_first' })}
                      >
                        切事实优先重试
                      </button>
                    </div>
                  )}

                  {!loading && phase === 'RESULT' && displayHits.length === 0 && (
                    <div className="ret-empty" data-testid="result-empty">本次无命中，不注入演示结果。</div>
                  )}

                  {!loading && displayHits.map((h, i) => (
                    <ResultRow
                      key={h.memory_id}
                      hit={h}
                      index={i}
                      selected={selectedId === h.memory_id}
                      onView={toggle}
                      onRemember={remember}
                      onForget={forget}
                      onFeedback={feedback}
                      onRankFirst={rankFirst}
                    />
                  ))}

                  {!loading && phase === 'RESULT' && result && displayHits.length > 0 && (
                    <ModeFeedbackCard data={result.banner} onToast={flash} />
                  )}
                </section>
              </div>

              <aside className="rail">
                {current ? (
                  <ContextPanel
                    hit={current}
                    query={qv.query}
                    onView={() => requestShellView('memory-bank')}
                    onFeedback={feedback}
                    onLifecycle={() => requestShellView('lifecycle')}
                    onAudit={() => requestShellView('audit')}
                  />
                ) : (
                  <div className="ret-ctx ret-ctx-idle" data-testid="context-idle">
                    <div className="ret-sec-hd"><h3>命中详情</h3><span className="ret-note">只读</span></div>
                    <div className="ret-note">检索后默认展开第一条命中。</div>
                  </div>
                )}

                {(result || snapshot) && (
                  <section className="ret-card ret-trail" data-testid="audit-trail">
                    <div className="ret-sec-hd">
                      <h3>审计轨迹</h3>
                      <span className="ret-note">{result ? '本次召回' : '最近一次'}</span>
                    </div>
                    <div className="ret-trail-line">
                      <span className="ret-trail-k">请求号</span>
                      <span className="mono">{result?.banner.request_id ?? snapshot?.request_id}</span>
                      <button
                        type="button"
                        className="ret-linkbtn"
                        onClick={() => {
                          const id = result?.banner.request_id ?? snapshot?.request_id;
                          if (id) window.location.href = `/audit.html?request_id=${encodeURIComponent(id)}`;
                        }}
                      >
                        查审计 →
                      </button>
                    </div>
                    <div className="ret-trail-facts">
                      {result
                        ? `场景 ${sceneName(result.banner.scene)} · 模式 ${modeName(result.banner.mode)} · 注入 ${result.budget.injected_count ?? displayHits.length} 条 · 耗时 ${result.latency_ms} ms`
                        : snapshot
                          ? `场景 ${sceneLabel(snapshot.scene)} · 模式 ${modeLabel(snapshot.mode)} · 注入 ${snapshot.data.injected_count ?? '未记录'} 条 · 耗时 ${snapshot.latency_ms === null ? '未记录' : `${snapshot.latency_ms} ms`}`
                          : ''}
                    </div>
                  </section>
                )}

                {result ? (
                  <TokenBudgetCard
                    data={budgetView}
                    sourceNote={`本次召回 · ${sceneName(result.banner.scene)}`}
                    onOpenSource={() => {
                      window.location.href = `/audit.html?request_id=${encodeURIComponent(result.banner.request_id)}`;
                    }}
                  />
                ) : snapshot ? (
                  <TokenBudgetCard
                    data={snapshot.data}
                    kernelScope
                    sourceNote={`最近一次 · ${sceneLabel(snapshot.scene)} · ${fmtClock(snapshot.ts)}`}
                    onOpenSource={() => {
                      window.location.href = `/audit.html?request_id=${encodeURIComponent(snapshot.request_id)}`;
                    }}
                  />
                ) : phase === 'EMPTY' ? (
                  <TokenBudgetCard data={budgetView} sourceNote="本次空结果" />
                ) : (
                  <section className="ret-card" data-testid="budget-empty">
                    <div className="ret-sec-hd"><h3>Token 预算</h3><span className="ret-note">内核硬熔断 {BUDGET_HARD}t</span></div>
                    <div className="ret-note">账本暂无召回记录；检索后按真实读数回填。</div>
                  </section>
                )}

                {(result || snapshot || phase === 'EMPTY') && (
                  <>
                    <FunnelCard data={result ? budgetView : snapshot ? snapshot.data : budgetView} />
                    <TrimCard data={result ? budgetView : snapshot ? snapshot.data : budgetView} />
                  </>
                )}
              </aside>
            </div>
          </>
        )}

        {tab === 'history' && (
          <div className="ret-card ret-history-card">
            <div className="ret-sec-hd">
              <h3>最近查询</h3>
              <span className="ret-sub">账本召回审计 · 最近 10 条 · 今日 {todayText} 次</span>
              <span className="ret-sec-right"><button type="button" className="ret-btn" data-testid="history-refresh" onClick={loadHistory}>刷新</button></span>
            </div>
              {history.phase === 'loading' ? (
                <div className="ret-empty">正在读取…</div>
              ) : history.phase === 'error' ? (
                <div className="ret-empty"><b>历史没读到</b><div>原因：{history.error}</div></div>
              ) : history.rows.length === 0 ? (
                <div className="ret-empty" data-testid="ret-history-empty">
                  <b>账本暂无检索历史</b>
                  <div>完成一次真实检索后出现记录。</div>
                </div>
              ) : (
                <div className="ret-tablewrap">
                  <table className="ret-table">
                    <thead>
                      <tr>
                        <th>查询</th><th>场景</th><th>模式</th><th>命中</th>
                        <th>内核注入</th><th>耗时</th><th>时间</th><th>客户端</th><th>状态</th>
                      </tr>
                    </thead>
                    <tbody>
                      {history.rows.map((r) => (
                        <tr key={r.request_id}>
                          <td>
                            <div className="ret-query-cell">{r.query}</div>
                            <div className="mono ret-sub">{r.request_id}</div>
                          </td>
                          <td>{sceneLabel(r.scene)}</td>
                          <td>{modeLabel(r.mode)}</td>
                          <td className="num">{r.hits}</td>
                          <td className="num">{r.injected_tokens}t</td>
                          <td className="num">{r.latency_ms === null ? '未采集' : `${r.latency_ms} ms`}</td>
                          <td className="mono">{fmtTs(r.ts)}</td>
                          <td className="ret-client-cell trunc" title={clientTitle(r.client)} data-testid={`history-client-${r.request_id}`}>{clientName(r.client)}</td>
                          <td>{r.evidence_thin ? '证据不足' : r.hits > 0 ? '命中' : '无命中'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            <div className="ret-note">只读；请求号可在审计页回放。</div>
          </div>
        )}

        {tab === 'rules' && (
          <div className="ret-rules-grid">
            <div className="ret-card">
              <div className="ret-sec-hd"><h3>场景与上限</h3><span className="ret-note">前端注入集</span></div>
              <table className="ret-table">
                <thead><tr><th>场景</th><th>上限</th><th>回灌层级</th><th>重排</th></tr></thead>
                <tbody>
                  {SCENES.map((s) => {
                    const b = resolveSceneBudget(s);
                    return (
                      <tr key={s}>
                        <td>{sceneName(s)}</td>
                        <td className="num">{b.budget} t</td>
                        <td>{b.backfillDepth}</td>
                        <td>{b.rerank === true ? '强制' : b.rerank === 'auto' ? '自动' : '关'}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <div className="ret-note">场景上限只裁剪前端注入集。</div>
            </div>

            <div className="ret-card">
              <div className="ret-sec-hd"><h3>五种模式</h3><span className="ret-note">分流只用本轮</span></div>
              <ul className="ret-mode-list">
                {(['top_insight', 'fact_first', 'event_replay', 'pattern_reasoning', 'minimal'] as Mode[]).map((m) => (
                  <li key={m}><b>{modeName(m)}</b><span>{MODE_DESC[m]}</span></li>
                ))}
              </ul>
            </div>

            <div className="ret-card">
              <div className="ret-sec-hd"><h3>预算红线</h3><span className="ret-note">三种口径分开</span></div>
              <ul className="ret-bullets">
                <li>场景上限：800 / 1200 / 2000 / 2500t，原值使用，只裁剪前端注入集。</li>
                <li>本次注入：场景上限内的命中条数，见漏斗。</li>
                <li>内核合计：payload + 背景，受 {BUDGET_HARD}t 硬熔断约束。</li>
                <li>R9 按内核合计：≤{BUDGET_SOFT} 正常 · ≤{BUDGET_WARN} 警戒 · ≤{BUDGET_HARD} 超限 · &gt;{BUDGET_HARD} 熔断。</li>
              </ul>
            </div>

            <div className="ret-card">
              <div className="ret-sec-hd"><h3>注入纪律</h3><span className="ret-note">只读</span></div>
              <ul className="ret-bullets">
                <li>只注入 L1；冷层 L2 仅摘要占位，L0 永不回灌。</li>
                <li>默认全部项目逐项目召回后合并，结果标注来源。</li>
                <li>裁剪只影响注入集，结果列表保留真实命中。</li>
                <li>导出为前端 CSV；未采集字段留空，不补 0。</li>
              </ul>
            </div>
          </div>
        )}

        {toastMsg && <div className="ret-toast" data-testid="toast" role="status">{toastMsg}</div>}
        {toast}
      </div>
    </div>
  );
}
