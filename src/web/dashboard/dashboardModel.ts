// 首页运行仪表盘的**纯派生层**：把 loadOverview() 的真实快照整理成页面模型。
//
// 为什么单独成文件：页面只负责画，口径全部在这里可单测。三条硬规则：
// 1) 不造数：读不到（ok=false / facts=null / available=false）一律写「未取数」或具体原因，绝不补 0；
// 2) 不猜状态：`available=false` 与「读到但为 0」必须显示成两种不同文案；
// 3) 趋势只用真实序列：token.series 是近 N 次召回的 payload_tokens，不插值、不补点。
import type { OverviewSnapshot } from '../shell/overview.ts';

export type DashTone = 'ok' | 'warn' | 'bad' | 'mut';

export interface DashKpi {
  key: string;
  label: string;
  value: string;
  unit?: string;
  sub: string;
  /** sparkline 数据（仅 token 卡用；空数组 = 不画） */
  series?: number[];
}

export interface DashAlert {
  tone: 'warn' | 'bad' | 'info';
  tag: string;
  text: string;
  href?: string;
  linkLabel?: string;
}

export interface DashLayer {
  layer: string;
  count: number;
  /** 占最大层的比例（0–100，用于条宽）；全 0 时为 0 */
  pct: number;
  color: string;
}

export interface DashRuntimeRow {
  label: string;
  value: string;
  tone: DashTone;
  detail?: string;
}

export interface DashRecallRow {
  at: string;
  query: string;
  hits: number;
  quality: string;
  layers: string;
  requestId: string;
}

export interface DashAuditRow {
  t: string;
  action: string;
  memo: string;
}

export interface DashboardModel {
  kpis: DashKpi[];
  alerts: DashAlert[];
  layers: DashLayer[];
  /** 层级最大计数（条宽分母；全 0 时 0） */
  layerMax: number;
  runtime: DashRuntimeRow[];
  recalls: DashRecallRow[];
  audits: DashAuditRow[];
  /** 页脚：数据根 / 端口 / 取数时刻 */
  footer: { dataRoot: string; endpoint: string; loadedAt: string; kernelMode: string };
}

export const LAYER_COLOR: Record<string, string> = {
  L0: 'var(--c-l0)', L1: 'var(--c-l1)', L2: 'var(--c-l2)', L3: 'var(--c-l3)',
  L4: 'var(--c-l4)', L5: 'var(--c-l5)', L6: 'var(--c-l6)',
};

const MISSING = '未取数';

const nf = new Intl.NumberFormat('zh-CN');

/** 计数：null/undefined/NaN → 「未取数」（不补 0）；真实 0 显示 0 */
export function fmtCount(n: number | null | undefined): string {
  if (typeof n !== 'number' || !Number.isFinite(n)) return MISSING;
  return nf.format(Math.round(n));
}

export function fmtPct(n: number | null | undefined, digits = 1): string {
  if (typeof n !== 'number' || !Number.isFinite(n)) return MISSING;
  return `${n.toFixed(digits)}%`;
}

