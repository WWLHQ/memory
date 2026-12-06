// 审计日志页（REQ-006 / P11）· 9 列事件流 + 5 段链路 + 全量导出。
// 审计上抛 POST /api/mirror/audit；备注列 ↗ 查看真实审计链路上下文。
// 数据真相 = 内核审计账本（append-only，挂载拉取）；筛选下推 storage.queryAudit。
// 缺值一律显示「未记录」，不拿当前租户/默认 memory/0 冒充真实字段。
import { useCallback, useEffect, useMemo, useState } from 'react';
import { FilterBar } from './FilterBar.tsx';
import { AuditTable } from './AuditTable.tsx';
import { ChainView } from './ChainView.tsx';
import { useToast } from './useToast.tsx';
import { useAuditMirror } from './useAuditMirror.ts';
import {
  auditRange, chainByRequest, exportCsv, exportJson, filterEntries,
  initialAuditChain, initialAuditFilter,
} from './logic.ts';
import { coreLoadAudit, coreLoadAuditPage } from './coreAudit.ts';
import { DEFAULT_PAGE_SIZE } from '../shared/paginate.ts';
import { PageNav } from '../shared/PageNav.tsx';
import { kernelErrorText } from '../shared/kernelLoad.tsx';
import { copyText } from '../Home/programLog.ts';
import type { AuditFilter, AuditEntry } from './types.ts';
import { useHostTheme } from '../shared/hostTheme.ts';
import '../shared/cxPage.css';
import './theme.css';

type Phase = 'loading' | 'ok' | 'error';

