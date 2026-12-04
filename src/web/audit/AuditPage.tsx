// 审计日志页（REQ-006 / P11）· 定稿 9 列。审计上抛走 POST /api/mirror/audit（coreAudit 实现）。 / 链路视图 / 双导出
// 过滤栏 4 维（动作 / 时间 / request_id / Agent）查询时下推真实 storage.queryAudit；
// 数据真相 = 内核审计账本（append-only，挂载拉取）。空态与加载失败分开呈现，绝不静默空表。
import { useCallback, useEffect, useMemo, useState } from 'react';
import { FilterBar } from './FilterBar.tsx';
import { AuditTable } from './AuditTable.tsx';
import { ChainView } from './ChainView.tsx';
import { useToast } from './useToast.tsx';
import { useAuditMirror } from './useAuditMirror.ts';
import { chainByRequest, exportCsv, exportJson, filterEntries, initialAuditChain, initialAuditFilter } from './logic.ts';
import { coreLoadAuditPage } from './coreAudit.ts';
import { DEFAULT_PAGE_SIZE, paginate } from '../shared/paginate.ts';
import { PageNav } from '../shared/PageNav.tsx';
import { KernelLoadError, kernelErrorText } from '../shared/kernelLoad.tsx';
import type { AuditFilter, AuditEntry } from './types.ts';
import { useHostTheme } from '../shared/hostTheme.ts';
import '../shared/cxPage.css';
import './theme.css';

type Phase = 'loading' | 'ok' | 'error';

export function AuditPage() {
  useHostTheme();
  const initialFilter = initialAuditFilter(location.search);
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [chainEntries, setChainEntries] = useState<AuditEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [filter, setFilter] = useState<AuditFilter>(initialFilter);
  const [applied, setApplied] = useState<AuditFilter>(initialFilter);
  const [chainId, setChainId] = useState<string | null>(() => initialAuditChain(location.search));
  const [phase, setPhase] = useState<Phase>('loading');
  const [error, setError] = useState<string | null>(null);
  const [pager, setPager] = useState({ page: 1, pageSize: DEFAULT_PAGE_SIZE });
  const [reloadToken, setReloadToken] = useState(0);
  // ?chain=<request_id> 深链直接落在链路页签（否则链路卡渲染了却藏在事件流页签后面）
  const [tab, setTab] = useState(() => (initialAuditChain(location.search) ? 1 : 0));
  const toast = useToast();
  const mirror = useAuditMirror();

  const fetchAudit = useCallback(async (f: AuditFilter, page: number, pageSize: number) => {
    setPhase('loading');
    try {
      const result = await coreLoadAuditPage(f, page, pageSize);
      const totalPages = Math.max(1, Math.ceil(result.total / pageSize));
      if (page > totalPages) {
        // 筛选后页数变少：回到末页重新取，绝不显示「空页但总数不为 0」的假空态。
        setPager((p) => ({ ...p, page: totalPages }));
        return;
      }
      setEntries(result.items);
      setTotal(result.total);
      setPhase('ok');
      setError(null);
    } catch (e: unknown) {
      setPhase('error');
      setError(kernelErrorText(e));
    }
  }, []);

  useEffect(() => {
    if (chainId) return;
    void fetchAudit(applied, pager.page, pager.pageSize);
  }, [applied, pager.page, pager.pageSize, chainId, reloadToken, fetchAudit]);

  useEffect(() => {
    if (!chainId) { setChainEntries([]); return; }
    let alive = true;
    void coreLoadAuditPage({ request_id: chainId }, 1, 500)
      .then((r) => { if (alive) { setChainEntries(r.items); setPhase('ok'); setError(null); } })
      .catch((e: unknown) => { if (alive) { setPhase('error'); setError(kernelErrorText(e)); } });
    return () => { alive = false; };
  }, [chainId]);

  const displayed = useMemo(() => {
    if (chainId) return chainByRequest(chainEntries, chainId);
    return filterEntries(entries, applied);
  }, [entries, chainEntries, applied, chainId]);

  const viewTotal = chainId ? chainEntries.length : total;

  const paged = useMemo(() => {
    if (chainId) return paginate(displayed, pager);
    const totalPages = Math.max(1, Math.ceil(total / pager.pageSize));
    const page = Math.min(Math.max(1, pager.page), totalPages);
    return { items: entries, total, totalPages, page, pageSize: pager.pageSize };
  }, [chainId, displayed, entries, total, pager]);

  const subjects = useMemo(() => new Set(displayed.map((e) => `${e.enterprise_id}|${e.user_id}`)).size, [displayed]);
  const times = useMemo(() => displayed.map((e) => e.created_at).filter(Boolean).sort(), [displayed]);
  const span = times.length
    ? `${times[0].slice(5, 10).replace('-', '/')} → ${times[times.length - 1].slice(5, 10).replace('-', '/')}`
    : '未取数';
  const recentRequests = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const e of entries) {
      if (e.request_id && !seen.has(e.request_id)) { seen.add(e.request_id); out.push(e.request_id); }
      if (out.length >= 6) break;
    }
    return out;
  }, [entries]);

  function resetPage() {
    setPager((p) => (p.page === 1 ? p : { ...p, page: 1 }));
  }
  function handleQuery() {
    setChainId(null);
    setApplied(filter);
    resetPage();
    setReloadToken((n) => n + 1);
    mirror.audit('audit_query');
  }
  function handleReset() {
    setFilter({});
    setApplied({});
    setChainId(null);
    resetPage();
    setReloadToken((n) => n + 1);
  }
  function handleToggleChain(requestId: string) {
    const next = chainId === requestId ? null : requestId;
    setChainId(next);
    setTab(next ? 1 : 0);
    resetPage();
    mirror.audit('audit_chain');
  }
  function clearChain() {
    setChainId(null);
    setTab(0);
    resetPage();
  }

  function download(filename: string, content: string, mime: string) {
    try {
      const blob = new Blob([content], { type: mime });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
      toast.show(`已导出 ${filename}`);
    } catch {
      toast.show('已生成导出内容（当前环境不支持下载）');
    }
  }

