// 生命周期页（REQ-006 / P4）· 2026-12-04 按设计稿四页签重排
// 概览 / 治理队列 / 明细与调参 / 衰减规则。数据真相 = 内核账本；
// 缺失字段写「未记录」，stale/deprecated 不再提供刷新即回退的假迁移。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { LifecycleCard } from './LifecycleCard.tsx';
import { ParamPanel } from './ParamPanel.tsx';
import { useToast } from './useToast.tsx';
import { useLifecycleMirror } from './useLifecycleMirror.ts';
import { freshnessPreview, importanceLevel } from './logic.ts';
import { coreListLifecycle, coreLifeOp } from './coreLifecycle.ts';
import { LIFECYCLE_DEFAULT_PAGE_SIZE, LIFECYCLE_PAGE_SIZES, pagedList } from './lifecycleFilter.ts';
import { M_DAYS, N_DAYS } from './constants.ts';
import { useHostTheme } from '../shared/hostTheme.ts';
import { LifecycleProposalPanel, type GovernanceStats } from './LifecycleProposalPanel.tsx';
import { PERSISTED_STATUS_ORDER, statusLabel, tempLabel } from './labels.ts';
import type { LifeOp, LifecycleRecord, MemoryStatus } from './types.ts';
import './lifecyclePage.css';
import '../shared/p7Lifecycle.css';
import '../shared/p7Compat.css';

type Tab = 'overview' | 'governance' | 'memory' | 'decay';
type Filter = 'all' | 'active' | 'cooling' | 'archived' | 'pending';

const FILTERS: { key: Filter; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'active', label: '活跃' },
  { key: 'cooling', label: '降温 / 休眠' },
  { key: 'archived', label: '归档' },
  { key: 'pending', label: '待处理' },
];

const nf = new Intl.NumberFormat('zh-CN');

