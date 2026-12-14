// 知识库接入页（KB-MOUNT v1 §8，2026-12-14 按设计稿落地真实整页）。
// 真源：design/ui/知识库接入页_设计稿_按功能重构.html（五页签）。
// 零演示数据：所有扫描/文档/条目/向量读数来自 kb:invoke(status)；取不到写「未取数」，
// P4/P5/P7 只展示阶段与闸门，不伪造「已接入」。
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useHostTheme } from '../shared/hostTheme.ts';
import { kbInvoke, fmtTime, type KbStatusView, type KbSourceView, type KbVectorSummary } from './knowledgeApi.ts';
import { NotionPanel, FeishuPanel, ImaPanel } from './CloudPanels.tsx';
import { SyncPanel } from './SyncPanel.tsx';
import '../shared/theme.css';
import '../shared/p0.css';
import '../shared/connPage.css';
import './knowledgePage.css';

type TabIndex = 0 | 1 | 2 | 3 | 4;

interface Software {
  key: string;
  name: string;
  note: string;
  how: string;
  direction: string;
  phase: string;
  phaseTone: string;
  state: string;
  stateTone: string;
  action: string;
  kv: Array<[string, string]>;
  foot: string;
}

const SOFTWARE: Software[] = [
  {
    key: 'obsidian', name: 'Obsidian', note: '本地 Markdown vault',
    how: '文件系统只读扫描；不依赖插件、不启 MCP、不改 .obsidian/',
    direction: '单向入', phase: 'P1 首版', phaseTone: 'ok', state: '可接入', stateTone: 'ok', action: '配置',
    kv: [
      ['第一步', '选 vault 根（须含 .obsidian/；无则二次确认）'],
      ['第二步', '分类白名单：规范/复盘全链，手册只索引'],
      ['第三步', '排除草稿/附件；private 不入库'],
      ['第四步', '整篇只读常驻；仅标记块可写，且须在出站显式开启'],
      ['第五步', '试扫 → 看 N 份 / M 条 / 排除分布 → 确认'],
    ],
    foot: '无需 Obsidian 运行、无需插件、不启 MCP；写回只改标记块，须在「巡检与裁决 → 出站」按源显式开启。',
  },
  {
    key: 'notion', name: 'Notion', note: '在线知识库',
    how: '官方 Remote MCP + OAuth；只开只读工具，不走导出中转',
    direction: '单向入', phase: 'P4', phaseTone: 'info', state: '待授权', stateTone: 'warn', action: '配置',
    kv: [
      ['传输', '官方 Remote MCP'],
      ['端点', 'https://mcp.notion.com/mcp'],
      ['鉴权', 'OAuth 2.0，用户级授权'],
      ['工具', '只开 search/fetch/list，禁写'],
      ['状态', 'P4 已接通：填 client_id/secret 后授权即可扫描'],
    ],
    foot: '不导出 Markdown 中转；日全量对账兜底，授权过期暂停不删数据。',
  },
  {
    key: 'feishu', name: '飞书', note: '在线知识库',
    how: 'user OAuth 只读；拉知识库空间/节点树，不做租户全量',
    direction: '单向入', phase: 'P5', phaseTone: 'info', state: '待授权', stateTone: 'warn', action: '配置',
    kv: [
      ['鉴权', 'user OAuth，自建应用（App ID + Secret）'],
      ['范围', '用户可见知识库空间'],
      ['抓取', '空间/节点树 + docx 正文，限深度防环'],
      ['不做', '租户全量、实时事件'],
      ['状态', 'P5 已接通：授权后即可扫描，令牌到期自动续期'],
    ],
    foot: 'App Secret 密文落盘（refresh 必须带它）；节点 403 只标权限不足，不删已入库数据。',
  },
  {
    key: 'ima', name: 'IMA', note: '腾讯 ima 桌面端',
    how: '官方 OpenAPI：笔记正文可读；知识库正文属存取分离，只登记标题级元数据',
    direction: '单向入', phase: 'P7', phaseTone: 'violet', state: '凭据待填', stateTone: 'warn', action: '配置',
    kv: [
      ['形态', 'Client ID + API Key（非 OAuth）'],
      ['接口', '官方 OpenAPI：笔记列表/正文可读'],
      ['边界', '知识库正文固定 220030，只登记标题级元数据'],
      ['范围', '笔记正文入库；不用标题冒充正文'],
      ['位置', '凭据在 ima.qq.com/agent-interface 生成'],
    ],
    foot: '能力矩阵与证据随卡片展示；知识库正文不可读属官方设计边界，不按「已接入」宣传。',
  },
];

const CLASS_ROWS = [
  { key: 'spec', label: '规范决策', how: 'specs/ · 决策 · ADR · 方案 · architecture', mode: '全链提炼', out: '结论、模式、边界' },
  { key: 'postmortem', label: '事故复盘', how: '复盘 · 事故 · incident · postmortem', mode: '全链 · 六项模板', out: '根因与防复发判据' },
  { key: 'manual', label: '手册参考', how: '手册 · 指南 · manual · reference · README', mode: '登记 + 分块向量', out: '不产记忆条目' },
  { key: 'note', label: '过程记录', how: '日志 · 日报 · 周报 · meeting · 纪要', mode: '每篇最多 1 条摘要', out: 'context 一条' },
] as const;

