// 记忆层级管理页（REQ-006 / P8 · 19.11）
// 版式按 2026-12-04 设计稿：概览 / 分层查阅（层轨道 + 单表 + 详情）/ L0（四卡 + 条目）/ 规则（阈值 + 安全 + 规格）。
// 数据真相 = 本机账本（coreListMemories + coreBrowse + coreLoadGrowthConfig + coreLoadL0Audit）；无种子、不补数。
import React, { useEffect, useMemo, useState } from 'react';
import {
  coreBrowse, coreListMemories, coreUpdateContent, openMemoryFile,
} from './coreMemoryOps.ts';
import { hostCall } from '../../desktop/hostBridge.ts';
import { currentSessionId, useSessionContext } from '../shared/session.ts';
import { LAYER_SPECS, L0_POLICY } from '../../core/memagent/layerRules.ts';
import { QUALITY_GATE_VERSION } from '../../core/memagent/qualityGate.ts';
import type { MemoryRecord } from './types.ts';
import { useToast } from './useToast.tsx';
import { KernelLoadError, kernelErrorText, useKernelLoad } from '../shared/kernelLoad.tsx';
import { DEFAULT_PROJECT_ID, listProjectIds } from '../shared/kernelProjects.ts';
import { useL0Session, formatRemaining } from '../shared/useL0Session.ts';
import { fmtLayerGen } from '../shared/layerTime.ts';
import { LayerFilterBar, LayerPager } from './LayerFilterBar.tsx';
import { LayerMemoryTable } from './LayerMemoryTable.tsx';
import { statusLabel, typeLabel } from './layerLabels.ts';
import { publishSelection } from '../shared/selectionChannel.ts';
import {
  filterLayerPaged, initialLayerSource, LAYER_DEFAULT_FILTER,
} from './layerFilter.ts';
import type { LayerFilterState } from './layerFilter.ts';
import { useHostTheme } from '../shared/hostTheme.ts';
import { coreLoadGrowthConfig, coreSaveGrowthConfig } from '../growth/coreGrowth.ts';
import { newRequestId } from '../kernel.ts';
import { coreLoadL0Audit, type L0AuditRow } from '../security/coreSecurity.ts';
import type { GrowthConfig, LayerThresholds } from '../../shared/growthConfig.ts';
import './layeredPage.css';
import '../shared/p7Layer.css';
import '../shared/p7Compat.css';

export type LayerId = 'L6' | 'L5' | 'L4' | 'L3' | 'L2' | 'L1' | 'L0';
type ShownLayer = Exclude<LayerId, 'L0'>;

const LAYERS: { id: LayerId; name: string; plain: string; color: string }[] = [
  { id: 'L6', name: '快速索引', plain: '关键词索引', color: '#fbbf24' },
  { id: 'L5', name: '一句话要点', plain: '一句话概括', color: '#f472b6' },
  { id: 'L4', name: '规律总结', plain: '共同规律', color: '#c084fc' },
  { id: 'L3', name: '经验得失', plain: '有用与无用', color: '#818cf8' },
  { id: 'L2', name: '对话摘要', plain: '对话浓缩', color: '#38bdf8' },
  { id: 'L1', name: '清洗后的原文', plain: '脱敏原文', color: '#22d3ee' },
  { id: 'L0', name: '原始对话', plain: '加密原文', color: '#8fa3bc' },
];
const SHOWN_LAYERS: ShownLayer[] = ['L6', 'L5', 'L4', 'L3', 'L2', 'L1'];
const RULE_LAYERS: ShownLayer[] = ['L6', 'L5', 'L4', 'L3', 'L2', 'L1'];
const L0_ACTION_TEXT: Record<string, string> = {
  l0_auth_fail: '鉴权失败',
  l0_auth_grant: '发放授权',
  l0_auth_request: '查阅申请',
  l0_auth_revoke: '撤销授权',
  l0_auth_expire: '会话结束',
  l0_view: '查看 L0',
  l0_write: '写入 L0',
  l0_admin: 'L0 管理',
  security_change: '安全变更',
};

type LayerContentMap = Record<LayerId, Record<string, string | null>>;
type L0View = 'none' | 'session' | 'self';

