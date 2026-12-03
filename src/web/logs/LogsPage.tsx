// 日志记录页（REQ-011 / P15）· 定稿版式：级别过滤 + 异常聚合 6 类 + L0 授权跳转 + 行内详情
// 审计动作流来自内核 InMemoryStorage（append-only）；程序日志段取真实 log:tail（ProgramLogPanel）。
// L0 走连续会话（§4.4.3）：管理员=管理密码；被授权账号=grant_id + 一次性密码；5 分钟无操作自动锁定。
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { L0State, LogEntry, LogFilter } from './types.ts';
import { ensureRequestId, filterLogs, l0Precheck, l0Record, L0_MIN_LEN } from './logic.ts';
import { coreL0Browse, coreLoadLogs } from './coreLogs.ts';
import { useL0Session } from '../shared/useL0Session.ts';
import { useSessionContext } from '../shared/session.ts';
import { DEFAULT_PAGE_SIZE, paginate } from '../shared/paginate.ts';
import { PageNav } from '../shared/PageNav.tsx';
import { Icon } from '../shell/Icons.tsx';
import { LogFilterBar } from './LogFilterBar.tsx';
import { AuditModal, ErrorAggr, L0AuthCard, LogTable } from './LogCards.tsx';
import { ProgramLogPanel } from '../Home/ProgramLogPanel.tsx';
import { useToast } from './useToast.tsx';
import { kernelErrorText } from '../shared/kernelLoad.tsx';
import { useHostTheme } from '../shared/hostTheme.ts';
import '../shared/cxPage.css';
import './extras.css';

