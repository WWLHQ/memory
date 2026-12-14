// 首页总览工作台（STRATUM 1:1 复刻 · 设计真源 stratum-a-full.html pg-home）：
// af-head → L0/MCP 提示 → 效果四卡 → 双栏（左：图谱/近 1 小时召回/需要处理；右：运行状态/今日概览/TOKEN 节省率/补炼/MCP/引擎）→ 页脚端口行。
// 所有读数来自 loadOverview 单次真实取数：内核账本 / 审计 / 主进程 IPC（refine:state · mcp:clients · llm:config · dataRoot:get）/ /api/health。
// 读不到就显示「读不到 / 未取数 / —」并给原因，绝不用演示数或 0 冒充成功读数。
// 问账本问答框原为独立整页（assistant.html · src/web/assistant/AssistantPage.tsx）；2026-12-13 用户要求取消该页，本页也不渲染底部输入框。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  loadMcpPanel,
  loadOverview,
  loadSystemUsage,
  type OverviewSnapshot,
  type OverviewRefinePanel,
  type OverviewMcpPanel,
  type OverviewEnginePanel,
  type OverviewTokenPanel,
  type OverviewTodayPanel,
  type OverviewSystemUsage,
} from '../shell/overview.ts';
import { useHostTheme } from '../shared/hostTheme.ts';
import { formatSavedPct } from '../../core/memagent/savedPct.ts';
import { loadL0Write } from '../shell/statusbar.ts';
import { L0WriteUnlock } from '../shared/L0WriteUnlock.tsx';
import { currentSessionId } from '../shared/session.ts';
import { requestShellView } from '../shared/shellNavigate.ts';
import {
  deriveMcpSwitch, requestEnableMcpSwitch, MCP_SWITCH_POLL_MS,
  MCP_LAUNCH_HINT, MCP_MANUAL_HINT,
} from '../shared/mcpSwitch.ts';
import { McpSwitchAlert } from './McpSwitchAlert.tsx';
import { listMcpPending, markMcpPending, subscribeMcpPending } from '../shared/mcpPending.ts';
import { rebuildKernelForDataPlane } from '../kernel.ts';
import type { Gain } from '../../types/agentOnboard.ts';
import type { LayerGraph } from '../../core/memagent/layerGraph.ts';
import type { RawHomeFeed } from '../../home/dashboard.ts';
import '../shared/p0.css';
import './overviewPage.css';
import './homePage.css';

type RawAnomaly = NonNullable<RawHomeFeed['anomalies']>[number];

const LAYER_COLOR: Record<string, string> = {
  L0: 'var(--c-l0)', L1: 'var(--c-l1)', L2: 'var(--c-l2)', L3: 'var(--c-l3)',
  L4: 'var(--c-l4)', L5: 'var(--c-l5)', L6: 'var(--c-l6)',
};
const LAYER_SHORT: Record<string, string> = {
  L0: '原文', L1: '脱敏', L2: '摘要', L3: '得失', L4: '模式', L5: '洞察', L6: '索引',
};
/** 图谱几何（viewBox 760×352）：L6 投影索引居中为汇聚点，L1–L5 自正上方起顺时针均分环绕。
   所有坐标都是常量推导（无随机数、不依赖真实数据多少），数据只决定计数与是否命中所选筛选。 */
const GRAPH_CENTER = { x: 380, y: 176 };
const GRAPH_RING = { rx: 286, ry: 122 };
const GRAPH_HUB_R = 21;
const GRAPH_CORE_R = 38;
/** L1–L5 按顺时针排列在环上（角度自正上方 -90° 起，每层间隔 72°） */
const RING_LAYERS = ['L1', 'L2', 'L3', 'L4', 'L5'] as const;

const HUB_POS: Record<string, { x: number; y: number }> = (() => {
  const pos: Record<string, { x: number; y: number }> = { L6: GRAPH_CENTER };
  RING_LAYERS.forEach((layer, i) => {
    const rad = (-90 + i * 72) * (Math.PI / 180);
    pos[layer] = {
      x: Math.round((GRAPH_CENTER.x + GRAPH_RING.rx * Math.cos(rad)) * 10) / 10,
      y: Math.round((GRAPH_CENTER.y + GRAPH_RING.ry * Math.sin(rad)) * 10) / 10,
    };
  });
  return pos;
})();

/** 层 → L6 的辐条：从层枢边缘出发，箭头落在 L6 圆盘外沿（朝向随位置自动旋转） */
function spokeToCore(p: { x: number; y: number }): { x1: number; y1: number; x2: number; y2: number } {
  const dx = GRAPH_CENTER.x - p.x;
  const dy = GRAPH_CENTER.y - p.y;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  return {
    x1: p.x + ux * (GRAPH_HUB_R + 2),
    y1: p.y + uy * (GRAPH_HUB_R + 2),
    x2: GRAPH_CENTER.x - ux * (GRAPH_CORE_R + 9),
    y2: GRAPH_CENTER.y - uy * (GRAPH_CORE_R + 9),
  };
}

/** 环向相邻层箭头：L1→L2 … L4→L5，沿同一条椭圆轨道顺时针（与 L1–L5 环序一致）。
    端点按角度让出层枢半径，箭头贴轨道走，与指向 L6 的辐条在形态/走向上区分开。 */
const RING_PAD_DEG = 17;
const RING_ARCS = RING_LAYERS.slice(0, -1).map((from, i) => {
  const to = RING_LAYERS[i + 1];
  const pt = (deg: number) => {
    const rad = deg * (Math.PI / 180);
    return {
      x: Math.round((GRAPH_CENTER.x + GRAPH_RING.rx * Math.cos(rad)) * 10) / 10,
      y: Math.round((GRAPH_CENTER.y + GRAPH_RING.ry * Math.sin(rad)) * 10) / 10,
    };
  };
  const s = pt(-90 + i * 72 + RING_PAD_DEG);
  const e = pt(-90 + (i + 1) * 72 - RING_PAD_DEG);
  return {
    id: `${from}-${to}`,
    from,
    to,
    d: `M ${s.x} ${s.y} A ${GRAPH_RING.rx} ${GRAPH_RING.ry} 0 0 1 ${e.x} ${e.y}`,
  };
});

type Focus = 'all' | 'L2' | 'L3' | 'L4+';

function pad2(n: number): string { return String(n).padStart(2, '0'); }

/** UTC+08:00 本地时钟（用户可见时间统一东八区；审计 ts 是 epoch） */
function fmtLocal(ts: number): string {
  const d = new Date(ts + 8 * 3600_000);
  return `${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}`;
}

/** UTC+08:00 时分（召回表时间列） */
function fmtHm(ts: number): string {
  const d = new Date(ts + 8 * 3600_000);
  return `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`;
}

export interface HomeDerived {
  dateText: string;
  dataRootText: string;
  sessionText: string;
  /** 是否已登录：L0 写密钥类提示只在登录后出现（未登录先引导登录，不提前催解锁） */
  session: boolean;
  healthOk: boolean;
  gains: Gain[];
  graph: LayerGraph;
  anomalies: RawAnomaly[];
  /** 真实 L0 写入锁定类阻断（仅当账本异常里确有该条才显示，绝不编造） */
  l0Alert: string | null;
  /** 首页常驻提示：只要真实读到「写密钥未解锁」就为 true（不依赖是否有写入被拒） */
  l0WriteLocked: boolean;
  /** 写锁状态读不到（浏览器模式/IPC 失败）：不猜已解锁，也不误报未解锁 */
  l0WriteUnknown: boolean;
  /** 读不到只是启动冷启探针超时（暂态）：页面不提示「重读」，后台自动重试 */
  l0WritePending: boolean;
  /** 写锁已确认解锁（内核真值）：历史被挡类提示不再挂在首页（解锁后不该继续催解锁） */
  l0WriteResolved: boolean;
  l0WriteDetail: string | null;
}