export function LifecyclePage() {
  useHostTheme();
  const [records, setRecords] = useState<LifecycleRecord[]>([]);
  const [tab, setTab] = useState<Tab>('overview');
  const [filter, setFilter] = useState<Filter>('all');
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [batchTarget, setBatchTarget] = useState<MemoryStatus>('archived');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(LIFECYCLE_DEFAULT_PAGE_SIZE);
  const [reqId, setReqId] = useState('');
  const [receipts, setReceipts] = useState<Record<string, string>>({});
  const [gov, setGov] = useState<GovernanceStats>({
    candidate: null, approved: 0, applied: null, rolledBack: null, pending: null, available: false,
  });
  const toast = useToast();
  const mirror = useLifecycleMirror();
  const paramTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingParam = useRef<{ rec: LifecycleRecord; patch: Partial<Pick<LifecycleRecord, 'half_life_days' | 'confidence' | 'importance' | 'pinned' | 'locked'>> } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const list = await coreListLifecycle();
      setRecords(list);
      setSelectedId((prev) => (prev && list.some((r) => r.id === prev) ? prev : list[0]?.id ?? null));
    } catch (err) {
      // 读取失败 ≠ 空账本：保留错误态，绝不渲染「账本为空」。
      setRecords([]);
      setSelectedId(null);
      setLoadError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => () => {
    if (paramTimer.current) clearTimeout(paramTimer.current);
  }, []);

  useEffect(() => {
    setPage(1);
    setChecked(new Set());
  }, [filter, search]);

  const selected = records.find((r) => r.id === selectedId) ?? null;

  const applySingle = useCallback(async (rec: LifecycleRecord, op: LifeOp): Promise<boolean> => {
    const res = await coreLifeOp(records, rec, op);
    const rid = res.request_id || reqId;
    if (rid) {
      setReqId(rid);
      setReceipts((prev) => ({ ...prev, [rec.id]: rid }));
    }
    if (!res.ok) {
      toast.show(res.message ?? '操作未生效');
      return false;
    }
    const byId = new Map(res.affected.map((r) => [r.id, r]));
    setRecords((list) => list.map((r) => byId.get(r.id) ?? r));
    mirror.audit(res.audit, rid);
    return true;
  }, [records, reqId, toast, mirror]);

  const handleMigrate = useCallback(async (target: MemoryStatus) => {
    if (!selected) return;
    if (!(await applySingle(selected, { kind: 'migrate', target }))) return;
    toast.show(`已迁移 ${selected.id} → ${statusLabel(target)}`);
  }, [selected, applySingle, toast]);

  const flushParam = useCallback(() => {
    const p = pendingParam.current;
    pendingParam.current = null;
    if (!p) return;
    void applySingle(p.rec, { kind: 'param', ...p.patch });
  }, [applySingle]);

  const handleParam = useCallback((patch: Partial<Pick<LifecycleRecord, 'half_life_days' | 'confidence' | 'importance' | 'pinned' | 'locked'>>) => {
    if (!selected) return;
    const prev = pendingParam.current;
    pendingParam.current = {
      rec: selected,
      patch: { ...(prev?.rec.id === selected.id ? prev.patch : {}), ...patch },
    };
    if (paramTimer.current) clearTimeout(paramTimer.current);
    paramTimer.current = setTimeout(flushParam, 320);
  }, [selected, flushParam]);

  async function handleBatch() {
    const selectedCount = checked.size;
    if (selectedCount === 0) {
      toast.show('请先勾选要批量迁移的记忆');
      return;
    }
    const res = await coreLifeOp(records, selected ?? records[0], {
      kind: 'batch_migrate', ids: [...checked], target: batchTarget,
    });
    const rid = res.request_id || reqId;
    if (rid) {
      setReqId(rid);
      const touched = new Set(res.affected.map((r) => r.id));
      setReceipts((prev) => {
        const next = { ...prev };
        for (const id of checked) if (touched.has(id)) next[id] = rid;
        return next;
      });
    }
    if (!res.ok) {
      toast.show(res.message ?? '批量迁移未生效');
      return;
    }
    const byId = new Map(res.affected.map((r) => [r.id, r]));
    setRecords((list) => list.map((r) => byId.get(r.id) ?? r));
    setChecked(new Set());
    mirror.audit(res.audit, rid);
    const skipped = selectedCount - res.affected.length;
    if (res.affected.length === 0) {
      toast.show(`批量迁移未生效：勾选 ${selectedCount} 条均被内核跳过（锁定 / 已处目标态 / 非法迁移）`);
      return;
    }
    toast.show(`批量迁移 ${res.affected.length} 条 → ${statusLabel(batchTarget)}${skipped > 0 ? `（${skipped} 条跳过）` : ''}`);
  }

  // ── 真实读数 ──
  const countOf = (...s: MemoryStatus[]) => records.filter((r) => s.includes(r.status)).length;
  const hotN = records.filter((r) => r.decay_class === 'hot').length;
  const warmN = records.filter((r) => r.decay_class === 'warm').length;
  const coldN = records.filter((r) => r.decay_class === 'cold').length;
  const dormantTempN = records.filter((r) => r.decay_class === 'dormant').length;
  const activeN = countOf('active');
  const coolingN = countOf('hibernating', 'dormant');
  const archivedOnlyN = countOf('archived');
  const deprecatedN = countOf('deprecated');
  const archivedN = archivedOnlyN + deprecatedN;
  const pendingRecords = records.filter((r) => r.status === 'stale' || r.status === 'dormant' || r.locked);
  const pendingLockedN = pendingRecords.filter((r) => r.locked).length;
  const pendingDormantN = pendingRecords.filter((r) => r.status === 'dormant').length;
  const total = records.length;
  const pct = (n: number) => (total ? `${((n / total) * 100).toFixed(1)}%` : '0.0%');

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return records.filter((r) => {
      if (q && !`${r.id} ${r.content}`.toLowerCase().includes(q)) return false;
      if (filter === 'active') return r.status === 'active';
      if (filter === 'cooling') return r.status === 'hibernating' || r.status === 'dormant';
      if (filter === 'archived') return r.status === 'archived' || r.status === 'deprecated';
      if (filter === 'pending') return r.status === 'stale' || r.status === 'dormant' || r.locked;
      return true;
    });
  }, [records, filter, search]);

  const paged = useMemo(() => pagedList(filtered, { page, pageSize }), [filtered, page, pageSize]);
  const allChecked = paged.items.length > 0 && paged.items.every((r) => checked.has(r.id));
  const toggle = (id: string) => setChecked((s) => {
    const next = new Set(s);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const toggleAllPage = (v: boolean) => setChecked((s) => {
    const next = new Set(s);
    for (const r of paged.items) { if (v) next.add(r.id); else next.delete(r.id); }
    return next;
  });
  const changePageSize = (n: number) => { setPageSize(n); setPage(1); };
  const resetFilter = (f: Filter) => { setFilter(f); setTab('memory'); };

  if (loading) {
    return (
      <div className="p7-page lifecycle7-page" data-testid="lifecycle-page" style={{ padding: 0, maxWidth: 'none' }}>
        <div className="page">
          <div className="page-head"><div><h1>生命周期</h1><div className="page-sub"><span className="dot" /><span>正在读取真实账本…</span></div></div></div>
          <div className="card"><div className="card-hd"><h2>读取中</h2></div><p className="lp-muted">正在读取内核账本…</p></div>
          {toast.node}
        </div>
      </div>
    );
  }

  return (
    <div className="p7-page lifecycle7-page" data-testid="lifecycle-page" style={{ padding: 0, maxWidth: 'none' }}>
      <div className="page">
        <div className="page-head">
          <div>
            <h1>生命周期</h1>
            <div className="page-sub">
              <span className="dot" /><span>{loadError ? '账本读取失败' : '真实账本'}</span>
              <span className="sep" /><span>记忆 <b>{nf.format(total)}</b> 条</span>
              <span className="sep" /><span>{PERSISTED_STATUS_ORDER.length} 个阶段</span>
              <span className="sep" /><span>阈值 <b>{N_DAYS} / {M_DAYS}</b> 天</span>
            </div>
          </div>
          <div className="ph-actions">
            <span className={`badge ${loadError ? 'bad' : 'ok'}`}><span className="d" />{loadError ? '账本不可达' : '账本已连接'}</span>
            <span className="badge plain mono req-badge" title={reqId || '尚无操作回执'}>回执 {reqId || '尚无'}</span>
            <button type="button" className="btn sm" data-testid="lifecycle-reload" onClick={() => void load()}>重新读取</button>
          </div>
        </div>

        <div className="tabs" role="tablist" aria-label="生命周期功能">
          {([
            ['overview', '概览'],
            ['governance', '治理队列'],
            ['memory', '明细与调参'],
            ['decay', '衰减规则'],
          ] as const).map(([id, label]) => (
            <button key={id} type="button" role="tab" className={`tab${tab === id ? ' active' : ''}`}
              aria-selected={tab === id} data-testid={`lifecycle-tab-${id}`} onClick={() => setTab(id)}>
              {label}
              {id === 'governance' && gov.candidate !== null ? <span className="num">{gov.candidate}</span> : null}
            </button>
          ))}
        </div>

        {loadError ? (
          <section className="card" data-testid="lifecycle-error">
            <div className="card-hd"><h2>账本读取失败</h2><span className="badge bad">未取到数据</span></div>
            <p className="af-note bad">{loadError}</p>
            <p className="af-note">这里不是空账本；请检查桌面端内核/存储连接后重新读取。</p>
            <button type="button" className="btn sm" onClick={() => void load()}>重新读取</button>
          </section>
        ) : (
          <>
            {/* ── 概览 ── */}
            <section className="panel show" hidden={tab !== 'overview'} data-testid="lifecycle-overview">
              {total === 0 ? (
                <section className="card" data-testid="lifecycle-empty">
                  <div className="card-hd"><h2>当前记忆账本为空</h2><span className="badge plain">真实空态</span></div>
                  <p className="af-note">请先在「写入」或「记忆库」产生真实记忆；本页不生成演示数据。</p>
                </section>
              ) : (
                <>
                  <section className="gains" data-testid="lifecycle-summary" aria-label="生命周期摘要">
                    <h2 className="lc-sr">生命周期摘要</h2>
                    <div className="gain">
                      <h3>活跃</h3>
                      <div className="big">{nf.format(activeN)}<span className="unit">条</span></div>
                      <div className="desc">热 {nf.format(hotN)} · 温 {nf.format(warmN)}</div>
                      <div className="src">{pct(activeN)} · 参与召回</div>
                    </div>
                    <div className="gain">
                      <h3>降温 / 休眠</h3>
                      <div className="big warn">{nf.format(coolingN)}<span className="unit">条</span></div>
                      <div className="desc">冷 {nf.format(coldN)} · 休眠 {nf.format(dormantTempN)}</div>
                      <div className="src">{pct(coolingN)} · 仍可读</div>
                    </div>
                    <div className="gain">
                      <h3>归档</h3>
                      <div className="big ink">{nf.format(archivedN)}<span className="unit">条</span></div>
                      <div className="desc">归档 {nf.format(archivedOnlyN)} · 已合并 {nf.format(deprecatedN)}</div>
                      <div className="src">{pct(archivedN)} · 只读</div>
                    </div>
                    <div className="gain">
                      <h3>待处理</h3>
                      <div className="big warn">{nf.format(pendingRecords.length)}<span className="unit">条</span></div>
                      <div className="desc">休眠 {nf.format(pendingDormantN)} · 锁定 {nf.format(pendingLockedN)}</div>
                      <div className="src">{pct(pendingRecords.length)} · 可批量处理</div>
                    </div>
                  </section>

                  <div className="dash-grid">
                    <section className="card">
                      <div className="card-hd"><h2>阶段分布</h2><span className="count">{nf.format(total)}</span><div className="right"><span className="badge plain">按状态</span></div></div>
                      <div className="stackbar" aria-hidden="true">
                        <i className="bar-active" style={{ width: pct(activeN) }} />
                        <i className="bar-cooling" style={{ width: pct(coolingN) }} />
                        <i className="bar-archived" style={{ width: pct(archivedOnlyN) }} />
                        <i className="bar-deprecated" style={{ width: pct(deprecatedN) }} />
                      </div>
                      {([
                        ['active', '活跃', activeN, pct(activeN), 'active'],
                        ['cooling', '降温 / 休眠', coolingN, pct(coolingN), 'cooling'],
                        ['archived', '归档', archivedOnlyN, pct(archivedOnlyN), 'archived'],
                        ['deprecated', '已合并', deprecatedN, pct(deprecatedN), 'deprecated'],
                      ] as const).map(([key, label, n, p, dot]) => (
                        <div className="stage-row" key={key}>
                          <span className={`sdot ${dot}`} /><span className="nm">{label}</span>
                          <span className="num">{nf.format(n)}</span><span className="pc">{p}</span>
                          <button type="button" className="link" onClick={() => resetFilter(key === 'deprecated' ? 'archived' : key)}>查看</button>
                        </div>
                      ))}
                    </section>

                    <section className="card" data-testid="lifecycle-pending">
                      <div className="card-hd"><h2>待处理</h2><span className="count">{nf.format(pendingRecords.length)}</span><div className="right"><span className="badge plain">休眠 + 锁定</span></div></div>
                      {pendingRecords.length === 0 ? <p className="af-note">当前没有待处理项。</p> : (
                        <div>
                          {pendingRecords.slice(0, 6).map((r) => (
                            <div className="pending-row" key={r.id}>
                              <span className={`pi${r.locked ? ' lock' : ''}`}>{r.locked ? '锁' : '休'}</span>
                              <div style={{ minWidth: 0 }}>
                                <div className="pid" title={r.content}>{r.id}</div>
                                <div className="pmeta">{r.locked ? '锁定，先解锁' : '休眠，可迁移'}</div>
                              </div>
                              <button type="button" className="link" onClick={() => { setSelectedId(r.id); setTab('memory'); }}>查看</button>
                            </div>
                          ))}
                        </div>
                      )}
                      <div className="pipe-foot">
                        <span className="badge warn">锁定需先解锁</span>
                        <div className="right"><button type="button" className="btn xs" onClick={() => resetFilter('pending')}>查看全部</button></div>
                      </div>
                    </section>
                  </div>

                  <div className="cols-2">
                    <section className="card">
                      <div className="card-hd"><h2>治理队列</h2><span className="badge warn">{gov.candidate === null ? '不可用' : `${gov.candidate} 候选`}</span><div className="right"><button type="button" className="btn xs" onClick={() => setTab('governance')}>进入</button></div></div>
                      <div className="mini-pipe">
                        <div className="mp"><label>候选</label><b>{gov.candidate ?? '不可用'}</b><small>本页</small></div>
                        <div className="mp"><label>已审批</label><b>{gov.approved}</b><small>本页</small></div>
                        <div className="mp"><label>生效</label><b>{gov.applied ?? '不可用'}</b><small>累计</small></div>
                        <div className="mp"><label>回滚</label><b>{gov.rolledBack ?? '不可用'}</b><small>累计</small></div>
                      </div>
                      <div className="hint" data-testid="gov-window-note">
                        口径：候选=本次只读演算的全量结果（含派生记录），审批/生效/回滚=窗口内的生命周期审计；切窗口只影响后三列。
                      </div>
                      <div className="pipe-foot"><span className={`badge ${gov.available ? 'ok' : 'warn'}`}>{gov.available ? '队列正常' : '队列不可用'}</span><span>{gov.pending === null ? '待重试未知' : `${gov.pending} 待重试`}</span></div>
                    </section>

                    <section className="card">
                      <div className="card-hd"><h2>衰减规则</h2><span className="badge plain">只读</span><div className="right"><button type="button" className="link" onClick={() => setTab('decay')}>查看</button></div></div>
                      <div className="kv-row"><span className="k">休眠阈值</span><span className="v">{N_DAYS} 天</span></div>
                      <div className="kv-row"><span className="k">归档阈值</span><span className="v">{M_DAYS} 天</span></div>
                      <div className="kv-row"><span className="k">新鲜度</span><span className="v">0.5^(年龄/半衰期)</span></div>
                      <div className="kv-row"><span className="k">下限</span><span className="v">0.05</span></div>
                    </section>
                  </div>
                </>
              )}
            </section>

            {/* ── 治理队列 ── */}
            <section className="panel show" hidden={tab !== 'governance'} data-testid="lifecycle-proposal">
              <LifecycleProposalPanel onStats={setGov} />
            </section>

            {/* ── 明细与调参 ── */}
            <section className="panel show" hidden={tab !== 'memory'} data-testid="lifecycle-memory-panel">
              <div className="filterbar">
                <div className="fchips">
                  {FILTERS.map((f) => {
                    const n = f.key === 'all' ? total
                      : f.key === 'active' ? activeN
                        : f.key === 'cooling' ? coolingN
                          : f.key === 'archived' ? archivedN
                            : pendingRecords.length;
                    return (
                      <button key={f.key} type="button" className={`fchip${filter === f.key ? ' active' : ''}`}
                        data-testid={`lifecycle-filter-${f.key}`} onClick={() => setFilter(f.key)}>
                        {f.label} <b>{nf.format(n)}</b>
                      </button>
                    );
                  })}
                </div>
                <div className="filter-right">
                  <input className="search" type="search" placeholder="搜 ID / 内容" data-testid="lifecycle-search"
                    value={search} onChange={(e) => setSearch(e.target.value)} />
                  <select className="pagesize" data-testid="filter-pagesize" aria-label="每页条数"
                    value={String(pageSize)} onChange={(e) => changePageSize(Number(e.target.value))}>
                    {LIFECYCLE_PAGE_SIZES.map((n) => <option key={n} value={n}>每页 {n}</option>)}
                  </select>
                </div>
              </div>

              <div className="mem-grid">
                <section className="card" data-testid="lifecycle-table-panel">
                  <div className="card-hd"><h2>记忆</h2><span className="count">{paged.items.length} / {nf.format(filtered.length)}</span><div className="right"><span className="badge plain">实时账本</span></div></div>
                  <div className="table-wrap">
                    <table className="mem-table" data-testid="lifecycle-table">
                      <thead>
                        <tr>
                          <th className="chk"><input className="checkall" type="checkbox" aria-label="全选本页" data-testid="check-all" checked={allChecked} onChange={(e) => toggleAllPage(e.target.checked)} /></th>
                          <th>记忆</th><th>状态</th><th>温度</th><th>重要度</th><th>访问 / 强化</th><th>年龄</th>
                        </tr>
                      </thead>
                      <tbody>
                        {paged.items.length === 0 ? (
                          <tr className="empty-row"><td colSpan={7}>当前筛选无匹配记忆</td></tr>
                        ) : paged.items.map((r) => (
                          <tr key={r.id} data-id={r.id} className={r.id === selectedId ? 'selected' : ''} data-testid={`lrow-${r.id}`} onClick={() => setSelectedId(r.id)}>
                            <td className="chk" onClick={(e) => e.stopPropagation()}>
                              <input type="checkbox" data-testid={`chk-${r.id}`} checked={checked.has(r.id)} onChange={() => toggle(r.id)} />
                            </td>
                            <td>
                              <div className="mem-cell">
                                <div className="mid"><span>{r.id}</span></div>
                                <div className="snippet" title={r.content}>{r.content}</div>
                              </div>
                            </td>
                            <td><span className={`badge st ${r.status}`}>{statusLabel(r.status)} <span className="mini">({r.status})</span></span></td>
                            <td><span className={`temp ${r.decay_class}`}>{tempLabel(r.decay_class)}</span></td>
                            <td className="imp">{presentText(r, 'importance') ? <>{r.importance.toFixed(2)}<span className="lvl">L{importanceLevel(r.importance)}</span></> : '未记录'}</td>
                            <td className="access">{accessText(r)}</td>
                            <td className="age">{r.ageDays} 天</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  <div className="batchbar" data-testid="lifecycle-batch">
                    <span>已选 <b data-testid="batch-selection">{checked.size}</b> 条</span>
                    <span className="sep" />
                    <label>目标
                      <select data-testid="batch-target" value={batchTarget} onChange={(e) => setBatchTarget(e.target.value as MemoryStatus)}>
                        {PERSISTED_STATUS_ORDER.map((s) => <option key={s} value={s}>{statusLabel(s)}</option>)}
                      </select>
                    </label>
                    <span className="badge plain">锁定跳过</span>
                    <div className="right">
                      <button type="button" className="btn primary xs" data-testid="batch-run" disabled={checked.size === 0} onClick={() => void handleBatch()}>
                        批量迁移
                      </button>
                      <button type="button" className="btn ghost xs" data-testid="clear-selection" onClick={() => setChecked(new Set())}>清空</button>
                    </div>
                  </div>

                  <div className="pager lc-pager" data-testid="pagination">
                    <span>{paged.items.length ? `${(paged.page - 1) * pageSize + 1}–${(paged.page - 1) * pageSize + paged.items.length}` : '0'} / {nf.format(filtered.length)}</span>
                    <div className="right">
                      <button type="button" className="pg" data-testid="pg-first" disabled={paged.page <= 1} onClick={() => setPage(1)} title="首页">⏮</button>
                      <button type="button" className="pg" data-testid="pg-prev" disabled={paged.page <= 1} onClick={() => setPage(paged.page - 1)} title="上一页">‹</button>
                      <span>第 <b>{paged.page}</b> / <b>{paged.totalPages}</b> 页</span>
                      <input type="number" min={1} max={paged.totalPages} data-testid="pg-goto-input" value={paged.page}
                        onChange={(e) => { const v = parseInt(e.target.value, 10); if (!isNaN(v) && v >= 1 && v <= paged.totalPages) setPage(v); }} />
                      <button type="button" className="pg" data-testid="pg-next" disabled={paged.page >= paged.totalPages} onClick={() => setPage(paged.page + 1)} title="下一页">›</button>
                      <button type="button" className="pg" data-testid="pg-last" disabled={paged.page >= paged.totalPages} onClick={() => setPage(paged.totalPages)} title="尾页">⏭</button>
                    </div>
                  </div>
                </section>

                <section className="card detail-card" data-testid="lifecycle-selected">
                  {selected ? (
                    <>
                      <LifecycleCard rec={selected} onMigrate={handleMigrate} receipt={receipts[selected.id]} />
                      <ParamPanel rec={selected} onParam={handleParam} />
                    </>
                  ) : (
                    <p className="af-note">点左侧记忆行选中后，可迁移、调参与查看回执。</p>
                  )}
                </section>
              </div>
            </section>

            {/* ── 衰减规则 ── */}
            <section className="panel show" hidden={tab !== 'decay'} data-testid="lifecycle-decay">
              <section className="card">
                <div className="card-hd"><h2>规则</h2><span className="badge plain">只读常量</span><div className="right"><span className="badge plain">锁定不迁移</span></div></div>
                <div className="rule-grid" data-testid="decay-thresholds">
                  <div className="rule"><label>休眠阈值</label><b>{N_DAYS}<span>天</span></b><small>触发</small></div>
                  <div className="rule"><label>归档阈值</label><b>{M_DAYS}<span>天</span></b><small>触发</small></div>
                  <div className="rule"><label>新鲜度</label><b className="word">指数</b><small>0.5^(年龄/半衰期)</small></div>
                  <div className="rule"><label>下限</label><b>0.05</b><small>保底</small></div>
                </div>
                <p className="decay-note" data-testid="decay-freshness-note">
                  新鲜度是给每条记忆打的「还新不新」的分（0.05～1）：每过一个半衰期就减半，
                  刚放久时掉得快、越往后掉得越慢，所以叫指数衰减。分数越低越先被建议降温、休眠、归档；
                  它只影响排序和去留建议，不会改动记忆内容，最低保底 0.05。
                </p>
              </section>

              <div className="cols-2">
                <section className="card">
                  <div className="card-hd"><h2>温度分布</h2><span className="count">{nf.format(total)}</span><div className="right"><span className="badge plain">账本</span></div></div>
                  <div className="stackbar" aria-hidden="true">
                    <i className="bar-active" style={{ width: pct(hotN) }} />
                    <i className="bar-cooling" style={{ width: pct(warmN) }} />
                    <i style={{ width: pct(coldN), background: 'var(--accent)' }} />
                    <i style={{ width: pct(archivedOnlyN), background: '#7d8d9e' }} />
                    <i style={{ width: pct(dormantTempN), background: 'var(--violet)' }} />
                  </div>
                  {([
                    ['hot', '热', hotN], ['warm', '温', warmN], ['cold', '冷', coldN],
                    ['archived', '归档', archivedOnlyN], ['dormant', '休眠', dormantTempN],
                  ] as const).map(([key, label, n]) => (
                    <div className="temp-row" key={key}>
                      <span className={`tdot ${key}`} /><span className="tn">{label}</span>
                      <span className="tv">{nf.format(n)}</span><span className="tp">{pct(n)}</span>
                      <span className="tb"><i style={{ width: pct(n) }} /></span>
                    </div>
                  ))}
                </section>

                <section className="card">
                  <div className="card-hd"><h2>口径</h2><span className="badge plain">只读</span></div>
                  <div className="kv-row"><span className="k">温度</span><span className="v">5 档</span></div>
                  <div className="kv-row"><span className="k">状态</span><span className="v">4 态 + 已合并</span></div>
                  <div className="kv-row"><span className="k">锁定</span><span className="v">不迁移</span></div>
                  <div className="kv-row"><span className="k">范围</span><span className="v">当前账本</span></div>
                  <div className="pipe-foot"><span className="badge plain">新鲜度下限 0.05</span><span className="badge plain">无写入</span></div>
                </section>
              </div>

              <section className="card">
                <div className="card-hd"><h2>衰减预览</h2><span className="count">{paged.items.length} / {nf.format(filtered.length)}</span><div className="right"><span className="badge plain">当前页</span></div></div>
                <div className="table-wrap">
                  <table className="preview-table" data-testid="decay-table">
                    <thead><tr><th>记忆</th><th>温度</th><th>状态</th><th>年龄</th><th>半衰期</th><th>新鲜度</th></tr></thead>
                    <tbody>
                      {paged.items.length === 0 ? <tr className="empty-row"><td colSpan={6}>当前筛选无匹配记忆</td></tr> : paged.items.map((r) => {
                        const hasHalf = presentText(r, 'half_life_days');
                        return (
                          <tr key={r.id} data-testid={`decay-row-${r.id}`}>
                            <td className="mono" title={r.content}>{r.id}</td>
                            <td><span className={`temp ${r.decay_class}`}>{tempLabel(r.decay_class)}</span></td>
                            <td><span className={`badge st ${r.status}`}>{statusLabel(r.status)}</span></td>
                            <td>{r.ageDays} 天</td>
                            <td>{hasHalf ? `${r.half_life_days} 天` : '未记录'}</td>
                            <td>{freshnessPreview(r.ageDays, r.half_life_days).toFixed(2)}{hasHalf ? '' : '*'}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <div className="table-foot"><span className="badge plain">0.5^(年龄/半衰期)</span><span className="badge plain">下限 0.05</span><span>* 半衰期为类别默认</span></div>
              </section>
            </section>
          </>
        )}

        {toast.node}
      </div>
    </div>
  );
}

function presentText(rec: LifecycleRecord, key: 'half_life_days' | 'confidence' | 'importance' | 'access_count' | 'reinforce_count'): boolean {
  return rec.present?.[key] ?? true;
}

function accessText(r: LifecycleRecord): string {
  const a = presentText(r, 'access_count') ? String(r.access_count) : '未记录';
  const b = presentText(r, 'reinforce_count') ? String(r.reinforce_count) : '未记录';
  return `${a} / ${b}`;
}