export function AuditPage() {
  useHostTheme();
  const initialFilter = initialAuditFilter(location.search);
  const initialChain = initialAuditChain(location.search);
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [chainEntries, setChainEntries] = useState<AuditEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [ledgerTotal, setLedgerTotal] = useState<number | null>(null);
  const [filter, setFilter] = useState<AuditFilter>(initialFilter);
  const [applied, setApplied] = useState<AuditFilter>(initialFilter);
  const [chainId, setChainId] = useState<string | null>(initialChain);
  const [chainInput, setChainInput] = useState(initialChain ?? '');
  const [phase, setPhase] = useState<Phase>('loading');
  const [error, setError] = useState<string | null>(null);
  const [pager, setPager] = useState({ page: 1, pageSize: DEFAULT_PAGE_SIZE });
  const [reloadToken, setReloadToken] = useState(0);
  const [chainReloadToken, setChainReloadToken] = useState(0);
  const [exporting, setExporting] = useState(false);
  // ?chain=<request_id> 深链直接落在链路页签
  const [tab, setTab] = useState(() => (initialChain ? 1 : 0));
  const toast = useToast();
  const mirror = useAuditMirror();

  const fetchAudit = useCallback(async (f: AuditFilter, page: number, pageSize: number) => {
    setPhase('loading');
    try {
      const result = await coreLoadAuditPage(f, page, pageSize);
      const totalPages = Math.max(1, Math.ceil(result.total / pageSize));
      if (page > totalPages) {
        setPager((p) => ({ ...p, page: totalPages }));
        return;
      }
      setEntries(result.items);
      setTotal(result.total);
      setLedgerTotal(result.ledgerTotal);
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
    setPhase('loading');
    void coreLoadAuditPage({ request_id: chainId }, 1, 500)
      .then((r) => {
        if (!alive) return;
        setChainEntries(r.items);
        setLedgerTotal(r.ledgerTotal);
        setPhase('ok');
        setError(null);
      })
      .catch((e: unknown) => {
        if (!alive) return;
        setPhase('error');
        setError(kernelErrorText(e));
      });
    return () => { alive = false; };
  }, [chainId, chainReloadToken]);

  const displayed = useMemo(() => {
    if (chainId) return chainByRequest(chainEntries, chainId);
    return filterEntries(entries, applied);
  }, [entries, chainEntries, applied, chainId]);

  const viewTotal = chainId ? chainEntries.length : total;

  const paged = useMemo(() => {
    const totalPages = Math.max(1, Math.ceil(total / pager.pageSize));
    const page = Math.min(Math.max(1, pager.page), totalPages);
    return { items: entries, total, totalPages, page, pageSize: pager.pageSize };
  }, [entries, total, pager]);

  const metaEntries = chainId ? displayed : entries;
  const subjects = useMemo(
    () => new Set(metaEntries.map((e) => e.user_id).filter(Boolean)).size,
    [metaEntries],
  );
  const span = useMemo(() => {
    const times = metaEntries.map((e) => e.created_at).filter(Boolean).sort();
    return auditRange(times[0], times[times.length - 1]);
  }, [metaEntries]);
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
    setChainInput('');
    setApplied(filter);
    resetPage();
    setReloadToken((n) => n + 1);
    mirror.audit('audit_query');
  }
  function handleReset() {
    setFilter({});
    setApplied({});
    setChainId(null);
    setChainInput('');
    resetPage();
    setReloadToken((n) => n + 1);
  }
  function openChain(requestId: string) {
    const rid = requestId.trim();
    if (!rid) return;
    setChainId(rid);
    setChainInput(rid);
    setTab(1);
    resetPage();
    mirror.audit('audit_chain');
  }
  function handleToggleChain(requestId: string) {
    if (chainId === requestId) {
      clearChain();
      return;
    }
    openChain(requestId);
  }
  function handleChainGo() {
    const rid = chainInput.trim();
    if (!rid) { toast.show('请输入 request_id'); return; }
    openChain(rid);
  }
  function clearChain() {
    setChainId(null);
    setChainInput('');
    setTab(0);
    resetPage();
  }

  function download(filename: string, content: string, mime: string, count: number) {
    try {
      const blob = new Blob([content], { type: mime });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
      toast.show(`已导出 ${filename} · ${count} 条`);
    } catch {
      toast.show('已生成导出内容（当前环境不支持下载）');
    }
  }

  async function handleExport(kind: 'csv' | 'json') {
    if (exporting) return;
    setExporting(true);
    try {
      // 导出全量筛选结果，不是当前页；链路视图导出该请求的全部事件。
      const rows = chainId ? displayed : await coreLoadAudit(applied);
      const content = kind === 'csv' ? exportCsv(rows) : exportJson(rows);
      download(`audit.${kind}`, content, kind === 'csv' ? 'text/csv' : 'application/json', rows.length);
    } catch (e: unknown) {
      toast.show(`导出失败：${kernelErrorText(e)}`);
    } finally {
      setExporting(false);
    }
  }

  function handleCopy(text: string) {
    void copyText(text).then((ok) => toast.show(ok ? '已复制 request_id' : '复制失败'));
  }

  const eventTab = total;
  const chainTab = chainId ? displayed.length : 0;
  const exportCount = chainId ? displayed.length : total;

  return (
    <div className="p0-page" data-testid="audit-page">
      <div className="cx-page">
        <header className="cx-head" data-testid="audit-head">
          <div className="cx-head-main">
            <div className="cx-title"><h1>审计日志</h1></div>
            <div className="cx-sub audit-meta">
              <span className="cx-badge ok"><span className="led" />只追加</span>
              {phase === 'error' && <span className="cx-badge err">读取失败</span>}
              <span className="audit-meta-sep" aria-hidden="true" />
              <span data-testid="audit-meta-count">
                {ledgerTotal === null ? '账本读取中…' : <>账本 <b>{ledgerTotal}</b> 条</>}
              </span>
              <span className="audit-meta-sep" aria-hidden="true" />
              <span>主体（本页） <b>{subjects}</b></span>
              <span className="audit-meta-sep" aria-hidden="true" />
              <span className="mono" title={span}>{span}</span>
            </div>
          </div>
          <div className="cx-actions">
            <button type="button" className="cx-btn primary" data-testid="export-csv"
              disabled={phase !== 'ok' || exporting}
              onClick={() => void handleExport('csv')}>
              导出 CSV（{exportCount}）
            </button>
            <button type="button" className="cx-btn" data-testid="export-json"
              disabled={phase !== 'ok' || exporting}
              onClick={() => void handleExport('json')}>
              导出 JSON（{exportCount}）
            </button>
          </div>
        </header>

        <nav className="cx-tabs" role="tablist" aria-label="审计视图">
          {[['事件流', eventTab], ['链路追踪', chainTab]].map(([label, count], i) => (
            <button
              key={label as string} type="button" role="tab" aria-selected={tab === i}
              className={`cx-tab${tab === i ? ' active' : ''}`} data-testid={`audit-tab-${i}`}
              onClick={() => {
                if (i === 0) { setChainId(null); setChainInput(''); }
                setTab(i);
              }}
            >
              {label as string}{(i === 0 || chainId) && <span className="n">{count as number}</span>}
            </button>
          ))}
        </nav>

        <div className="cx-body">
          {tab === 0 && (
            <div data-testid="audit-pane-events" className="cx-stack">
              <FilterBar filter={filter} onChange={setFilter} onQuery={handleQuery} onReset={handleReset} />

              {phase === 'error' ? (
                <div className="cx-panel audit-state" data-testid="audit-error">
                  <b>账本读取失败</b>
                  <div className="cx-note">{error ?? '未记录'}</div>
                  <button type="button" className="cx-btn" data-testid="audit-retry"
                    onClick={() => void fetchAudit(applied, pager.page, pager.pageSize)}>重试</button>
                </div>
              ) : phase === 'loading' && entries.length === 0 ? (
                <div className="cx-panel audit-state" data-testid="audit-loading">
                  <b>读取审计账本…</b>
                </div>
              ) : displayed.length === 0 ? (
                <div className="cx-panel audit-empty" data-testid="audit-empty">
                  <div className="audit-empty-ic" aria-hidden="true">∅</div>
                  <b>{ledgerTotal === 0 ? '账本为空' : '无匹配事件'}</b>
                  <div className="cx-note">
                    {ledgerTotal === 0
                      ? '尚无事件'
                      : `账本共 ${ledgerTotal ?? 0} 条 · 当前筛选 0 条`}
                  </div>
                  <button type="button" className="cx-btn" data-testid="audit-empty-action"
                    onClick={() => {
                      if (ledgerTotal === 0) setReloadToken((n) => n + 1);
                      else handleReset();
                    }}>
                    {ledgerTotal === 0 ? '刷新' : '清除筛选'}
                  </button>
                </div>
              ) : (
                <div className="cx-panel">
                  <div className="cx-ph">
                    <h3>事件流</h3>
                    <span className="hint">{viewTotal} 条 · 最新在前</span>
                  </div>
                  <AuditTable
                    entries={paged.items}
                    indexOffset={(paged.page - 1) * paged.pageSize}
                    activeRequestId={chainId}
                    onToggleChain={handleToggleChain}
                  />
                  <div className="p0-tblft" data-testid="audit-tblft">
                    <span>
                      显示 <b>{paged.total ? (paged.page - 1) * paged.pageSize + 1 : 0}–{Math.min(paged.page * paged.pageSize, paged.total)}</b>
                      {' '}/ 共 <b>{paged.total}</b> 条
                    </span>
                    <span className="p0-ph-sep" />
                    <span>缺值显示「未记录」</span>
                    <PageNav
                      paged={paged}
                      onPage={(page) => setPager((p) => ({ ...p, page }))}
                      onPageSize={(pageSize) => setPager({ page: 1, pageSize })}
                    />
                  </div>
                </div>
              )}
            </div>
          )}

          {tab === 1 && (
            <div data-testid="audit-pane-chain" className="cx-stack">
              <section className="cx-panel audit-chain-search">
                <div className="cx-pb tight">
                  <div className="audit-chain-form">
                    <label className="af-field">
                      <span>request_id</span>
                      <input
                        className="cx-input mono" data-testid="chain-input" value={chainInput}
                        placeholder="req_…" autoComplete="off" spellCheck={false}
                        onChange={(e) => setChainInput(e.target.value)}
                        onKeyDown={(e) => { if (e.key === 'Enter') handleChainGo(); }}
                      />
                    </label>
                    <button type="button" className="cx-btn primary" data-testid="chain-go" onClick={handleChainGo}>查看链路</button>
                    <button type="button" className="cx-btn" data-testid="clear-chain"
                      disabled={!chainId && !chainInput} onClick={clearChain}>清除</button>
                    {recentRequests.length > 0 && (
                      <div className="audit-recent" data-testid="audit-chain-picks">
                        <span className="audit-recent-label">最近</span>
                        {recentRequests.map((rid) => (
                          <button key={rid} type="button" className={`cx-btn${chainId === rid ? ' primary' : ''}`}
                            onClick={() => openChain(rid)} title={rid}>{rid}</button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </section>

              {phase === 'error' ? (
                <div className="cx-panel audit-state" data-testid="chain-error">
                  <b>账本读取失败</b>
                  <div className="cx-note">{error ?? '未记录'}</div>
                  <button type="button" className="cx-btn" onClick={() => setChainReloadToken((n) => n + 1)}>重试</button>
                </div>
              ) : phase === 'loading' && chainId ? (
                <div className="cx-panel audit-state" data-testid="chain-loading"><b>读取链路…</b></div>
              ) : !chainId ? (
                <div className="cx-panel audit-empty chain-empty" data-testid="chain-empty">
                  <div className="audit-empty-ic" aria-hidden="true">⛓</div>
                  <b>未选择请求</b>
                  <div className="cx-note">输入 request_id，或从事件流点选</div>
                </div>
              ) : displayed.length === 0 ? (
                <div className="cx-panel audit-empty chain-empty" data-testid="chain-not-found">
                  <div className="audit-empty-ic" aria-hidden="true">?</div>
                  <b>账本无此请求</b>
                  <div className="cx-note mono">{chainId}</div>
                  <button type="button" className="cx-btn" onClick={clearChain}>返回事件流</button>
                </div>
              ) : (
                <ChainView requestId={chainId} rows={displayed} onCopy={handleCopy} />
              )}
            </div>
          )}
        </div>

        <div className="cx-foot">
          <span className="cx-note small">审计账本只追加 · 不提供删除入口</span>
        </div>

        {toast.node}
      </div>
    </div>
  );
}
