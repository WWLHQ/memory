// 日志记录页（REQ-011 / P15）· 设计稿版式：页头元信息 + 四页签 + 事件流/异常/L0。
// 审计动作流来自内核 append-only 账本；程序日志取真实 log:tail；L0 走连续会话（5 分钟空闲上锁）。
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { L0State, LogEntry, LogFilter } from './types.ts';
import { ensureRequestId, filterLogs, l0Precheck, l0Record, L0_MIN_LEN } from './logic.ts';
import { coreL0Browse, coreLoadLogs } from './coreLogs.ts';
import { useL0Session } from '../shared/useL0Session.ts';
import { useSessionContext } from '../shared/session.ts';
import { DEFAULT_PAGE_SIZE, paginate } from '../shared/paginate.ts';
import { PageNav } from '../shared/PageNav.tsx';
import { LogFilterBar } from './LogFilterBar.tsx';
import { AuditModal, ErrorAggr, L0AuthCard, LogTable } from './LogCards.tsx';
import { ProgramLogPanel } from '../Home/ProgramLogPanel.tsx';
import { useToast } from './useToast.tsx';
import { kernelErrorText } from '../shared/kernelLoad.tsx';
import { formatLogClock, formatLogDate } from '../Home/programLog.ts';
import { useHostTheme } from '../shared/hostTheme.ts';
import '../shared/cxPage.css';
import './extras.css';

const EMPTY_FILTER: LogFilter = { level: 'all', form: 'all', actions: [], window: '24h', keyword: '', onlyAbnormal: false };