return (
    <div className="p0-page" data-testid="audit-page">
      <div className="cx-page">
        <header className="cx-head" data-testid="audit-head">
          <div className="cx-head-main">
            <div className="cx-title"><h1>审计日志</h1></div>
            <div className="cx-sub">只追加账本 · 所有操作留痕 · 请求 ID 串起完整链路</div>
            <span className="cx-sr" data-testid="audit-meta-count">
              {phase === 'ok' ? `账本 ${viewTotal} 条` : phase === 'loading' ? '账本读取中…' : '账本读取失败'}
            </span>
          </div>
          <div className="cx-actions">
            <button type="button" className="cx-btn" data-testid="export-csv"
              onClick={() => download('audit.csv', exportCsv(displayed), 'text/csv')}>
              导出 CSV（本页 {displayed.length}）
            </button>
            <button type="button" className="cx-btn" data-testid="export-json"
              onClick={() => download('audit.json', exportJson(displayed), 'application/json')}>
              导出 JSON（本页 {displayed.length}）
            </button>
          </div>
        </header>

        <div className="cx-kpis">
          <div className="cx-kpi">
            <div className="k">账本事件</div>
            <div className="v">{phase === 'ok' ? viewTotal : '未取数'}{phase === 'ok' && <em> 条</em>}</div>
            <div className={phase === 'error' ? 'd err' : 'd'}>{phase === 'error' ? '读取失败' : '当前筛选下的服务端真值'}</div>
          </div>
          <div className="cx-kpi">
            <div className="k">当前视图</div>
            <div className="v">{viewTotal}<em> 条</em></div>
            <div className="d">{chainId ? `链路 ${chainId}` : '动作 / 时间 / 请求 ID / Agent'}</div>
          </div>
          <div className="cx-kpi">
            <div className="k">本页主体</div>
            <div className="v">{subjects}<em> 个</em></div>
            <div className="d">本页企业 + 用户去重</div>
          </div>
          <div className="cx-kpi">
            <div className="k">本页时间跨度</div>
            <div className="v sm">{span}</div>
            <div className="d">本页最早 → 最新</div>
          </div>
        </div>

        <nav className="cx-tabs" role="tablist" aria-label="审计视图">
          {[['事件流', viewTotal], ['链路追踪', chainId ? displayed.length : 0]].map(([label, count], i) => (
            <button
              key={label as string} type="button" role="tab" aria-selected={tab === i}
              className={`cx-tab${tab === i ? ' active' : ''}`} data-testid={`audit-tab-${i}`}
              onClick={() => setTab(i)}
            >
              {label as string}<span className="n">{count as number}</span>
            </button>
          ))}
        </nav>

        <div className="cx-body">
          <div hidden={tab !== 0} data-testid="audit-pane-events" className="cx-stack">
            <FilterBar filter={filter} onChange={setFilter} onQuery={handleQuery} onReset={handleReset} />

            {phase === 'error' ? (
              <KernelLoadError what="读取审计账本" error={error} onRetry={() => void fetchAudit(applied, pager.page, pager.pageSize)} />
            ) : (
              <>
                {phase === 'loading' && entries.length === 0 && (
                  <div className="cx-panel" data-testid="audit-loading">
                    <div className="cx-pb cx-note">加载真实审计账本中…</div>
                  </div>
                )}

                {phase === 'ok' && displayed.length === 0 && (
                  <div className="cx-panel" data-testid="audit-empty">
                    <div className="cx-pb">
                      {viewTotal === 0 ? (
                        <>
                          <b>审计账本为空（只追加）。</b>
                        </>
                      ) : (
                        <>
                          <b>当前过滤条件下没有事件。</b>
                          <div className="cx-note">账本共 {viewTotal} 条，本次 0 命中——不是账本为空。</div>
                        </>
                      )}
                    </div>
                  </div>
                )}

                <div className="p0-card">
                  <div className="p0-hd">
                    <h3>事件流</h3>
                    <span className="p0-sub">当前视图 {viewTotal} 条 · 最新在前</span>
                    <span className="p0-right">
                      <button type="button" className="cx-btn" onClick={() => setTab(1)}>链路追踪</button>
                    </span>
                  </div>
                  <AuditTable
                    entries={paged.items}
                    indexOffset={(paged.page - 1) * paged.pageSize}
                    activeRequestId={chainId}
                    onToggleChain={handleToggleChain}
                  />
                  <div className="p0-tblft" data-testid="audit-tblft">
                    <span>显示 {paged.items.length} 行 / 共 {viewTotal} 行</span>
                    <span className="p0-ph-sep" />
                    <span>按时间倒序 · 请求 ID 可回查</span>
                    <PageNav
                      paged={paged}
                      onPage={(page) => setPager((p) => ({ ...p, page }))}
                      onPageSize={(pageSize) => setPager({ page: 1, pageSize })}
                    />
                  </div>
                </div>
              </>
            )}
          </div>

          <div hidden={tab !== 1} data-testid="audit-pane-chain" className="cx-stack">
            <section className="cx-panel">
              <div className="cx-ph">
                <h3>链路追踪</h3>
                <span className="hint">{chainId ? `${displayed.length} 行真实事件` : '从事件流选择'}</span>
                {chainId && (
                  <button type="button" className="cx-btn" data-testid="clear-chain" onClick={clearChain} style={{ marginLeft: 8 }}>
                    退出链路
                  </button>
                )}
              </div>
              <div className="cx-pb">
                {chainId ? (
                  <ChainView requestId={chainId} rows={displayed} />
                ) : (
                  <>
                    {recentRequests.length > 0 ? (
                      <>
                        <div className="cx-note" style={{ marginBottom: 8 }}>选择请求查看 5 段真实事件；缺失段显示「—」。</div>
                        <div className="audit-chain-picks" data-testid="audit-chain-picks">
                          {recentRequests.map((rid) => (
                            <button key={rid} type="button" className="cx-btn" onClick={() => handleToggleChain(rid)}>
                              <span className="mono">{rid}</span>
                              <span className="cx-note small">{entries.filter((e) => e.request_id === rid).length} 段</span>
                            </button>
                          ))}
                        </div>
                      </>
                    ) : (
                      <div className="cx-note" data-testid="audit-chain-picks">账本中暂无可用请求 ID；先有真实动作才能串链。</div>
                    )}
                  </>
                )}
              </div>
            </section>
          </div>
        </div>

        <div className="cx-foot">
          <span className="cx-note small">备注列 ↗ 查看该请求的真实审计链路上下文。</span>
          <span className="cx-note small">审计上抛：本机镜像账本</span>
        </div>

        {toast.node}
      </div>
    </div>
  );
}