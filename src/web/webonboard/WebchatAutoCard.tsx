// AI 助手接入页 ·「会话自动采集」卡（2026-11-19 自参数页迁入；页面 2026-12-13 更名）
//
// 为什么必须有这张卡：插件降级为手动入口后，这里是**唯一**的自动采集开关；
// 没有它就只能改配置文件，等于没交付。
//
// 三条纪律：
//   ① 「需要重新登录」必须显眼——登录失效后整条链路静默停摆，藏起来就是假装全自动；
//   ② 本轮结果按站点列「发现 / 本轮跳过 / 新导出文件 / 抽取失败」，没有分母就永远答不了「是不是漏了」；
//   ③ 立即采一轮会跑几十秒，按钮期间必须禁用并显示「正在采集」，不能让人重复点。
import { useCallback, useEffect, useRef, useState } from 'react';
import { hostCall } from '../../desktop/hostBridge.ts';
import {
  ACTIVITY_VERB, AUTO_STATUS_LABEL, activityText, failureAdvice, repairRecordText,
  webchatAutoAvailable, webchatAutoRepairIssues, webchatAutoLogin, webchatAutoRun, webchatAutoSet,
  webchatAutoState, webchatAutoSweep, webchatExportDir, webchatExportOpen, webchatExportSet,
  type AutoActivityView, type AutoStateView, type AutoSiteResult, type AutoFailureBrief,
  type AutoCustomSite,
} from './webchatAuto.ts';

/** 新增站点表单的空白值（提到组件外：避免每次渲染新建对象导致输入框被重置） */
const EMPTY_DRAFT = { label: '', entryUrl: '', sidebarSelector: '', userSelector: '', assistantSelector: '' };
import '../params/recallHard.css';

const INTERVALS = [15, 30, 60, 120];
const PER_ROUNDS = [3, 5, 10, 20, 50];
const errText = (e: unknown): string => String((e as Error)?.message ?? e);

/**
 * 上次采集报 need_relogin、但用户在该轮之后又点过「重新登录」的站点，视为已处理：
 * 旧快照不再计入「需处理」。不伪造采集成功——下一轮结果会覆盖，期间提示「待下轮确认」。
 */
export function pendingRelogin(state: AutoStateView | null): AutoSiteResult[] {
  const roundAt = state?.lastRound?.at ?? 0;
  const relogins = state?.relogins ?? {};
  return (state?.lastRound?.results ?? []).filter(
    (r) => r.status === 'need_relogin' && !(relogins[r.site] && relogins[r.site] > roundAt),
  );
}

/** 页面摘要条只读这些真值（全部来自主进程回执；缺值 = null，不用 0 冒充） */
export interface WebchatAutoSummary {
  available: boolean;
  enabled: boolean;
  intervalMinutes: number | null;
  perRound: number | null;
  sites: number;
  lastAt: number | null;
  exported: number;
  skipped: number;
  missing: number;
  needRelogin: number;
  /** 需重新登录的站点名（页面 KPI 说明用，避免拿 failures 冒充） */
  needReloginLabels: string[];
  failed: number;
  /** 失败站点的逐条真值：站点名 + 状态 + 主进程原因 + 中文处理建议 */
  failures: AutoFailureBrief[];
  dir: string | null;
  dirError: string | null;
  error: string | null;
  running: boolean;
  /** 正在跑什么（采集/补齐历史/修复异常/登录后补采）；没有任务为空。页面徽标读它，不再一律写「正在采集」 */
  task?: string | null;
}