const GATES = [
  ['1', '首次选源与 include/exclude', '决定扫描范围与隐私边界', '一次配置后无人值守'],
  ['2', 'OAuth / 租户或页面授权', '需账号持有人同意；token 过期要重授权', '每次授权人工'],
  ['3', 'private / 出站白名单', '决定什么能出口，误开即泄露', '策略人工'],
  ['4', '删除、前 10 次写回、冲突裁决', '破坏性动作，不静默择一', '人工确认'],
  ['5', '模型 / LLM 就绪与降级确认', '换机需导入模型，不自动下载', '人工确认'],
] as const;

interface ScanResult {
  stats: {
    scanned: number; added: number; changed: number; unchanged: number;
    chunks: number; items_candidate: number; excluded: Record<string, number>;
  };
  pending: number;
  staleItemIds: number;
  lockedBy: number | null;
  /** 试扫/被锁时为空：那一趟没有动向量库 */
  vectors?: KbVectorSummary | null;
}

interface IngestResult {
  written: number; duplicates: number; failed: number;
  memIds: number; scanned: number; pending: number;
  /** null = 宿主没注入补炼队列（浏览器/纯内核），不是「入队 0 条」 */
  refine?: { queued: number; engineUsable: boolean } | null;
  vectors?: KbVectorSummary | null;
}

/** 把向量同步回执翻成人话；取不到数就说「未取数」，不补 0 */
function vectorLine(v: KbVectorSummary | null | undefined): string {
  if (!v) return '向量未同步';
  if (v.reason === 'error') return `向量同步失败：${v.error ?? '未知原因'}`;
  if (v.reason === 'no_embedder') return `向量待编码 ${v.pending} 块（bge-m3 未就绪，未写假向量）`;
  const tail = v.has_more ? '，仍有待编码块' : '';
  return `向量化 ${v.embedded} 块 / 就绪 ${v.ready} 块${v.failed > 0 ? ` / 失败 ${v.failed} 块` : ''}${tail}`;
}

function Kpi({ k, v, d, tone = '', testid }: { k: string; v: string | number; d: string; tone?: string; testid?: string }) {
  return (
    <div className={`kpi ${tone}`} data-testid={testid}>
      <div className="k">{k}</div>
      <div className="v">{v}</div>
      <div className="d">{d}</div>
    </div>
  );
}

function Card({ title, right, foot, children, testid }: {
  title: string; right?: ReactNode; foot?: string; children: ReactNode; testid?: string;
}) {
  return (
    <div className="card" data-testid={testid}>
      <div className="card-hd"><h2>{title}</h2>{right ? <div className="right">{right}</div> : null}</div>
      <div className="card-bd">{children}</div>
      {foot ? <div className="card-ft">{foot}</div> : null}
    </div>
  );
}