export function LogsPage() {
  useHostTheme();
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [l0Sample, setL0Sample] = useState<string | undefined>(undefined);
  const [filter, setFilter] = useState<LogFilter>(EMPTY_FILTER);
  const [auditRid, setAuditRid] = useState<string | null>(null);
  const { role } = useSessionContext();
  const [l0, setL0] = useState<L0State>({ role: null, unlocked: false, failCount: 0, lockedUntil: null });
  const [l0Msg, setL0Msg] = useState<string | null>(null);
  const [grantId, setGrantId] = useState('');
  const [requestMsg, setRequestMsg] = useState<string | null>(null);
  const [pager, setPager] = useState({ page: 1, pageSize: DEFAULT_PAGE_SIZE });
  const [tab, setTab] = useState(0);
  const [programStats, setProgramStats] = useState({ count: 0, errors: 0 });
  const { node: toast, show } = useToast();

  const reload = useCallback(() => {
    return coreLoadLogs().then(
      (l) => { setLogs(l); setLoadErr(null); },
      (e: unknown) => { setLoadErr(kernelErrorText(e)); },
    ).finally(() => setLoaded(true));
  }, []);

  // 数据源 = 内核审计账本（挂载拉取；L0 解锁后刷新可见新增 l0_view）
  useEffect(() => { void reload(); }, [reload]);

  const onExpired = useCallback((reason: string) => {
    setL0((s) => ({ ...s, unlocked: false }));
    setL0Sample(undefined);
    setL0Msg(reason === 'idle_5min' ? '空闲 5 分钟，已自动锁定' : '会话已回收，请重新解锁');
    void reload();
  }, [reload]);
  const l0Session = useL0Session({ onExpired });

  const { fixed, missing } = useMemo(() => ensureRequestId(logs), [logs]);
  const now = Date.now();
  const shown = useMemo(() => filterLogs(fixed, filter, now), [fixed, filter, now]);
  const paged = useMemo(() => paginate(shown, pager), [shown, pager]);

  const l0State: L0State = { ...l0, role, unlocked: !!l0Session.session };

  const jumpToL0 = () => {
    setTab(3);
    setTimeout(() => {
      const card = document.querySelector('[data-testid="l0-card"]') as HTMLElement | null;
      card?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      const input = card?.querySelector('[data-testid="l0-pwd"], [data-testid="l0-grant-id"]') as HTMLInputElement | null;
      input?.focus();
    }, 60);
  };

  const handleAuth = async (pwd: string, grant?: string) => {
    const pre = l0Precheck(l0State, Date.now(), role === 'member' ? grant : undefined);
    if (pre.blocked) {
      setL0Msg(pre.message);
      return;
    }
    if (pwd.length < L0_MIN_LEN) {
      setL0Msg(`密码至少 ${L0_MIN_LEN} 位`);
      return;
    }
    const u = await l0Session.unlock(pwd, role === 'member' ? grant : undefined);
    if (!u.ok) {
      const r = l0Record(l0State, false);
      setL0(r.state);
      setL0Msg(`${u.error}（已记审计）`);
      return;
    }
    const b = await coreL0Browse(u.session.l0_session_id);
    if (!b) {
      void l0Session.lock();
      setL0Msg('已解锁，但读取 L0 失败，请重试');
      return;
    }
    const r = l0Record(l0State, true);
    setL0(r.state);
    if (b.status === 'empty') {
      setL0Sample(undefined);
      setL0Msg('已解锁：L0 层为空');
    } else {
      setL0Sample(b.sample);
      setL0Msg(`${r.message} · 空闲 5 分钟自动锁定`);
      show('查阅已记审计');
    }
    void reload(); // 日志流实时可见新增 l0_view
  };

  const handleLock = async () => {
    await l0Session.lock();
    setL0((s) => ({ ...s, unlocked: false }));
    setL0Sample(undefined);
    setL0Msg('已锁定，再次查阅需重新解锁');
    void reload();
  };

  const handleRequest = async (projectIds: string, reason: string) => {
    const ids = projectIds.split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean);
    if (ids.length === 0) {
      setRequestMsg('请填写项目 ID');
      return;
    }
    const r = await l0Session.requestAccess(ids, reason.trim() || undefined);
    setRequestMsg(r.ok ? `已提交 · ${r.request_id}` : `申请失败：${r.error}`);
  };

  const errorCount = fixed.filter((l) => l.level === 'error').length;
  const shownErrors = shown.filter((l) => l.level === 'error').length;
  const sortedTimes = fixed.map((l) => l.ts).filter(Boolean).sort();
  const first = sortedTimes[0] ?? null;
  const last = sortedTimes[sortedTimes.length - 1] ?? null;
  const range = first && last
    ? `${formatLogDate(first) === formatLogDate(last) ? '' : `${formatLogDate(first).slice(5)} `}${formatLogClock(first).slice(0, 5)} → ${formatLogClock(last).slice(0, 5)}`
    : '未记录';
  const lastL0View = fixed
    .filter((l) => l.action === 'l0_view')
    .map((l) => l.ts)
    .sort()
    .at(-1) ?? null;

  const emptyKind = loadErr ? 'error' : !loaded ? 'loading' : logs.length === 0 ? 'ledger' : 'filter';

  return (
    <div className="p0-page" data-testid="logs-page">
      <div className="cx-page">
        <header className="cx-head logs-head">
          <div className="cx-head-main">
            <div className="cx-title"><h1>日志记录</h1></div>
            <div className="cx-sub logs-meta" data-testid="logs-meta">
              <span className="cx-badge ok" title="append-only"><span className="led" />审计只追加</span>
              {loadErr && <span className="cx-badge err">读取失败</span>}
              {!loaded && !loadErr && <span className="cx-badge">读取中</span>}
              <span>账本 <b>{logs.length}</b> 条</span>
              <span className="sep" />
              <span>错误 <b className={errorCount ? 'num-err' : ''}>{errorCount}</b></span>
              <span className="sep" />
              <span>缺链 <b className={missing ? 'num-warn' : ''}>{missing}</b></span>
              <span className="sep" />
              <span className="mono">{range}</span>
            </div>
          </div>
          <div className="cx-actions">
            <button type="button" className="cx-btn" onClick={() => void reload()}>刷新</button>
            <button type="button" className="cx-btn primary" data-testid="logs-jump-l0" onClick={jumpToL0}>L0 授权</button>
          </div>
        </header>

        <nav className="cx-tabs" role="tablist" aria-label="日志分组">
          {[
            ['日志流', shown.length, ''],
            ['异常', errorCount, errorCount ? 'bad' : ''],
            ['程序日志', programStats.errors || null, programStats.errors ? 'bad' : ''],
            ['L0 查阅', l0State.unlocked ? '已解锁' : '锁定', l0State.unlocked ? 'ok' : ''],
          ].map(([label, count, tone], i) => (
            <button
              key={label as string} type="button" role="tab" aria-selected={tab === i}
              className={`cx-tab${tab === i ? ' active' : ''}`} data-testid={`logs-tab-${i}`}
              onClick={() => setTab(i)}
            >
              {label as string}
              {typeof count === 'number' ? <span className={`n ${tone}`}>{count}</span> : null}
              {i === 3 ? <span className={`lock ${tone}`}>{count as string}</span> : null}
            </button>
          ))}
        </nav>

        <div className="cx-body">
          <div hidden={tab !== 0} data-testid="logs-pane-stream" className="cx-stack">
            <LogFilterBar
              filter={filter}
              onChange={(f) => {
                setFilter(f);
                setPager((p) => (p.page === 1 ? p : { ...p, page: 1 }));
              }}
              onReset={() => {
                setFilter(EMPTY_FILTER);
                setPager({ page: 1, pageSize: pager.pageSize });
              }}
              count={shown.length}
            />
            {missing > 0 && (
              <div className="logs-missing" data-testid="missing-warn">
                <span className="ic">!</span>
                {missing} 条日志缺少 request_id · 行内标「缺链」
              </div>
            )}
            <LogTable
              logs={paged.items}
              indexOffset={(paged.page - 1) * paged.pageSize}
              onAudit={(rid) => setAuditRid(rid)}
              total={paged.total}
              rangeStart={paged.total ? (paged.page - 1) * paged.pageSize + 1 : 0}
              rangeEnd={paged.total ? (paged.page - 1) * paged.pageSize + paged.items.length : 0}
              errorTotal={shownErrors}
              normalTotal={shown.length - shownErrors}
              emptyKind={emptyKind}
              errorText={loadErr ?? undefined}
              onRetry={() => void reload()}
              footer={(
                <PageNav
                  paged={paged}
                  onPage={(page) => setPager((p) => ({ ...p, page }))}
                  onPageSize={(pageSize) => setPager({ page: 1, pageSize })}
                  note={`每页 ${paged.pageSize} 条 · 命中 ${shown.length} 条`}
                />
              )}
            />
            <div className="logs-retention" data-testid="retention-note">
              审计账本只追加 · 不提供删除入口
            </div>
          </div>

          <div hidden={tab !== 1} data-testid="logs-pane-abnormal">
            <ErrorAggr
              logs={shown}
              onViewStream={() => {
                setFilter((f) => ({ ...f, onlyAbnormal: true }));
                setTab(0);
                setPager((p) => ({ ...p, page: 1 }));
              }}
            />
          </div>

          <div hidden={tab !== 2} data-testid="logs-pane-program" className="logs-program">
            <ProgramLogPanel onStats={setProgramStats} />
          </div>

          <div hidden={tab !== 3} data-testid="logs-pane-l0">
            <L0AuthCard
              role={role}
              unlocked={l0State.unlocked}
              message={l0Msg}
              sample={l0Sample}
              remainingMs={l0Session.remainingMs}
              lockedUntil={l0.lockedUntil}
              busy={l0Session.busy}
              grantId={grantId}
              onGrantIdChange={setGrantId}
              onAuth={(pwd, grant) => void handleAuth(pwd, grant)}
              onLock={() => void handleLock()}
              requestMsg={requestMsg}
              onRequest={(p, r) => void handleRequest(p, r)}
              lastViewedAt={lastL0View}
            />
          </div>
        </div>

        {auditRid && <AuditModal requestId={auditRid} onClose={() => setAuditRid(null)} />}
        {toast}
      </div>
    </div>
  );
}
