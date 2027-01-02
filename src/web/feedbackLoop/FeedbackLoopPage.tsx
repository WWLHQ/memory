// 反馈看板 · 按功能重构设计稿：总览 / 生命周期 / 指标明细。
// 所有读数来自本机账本快照；缺分母或账本未返回时显示「不可核算」，不补 0、不造演示值。
import { useCallback, useEffect, useMemo, useState } from 'react';
import { getKernel, getKernelStorage } from '../kernel.ts';
import { useHostTheme } from '../shared/hostTheme.ts';
import { uiLog } from '../shared/actionLog.ts';
import { requestShellView } from '../shared/shellNavigate.ts';
import { collectFeedbackLoopSnapshot, FEEDBACK_WINDOW_DAYS, type FeedbackLoopSnapshot, type MetricValue } from './metrics.ts';
import { planLifecycle, undoLifecycleAction, type LifecyclePlanRow } from '../lifecycle/lifecycleOpApi.ts';
import { startOfToday } from '../../core/memagent/homeDigest.ts';
import { PageNav } from '../shared/PageNav.tsx';
import { DEFAULT_PAGE_SIZE, paginate } from '../shared/paginate.ts';
import '../shared/p7FeedbackBoard.css';

type Tone = 'ok' | 'warn' | 'bad' | 'muted';
type Tab = 'overview' | 'lifecycle' | 'echo' | 'metrics';
type MetricFilter = 'all' | 'ok' | 'attention' | 'unavailable';

const QUALITY_LABEL: Record<MetricValue['quality'], string> = {
  actual: '账本实数',
  derived: '派生',
  estimated: '估算',
  unavailable: '不可核算',
};

const STATUS_LABEL: Record<Tone, string> = { ok: '达标', warn: '需关注', bad: '需关注', muted: '不可核算' };

function unitOf(key: string, unit: MetricValue['unit']): string {
  if (unit === 'percent') return '%';
  return key === 'feedback_driven_purification' ? '次' : '条';
}

function fmt(key: string, value: number | null, unit: MetricValue['unit']): string {
  if (value === null) return '不可核算';
  const text = unit === 'percent' ? value.toFixed(1).replace(/\.0$/, '') : value.toLocaleString('zh-CN');
  return `${text}${unitOf(key, unit)}`;
}

function fmtUnit(key: string, value: number | null, unit: MetricValue['unit']): { n: string; u: string } {
  if (value === null) return { n: '不可核算', u: '' };
  return unit === 'percent'
    ? { n: value.toFixed(1).replace(/\.0$/, ''), u: '%' }
    : { n: value.toLocaleString('zh-CN'), u: unitOf(key, unit) };
}

const DECAY_LABEL: Record<string, string> = {
  hot: '热', warm: '温', cold: '冷', archived: '归档', dormant: '休眠',
};

// 2027-01-01（用户）：动作流水加表头并分页；枚举值按 UI 铁律译中文，未知值原样保留
const ACTION_STATUS_ZH: Record<string, string> = {
  applied: '已执行', tier_shadow: '影子档（只观察）', rolled_back: '已回滚', shadow: '影子观察',
  candidate: '候选', blocked: '已阻断', conflict: '冲突',
};
const ACTION_KIND_ZH: Record<string, string> = {
  archive: '归档', promote: '升层', demote: '降层', summarize: '转摘要', merge: '合并',
  compress: '压缩', resurrect: '复活', refresh: '刷新', supersede: '取代', revoke: '撤销', shadow: '影子观察',
};
const zhOr = (map: Record<string, string>, v: string) => map[v] ?? v;

function toneOf(key: string, m: MetricValue): Tone {
  if (m.quality === 'unavailable' || m.value === null) return 'muted';
  const v = m.value;
  switch (key) {
    case 'coverage': return v >= 15 ? 'ok' : v > 0 ? 'warn' : 'bad';
    case 'strong_labels': return v >= 100 ? 'ok' : v > 0 ? 'warn' : 'bad';
    case 'evidence_thin': return v <= 5 ? 'ok' : v <= 10 ? 'warn' : 'bad';
    case 'reject_rate': return v <= 10 ? 'ok' : v <= 20 ? 'warn' : 'bad';
    case 'attributable': return v >= 100 ? 'ok' : 'bad';
    case 'feedback_driven_purification': return v >= 1 ? 'ok' : 'warn';
    case 'implicit_capture': return v > 0 ? 'ok' : 'warn';
    case 'auto_feedback_coverage': return v >= 30 ? 'ok' : v > 0 ? 'warn' : 'bad';
    case 'auto_feedback_decisions': return v >= 1 ? 'ok' : 'warn';
    case 'board_applied': return v > 0 ? 'ok' : 'muted';
    case 'board_rolled_back': return v > 0 ? 'warn' : 'ok';
    case 'board_candidate': return v > 0 ? 'warn' : 'ok';
    default: return 'ok';
  }
}

const MODE_LABEL: Record<string, string> = { suggest: '只出建议', auto: '自动采纳', off: '已关闭' };

