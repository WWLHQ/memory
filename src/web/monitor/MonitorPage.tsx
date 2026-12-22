// 监控告警页（REQ-006 / P6 · 设计稿 按功能重构：总览 / 指标 / 告警 / 后台任务）
// 数据真相 = 内核账本 + 主进程拨测/队列/备份：指标实算；无口径显「暂无数据」；
// 当前指标阈值告警与账本 monitor_alert 同时展示，实时项明确标「当前指标」，不冒充审计历史。
// 内核读不到 → 三态加载：显示原因 + 重试，绝不渲染成「账本为空」。
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { ALL_AGENTS_OPTION } from './options.ts';
import {
  attentionFromMetrics, filterAlerts, levelBadge, metricValueLabel,
} from './logic.ts';
import { operationLabel, summarizeOperations } from './operationState.ts';
import { loadRealMonitorData, type RealMonitor } from './useMonitorReal.ts';
import { useMonitorMirror } from './useMonitorMirror.ts';
import { KernelLoadError, useKernelLoad } from '../shared/kernelLoad.tsx';
import { useHostTheme } from '../shared/hostTheme.ts';
import { MetricGrid } from './MetricGrid.tsx';
import { AlertTimeline } from './AlertTimeline.tsx';
import type { AlertItem, AttentionItem, MetricCard, MonitorFilter } from './types.ts';

const WINDOW_LABEL = { '1h': '近 1 小时', '24h': '近 24 小时', '7d': '近 7 天' } as const;
const LEVEL_OPTIONS: { value: MonitorFilter['level']; label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'warn', label: '告警' },
  { value: 'crit', label: '严重' },
];

function clock(ts: string | number): string {
  const t = typeof ts === 'number' ? ts : Date.parse(ts);
  if (!Number.isFinite(t)) return '未记录';
  return new Date(t).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
}
function clockSec(ts: number): string {
  return new Date(ts).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
}
function byMetric(cards: MetricCard[], metric: string): MetricCard | undefined {
  return cards.find((c) => c.metric === metric);
}
function statusCls(s: string): string {
  return s === 'failed' ? 'bad' : s === 'succeeded' ? 'ok' : 'info';
}