/** 北京时间 HH:mm:ss（与首页审计同一时钟口径） */
export function fmtClock(ts: number | null | undefined): string {
  if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) return MISSING;
  return new Date(ts).toLocaleTimeString('zh-CN', {
    hour12: false, timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
}

function fmtBytes(n: number | null | undefined): string {
  if (typeof n !== 'number' || !Number.isFinite(n)) return MISSING;
  const gb = n / 1024 ** 3;
  return gb >= 1 ? `${gb.toFixed(1)} GB` : `${Math.round(n / 1024 ** 2)} MB`;
}

/** 快照 → 页面模型（纯函数；同一快照两次调用结果深度相等） */
export function buildDashboardModel(s: OverviewSnapshot): DashboardModel {
  const facts = s.facts;
  const today = s.today;
  const todayOk = today?.ok === true;
  const rec = s.recentAudits;
  const token = s.token;
  const savedPct = token?.ok && token.savedPct !== null ? token.savedPct : null;
  const mcpRows = s.mcp?.available ? s.mcp.clients : [];
  const mcpWired = mcpRows.filter((c) => c.state === 'wired' && !c.disabled).length;
  const mcpPending = mcpRows.length - mcpWired;

  const kpis: DashKpi[] = [
    {
      key: 'memories',
      label: '记忆总量',
      value: facts ? fmtCount(facts.memories) : MISSING,
      unit: facts ? '条' : undefined,
      sub: facts
        ? `今日写入 ${todayOk ? fmtCount(today.write) : '未取数'} 条`
        : '账本未读到（看下方红色提示）',
    },
    {
      key: 'recall',
      label: '今日召回',
      value: todayOk ? fmtCount(today.recall) : MISSING,
      unit: todayOk ? '次' : undefined,
      sub: todayOk
        ? `嫁接 ${fmtCount(today.graft)} · 质量门拦截 ${fmtCount(today.filtered)}`
        : `今日审计未取数${today?.error ? `：${today.error}` : ''}`,
    },
    {
      key: 'audits',
      label: '审计流水',
      value: facts ? fmtCount(facts.audits) : MISSING,
      unit: facts ? '条' : undefined,
      sub: rec?.ok
        ? `最近 1 小时可见 ${fmtCount(rec.rows.length)} 条 · 全量 ${fmtCount(rec.total)}`
        : `审计未取数${rec?.error ? `：${rec.error}` : ''}`,
    },
    {
      key: 'token',
      label: 'TOKEN 节省率',
      value: savedPct === null ? '未采样' : fmtPct(savedPct),
      sub: token?.ok
        ? (savedPct === null
          ? `今日召回 ${fmtCount(token.recallCount)} 次，旧账无省量字段`
          : `今日省 ${fmtCount(token.savedTokens)} tokens · ${fmtCount(token.recallCount)} 次召回`)
        : `未取数${token?.error ? `：${token.error}` : ''}`,
      series: token?.ok ? token.series.slice(-40) : [],
    },
  ];

  const alerts: DashAlert[] = [];
  if (s.storageError) {
    alerts.push({ tone: 'bad', tag: '账本', text: `读取失败：${s.storageError}` });
  }
  if (s.l0Write?.available && !s.l0Write.unlocked) {
    alerts.push({
      tone: 'warn', tag: 'L0', text: '写密钥未解锁：采集会进入 cursor-hold，新记忆无法写入 L0',
      href: 'security.html', linkLabel: '去安全页解锁',
    });
  }
  if (s.health?.status === 'down') {
    alerts.push({ tone: 'bad', tag: '健康', text: `后端健康检查失败：${s.health.detail}` });
  }
  if (s.conflictQueue?.ok && (s.conflictQueue.count ?? 0) > 0) {
    alerts.push({
      tone: 'warn', tag: '冲突', text: `${fmtCount(s.conflictQueue.count)} 条冲突待裁决`,
      href: 'dispute.html', linkLabel: '去裁决',
    });
  }
  if (s.refine?.available && (s.refine.view?.summary.failed ?? 0) > 0) {
    alerts.push({
      tone: 'warn', tag: '补炼', text: `${fmtCount(s.refine.view?.summary.failed)} 行补炼失败（不会自动重试）`,
      href: 'params.html', linkLabel: '去补炼',
    });
  }
  if (s.mcp?.available && mcpPending > 0) {
    alerts.push({
      tone: 'info', tag: 'MCP', text: `${fmtCount(mcpPending)} 个客户端未接入或已关闭`,
      href: 'mcp.html', linkLabel: '看接入',
    });
  }
  if ((s.pendingSync ?? 0) > 0) {
    alerts.push({
      tone: 'info', tag: '同步', text: `${fmtCount(s.pendingSync)} 条待回传`,
      href: 'sync.html', linkLabel: '去同步',
    });
  }

  const rows = s.strata ?? [];
  const layerMax = rows.reduce((m, r) => Math.max(m, r.count), 0);
  const layers: DashLayer[] = rows.map((r) => ({
    layer: r.layer,
    count: r.count,
    pct: layerMax > 0 ? Math.round((r.count / layerMax) * 1000) / 10 : 0,
    color: LAYER_COLOR[r.layer] ?? 'var(--muted)',
  }));

  const refineSummary = s.refine?.available ? s.refine.view?.summary : null;
  const sync = s.sync;
  const usage = s.systemUsage;
  const runtime: DashRuntimeRow[] = [
    {
      label: '内核',
      value: s.kernelMode === 'host' ? '桌面壳 · 本机账本' : '浏览器内存账本',
      tone: s.storageError ? 'bad' : s.kernelMode === 'host' ? 'ok' : 'warn',
      detail: s.kernelMode === 'browser' ? '非本机库，读数不代表真实数据' : undefined,
    },
    {
      label: 'API 健康',
      value: s.health?.status === 'ok' ? '正常' : s.health?.status === 'down' ? '不可用' : '未取数',
      tone: s.health?.status === 'ok' ? 'ok' : s.health?.status === 'down' ? 'bad' : 'mut',
      detail: s.health?.detail,
    },
    {
      label: 'MCP 客户端',
      value: s.mcp?.available ? `${mcpWired} / ${mcpRows.length} 已接入` : '不可用',
      tone: !s.mcp?.available ? 'mut' : mcpPending > 0 ? 'warn' : 'ok',
      detail: s.mcp?.available ? undefined : (s.mcp?.error ?? undefined),
    },
    {
      label: 'LLM 引擎',
      value: s.engines?.available
        ? `${s.engines.engines.length} 个已配置${s.billing?.status === 'ok' ? ` · ${s.billing.live ?? 0}/${s.billing.total ?? 0} 可用` : ''}`
        : '不可用',
      tone: !s.engines?.available ? 'mut' : s.engines.engines.length > 0 ? 'ok' : 'warn',
      detail: s.engines?.available ? undefined : (s.engines?.error ?? undefined),
    },
    {
      label: '补炼队列',
      value: refineSummary
        ? `待 ${refineSummary.pending} · 完成 ${refineSummary.done} · 失败 ${refineSummary.failed}`
        : '不可用',
      tone: !refineSummary ? 'mut' : refineSummary.failed > 0 ? 'warn' : 'ok',
      detail: refineSummary && s.refine?.view && !s.refine.view.engine.usable ? '引擎未就绪：队列会排队但不干活' : undefined,
    },
    {
      label: '同步',
      value: sync ? (sync.wired ? `已接入 · 待回传 ${sync.pendingSync}` : '未接入（不冒充已同步）') : '未取数',
      tone: !sync ? 'mut' : sync.wired ? (sync.pendingSync > 0 ? 'warn' : 'ok') : 'warn',
      detail: sync?.lastReconcileAt ? `最近对账 ${fmtClock(sync.lastReconcileAt)}` : undefined,
    },
    {
      label: '整机占用',
      value: usage?.ok ? `CPU ${fmtPct(usage.cpuPct)} · 内存 ${fmtPct(usage.memPct)}` : '未取数',
      tone: usage?.ok ? 'ok' : 'mut',
      detail: usage?.ok ? `工作集 ${fmtBytes(usage.memUsedBytes)}` : (usage && !usage.ok ? usage.error : undefined),
    },
  ];

  const recalls: DashRecallRow[] = (s.recentRecalls ?? []).slice(0, 8).map((r) => ({
    at: fmtClock(r.at),
    query: r.query?.trim() ? r.query : '未记录查询',
    hits: r.hits,
    quality: r.qualityPct === null ? '未记录' : fmtPct(r.qualityPct, 0),
    layers: r.layers.length ? r.layers.join(' · ') : '未记录',
    requestId: r.request_id || '',
  }));

  const audits: DashAuditRow[] = (rec?.ok ? rec.rows : []).slice(0, 10).map((r) => ({
    t: r.t, action: r.action, memo: r.memo,
  }));

  return {
    kpis,
    alerts,
    layers,
    layerMax,
    runtime,
    recalls,
    audits,
    footer: {
      dataRoot: s.dataRoot?.available && s.dataRoot.root ? s.dataRoot.root : (s.dataRoot?.error ?? '未取数'),
      endpoint: s.health?.detail ?? '未取数',
      loadedAt: fmtClock(s.loadedAt),
      kernelMode: s.kernelMode,
    },
  };
}

/** 把真实序列缩成 sparkline 点串（viewBox 0 0 100 30；空/单点返回空串 = 不画） */
export function sparkPoints(series: number[]): string {
  if (!Array.isArray(series) || series.length < 2) return '';
  const min = Math.min(...series);
  const max = Math.max(...series);
  const span = max - min || 1;
  return series.map((v, i) => {
    const x = (i / (series.length - 1)) * 100;
    const y = 28 - ((v - min) / span) * 26;
    return `${x.toFixed(2)},${y.toFixed(2)}`;
  }).join(' ');
}

/** 计数 → 条宽（0 时给 0，避免「有数字但看不见条」被误读成有量） */
export function barWidth(count: number, max: number): string {
  if (!Number.isFinite(count) || count <= 0 || !Number.isFinite(max) || max <= 0) return '0%';
  return `${Math.max(1, Math.round((count / max) * 1000) / 10)}%`;
}