function stamp(ms: number): string {
  const d = new Date(ms);
  if (!Number.isFinite(d.getTime())) return '未取数';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function FeedbackLoopPage() {
  useHostTheme();
  const [snap, setSnap] = useState<FeedbackLoopSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<Tab>('overview');
  const [filter, setFilter] = useState<MetricFilter>('all');
  const [openKeys, setOpenKeys] = useState<Record<string, boolean>>({});
  const [rulesOpen, setRulesOpen] = useState(false);
  const [policyOpen, setPolicyOpen] = useState(false);
  const [lifecycleProposals, setLifecycleProposals] = useState<LifecyclePlanRow[]>([]);
  // 2027-01-01：候选明细分页（默认每页 10 条），与反馈页召回回显共用 shared/paginate + PageNav
  const [candPager, setCandPager] = useState({ page: 1, pageSize: DEFAULT_PAGE_SIZE });
  // 2027-01-01（用户）：自动动作流水同样接表头 + 分页（默认每页 10 条）
  const [actionPager, setActionPager] = useState({ page: 1, pageSize: DEFAULT_PAGE_SIZE });
  const load = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const storage = getKernelStorage();
      const ma = getKernel();
      // 2027-01-01（用户）：审计日增体积接真值——主进程 digest 顺手累出的今日行字节合计；
      // digest 不可用（老后端/未登录）时如实保持不可核算，不编数。
      let auditBytesToday: number | null = null;
      try {
        const digest = await storage.queryAuditDigest?.({ since: Date.now() - 3_600_000, dayStart: startOfToday(Date.now()) });
        if (digest && typeof digest.bytesToday === 'number' && digest.bytesToday >= 0) auditBytesToday = digest.bytesToday;
      } catch { /* 体积读不到就走 unavailable，不阻塞看板 */ }
      // S3-5：看板与生命周期页共用同一次 plan 演算（含派生记录候选）；取不到时如实退回本地演算。
      const plan = await planLifecycle().catch(() => null);
      setLifecycleProposals(plan?.candidates ?? []);
      const lifecyclePlan = plan ? {
        candidate: plan.candidates.filter((c) => c.stage === 'candidate').length,
        blocked: plan.candidates.filter((c) => c.stage === 'blocked').length,
      } : undefined;
      const next = await collectFeedbackLoopSnapshot(
        storage,
        () => ma.gcFull({ project_id: 'P1', dry_run: true }),
        Date.now(),
        lifecyclePlan,
        auditBytesToday,
      );
      setSnap(next);
      uiLog('ui', 'feedback-loop:loaded', { metrics: next.metrics.length });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const decorated = useMemo(() => (snap ? snap.metrics.map((m) => ({ ...m, tone: toneOf(m.key, m.metric) })) : []), [snap]);
  const pagedCandidates = useMemo(() => paginate(lifecycleProposals, candPager), [lifecycleProposals, candPager]);
  const counts = useMemo(() => {
    const next = { ok: 0, attention: 0, muted: 0, total: decorated.length };
    for (const m of decorated) {
      if (m.tone === 'ok') next.ok += 1;
      else if (m.tone === 'muted') next.muted += 1;
      else next.attention += 1;
    }
    return next;
  }, [decorated]);
  const metricByKey = useCallback((key: string) => decorated.find((m) => m.key === key), [decorated]);

  const filtered = useMemo(() => {
    if (filter === 'all') return decorated;
    if (filter === 'attention') return decorated.filter((m) => m.tone === 'warn' || m.tone === 'bad');
    if (filter === 'unavailable') return decorated.filter((m) => m.tone === 'muted');
    return decorated.filter((m) => m.tone === 'ok');
  }, [decorated, filter]);
  // 需关注清单只含 warn/bad：不可核算（muted）另计，不能挤进「需关注」导致文案与计数不符
  const attention = decorated.filter((m) => m.tone === 'warn' || m.tone === 'bad');
  const board = snap?.lifecycleBoard;
  const columns = board?.columns ?? [];
  const boardVal = (key: string) => columns.find((c) => c.key === key)?.metric.value ?? null;
  const generated = snap && !error ? stamp(snap.generatedAt) : '未取数';
  const summaryText = busy ? '读取中' : error ? '读取失败' : snap?.empty ? '暂无反馈' : `${counts.ok} 达标 · ${counts.attention} 需关注${counts.muted ? ` · ${counts.muted} 不可核算` : ''}`;

  const miss = (key: string) => metricByKey(key)?.metric.value ?? null;
  const days = snap?.windowDays ?? FEEDBACK_WINDOW_DAYS;
  const flowValue = (key: string, fallback: number | null) => miss(key) ?? fallback;
  // F4（2026-12-08）：四段里的每个 0 都要能说明「为什么是 0」（窗口 / 策略 / 未审批），
  // 不允许静默空白——静默空白正是「数据没接通」的错觉来源。
  const flow = [
    {
      key: 'feedback', no: '01', label: '反馈', unit: '条', sub: '显式反馈',
      value: flowValue('strong_labels', null),
      reason: (() => {
        const v = flowValue('strong_labels', null);
        if (v === null) return '不可核算：账本未返回记忆反馈与反思反馈明细';
        if (v === 0) return `窗口 ${days} 天内没有「有用 / 不适用 / 有争议」的明确反馈`;
        return `窗口 ${days} 天内的记忆反馈判定 + 反思反馈`;
      })(),
    },
    {
      key: 'purify', no: '02', label: '净化', unit: '条', sub: '只读演算迁移',
      value: snap?.purification.migrated ?? null,
      reason: snap?.purification.error
        ? `不可用：${snap.purification.error}`
        : `只读演算：本轮将迁移 ${snap?.purification.migrated ?? '未记录'} 条，不写库`,
    },
    {
      key: 'growth', no: '03', label: '生长', unit: '次', sub: '反馈降档',
      value: flowValue('feedback_driven_purification', null),
      reason: (() => {
        const v = flowValue('feedback_driven_purification', null);
        if (v === null) return '不可核算：生长审计未返回';
        if (v === 0) return `反馈降档策略${snap?.policy.enabled ? '已启用' : '未启用'}，窗口内没有发生反馈降档`;
        return '窗口内真实发生的反馈降档事件';
      })(),
    },
    {
      key: 'lifecycle', no: '04', label: '生命周期', unit: '条', sub: '已生效',
      value: boardVal('applied'),
      reason: (() => {
        const v = boardVal('applied');
        if (v === null) return '不可核算：生命周期审计未返回';
        if (v === 0) return '窗口内没有已生效的调整；候选需管理员或私有项目 owner 审批后执行';
        return '窗口内真实生效的生命周期调整';
      })(),
    },
  ];

  function openMetric(key: string) {
    setTab('metrics');
    setFilter('all');
    setOpenKeys((prev) => ({ ...prev, [key]: true }));
  }

  const toneTag = (tone: Tone) => <span className={`kpi-status ${tone}`}><span className="dot" />{STATUS_LABEL[tone]}</span>;
  const qualityTag = (q: MetricValue['quality']) => <span className={`qtag ${q}`}>{QUALITY_LABEL[q]}</span>;

  function kpi(m: (typeof decorated)[number]) {
    const v = fmtUnit(m.key, m.metric.value, m.metric.unit);
    return (
      <article className="kpi" data-status={m.tone} data-testid={`fb-kpi-${m.key}`} key={m.key}>
        <div className="kpi-top"><span className="kpi-label">{m.label}</span>{toneTag(m.tone)}</div>
        <div className="kpi-value" data-testid={`fb-value-${m.key}`}>{v.n}{v.u ? <span className="unit">{v.u}</span> : null}</div>
        <div className="kpi-foot"><span className="kpi-target">目标 {m.target}</span>{qualityTag(m.metric.quality)}</div>
        <div className="kpi-detail">{m.note}</div>
      </article>
    );
  }

  function emptyState() {
    return (
      <div className="empty-block" data-testid="fb-empty">
        <div className="ec">◌</div><b>账本里还没有反馈</b>
        <span>窗口 {snap?.windowDays ?? FEEDBACK_WINDOW_DAYS} 天 · 窗口内召回 0 条 · 最近事件：窗口内无 · 数据源：本机审计（只读）</span>
        <span>有召回反馈后，这里显示覆盖率与生命周期。</span>
        <button className="btn sm" type="button" onClick={() => requestShellView('feedback')}>去反馈页</button>
      </div>
    );
  }

  function overview() {
    if (snap?.empty) return emptyState();
    const keys = ['coverage', 'strong_labels', 'evidence_thin', 'reject_rate'];
    // 2026-12-06：达标数只占全板一部分时，必须当场说清「为什么」——
    // 否则 8 项里只有 2 项打上「达标」看起来像统计坏了，其实是窗口内真的没有显式反馈。
    const strong = miss('strong_labels');
    const coverage = miss('coverage');
    const acceptanceNote = strong === 0 && coverage === 0
      ? `窗口内 0 条明确反馈（有用 / 不适用 / 有争议）：反馈覆盖率与明确反馈量必然为 0，拒绝占比与反馈可归因也无法核算。全板 ${counts.total} 项中 ${counts.ok} 项达标 · ${counts.attention} 项需关注 · ${counts.muted} 项不可核算；提交 1 条反馈即可改变。`
      : `全板 ${counts.total} 项：达标 ${counts.ok} · 需关注 ${counts.attention} · 不可核算 ${counts.muted}（窗口 ${snap?.windowDays ?? FEEDBACK_WINDOW_DAYS} 天，口径见「指标明细」）。`;
    return (
      <>
        <section className="section">
          <div className="sec-head">
            <h2>验收读数</h2><span className="sub">4 项关键指标</span>
            <span className="right"><span className={`badge ${counts.attention ? 'warn' : 'ok'}`}>{counts.ok} 达标 / 共 {counts.total} 项</span>
              <button type="button" className="text-btn" onClick={() => { setTab('metrics'); setFilter('all'); }}>全部 {counts.total} 项 →</button></span>
          </div>
          <div className="kpis">{keys.map((k) => { const m = metricByKey(k); return m ? kpi(m) : null; })}</div>
          <div className="accept-note" data-testid="fb-accept-note">{acceptanceNote}</div>
        </section>
        <div className="section overview-grid">
          <section className="card flow-card" data-testid="fb-flow">
            <div className="card-hd"><b>闭环四段</b><span className="mini">窗口内独立计数</span></div>
            <div className="flow">
              {flow.map((x) => (
                <div className="flow-step" data-testid={`fb-flow-${x.key}`} key={x.key}>
                  <div className="flow-idx">{x.no}</div><div className="flow-label">{x.label}</div>
                  <div className="flow-value">{x.value === null ? <span className="un">—</span> : <>{x.value.toLocaleString('zh-CN')}<span className="unit">{x.unit}</span></>}</div>
                  <div className="flow-sub">{x.sub}</div>
                  <div className="flow-reason" data-testid={`fb-flow-reason-${x.key}`}>{x.reason}</div>
                </div>
              ))}
            </div>
          </section>
          <section className="card attention" data-testid="fb-attention">
            <div className="card-hd"><b>需要关注</b><span className={`badge ${attention.length ? 'warn' : 'ok'}`}>{attention.length} 项</span>
              <span className="right"><button type="button" className="text-btn" onClick={() => { setTab('metrics'); setFilter('attention'); }}>查看全部 →</button></span></div>
            <div className="att-list">
              {attention.length === 0 ? <div className="metrics-empty" style={{ padding: '22px 4px' }}>全部指标达标。</div> : attention.map((m) => (
                <button className="att-row" type="button" key={m.key} onClick={() => openMetric(m.key)}>
                  <span className={`att-dot ${m.tone === 'muted' ? 'muted' : m.tone === 'bad' ? 'bad' : ''}`} />
                  <span className="att-main"><span className="att-name">{m.label}</span><span className="att-note">{m.target}</span></span>
                  <span className={`att-val ${m.tone === 'bad' ? 'bad' : ''}`}>{fmt(m.key, m.metric.value, m.metric.unit)}</span>
                  <span className="att-arrow">›</span>
                </button>
              ))}
            </div>
          </section>
        </div>
      </>
    );
  }

  function lifecycle() {
    if (!snap || !board) return null;
    const total = snap.lifecycle.reduce((s, x) => s + x.count, 0);
    const max = Math.max(1, ...snap.lifecycle.map((x) => x.count));
    const sigTotal = board.signature.signed + board.signature.unsigned;
    const sigKnown = sigTotal > 0;
    const sigPct = sigKnown ? Math.round((board.signature.signed / sigTotal) * 100) : 0;
    const stepCls: Record<string, string> = { candidate: 'candidate', approved: 'approved', applied: 'applied', rolled_back: 'rolled' };
    const stepSub: Record<string, string> = { candidate: '待审批', approved: '带审批痕迹', applied: '已写入', rolled_back: '失败回退' };
    const steps = ['candidate', 'approved', 'applied', 'rolled_back'];
    return (
      <section className="section" data-testid="fb-lifecycle">
        <div className="sec-head"><h2>生命周期</h2><span className="sub">候选 → 批准 → 生效 → 回滚</span><span className="right mini">窗口内</span></div>
        <div className="life-board">
          {steps.map((k, i) => {
            const v = boardVal(k);
            return (
              <div className={`step ${stepCls[k]}`} data-testid={`fb-board-${k}`} key={k}>
                <div className="step-no">0{i + 1}</div><div className="step-label">{columns.find((c) => c.key === k)?.label ?? k}</div>
                <div className="step-v">{v === null ? '不可核算' : v.toLocaleString('zh-CN')}{v === null ? null : <span className="unit">条</span>}</div>
                <div className="step-sub">{stepSub[k]}</div>
              </div>
            );
          })}
        </div>
        <div className="hint" data-testid="fb-life-window-note">
          口径：候选/阻断来自同一次只读演算（全量候选，含派生记录，不受窗口裁剪）；
          批准/生效/回滚来自窗口内的生命周期审计。四列不混算，也不把累计值当窗口值。
        </div>
        <div className="card" data-testid="fb-life-candidates">
          <div className="sec-head"><h3>候选明细</h3><span className="sub">{lifecycleProposals.length} 条</span></div>
          {lifecycleProposals.length === 0 ? <div className="empty-block">当前 plan 无候选：三类派生规则均未成立，非「未加载」</div> : (
            <table className="tbl">
              <thead><tr><th>动作</th><th>阶段</th><th>风险</th><th>目标</th><th>证据</th><th>理由</th></tr></thead>
              <tbody>
                {pagedCandidates.items.map((p) => (
                  <tr key={p.proposal_id} data-testid="fb-life-row">
                    <td>{p.action}</td><td>{p.stage}</td><td>{p.risk}</td>
                    <td>{p.target_reflection_id ?? p.mem_id}</td>
                    <td>{p.evidence_count}</td><td>{p.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {lifecycleProposals.length > 0 && (
            <div className="card-ft" data-testid="fb-life-cand-foot">
              <span>显示 <b>{pagedCandidates.total ? (pagedCandidates.page - 1) * pagedCandidates.pageSize + 1 : 0}–{Math.min(pagedCandidates.page * pagedCandidates.pageSize, pagedCandidates.total)}</b> / 共 <b>{pagedCandidates.total}</b> 条</span>
              <PageNav
                paged={pagedCandidates}
                onPage={(page) => setCandPager((p) => ({ ...p, page }))}
                onPageSize={(pageSize) => setCandPager({ page: 1, pageSize })}
              />
            </div>
          )}
        </div>
        <div className="life-grid">
          <section className="card">
            <div className="card-hd"><b>档位分布</b><span className="mini">{total.toLocaleString('zh-CN')} 条</span></div>
            <div className="dist">
              {snap.lifecycle.map((d) => (
                <div className="dist-row" key={d.cls}>
                  <span className="dist-label">{DECAY_LABEL[d.cls] ?? d.cls}</span>
                  <span className="dist-track"><i className={`dist-bar ${d.cls}`} style={{ width: `${Math.round((d.count / max) * 100)}%` }} /></span>
                  <span className="dist-count">{d.count.toLocaleString('zh-CN')}</span>
                </div>
              ))}
              <div className="dist-total">合计 {total.toLocaleString('zh-CN')} 条 · 含衰减与反馈降档</div>
            </div>
          </section>
          <section className="card">
            <div className="card-hd"><b>保护与审批</b>{!sigKnown ? <span className="badge plain">暂无审批</span> : board.signature.unsigned ? <span className="badge warn">未签名 {board.signature.unsigned}</span> : <span className="badge ok">已覆盖</span>}</div>
            <div className="guard">
              <div className="guard-row"><span className="k">保护阻断</span><span className="v warn">{board.blocked}</span></div>
              <div className="guard-row"><span className="k">版本冲突</span><span className="v bad">{board.conflict}</span></div>
              <div className="guard-row"><span className="k">审批签名</span><span className="v">{sigKnown ? `${board.signature.signed} / ${sigTotal}` : '不可核算'}</span></div>
              <div className="sig"><div className="sig-top"><span>签名覆盖</span><b>{sigKnown ? `${sigPct}%` : '不可核算'}</b></div><div className="sig-track"><i style={{ width: `${sigPct}%` }} /></div>
                <div className="sig-note">{!sigKnown ? '暂无审批记录' : board.signature.unsigned ? '未开启强制签名' : '全部带审批签名'}</div></div>
            </div>
          </section>
        </div>
        <div className="policy-bar">
          <div className="policy-title"><b>当前策略</b><span className={`badge ${snap.policy.source === 'growth:v1' ? 'ok' : 'warn'}`}>{snap.policy.source === 'growth:v1' ? '已保存' : '默认值'}</span></div>
          <div className="policy-items">
            <div className="policy-item">反馈降档<b>{snap.policy.enabled ? '已启用' : '未启用'}</b></div>
            <div className="policy-item">窗口<b>{snap.policy.windowDays} 天</b></div>
            <div className="policy-item">阈值<b>{snap.policy.rejectDowngradeThreshold} 次拒绝</b></div>
            <div className="policy-item">进化<b>{MODE_LABEL[snap.policy.evolutionMode] ?? snap.policy.evolutionMode}</b></div>
          </div>
          <div className="policy-detail"><button className="text-btn" type="button" onClick={() => setPolicyOpen((v) => !v)}>{policyOpen ? '收起' : '详情 →'}</button></div>
        </div>
        {policyOpen && (
          <div className="policy-panel" data-testid="fb-policy">
            <div className="pp-hd">策略明细<button className="text-btn muted" type="button" onClick={() => setPolicyOpen(false)}>收起</button></div>
            <div className="pp-grid">
              <div className="pp-row"><span className="k">来源</span><span className="v">{snap.policy.source === 'growth:v1' ? '已保存' : '默认值'}</span></div>
              <div className="pp-row"><span className="k">反馈降档</span><span className="v">{snap.policy.enabled ? '已启用' : '未启用'} · 窗口 {snap.policy.windowDays} 天 · 阈值 {snap.policy.rejectDowngradeThreshold} 次拒绝</span></div>
              <div className="pp-row"><span className="k">进化</span><span className="v">{MODE_LABEL[snap.policy.evolutionMode] ?? '只出建议'} · 不改配置</span></div>
              <div className="pp-row"><span className="k">召回权重</span><span className="v">新鲜度 {Number(snap.policy.weights.w_f ?? 0).toFixed(2)} · 重要性 {Number(snap.policy.weights.w_i ?? 0).toFixed(2)} · 置信度 {Number(snap.policy.weights.w_c ?? 0).toFixed(2)} · 访问热度 {Number(snap.policy.weights.w_a ?? 0).toFixed(2)}</span></div>
              {/* 2026-12-05 口径变更：四分量从「乘性主权重」降为「门控微调」——不改文案就是虚假承诺 */}
              <div className="pp-row"><span className="k">这些权重的作用</span><span className="v">只做门控微调：相关性决定排序，四分量在 ±10% 内改写近似同分的条目</span></div>
              <div className="pp-row"><span className="k">净化</span><span className="v">{snap.purification.error ? `不可用：${snap.purification.error}` : `扫描 ${snap.purification.scanned ?? '未记录'} · 迁移 ${snap.purification.migrated ?? '未记录'} · 摘要 ${snap.purification.summariesCreated ?? '未记录'} · 合并 ${snap.purification.mergedOriginals ?? '未记录'} · 压缩 ${snap.purification.compressed ?? '未记录'}`}</span></div>
            </div>
          </div>
        )}
      </section>
    );
  }

  function echoLoop() {
    const loop = snap?.echoLoop;
    if (!loop) return <div className="empty-block">回显闭环读数不可用：账本未返回。</div>;
    const pagedActions = paginate(loop.actions, actionPager);
    const items: Array<{ key: string; label: string; m: MetricValue; target: string }> = [
      { key: 'receipt_coverage', label: '回执覆盖率', m: loop.receiptCoverage, target: '≥90%' },
      { key: 'zero_click', label: '零点击标签占比', m: loop.zeroClickShare, target: '≥80%' },
      { key: 'independent', label: '独立信号占比', m: loop.independentShare, target: '≥30%' },
      { key: 'reask', label: '重问率', m: loop.reaskRate, target: '≤5%' },
      { key: 'correction', label: '纠错率', m: loop.correctionRate, target: '≤3%' },
      { key: 'purify_t1', label: '净化吞吐（7 天 T1）', m: loop.purificationThroughput, target: '≥1 次' },
      { key: 'auto_rollback', label: '自动回滚率', m: loop.autoRollbackRate, target: '≤5%' },
      { key: 'mistouch', label: '误伤（受保护被自动改动）', m: loop.mistouch, target: '= 0' },
      { key: 'revival', label: '复活成功率（满 30 天）', m: loop.revivalSuccessRate, target: '≥50%' },
      { key: 'audit_bytes', label: '审计日增体积', m: loop.auditDailyBytes, target: '≤2MB/日' },
    ];
    const fmtBytes = (n: number) => (n >= 1_048_576 ? `${(n / 1_048_576).toFixed(2)} MB` : `${(n / 1024).toFixed(1)} KB`);
    const fmtMetric = (m: MetricValue, key?: string) => (m.value === null
      ? '不可核算'
      : m.unit === 'percent'
        ? `${m.value}%`
        : key === 'audit_bytes' ? fmtBytes(m.value) : m.value.toLocaleString('zh-CN'));
    const stateLabel: Record<string, string> = {
      ok: '可信', verify: '待核', conflict: '冲突', empty: '未命中', degraded: '降级', stale: '疑似过时',
    };
    return (
      <section className="section" data-testid="fb-echo">
        <div className="sec-head"><h2>回显闭环</h2><span className="sub">ERP-1 · 近 {loop.receiptWindowHours}h 回执 / 近 {snap?.windowDays ?? FEEDBACK_WINDOW_DAYS} 天标签与动作</span></div>
        <div className="kpis" data-testid="fb-echo-kpis">
          {items.map((x) => (
            <article className="kpi" key={x.key} data-status={x.m.quality === 'unavailable' ? 'muted' : 'ok'} data-testid={`fb-echo-${x.key}`}>
              <div className="kpi-top"><span className="kpi-label">{x.label}</span>{qualityTag(x.m.quality)}</div>
              <div className="kpi-value">{fmtMetric(x.m, x.key)}</div>
              <div className="kpi-foot"><span className="kpi-target">目标 {x.target}</span><span className="mini">{x.m.source}</span></div>
              {x.m.reason ? <div className="kpi-detail">原因：{x.m.reason}</div> : null}
            </article>
          ))}
        </div>
        <div className="card" style={{ marginTop: 12 }} data-testid="fb-echo-states">
          <div className="card-hd"><b>六态分布</b><span className="mini">{loop.stateTotal > 0 ? `${loop.stateTotal} 次已判态召回` : `当前文风 ${loop.echoStyle} · 窗口内暂无判态记录`}</span></div>
          {loop.stateTotal === 0
            ? (
              <div className="metrics-empty">
                {loop.echoStyle === 'glance-v2'
                  ? '当前回显文风为 glance-v2，但窗口内账本没有 echo_state 记录（可能尚未产生或已过期归档）；有记录后会按召回累计。'
                  : '当前回显文风为 classic（只出七段、不判六态）；在参数页切到 glance-v2 后这里会按召回累计。'}
              </div>
            )
            : (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, padding: 12 }}>
                {loop.states.map((s) => (
                  <div key={s.state} className="pp-row" style={{ minWidth: 120 }}>
                    <span className="k">{stateLabel[s.state] ?? s.state}</span>
                    <span className="v">{s.count} 次</span>
                  </div>
                ))}
              </div>
            )}
        </div>
        <div className="card" style={{ marginTop: 12 }} data-testid="fb-echo-actions">
          <div className="card-hd"><b>自动动作流水</b><span className="mini">T0/T1 已执行、影子与候选；撤销按审计 rollback_plan 恢复{loop.lifecycleAuto.t1 === 'shadow' ? ' · 当前 T1=影子档（只观察不执行）' : ''}</span></div>
          {loop.actions.length === 0
            ? <div className="metrics-empty">近 {snap?.windowDays ?? FEEDBACK_WINDOW_DAYS} 天没有自动动作或冲突候选。</div>
            : (
              <>
                <table className="tbl" data-testid="fb-action-table">
                  <thead><tr><th>时间</th><th>动作</th><th>档位</th><th>状态</th><th>对象</th><th>备注 / 撤销</th></tr></thead>
                  <tbody>
                    {pagedActions.items.map((a) => {
                      const canUndo = a.status === 'applied' && a.undo_until !== null && a.undo_until > Date.now();
                      return (
                        <tr key={`${a.proposal_id}-${a.ts}`} data-testid={`fb-action-${a.proposal_id}`}>
                          <td>{stamp(a.ts)}</td>
                          <td title={a.action}>{zhOr(ACTION_KIND_ZH, a.action || '未记录')}</td>
                          <td>{a.tier || '审计未记录档位'}</td>
                          <td title={a.status}>{zhOr(ACTION_STATUS_ZH, a.status)}</td>
                          <td className="mono">{a.mem_id || '审计未记录对象'}</td>
                          <td>
                            {a.reason || ''}
                            {canUndo ? (
                              <button
                                className="btn ghost sm" type="button" style={{ marginLeft: 8 }}
                                data-testid={`fb-undo-${a.proposal_id}`}
                                onClick={async () => {
                                  try {
                                    const r = await undoLifecycleAction(a.proposal_id);
                                    uiLog('ui', 'feedback-loop:undo', { proposal_id: a.proposal_id, status: r.status });
                                    await load();
                                  } catch (err) {
                                    setError(err instanceof Error ? err.message : String(err));
                                  }
                                }}
                              >撤销</button>
                            ) : null}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                <div className="card-ft" data-testid="fb-action-foot">
                  <span>显示 <b>{pagedActions.total ? (pagedActions.page - 1) * pagedActions.pageSize + 1 : 0}–{Math.min(pagedActions.page * pagedActions.pageSize, pagedActions.total)}</b> / 共 <b>{pagedActions.total}</b> 条</span>
                  <PageNav
                    paged={pagedActions}
                    onPage={(page) => setActionPager((p) => ({ ...p, page }))}
                    onPageSize={(pageSize) => setActionPager({ page: 1, pageSize })}
                  />
                </div>
              </>
            )}
        </div>
      </section>
    );
  }

  function metrics() {
    return (
      <section className="section" data-testid="fb-metrics">
        <div className="sec-head"><h2>指标明细</h2><span className="sub">{counts.total} 项验收</span>
          <span className="right"><span className="mini">{counts.ok} 达标 · {counts.attention} 需关注 · {counts.muted} 不可核算</span>
            <button className="text-btn" type="button" onClick={() => {
              const any = Object.values(openKeys).some(Boolean);
              if (any) setOpenKeys({});
              else setOpenKeys(Object.fromEntries(decorated.map((m) => [m.key, true])));
            }}>{Object.values(openKeys).some(Boolean) ? '收起全部' : '展开全部'}</button></span></div>
        <div className="metric-toolbar"><div className="seg" aria-label="按状态筛选">
          {([['all', '全部'], ['ok', '达标'], ['attention', '需关注'], ['unavailable', '不可核算']] as const).map(([k, label]) => (
            <button type="button" key={k} className={filter === k ? 'on' : ''} onClick={() => setFilter(k)} data-testid={`fb-filter-${k}`}>
              {label}<b>{k === 'all' ? counts.total : k === 'ok' ? counts.ok : k === 'attention' ? counts.attention : counts.muted}</b>
            </button>
          ))}
        </div></div>
        {/* 2026-12-06（用户）：指标明细由竖排表格行改为卡片网格，一行 5 张（≤820→3 列、≤560→2 列）。
            卡面 = 指标名 + 状态徽标 + 当前值 + 目标 + 质量标签；点卡片就地展开口径与数据源。 */}
        <div className="metrics mcards">
          {filtered.length === 0 ? <div className="metrics-empty">没有匹配的指标。</div> : filtered.map((m) => {
            const open = !!openKeys[m.key];
            return (
              <div
                className={`fb-mcard ${open ? 'open' : ''}`}
                data-testid={`fb-metric-${m.key}`}
                key={m.key}
                role="button"
                tabIndex={0}
                aria-expanded={open}
                onClick={() => setOpenKeys((prev) => ({ ...prev, [m.key]: !prev[m.key] }))}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpenKeys((prev) => ({ ...prev, [m.key]: !prev[m.key] })); }
                }}
              >
                <div className="fmc-top">
                  <span className="mt-name" title={m.label}>{m.label}</span>
                  <span className={`mt-status ${m.tone}`}><span className="dot" />{STATUS_LABEL[m.tone]}</span>
                </div>
                <div className="fmc-value">{fmt(m.key, m.metric.value, m.metric.unit)}</div>
                <div className="fmc-meta">
                  <span className="fmc-target">目标 {m.target}</span>
                  <span className="mt-quality">{qualityTag(m.metric.quality)}</span>
                </div>
                <div className="mt-detail"><div className="mt-detail-inner">
                  <div className="mt-note">{m.note}{m.metric.reason ? <div className="mt-reason">原因：{m.metric.reason}</div> : null}</div>
                  <div className="mt-source"><b>数据源</b>{m.metric.source}<div style={{ marginTop: 4 }}><b>质量</b>{qualityTag(m.metric.quality)}</div></div>
                </div></div>
              </div>
            );
          })}
        </div>
        <p className="fl-foot" style={{ marginTop: 10, color: 'var(--dim)', fontSize: 10 }}>
          覆盖率 = 有反馈的召回 / 全部召回；明确反馈只数人工给出的判定；净化只读。
        </p>
      </section>
    );
  }

  return (
    <div className="p7-page fb7-page" data-testid="fb-page">
      <div className="page">
        <div className="page-head">
          <div>
            <h1>反馈看板</h1>
            <div className="page-sub">
              <span className={`live ${busy ? 'wait' : error ? 'bad' : ''}`} />
              <span>{busy ? '读取中' : error ? '读取失败' : `近 ${snap?.windowDays ?? FEEDBACK_WINDOW_DAYS} 天`}</span>
              <span className="sep" /><span>更新 <b className="mono">{generated}</b></span>
              <span className="sep" /><span>{summaryText}</span>
              <span className="sr-only" data-testid="fb-summary">{summaryText} · {counts.total} 项</span>
            </div>
          </div>
          <div className="ph-actions">
            <button className="btn ghost" type="button" data-testid="fb-rules-btn" aria-expanded={rulesOpen} onClick={() => setRulesOpen((v) => !v)}>口径</button>
            <button className="iconbtn" type="button" title="刷新" aria-label="刷新" data-testid="fb-refresh" onClick={() => void load()} disabled={busy}>↻</button>
            {rulesOpen && (
              <div className="pop" role="dialog" aria-label="统计口径" data-testid="fb-rules">
                <div className="pop-hd">统计口径 <button className="iconbtn close" type="button" aria-label="关闭" onClick={() => setRulesOpen(false)}>×</button></div>
                <div className="pop-row"><span className="k">窗口</span><span className="v">近 {snap?.windowDays ?? FEEDBACK_WINDOW_DAYS} 天 · 与生长窗口同源 · 本机账本只读</span></div>
                <div className="pop-row"><span className="k">覆盖率</span><span className="v">归因召回 / 全部召回</span></div>
                <div className="pop-row"><span className="k">明确反馈</span><span className="v">只数人工判定；自动采信只算弱信号</span></div>
                <div className="pop-row"><span className="k">不可核算</span><span className="v">分母为 0 或缺账本；不补 0</span></div>
                <div className="pop-row"><span className="k">批准列</span><span className="v">带审批痕迹的执行尝试，含后续被阻断</span></div>
                <div className="pop-row"><span className="k">净化</span><span className="v">只演算，不落库</span></div>
              </div>
            )}
          </div>
        </div>
        {!error && !busy && snap && counts.attention > 0 && (
          <div className="hint" data-testid="fb-attention" role="status">
            需关注 {counts.attention} 项：{attention.slice(0, 3).map((m) => `${m.label}（${m.note}）`).join('；')}
            {attention.length > 3 ? `；其余 ${attention.length - 3} 项见指标明细` : ''}
          </div>
        )}
        <div className="tabs" role="tablist" aria-label="反馈看板视图" data-testid="fb-tabs">
          {([['overview', '总览', ''], ['lifecycle', '生命周期', boardVal('applied')], ['echo', '回显闭环', snap?.echoLoop?.stateTotal ?? null], ['metrics', '指标明细', counts.total]] as const).map(([id, label, badge]) => (
            <button key={id} type="button" role="tab" className={`tab${tab === id ? ' active' : ''}`} aria-selected={tab === id}
              data-testid={`fb-tab-${id}`} onClick={() => setTab(id as Tab)} disabled={busy || !!error}>
              {label}{badge !== '' ? <span className="num" data-testid={id === 'lifecycle' ? 'fb-tab-life-count' : undefined}>{badge === null ? '未计' : badge}</span> : null}
            </button>
          ))}
        </div>

        {error && <div className="empty-block" data-testid="fb-error"><div className="ec">!</div><b>反馈读数不可用</b><span>账本未返回读数；未显示估算值。</span><span className="code">{error}</span><button className="btn primary sm" type="button" data-testid="fb-retry" onClick={() => void load()}>重试</button></div>}
        {!error && busy && <div className="skel-card" data-testid="fb-loading"><div className="skel"><i /><i /><i /><i /><i /><i /></div><div className="skel-kpis"><i /><i /><i /><i /></div></div>}
        {!error && !busy && snap && tab === 'overview' && overview()}
        {!error && !busy && snap && tab === 'lifecycle' && lifecycle()}
        {!error && !busy && snap && tab === 'echo' && echoLoop()}
        {!error && !busy && snap && tab === 'metrics' && metrics()}
      </div>
    </div>
  );
}