export function MonitorPage({ load = loadRealMonitorData }: { load?: () => Promise<RealMonitor> } = {}) {
  useHostTheme();
  const [filter, setFilter] = useState<MonitorFilter>({ level: 'all', window: '24h', agent: 'all' });
  const [tab, setTab] = useState<'overview' | 'metrics' | 'alerts' | 'tasks'>('overview');
  const [allTasks, setAllTasks] = useState(false);
  const [lastRefresh, setLastRefresh] = useState('');
  const [exported, setExported] = useState(false);
  useMonitorMirror(filter);
  const ledger = useKernelLoad<RealMonitor>('monitor', load);
  const { phase, data: real, error: loadError, retry } = ledger;

  useEffect(() => {
    if (phase === 'ok') setLastRefresh(new Date().toLocaleTimeString('zh-CN', { hour12: false }));
  }, [phase, real]);

  const cards = real?.metrics ?? [];
  const summary = real?.summary;
  const alertsAll = real?.alerts ?? [];
  const alerts = filterAlerts(alertsAll, filter);
  // 依赖清理：cards 是 `real?.metrics ?? []` 的每渲染新数组，依赖改放 real?.metrics 稳定引用
  const attention = useMemo(() => attentionFromMetrics(real?.metrics ?? []), [real?.metrics]);
  const operations = real?.operations ?? [];
  const opEntries = real?.operationEntries ?? [];
  const shownOps = allTasks ? opEntries : opEntries.slice(0, 8);
  const opSummary = summarizeOperations(operations);
  const failedAttention = attention.filter((a) => a.level === 'crit').length;
  const sampled = cards.filter((c) => c.value !== '未取数' || c.parts).length;
  // 空账本：连拨测/后台操作都没有真实样本时才收起总览；有主进程真实读数则照常展示。
  const probeKnown = !!summary?.[0] && summary[0].v !== '暂无数据';
  const ledgerEmpty = !!real && real.memCount === 0 && real.auditCount === 0
    && alertsAll.length === 0 && operations.length === 0 && !probeKnown;

  const refresh = () => { setLastRefresh(''); retry(); };
  const exportDiagnostics = () => {
    if (!real) return;
    const payload = {
      generated_at: new Date().toISOString(),
      source: 'monitor-page',
      counts: { memories: real.memCount, audits: real.auditCount, metrics: cards.length },
      metrics: real.metrics,
      summary: real.summary ?? [],
      alerts: real.alerts,
      operations: real.operationEntries ?? [],
      recallActivity: real.recallActivity ?? null,
    };
    try {
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `monitor-diagnostics-${Date.now()}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setExported(true);
      window.setTimeout(() => setExported(false), 1600);
    } catch {
      setExported(false);
    }
  };
  const openTarget = (target: AttentionItem['target']) => {
    if (target === 'security') { window.location.href = '/security.html'; return; }
    if (target === 'dispute') { window.location.href = '/dispute.html'; return; }
    setTab(target);
  };
  const openAlert = (a: AlertItem) => {
    if (a.live && a.target) openTarget(a.target);
    else if (a.request_id) window.location.href = `/audit.html?request_id=${encodeURIComponent(a.request_id)}`;
    else if (a.memory_id) window.location.href = `/memory.html?mem_id=${encodeURIComponent(a.memory_id)}`;
  };

  const flow = (label: string, c: MetricCard | undefined) => {
    const good = c && c.level === 'ok' && c.value !== '未取数';
    return <span className={`s ${good ? 'ok' : 'warn'}`}><i />{label}</span>;
  };
  const collector = byMetric(cards, '采集器');
  const backup = byMetric(cards, '最近备份');
  const checksum = byMetric(cards, '哈希校验失败');
  const flowText = (c: MetricCard | undefined, prefix: string) => {
    if (!c || c.value === '未取数') return `${prefix}未取数`;
    if (c.metric === '最近备份' && typeof c.value === 'number') return `${prefix}${c.value} 天前`;
    if (c.metric === '哈希校验失败') return `校验 ${c.value} 异常`;
    return `${prefix}${c.value}`;
  };

  const head = (
    <div className="page-head" data-testid="monitor-head">
      <div>
        <h1>监控告警</h1>
        <div className="page-sub">
          <span className={`live${phase === 'error' ? ' bad' : phase === 'loading' ? ' wait' : ''}`} />
          <span>本机账本实读</span>
          <span className="sep" /><span>窗口 <b>{WINDOW_LABEL[filter.window]}</b></span>
          <span className="sep" /><span>最后刷新 <b>{lastRefresh || '读取中'}</b></span>
          <span className="sep" /><span>无数据显「暂无数据」</span>
        </div>
      </div>
      <div className="ph-actions">
        <button type="button" className="btn ghost" data-testid="monitor-export" onClick={exportDiagnostics} disabled={!real}>
          {exported ? '已导出' : '导出诊断'}
        </button>
        <button type="button" className="btn" data-testid="monitor-refresh" onClick={refresh}>刷新</button>
      </div>
    </div>
  );

  const shell = (inner: ReactNode) => (
    <div className="p5-page mon-page" data-testid="monitor-page">
      <div className="mon-scroll"><div className="mon-main"><div className="af-stack">{inner}</div></div></div>
    </div>
  );

  if (phase === 'loading') {
    return shell(<>{head}<div className="card"><div className="card-bd"><div className="note">正在读取本机数据…</div></div></div></>);
  }
  if (phase === 'error') {
    return shell(<>{head}<KernelLoadError what="读取监控账本" error={loadError} onRetry={refresh} /></>);
  }

  const overview = ledgerEmpty ? (
    <section className="card" data-testid="monitor-empty">
      <div className="empty">
        <div className="ec">0</div><b>账本为空，暂无监控数据</b>
        <span>写入或检索一次后开始统计。</span>
        <button type="button" className="btn sm mt10" onClick={() => { window.location.href = '/write.html'; }}>去写入第一条</button>
      </div>
    </section>
  ) : (
    <>
      <div className="health-strip" data-testid="monitor-health">
        <span className={`badge ${failedAttention ? 'bad' : attention.length ? 'warn' : sampled ? 'ok' : ''}`}>
          <span className="dot" />{failedAttention ? '存在严重项' : attention.length ? '需要关注' : sampled ? '整体可控' : '暂无数据'}
        </span>
        <span className={`badge ${attention.length ? 'warn' : sampled ? 'ok' : ''}`}>{sampled ? `${attention.length} 项需关注` : '尚无真实样本'}</span>
        <span className="mini">当前指标与拨测结果</span>
        <div className="right">
          <span className="status-flow">
            {flow(flowText(collector, '采集器 '), collector)}
            {flow(flowText(backup, '备份 '), backup)}
            {flow(flowText(checksum, ''), checksum)}
          </span>
        </div>
      </div>

      {summary && summary.length > 0 && (
        <div className="summary-grid" data-testid="monitor-summary">
          {summary.map((s) => (
            <article key={s.k} className={`summary${s.tone ? ` tone-${s.tone}` : ''}`} data-testid={`summary-${s.k}`}>
              <div className="k">{s.k}<span>{s.sub}</span></div>
              <div className="v">{s.v}{s.unit ? <em>{s.unit}</em> : null}</div>
              <div className="d">{s.d}</div>
            </article>
          ))}
        </div>
      )}

      {/* 四张卡片同一栅格：两列等宽 + 每行等高（grid-auto-rows:1fr），行/列边界全部对齐 */}
      <div className="mon-cards">
        <section className="card">
          <div className="card-hd">
            <h2>需要关注</h2>
            <span className={`badge ${failedAttention ? 'bad' : attention.length ? 'warn' : 'ok'}`}>
              {attention.length ? `${attention.length} 项` : '无异常'}
            </span>
            <div className="right"><button type="button" className="btn xs ghost" onClick={() => setTab('alerts')}>全部告警</button></div>
          </div>
          <div className="card-bd">
            {attention.length === 0 ? (
              <div className="empty sm"><div className="ec">{sampled ? '✓' : '0'}</div><b>{sampled ? '暂无需要关注' : '暂无可判断指标'}</b><span>{sampled ? '已采集且可判定的指标未越阈值；未采样项不视为正常，见指标页。' : '等待真实样本。'}</span></div>
            ) : (
              <div className="attention">
                {attention.slice(0, 3).map((a) => (
                  <div className="ar" key={a.id}>
                    <span className={`ai ${a.level === 'crit' ? 'bad' : ''}`}>!</span>
                    <div><b>{a.title}</b><span>{a.detail}</span></div>
                    <span className="val">{a.value}</span>
                    <button type="button" className="btn xs ghost" onClick={() => openTarget(a.target)}>{a.action}</button>
                  </div>
                ))}
              </div>
            )}
          </div>
          <div className="card-ft"><span>按阈值排序，只列有真实数据的项</span><span className="right">共 {attention.length} 项</span></div>
        </section>

        <section className="card">
          <div className="card-hd">
            <h2>近 24 小时召回</h2>
            <span className="mini">{real?.recallActivity?.total ?? 0} 次</span>
            <div className="right"><span className={`badge ${real?.recallActivity?.withHits ? 'ok' : ''}`}>{real?.recallActivity?.withHits ?? 0} 次有命中</span></div>
          </div>
          <div className="card-bd">
            {!real?.recallActivity || real.recallActivity.total === 0 ? (
              <div className="empty sm"><div className="ec">0</div><b>暂无召回记录</b><span>有检索后按小时显示。</span></div>
            ) : (
              <>
                <div className="activity" aria-label="近 24 小时每小时召回次数">
                  {real.recallActivity.buckets.map((b, i) => (
                    <div key={i} className={`ab${b.count > 0 ? ' on' : ''}`}><i style={{ height: `${Math.max(2, Math.round((b.count / Math.max(...real.recallActivity!.buckets.map((x) => x.count))) * 100))}%` }} /></div>
                  ))}
                </div>
                <div className="activity-x">
                  {[0, 4, 8, 12, 16, 20, 23].map((i) => <span key={i}>{real.recallActivity!.buckets[i]?.label ?? ''}</span>)}
                </div>
                <div className="row mt10">
                  <span className="mini">命中率 {real.recallActivity.hitRate === null ? '暂无数据' : `${real.recallActivity.hitRate}%`}{real.recallActivity.payloadMedian === null ? '' : ` · 注入中位数 ${real.recallActivity.payloadMedian} 字`}</span>
                  <span className="mini right">按小时聚合</span>
                </div>
              </>
            )}
          </div>
          <div className="card-ft"><span>来自真实召回审计；无记录的小时不补数</span></div>
        </section>

        <section className="card">
          <div className="card-hd">
            <h2>最近告警</h2><span className={`badge ${alertsAll.length ? 'warn' : 'ok'}`}>{alertsAll.length} 条</span>
            <div className="right"><button type="button" className="btn xs ghost" onClick={() => setTab('alerts')}>全部</button></div>
          </div>
          <div>
            {alertsAll.length === 0 ? (
              <div className="empty sm"><div className="ec">0</div><b>暂无告警</b><span>当前已采集指标未越阈值，且没有历史告警；未取数项不会被当作正常。</span></div>
            ) : alertsAll.slice(0, 3).map((a, i) => (
              <div className="alert-row" key={`${a.ts}-${i}`} data-level={a.level}>
                <span className="tm">{clock(a.ts)}</span>
                <span className={`badge ${a.level === 'crit' ? 'bad' : 'warn'}`}>{levelBadge(a.level)}</span>
                <div className="msg"><b>{a.message}</b><span>{a.live ? '当前指标' : (a.source ?? '告警审计')}{a.detail ? ` · ${a.detail}` : ''}</span></div>
                <div className="act"><button type="button" className="btn xs ghost" onClick={() => openAlert(a)}>处置</button></div>
              </div>
            ))}
          </div>
          <div className="card-ft"><span>按时间倒序；未取数项不当作正常</span><span className="right">共 {alertsAll.length} 条</span></div>
        </section>

        <section className="card">
          <div className="card-hd">
            <h2>后台任务</h2><span className={`badge ${opSummary.failed ? 'warn' : 'ok'}`}>{opSummary.failed ? '有失败' : '运行正常'}</span>
            <div className="right"><button type="button" className="btn xs ghost" onClick={() => setTab('tasks')}>明细</button></div>
          </div>
          <div className="card-bd">
            {operations.length === 0 ? (
              <div className="empty sm"><div className="ec">0</div><b>暂无后台操作</b><span>任务发生后出现。</span></div>
            ) : (
              <>
                <div className="task-stat" style={{ marginBottom: 8 }}>
                  <div className="t"><span>排队中</span><b>{opSummary.queued}</b></div>
                  <div className="t"><span>进行中</span><b>{opSummary.running}</b></div>
                  <div className="t"><span>已完成</span><b>{opSummary.succeeded}</b></div>
                  <div className="t"><span>失败</span><b style={{ color: 'var(--warn)' }}>{opSummary.failed}</b></div>
                </div>
                {opEntries.slice(0, 3).map((op) => (
                  <div className="recent-row" key={op.request_id}>
                    <span className={`dot`} style={{ background: op.status === 'failed' ? 'var(--warn)' : op.status === 'succeeded' ? 'var(--ok)' : 'var(--accent)' }} />
                    <b>{op.label}</b><span>{operationLabel(op.status)} · {clockSec(op.ts)}</span>
                  </div>
                ))}
              </>
            )}
          </div>
          <div className="card-ft"><span>排队中不算失败</span><span className="right">审计只读</span></div>
        </section>
      </div>
    </>
  );

  const metricsPanel = <MetricGrid cards={cards} />;

  const alertsPanel = (
    <section className="card">
      <div className="card-hd">
        <h2>告警时间线</h2><span className={`badge ${alertsAll.length ? 'warn' : 'ok'}`}>{alertsAll.length} 条</span>
        <span className="mini">{WINDOW_LABEL[filter.window]}</span>
        <div className="right">
          <div className="seg" role="group" aria-label="告警级别" data-testid="f-level">
            {LEVEL_OPTIONS.map((o) => (
              <button key={o.value} type="button" className={filter.level === o.value ? 'on' : ''} onClick={() => setFilter({ ...filter, level: o.value })}>{o.label}</button>
            ))}
          </div>
          <select className="select" style={{ width: 118, height: 27, fontSize: 11 }} data-testid="f-agent"
            value={filter.agent} onChange={(e) => setFilter({ ...filter, agent: e.target.value })}>
            {(real?.agentOptions ?? [ALL_AGENTS_OPTION]).map((a) => (
              <option key={a} value={a}>{a === ALL_AGENTS_OPTION ? '全部 Agent' : a}</option>
            ))}
          </select>
        </div>
      </div>
      <div className="card-bd" style={{ padding: '8px 10px', borderBottom: '1px solid var(--line)' }}>
        <div className="chips">
          {(['1h', '24h', '7d'] as const).map((w) => (
            <button key={w} type="button" className={`chip${filter.window === w ? ' on' : ''}`} data-testid={`f-window-${w}`}
              onClick={() => setFilter({ ...filter, window: w })}>{WINDOW_LABEL[w]}</button>
          ))}
          <span className="mini" data-testid="filter-hits">命中 {alerts.length} 条</span>
        </div>
      </div>
      {alertsAll.length === 0 ? (
        <div className="empty" data-testid="alerts-empty">
          <div className="ec">0</div><b>暂无告警</b><span>当前已采集指标未越阈值，且没有历史告警；未取数项不会被当作正常。</span>
        </div>
      ) : alerts.length === 0 ? (
        <div className="empty" data-testid="alert-empty">
          <div className="ec">0</div><b>当前筛选无告警</b><span>放宽时间窗或级别。</span>
          <button type="button" className="btn sm" onClick={() => setFilter({ level: 'all', window: '24h', agent: 'all' })}>清除筛选</button>
        </div>
      ) : (
        <AlertTimeline alerts={alerts} windowLabel={WINDOW_LABEL[filter.window]} onOpen={openAlert} showHead={false} />
      )}
      <div className="card-ft"><span>当前指标 + 告警审计</span><span className="right">点击可处置或查看审计</span></div>
    </section>
  );

  const refineOk = byMetric(cards, '精炼成功');
  const refineFail = byMetric(cards, '精炼失败');
  const refineWait = byMetric(cards, '精炼等待');
  const refineCard = (title: string, c: MetricCard | undefined, note: string, warn = false) => (
    <section className={`card${warn ? ' tone-warn' : ''}`}>
      <div className="card-hd"><h2>{title}</h2></div>
      <div className="card-bd">
        <div style={{ fontSize: 23, fontWeight: 650 }}>{c ? metricValueLabel(c) : '暂无数据'}</div>
        <div className="note mt8">{note}</div>
      </div>
    </section>
  );

  const taskKpis = [
    { k: '排队中', v: opSummary.queued, tone: '' },
    { k: '进行中', v: opSummary.running, tone: '' },
    { k: '已完成', v: opSummary.succeeded, tone: '' },
    { k: '失败', v: opSummary.failed, tone: opSummary.failed > 0 ? 'warn' : '' },
  ];

  const tasksPanel = (
    <>
      <div className="task-kpis" data-testid="operations-summary">
        {taskKpis.map((s) => (
          <section className="card" key={s.k}>
            <div className="card-bd task-kpi">
              <div className="mini">{s.k} </div>
              <div className={`task-num${s.tone ? ` tone-${s.tone}` : ''}`}>{s.v}<em>项</em></div>
            </div>
          </section>
        ))}
      </div>

      <section className="card" data-testid="operations-status">
        <div className="card-hd">
          <h2>后台操作状态</h2><span className="badge">近 24 小时</span>
          <div className="right"><span className="mini">排队中不算失败</span><button type="button" className="btn xs" onClick={refresh}>刷新</button></div>
        </div>
        <div className="card-bd">
          {opEntries.length === 0 ? (
            <div className="empty" data-testid="tasks-empty"><div className="ec">0</div><b>暂无后台操作记录</b><span>定时任务、精炼、合并或同步后出现。</span></div>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th style={{ width: '20%' }}>时间</th><th style={{ width: '20%' }}>操作</th><th style={{ width: '20%' }}>状态</th><th style={{ width: '20%' }}>对象</th><th style={{ width: '20%' }} className="act">详情</th></tr></thead>
                <tbody>
                  {shownOps.map((op) => (
                    <tr key={op.request_id} data-testid={`operation-${op.request_id}`}>
                      <td className="num">{clockSec(op.ts)}</td>
                      <td><b>{op.label}</b>{op.note ? <span className="mini"> · {op.note}</span> : null}</td>
                      <td><span className={`badge ${statusCls(op.status)}`}>{operationLabel(op.status)}</span></td>
                      <td className="mono" title={op.object ?? '未记录'}>{op.object ?? '未记录'}</td>
                      <td className="act"><a className="btn xs ghost" href={`/audit.html?request_id=${encodeURIComponent(op.request_id)}`}>查看</a></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
        <div className="card-ft"><span>从真实审计聚合，只读不改落盘</span><span className="right">
          {opEntries.length > 8
            ? <button type="button" className="btn xs ghost" data-testid="tasks-more" onClick={() => setAllTasks((v) => !v)}>
              {allTasks ? '收起' : `展开全部 ${opEntries.length} 条`}
            </button>
            : '失败与跳过分开'}
        </span></div>
      </section>

      <div className="grid-3 mt10">
        {refineCard('精炼成功', refineOk, refineOk?.parts ? `另有 ${refineOk.parts.skipped} 条跳过，不算失败。` : '暂无队列回执。')}
        {refineCard('精炼失败', refineFail, '可在上方列表查看失败对象与原因。', !!refineFail && refineFail.value !== '未取数' && refineFail.level !== 'ok')}
        {refineCard('精炼等待', refineWait, '超过 1,000 条会提醒。')}
      </div>
    </>
  );

  return shell(
    <>
      {head}
      <div className="tabs" role="tablist" aria-label="监控子页面">
        {([['overview', '总览'], ['metrics', '指标'], ['alerts', '告警'], ['tasks', '后台任务']] as const).map(([id, label]) => (
          <button key={id} type="button" className={`tab${tab === id ? ' active' : ''}`} role="tab" aria-selected={tab === id}
            data-testid={`mon-tab-${id}`} onClick={() => setTab(id)}>
            {label}
            {id === 'metrics' ? <span className="num">{cards.length}</span> : null}
            {id === 'alerts' ? <span className="num">{alertsAll.length}</span> : null}
          </button>
        ))}
      </div>

      <div hidden={tab !== 'overview'}>{overview}</div>
      <div hidden={tab !== 'metrics'}>{metricsPanel}</div>
      <div hidden={tab !== 'alerts'}>{alertsPanel}</div>
      <div hidden={tab !== 'tasks'}>{tasksPanel}</div>
    </>
  );
}