export function LogsPage() {
  useHostTheme();
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [l0Sample, setL0Sample] = useState<string | undefined>(undefined);
  const [filter, setFilter] = useState<LogFilter>({ level: 'all', form: 'all', actions: [], window: '24h', keyword: '', onlyAbnormal: false });
  const [auditRid, setAuditRid] = useState<string | null>(null);
  const { role } = useSessionContext();
  const [l0, setL0] = useState<L0State>({ role: null, unlocked: false, failCount: 0, lockedUntil: null });
  const [l0Msg, setL0Msg] = useState<string | null>(null);
  const [grantId, setGrantId] = useState('');
  const [requestMsg, setRequestMsg] = useState<string | null>(null);
  const [pager, setPager] = useState({ page: 1, pageSize: DEFAULT_PAGE_SIZE });
  const [tab, setTab] = useState(0);
  const { node: toast, show } = useToast();

  const reload = useCallback(() => {
    return coreLoadLogs().then(
      (l) => { setLogs(l); setLoadErr(null); },
      (e: unknown) => { setLoadErr(kernelErrorText(e)); },
    );
  }, []);

  // 数据源 = 内核审计账本（挂载拉取；L0 解锁后刷新可见新增 l0_view）
  useEffect(() => { void reload(); }, [reload]);

  const onExpired = useCallback((reason: string) => {
    setL0((s) => ({ ...s, unlocked: false }));
    setL0Sample(undefined);
    setL0Msg(reason === 'idle_5min'
      ? 'L0 已因 5 分钟无操作自动锁定：如需再次查阅请重新解锁（成员需重新申请）'
      : 'L0 会话已被主进程回收（重启/锁屏/休眠或空闲到期），请重新解锁');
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
      setL0Msg(`L0 密码至少 ${L0_MIN_LEN} 位`);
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
      setL0Msg('已解锁但读取 L0 失败（会话可能已过期），请重新解锁');
      return;
    }
    const r = l0Record(l0State, true);
    setL0(r.state);
    if (b.status === 'empty') {
      setL0Sample(undefined);
      setL0Msg('已解锁：当前 L0 层无加密记忆');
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
    setL0Msg('L0 已锁定：wrapped DEK 已删除，再次查阅需重新解锁（成员需重新申请）');
    void reload();
  };

  const handleRequest = async (projectIds: string, reason: string) => {
    const ids = projectIds.split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean);
    if (ids.length === 0) {
      setRequestMsg('请填写项目 ID（逗号分隔）');
      return;
    }
    const r = await l0Session.requestAccess(ids, reason.trim() || undefined);
    setRequestMsg(r.ok
      ? `已提交申请 ${r.request_id}：等待管理员在「账号与安全」页批准并发放一次性授权密码`
      : `申请失败：${r.error}`);
  };

  const errorCount = fixed.filter((l) => l.level === 'error').length;
  const times = fixed.map((l) => l.ts).filter(Boolean).sort();
  const span = times.length ? `${times[0].slice(5, 10)} → ${times[times.length - 1].slice(5, 10)}` : '无记录';

return (
    <div className="p0-page" data-testid="logs-page">
      <div className="cx-page">
        <header className="cx-head">
          <div className="cx-head-main">
            <div className="cx-title"><h1>日志记录</h1></div>
            <div className="cx-sub">审计动作流 · 程序日志 · error 恒置顶</div>
          </div>
          <div className="cx-actions">
            <button type="button" className="cx-btn" onClick={() => void reload()}>刷新</button>
            <button type="button" className="cx-btn primary" data-testid="logs-jump-l0" onClick={jumpToL0}>L0 授权</button>
          </div>
        </header>

        <div className="cx-kpis">
          <div className="cx-kpi">
            <div className="k">账本事件</div>
            <div className="v">{loadErr ? '未取数' : logs.length}{!loadErr && <em> 条</em>}</div>
            <div className={loadErr ? 'd err' : 'd'}>{loadErr ? '读取失败，见下方原因' : '内核审计动作流'}</div>
          </div>
          <div className="cx-kpi">
            <div className="k">错误</div>
            <div className={`v${errorCount ? ' err' : ''}`}>{errorCount}<em> 条</em></div>
            <div className="d">不受时间窗过滤</div>
          </div>
          <div className="cx-kpi">
            <div className="k">缺请求 ID</div>
            <div className={`v${missing ? ' warn' : ''}`}>{missing}<em> 条</em></div>
            <div className={missing ? 'd warn' : 'd ok'}>{missing ? '行内标「缺链」' : '全部可回查'}</div>
          </div>
          <div className="cx-kpi">
            <div className="k">时间跨度</div>
            <div className="v sm">{span}</div>
            <div className="d">当前账本最早 → 最新</div>
          </div>
        </div>

        {loadErr && (
          <div className="p0-banner err" data-testid="logs-load-error">
            <Icon name="warn" size={13} /> 读取审计动作流失败：{loadErr}——这是「加载失败」，不是「没有日志」。
            <button type="button" className="p0-btn" onClick={() => void reload()}>重试</button>
          </div>
        )}
        {missing > 0 && (
          <div className="p0-banner warn" data-testid="missing-warn">
            <Icon name="warn" size={13} /> {missing} 条日志缺少 request_id，已标 n/a——动作没记审计是严重 bug。
          </div>
        )}

        <nav className="cx-tabs" role="tablist" aria-label="日志分组">
          {[
            ['日志流', shown.length],
            ['异常', errorCount],
            ['程序日志', null],
            ['L0 查阅', null],
          ].map(([label, count], i) => (
            <button
              key={label as string} type="button" role="tab" aria-selected={tab === i}
              className={`cx-tab${tab === i ? ' active' : ''}`} data-testid={`logs-tab-${i}`}
              onClick={() => setTab(i)}
            >
              {label as string}
              {typeof count === 'number' ? <span className="n">{count}</span> : null}
              {i === 3 ? <span className="lock">{l0State.unlocked ? '已解锁' : '锁定'}</span> : null}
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
                setFilter({ level: 'all', form: 'all', actions: [], window: '24h', keyword: '', onlyAbnormal: false });
                setPager({ page: 1, pageSize: pager.pageSize });
              }}
              count={shown.length}
            />
            <LogTable
              logs={paged.items}
              indexOffset={(paged.page - 1) * paged.pageSize}
              onAudit={(rid) => setAuditRid(rid)}
            />
            <PageNav
              paged={paged}
              onPage={(page) => setPager((p) => ({ ...p, page }))}
              onPageSize={(pageSize) => setPager({ page: 1, pageSize })}
              note={`每页 ${paged.pageSize} 条 · 命中 ${shown.length} 条`}
            />
          </div>

          <div hidden={tab !== 1} data-testid="logs-pane-abnormal" className="cx-stack">
            <ErrorAggr logs={shown} />
            <div className="cx-toolbar" style={{ justifyContent: 'flex-end' }}>
              <button
                type="button" className="cx-btn"
                onClick={() => { setFilter((f) => ({ ...f, onlyAbnormal: true })); setTab(0); setPager((p) => ({ ...p, page: 1 })); }}
              >只看异常流</button>
            </div>
          </div>

          <div hidden={tab !== 2} data-testid="logs-pane-program" className="logs-program">
            <ProgramLogPanel />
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
            />
          </div>
        </div>

        <div className="cx-foot">
          <span className="cx-note">软件日志保留 30 天；审计只追加，本页无普通删除按钮。</span>
          <span className="cx-note small">删除 / 归档需 Admin + 二次确认 + 写 audit_delete</span>
        </div>

        {auditRid && <AuditModal requestId={auditRid} onClose={() => setAuditRid(null)} />}
        {toast}
      </div>
    </div>
  );
}