/** 时间统一走这里；没有值就写人话（不许用破折号冒充读数，见 tools/check-no-demo.mjs · P02） */
function fmtTime(ts: number | null, empty: string): string {
  if (!ts) return empty;
  const d = new Date(ts);
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function WebchatAutoCard({ onSummary, pane = 'all' }: {
  onSummary?: (s: WebchatAutoSummary) => void;
  pane?: 'auto' | 'sites' | 'import' | 'all';
} = {}) {
  const [state, setState] = useState<AutoStateView | null>(null);
  const [err, setErr] = useState<string | null>(null);
  /** 「上一轮还在跑，本次动作没执行」——必须显式提示，不能静默当成功 */
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [running, setRunning] = useState(false);
  /** 新增自定义站点的表单草稿；customErr 只显示新增/删除的失败原因，不污染整页错误条 */
  const [draft, setDraft] = useState(EMPTY_DRAFT);
  const [customErr, setCustomErr] = useState<string | null>(null);
  const [siteFilter, setSiteFilter] = useState<'all' | 'builtin' | 'custom'>('all');
  const [dir, setDir] = useState<string | null>(null);
  const [dirErr, setDirErr] = useState<string | null>(null);
  const [dirBusy, setDirBusy] = useState(false);
  /** 每站累计已导出数（来自 chatExports:sites 真账本，不是本轮 exported）；读不到 = 空表不编造 */
  const [exportCounts, setExportCounts] = useState<Record<string, number>>({});
  const available = webchatAutoAvailable();

  const load = useCallback(async () => {
    if (!available) return;
    const r = await webchatAutoState();
    if (r.state) setState(r.state);
    if (!r.ok) setErr(r.error);
  }, [available]);

  /** 导出目录只从主进程读，渲染层不硬编码；读失败如实显示，不伪造路径 */
  const loadDir = useCallback(async () => {
    if (!available) return;
    try {
      const r = await webchatExportDir();
      // 目录不存在时主进程仍回 dir（ok=false）：此时更要显示路径，让用户能「更改路径」救回来
      if (r.dir) { setDir(r.dir); setDirErr(r.ok ? null : (r.error ?? '目录不存在')); }
      else setDirErr(r.error ?? '读取导出目录失败');
    } catch (e) { setDirErr(errText(e)); }
  }, [available]);

  /** 累计已导出：读导出目录各站点 md 文件数（唯一账本），与本轮 exported 分开显示 */
  const loadExports = useCallback(async () => {
    if (!available) return;
    try {
      const res = await hostCall<{ ok: boolean; sites?: Array<{ site: string; count: number }> }>('chatExports:sites', []);
      const counts: Record<string, number> = {};
      for (const s of Array.isArray(res?.sites) ? res.sites : []) counts[s.site] = s.count;
      setExportCounts(counts);
    } catch { setExportCounts({}); }
  }, [available]);

  useEffect(() => { void load(); void loadDir(); void loadExports(); }, [load, loadDir, loadExports]);

  // 常驻轻量轮询：主进程的任务是在后台跑的，卡片不轮询就永远拿旧快照——
  // 旧实现只在修复期间轮询，于是后台采集时卡片还写「空闲」、按钮还能点，
  // 点下去被主进程按 running 拒绝，用户看到的就是「点完一秒就停、没进度」（2026-11-29 实事故）。
  // 2026-12-06 卡顿收紧：任务进行中保持 2s；空闲降到 12s（原来空闲也 2s，每次都读目录+两路 IPC），
  // 且页面不可见时整拍跳过。轮询间隔见下方 taskLive 之后的 effect。
  // epoch 守卫：任何动作回执落地时 +1；在途轮询若发现 epoch 变了就丢弃结果，
  // 保证回执的新快照不会被更旧的轮询回包盖回去（替代原来的 clearingRef 刀口）。
  const epochRef = useRef(0);
  const pollOnce = useCallback(async () => {
    const epoch = epochRef.current;
    const r = await webchatAutoState();
    if (epoch !== epochRef.current) return; // 期间有动作回执落地：丢弃旧快照
    if (r.state) setState(r.state);
  }, []);

  // 秒表：任务进行中每秒刷新一次「已 x 秒」，不依赖轮询粒度
  const [nowTick, setNowTick] = useState(() => Date.now());
  const taskLive = running || clearing || Boolean(state?.activity);

  useEffect(() => {
    if (!available) return;
    let timer = 0;
    const period = taskLive ? 2_000 : 12_000;
    const tick = () => {
      if (!document.hidden) { void pollOnce(); void loadExports(); }
      timer = window.setTimeout(tick, period);
    };
    timer = window.setTimeout(tick, period);
    return () => window.clearTimeout(timer);
  }, [available, loadExports, pollOnce, taskLive]);

  useEffect(() => {
    if (!taskLive) return;
    const t = window.setInterval(() => setNowTick(Date.now()), 1_000);
    return () => window.clearInterval(t);
  }, [taskLive]);

  // 任务一开始就立刻读一次：修复常常 1 秒就结束，等 2s 后的下一拍就什么都看不见
  useEffect(() => { if (taskLive) void pollOnce(); }, [taskLive, pollOnce]);

  // 摘要上报：只报真实状态（主进程没返回的字段为 null / 0，父页面按诚实空态展示）
  useEffect(() => {
    const results = state?.lastRound?.results ?? [];
    const outstanding = pendingRelogin(state);
    const failures: AutoFailureBrief[] = results
      .filter((r) => r.status === 'error' || r.status === 'dom_changed')
      .map((r) => {
        const reason = r.reason ?? '主进程未给出原因';
        return {
          site: r.site,
          label: state?.sites?.find((s) => s.key === r.site)?.label ?? r.site,
          status: r.status,
          reason,
          advice: failureAdvice(r.status, reason),
        };
      });
    onSummary?.({
      available,
      enabled: state?.config?.enabled ?? false,
      intervalMinutes: state?.config?.intervalMinutes ?? null,
      perRound: state?.config?.perRound ?? null,
      sites: state?.sites?.length ?? 0,
      lastAt: state?.lastRound?.at ?? null,
      exported: results.reduce((n, r) => n + r.exported, 0),
      skipped: results.reduce((n, r) => n + (r.skipped ?? 0), 0),
      missing: results.reduce((n, r) => n + (r.missing ?? 0), 0),
      needRelogin: outstanding.length,
      needReloginLabels: outstanding.map((r) => state?.sites?.find((s) => s.key === r.site)?.label ?? r.site),
      failed: failures.length,
      failures,
      dir,
      dirError: dirErr,
      error: err,
      running: running || state?.running === true,
      // 徽标文案跟着真任务走：修复时说「修复异常中」，不说「正在采集」
      task: state?.activity
        ? `${ACTIVITY_VERB[state.activity.kind]}中`
        : (running || state?.running === true) ? '进行中' : null,
    });
  }, [onSummary, state, dir, dirErr, err, running, available]);

  const apply = async (patch: {
    enabled?: boolean; intervalMinutes?: number; perRound?: number;
    sites?: string[]; customSites?: AutoCustomSite[];
  }) => {
    if (busy) return;
    setBusy(true); setErr(null); setCustomErr(null);
    try {
      const r = await webchatAutoSet(patch);
      if (r.state) setState(r.state);
      if (!r.ok) (patch.customSites ? setCustomErr : setErr)(r.error ?? '保存失败');
    } catch (e) { (patch.customSites ? setCustomErr : setErr)(errText(e)); } finally { setBusy(false); }
  };

  /**
   * 新增自定义站点：名称 + 入口地址是硬门槛，选择器可后补。
   * 校验真源在主进程（normalizeCustomSite）；这里只拦明显不合法的空值，
   * 错误文案仍以主进程回执为准。加完直接勾选上——用户加它就是为了采它。
   */
  const addCustomSite = async () => {
    if (busy) return;
    const label = draft.label.trim();
    const entryUrl = draft.entryUrl.trim();
    if (!label) { setCustomErr('请填站点名称'); return; }
    if (!/^https?:\/\//i.test(entryUrl)) { setCustomErr('入口地址要写成完整网址（https://…）'); return; }
    const prev = st?.config.customSites ?? [];
    if (prev.some((c) => c.entryUrl === entryUrl)) { setCustomErr('这个入口地址已经加过了'); return; }
    setBusy(true); setCustomErr(null);
    try {
      const r1 = await webchatAutoSet({
        customSites: [...prev, {
          key: '', label, entryUrl, hosts: [],
          sidebarSelector: draft.sidebarSelector.trim() || undefined,
          userSelector: draft.userSelector.trim() || undefined,
          assistantSelector: draft.assistantSelector.trim() || undefined,
        }],
      });
      if (!r1.ok || !r1.state) { setCustomErr(r1.error ?? '添加失败'); return; }
      const added = (r1.state.config.customSites ?? []).filter((c) => !prev.some((p) => p.key === c.key));
      let next = r1.state;
      if (added.length) {
        const r2 = await webchatAutoSet({ sites: [...r1.state.config.sites, ...added.map((a) => a.key)] });
        if (r2.state) next = r2.state;
      }
      setState(next);
      setDraft(EMPTY_DRAFT);
    } catch (e) { setCustomErr(errText(e)); } finally { setBusy(false); }
  };

  const runOnce = async () => {
    if (running || st?.running) return;
    epochRef.current += 1;
    setRunning(true); setErr(null); setNote(null);
    try {
      const r = await webchatAutoRun();
      epochRef.current += 1; // 回执落地：更早发起的轮询结果一律丢弃
      if (r.state) setState(r.state);
      if (r.busy) setNote('上一轮还在跑：本次没有重复启动，进度会自己刷新');
      else if (!r.ok) setErr(r.error);
    } catch (e) { setErr(errText(e)); } finally { setRunning(false); }
  };

  /**
   * 补齐历史（全量对账）：每批从侧栏顶部发现，与导出目录已有文件做差集。
   * 没有位置游标；删掉某会话的 md 文件后再点它，那条会被重新采回来。
   */
  const sweepOnce = async () => {
    if (running || st?.running) return;
    epochRef.current += 1;
    setRunning(true); setErr(null); setNote(null);
    try {
      const r = await webchatAutoSweep();
      epochRef.current += 1;
      if (r.state) setState(r.state);
      if (r.busy) setNote('上一轮还在跑：本次没有重复启动，进度会自己刷新');
      else if (!r.ok) setErr(r.error);
    } catch (e) { setErr(errText(e)); } finally { setRunning(false); }
  };

  /** 一键修复全部异常：主进程对每个异常站点真重采，真值由回执 state 决定，不弹确认、不自己抹状态 */
  const repairIssues = async () => {
    if (clearing || busy || running || st?.running) return;
    epochRef.current += 1;
    setClearing(true); setErr(null); setNote(null);
    try {
      const r = await webchatAutoRepairIssues();
      epochRef.current += 1;
      if (r.state) setState(r.state);
      // busy = 上一轮还在跑，这次修复没执行：必须说清楚，绝不能让它看起来像「修了但没效果」
      if (r.busy) setNote(r.error ?? '上一轮还在跑：本次没有执行修复，等这轮跑完再点一次');
      else if (!r.ok) setErr(r.error ?? '修复异常失败');
    } catch (e) { setErr(errText(e)); } finally { setClearing(false); }
  };

  const relogin = async (site: string) => {
    const r = await webchatAutoLogin(site);
    if (!r.ok) { setErr(r.error ?? '打开登录窗口失败'); return; }
    setNote(`${site} 的登录窗已打开：登录完关掉窗口，会自动补采该站一次，结果出来自动刷新`);
    await load();
  };

  /** 打开导出目录：主进程在系统文件管理器里打开，失败如实报错 */
  const openDir = async () => {
    if (dirBusy) return;
    setDirBusy(true);
    try {
      const r = await webchatExportOpen();
      if (!r.ok) setDirErr(r.error ?? '打开目录失败');
    } catch (e) { setDirErr(errText(e)); } finally { setDirBusy(false); }
  };

  /** 更改导出目录：弹系统目录选择框；取消 = 现状不变，成功 = 新路径立即生效并回显 */
  const changeDir = async () => {
    if (dirBusy) return;
    setDirBusy(true);
    try {
      const r = await webchatExportSet();
      if (r.canceled) return;                       // 取消：现状不变，不弹错
      if (r.ok && r.dir) { setDir(r.dir); setDirErr(null); }
      else if (!r.canceled) setDirErr(r.error ?? '更改目录失败');
    } catch (e) { setDirErr(errText(e)); } finally { setDirBusy(false); }
  };

  if (!available) {
    return (
      <div className="notice warn" data-testid="webchat-auto-card">
        <span className="ni">!</span>
        <div data-testid="webchat-auto-unavailable">
          <b>自动采集不可用。</b>要起隐藏浏览器并经本机接收端落盘；当前是浏览器模式，没有这条通道。
        </div>
      </div>
    );
  }

  const st = state;
  const labelOf = (key: string) => st?.sites?.find((s) => s.key === key)?.label ?? key;
  /**
   * 当前任务只认主进程给的 activity（种类 + 进度 + 起始时间）。
   *
   * 旧实现只有一个布尔 running，三个按钮的文案全挂在它上面 → 修复期间同时出现
   * 「正在采集…」和「正在同步…」，用户看到的就是「一键修复把采集和同步全执行了」（2026-11-29 实事故）。
   * 只有旧包没有 activity 时才退回 repairProgress（仍只在修复时出现）。
   */
  const live: AutoActivityView | null = st?.activity
    ?? (clearing && st?.repairProgress
      ? {
        kind: 'repair', startedAt: nowTick, done: st.repairProgress.done,
        total: st.repairProgress.total, site: st.repairProgress.activeSite || null,
      }
      : null);
  /** 有任何任务在跑（真任务 / 旧包布尔 / 本地请求在途）：按钮统一禁用，但文案只落在真任务那个按钮上 */
  const anyTask = Boolean(live) || st?.running === true || running || clearing;
  const actLine = live ? activityText(live, labelOf, nowTick) : '';
  const actPct = live ? Math.round((Math.min(live.done, live.total) / Math.max(1, live.total)) * 100) : 0;
  const stepLabel = live ? ` ${Math.min(live.done + 1, live.total)}/${live.total}` : '';
  const repairLabel = live?.kind === 'repair'
    ? `修复中${stepLabel}${live.site ? ` ·${labelOf(live.site)}` : ''}`
    : '一键修复异常';
  const lastRepairLine = repairRecordText(st?.lastRepair, labelOf);
  /**
   * 补齐历史完成态（2026-12-01 用户反馈「补齐完了也没提示」）：
   * 只有主进程真回执 trigger==='sweep' 才显示，统计各站 reachedEnd。
   * 全部到底 = 已扫完；有站没到底 = 如实说还差几站，绝不把半途当完成。
   * reachedEnd 是主进程 view() 透传的真值——老包没有该字段就一条都不显示（不伪造完成）。
   */
  const sweepRound = st?.lastRound?.trigger === 'sweep' ? st.lastRound : null;
  const sweepSites = sweepRound?.results ?? [];
  const sweepDoneCount = sweepSites.filter((r) => r.reachedEnd === true).length;
  const sweepDone = sweepRound && sweepSites.length > 0 && sweepDoneCount === sweepSites.length;
  const needRelogin = pendingRelogin(st);
  /** 已重新登录、但新采集还没跑的站点：旧快照不再计入需处理，如实提示待确认 */
  const awaitingRound = (st?.lastRound?.results ?? []).filter(
    (r) => r.status === 'need_relogin' && (st?.relogins?.[r.site] ?? 0) > (st?.lastRound?.at ?? 0),
  );
  // config 理论上必填，但主进程失败回执可能只带 ok/error：这里再兜一层，宁可少显示也不整页崩
  const sitesOf = new Set(st?.config?.sites ?? []);
  /** 失败明细：摘要里的「失败 N」必须能追到站点、原因与下一步，不让用户只看到计数 */
  const failures: AutoFailureBrief[] = (st?.lastRound?.results ?? [])
    .filter((r) => r.status === 'error' || r.status === 'dom_changed')
    .map((r) => {
      const reason = r.reason ?? '主进程未给出原因';
      return {
        site: r.site,
        label: st?.sites?.find((s) => s.key === r.site)?.label ?? r.site,
        status: r.status,
        reason,
        advice: failureAdvice(r.status, reason),
      };
    });

const show = (paneName: 'auto' | 'sites' | 'import'): boolean => pane === 'all' || pane === paneName;
  const taskTitle = live ? `${ACTIVITY_VERB[live.kind]}中` : anyTask ? '进行中' : '等待下一轮';
  const taskDesc = live
    ? actLine
    : st?.config?.enabled
      ? `下次 ${fmtTime(st.nextAt, '等待排程')} · ${st?.config?.sites?.length ?? 0} 个站点 · 每轮 ${st.config.perRound ?? 3} 条`
      : '定时采集已停用；可手动采一轮或补齐历史。';
  const lastRound = st?.lastRound;
  const totals = (lastRound?.results ?? []).reduce(
    (a, r) => ({ scanned: a.scanned + r.scanned, exported: a.exported + r.exported, skipped: a.skipped + (r.skipped ?? 0) }),
    { scanned: 0, exported: 0, skipped: 0 },
  );

  return (
    <section className="webchat-auto" data-testid="webchat-auto-card">
      {!st && !err && <div className="note" data-testid="webchat-auto-loading" style={{ padding: 12 }}>正在读取本机真实状态…</div>}
      {err && <div className="notice err" data-testid="webchat-auto-err" style={{ marginBottom: 8 }}><span className="ni">!</span><div>{err}</div></div>}
      {st?.blocked && <div className="notice warn" data-testid="webchat-auto-blocked" style={{ marginBottom: 8 }}><span className="ni">!</span><div>{st.blocked}</div></div>}

      {st?.config && show('auto') && (
        <div className="wa-grid">
          <div className="stack">
            <section className="card" data-testid="webonboard-group-entry">
              <div className="card-hd">
                <h2>采集设置</h2>
                <span className={`badge ${st.config.enabled ? 'ok' : ''}`} data-testid="wa-enable-st">{st.config.enabled ? '已启用' : '已停用'}</span>
                <span className="right mini" data-testid="wa-next">下次：{st.config.enabled ? fmtTime(st.nextAt, '等待排程') : '未排程'}</span>
              </div>
              <div className="card-bd">
                <div className="config-row" data-testid="wa-enable">
                  <span>自动采集</span>
                  <span className="right">
                    <span className="seg" data-testid="wa-enable-pick" role="radiogroup" aria-label="定时自动采集">
                      <button type="button" className={`sm${st.config.enabled ? ' on' : ''}`} data-value="on" aria-pressed={st.config.enabled} disabled={busy} onClick={() => void apply({ enabled: true })}>启用</button>
                      <button type="button" className={`sm${st.config.enabled ? '' : ' on'}`} data-value="off" aria-pressed={!st.config.enabled} disabled={busy} onClick={() => void apply({ enabled: false })}>不启用</button>
                    </span>
                    <span className="mini">关闭后保留游标</span>
                  </span>
                </div>
                <div className="config-row" data-testid="wa-interval" style={{ alignItems: 'flex-start' }}>
                  <span style={{ paddingTop: 4 }}>采集间隔</span>
                  <span className="right" style={{ flexWrap: 'wrap' }}>
                    <span className="seg" data-testid="wa-interval-pick" role="radiogroup" aria-label="采集周期">
                      {INTERVALS.map((m) => (
                        <button key={m} type="button" className={`sm${st.config.intervalMinutes === m ? ' on' : ''}`} data-value={m} aria-pressed={st.config.intervalMinutes === m} disabled={busy} onClick={() => void apply({ intervalMinutes: m })}>{m} 分钟</button>
                      ))}
                    </span>
                    <span className="badge" data-testid="wa-interval-st">{st.config.intervalMinutes} 分钟</span>
                  </span>
                </div>
                <div className="config-row" data-testid="wa-per-round" style={{ alignItems: 'flex-start' }}>
                  <span style={{ paddingTop: 4 }}>每轮上限</span>
                  <span className="right" style={{ flexWrap: 'wrap' }}>
                    <span className="seg" data-testid="wa-per-round-pick" role="radiogroup" aria-label="每轮导出条数">
                      {PER_ROUNDS.map((m) => (
                        <button key={m} type="button" className={`sm${(st.config.perRound ?? 3) === m ? ' on' : ''}`} data-value={m} aria-pressed={(st.config.perRound ?? 3) === m} disabled={busy} onClick={() => void apply({ perRound: m })}>{m} 条</button>
                      ))}
                    </span>
                    <span className="badge" data-testid="wa-per-round-st">{st.config.perRound ?? 3} 条</span>
                  </span>
                </div>
                <div className="config-row"><span>单轮超时</span><span className="right"><span className="badge">5 分钟</span><span className="mini">超时停止，不产生半条记录</span></span></div>
                <div className="note" style={{ marginTop: 7 }}>越短越易被风控；已采过的会跳过。</div>
              </div>
            </section>

            <section className="card" data-testid="wa-export-dir">
              <div className="card-hd">
                <h2>采集路径</h2>
                <span className="right">
                  <button className="btn xs" type="button" data-testid="wa-export-dir-open" disabled={dirBusy || !dir} onClick={() => void openDir()}>打开目录</button>
                  <button className="btn xs" type="button" data-testid="wa-export-dir-change" disabled={dirBusy} onClick={() => void changeDir()}>更换</button>
                </span>
              </div>
              <div className="card-bd">
                <div className="endpoint">
                  <span data-testid="wa-export-dir-path">{dir ?? (dirErr ?? '读取中…')}</span>
                  <span className="right"><span className={`badge ${dir && !dirErr ? 'ok' : 'warn'}`}>{dir && !dirErr ? '可写' : dirErr ? '不可写' : '读取中'}</span></span>
                </div>
                {!dir && <span className="note" data-testid="wa-export-dir-loading">{dirErr ?? '读取中…'}</span>}
                {dirErr && dir && <div className="notice err" data-testid="wa-export-dir-err" style={{ marginTop: 6 }}><span className="ni">!</span><div>{dirErr}</div></div>}
                <div className="note" style={{ marginTop: 6 }}>只写导出目录；不上传 Cookie。</div>
                <div className="note" data-testid="wa-source-last">最近导入：{lastRound?.at ? fmtTime(lastRound.at, '') : '还没有采过'} · 导出目录由主进程回执</div>
              </div>
            </section>

            <section className="card" data-testid="webonboard-group-result">
              <div className="card-hd">
                <h2>本轮摘要</h2>
                <span className="badge">{lastRound?.at ? fmtTime(lastRound.at, '') : '还没有采过'}</span>
                {failures.length > 0 && <span className="badge warn">失败 {failures.length} 站</span>}
                <span className="right mini">最近一次真实回执</span>
              </div>
              <div className="card-bd">
                <div className="mini-stats">
                  <div className="mini-stat"><span>发现</span><b>{lastRound ? totals.scanned : '未采样'} 条</b></div>
                  <div className="mini-stat"><span>新导出文件</span><b>{lastRound ? totals.exported : '未采样'} 个</b></div>
                  <div className="mini-stat"><span>去重跳过</span><b>{lastRound ? totals.skipped : '未采样'} 条</b></div>
                </div>
                <div className="wa-flow" style={{ marginTop: 8 }}>
                  <span className={`s ${anyTask ? 'cur' : 'ok'}`}><i />打开站点</span><span className="arr">→</span>
                  <span className={`s ${anyTask ? 'cur' : 'ok'}`}><i />读取对话</span><span className="arr">→</span>
                  <span className={`s ${anyTask ? 'cur' : 'ok'}`}><i />去重</span><span className="arr">→</span>
                  <span className={`s ${anyTask ? 'cur' : 'ok'}`}><i />写入记忆</span>
                </div>
                {failures.length > 0 && <button className="btn xs" type="button" data-testid="webonboard-clear-issues-result" onClick={() => void repairIssues()}>一键修复异常</button>}
              </div>
            </section>
          </div>

          <aside className="rail">
            <section className="card" data-testid="wa-run">
              <div className="card-hd">
                <h2>采集任务</h2>
                <span className={`badge ${anyTask ? 'warn' : 'ok'}`} data-testid="wa-run-st">{live ? `${ACTIVITY_VERB[live.kind]}中` : anyTask ? '进行中' : '空闲'}</span>
                <span className="right mini" data-testid="wa-last-at">上次：{st.lastRound?.at ? fmtTime(st.lastRound.at, '') : '还没有采过'}</span>
              </div>
              <div className="card-bd">
                <div className="wa-task">
                  <div className="t">{taskTitle}</div>
                  <div className="d">{taskDesc}</div>
                  {live && (
                    <div className="bar" data-testid="wa-activity-bar"><i style={{ width: `${actPct}%` }} /></div>
                  )}
                </div>
                <div className="wa-actions" style={{ marginTop: 8 }}>
                  <button className="btn sm primary" type="button" data-testid="wa-run-btn" disabled={anyTask} onClick={() => void runOnce()}>
                    {live?.kind === 'round' ? `采集中${stepLabel}…` : '立即采一轮'}
                  </button>
                  <button className="btn sm" type="button" data-testid="wa-sweep-btn" disabled={anyTask} onClick={() => void sweepOnce()}>
                    {live?.kind === 'sweep' ? `同步中${stepLabel}…` : '补齐历史会话'}
                  </button>
                  <button className="btn sm ghost" type="button" data-testid="wa-clear-issues-btn" disabled={anyTask || busy} onClick={() => void repairIssues()}>
                    {repairLabel}
                  </button>
                  {needRelogin.length > 0 && (
                    <button className="btn sm ghost" type="button" data-testid="wa-relogin-btn" onClick={() => void relogin(needRelogin[0].site)}>
                      重新登录 {labelOf(needRelogin[0].site)}
                    </button>
                  )}
                </div>
                {live && <div className="note" data-testid="wa-activity" style={{ marginTop: 7 }}><span data-testid="wa-activity-text">{actLine}</span></div>}
                {lastRepairLine && <div className="note" data-testid="wa-last-repair" style={{ marginTop: 6 }}>上次修复 {fmtTime(st.lastRepair?.at ?? null, '')} ·{lastRepairLine}{st.lastRepair && st.lastRepair.unadapted > 0 ? `（其中 ${st.lastRepair.unadapted} 站还没适配会话行选择器，重采不会修好）` : ''}</div>}
                {note && <div className="notice" data-testid="wa-note" style={{ marginTop: 6 }}><span className="ni">i</span><div>{note}</div></div>}
                <div className="note" data-testid="wa-sweep-hint" style={{ marginTop: 6 }}>按会话 ID 只补还没采过的；删 md 可重采；修复只重采异常站。</div>
                {sweepRound && (
                  <div className={sweepDone ? 'note' : 'note'} data-testid="wa-sweep-done" style={{ marginTop: 6 }}>
                    {sweepDone ? `上次补齐 ${fmtTime(sweepRound.at, '')} · ${sweepSites.length} 站侧栏已全部扫到底，历史已补齐` : `上次补齐 ${fmtTime(sweepRound.at, '')} · ${sweepDoneCount}/${sweepSites.length} 站扫到底，还有 ${sweepSites.length - sweepDoneCount} 站没走完`}
                  </div>
                )}
                {needRelogin.length > 0 && <div className="notice warn" data-testid="wa-need-relogin" style={{ marginTop: 6 }}><span className="ni">!</span><div>需重新登录 {needRelogin.length} 站</div></div>}
                {awaitingRound.length > 0 && <div className="note" data-testid="wa-relogin-awaiting" style={{ marginTop: 6 }}>{awaitingRound.map((r) => labelOf(r.site)).join('、')} 已重新登录，正在自动补采该站</div>}
                <div className="kv" style={{ marginTop: 8 }}>
                  <dt>上次成功</dt><dd>{lastRound?.at ? fmtTime(lastRound.at, '') : '还没有采过'}</dd>
                  <dt>下次计划</dt><dd>{st.config.enabled ? fmtTime(st.nextAt, '等待排程') : '未排程'}</dd>
                  <dt>本机通道</dt><dd>{available ? '桌面宿主可用' : '不可用'}</dd>
                </div>
              </div>
            </section>

            <section className="card" data-testid="wa-login-win">
              <div className="card-hd"><h2>登录状态</h2><span className={`badge ${needRelogin.length ? 'warn' : ''}`} data-testid="wa-login-win-count">{st.loginWindows.length ? `已打开 ${st.loginWindows.length} 个` : needRelogin.length ? `${needRelogin.length} 个失效` : '未发现失效'}</span></div>
              <div className="card-bd">
                {st.sites.map((site) => {
                  const opened = st.loginWindows.includes(site.key);
                  const bad = needRelogin.some((r) => r.site === site.key);
                  const res = (st.lastRound?.results ?? []).find((r) => r.site === site.key);
                  const okRes = res?.status === 'exported' || res?.status === 'no_new';
                  const failRes = res?.status === 'error' || res?.status === 'dom_changed';
                  return (
                    <div className="wa-site" key={site.key}>
                      <div className="fav">{site.label.slice(0, 2)}</div>
                      <div><div className="nm">{site.label}</div><div className="meta">{opened ? '登录窗已打开' : bad ? '登录态已失效' : failRes ? '最近一轮失败' : okRes ? '最近一轮已采' : '未检查'}</div></div>
                      <div className="right">
                        <span className={`badge ${bad || failRes ? 'warn' : okRes ? 'ok' : ''}`}>{bad ? '需登录' : opened ? '窗口已开' : failRes ? '失败' : okRes ? '已采' : '未检查'}</span>
                        <button className="btn xs" type="button" data-testid={`wa-login-open-${site.key}`} disabled={busy} onClick={() => void relogin(site.key)}>{opened ? '重新打开' : '打开登录窗'}</button>
                      </div>
                    </div>
                  );
                })}
                <div className="note" data-testid="wa-login-win-status" style={{ marginTop: 7 }}>
                  当前已打开：{st.loginWindows.length ? st.loginWindows.map((k) => labelOf(k)).join('、') : '无'}
                </div>
              </div>
            </section>
          </aside>
        </div>
      )}

      {st?.config && show('sites') && (
        <div className="stack">
          <div className="mcp-toolbar">
            <div className="chips">
              <button type="button" className={`chip${siteFilter === 'all' ? ' on' : ''}`} onClick={() => setSiteFilter('all')}>全部 <b>{st.sites.length}</b></button>
              <button type="button" className={`chip${siteFilter === 'builtin' ? ' on' : ''}`} onClick={() => setSiteFilter('builtin')}>内置 <b>{Math.max(0, st.sites.length - (st.config.customSites?.length ?? 0))}</b></button>
              <button type="button" className={`chip${siteFilter === 'custom' ? ' on' : ''}`} onClick={() => setSiteFilter('custom')}>自定义 <b>{st.config.customSites?.length ?? 0}</b></button>
            </div>
            <div className="right"><span className="badge">可添加 {Math.max(0, st.sites.length - st.config.sites.length)} 个</span><span className="badge">登录态只存本机</span></div>
          </div>

          <div className="card" data-testid="wa-sites">
            <div className="card-hd"><h2>采集站点</h2><span className="badge">{st.config.sites.length} 个启用</span><span className="right mini">内置站已适配；自定义站需填选择器</span></div>
            <table className="tbl">
              <thead><tr><th style={{ width: '27%' }}>站点</th><th style={{ width: '12%' }}>登录</th><th style={{ width: '13%' }}>最近一轮</th><th style={{ width: '12%' }}>累计导出</th><th style={{ width: '10%' }}>启用</th><th style={{ width: '26%', textAlign: 'right' }}>操作</th></tr></thead>
              <tbody>
                {st.sites.filter((site) => {
                  if (siteFilter === 'all') return true;
                  const isCustom = (st.config.customSites ?? []).some((c) => c.key === site.key);
                  return siteFilter === 'custom' ? isCustom : !isCustom;
                }).map((site) => {
                  const on = sitesOf.has(site.key);
                  const custom = (st.config.customSites ?? []).some((c) => c.key === site.key);
                  const bad = needRelogin.some((r) => r.site === site.key);
                  const res = (st.lastRound?.results ?? []).find((r) => r.site === site.key);
                  const okRes = res?.status === 'exported' || res?.status === 'no_new';
                  const failRes = res?.status === 'error' || res?.status === 'dom_changed';
                  return (
                    <tr key={site.key} data-testid={`wa-site-row-${site.key}`}>
                      <td>
                        <div className="client-cell">
                          <div className="client-icon">{site.label.slice(0, 2)}</div>
                          <div><div className="nm">{site.label}</div><div className="path">{custom ? '自定义站点' : '内置站点'}</div><div className="client-flags">{custom ? <span className="badge">自定义</span> : <span className="badge">内置</span>}{bad && <span className="badge warn">需重新登录</span>}</div></div>
                        </div>
                      </td>
                      <td><span className={`badge ${bad || failRes ? 'warn' : okRes ? 'ok' : ''}`}>{bad ? '失效' : failRes ? '失败' : okRes ? '已采' : '未检查'}</span></td>
                      <td><span className="mini">{res && lastRound?.at ? fmtTime(lastRound.at, '') : '未记录'}</span></td>
                      <td><b className="mono" data-testid={`wa-exported-total-${site.key}`}>{exportCounts[site.key] ?? '暂无记录'}</b></td>
                      <td>
                        <button type="button" className={`switch${on ? ' on' : ''}`} role="switch" aria-checked={on} aria-label={`启用 ${site.label}`} disabled={busy} data-testid={`wa-site-${site.key}`} onClick={() => void apply({ sites: on ? st.config.sites.filter((k) => k !== site.key) : [...st.config.sites, site.key] })} />
                      </td>
                      <td>
                        <div className="row-end">
                          <button className="btn xs" type="button" data-testid={`wa-login-open-row-${site.key}`} disabled={busy} onClick={() => void relogin(site.key)}>{bad ? '重新登录' : '登录窗'}</button>
                          {custom && <button className="btn xs" type="button" data-testid={`wa-site-del-${site.key}`} disabled={busy} onClick={() => void apply({ customSites: (st.config.customSites ?? []).filter((c) => c.key !== site.key), sites: st.config.sites.filter((k) => k !== site.key) })}>删除</button>}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <section className="card">
            <div className="card-hd"><h2>新增自定义站点</h2><span className="right mini">名称 + 入口地址必填，选择器可留空后补</span></div>
            <div className="card-bd">
              <div className="site-form">
                <div className="field"><label>站点名称</label><input className="input" aria-label="站点名称" data-testid="wa-custom-label" placeholder="站点名称，如 某AI" value={draft.label} disabled={busy} onChange={(e) => setDraft({ ...draft, label: e.target.value })} /></div>
                <div className="field"><label>入口地址</label><input className="input" aria-label="入口地址" data-testid="wa-custom-url" placeholder="https://example.com/" value={draft.entryUrl} disabled={busy} onChange={(e) => setDraft({ ...draft, entryUrl: e.target.value })} /></div>
                <div className="selectors">
                  <div className="field"><label>会话行选择器</label><input className="input mono" aria-label="会话行选择器" data-testid="wa-custom-sidebar" placeholder=".chat-item（不填则不采集）" value={draft.sidebarSelector} disabled={busy} onChange={(e) => setDraft({ ...draft, sidebarSelector: e.target.value })} /></div>
                  <div className="field"><label>用户消息选择器</label><input className="input mono" aria-label="用户消息选择器" data-testid="wa-custom-user" placeholder="可空" value={draft.userSelector} disabled={busy} onChange={(e) => setDraft({ ...draft, userSelector: e.target.value })} /></div>
                  <div className="field"><label>助手消息选择器</label><input className="input mono" aria-label="助手消息选择器" data-testid="wa-custom-assistant" placeholder="可空" value={draft.assistantSelector} disabled={busy} onChange={(e) => setDraft({ ...draft, assistantSelector: e.target.value })} /></div>
                </div>
              </div>
              <div className="row" style={{ marginTop: 8 }}>
                <button className="btn sm primary" type="button" data-testid="wa-custom-add" disabled={busy} onClick={() => void addCustomSite()}>保存站点</button>
                <span className="mini">自定义站也遵守同一套去重与暂停规则</span>
              </div>
              {customErr && <div className="notice err" data-testid="wa-custom-err" style={{ marginTop: 6 }}><span className="ni">!</span><div>{customErr}</div></div>}
            </div>
          </section>
        </div>
      )}

      {st?.config && show('import') && (
        <div className="stack">
          <div className="kpis" style={{ marginBottom: 0 }}>
            <div className="kpi"><div className="k">本轮发现</div><div className="v">{lastRound ? totals.scanned : '未取数'}{lastRound && <em>条</em>}</div><div className="d">{lastRound?.results.length ?? 0} 个站点</div></div>
            <div className="kpi"><div className="k">新导出文件</div><div className="v">{lastRound ? totals.exported : '未取数'}{lastRound && <em>个</em>}</div><div className="d">已写入导出目录，不等于记忆入库</div></div>
            <div className="kpi"><div className="k">跳过</div><div className="v">{lastRound ? totals.skipped : '未取数'}{lastRound && <em>条</em>}</div><div className="d">与已有记录重复</div></div>
            <div className={`kpi${needRelogin.length ? ' warn' : ''}`}><div className="k">待重试</div><div className="v">{st.lastRound ? st.lastRound.results.reduce((n, r) => n + (r.missing ?? 0), 0) : '未取数'}{st.lastRound && <em>条</em>}</div><div className="d">需登录 {needRelogin.length} 站 · 失败 {failures.length} 站</div></div>
          </div>

          <div className="card">
            <div className="card-hd"><h2>最近导入</h2><span className="badge">{lastRound?.at ? fmtTime(lastRound.at, '') : '还没有采过'}</span><span className="right"><button className="btn xs" type="button" data-testid="wa-failure-retry-top" disabled={anyTask} onClick={() => void runOnce()}>重试失败</button></span></div>
            {lastRound && lastRound.results.length > 0 ? (
              <table className="tbl" data-testid="wa-results">
                <thead><tr><th>站点</th><th>结果</th><th>发现</th><th>已导出</th><th>本轮跳过</th><th>新导出文件<br /><span className="mini">非入库数</span></th><th>待重试</th><th>说明</th></tr></thead>
                <tbody>
                  {lastRound.results.map((r) => (
                    <tr key={r.site} data-testid={`wa-row-${r.site}`}>
                      <td><b>{labelOf(r.site)}</b></td>
                      <td><span className={`badge ${r.status === 'exported' ? 'ok' : r.status === 'no_new' ? '' : 'warn'}`}>{AUTO_STATUS_LABEL[r.status]}</span></td>
                      <td>{r.scanned}</td>
                      <td data-testid={`wa-exported-total-row-${r.site}`}>{exportCounts[r.site] ?? '暂无记录'}</td>
                      <td>{r.skipped ?? 0}</td>
                      <td>{r.exported}</td>
                      <td data-testid={`wa-missing-${r.site}`}>{(r.missing ?? 0) > 0 ? `${r.missing} 条待下轮重试` : 0}</td>
                      <td className="mini" title={r.reason ?? ''} style={{ maxWidth: 320, whiteSpace: 'normal' }}>{r.reason ?? '无异常'}{(r.missing ?? 0) > 0 && '（待重试的没认出用户提问，未写坏文件，下一轮自动再试）'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : <div className="empty"><div className="ec">0</div><b>还没有采集记录</b><span>点「立即采集」跑一轮，结果会出现在这里。</span></div>}
          </div>

          <div className="grid-2">
            {failures.length > 0 && (
            <section className="card" data-testid="wa-failure-guide">
              <div className="card-hd"><h2>失败详情</h2><span className="badge warn">失败 {failures.length} 站</span></div>
              <div className="card-bd">
                {failures.map((f) => (
                  <div className="found-row" key={f.site} data-testid={`wa-failure-${f.site}`}>
                    <span className="badge warn">{f.label}</span><b className="name">采集未成功</b>
                    <span className="meta"><button className="btn xs" type="button" data-testid={`wa-failure-retry-${f.site}`} disabled={anyTask} onClick={() => void repairIssues()}>一键修复异常</button><button className="btn xs" type="button" disabled={anyTask} onClick={() => void relogin(f.site)}>重新登录</button></span>
                  </div>
                ))}
                <div className="note" style={{ marginTop: 7 }}>连续 2 次失败会自动暂停该站；原因与建议见「导入记录」表格，不写「已同步」。</div>
              </div>
            </section>
            )}
            <section className="card">
              <div className="card-hd"><h2>去重口径</h2><span className="badge">固定</span></div>
              <div className="card-bd">
                <dl className="kv"><dt>会话键</dt><dd>站点 + 会话 ID + 轮次</dd><dt>重复处理</dt><dd>跳过，不覆盖已有记忆</dd><dt>游标</dt><dd>只前进，不因失败回退</dd></dl>
              </div>
            </section>
          </div>
        </div>
      )}
    </section>
  );
}