function shortTime(iso: string | number | null): string {
  if (iso === null) return '未记录';
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '未记录';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function fmtCount(n: number | null): string {
  return n === null ? '未取数' : String(n);
}

function layerSpec(id: ShownLayer) {
  return LAYER_SPECS.find((s) => s.id === id);
}

function capText(id: LayerId): string {
  if (id === 'L0') return '不适用';
  const spec = layerSpec(id);
  if (!spec) return '未取数';
  if (id === 'L6') return `关键词 ≤${spec.maxKeywords ?? 30}`;
  return spec.maxChars === null ? '无上限' : `≤${spec.maxChars} 字`;
}

function startText(id: LayerId): string {
  if (id === 'L0') return '不适用';
  return layerSpec(id)?.mustStartWith ?? '无';
}

export function MemoryLayeredPage({ load = coreListMemories }: { load?: () => Promise<MemoryRecord[]> } = {}) {
  useHostTheme();
  const toast = useToast();
  const ledger = useKernelLoad('memory-layered', load);
  const memories = ledger.data ?? [];
  const { phase } = ledger;
  const { role } = useSessionContext();

  const [tab, setTab] = useState<'overview' | 'browse' | 'l0' | 'rules'>('overview');
  const [activeLayer, setActiveLayer] = useState<ShownLayer>('L1');
  const [selectedMemId, setSelectedMemId] = useState<string | null>(null);
  const [selectedLayer, setSelectedLayer] = useState<LayerId | null>(null);
  const [layerContent, setLayerContent] = useState<LayerContentMap>({
    L6: {}, L5: {}, L4: {}, L3: {}, L2: {}, L1: {}, L0: {},
  });
  const [failedLayers, setFailedLayers] = useState<LayerId[]>([]);
  const [layerError, setLayerError] = useState<string | null>(null);
  const [browseTick, setBrowseTick] = useState(0);

  const [layerFilters, setLayerFilters] = useState<Record<LayerId, LayerFilterState>>(() => {
    const source = initialLayerSource(location.search);
    const base = { ...LAYER_DEFAULT_FILTER, source };
    return {
      L6: { ...base }, L5: { ...base }, L4: { ...base }, L3: { ...base },
      L2: { ...base }, L1: { ...base }, L0: { ...base },
    };
  });

  const [cfg, setCfg] = useState<GrowthConfig | null>(null);
  const [thrEditing, setThrEditing] = useState(false);
  const [thrDraft, setThrDraft] = useState<Record<string, string>>({});
  const [thrMsg, setThrMsg] = useState('读取中…');
  const [thrSaving, setThrSaving] = useState(false);

  const [l0Pwd, setL0Pwd] = useState('');
  const [l0GrantId, setL0GrantId] = useState('');
  const [l0Msg, setL0Msg] = useState('未解锁 · L0 不参与检索');
  const [l0View, setL0View] = useState<L0View>('none');
  const [l0Audit, setL0Audit] = useState<L0AuditRow[] | null>(null);
  const [l0AuditErr, setL0AuditErr] = useState('');
  const [l0AuditTick, setL0AuditTick] = useState(0);
  const [selfBusy, setSelfBusy] = useState(false);
  const [reqProjects, setReqProjects] = useState(DEFAULT_PROJECT_ID);
  const [reqReason, setReqReason] = useState('');
  const [reqMsg, setReqMsg] = useState<string | null>(null);

  useEffect(() => {
    void listProjectIds().then((ps) => { if (ps.length > 0) setReqProjects(ps.join(', ')); });
  }, []);

  const clearL0Content = React.useCallback(() => {
    setLayerContent((prev) => ({ ...prev, L0: {} }));
  }, []);
  const l0Session = useL0Session({
    onExpired: (reason) => {
      clearL0Content();
      setL0View('none');
      setL0Msg(reason === 'idle_5min' ? '已自动锁定 · 5 分钟无操作' : '会话已被回收 · 请重新解锁');
      toast.show('L0 已自动锁定');
    },
  });
  const l0Unlocked = !!l0Session.session;
  const l0Visible = l0Unlocked || l0View === 'self';

  // 账本到手后并行拉 L1–L6；失败层单独点名，不用 0 冒充“该层为空”。
  useEffect(() => {
    if (phase !== 'ok') return;
    let alive = true;
    const layers: ShownLayer[] = [...SHOWN_LAYERS];
    void Promise.allSettled(layers.map((layer) => coreBrowse(layer))).then((results) => {
      if (!alive) return;
      const failed: LayerId[] = [];
      setLayerContent((prev) => {
        const next = { ...prev };
        layers.forEach((layer, i) => {
          const r = results[i];
          if (r.status === 'fulfilled' && r.value) {
            const map: Record<string, string | null> = {};
            for (const row of r.value.rows) map[row.mem_id] = row.content;
            next[layer] = map;
          } else {
            failed.push(layer);
          }
        });
        return next;
      });
      setFailedLayers(failed);
      if (failed.length === 0) {
        setLayerError(null);
      } else {
        const first = results[layers.indexOf(failed[0] as ShownLayer)] as PromiseRejectedResult;
        setLayerError(`${failed.join('、')} 层内容未取数（不是该层为空）：${kernelErrorText(first.reason)}`);
      }
    });
    return () => { alive = false; };
  }, [phase, browseTick]);

  useEffect(() => {
    coreLoadGrowthConfig()
      .then((next) => { setCfg(next); setThrMsg('账本当前值'); })
      .catch((e) => { setThrMsg(`未取数：${String((e as Error)?.message ?? e)}`); });
  }, []);

  useEffect(() => {
    if (tab !== 'l0') return;
    let alive = true;
    setL0AuditErr('');
    coreLoadL0Audit(30)
      .then((rows) => { if (alive) setL0Audit(rows); })
      .catch((e) => { if (alive) { setL0Audit([]); setL0AuditErr(String((e as Error)?.message ?? e)); } });
    return () => { alive = false; };
  }, [tab, l0View, l0AuditTick]);

  async function handleUnlock() {
    if (l0Pwd.length < 8) {
      toast.show('L0 密码至少 8 位');
      return;
    }
    if (role === 'member' && !l0GrantId.trim()) {
      toast.show('成员需填 grant_id + 一次性密码');
      return;
    }
    const u = await l0Session.unlock(l0Pwd, role === 'member' ? l0GrantId : undefined);
    if (!u.ok) {
      setL0Msg(`解锁失败 · ${u.error}`);
      toast.show(`L0 解锁失败：${u.error}`);
      setL0AuditTick((t) => t + 1);
      return;
    }
    const result = await coreBrowse('L0', u.session.l0_session_id);
    if (!result) {
      await l0Session.lock();
      setL0Msg('解锁失败或会话已过期');
      return;
    }
    const map: Record<string, string | null> = {};
    for (const row of result.rows) map[row.mem_id] = row.content;
    setLayerContent((prev) => ({ ...prev, L0: map }));
    setL0View('session');
    setL0Pwd('');
    setL0Msg('已解锁 · 空闲 5 分钟自动锁定');
    setL0AuditTick((t) => t + 1);
    toast.show('L0 已解锁');
  }

  async function handleLock() {
    await l0Session.lock();
    setL0Pwd('');
    clearL0Content();
    setL0View('none');
    setL0Msg('已锁定 · L0 不参与检索');
    setL0AuditTick((t) => t + 1);
  }

  async function handleSelfBrowse() {
    setSelfBusy(true);
    try {
      const r = await hostCall<{
        ok: true; mine: number; decrypted: number; locked: boolean;
        no_owner?: number; rows: Array<{ mem_id: string; content: string }>;
      } | { ok: false; error: string; locked?: boolean }>('l0:selfBrowse', [currentSessionId()]);
      if (!r || r.ok !== true) {
        const msg = r && !r.ok ? r.error : '宿主桥未就绪';
        setL0Msg(`本人直读失败 · ${msg}`);
        toast.show(`本人直读失败：${msg}`);
        return;
      }
      const map: Record<string, string | null> = {};
      for (const row of r.rows) map[row.mem_id] = row.content;
      setLayerContent((prev) => ({ ...prev, L0: map }));
      setL0View('self');
      setL0Msg(`本人直读 · 已解 ${r.decrypted} 条${r.no_owner ? ` · ${r.no_owner} 条无归属` : ''}`);
      setL0AuditTick((t) => t + 1);
      toast.show(`已直读本人 L0 ${r.decrypted} 条`);
    } catch (e) {
      setL0Msg(`本人直读失败 · ${String((e as Error)?.message ?? e)}`);
    } finally {
      setSelfBusy(false);
    }
  }

  async function handleRequest() {
    const ids = reqProjects.split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean);
    if (ids.length === 0) {
      setReqMsg('请填写项目 ID');
      return;
    }
    const r = await l0Session.requestAccess(ids, reqReason.trim() || undefined);
    setReqMsg(r.ok ? `已提交 ${r.request_id}` : `申请失败：${r.error}`);
    if (r.ok) setL0AuditTick((t) => t + 1);
  }

  function setLayerFilter(layer: LayerId, next: LayerFilterState) {
    setLayerFilters((prev) => ({ ...prev, [layer]: next }));
  }

  function hasLayerContent(layer: LayerId, m: MemoryRecord): boolean {
    const c = layerContent[layer]?.[m.id];
    return !!c && c.trim().length > 0;
  }

  function pagedForLayer(layer: LayerId) {
    const f = layerFilters[layer];
    return filterLayerPaged(memories, f, { page: f.page, pageSize: f.pageSize }, (m) => hasLayerContent(layer, m));
  }

  const cipherCount = memories.filter((m) => m.has_l0 || m.has_l0_enc).length;
  function layerFilled(id: LayerId): number | null {
    if (id === 'L0') return cipherCount;
    if (failedLayers.includes(id)) return null;
    return memories.reduce((n, m) => n + (hasLayerContent(id, m) ? 1 : 0), 0);
  }

  function layerOwn(id: ShownLayer): number {
    return memories.filter((m) => (m.layer ?? 'L1') === id).length;
  }

  const missingLayer = memories.filter((m) => !m.layer).length;
  const lockedMemories = memories.filter((m) => m.locked).length;
  const genMissing = memories.filter((m) => !m.layers_generated_at).length;
  const ranked = SHOWN_LAYERS
    .map((id) => ({ id, n: layerFilled(id) }))
    .filter((x): x is { id: ShownLayer; n: number } => x.n !== null)
    .sort((a, b) => b.n - a.n);
  const topLayer = ranked[0] ?? null;
  const lowLayer = ranked[ranked.length - 1] ?? null;
  // 各层填充数相同（常见于空账本）：不硬挑一层冒充“最多/最少”
  const tiedFill = topLayer !== null && lowLayer !== null && topLayer.n === lowLayer.n;
  const filledTotal = SHOWN_LAYERS.reduce((sum, id) => sum + (layerFilled(id) ?? 0), 0);
  const failedShown = SHOWN_LAYERS.filter((id) => failedLayers.includes(id));

  function pickLayer(id: LayerId) {
    if (id === 'L0') { setTab('l0'); return; }
    setActiveLayer(id);
    setSelectedMemId(null);
    setSelectedLayer(null);
    setTab('browse');
  }

  const activeFilter = layerFilters[activeLayer];
  const activePaged = pagedForLayer(activeLayer);
  const activeFailed = failedLayers.includes(activeLayer);
  const filterActive = !!activeFilter.search || activeFilter.type !== 'all'
    || activeFilter.status !== 'all' || activeFilter.source !== 'all'
    || activeFilter.updatedWithinDays > 0;
  const emptyText = activeFailed
    ? '该层内容未取数（不是该层为空）'
    : filterActive ? '没有匹配项' : '该层暂无内容';

  const selectedMem = memories.find((m) => m.id === selectedMemId) ?? null;
  const selectedContent = selectedLayer
    ? (layerContent[selectedLayer]?.[selectedMemId ?? ''] ?? (selectedLayer === 'L1' ? selectedMem?.content ?? '' : ''))
    : '';

  useEffect(() => {
    if (!selectedMem || !selectedLayer) { publishSelection(null); return; }
    const text = layerContent[selectedLayer]?.[selectedMem.id];
    publishSelection({
      v: 1,
      page: 'memory-layered.html',
      title: `记忆 ${selectedMem.id} · ${selectedLayer}`,
      subtitle: `分层查阅选中项 · 数据真相 = 本机账本`,
      fields: [
        { k: 'ID', v: selectedMem.id, mono: true },
        { k: '当前层', v: selectedLayer },
        { k: '层级归属', v: selectedMem.layer ?? '未记录' },
        { k: '状态', v: statusLabel(selectedMem.status) },
        { k: '来源', v: selectedMem.source_agent ?? '手动' },
        { k: '该层内容', v: text ? `${text.length} 字` : '该层暂无内容' },
        { k: '更新', v: selectedMem.updated_at ?? '未记录' },
      ],
    });
  }, [selectedMem, selectedLayer, layerContent]);

  async function handleLayerSave(layer: LayerId, next: MemoryRecord): Promise<{ ok: boolean; error?: string; rec?: MemoryRecord }> {
    const res = await coreUpdateContent(next.id, next.content);
    if (!res.ok || !res.rec) return { ok: false, error: res.error ?? '保存失败（内核未写回）' };
    const rec = res.rec;
    ledger.replace((list) => list.map((m) => (m.id === rec.id ? rec : m)));
    if (layer === 'L1') {
      setLayerContent((prev) => ({ ...prev, L1: { ...prev.L1, [rec.id]: rec.content } }));
    } else {
      try {
        const fresh = await coreBrowse(layer);
        if (fresh) {
          const map: Record<string, string | null> = {};
          for (const row of fresh.rows) map[row.mem_id] = row.content;
          setLayerContent((prev) => ({ ...prev, [layer]: map }));
        }
      } catch {
        setLayerError(`${layer} 层保存后重读失败（不是该层为空）`);
      }
    }
    toast.show('已保存');
    return { ok: true, rec };
  }

  // 依赖清理：memories 是 `ledger.data ?? []` 的每渲染新数组，依赖改放 ledger.data 稳定引用
  const l0Rows = useMemo(
    () => (ledger.data ?? []).filter((m) => (layerContent.L0[m.id] ?? '').trim().length > 0),
    [ledger.data, layerContent.L0],
  );
  const failRows = (l0Audit ?? []).filter((a) => a.action === 'l0_auth_fail');
  const lockedRow = failRows.find((a) => a.locked_until && a.locked_until > Date.now());
  const l0FailsText = l0Audit === null ? '读取中…'
    : l0AuditErr ? '未取数'
      : `${failRows.length} 次 · 近 ${l0Audit.length} 条${lockedRow ? ` · 锁至 ${shortTime(lockedRow.locked_until!)}` : ''}`;

  const l0Label = l0Unlocked ? '已解锁' : l0View === 'self' ? '本人直读' : '已锁定';
  const l0Badge = l0Unlocked ? '开' : l0View === 'self' ? '直' : '锁';

  function layerThr(id: LayerId): string {
    if (id === 'L0') return '不适用';
    if (!cfg) return '未取数';
    return cfg.thresholds[id].toFixed(2);
  }

  function beginEditRules() {
    if (!cfg) return;
    const draft: Record<string, string> = {};
    for (const id of RULE_LAYERS) draft[id] = cfg.thresholds[id].toFixed(2);
    setThrDraft(draft);
    setThrEditing(true);
    setThrMsg('修改后保存到账本');
  }

  async function saveRules() {
    if (!cfg || thrSaving) return;
    const bad = new Set<string>();
    const values: Record<string, number> = {};
    for (const id of RULE_LAYERS) {
      const n = Number(thrDraft[id]);
      if (!Number.isFinite(n) || n < 0 || n > 1) { bad.add(id); continue; }
      values[id] = n;
    }
    const order: ShownLayer[] = ['L1', 'L2', 'L3', 'L4', 'L5', 'L6'];
    for (let i = 1; i < order.length; i += 1) {
      if (values[order[i]] < values[order[i - 1]]) bad.add(order[i]);
    }
    if (bad.size > 0) {
      setThrMsg('阈值需 0–1 且 L1 ≤ … ≤ L6');
      return;
    }
    setThrSaving(true);
    try {
      const next = { ...cfg.thresholds } as LayerThresholds;
      for (const id of RULE_LAYERS) next[id] = values[id];
      const saved = await coreSaveGrowthConfig({ ...cfg, thresholds: next }, newRequestId('layer_thr'));
      setCfg({ ...cfg, thresholds: next });
      setThrEditing(false);
      setThrMsg(`已保存 · ${saved.version} 版 · 审计 param_save`);
      toast.show('规则已保存');
    } catch (e) {
      setThrMsg(`保存失败：${String((e as Error)?.message ?? e)}`);
    } finally {
      setThrSaving(false);
    }
  }

  return (
    <div className="p7-page layer7-page" data-testid="layered-memory-page">
      <div className="page layered-page">
        <div className="page-head" data-testid="layered-head">
          <div>
            <h1>层级管理</h1>
            <div className="page-sub">
              <span className="live" />已装载 <b>{memories.length}</b> 条
              <span className="sep" />L0–L6 七层
              <span className="sep" />每页 <b>{activeFilter.pageSize}</b> 条
            </div>
          </div>
          <div className="ph-actions">
            <span className={`badge ${l0Visible ? 'ok' : 'bad'}`}>{l0Visible ? `L0 ${l0Label}` : 'L0 已锁定'}</span>
            {!l0Visible && <button type="button" className="btn ghost sm" data-testid="layered-goto-l0" onClick={() => setTab('l0')}>去授权 L0</button>}
            <button type="button" className="btn primary sm" onClick={() => setTab('browse')}>查阅</button>
          </div>
        </div>

        <div className="tabs" role="tablist">
          {([['overview', '概览'], ['browse', '分层查阅'], ['l0', 'L0 原始层'], ['rules', '规则']] as const).map(([id, label]) => (
            <button key={id} type="button" role="tab" className={`tab${tab === id ? ' active' : ''}`} aria-selected={tab === id} data-testid={`layered-tab-${id}`} onClick={() => setTab(id)}>
              {label}{id === 'l0' ? <span className="num">{l0Badge}</span> : null}
            </button>
          ))}
        </div>

        {phase === 'loading' && <div className="card" style={{ textAlign: 'center', padding: 40, color: 'var(--dim)' }}>加载中…</div>}
        {phase === 'error' && <KernelLoadError what="读取记忆账本" error={ledger.error} onRetry={ledger.retry} />}

        {tab === 'overview' && phase === 'ok' && (
          <section className="panel show" data-testid="layered-summary">
            <div className="stats">
              <div className="stat"><h3>记忆总数</h3><div className="big">{memories.length}<span className="u">条</span></div><div className="foot">锁定 {lockedMemories} 条</div></div>
              <div className="stat"><h3>层填充</h3><div className="big">{filledTotal}<span className="u">处</span></div><div className="foot">{failedShown.length > 0 ? `L1–L6 非空 · ${failedShown.length} 层未取数` : 'L1–L6 非空内容'}</div></div>
              <div className="stat"><h3>最厚层</h3><div className="big ink">{topLayer ? (tiedFill ? <>各层均<span className="u">{topLayer.n} 条</span></> : <>{topLayer.id}<span className="u">{topLayer.n} 条</span></>) : '未取数'}</div><div className="foot">{topLayer ? (tiedFill ? '无高低差' : `已填充 / 全 ${memories.length} 条`) : '层内容未取数'}</div></div>
              <div className="stat"><h3>层生成未记录</h3><div className="big warn">{genMissing}<span className="u">条</span></div><div className="foot">显示未记录，不补数</div></div>
            </div>

            <div className="cols-2">
              <div className="card">
                <div className="card-hd"><h2>层阶梯</h2><span className="count">L6 → L0</span><div className="right"><span className="mini">已填充 / 自身 / 阈值</span></div></div>
                <div className="ladder-row head"><span>层</span><span>占比</span><span className="num">已填充</span><span className="num">自身</span><span className="num">阈值</span><span /></div>
                {[...SHOWN_LAYERS, 'L0' as const].map((id) => {
                  const L = LAYERS.find((x) => x.id === id)!;
                  const n = layerFilled(id);
                  const pct = memories.length && n !== null ? Math.round((n / memories.length) * 100) : 0;
                  return (
                    <div className="ladder-row" key={id} data-layer={id}>
                      <span className="ly" data-layer={id}><span className="sq" /><span className="id">{id}</span><span className="nm">{L.name}</span></span>
                      <span className="lbar"><i style={{ width: `${pct}%` }} /></span>
                      <span className="num">{fmtCount(n)}</span>
                      <span className="num dim">{id === 'L0' ? '不适用' : layerOwn(id)}</span>
                      <span className="num">{layerThr(id)}</span>
                      <span className="go">
                        <button className="link" type="button" data-testid={`layered-ladder-${id}`} onClick={() => pickLayer(id)}>
                          {id === 'L0' ? '解锁' : '查阅'}
                        </button>
                      </span>
                    </div>
                  );
                })}
                <div className="thr-note"><span className="badge info">已填充 = 有内容</span><span className="badge">自身 = 最深归属</span></div>
              </div>
              <div className="col">
                <div className="card"><div className="card-hd"><h2>层健康</h2><div className="right">实时</div></div>
                  <div className="kv-row"><span className="k">填充最多</span><span className="v">{topLayer ? (tiedFill ? `各层均 ${topLayer.n} 条` : `${topLayer.id} · ${topLayer.n} 条`) : '未取数'}</span></div>
                  <div className="kv-row"><span className="k">填充最少</span><span className="v">{lowLayer ? (tiedFill ? `各层均 ${lowLayer.n} 条` : `${lowLayer.id} · ${lowLayer.n} 条`) : '未取数'}</span></div>
                  <div className="kv-row"><span className="k">层级归属缺失</span><span className="v mut">{missingLayer} 条</span></div>
                  <div className="kv-row"><span className="k">锁定记录</span><span className="v">{lockedMemories} 条</span></div>
                  <div className="kv-row"><span className="k">层生成未记录</span><span className="v mut">{genMissing} 条</span></div>
                </div>
                <div className="card"><div className="card-hd"><h2>门禁</h2></div>
                  <div className="mini-pipe">
                    <div className="mp"><label>L1 质量门</label><b>v{QUALITY_GATE_VERSION}</b><small>规则判定</small></div>
                    <div className="mp"><label>派生层</label><b>6</b><small>L1 → L6</small></div>
                    <div className="mp"><label>L1 查重</label><b>{cfg ? cfg.thresholds.L1.toFixed(2) : '未取数'}</b><small>≥ 判重</small></div>
                    <div className="mp"><label>L0 密文</label><b>{cipherCount}</b><small>不参与检索</small></div>
                  </div>
                  <div className="kv-row" style={{ marginTop: 4 }}><span className="k">L0 查阅</span><span className="v"><span className={`badge ${l0Visible ? 'ok' : 'bad'}`}>{l0Visible ? l0Label : '锁定'}</span></span></div>
                </div>
              </div>
            </div>
            {layerError && <div className="card" data-testid="layer-load-error" style={{ marginTop: 12 }}><div className="mini">⚠ {layerError} <button className="link" type="button" onClick={() => setBrowseTick((t) => t + 1)}>重试读取</button></div></div>}
          </section>
        )}

        {tab === 'browse' && phase === 'ok' && (
          <section className="panel show" data-testid="layered-browse">
            <div className="layer-strip" data-testid="layer-strip">
              {LAYERS.map((L) => {
                const n = layerFilled(L.id);
                return (
                  <button
                    key={L.id}
                    type="button"
                    className={`lchip${activeLayer === L.id ? ' on' : ''}`}
                    data-layer={L.id}
                    data-testid={`layer-chip-${L.id}`}
                    aria-pressed={activeLayer === L.id}
                    onClick={() => pickLayer(L.id)}
                  >
                    <span className="r1"><b>{L.id}</b><span className="c">{fmtCount(n)}</span></span>
                    <span className="nm">{L.name}</span>
                  </button>
                );
              })}
            </div>
            <div className="browse">
              <div className="card">
                {memories.length === 0 ? (
                  <div className="empty" data-testid="memory-empty" style={{ minHeight: 240 }}>
                    <b style={{ fontSize: 14 }}>记忆账本还是空的</b>
                    <span>这里只显示真实记忆。去写入页写第一条，或让 Agent 自动沉淀。</span>
                    <button className="btn primary sm" data-testid="goto-write" type="button" onClick={() => { window.location.href = '/write.html'; }}>
                      去写入页
                    </button>
                  </div>
                ) : (
                  <>
                    <LayerFilterBar layer={activeLayer} state={activeFilter} onChange={(next) => setLayerFilter(activeLayer, next)} />
                    <div className="table-wrap">
                      <LayerMemoryTable
                        layerId={activeLayer}
                        memories={activePaged.items}
                        layerContent={layerContent[activeLayer]}
                        selectedId={selectedMemId}
                        onSelect={(memId, layer) => { setSelectedMemId(memId); setSelectedLayer(layer); }}
                        emptyText={emptyText}
                      />
                    </div>
                    <LayerPager
                      layer={activeLayer}
                      state={activeFilter}
                      total={activePaged.total}
                      totalPages={activePaged.totalPages}
                      onChange={(next) => setLayerFilter(activeLayer, next)}
                    />
                    {layerError && <div className="mini" data-testid="layer-load-error" style={{ padding: '8px 0 0' }}>⚠ {layerError} <button className="link" type="button" onClick={() => setBrowseTick((t) => t + 1)}>重试</button></div>}
                  </>
                )}
              </div>
              <div className={`card detail${selectedMem ? ' detail-open' : ''}`} data-testid="detail">
                {!selectedMem ? (
                  <div className="empty">
                    <b>选中左侧一条记忆</b>
                    <span>只改所选层，保存写回本机账本</span>
                  </div>
                ) : (
                  <DetailPanel
                    rec={selectedMem}
                    layer={selectedLayer!}
                    content={selectedContent}
                    isL0={selectedLayer === 'L0'}
                    readOnly={selectedMem.locked || selectedLayer === 'L0' || selectedLayer !== (selectedMem.layer ?? 'L1')}
                    derivedFrom={selectedLayer !== 'L0' && selectedLayer !== (selectedMem.layer ?? 'L1') ? (selectedMem.layer ?? 'L1') : null}
                    onBack={() => { setSelectedMemId(null); setSelectedLayer(null); }}
                    onSave={(next) => handleLayerSave(selectedLayer!, next)}
                    onOpenFile={() => {
                      void (async () => {
                        const r = await openMemoryFile(selectedMem.id);
                        toast.show(r.ok ? `已打开：${r.path}` : `无法打开文件：${r.error}`);
                      })();
                    }}
                  />
                )}
              </div>
            </div>
          </section>
        )}

        {tab === 'l0' && (
          <section className="panel show" data-testid="layered-l0-panel">
            <div className="l0-grid">
              <div className="card" data-testid="l0-bar">
                <div className="card-hd"><h2>查阅会话</h2><div className="right"><span className="badge">{role === 'admin' ? '管理员 · 管理密码' : role === 'member' ? '成员 · grant_id' : '未登录 · 登录后生效'}</span></div></div>
                <div className={`l0-state${l0Unlocked ? ' on' : ''}`}>
                  <div><div className="big">{l0Label}</div><div className="desc">空闲 5 分钟自动锁定 · 每次查阅记审计</div></div>
                  {l0Unlocked && <div className="clock" data-testid="l0-countdown">{formatRemaining(l0Session.remainingMs)}</div>}
                </div>
                {!l0Unlocked && role !== null && (
                  <>
                    {role === 'member' && (
                      <div className="field">
                        <label htmlFor="l0grant">授权码</label>
                        <input id="l0grant" className="inp" type="text" placeholder="grant_id" data-testid="l0-grant-id" value={l0GrantId} onChange={(e) => setL0GrantId(e.target.value)} />
                      </div>
                    )}
                    <div className="field">
                      <label htmlFor="l0pwd">{role === 'admin' ? '管理密码' : '一次性密码'}</label>
                      <input id="l0pwd" className="inp" type="password" placeholder="至少 8 位" autoComplete="new-password" data-testid="l0-pwd" value={l0Pwd} onChange={(e) => setL0Pwd(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void handleUnlock(); }} />
                      <button className="btn primary sm" data-testid="l0-unlock" disabled={l0Session.busy} onClick={() => void handleUnlock()}>解锁</button>
                    </div>
                  </>
                )}
                <div className="field">
                  <label>授权账号</label>
                  <span className="hint" style={{ flex: 1 }}>{role === 'member' ? '申请后由管理员发放' : '在账号与安全页管理'}</span>
                  <button className="btn sm" type="button" onClick={() => { window.location.href = '/security.html'; }}>去安全页</button>
                </div>
                <div className="field">
                  <label>失败记录</label>
                  <span className="hint" style={{ flex: 1 }} data-testid="l0-fails">{l0FailsText}</span>
                </div>
                <div className="field">
                  <label>会话</label>
                  <span className="hint" style={{ flex: 1 }} data-testid="l0-status">{l0Msg}</span>
                  <button className="btn sm" data-testid="l0-lock" disabled={!l0Visible} onClick={() => void handleLock()}>锁定</button>
                </div>
                {role === 'member' && !l0Unlocked && (
                  <div data-testid="l0-request" style={{ marginTop: 8 }}>
                    <div className="field"><label>申请项目</label><input className="inp" type="text" data-testid="l0-req-projects" value={reqProjects} onChange={(e) => setReqProjects(e.target.value)} /></div>
                    <div className="field"><label>申请理由</label><input className="inp" type="text" data-testid="l0-req-reason" value={reqReason} onChange={(e) => setReqReason(e.target.value)} /><button className="btn sm" data-testid="l0-req-submit" onClick={() => void handleRequest()}>提交</button></div>
                    {reqMsg && <div className="hint" data-testid="l0-req-msg">{reqMsg}</div>}
                  </div>
                )}
                {role === null && <div className="hint">登录后可解锁；L0 永不参与检索。</div>}
              </div>

              <div className="card">
                <div className="card-hd"><h2>密文概况</h2><div className="right"><span className="badge">独立库</span></div></div>
                <div className="kv"><span className="k">条目</span><span className="v">{cipherCount}</span></div>
                <div className="kv"><span className="k">信封</span><span className="v">v{L0_POLICY.envelopeVersion}</span></div>
                <div className="kv"><span className="k">加密</span><span className="v">AES-256</span></div>
                <div className="kv"><span className="k">密钥</span><span className="v">{L0_POLICY.dekBytes} B</span></div>
                <div className="kv"><span className="k">派生次数</span><span className="v">{L0_POLICY.kdfIterations.toLocaleString('zh-CN')}</span></div>
                <div className="kv"><span className="k">参与检索</span><span className="v">否</span></div>
              </div>

              <div className="card" data-testid="l0-self-read">
                <div className="card-hd"><h2>本人直读</h2><div className="right">免审批 · 只读</div></div>
                <div className="kv"><span className="k">范围</span><span className="v">仅本人写入</span></div>
                <div className="kv"><span className="k">写权限</span><span className="v">无</span></div>
                <div className="kv"><span className="k">审计</span><span className="v">每次记录</span></div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 7, marginTop: 9 }}>
                  <button className="btn sm" data-testid="l0-self-browse" disabled={role === null || selfBusy || l0Unlocked} onClick={() => void handleSelfBrowse()}>
                    {selfBusy ? '直读中…' : role === null ? '登录后可用' : '直读本人'}
                  </button>
                  <span className="hint" data-testid="l0-self-out">{l0View === 'self' ? l0Msg : '未调用'}</span>
                </div>
              </div>

              <div className="card">
                <div className="card-hd"><h2>访问审计</h2><div className="right">最近 5 条</div></div>
                {l0AuditErr ? <div className="hint" data-testid="l0-audit-error">未取数：{l0AuditErr}</div>
                  : l0Audit === null ? <div className="hint">读取中…</div>
                    : l0Audit.length === 0 ? <div className="hint" data-testid="l0-audit-empty">暂无 L0 审计</div>
                      : l0Audit.slice(0, 5).map((a) => (
                        <div className="audit-row" key={`${a.request_id}-${a.ts}`} title={a.reason ?? ''}>
                          <span className="t">{shortTime(a.ts)}</span>
                          <span>{L0_ACTION_TEXT[a.action] ?? a.action}</span>
                          <span className="r">{a.action === 'l0_auth_fail' ? '失败' : '成功'}</span>
                        </div>
                      ))}
              </div>
            </div>

            <div className="card" style={{ marginTop: 12 }} data-testid="l0-entries">
              <div className="card-hd"><h2>L0 条目</h2><span className="count">{l0Visible ? `${l0Rows.length} 条` : '未解锁'}</span><div className="right"><span className="mini">{l0View === 'self' ? '本人直读 · 只读' : '解锁后显示原文预览'}</span></div></div>
              {!l0Visible ? (
                <div className="empty" data-testid="l0-empty"><b>未解锁 · 不显示密文</b><span>输入管理密码或本人直读后查看</span></div>
              ) : l0Rows.length === 0 ? (
                <div className="empty" data-testid="l0-empty"><b>没有可显示的 L0 条目</b><span>当前会话返回 0 条</span></div>
              ) : l0Rows.map((m) => (
                <div className="l0-row" key={m.id} data-testid={`l0-row-${m.id}`}>
                  <span className="id">{m.id.startsWith('mem_') ? m.id.slice(4) : m.id}</span>
                  <span className="prev" title={layerContent.L0[m.id] ?? ''}>{(layerContent.L0[m.id] ?? '').slice(0, 100)}</span>
                </div>
              ))}
            </div>
          </section>
        )}

        {tab === 'rules' && (
          <section className="panel show" data-testid="layered-rules">
            <div className="cols-2 rules-row">
              <div className="card">
                <div className="card-hd"><h2>层阈值</h2><span className="count">越层门槛</span><div className="right"><span className="mini">L1 → L6 单调不减</span></div></div>
                <div className="table-wrap">
                  <table className="thr-table" data-testid="thr-table">
                    <thead><tr><th>层</th><th>阈值</th><th className="num">上限</th></tr></thead>
                    <tbody>
                      {RULE_LAYERS.map((id) => (
                        <tr key={id} data-layer={id}>
                          <td><span className="ly" data-layer={id}><span className="sq" /><span className="id">{id}</span><span className="nm">{LAYERS.find((x) => x.id === id)!.name}</span></span></td>
                          <td>
                            {thrEditing ? (
                              <input
                                className="thr-in"
                                data-testid={`thr-${id}`}
                                aria-label={`${id} 阈值`}
                                inputMode="decimal"
                                value={thrDraft[id] ?? ''}
                                onChange={(e) => setThrDraft((prev) => ({ ...prev, [id]: e.target.value }))}
                              />
                            ) : <span className="mono">{layerThr(id)}</span>}
                          </td>
                          <td className="num">{capText(id)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="rule-foot">
                  {!thrEditing && <button className="btn sm" data-testid="thr-edit" disabled={!cfg} onClick={beginEditRules}>编辑规则</button>}
                  {thrEditing && <button className="btn primary sm" data-testid="thr-save" disabled={thrSaving} onClick={() => void saveRules()}>{thrSaving ? '保存中…' : '保存'}</button>}
                  {thrEditing && <button className="btn ghost sm" data-testid="thr-cancel" onClick={() => { setThrEditing(false); setThrMsg('未保存修改'); }}>取消</button>}
                  <span className={`msg${thrMsg.includes('失败') || thrMsg.includes('未取数') ? ' err' : thrMsg.includes('已保存') ? ' ok' : ''}`} data-testid="thr-msg">{thrMsg}</span>
                </div>
              </div>

              <div className="card">
                <div className="card-hd"><h2>层规格</h2><div className="right"><span className="mini">L0 不参与检索</span></div></div>
                <div className="spec-row head"><span>层</span><span className="lim">上限</span><span className="lim">起始词</span></div>
                {(['L6', 'L5', 'L4', 'L3', 'L2', 'L1', 'L0'] as LayerId[]).map((id) => {
                  const L = LAYERS.find((x) => x.id === id)!;
                  return (
                    <div className="spec-row" key={id} data-testid={`spec-${id}`}>
                      <span className="ly" data-layer={id}><span className="sq" /><span className="id">{id}</span><span className="nm">{L.name}</span></span>
                      <span className="lim">{capText(id)}</span>
                      <span className="lim">{startText(id)}</span>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="card rules-l0">
              <div className="card-hd"><h2>L0 安全</h2><div className="right"><span className={`badge ${l0Visible ? 'ok' : 'bad'}`}>{l0Visible ? l0Label : '锁定'}</span></div></div>
              <div className="safety">
                <div><b>AES-256</b>独立密文库</div>
                <div><b>{L0_POLICY.dekBytes} B 密钥</b>信封 v{L0_POLICY.envelopeVersion}</div>
                <div><b>空闲 5 分钟</b>自动上锁</div>
                <div><b>{L0_POLICY.maxFailedAttempts} 次失败</b>锁 {Math.round(L0_POLICY.lockMs / 60000)} 分钟</div>
                <div><b>每次查阅</b>写审计</div>
                <div><b>不参与检索</b>只授权查阅</div>
              </div>
              <div className="hint" style={{ marginTop: 9 }}>管理员用管理密码；成员用 grant_id + 一次性密码。</div>
              <div style={{ marginTop: 8 }}><button className="btn sm" onClick={() => setTab('l0')}>去解锁</button></div>
            </div>
          </section>
        )}
      </div>
      {toast.node}
    </div>
  );
}

/** 详情面板：字段按设计稿收口，保存/重置/字数/回执都在面板内。 */
function DetailPanel({
  rec, layer, content, isL0, readOnly, derivedFrom, onBack, onSave, onOpenFile,
}: {
  rec: MemoryRecord;
  layer: LayerId;
  content: string;
  isL0: boolean;
  readOnly: boolean;
  derivedFrom: LayerId | null;
  onBack: () => void;
  onSave: (next: MemoryRecord) => Promise<{ ok: boolean; error?: string; rec?: MemoryRecord }>;
  onOpenFile: () => void;
}) {
  const [draft, setDraft] = useState(content);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<{ err: boolean; text: string } | null>(null);
  const layerInfo = LAYERS.find((l) => l.id === layer)!;
  const dirty = draft !== content;

  useEffect(() => { setDraft(content); setSaveError(null); }, [content, rec.id]);
  useEffect(() => { setReceipt(null); setSaveError(null); }, [rec.id, layer]);

  async function save() {
    if (!dirty || readOnly || saving) return;
    setSaving(true);
    setSaveError(null);
    try {
      const res = await onSave({ ...rec, content: draft });
      if (!res.ok) {
        const text = res.error ?? '保存失败';
        setSaveError(text);
        setReceipt({ err: true, text: `未写入：${text}` });
        return;
      }
      setReceipt({ err: false, text: `已保存 · v${res.rec?.version ?? rec.version ?? '未回执'} · memory_op 审计` });
    } catch (e) {
      const text = String((e as Error)?.message ?? e);
      setSaveError(text);
      setReceipt({ err: true, text: `未写入：${text}` });
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <div className="dt-hd">
        <span className="dt-id">{rec.id}</span>
        {rec.version ? <span className="ver">v{rec.version}</span> : null}
        <div className="right"><button type="button" className="btn ghost xs" data-testid="detail-close" onClick={onBack} aria-label="关闭详情">✕</button></div>
      </div>
      <div className="kv"><span className="k">层</span><span className="v"><span className="ly" data-layer={layer}><span className="sq" /><span className="id">{layer}</span><span className="nm">{layerInfo.name}</span></span></span></div>
      <div className="kv"><span className="k">层级归属</span><span className="v">{rec.layer ?? '未记录'}{derivedFrom ? ' · 派生' : ' · 自身'}</span></div>
      <div className="kv"><span className="k">类型</span><span className="v">{typeLabel(rec.type)}</span></div>
      <div className="kv"><span className="k">状态</span><span className="v"><span className={`st ${rec.status}`}>{statusLabel(rec.status)}</span></span></div>
      <div className="kv"><span className="k">重要度</span><span className="v">{rec.importance === null ? '未记录' : rec.importance.toFixed(2)}</span></div>
      <div className="kv"><span className="k">更新</span><span className="v">{shortTime(rec.updated_at)}</span></div>
      <div className="kv"><span className="k">层生成</span><span className="v" data-testid="layered-layer-gen-at">{fmtLayerGen(rec.layers_generated_at)}</span></div>

      {derivedFrom && (
        <div className="banner info" data-testid="derived-note">
          派生层 · 只读<span style={{ marginLeft: 'auto' }}>最深 {derivedFrom}</span>
        </div>
      )}
      {rec.locked && <div className="banner lock">已锁定 · 只读</div>}
      {saveError && <div className="banner lock" data-testid="save-error">未写入：{saveError}</div>}

      <textarea
        id="ed"
        data-testid="edit"
        className="editor"
        rows={7}
        readOnly={readOnly}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
      />
      <div className="ed-foot">
        <button className="btn primary sm" data-testid="save" disabled={!dirty || readOnly || saving} onClick={() => void save()}>
          {saving ? '保存中…' : '保存'}
        </button>
        <button className="btn sm" data-testid="reset" disabled={readOnly || saving} onClick={() => { setDraft(content); setSaveError(null); setReceipt(null); }}>重置</button>
        <button className="btn ghost sm" data-testid="open-memory-file" disabled={saving} onClick={onOpenFile}>打开文件</button>
        <span className="cnt">{draft.trim().length} 字</span>
      </div>
      <div className={`receipt${receipt?.err ? ' err' : ''}`} data-testid="save-receipt">
        {receipt?.text ?? (isL0 ? 'L0 只读 · 查阅已记审计' : derivedFrom ? `请到 ${derivedFrom} 编辑` : readOnly ? '只读' : '')}
      </div>
    </>
  );
}