export function KnowledgePage() {
  useHostTheme();
  const [tab, setTab] = useState<TabIndex>(0);
  const [status, setStatus] = useState<KbStatusView | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [focusKind, setFocusKind] = useState('obsidian');
  const [pendingRoot, setPendingRoot] = useState<string | null>(null);
  const [lastScan, setLastScan] = useState<ScanResult | null>(null);

  const notify = useCallback((text: string) => setMsg(text), []);
  useEffect(() => {
    if (!msg) return;
    const timer = window.setTimeout(() => setMsg(null), 3600);
    return () => window.clearTimeout(timer);
  }, [msg]);

  const refresh = useCallback(async () => {
    const r = await kbInvoke<KbStatusView>('status');
    setStatus(r.ok && r.data ? r.data : null);
    if (!r.ok) notify(r.error ?? '读取接入状态失败');
  }, [notify]);

  useEffect(() => { void refresh(); }, [refresh]);

  const sources = useMemo<KbSourceView[]>(() => status?.sources ?? [], [status]);
  const obsidian = useMemo(() => sources.filter((s) => s.kind === 'obsidian'), [sources]);
  const selected = obsidian.find((s) => s.source_id === selectedId) ?? obsidian[0] ?? null;
  const scanned = !!status && !!status.lastScanAt;
  const locked = !!status?.lock;
  const changedCount = status?.lastStats && typeof status.lastStats.changed === 'number'
    ? status.lastStats.changed : '未记录';
  const lastScanLock = lastScan
    ? (lastScan.lockedBy === null ? '无锁' : String(lastScan.lockedBy)) : '未取数';
  // 引擎与队列状态一律读宿主真值（status.refine）；读不到就是「未知」，不按默认值断言。
  const refine = status?.refine ?? null;
  const engineUsable = refine?.engine_usable === true

  /**
   * 「最近扫描」按**本源真值**显示（批次124 A 修复）：
   * 扫描器现在每次真扫成功都会回写 `source.cursor.scanned_at`，优先用它。
   * 旧库（本版之前扫过的）没有该字段 → 只有一个源时回退全局 `state.last_scan_at`（此时它确实是这个源的）；
   * 多源并存时不回退，宁可显示「未运行」，也不把 A 的扫描时间算到 B 头上（重扫一次即写入真值）。
   */
  const scanTimeOf = (s: KbSourceView): number | null => {
    if (typeof s.cursor.scanned_at === 'number' && s.cursor.scanned_at > 0) return s.cursor.scanned_at;
    return obsidian.length === 1 ? (status?.lastScanAt ?? null) : null;
  };

  const changeTab = (next: TabIndex) => setTab(next);

  const focus = (kind: string) => {
    setFocusKind(kind);
    setTab(1);
  };

  const pickDir = async () => {
    setBusy(true);
    const picked = await kbInvoke<{ path: string | null; canceled?: boolean }>('pickDir');
    if (!picked.ok) { notify(picked.error ?? '选择目录失败'); setBusy(false); return; }
    const root = picked.data?.path;
    if (!root) { notify('已取消选择'); setBusy(false); return; }
    const created = await kbInvoke('sourceCreate', { root });
    if (!created.ok && created.code === 'need_vault_confirm') {
      setPendingRoot(root);
      notify('该目录没有 .obsidian/，请确认后仍按普通 Markdown 目录接入');
    } else if (!created.ok) {
      notify(created.error ?? '建档失败');
    } else {
      setPendingRoot(null);
      notify(created.data && (created.data as { created?: boolean }).created ? '已建档并锁定只读' : '该目录已建档，策略已刷新');
      await refresh();
    }
    setBusy(false);
  };

  const confirmDir = async () => {
    if (!pendingRoot) return;
    setBusy(true);
    const created = await kbInvoke('sourceCreate', { root: pendingRoot, confirmNonVault: true });
    if (created.ok) {
      setPendingRoot(null);
      notify('已按普通 Markdown 目录建档（只读锁仍常驻）');
      await refresh();
    } else notify(created.error ?? '建档失败');
    setBusy(false);
  };

  const scan = async (dryRun: boolean) => {
    if (!selected) { notify('请先建档一个 Obsidian 源'); return; }
    setBusy(true);
    const r = await kbInvoke<ScanResult>('scan', { sourceId: selected.source_id, dryRun });
    if (r.ok && r.data) {
      setLastScan(r.data);
      const s = r.data.stats;
      notify(dryRun
        ? `试扫完成：${s.scanned} 份 / ${s.chunks} 块 / ${s.items_candidate} 条候选（未写旁表）`
        : `扫描完成：新增 ${s.added} · 变更 ${s.changed} · 未变 ${s.unchanged}；${vectorLine(r.data.vectors)}`);
      if (!dryRun) await refresh();
    } else notify(r.error ?? '扫描失败');
    setBusy(false);
  };

  const ingest = async () => {
    if (!selected) { notify('请先建档一个 Obsidian 源'); return; }
    setBusy(true);
    const r = await kbInvoke<IngestResult>('ingest', { sourceId: selected.source_id });
    if (r.ok && r.data) {
      const ref = r.data.refine;
      const refLine = ref === null || ref === undefined
        ? '补炼未入队（宿主未注入队列）'
        : ref.engineUsable
          ? `已入补炼队列 ${ref.queued} 条`
          : `已入队 ${ref.queued} 条（引擎不可用，暂不消耗额度）`;
      notify(`提炼完成：新写 ${r.data.written} 条 · 去重 ${r.data.duplicates} 条 · 失败 ${r.data.failed} 条；${refLine}；${vectorLine(r.data.vectors)}`);
      await refresh();
    } else notify(r.error ?? '提炼失败');
    setBusy(false);
  };

  const toggleClass = async (key: string) => {
    if (!selected) return;
    const next = new Set(selected.policy.classes ?? []);
    if (next.has(key)) next.delete(key); else next.add(key);
    const r = await kbInvoke('sourcePolicy', { sourceId: selected.source_id, patch: { classes: [...next] } });
    if (!r.ok) notify(r.error ?? '策略保存失败');
    await refresh();
  };

  const toggleEnabled = async (source: KbSourceView) => {
    setBusy(true);
    const r = await kbInvoke('sourcePolicy', { sourceId: source.source_id, patch: { enabled: !source.enabled } });
    notify(r.ok ? (source.enabled ? '已停用该源（旁表与记忆条目保留）' : '已启用该源') : (r.error ?? '状态切换失败'));
    await refresh();
    setBusy(false);
  };

  const setEgress = async (source: KbSourceView, egress: 'deny' | 'preview' | 'confirm') => {
    setBusy(true);
    const r = await kbInvoke('sourcePolicy', { sourceId: source.source_id, patch: { egress } });
    notify(r.ok
      ? (egress === 'deny' ? '已关闭该源写回（deny）' : `已允许该源写回（${egress}）：仍受前 10 次人工确认约束`)
      : (r.error ?? '出站策略保存失败'));
    await refresh();
    setBusy(false);
  };

  const label = (n: number | undefined, unit: string) => (typeof n === 'number' ? `${n}${unit}` : '未取数');
  const focusSoftware = SOFTWARE.find((s) => s.key === focusKind) ?? SOFTWARE[0];

  return (
    <div className="cn-page kb-page" data-testid="knowledge-page">
      <div className="page">
        <div className="page-head" data-testid="kb-head">
          <div>
            <h1>知识库接入</h1>
            <div className="page-sub" data-testid="kb-status-line">
              <span className={`kb-live${scanned ? '' : ' idle'}${locked ? ' warn' : ''}`} />
              知识库软件 <b>4</b> 家
              <span className="sep" />
              已建档只读源 <b data-testid="kb-status-source-count">{status ? sources.length : '未取数'}</b> 个
              <span className="sep" />
              上次扫描 <b>{fmtTime(status?.lastScanAt)}</b>
            </div>
            <div className="lead">只读挂载知识库：原文不动，只沉淀可复用的结论与事故复盘。云侧授权与写回按阶段人工闸门放行。</div>
          </div>
          <div className="ph-actions">
            <button className="btn sm" type="button" onClick={() => void refresh()} disabled={busy}>刷新状态</button>
            <button className="btn sm" type="button" data-testid="kb-scan-btn" onClick={() => void scan(true)} disabled={busy || !selected}>试扫</button>
            <button className="btn primary sm" type="button" data-testid="kb-ingest-btn" onClick={() => void ingest()} disabled={busy || !selected}>确认提炼</button>
          </div>
        </div>

        <div className={`kb-banner ${engineUsable ? 'info' : 'warn'}`} data-testid="kb-engine-banner">
          <span className="bi">{engineUsable ? 'i' : '!'}</span>
          <div>
            {engineUsable ? (
              <>
                <b>引擎可用 · 补炼队列在跑：</b>「大模型配置」的引擎网关可用；知识库新写入的条目自动入队
                （每 15 秒一行、单条最多 3 个引擎、llm_partial 不自动重试）。
                {refine ? `队列：待炼 ${refine.queue_pending} · 已成 ${refine.queue_done ?? 0} · 失败 ${refine.queue_failed ?? 0}。` : ''}
                {refine && refine.cap_enabled ? `今日已用 ${refine.day_rows} / ${refine.cap_rows} 行。` : '当前不限额。'}
                {refine && !refine.queue_enabled ? '队列总开关为关：只入队不补炼，需管理员打开。' : ''}
                {refine?.last_error
                  ? <span data-testid="kb-refine-last-error">最近一次失败：{refine.last_error.reason}（失败行不自动重试，需在参数页点「重试失败行」）</span>
                  : '最近无失败记录。'}
              </>
            ) : (
              <><b>引擎未接入：</b>当前只落 L1 结论型记忆与分块索引，L2–L6 不会自动补炼；无 LLM 时不宣称逐层精炼。</>
            )}
          </div>
        </div>
        <div className="kb-banner info">
          <span className="bi">i</span>
          <div>
            <b>分块向量口径：</b>bge-m3-int8 · 1024 维 · 256/64 分块；模型未就绪时降级提示导入，<b>不自动下载</b>。旁表可重建，Memory 主表不加字段。
            {status?.vectors
              ? `当前已就绪 ${status.vectors.ready} 块 / 待编码 ${status.vectors.pending} 块。`
              : '向量库尚未建立（真扫后自动桥接并编码）。'}
          </div>
        </div>

        <div className="tabs" id="kb-tabs" role="tablist">
          {(['知识库清单', '接入概览', '提炼规则', '补炼与聚合', '巡检与裁决'] as const).map((name, i) => (
            <button
              key={name}
              type="button"
              role="tab"
              aria-selected={tab === i}
              className={`tab${tab === i ? ' active' : ''}`}
              data-t={i}
              data-testid={`kb-tab-${i}`}
              onClick={() => changeTab(i as TabIndex)}
            >
              {name}
              {i === 0 ? <span className="num">4</span> : null}
              {i === 3 ? <span className="num">4</span> : null}
            </button>
          ))}
        </div>

        {/* Tab 0 知识库清单 */}
        <section data-panel="0" hidden={tab !== 0}>
          <div className="kpis">
            <Kpi k="知识库软件" v={4} d="仅列知识库软件，不含其他工具" />
            <Kpi k="已接通" v={4} d="代码通路已接通；真账号端到端待各授权一次" tone="ok" />
            <Kpi k="需授权一次" v={3} d="三家云各需一次真人授权或粘贴凭据" />
            <Kpi k="云端写回" v="未开" d="当前只写 Obsidian 标记块，云侧明确拒绝" tone="warn" />
          </div>

          <Card title="知识库软件清单" right={<span className="note">按 P1–P7 阶段实施；点「配置」看怎么接</span>}
            foot="四家均已接通：Obsidian 本地只读 + 标记块写回；Notion / 飞书 / IMA 云端只读扫描（凭据与授权在下方卡片内完成）。表中「状态」是首次接入前置，实时授权态以卡片内实况为准；云侧写回未开。">
            <div className="table-wrap">
              <table className="table" data-testid="kb-software-list">
                <thead><tr><th>知识库</th><th>怎么接入</th><th>方向</th><th>阶段</th><th>状态</th><th className="act">操作</th></tr></thead>
                <tbody>
                  {SOFTWARE.map((s) => (
                    <tr key={s.key} data-testid={`kb-software-${s.key}`}>
                      <td><b>{s.name}</b><div className="note">{s.note}</div></td>
                      <td>{s.how}</td>
                      <td>{s.direction}</td>
                      <td><span className={`badge ${s.phaseTone}`}>{s.phase}</span></td>
                      <td><span className={`badge ${s.stateTone}`}>{s.state}</span></td>
                      <td className="act"><button className="btn xs" type="button" onClick={() => focus(s.key)}>{s.action}</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>

          <div className="kb-grid2 mt14">
            <Card title="Obsidian 配置" right={<span className="badge ok">P1</span>} foot={SOFTWARE[0].foot}>
              <dl className="kv">
                {SOFTWARE[0].kv.map(([k, v]) => <div key={k} className="kb-kvrow"><dt>{k}</dt><dd>{v}</dd></div>)}
              </dl>
            </Card>
            <Card title="Notion 配置" right={<span className="badge info">P4</span>} foot={SOFTWARE[1].foot} testid="kb-panel-notion">
              <NotionPanel />
            </Card>
            <Card title="飞书 配置" right={<span className="badge info">P5</span>} foot={SOFTWARE[2].foot} testid="kb-panel-feishu">
              <FeishuPanel />
            </Card>
            <Card title="IMA 配置" right={<span className="badge violet">P7</span>} foot={SOFTWARE[3].foot} testid="kb-panel-ima">
              <ImaPanel />
            </Card>
          </div>
        </section>

        {/* Tab 1 接入概览 */}
        <section data-panel="1" hidden={tab !== 1}>
          <div className="kpis">
            <Kpi k="已扫描文档" v={status?.docs.total ?? '未取数'} d="仅统计纳入白名单的文件" testid="kb-doc-count" />
            <Kpi k="已写入条目" v={status?.items.written ?? '未取数'} d="进入记忆主账本的可复用结论" tone="ok" />
            <Kpi k="待提炼候选" v={status?.items.candidate ?? '未取数'} d="内容指纹变更或新增" tone="warn" />
            <Kpi k="分块就绪" v={status?.vectors?.ready ?? '未取数'} d={status?.vectors ? `${status.vectors.model} · ${status.vectors.dim} 维` : '向量库尚未建立'} />
          </div>

          {focusKind !== 'obsidian' ? (
            <div className="kb-banner info"><span className="bi">i</span><div><b>当前聚焦：{focusSoftware.name}。</b>{focusSoftware.how}。填好凭据后在该卡片内点按钮即可建档，不需要另改配置文件。</div></div>
          ) : null}

          <Card title="三层数据（旁表可重建，主表是唯一账本）" right={<span className="badge violet">Memory 主表不加字段</span>}
            foot="源文件删除只影响前两层；记忆条目只降权、不连带删除。旁表丢弃最多丢索引与出处，不丢已写入的记忆。">
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>层</th><th>内容</th><th>真源</th><th>可重建</th><th>落点</th></tr></thead>
                <tbody>
                  <tr><td><b>原文快照</b></td><td>规范化 Markdown、frontmatter、附件引用</td><td>否（源在 vault/云）</td><td>是</td><td className="kb-mono">catalog.json</td></tr>
                  <tr><td><b>分块与向量</b></td><td>chunk 文本、token 数、1024 维向量</td><td>否</td><td>是</td><td className="kb-mono">chunks.sqlite.db</td></tr>
                  <tr><td><b>记忆条目</b></td><td>结论句、分类、置信度、出处</td><td><b>是（主账本）</b></td><td>否（需重提炼）</td><td className="kb-mono">memories.db.json</td></tr>
                </tbody>
              </table>
            </div>
          </Card>

          <div className="kb-grid2 mt14">
            <Card title="挂载目录" right={<span className="badge ok"><span className="dot" />只读已锁定</span>}
              foot="旁表目录 <dataRoot>/knowledge/：sources / catalog / chunks / items / tombstones / conflicts / state / egress。">
              <dl className="kv">
                <div className="kb-kvrow"><dt>vault 根目录</dt><dd>
                  <div className="kb-pathrow">
                    <input className="kb-input" readOnly value={selected?.root ?? '未配置'} data-testid="kb-vault-root" />
                    <button className="btn xs" type="button" data-testid="kb-pick-dir" onClick={() => void pickDir()} disabled={busy}>选择</button>
                  </div>
                  {pendingRoot ? (
                    <div className="kb-confirm">
                      <span className="note">目录无 .obsidian/：{pendingRoot}</span>
                      <button className="btn xs primary" type="button" onClick={() => void confirmDir()} disabled={busy}>确认按普通目录接入</button>
                    </div>
                  ) : null}
                </dd></div>
                <div className="kb-kvrow"><dt>识别格式</dt><dd>.md / .markdown；.txt 默认关</dd></div>
                <div className="kb-kvrow"><dt>默认排除</dt><dd>.obsidian/ · .trash/ · Templates/ · *.canvas · 附件</dd></div>
                <div className="kb-kvrow"><dt>跳过记状态</dt><dd>&gt;2MiB · 非 UTF-8 · 离线占位 · 符号链接 · 空文件</dd></div>
                <div className="kb-kvrow"><dt>写入权限</dt><dd><span className="badge warn">仅标记块可写</span> <span className="note">整篇不写；须在「出站」按源显式开启，前 10 次人工确认</span></dd></div>
                <div className="kb-kvrow"><dt>内容指纹</dt><dd className="kb-mono">sha256（规范化正文）</dd></div>
              </dl>
              <div className="kb-sw-locked"><span className="switch on" aria-hidden="true" /> 原文只读（不可关闭）</div>
            </Card>

            <Card title="接入链路" right={<span className="badge violet">五段式</span>}
              foot="增量：启动 + 每 10 分钟 + 手动试扫；文件监听仅加速。每批 200 份 / 5 分钟一事务。">
              <div className="kb-flow">
                <div className="kb-step"><b>01</b><span>扫描解析</span><em>只读 · 分类 · 快路径</em></div>
                <div className="kb-step"><b>02</b><span>分块向量</span><em>256/64 · bge-m3</em></div>
                <div className="kb-step ghost"><b>03</b><span>拆条提炼</span><em>引文硬门 · 12 条上限</em></div>
                <div className="kb-step ghost"><b>04 / 05</b><span>补炼 · 巡检</span><em>逐层 · stale · 聚合</em></div>
              </div>
              <div className="note mt12">只读源 → 旁表 → 记忆主表；回流只改标记块，不整篇覆写。</div>
              {lastScan ? (
                <div className="kb-lastscan">最近一次{lastScan.stats ? '扫描' : ''}：{label(lastScan.stats?.scanned, ' 份')} / {label(lastScan.pending, ' 条待写')} / 扫描锁 {lastScanLock}</div>
              ) : null}
            </Card>
          </div>

          <Card title="已建档只读源" right={<span className="note">只读锁恒 true，停用只停扫描不删数据</span>} testid="kb-source-card">
            {sources.length === 0 ? (
              <div className="kb-empty" data-testid="kb-source-empty">尚未建档。点上方「选择」挑一个 Obsidian vault 根目录；无 .obsidian/ 时会二次确认。</div>
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <thead><tr><th>源 ID</th><th>根目录</th><th>分类</th><th>只读</th><th>出站</th><th>最近扫描</th><th className="act">操作</th></tr></thead>
                  <tbody>
                    {sources.map((s) => (
                      <tr key={s.source_id} data-testid={`kb-source-${s.source_id}`}>
                        <td className="kb-mono">{s.source_id}</td>
                        <td className="kb-mono">{s.root}</td>
                        <td>{(s.policy.classes ?? []).join(' / ') || '未记录'}</td>
                        <td><span className={`badge ${s.policy.readOnly ? 'ok' : 'bad'}`}>{s.policy.readOnly ? '锁定' : '异常'}</span></td>
                        <td><span className="badge">{s.policy.egress}</span></td>
                        <td>{fmtTime(scanTimeOf(s))}</td>
                        <td className="act">
                          <button className="btn xs" type="button" onClick={() => setSelectedId(s.source_id)}>选中</button>
                          <button className="btn xs" type="button" onClick={() => void toggleEnabled(s)} disabled={busy}>{s.enabled ? '停用' : '启用'}</button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </section>

        {/* Tab 2 提炼规则 */}
        <section data-panel="2" hidden={tab !== 2}>
          <Card title="文档分类白名单" right={<span className="note">路径/标题优先，frontmatter.kb_class 可覆盖</span>}
            foot="手册类仍可检索（分块向量），但不产记忆条目。私有内容 0 chunk / 0 向量 / 0 出站。">
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>分类</th><th>识别方式</th><th>处理方式</th><th>产出</th><th className="act">启用</th></tr></thead>
                <tbody>
                  {CLASS_ROWS.map((row) => {
                    const on = !!selected && (selected.policy.classes ?? []).includes(row.key);
                    return (
                      <tr key={row.key}>
                        <td><span className="badge info">{row.label}</span></td>
                        <td>{row.how}</td>
                        <td>{row.mode}</td>
                        <td>{row.out}</td>
                        <td className="act">
                          <button
                            type="button"
                            className={`switch${on ? ' on' : ''}`}
                            data-testid={`kb-class-${row.key}`}
                            aria-label={`${row.label}分类开关`}
                            aria-pressed={on}
                            disabled={!selected || busy}
                            onClick={() => void toggleClass(row.key)}
                          />
                        </td>
                      </tr>
                    );
                  })}
                  <tr><td><span className="badge">草稿</span></td><td>草稿 · 待定 · draft:true · kb:false</td><td>跳过</td><td>不入库</td><td className="act"><span className="switch" aria-disabled="true" /></td></tr>
                </tbody>
              </table>
            </div>
            {!selected ? <div className="note mt12">未建档时开关不可操作；先到「接入概览」选择 vault 根。</div> : null}
          </Card>

          <div className="kb-grid2 mt14">
            <Card title="拆条字段要求" right={<span className="badge bad">引文硬门 quote_miss</span>}>
              <table className="table">
                <thead><tr><th>字段</th><th>约束</th></tr></thead>
                <tbody>
                  <tr><td>结论</td><td>一句可执行，≤120 字</td></tr>
                  <tr><td>缘由</td><td>≤200 字</td></tr>
                  <tr><td>适用/不适用</td><td>各 ≤120 字</td></tr>
                  <tr><td>原文引句</td><td><b>规范化后逐字命中</b>，≤200 字；不命中即 rejected:quote_miss</td></tr>
                  <tr><td>来源位置</td><td className="kb-mono">obsidian://&lt;vault_id&gt;/&lt;path&gt;#&lt;heading_path&gt;</td></tr>
                  <tr><td>分块</td><td>256 tokens / 重叠 64；bge-m3-int8 1024 维</td></tr>
                  <tr><td>上限</td><td>12 条/文档（只限 item，不限 chunk）</td></tr>
                </tbody>
              </table>
              <div className="note mt12">引文逐字比对是防幻觉的唯一硬判据；无 LLM 时只落 L1 结论 + 分块索引。</div>
            </Card>

            <Card title="事故复盘六项模板" right={<span className="badge warn">不足 4 项降为摘要</span>}>
              <table className="table">
                <thead><tr><th>#</th><th>项目</th><th>填写要求</th></tr></thead>
                <tbody>
                  {[['1', '现象', '观察与告警'], ['2', '影响', '范围与损失'], ['3', '根因', '与表象区分开'], ['4', '处置', '止血与恢复'], ['5', '预防', '根治与防复发'], ['6', '证据', '日志/调用栈/采样']].map((row) => (
                    <tr key={row[0]}><td>{row[0]}</td><td>{row[1]}</td><td>{row[2]}</td></tr>
                  ))}
                </tbody>
              </table>
              <div className="note mt12">不足 4 项标 template_incomplete，只产 1 条摘要。禁止跨文档聚合：L4 只能来自同一条 L3。</div>
            </Card>
          </div>
        </section>

        {/* Tab 3 补炼与聚合 */}
        <section data-panel="3" hidden={tab !== 3}>
          <Card title="逐层精炼状态"
            right={<span className={`badge ${engineUsable ? (refine && (refine.queue_failed ?? 0) > 0 ? 'warn' : 'ok') : 'warn'}`}>
              {engineUsable
                ? (refine && (refine.queue_failed ?? 0) > 0 ? '引擎可用 · 有失败行' : '引擎可用 · 队列在跑')
                : '引擎未接入 · 仅落第一层'}
            </span>}>
            <div className="kb-layers">
              {[
                ['L1', '结论型记忆', '写入即生成', false],
                ['L2', '条目摘要', engineUsable ? '队列补炼' : '待引擎', true],
                ['L3', '事实与得失', engineUsable ? '队列补炼' : '待引擎', true],
                ['L4', '模式归纳', engineUsable ? '队列补炼' : '待引擎', true],
                ['L5', '洞察认知', engineUsable ? '队列补炼' : '待引擎', true],
                ['L6', '索引视图', engineUsable ? '队列补炼' : '待引擎', true],
              ].map(([id, name, state, off]) => (
                <div key={id as string} className={`kb-layer${off ? ' off' : ''}`}><b>{id}</b><span>{name}</span><em>{state}</em></div>
              ))}
            </div>
            <div className="kb-banner info mt12"><span className="bi">i</span><div>第四层「模式归纳」只从同一条结论往上长，不做跨文档聚合。跨文档的可用模式与洞察边界由下方聚合流程产出，并需人工确认。</div></div>
          </Card>

          <div className="kb-grid2 mt14">
            <Card title="后台补炼额度">
              <dl className="kv">
                <div className="kb-kvrow"><dt>每日上限</dt><dd>{refine === null ? '未取数' : refine.cap_enabled ? `${refine.cap_rows} 行` : '不限额'} <span className="note">（管理员可放开）</span></dd></div>
                <div className="kb-kvrow"><dt>今日已用</dt><dd className="kb-mono">{refine === null ? '未取数' : `${refine.day_rows} 行`}</dd></div>
                <div className="kb-kvrow"><dt>队列积压</dt><dd className="kb-mono">{refine === null ? '未取数' : `${refine.queue_pending} 条`}</dd></div>
                <div className="kb-kvrow"><dt>单条尝试</dt><dd>最多 3 个引擎</dd></div>
                <div className="kb-kvrow"><dt>部分完成</dt><dd>llm_partial 不自动重试，人工点选</dd></div>
              </dl>
              <div className="note mt12">知识库提炼完成后立即入队（不再等下次重启）；队列自己判「引擎没就绪就不起活、不判死、不占额度」。补炼按文档优先级 × 变更量排队，大库首轮排队不绕额度。</div>
            </Card>
            <Card title="跨条目聚合" right={<span className="badge violet">人工确认</span>} foot="跨文档模式与洞察边界走这里，不靠逐层补炼；不宣称全自动。">
              <ul className="kb-list">
                <li>至少 <b>2 条独立证据</b>才生成模式候选</li>
                <li>证据互相冲突时不生成，先进入裁决</li>
                <li>候选需人工审批，审批通过后写回</li>
                <li>写回使用独立入口，不重跑整轮反思</li>
              </ul>
            </Card>
          </div>

          <Card title="全自动边界 · 5 个人工闸门" right={<><span className="badge ok">读方向可无人值守</span><span className="badge warn">写方向异常驱动</span></>}
            foot="读方向：首次选源后 10 分钟增量 + 每日对账，无人逐篇操作。其余进异常队列，按周处理。">
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>#</th><th>闸门</th><th>为什么必须人工</th><th>自动化程度</th></tr></thead>
                <tbody>{GATES.map((g) => <tr key={g[0]}><td>{g[0]}</td><td>{g[1]}</td><td>{g[2]}</td><td><span className="badge warn">{g[3]}</span></td></tr>)}</tbody>
              </table>
            </div>
          </Card>
        </section>

        {/* Tab 4 巡检与裁决 */}
        <section data-panel="4" hidden={tab !== 4}>
          <div className="kpis">
            <Kpi k="纳入巡检文档" v={status?.docs.total ?? '未取数'} d="指纹表已登记" />
            <Kpi k="原文已改" v={changedCount} d="结论标记过期并降权" tone="bad" />
            <Kpi k="原文已移除" v={status?.docs.missing ?? '未取数'} d="退出召回，不删条目" tone="warn" />
          </div>

          <SyncPanel />

          <Card title="巡检与删除生命周期" right={<span className="badge violet">active → missing → deleted → purged</span>}
            foot="私有内容 0 chunk / 0 向量 / 0 出站；源文件删除只影响旁表，记忆主账本保留出处。">
            <dl className="kv">
              <div className="kb-kvrow"><dt>巡检频率</dt><dd>10 分钟增量 · 每日全量对账</dd></div>
              <div className="kb-kvrow"><dt>变更判定</dt><dd className="kb-mono">mtime+size 快路径 → content_hash</dd></div>
              <div className="kb-kvrow"><dt>重命名/移动</dt><dd>同 hash 保留 doc_id，只更新 path 与出处</dd></div>
              <div className="kb-kvrow"><dt>删除宽限</dt><dd><b>7 天</b>：连续 2 次全量缺失 → deleted，Memory 标 stale 降权，<b>不删条目</b></dd></div>
              <div className="kb-kvrow"><dt>彻底清除</dt><dd>deleted + <b>30 天</b> 删 chunk/向量/快照；tombstone 再留 <b>90 天</b></dd></div>
              <div className="kb-kvrow"><dt>恢复</dt><dd>同 hash 再出现 → 同 doc_id 复活，清 stale</dd></div>
              <div className="kb-kvrow"><dt>异常队列</dt><dd>引句未命中 · 超限 · 编码错 · 离线 · 权限不足 · 写回校验失败（按周处理）</dd></div>
              <div className="kb-kvrow"><dt>状态存放</dt><dd>旁表 items.jsonl + kb:stale 标签，Memory 主表不加字段</dd></div>
            </dl>
          </Card>

          <Card title="出站（egress）默认关闭" right={<span className="badge bad">默认 deny · 逐源开启</span>}
            foot="这是写回白名单的唯一入口：deny 时 plan 照出但闸门拒写；开启后仍受「前 10 次人工确认 + 10 秒节流 + 20 条/批」约束。">
            <dl className="kv">
              <div className="kb-kvrow"><dt>三档模式</dt><dd>预览 preview → 确认 confirm → 自动 auto（本版 confirm 已可写回，auto 仍按人工闸门走）</dd></div>
              <div className="kb-kvrow"><dt>永不出口</dt><dd>私有 · L0 密文 · 令牌/密钥 · 绝对路径 · 未确认个人记忆</dd></div>
              <div className="kb-kvrow"><dt>可撤销</dt><dd>写回前存快照，最多 5 版，undo 同审计链</dd></div>
              <div className="kb-kvrow"><dt>写回范围</dt><dd>P6 只改 Obsidian 本地文件的 <span className="kb-mono">&lt;!-- memagent:begin/end --&gt;</span> 标记块</dd></div>
            </dl>
            {sources.length === 0 ? (
              <div className="kb-empty">还没有接入源：先建档再决定出站。</div>
            ) : (
              <div className="table-wrap mt12">
                <table className="table" data-testid="kb-egress-table">
                  <thead><tr><th>源</th><th>类型</th><th>当前出站</th><th className="act">设为</th></tr></thead>
                  <tbody>
                    {sources.map((src) => (
                      <tr key={src.source_id}>
                        <td className="kb-mono">{src.source_id}</td>
                        <td>{src.kind}</td>
                        <td><span className={`badge ${src.policy.egress === 'deny' ? 'bad' : 'ok'}`}>{src.policy.egress}</span></td>
                        <td className="act">
                          <button className="btn xs" type="button" disabled={busy || src.policy.egress === 'deny'}
                            onClick={() => void setEgress(src, 'deny')}>关闭</button>
                          <button className="btn xs" type="button" disabled={busy || src.policy.egress === 'preview'}
                            onClick={() => void setEgress(src, 'preview')}>预览</button>
                          <button className="btn xs primary" type="button" disabled={busy || src.policy.egress === 'confirm'}
                            onClick={() => void setEgress(src, 'confirm')}>允许写回</button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </section>
      </div>

      {msg ? <div className="toast show" role="status" data-testid="kb-toast">{msg}</div> : null}
    </div>
  );
}