/** 纯派生：把真实快照翻译成版式所需的字符串/列表（可单测、可做变异验证） */
export function deriveHomeView(s: OverviewSnapshot): HomeDerived {
  const anomalies = s.raw.anomalies ?? [];
  const l0 = anomalies.find((a) => a.level === 'error' && /L0|写密钥|锁定/.test(`${a.title} ${a.detail}`));
  return {
    dateText: fmtLocal(s.loadedAt),
    dataRootText: s.dataRoot.available
      ? (s.dataRoot.root ?? s.dataRoot.error ?? '数据根未返回')
      : (s.dataRoot.error ?? '非桌面壳：无数据根'),
    sessionText: s.session ? '已登录' : '未登录 · 只读',
    session: s.session === true,
    healthOk: s.health.status === 'ok',
    gains: s.effectGains,
    graph: s.graph,
    anomalies,
    l0Alert: l0 ? l0.title : null,
    // 锁状态是唯一真源：available+unlocked=false → 常驻提示；读不到 → 绝不冒充「已解锁」
    l0WriteLocked: s.l0Write?.available === true && s.l0Write.unlocked === false,
    l0WriteUnknown: !s.l0Write || s.l0Write.available !== true,
    l0WritePending: s.l0Write?.transient === true,
    // 已解锁 → 历史被挡异常（近 30 分钟聚合）不再当待办提示：解锁动作已经处理，内核会重放/重采
    l0WriteResolved: s.l0Write?.available === true && s.l0Write.unlocked === true,
    l0WriteDetail: s.l0Write?.detail ?? null,
  };
}

/** 效果证据五卡（真实账本聚合；空账本 = 未取数，不伪造演示数字）。
 *  版式对齐 design/ui/首页_插入总览模块_设计稿.html 的 .home-kpi；
 *  徽标只写可验证口径（累计/本机账本/估算/未取数），不写「近 30 天」等账本没有的窗口。
 *  第 5 卡「跨 Agent 复用」插在「按项目共享」与「模型成本节省」之间。 */
const KPI_TONE = ['', 'green', 'violet', '', 'amber'] as const;
const KPI_BADGE = ['全部', '累计', '本机账本', '本机账本', '估算'] as const;

function splitBig(big: string): { head: string; tail: string } {
  const m = big.match(/^([^\s]+)\s+(.+)$/);
  return m ? { head: m[1], tail: m[2] } : { head: big, tail: '' };
}

function KpiCard({ g, i }: { g: Gain; i: number }) {
  const unavailable = /未取数|未采样/.test(g.big);
  const { head, tail } = splitBig(g.big);
  const tone = KPI_TONE[i] ?? '';
  const badge = unavailable ? '未取数' : (KPI_BADGE[i] ?? '本机账本');
  const badgeTone = unavailable ? '' : i === 4 ? 'warn' : i < 2 ? 'ok' : '';
  return (
    <article className={`home-kpi ${tone}`.trim()} data-testid="home-gain-card">
      <div className="hk-top">
        <span className="hk-label">{g.title}</span>
        <span className={`badge ${badgeTone}`.trim()}>{badge}</span>
      </div>
      <div className={`hk-value${bigTooLong(head + tail) ? ' small' : ''}`}>
        <span>{head}</span>{tail ? <em>{tail}</em> : null}
      </div>
      <div className="hk-foot">
        <span title={g.desc.replace(/<[^>]+>/g, '')}>{g.src}</span>
        <button className="right trace" type="button" onClick={() => requestShellView('audit')}>审计</button>
      </div>
    </article>
  );
}

function bigTooLong(s: string): boolean {
  return s.length > 13;
}

/** 首页「需要处理」行：全部由真实待办/异常/L0 锁状态派生，没有就显示空态。 */
interface WorkItem {
  key: string;
  icon: string;
  tone: '' | 'bad' | 'warn';
  title: string;
  detail: string;
  badge: string;
  badgeTone: '' | 'bad' | 'warn';
  action: string;
  target: string;
}

function buildWorkItems(snap: OverviewSnapshot, view: HomeDerived): WorkItem[] {
  const out: WorkItem[] = [];
  const clip = (s: string, n = 64) => (s.length > n ? `${s.slice(0, n)}…` : s);
  if (view.session && view.l0WriteLocked) {
    out.push({
      key: 'l0', icon: '!', tone: 'bad', title: 'L0 写密钥未解锁',
      detail: '新的写入会先暂存 pending 队列，解锁后自动重放', badge: '高', badgeTone: 'bad',
      action: '解锁', target: 'security',
    });
  }
  for (const a of view.anomalies.slice(0, 2)) {
    out.push({
      key: `anom-${a.title}-${a.request_id}`,
      icon: a.level === 'error' ? '!' : '·',
      tone: a.level === 'error' ? 'bad' : 'warn',
      title: a.title,
      detail: clip(a.detail || (a.request_id ? `审计 ${a.request_id}` : '账本无链路')),
      badge: a.level === 'error' ? '高' : '提醒',
      badgeTone: a.level === 'error' ? 'bad' : 'warn',
      action: '查看', target: 'logs',
    });
  }
  const rawConflicts = snap.facts?.conflicts ?? 0;
  const queue = snap.conflictQueue;
  const pending = queue?.ok === true && queue.count !== null ? queue.count : null;
  if (pending !== null && pending > 0) {
    out.push({
      key: 'conflict', icon: '⚖', tone: '', title: `${pending} 条冲突待裁决`,
      detail: '与「冲突裁决」页同源，只计可成对、同项目的冲突', badge: '待办', badgeTone: '',
      action: '裁决', target: 'dispute',
    });
  } else if (pending === null && rawConflicts > 0) {
    out.push({
      key: 'conflict', icon: '⚖', tone: 'warn', title: `${rawConflicts} 条冲突标记`,
      detail: '裁决队列未取到；是否待裁决以「冲突裁决」页为准', badge: '未取数', badgeTone: 'warn',
      action: '查看', target: 'dispute',
    });
  }
  if (snap.pendingSync > 0) {
    out.push({
      key: 'sync', icon: '↻', tone: 'warn', title: `同步待回传 ${snap.pendingSync} 条`,
      detail: snap.sync?.wired ? '镜像尚未确认' : '尚无云端对账证据；可在同步页查看本机中枢队列并手动 push/pull',
      badge: '中', badgeTone: 'warn', action: '处理', target: 'sync',
    });
  }
  return out.slice(0, 4);
}

function WorkList({ snap, view }: { snap: OverviewSnapshot; view: HomeDerived }) {
  const items = buildWorkItems(snap, view);
  return (
    <section className="card" data-testid="home-worklist">
      <div className="card-hd">
        <h2>需要处理</h2>
        <span className={`badge ${items.length ? 'bad' : 'ok'}`}>{items.length}</span>
        <span className="right">
          <button className="btn xs" type="button" onClick={() => requestShellView('logs')}>全部 →</button>
        </span>
      </div>
      {items.length === 0
        ? <div className="home-empty"><b>当前没有需要处理的事项</b>账本里没有异常、冲突或待回传记录。</div>
        : (
          <div className="task-list">
            {items.map((it) => (
              <div className="task-row" key={it.key}>
                <span className={`task-ico ${it.tone}`.trim()}>{it.icon}</span>
                <div className="task-main"><b>{it.title}</b><span>{it.detail}</span></div>
                <span className={`badge ${it.badgeTone}`.trim()}>{it.badge}</span>
                <button className="btn xs" type="button" onClick={() => requestShellView(it.target)}>{it.action}</button>
              </div>
            ))}
          </div>
        )}
    </section>
  );
}

