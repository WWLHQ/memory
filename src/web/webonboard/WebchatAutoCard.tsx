// 网页端接入页 ·「网页会话自动采集」卡（2026-11-19 自参数页迁入）。
//
// 为什么必须有这张卡：插件降级为手动入口后，这里是**唯一**的自动采集开关；
// 没有它就只能改配置文件，等于没交付。
//
// 三条纪律：
//   ① 「需要重新登录」必须显眼——登录失效后整条链路静默停摆，藏起来就是假装全自动；
//   ② 本轮结果按站点列「发现 / 本轮跳过 / 新增入库 / 抽取失败」，没有分母就永远答不了「是不是漏了」；
//   ③ 立即采一轮会跑几十秒，按钮期间必须禁用并显示「正在采集」，不能让人重复点。
import { useCallback, useEffect, useRef, useState } from 'react';
import { hostCall } from '../../desktop/hostBridge.ts';
import {
  ACTIVITY_VERB, AUTO_STATUS_LABEL, activityText, failureAdvice, repairRecordText,
  webchatAutoAvailable, webchatAutoRepairIssues, webchatAutoLogin, webchatAutoRun, webchatAutoSet,
  webchatAutoState, webchatAutoSweep, webchatExportDir, webchatExportOpen, webchatExportSet,
  type AutoActivityView, type AutoStateView, type AutoSiteStatus, type AutoSiteResult, type AutoFailureBrief,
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

const stCls = (s: AutoSiteStatus): string => (s === 'exported' ? 'rh-st on' : s === 'no_new' ? 'rh-st idle' : 'rh-st idle');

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

export function WebchatAutoCard({ onSummary }: { onSummary?: (s: WebchatAutoSummary) => void } = {}) {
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

  // 常驻轻量轮询（2s）：主进程的任务是在后台跑的，卡片不轮询就永远拿旧快照——
  // 旧实现只在修复期间轮询，于是后台采集时卡片还写「空闲」、按钮还能点，
  // 点下去被主进程按 running 拒绝，用户看到的就是「点完一秒就停、没进度」（2026-11-29 实事故）。
  // epoch 守卫：任何动作回执落地时 +1；在途轮询若发现 epoch 变了就丢弃结果，
  // 保证回执的新快照不会被更旧的轮询回包盖回去（替代原来的 clearingRef 刀口）。
  const epochRef = useRef(0);
  const pollOnce = useCallback(async () => {
    const epoch = epochRef.current;
    const r = await webchatAutoState();
    if (epoch !== epochRef.current) return; // 期间有动作回执落地：丢弃旧快照
    if (r.state) setState(r.state);
  }, []);

  useEffect(() => {
    if (!available) return;
    const t = window.setInterval(() => { void pollOnce(); void loadExports(); }, 2_000);
    return () => window.clearInterval(t);
  }, [available, loadExports, pollOnce]);

  // 秒表：任务进行中每秒刷新一次「已 x 秒」，不依赖 2s 轮询的粒度
  const [nowTick, setNowTick] = useState(() => Date.now());
  const taskLive = running || clearing || Boolean(state?.activity);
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
      <div className="af-panel webchat-auto" data-testid="webchat-auto-card">
        <div className="af-ph">
          <h3>网页会话自动采集</h3>
          <span className="hint">无头浏览器 · 定时巡检</span>
        </div>
        <div className="af-pb">
          <p className="af-note" data-testid="webchat-auto-unavailable">
            当前不是桌面宿主环境：自动采集要起隐藏浏览器并经本机接收端落盘，浏览器模式没有它。
          </p>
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

  return (
    <div className="af-panel webchat-auto" data-testid="webchat-auto-card">
      <div className="af-ph">
        <h3>网页会话自动采集</h3>
        <span className="hint">
          {st?.config ? (st.config.enabled ? `已启用 · 每 ${st.config.intervalMinutes} 分钟` : '已停用 · 可手动采') : '读取中'}
          {st?.lastRound?.at ? ` · 上次 ${fmtTime(st.lastRound.at, '')}` : ''}
        </span>
      </div>
      <div className="af-pb">
        <p className="af-q">关掉浏览器也能采：应用自起隐藏浏览器，按周期只导新增会话；首次需在弹窗登录一次。</p>

        {!st && !err && <div className="af-note" data-testid="webchat-auto-loading">正在读取本机真实状态…</div>}
        {err && <div className="rh-err" data-testid="webchat-auto-err">{err}</div>}
        {st?.blocked && <div className="rh-warn" data-testid="webchat-auto-blocked">{st.blocked}</div>}

        {st?.config && (
          <div className="wa-grid">
          <div className="rh-layer" data-testid="wa-enable">
            <div className="rh-head">
              <span className="rh-name">定时自动采集</span>
              <span className={`rh-st ${st.config.enabled ? 'on' : 'idle'}`} data-testid="wa-enable-st">
                {st.config.enabled ? '已启用' : '已停用'}
              </span>
            </div>
            <div className="rh-desc">关掉定时器仍可手动采集；常驻设置见全局参数页「后台常驻」。</div>
            <div className="rh-foot">
              <span className="rh-pick" role="radiogroup" aria-label="定时自动采集" data-testid="wa-enable-pick">
                <button type="button" className={`rh-choice${st.config.enabled ? ' active' : ''}`}
                  data-value="on" aria-pressed={st.config.enabled} disabled={busy}
                  onClick={() => void apply({ enabled: true })}>启用</button>
                <button type="button" className={`rh-choice${st.config.enabled ? '' : ' active'}`}
                  data-value="off" aria-pressed={!st.config.enabled} disabled={busy}
                  onClick={() => void apply({ enabled: false })}>不启用</button>
              </span>
              <span className="rh-state" data-testid="wa-next">
                下次：{st.config.enabled ? fmtTime(st.nextAt, '等待排程') : '未排程'}
              </span>
            </div>
          </div>

          <div className="rh-layer" data-testid="wa-interval">
            <div className="rh-head">
              <span className="rh-name">采集周期</span>
              <span className="rh-st idle" data-testid="wa-interval-st">{st.config.intervalMinutes} 分钟</span>
            </div>
            <div className="rh-desc">越短越容易被风控；默认 60 分钟。</div>
            <div className="rh-foot">
              <span className="rh-pick" role="radiogroup" aria-label="采集周期" data-testid="wa-interval-pick">
                {INTERVALS.map((m) => (
                  <button key={m} type="button"
                    className={`rh-choice${st.config.intervalMinutes === m ? ' active' : ''}`}
                    data-value={m} aria-pressed={st.config.intervalMinutes === m} disabled={busy}
                    onClick={() => void apply({ intervalMinutes: m })}>{m} 分钟</button>
                ))}
              </span>
            </div>
          </div>

          <div className="rh-layer" data-testid="wa-per-round">
            <div className="rh-head">
              <span className="rh-name">每轮导出条数</span>
              <span className="rh-st idle" data-testid="wa-per-round-st">{st.config.perRound ?? 3} 条</span>
            </div>
            <div className="rh-desc">只导新的；已采过的会跳过不占名额。</div>
            <div className="rh-foot">
              <span className="rh-pick" role="radiogroup" aria-label="每轮导出条数" data-testid="wa-per-round-pick">
                {PER_ROUNDS.map((m) => (
                  <button key={m} type="button"
                    className={`rh-choice${(st.config.perRound ?? 3) === m ? ' active' : ''}`}
                    data-value={m} aria-pressed={(st.config.perRound ?? 3) === m} disabled={busy}
                    onClick={() => void apply({ perRound: m })}>{m} 条</button>
                ))}
              </span>
            </div>
          </div>

          <div className="rh-layer" data-testid="wa-sites">
            <div className="rh-head"><span className="rh-name">采集站点</span></div>
            <div className="rh-desc">内置站已实测适配；自定义站需填会话行选择器，否则采集器不会去点（避免乱点菜单）。</div>
            <div className="rh-foot">
              {st.sites.map((s) => {
                const on = sitesOf.has(s.key);
                const custom = (st.config.customSites ?? []).some((c) => c.key === s.key);
                return (
                  <span key={s.key} style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
                    <button type="button" className={`rh-choice${on ? ' active' : ''}`}
                      data-testid={`wa-site-${s.key}`} aria-pressed={on} disabled={busy}
                      style={{ border: '1px solid var(--line)', borderRadius: 8 }}
                      onClick={() => void apply({
                        sites: on ? st.config.sites.filter((k) => k !== s.key) : [...st.config.sites, s.key],
                      })}>{s.label}</button>
                    {custom ? (
                      <button type="button" className="btn" data-testid={`wa-site-del-${s.key}`} disabled={busy}
                        title={`删除自定义站点 ${s.label}`}
                        onClick={() => void apply({
                          customSites: (st.config.customSites ?? []).filter((c) => c.key !== s.key),
                          sites: st.config.sites.filter((k) => k !== s.key),
                        })}>删除</button>
                    ) : null}
                  </span>
                );
              })}
            </div>
            <div className="rh-desc" style={{ marginTop: 12 }}>新增站点（名称 + 入口地址必填，选择器可留空后补）</div>
            <div className="rh-foot" style={{ flexWrap: 'wrap', gap: 8 }}>
              <input aria-label="站点名称" data-testid="wa-custom-label" placeholder="站点名称，如 某AI"
                value={draft.label} disabled={busy} style={{ width: 120 }}
                onChange={(e) => setDraft({ ...draft, label: e.target.value })} />
              <input aria-label="入口地址" data-testid="wa-custom-url" placeholder="https://example.com/"
                value={draft.entryUrl} disabled={busy} style={{ width: 240 }}
                onChange={(e) => setDraft({ ...draft, entryUrl: e.target.value })} />
              <input aria-label="会话行选择器" data-testid="wa-custom-sidebar" placeholder="会话行选择器，如 .chat-item（不填则不采集）"
                value={draft.sidebarSelector} disabled={busy} style={{ width: 220 }}
                onChange={(e) => setDraft({ ...draft, sidebarSelector: e.target.value })} />
              <input aria-label="用户消息选择器" data-testid="wa-custom-user" placeholder="用户消息选择器（可空）"
                value={draft.userSelector} disabled={busy} style={{ width: 180 }}
                onChange={(e) => setDraft({ ...draft, userSelector: e.target.value })} />
              <input aria-label="助手消息选择器" data-testid="wa-custom-assistant" placeholder="助手消息选择器（可空）"
                value={draft.assistantSelector} disabled={busy} style={{ width: 180 }}
                onChange={(e) => setDraft({ ...draft, assistantSelector: e.target.value })} />
              <button type="button" className="btn" data-testid="wa-custom-add" disabled={busy}
                onClick={() => void addCustomSite()}>添加站点</button>
            </div>
            {customErr ? <div className="rh-state" data-testid="wa-custom-err">{customErr}</div> : null}
          </div>

          <div className="rh-layer" data-testid="wa-login-win">
            <div className="rh-head">
              <span className="rh-name">登录窗口</span>
              <span className={`rh-st ${st.loginWindows.length ? 'on' : 'idle'}`} data-testid="wa-login-win-count">
                {st.loginWindows.length ? `已打开 ${st.loginWindows.length} 个` : '未打开'}
              </span>
            </div>
            <div className="rh-desc">登录态存在本机，登一次即可；窗口开关不影响后台采集。</div>
            <div className="rh-foot">
              {st.sites.map((s) => {
                const opened = st.loginWindows.includes(s.key);
                return (
                  <button key={s.key} type="button" className="btn" data-testid={`wa-login-open-${s.key}`}
                    disabled={busy} onClick={() => void relogin(s.key)}>
                    {opened ? '重新打开' : '打开登录窗'} · {s.label}
                  </button>
                );
              })}
            </div>
            <div className="rh-state" data-testid="wa-login-win-status">
              当前已打开：{st.loginWindows.length
                ? st.loginWindows.map((k) => st.sites.find((s) => s.key === k)?.label ?? k).join('、')
                : '无'}
            </div>
          </div>

          <div className="rh-layer" data-testid="wa-export-dir">
            <div className="rh-head">
              <span className="rh-name">导出文件保存目录</span>
            </div>
            <div className="rh-desc">对话写成 Markdown 存在这里，改完路径立即生效。</div>
            <div className="rh-foot" style={{ wordBreak: 'break-all' }}>
              {dir ? (
                <>
                  <code data-testid="wa-export-dir-path">{dir}</code>{' '}
                  <button type="button" className="btn" data-testid="wa-export-dir-open" disabled={dirBusy}
                    onClick={() => void openDir()}>打开目录</button>{' '}
                  <button type="button" className="btn" data-testid="wa-export-dir-change" disabled={dirBusy}
                    onClick={() => void changeDir()}>更改路径</button>
                </>
              ) : (
                <span data-testid="wa-export-dir-loading">{dirErr ?? '读取中…'}</span>
              )}
            </div>
            {dirErr && dir && <div className="rh-err" data-testid="wa-export-dir-err">{dirErr}</div>}
          </div>

          <div className="rh-layer wa-span2" data-testid="wa-run">
            <div className="rh-head">
              <span className="rh-name">立即采一轮</span>
              <span className={`rh-st ${anyTask ? 'on' : 'idle'}`} data-testid="wa-run-st">
                {live ? `${ACTIVITY_VERB[live.kind]}中` : anyTask ? '进行中' : '空闲'}
              </span>
              <span className="rh-state" data-testid="wa-last-at">上次：{fmtTime(st.lastRound?.at ?? null, '还没有采过')}</span>
            </div>
            <div className="rh-foot">
              {/* 文案只落在「真正在跑的那个任务」的按钮上：同一条 running 不许让三个按钮一起变「正在…」 */}
              <button type="button" className="btn" data-testid="wa-run-btn"
                disabled={anyTask} onClick={() => void runOnce()}>
                {live?.kind === 'round' ? `采集中${stepLabel}…` : '立即采一轮'}
              </button>
              <button type="button" className="btn" data-testid="wa-sweep-btn"
                disabled={anyTask} onClick={() => void sweepOnce()}
                title="从侧栏顶部全量对账：只补导出目录里还没有的会话；删掉某个 md 文件后可重新采回">
                {live?.kind === 'sweep' ? `同步中${stepLabel}…` : '补齐历史会话'}
              </button>
              <button type="button" className="btn" data-testid="wa-clear-issues-btn"
                disabled={anyTask || busy} onClick={() => void repairIssues()}>
                {repairLabel}
              </button>
              {needRelogin.length > 0 && (
                <button type="button" className="btn" data-testid="wa-relogin-btn"
                  onClick={() => void relogin(needRelogin[0].site)}>
                  重新登录 {needRelogin[0].site}
                </button>
              )}
            </div>
            {/* 进度条 + 已用时：修复常常 1 秒就结束，没有这一行，用户只能看到「点完就没反应」 */}
            {live && (
              <div className="rh-note" data-testid="wa-activity">
                <span data-testid="wa-activity-text">{actLine}</span>
                <div
                  data-testid="wa-activity-bar"
                  style={{ height: 4, borderRadius: 2, background: 'var(--line)', marginTop: 6 }}
                >
                  <div style={{ height: 4, borderRadius: 2, background: 'var(--accent)', width: `${actPct}%`, transition: 'width .3s' }} />
                </div>
              </div>
            )}
            {lastRepairLine && (
              <div className="rh-state" data-testid="wa-last-repair">
                上次修复 {fmtTime(st.lastRepair?.at ?? null, '')} ·{lastRepairLine}
                {st.lastRepair && st.lastRepair.unadapted > 0
                  ? `（其中 ${st.lastRepair.unadapted} 站还没适配会话行选择器，重采不会修好，要等适配）`
                  : ''}
              </div>
            )}
            {note && <div className="rh-note" data-testid="wa-note">{note}</div>}
            <div className="rh-desc" data-testid="wa-sweep-hint">
              按会话 ID 对账：只补还没采过的；删掉 md 后可重新采回。修复只重采异常站，正常站不动。
            </div>
            {sweepRound && (
              <div className={sweepDone ? 'rh-note' : 'rh-state'} data-testid="wa-sweep-done">
                {sweepDone
                  ? `上次补齐 ${fmtTime(sweepRound.at, '')} · ${sweepSites.length} 站侧栏已全部扫到底，历史已补齐`
                  : `上次补齐 ${fmtTime(sweepRound.at, '')} · ${sweepDoneCount}/${sweepSites.length} 站扫到底，还有 ${sweepSites.length - sweepDoneCount} 站没走完，可再点一次补齐`}
              </div>
            )}
            {needRelogin.length > 0 && (
              <div className="rh-warn" data-testid="wa-need-relogin">
                需重新登录 {needRelogin.length} 站
              </div>
            )}
            {awaitingRound.length > 0 && (
              <div className="rh-note" data-testid="wa-relogin-awaiting">
                {awaitingRound.map((r) => r.site).join('、')} 已重新登录，正在自动补采该站（结果出来即刷新）
              </div>
            )}

            {failures.length > 0 && (
              <div className="rh-warn" data-testid="wa-failure-guide">
                <b>失败 {failures.length} 站：</b>
                {failures.map((f) => (
                  <span key={f.site} data-testid={`wa-failure-${f.site}`} style={{ marginRight: 8 }}>{f.label}</span>
                ))}
                <div style={{ marginTop: 6 }}>
                  <button type="button" className="btn" data-testid="wa-failure-clear"
                    disabled={anyTask || busy} onClick={() => void repairIssues()}>
                    {repairLabel}
                  </button>
                  {' '}
                  <button type="button" className="btn" data-testid="wa-failure-retry"
                    disabled={anyTask} onClick={() => void runOnce()}>重采一轮</button>
                  {/* 这里不再给「重新登录」：本块只列 error / dom_changed 站，重登治不了页面结构问题，
                      点了五次重登还是同一块红字（2026-11-29 实事故）。登录问题在上方「需重新登录」处专治。 */}
                </div>
              </div>
            )}

            {st.lastRound && st.lastRound.results.length > 0 && (
              <table className="ltable" data-testid="wa-results" style={{ marginTop: 8 }}>
                {/*
                  列名对齐真值（2026-11-29 用户指出「发现≠已采」）：
                  · 发现 = scanned（侧栏识别到的会话数）
                  · 已导出 = 导出目录该站点 md 文件累计数（chatExports:sites 真账本，跨轮累计）
                  · 本轮跳过 = skipped（点开但已在账里，去重跳过；旧名「已采」会被误读成累计入库）
                  · 新增入库 = exported（本轮真正写进导出目录的条数）
                  · 待重试 = missing（点开后没认出用户提问，硬校验拒绝落坏文件；下一轮自动再试，不是丢文件；
                  区别于摘要里的「失败 N 站」站点级）
                */}
                <thead><tr><th>站点</th><th>结果</th><th>发现</th><th>已导出</th><th>本轮跳过</th><th>新增入库</th><th>待重试</th><th>说明</th></tr></thead>
                <tbody>
                  {st.lastRound.results.map((r) => (
                    <tr key={r.site} data-testid={`wa-row-${r.site}`}>
                      <td>{st.sites.find((s) => s.key === r.site)?.label ?? r.site}</td>
                      <td><span className={stCls(r.status)}>{AUTO_STATUS_LABEL[r.status]}</span></td>
                      <td>{r.scanned}</td>
                      {/* 累计已导出：该站没记录就写人话，不拿 0 冒充「没采过」、也不用破折号冒充读数 */}
                      <td data-testid={`wa-exported-total-${r.site}`}>{exportCounts[r.site] ?? '暂无记录'}</td>
                      <td>{r.skipped ?? 0}</td>
                      <td>{r.exported}</td>
                      {/* 待重试：数字 + 人话，不让「4」变成看不懂的黑数字（2026-12-01 用户问「缺失 4 是啥」） */}
                      <td data-testid={`wa-missing-${r.site}`}>
                        {(r.missing ?? 0) > 0 ? `${r.missing} 条待下轮重试` : 0}
                      </td>
                      {/* 说明可能是长诊断（体检数字）：限定两行 + title 看全文，不撑破表格 */}
                      <td className="rh-state" title={r.reason ?? ''} style={{ maxWidth: 320, whiteSpace: 'normal' }}>
                        {r.reason ?? '无异常'}
                        {(r.missing ?? 0) > 0 && '（待重试的没认出用户提问，未写坏文件，下一轮自动再试）'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
          </div>
        )}
      </div>
    </div>
  );
}