/** 近 1 小时召回表：query/hits/质量/层级/时间/溯源全部来自 recall 审计。 */
function RecallTable({ snap }: { snap: OverviewSnapshot }) {
  const rows = snap.recentRecalls ?? [];
  const hour = snap.facts?.recallHour ?? rows.length;
  const avg = rows.length > 0 ? (rows.reduce((s, r) => s + r.hits, 0) / rows.length).toFixed(1) : null;
  return (
    <section className="card" data-testid="home-recall-table">
      <div className="card-hd">
        <h2>近 1 小时召回</h2>
        <span className="badge">{snap.storageError ? '未取数' : `${hour} 次`}</span>
        <span className="right">
          <button className="btn xs" type="button" onClick={() => requestShellView('retrieval')}>全部召回 →</button>
        </span>
      </div>
      {rows.length === 0
        ? (
          <div className="home-empty">
            <b>{snap.storageError ? '账本读不到，召回记录暂不可用' : '近 1 小时没有召回'}</b>
            {snap.storageError ? snap.storageError : '有检索后自动出现在这里。'}
          </div>
        )
        : (
          <div className="table-wrap" style={{ overflowX: 'auto' }}>
            <table className="recall-table" aria-label="近 1 小时召回">
              <colgroup><col style={{ width: '37%' }} /><col style={{ width: '12%' }} /><col style={{ width: '12%' }} /><col style={{ width: '14%' }} /><col style={{ width: '12%' }} /><col style={{ width: '13%' }} /></colgroup>
              <thead><tr><th>查询</th><th>命中</th><th className="hide-sm">质量</th><th>层级</th><th className="hide-sm">时间</th><th>溯源</th></tr></thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={`${r.request_id}-${r.at}-${i}`}>
                    <td className="q" title={r.query || '账本未记录查询'}><b>{r.query || '未记录查询'}</b></td>
                    <td className="num">{r.hits} 条</td>
                    <td className="num hide-sm">{r.qualityPct == null ? '未记录' : `${r.qualityPct}%`}</td>
                    <td className="layer">{r.layers.length ? r.layers.join(' · ') : '未记录'}</td>
                    <td className="num hide-sm">{fmtHm(r.at)}</td>
                    <td>
                      {r.request_id
                        ? <button className="trace" type="button" title={r.request_id} onClick={() => requestShellView('audit')}>{r.request_id.slice(0, 12)}</button>
                        : <span className="trace muted">账本无链路</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      <div className="card-ft">
        <span>本页 {rows.length} 条</span>
        <span>{avg == null ? '平均命中未取数' : `本页平均 ${avg} 条/次`}</span>
        <span className="right">只显示真实召回</span>
      </div>
    </section>
  );
}

const LAYER_LABEL: Record<string, string> = {
  L1: 'L1 清洗', L2: 'L2 摘要', L3: 'L3 得失', L4: 'L4 模式', L5: 'L5 洞察', L6: 'L6 索引',
};

/** 记忆层级分布：计数来自同一次账本读取的 strata；百分比按账本总条数实算。 */
function LayerCard({ snap }: { snap: OverviewSnapshot }) {
  const [active, setActive] = useState<'L1' | 'L2' | 'L3' | 'L4' | 'L5' | 'L6'>('L1');
  const counts = new Map((snap.strata ?? []).map((s) => [s.layer, s.count]));
  const total = snap.facts?.memories ?? snap.graph.stats.total;
  const layers = ['L1', 'L2', 'L3', 'L4', 'L5', 'L6'] as const;
  const sum = layers.reduce((n, l) => n + (counts.get(l) ?? 0), 0);
  const current = counts.get(active) ?? 0;
  const allZero = sum === 0;
  return (
    <section className="card layer-card" data-testid="home-layer-card">
      <div className="card-hd">
        <h2>记忆层级</h2>
        <span className="badge">{snap.strata ? `${total} 条` : '未取数'}</span>
        <span className="right">
          <button className="btn xs" type="button" onClick={() => requestShellView('layered')}>查看层级管理 →</button>
        </span>
      </div>
      <div className="card-bd">
        <div className="layer-sum">
          <span>L1–L6 分布</span><span className="sep" />
          <span>精炼 <b>{snap.graph.stats.refined}</b></span><span className="sep" />
          <span>冲突标记 <b>{snap.facts?.conflicts ?? snap.graph.stats.conflicts}</b> 条</span><span className="sep" />
          <span>冷 / 归档 <b>{snap.facts?.coldOrArchived ?? '未取数'}</b></span>
        </div>
        <div className="layer-bar" data-testid="home-layer-bar" aria-label="记忆层级分布">
          {allZero
            ? <span className="layer-seg empty" title="账本里还没有 L1–L6 分层内容">无分层数据</span>
            : layers.map((l) => {
              const n = counts.get(l) ?? 0;
              const pct = total > 0 ? Math.round((n / total) * 100) : 0;
              return (
                <span
                  key={l}
                  className={`layer-seg${active === l ? ' on' : ''}${n < 3 ? ' tiny' : ''}`}
                  style={{ flex: `${Math.max(n, 1)} 1 0`, background: LAYER_COLOR[l] }}
                  title={`${LAYER_LABEL[l]} · ${n} 条 · 占账本 ${pct}%`}
                  onClick={() => setActive(l)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') setActive(l); }}
                >{n >= 3 ? `${l} ${n}` : ''}</span>
              );
            })}
        </div>
        <div className="layer-legend">
          {layers.map((l) => (
            <button key={l} className={`layer-item${active === l ? ' on' : ''}`} type="button" onClick={() => setActive(l)}>
              <span className="ld" style={{ background: LAYER_COLOR[l] }} />
              <span className="ln">{LAYER_LABEL[l]}</span>
              <span className="lc">{counts.get(l) ?? 0}</span>
            </button>
          ))}
        </div>
        <div className="layer-focus">
          <span>{LAYER_LABEL[active]}</span><span>·</span><b>{current} 条</b><span>·</span>
          <span>占账本 {total > 0 ? Math.round((current / total) * 100) : 0}%</span>
          <button className="right btn xs" type="button" onClick={() => requestShellView('layered')}>查看该层 →</button>
        </div>
      </div>
    </section>
  );
}

/** 关系图谱：L6 居中（汇聚点，尺寸/金辉/光晕与外围区分），L1–L5 环绕一圈并各带指向 L6 的箭头。
    计数全部来自真实层枢纽，账本核总数取自 stats.total；筛选只改变「聚焦/变暗」，不增删数据。 */
function LayerGraphSvg({ graph, focus }: { graph: LayerGraph; focus: Focus }) {
  const total = graph.stats.total;
  const inFocus = (layer: string) =>
    focus === 'all' ? true : focus === 'L4+' ? ['L4', 'L5', 'L6'].includes(layer) : layer === focus;
  const l6 = graph.hubs.find((h) => h.layer === 'L6');
  return (
    <svg className="af-graph ov-graph" viewBox="0 0 760 352" role="img" aria-label={`L1–L6 关系图谱，L6 居中汇聚，账本共 ${total} 条记忆`}>
      <defs>
        {/* L6 圆盘：金色球面（浅色/深色都足够亮，文字用深色墨保证对比） */}
        <radialGradient id="ov-core" cx="36%" cy="30%" r="78%">
          <stop offset="0%" stopColor="#FFF0BC" />
          <stop offset="52%" style={{ stopColor: 'var(--c-l6)', stopOpacity: .98 }} />
          <stop offset="100%" style={{ stopColor: 'var(--c-l6)', stopOpacity: .58 }} />
        </radialGradient>
        {/* 外围层枢：表面到深一档的球面渐变，形成层次 */}
        <radialGradient id="af-hub-face" cx="34%" cy="28%" r="82%">
          <stop offset="0%" style={{ stopColor: 'var(--surface)' }} />
          <stop offset="100%" style={{ stopColor: 'var(--surface4)' }} />
        </radialGradient>
        <radialGradient id="af-core-glow" cx="50%" cy="50%" r="50%">
          <stop offset="0%" style={{ stopColor: 'var(--c-l6)', stopOpacity: .34 }} />
          <stop offset="100%" style={{ stopColor: 'var(--c-l6)', stopOpacity: 0 }} />
        </radialGradient>
        {/* 箭头：orient=auto 按线段方向自动旋转，refX=8 让尖端落在线端点（L6 外沿） */}
        <marker id="af-arrow" viewBox="0 0 8 8" refX="8" refY="4"
          markerWidth="7" markerHeight="7" markerUnits="userSpaceOnUse" orient="auto">
          <path d="M0 0 L8 4 L0 8 Z" fill="var(--accent)" />
        </marker>
        {/* 环向箭头：每个目标层一套同色箭头（沿用层原色，不引入新配色） */}
        {RING_LAYERS.slice(1).map((layer) => (
          <marker key={`ra-${layer}`} id={`af-ring-arrow-${layer}`} viewBox="0 0 8 8" refX="7.2" refY="4"
            markerWidth="6.4" markerHeight="6.4" markerUnits="userSpaceOnUse" orient="auto">
            <path d="M0 .6 L8 4 L0 7.4 Z" fill={LAYER_COLOR[layer]} />
          </marker>
        ))}
      </defs>

      {/* 透视底：中心辉光 + 椭圆轨道（后圈细淡、前圈略亮，制造前后景深） */}
      <circle cx={GRAPH_CENTER.x} cy={GRAPH_CENTER.y} r="156" fill="url(#af-core-glow)" opacity=".5" />
      <g fill="none" stroke="var(--muted)">
        <path d={`M ${GRAPH_CENTER.x - 300} ${GRAPH_CENTER.y} A 300 128 0 0 1 ${GRAPH_CENTER.x + 300} ${GRAPH_CENTER.y}`}
          strokeOpacity=".14" strokeDasharray="3 5" />
        <path d={`M ${GRAPH_CENTER.x - 300} ${GRAPH_CENTER.y} A 300 128 0 0 0 ${GRAPH_CENTER.x + 300} ${GRAPH_CENTER.y}`}
          strokeOpacity=".32" strokeDasharray="3 5" />
        <ellipse cx={GRAPH_CENTER.x} cy={GRAPH_CENTER.y} rx="196" ry="84" strokeOpacity=".14" />
      </g>

      {/* L1–L5 → L6 辐条（箭头指向 L6，朝向随位置旋转） */}
      {RING_LAYERS.map((layer) => {
        const p = HUB_POS[layer];
        if (!p) return null;
        const s = spokeToCore(p);
        return (
          <line
            key={`e-${layer}`}
            className="af-spoke"
            x1={s.x1} y1={s.y1} x2={s.x2} y2={s.y2}
            stroke="var(--accent)"
            strokeOpacity={inFocus(layer) ? .55 : .12}
            strokeWidth="1.2"
            markerEnd="url(#af-arrow)"
          />
        );
      })}

      {/* 环向相邻层箭头（L1→L2 … L4→L5）：沿轨道顺时针，颜色沿用目标层原色 */}
      {RING_ARCS.map((a) => (
        <path
          key={`ring-${a.id}`}
          className="af-ring-arc"
          data-graph-ring={a.id}
          d={a.d}
          fill="none"
          stroke={LAYER_COLOR[a.to]}
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeDasharray="5 4"
          strokeOpacity={inFocus(a.to) ? .66 : .16}
          markerEnd={`url(#af-ring-arrow-${a.to})`}
        />
      ))}

      {/* 外围五层枢：真实层计数，球面高光 + 落影 */}
      {RING_LAYERS.map((layer) => {
        const p = HUB_POS[layer];
        const h = graph.hubs.find((x) => x.layer === layer);
        if (!p || !h) return null;
        const labelY = p.y < GRAPH_CENTER.y ? p.y - 24 : p.y + 33;
        return (
          <g key={h.layer} className={`af-hub-g${inFocus(layer) ? '' : ' off'}`} data-graph-layer={layer}>
            <ellipse className="af-hub-shadow" cx={p.x} cy={p.y + GRAPH_HUB_R + 5} rx={GRAPH_HUB_R * 0.9} ry="4.4"
              fill="#000" opacity=".18" />
            <circle className="af-hub-ring" cx={p.x} cy={p.y} r={GRAPH_HUB_R + 6}
              fill="none" stroke={LAYER_COLOR[layer]} strokeOpacity=".26" />
            <circle className="af-hub" cx={p.x} cy={p.y} r={GRAPH_HUB_R}
              fill="url(#af-hub-face)" stroke={LAYER_COLOR[layer]} strokeWidth="1.6" />
            <ellipse className="af-hub-hl" cx={p.x - 7} cy={p.y - 8} rx="8" ry="4.6"
              fill="#FFFFFF" opacity=".18" transform={`rotate(-28 ${p.x - 7} ${p.y - 8})`} />
            <text x={p.x} y={p.y + 4} textAnchor="middle" fontSize="11" fontWeight="700" fill="var(--ink)">{h.layer}</text>
            <text className="af-hub-lb" x={p.x} y={labelY} textAnchor="middle" fontSize="10.5" fill="var(--muted)">
              {LAYER_SHORT[h.layer] ?? ''} {h.count}
            </text>
          </g>
        );
      })}

      {/* L6 汇聚点：更大的金盘 + 光晕环 + 账本核总数（全部真实读数） */}
      <g className={`af-core${inFocus('L6') ? '' : ' off'}`}>
        <ellipse className="af-core-shadow" cx={GRAPH_CENTER.x} cy={GRAPH_CENTER.y + GRAPH_CORE_R + 7}
          rx={GRAPH_CORE_R * 0.95} ry="6" fill="#000" opacity=".2" />
        <circle className="af-core-halo" cx={GRAPH_CENTER.x} cy={GRAPH_CENTER.y} r="64" fill="url(#af-core-glow)" />
        <circle cx={GRAPH_CENTER.x} cy={GRAPH_CENTER.y} r="47" fill="none"
          stroke="var(--c-l6)" strokeOpacity=".45" strokeDasharray="4 4" />
        <circle className="af-hub af-hub-core" cx={GRAPH_CENTER.x} cy={GRAPH_CENTER.y} r={GRAPH_CORE_R}
          fill="url(#ov-core)" stroke="var(--c-l6)" strokeWidth="2" />
        <ellipse cx={GRAPH_CENTER.x - 11} cy={GRAPH_CENTER.y - 13} rx="13" ry="7"
          fill="#FFFFFF" opacity=".3" transform={`rotate(-28 ${GRAPH_CENTER.x - 11} ${GRAPH_CENTER.y - 13})`} />
        <text x={GRAPH_CENTER.x} y={GRAPH_CENTER.y - 4} textAnchor="middle" fontSize="13" fontWeight="800" fill="#2A1B00">L6</text>
        <text x={GRAPH_CENTER.x} y={GRAPH_CENTER.y + 12} textAnchor="middle" fontSize="9.5" fill="#3A2600">
          {l6?.count ?? 0} 条
        </text>
        <text className="af-core-l" x={GRAPH_CENTER.x} y={GRAPH_CENTER.y + 62} textAnchor="middle">账本核</text>
        <text className="af-core-n" x={GRAPH_CENTER.x} y={GRAPH_CENTER.y + 78} textAnchor="middle">{total}</text>
      </g>
    </svg>
  );
}

/** 层级行：L1–L6 六格横排（计数/占比来自同一次账本读取的层枢纽） */
function StrataRow({ graph }: { graph: LayerGraph }) {
  const total = graph.stats.total;
  return (
    <div className="af-strata-row" data-testid="home-strata">
      {graph.hubs.map((h) => {
        const pct = total > 0 ? Math.min(100, Math.round((h.count / total) * 100)) : 0;
        return (
          <div className="af-strata-cell" key={h.layer}>
            <div className="lb"><span>{h.layer}</span><span>{pct}%</span></div>
            <div className="bar"><i style={{ width: `${pct}%` }} /></div>
            <div className="vl">{h.count}</div>
          </div>
        );
      })}
    </div>
  );
}

/** 补炼队列：设计稿模板 = af-ph(h3 + 今日 hint，无链接) + prog + prog-lb + 两行说明列表；引擎态并入「运行中/待引擎」行。 */
function RefinePanel({ p }: { p: OverviewRefinePanel }) {
  if (!p.available || !p.ok || !p.view) {
    const msg = !p.available ? (p.error ?? '非桌面壳不可用') : (p.error ?? '读取补炼队列失败');
    return (
      <div className="af-panel" data-testid="home-refine">
        <div className="af-ph"><h3>L2–L6 补炼队列</h3></div>
        <div className="af-pb"><div className={`af-note${p.available ? ' bad' : ''}`}>{msg}</div></div>
      </div>
    );
  }
  const sm = p.view.summary;
  const eng = p.view.engine;
  const total = sm.pending + sm.done + sm.failed + sm.skipped;
  const w = (n: number) => (total > 0 ? `${(n / total) * 100}%` : '0%');
  return (
    <div className="af-panel" data-testid="home-refine">
      <div className="af-ph">
        <h3>L2–L6 补炼队列</h3>
        <span className="hint">今日 {sm.day_rows}{sm.day_limit != null ? ` / ${sm.day_limit}` : ' · 不限额'}</span>
      </div>
      <div className="af-pb" style={{ paddingBottom: 4 }}>
        <div className="af-prog">
          <i className="done" style={{ width: w(sm.done) }} />
          <i className="failed" style={{ width: w(sm.failed) }} />
          <i className="skip" style={{ width: w(sm.skipped) }} />
        </div>
        <div className="af-prog-lb">
          <span className="ok">done {sm.done}</span>
          <span>pending {sm.pending}</span>
          <span className="bad">failed {sm.failed}</span>
          <span className="warn">skip {sm.skipped}</span>
        </div>
      </div>
      <div className="af-list bordered">
        <div className="af-li"><span className="nm">单条 ≤ 3 引擎</span><span className="rt">llm_partial 不自动重试</span></div>
        <div className="af-li"><span className="nm">队列续炼</span><span className="ds">refine-queue.json</span>
          <span className={`rt ${eng.loaded && eng.usable ? 'ok' : ''}`}>{eng.loaded ? (eng.usable ? '运行中' : '待引擎') : '未加载'}</span>
        </div>
      </div>
    </div>
  );
}

function McpPanel({ p }: { p: OverviewMcpPanel }) {
  let body: React.ReactNode;
  if (!p.available) body = <div className="af-pb"><div className="af-note">{p.error ?? '非桌面壳不可用'}</div></div>;
  else if (!p.ok) body = <div className="af-pb"><div className="af-note bad">{p.error ?? '读取本机 MCP 配置失败'}</div></div>;
  else if (p.clients.length === 0) body = <div className="af-pb"><div className="af-note">未检测到已安装的 MCP 客户端。</div></div>;
  else {
    body = (
      <div className="af-list">
        {p.clients.map((c) => {
          const dot = c.disabled === true ? 'var(--bad)'
            : c.state === 'wired' ? 'var(--ok)' : c.state === 'missing_auth' ? 'var(--warn)' : 'var(--muted)';
          return (
            <div className="af-li" key={c.id} data-switch={c.disabled === true ? 'off' : undefined}>
              <span className="st" style={{ background: dot }} />
              <span className="nm">{c.name}</span>
              {c.detail ? <span className="ds">{c.detail}</span> : null}
              <span className={`rt ${c.disabled === true || c.state === 'missing_auth' ? 'warn' : ''}`}>
                {c.disabled === true ? '客户端已关闭' : c.label}
              </span>
            </div>
          );
        })}
      </div>
    );
  }
  return (
    <div className="af-panel" data-testid="home-mcp">
      <div className="af-ph">
        <h3>MCP 接入</h3>
        {p.endpoint && <span className="hint">{p.endpoint}</span>}
      </div>
      {body}
    </div>
  );
}

function EnginePanel({ p }: { p: OverviewEnginePanel }) {
  let body: React.ReactNode;
  if (!p.available) body = <div className="af-pb"><div className="af-note">{p.error ?? '非桌面壳不可用'}</div></div>;
  else if (!p.ok) body = <div className="af-pb"><div className="af-note bad">{p.error ?? '读取引擎配置失败'}</div></div>;
  else if (p.engines.length === 0) body = <div className="af-pb"><div className="af-note">未配置引擎。</div></div>;
  else {
    const rows = [...p.engines].sort((a, b) => (a.latencyMs ?? Infinity) - (b.latencyMs ?? Infinity));
    body = (
      <div className="af-list">
        {rows.map((e, i) => (
          <div className="af-li" key={`${e.name}-${i}`}>
            <span className="rk" style={i < 3 ? { color: 'var(--accent)' } : undefined}>{pad2(i + 1)}</span>
            <span className="nm">{e.name}{e.model ? <span className="ds">{e.model}</span> : null}</span>
            <span className="rt">{e.latencyMs == null ? '未拨测' : `${e.latencyMs}ms`}</span>
          </div>
        ))}
      </div>
    );
  }
  return (
    <div className="af-panel" data-testid="home-engine">
      <div className="af-ph">
        <h3>引擎延迟排行</h3>
        <span className="hint">最近成功拨测</span>
      </div>
      {body}
    </div>
  );
}

/** 今日概览：写入/召回/嫁接/过滤 四类真实计数（UTC+08:00 今日起内核审计实算） */
function TodayPanel({ p }: { p: OverviewTodayPanel }) {
  const rows = [
    { label: '写入', n: p.write, color: 'var(--accent)' },
    { label: '召回', n: p.recall, color: 'var(--ok)' },
    { label: '嫁接', n: p.graft, color: 'var(--c-l3)' },
    { label: '过滤', n: p.filtered, color: 'var(--warn)' },
  ];
  return (
    <div className="af-panel" data-testid="home-today">
      <div className="af-ph"><h3>今日概览</h3><span className="hint">UTC+08:00 · 内核审计实算</span></div>
      {!p.ok
        ? <div className="af-pb"><div className="af-note bad">{p.error ?? '审计未取到：今日数字暂不可用。'}</div></div>
        : (
          <div className="af-list">
            {rows.map((r) => (
              <div className="af-li" key={r.label}>
                <span className="st" style={{ background: r.color }} />
                <span className="nm">{r.label}</span>
                <span className="rt">{r.n}</span>
              </div>
            ))}
          </div>
        )}
    </div>
  );
}

/** TOKEN 节省率：今日召回真实省量 ÷（省量 + 注入）；无采样记录 → 未采样；sparkline 画真实 payload 走势 */
function TokenPanel({ p }: { p: OverviewTokenPanel }) {
  const has = p.ok && p.savedPct != null;
  const noSample = p.ok && p.savedPct == null && p.recallCount > 0;
  return (
    <section className="af-panel af-stat" data-testid="home-token">
      <div className="k">TOKEN 节省率<span>今日</span></div>
      <div className="v">{has ? <>{formatSavedPct(p.savedPct)}<em>%</em></> : (p.ok ? '未采样' : '未取数')}</div>
      <div className={`d${has ? '' : ' mut'}`}>
        {has
          ? <>▲ 今日召回 {p.recallCount} 次 · 省 {(p.savedTokens / 1000).toFixed(1)}k tokens</>
          : noSample
            ? '召回账本未记录省量与注入量（旧账）· 新一轮召回后自动采样'
            : p.ok ? '今日暂无召回 · 发起召回后自动采样' : (p.error ?? '账本读不到')}
      </div>
      {has && p.series.length >= 2 && <Sparkline series={p.series} />}
    </section>
  );
}

function usageTone(pct: number | null): '' | 'warn' | 'bad' {
  if (pct == null) return '';
  if (pct >= 90) return 'bad';
  if (pct >= 75) return 'warn';
  return '';
}

function fmtMemGb(bytes: number | null): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return '未取数';
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}

/** 运行状态里的本软件 CPU / 内存：桌面主进程采样全部应用进程；浏览器或读不到一律「未取数」。 */
function SystemUsageRows({ u }: { u?: OverviewSystemUsage }) {
  const ok = u?.ok === true;
  const cpu = ok && u.cpuPct != null ? `${u.cpuPct.toFixed(1)}%` : ok ? '采样中' : '未取数';
  const mem = ok && u.memPct != null ? `${u.memPct.toFixed(1)}%` : ok ? '采样中' : '未取数';
  const memTitle = ok
    ? `本软件全部进程工作集 ${fmtMemGb(u.memUsedBytes)} / 整机 ${fmtMemGb(u.memTotalBytes)}${u.memPct != null ? `（占 ${u.memPct.toFixed(1)}%）` : ''}`
    : (u?.error ?? '系统遥测不可用');
  return (
    <>
      <div className="status-row" data-testid="home-cpu">
        <span className={`dot ${ok && u.cpuPct != null ? usageTone(u.cpuPct) : 'none'}`.trim()} />
        <span className="nm">CPU 使用率</span>
        <b title={ok ? '本软件全部进程占整机 CPU（主进程 + 渲染 + GPU）' : (u?.error ?? '未取数')}>{cpu}</b>
        <span className="link" style={{ cursor: 'default' }}>本软件</span>
      </div>
      <div className="status-row" data-testid="home-mem">
        <span className={`dot ${ok && u.memPct != null ? usageTone(u.memPct) : 'none'}`.trim()} />
        <span className="nm">内存使用率</span>
        <b title={memTitle}>{mem}</b>
        <span className="link" style={{ cursor: 'default' }}>本软件</span>
      </div>
    </>
  );
}

/** payload 走势（近 N 次召回 payload_tokens；纯真实序列，不足 2 个样本不画） */
function Sparkline({ series }: { series: number[] }) {
  const w = 280, h = 34, pad = 3;
  const min = Math.min(...series);
  const max = Math.max(...series);
  const span = max - min || 1;
  const step = (w - pad * 2) / (series.length - 1);
  const pts = series.map((v, i) => {
    const x = pad + i * step;
    const y = pad + (1 - (v - min) / span) * (h - pad * 2);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const line = pts.join(' ');
  return (
    <svg className="af-spark" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" role="img" aria-label="今日召回 payload 走势">
      <polyline points={line} fill="none" stroke="var(--accent)" strokeWidth="1.8" />
      <polyline points={`${pad},${h - pad} ${line} ${w - pad},${h - pad}`} fill="var(--accent-soft)" stroke="none" />
    </svg>
  );
}

export function OverviewPage() {
  useHostTheme();
  const [snap, setSnap] = useState<OverviewSnapshot | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [focus, setFocus] = useState<Focus>('all');
  // T3/①：待生效来自共享信号（首页/接入页/壳层同源），不再用本地布尔，避免一处点了另两处消失
  const [mcpPendingIds, setMcpPendingIds] = useState<string[]>(() => listMcpPending());
  const [mcpBusy, setMcpBusy] = useState(false);
  const [mcpError, setMcpError] = useState<string | null>(null);
  const [mcpHint, setMcpHint] = useState<string | null>(null);
  /** 「重读」的可见回执（只针对这一路；成功不留字，失败如实说一次） */
  const [mcpReloadNote, setMcpReloadNote] = useState<string | null>(null);
  /** MCP 客户端配置连续没读到的次数：一次桥超时（渲染层主线程被长任务挤掉）不算结论 */
  const mcpMissRef = useRef(0);
  /** 首页就地解锁弹窗：点「去解锁」一次即弹出输入框（不再先跳安全页） */
  const [unlockOpen, setUnlockOpen] = useState(false);

  /**
   * 把一次 MCP 面板读数落进快照（首页 12 秒复核与「重读」共用）。
   * 诚实边界：桥往返超时只说明「这一趟没读到」，不能说配置没了 ——
   * 首次失败先标 transient（界面不据此下结论），连续 2 次才降级为「未知」。
   */
  const applyMcpPanel = useCallback((mcp: OverviewMcpPanel) => {
    mcpMissRef.current = mcp.ok ? 0 : mcpMissRef.current + 1;
    const miss = mcpMissRef.current;
    setSnap((prev) => {
      if (!prev) return prev;
      // 已经读到过的真值，一次超时不足以抹掉（12 秒后自然复核）
      if (!mcp.ok && prev.mcp.ok && miss < 3) return prev;
      return { ...prev, mcp: mcp.ok ? mcp : { ...mcp, transient: miss < 2 } };
    });
  }, []);

  const reload = useCallback(async () => {
    setMcpError(null);
    try {
      const next = await loadOverview();
      setSnap(next);
      mcpMissRef.current = next.mcp.ok ? 0 : 1;
      setErr(null);
    } catch (e) {
      setErr((e as { message?: string })?.message ?? String(e));
    }
  }, []);

  useEffect(() => {
    void reload();
    // 登录/登出会写 localStorage：同源 storage 事件里重建数据面并重新读取真实账本与会话
    const onStore = (e: StorageEvent) => {
      if (e.key === 'session:realpage') rebuildKernelForDataPlane();
      if (e.key === null || /theme|session|realpage/.test(e.key) || e.key.startsWith('memdesk')) void reload();
    };
    window.addEventListener('storage', onStore);
    // 跨 iframe 会话同步事件（批次75-C 2026-12-11）：
    // crossTabAuth.ts 通过 BroadcastChannel / postMessage 把 sid 写进本 iframe 的 sessionStorage，
    // 但同文档内 setItem 不会触发 StorageEvent；跨 Tab 同步后会 dispatch 'mam:session-changed'，
    // 首页必须监听它才能在壳层登录成功后立刻重读快照，而不是等到切页/重挂。
    const SESSION_CHANGED = 'mam:session-changed';
    const onSessionChanged = () => { rebuildKernelForDataPlane(); void reload(); };
    window.addEventListener(SESSION_CHANGED, onSessionChanged);
    // 切页/切窗口期间可能错过 storage 事件（后台 iframe 不保证收到）→ 回到前台补读一次
    const onWake = () => { if (document.visibilityState !== 'hidden') void reload(); };
    window.addEventListener('focus', onWake);
    document.addEventListener('visibilitychange', onWake);
    return () => {
      window.removeEventListener('storage', onStore);
      window.removeEventListener(SESSION_CHANGED, onSessionChanged);
      window.removeEventListener('focus', onWake);
      document.removeEventListener('visibilitychange', onWake);
    };
  }, [reload]);

  /**
   * 启动冷启：写锁探针 2.5s 超时只会把 l0Write 标成 transient，不弹「重读」。
   * 这里后台静默重试（最多 4 次、间隔 1.2s），读到真值后补回快照：
   * 真锁 → 常驻解锁提示；真解锁 → 提示自动消失，全程无需用户点按钮。
   */
  useEffect(() => {
    if (snap?.l0Write?.available === true || snap?.l0Write?.transient !== true) return;
    let cancelled = false;
    let tries = 0;
    let timer: number | undefined;
    const tick = () => {
      if (cancelled) return;
      void loadL0Write()
        .then((g) => {
          if (cancelled) return;
          if (g.status === 'ok') {
            setSnap((prev) => (prev
              ? { ...prev, l0Write: { available: true, unlocked: g.view.unlocked, detail: null } }
              : prev));
            return;
          }
          tries += 1;
          if (tries < 4) timer = window.setTimeout(tick, 1200);
          else setSnap((prev) => (prev
            ? { ...prev, l0Write: { available: false, unlocked: false, detail: g.detail ?? null, transient: false } }
            : prev));
        })
        .catch(() => {
          if (cancelled) return;
          tries += 1;
          if (tries < 4) timer = window.setTimeout(tick, 1200);
        });
    };
    timer = window.setTimeout(tick, 800);
    return () => { cancelled = true; if (timer) window.clearTimeout(timer); };
  }, [snap?.l0Write?.available, snap?.l0Write?.transient]);

  // ①待生效共享信号：其它落点（接入页/壳层）改了这个信号，首页立刻跟上；12s 轮询也顺带刷新
  useEffect(() => {
    setMcpPendingIds(listMcpPending());
    return subscribeMcpPending(() => setMcpPendingIds(listMcpPending()));
  }, []);

  const view = useMemo(() => (snap ? deriveHomeView(snap) : null), [snap]);

  /** 每 12 秒只复核 MCP 客户端配置这一路，不整页重读账本；失败保留上一轮真值。
   *  依赖为空：快照还没到时更新会被 setSnap 的前值判断忽略，无需随快照重建定时器。 */
  useEffect(() => {
    const timer = setInterval(() => {
      void loadMcpPanel(currentSessionId())
        .then((mcp) => {
          applyMcpPanel(mcp);
          // ①顺带让过期的待生效自动掉（TTL 到期不发事件）
          setMcpPendingIds(listMcpPending());
        })
        .catch(() => { /* 复核失败：保留上一轮，不冒充最新 */ });
    }, MCP_SWITCH_POLL_MS);
    return () => clearInterval(timer);
  }, [applyMcpPanel]);

  /** CPU / 内存实时值：桌面主进程采样；每 5 秒刷新，只合并这两个读数，不重读账本。 */
  const hasSystemUsage = snap?.systemUsage != null;
  useEffect(() => {
    if (!hasSystemUsage) return;
    let cancelled = false;
    let timer = 0;
    const tick = async () => {
      if (!document.hidden) {
        try {
          const systemUsage = await loadSystemUsage();
          if (!cancelled) setSnap((prev) => (prev ? { ...prev, systemUsage } : prev));
        } catch { /* 读取失败：保留上一轮，卡片按字段自身状态诚实显示 */ }
      }
      if (!cancelled) timer = window.setTimeout(tick, 5000);
    };
    timer = window.setTimeout(tick, 5000);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [hasSystemUsage]);

  const switchState = useMemo(
    () => (snap && view
      ? deriveMcpSwitch({
        healthOk: view.healthOk, mcpOk: snap.mcp.ok,
        clients: snap.mcp.clients, pendingIds: mcpPendingIds,
      })
      : null),
    [snap, view, mcpPendingIds],
  );

  /** 手动打开提示只在「开关态消失（已正常 / 未知）」时收起。
   *  用户 2026-11-15 实机反馈：点完像没反应——原先 reload() 一开始就 setMcpHint(null)，
   *  任何 storage/focus 触发的整页重读都会把刚点出来的提示抹掉。 */
  useEffect(() => {
    if (!switchState) return;
    if (switchState.view !== 'off' && switchState.view !== 'pending') setMcpHint(null);
  }, [switchState]);

  const onMcpEnable = async () => {
    if (!switchState?.canEnable || !switchState.enableId) return;
    const id = switchState.enableId;
    setMcpBusy(true);
    setMcpError(null);
    const r = await requestEnableMcpSwitch(id);
    setMcpBusy(false);
    if (!r.ok) { setMcpError(r.error ?? '未知原因'); return; }
    // ①登记共享待生效：首页/接入页/壳层三处一起保持「待生效」，不再只有本页知道
    markMcpPending(id);
    setMcpPendingIds(listMcpPending());
  };

  /** 「重读」只重取 MCP 客户端配置这一路（不重读 35MB 账本），并把结果如实告诉用户 */
  const onMcpReload = async () => {
    setMcpReloadNote(null);
    try {
      const mcp = await loadMcpPanel(currentSessionId());
      mcpMissRef.current = mcp.ok ? 0 : 2;
      setSnap((prev) => (prev ? { ...prev, mcp: mcp.ok ? mcp : { ...mcp, transient: false } } : prev));
      if (!mcp.ok) setMcpReloadNote(mcp.error ?? '这次仍没读到');
    } catch (e) {
      setMcpReloadNote(String((e as Error)?.message ?? e));
    }
  };

  return (
    <div className="ov-page" data-testid="overview-page">
      <div className="ov-scroll">
        <div className={`hmx hm-page${snap && !snap.session ? ' is-guest' : ''}`}>
          {view && snap && (
            <>
              <header className="page-head hm-home-head" data-testid="overview-head">
                <div>
                  <h1>首页</h1>
                  <div className="page-sub">
                    <span className={`live ${view.healthOk ? '' : 'bad'}`} />
                    <span>{snap.kernelMode === 'host' ? '本机主源' : '浏览器内存账本'}</span>
                    <span className="sep" />
                    <span>同步 <b>{snap.sync?.wired ? (snap.sync.lastReconcileAt > 0 ? fmtLocal(snap.sync.lastReconcileAt) : '已接通 · 未对账') : '云端未确认'}</b></span>
                    <span className="sep" />
                    <span>L0 <b>{view.l0WriteLocked ? '已锁定' : view.l0WriteResolved ? '已解锁' : '状态未取数'}</b></span>
                  </div>
                </div>
                <div className="ph-actions">
                  <button className="btn" type="button" data-testid="home-refresh" onClick={() => void reload()}>刷新</button>
                  <button className="btn primary" type="button" data-testid="home-write" onClick={() => requestShellView(snap.session ? 'write' : 'login')}>写入记忆</button>
                </div>
              </header>

              {err && (
                <div className="notice err home-notice" role="alert">
                  <span className="ni">!</span>
                  <div><b>概览聚合失败。</b>这不是空数据；{err}。切回本页会自动重读。</div>
                  <div className="right"><button className="btn xs" type="button" onClick={() => void reload()}>重试</button></div>
                </div>
              )}
              {!snap.session && (
                <div className="notice home-notice" data-testid="home-guest">
                  <span className="ni">·</span>
                  <div><b>未登录。</b>当前只读；登录后查看你的账本、待处理与召回。</div>
                  <div className="right"><button className="btn xs primary" type="button" onClick={() => requestShellView('login')}>登录</button></div>
                </div>
              )}
              {snap.pendingSync > 0 && snap.sync?.wired !== true && (
                <div className="notice warn home-notice" data-testid="home-offline">
                  <span className="ni">!</span>
                  <div><b>尚无云端对账证据。</b>{snap.pendingSync} 条待回传；可在同步页查看本机中枢并手动推送/拉取。</div>
                  <div className="right"><button className="btn xs" type="button" onClick={() => requestShellView('sync')}>查看队列</button></div>
                </div>
              )}
              {/* 账本读取失败由壳层顶部 ov-error-strip 统一提示（57-D 去重），本页只保各自面板的诚实失败原因 */}
              {/* 常驻提示：已登录且 L0 写密钥锁没解才显示（真源 = l0Status.write_unlocked，不依赖近 30 分钟是否有写入被拒）。
                  未登录时先引导登录，不提前催解锁（2026-11-16） */}
              {view.session && view.l0WriteLocked && (
                <div className="af-alert" role="alert" data-testid="home-l0-lock-alert">
                  <span className="tag">L0</span>
                  <span>写密钥未解锁：新的写入会被挡下并暂存到 pending 队列，解锁后自动重放落库，绝不落明文。{view.l0Alert ? `近期已有写入因此被挡：${view.l0Alert}。` : ''}</span>
                  <button className="af-link" type="button" data-testid="home-l0-unlock-open" onClick={() => setUnlockOpen(true)}>去解锁</button>
                </div>
              )}
              {/* 状态读不到时如实标注（不猜已解锁、也不误报未解锁）。
                  启动冷启探针超时 = 暂态：不提示、不要求「重读」，后台自动重试（见 l0WritePending effect） */}
              {view.session && !view.l0WriteLocked && view.l0WriteUnknown && !view.l0WritePending && (
                <div className="af-note" data-testid="home-l0-lock-unknown">
                  写密钥锁状态暂不可读：{view.l0WriteDetail ?? '桌面壳未返回状态'}（不能据此判断已解锁；写入时会再次确认）。
                </div>
              )}
              {/* 历史被挡（近 30 分钟聚合）只在【当前仍锁】或【锁状态读不到】时给提示；
                  已确认解锁则不再打扰——解锁动作已把被挡写入交给内核重放/重采 */}
              {view.session && !view.l0WriteLocked && !view.l0WriteResolved && view.l0Alert && (
                <div className="af-alert" data-testid="home-l0-blocked-alert">
                  <span className="tag">L0</span>{view.l0Alert}
                  <button className="af-link" type="button" data-testid="home-l0-unlock-open-blocked" onClick={() => setUnlockOpen(true)}>去解锁</button>
                </div>
              )}

              {/* T3 落点①：客户端 MCP 开关状态（服务端在线但客户端关了 → 红条 + 一键打开）。
                  瞬时读不到（transient）先不弹红条：12 秒复核成一次就自动恢复，不吓人也不冒充。 */}
              {switchState && !(switchState.view === 'unknown' && snap?.mcp.transient === true) && (
                <McpSwitchAlert
                  state={switchState}
                  busy={mcpBusy}
                  error={mcpError}
                  hint={mcpHint}
                  note={mcpReloadNote}
                  onEnable={() => void onMcpEnable()}
                  onManual={() => setMcpHint(MCP_MANUAL_HINT)}
                  onLaunch={() => setMcpHint(MCP_LAUNCH_HINT)}
                  onReload={() => void onMcpReload()}
                />
              )}

              <div className="home-kpis" data-testid="home-gains">
                {view.gains.length > 0
                  ? view.gains.map((g, i) => <KpiCard key={g.title} g={g} i={i} />)
                  : <div className="home-empty"><b>效果证据未取到</b>账本读取失败或尚未返回。</div>}
              </div>

              <div className="ov-module home-grid" data-testid="home-overview-embed" aria-label="总览工作台">
                <div className="ov-left home-main af-stack">
                  <section className="af-panel ov-graph-card">
                    <div className="af-ph">
                      <h3>L1–L6 关系图谱</h3>
                      <div className="hg-tabs" role="group" aria-label="图谱层级筛选">
                        {(['all', 'L2', 'L3', 'L4+'] as const).map((f) => (
                          <button key={f} className={focus === f ? 'on' : ''} type="button" onClick={() => setFocus(f)}>
                            {f === 'all' ? '全部' : f}
                          </button>
                        ))}
                      </div>
                      <span className="hg-hint">
                        {view.graph.stats.total} 节点 · {view.graph.stats.merges} 合并边 · {view.graph.stats.conflicts} 冲突标记
                      </span>
                    </div>
                    <LayerGraphSvg graph={view.graph} focus={focus} />
                    <StrataRow graph={view.graph} />
                  </section>

                  {/* 左栏顺序（2026-12-06）：图谱 → 需要处理 → 近 1 小时召回 → 记忆层级 → 最近审计。
                      记忆层级 / 最近审计都在左栏内：两卡间距只由左栏 gap 决定（10px），
                      不再靠拉高图谱卡去凑两栏底边（图谱卡回原尺寸）。 */}
                  <WorkList snap={snap} view={view} />

                  <RecallTable snap={snap} />

                  <LayerCard snap={snap} />

                  <section className="af-panel home-recent-audit" data-testid="home-recent-audit">
                    <div className="af-ph">
                      <h3>最近审计</h3>
                      <span className="hint">{snap.recentAudits.ok ? `audit.jsonl · 追加式 · ${snap.recentAudits.total} 行` : 'audit.jsonl'}</span>
                    </div>
                    {!snap.recentAudits.ok
                      ? <div className="af-pb"><div className="af-note bad">{snap.recentAudits.error ?? '审计未取到'}</div></div>
                      : snap.recentAudits.rows.length === 0
                        ? <div className="af-pb"><div className="af-note">账本为空：还没有审计记录。</div></div>
                        : (
                          <div className="af-audit" data-testid="home-audit">
                            {snap.recentAudits.rows.map((r, i) => (
                              <div className="row" key={`${r.t}-${i}`}>
                                <span className="t">{r.t}</span>
                                <span className="a">{r.action}</span>
                                <span className="m">{r.memo}</span>
                              </div>
                            ))}
                            <div className="row more">
                              <button className="af-link" type="button" onClick={() => requestShellView('audit')}>查看全部审计 →</button>
                            </div>
                          </div>
                        )}
                  </section>
                </div>

                <div className="ov-right home-rail af-stack">
                  {/* 右栏顺序（2026-12-06）：运行状态置顶；其后今日概览 → TOKEN 节省率 → 补炼 → MCP → 引擎 */}
                  <section className="card" data-testid="home-status">
                    <div className="card-hd">
                      <h2>运行状态</h2>
                      <span className={`badge ${view.healthOk ? 'ok' : 'warn'}`}>{view.healthOk ? '正常' : '需检查'}</span>
                      <span className="right">
                        <button className="btn xs" type="button" onClick={() => void reload()}>刷新</button>
                      </span>
                    </div>
                    <div className="status-list">
                      <div className="status-row">
                        <span className={`dot ${snap.facts ? '' : 'none'}`} />
                        <span className="nm">本机内核</span>
                        <b>{snap.facts ? `${snap.facts.memories} 条` : '未取数'}</b>
                        <button className="link" type="button" onClick={() => requestShellView('memory-bank')}>详情</button>
                      </div>
                      <div className="status-row">
                        <span className={`dot ${snap.sync?.wired ? '' : 'warn'}`} />
                        <span className="nm">同步</span>
                        <b>{snap.sync?.wired ? (snap.sync.lastReconcileAt > 0 ? fmtLocal(snap.sync.lastReconcileAt) : '未对账') : '云端未确认'}</b>
                        <button className="link" type="button" onClick={() => requestShellView('sync')}>打开</button>
                      </div>
                      <div className="status-row">
                        <span className={`dot ${view.l0WriteLocked ? 'warn' : view.l0WriteResolved ? '' : 'none'}`} />
                        <span className="nm">L0 写锁</span>
                        <b>{view.l0WriteLocked ? '已锁定' : view.l0WriteResolved ? '已解锁' : '状态未取数'}</b>
                        <button className="link" type="button" onClick={() => (view.l0WriteLocked ? setUnlockOpen(true) : requestShellView('security'))}>
                          {view.l0WriteLocked ? '解锁' : '详情'}
                        </button>
                      </div>
                      <div className="status-row">
                        <span className={`dot ${snap.mcp.ok ? '' : 'none'}`} />
                        <span className="nm">MCP 客户端</span>
                        <b>{snap.mcp.ok
                          ? `${snap.mcp.clients.filter((c) => c.state === 'wired' && !c.disabled).length} / ${snap.mcp.clients.length}`
                          : '未取数'}</b>
                        <button className="link" type="button" onClick={() => requestShellView('mcp-clients')}>详情</button>
                      </div>
                      <div className="status-row">
                        <span className={`dot ${snap.engines.ok && snap.engines.engines.length > 0 ? '' : 'none'}`} />
                        <span className="nm">模型</span>
                        <b>{snap.engines.ok && snap.engines.engines.length > 0
                          ? (snap.engines.engines[0].name || snap.engines.engines[0].model || '已配置')
                          : '未配置'}</b>
                        <button className="link" type="button" onClick={() => requestShellView('cost')}>配置</button>
                      </div>
                      <SystemUsageRows u={snap.systemUsage} />
                    </div>
                  </section>

                  <TodayPanel p={snap.today} />
                  <TokenPanel p={snap.token} />
                  <RefinePanel p={snap.refine} />
                  <McpPanel p={snap.mcp} />
                  <EnginePanel p={snap.engines} />
                </div>
              </div>

              <div className="home-foot">
                <span>口径：本机内核账本；数字可溯源到审计。</span>
                <span>{snap.facts ? `近 1 小时召回 ${snap.facts.recallHour ?? '未取数'} 次` : '近 1 小时召回未取数'}</span>
                <span className="right" data-testid="overview-foot-source">
                  数据来源 getHomeFeed（单次账本读取） · {view.dateText} 更新
                </span>
              </div>
            </>
          )}

          {!view && (
            <div className="hmx-wait">{err ? `概览聚合失败：${err}` : '正在读取真实账本、审计与主进程遥测…'}</div>
          )}

          {/* 首页就地解锁：点一次「去解锁」直接弹框（复用安全页同一个 L0WriteUnlock，管理员口令 / 成员自解锁都走真实内核） */}
          {unlockOpen && (
            <div
              className="ov-modal-mask"
              data-testid="home-unlock-mask"
              onMouseDown={(e) => { if (e.target === e.currentTarget) setUnlockOpen(false); }}
            >
              <div className="ov-modal" role="dialog" aria-modal="true" aria-label="解锁 L0 写密钥">
                <div className="ov-modal-head">
                  <b>解锁 L0 写密钥</b>
                  <button className="af-link" type="button" data-testid="home-unlock-close" onClick={() => setUnlockOpen(false)}>关闭</button>
                </div>
                <L0WriteUnlock scene="首页" compact onUnlocked={() => { setUnlockOpen(false); void reload(); }} />
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
