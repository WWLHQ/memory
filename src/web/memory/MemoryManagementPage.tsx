// 记忆管理统一视图（设计稿：记忆 / 待处理 / 分层三页签）：11 列账本 + 待处理队列 + 分层卡片 + 内嵌详情。
//
// 数据口径：
// - 列表 / 分层计数 / 最近写入 / 到龄 / 库位置全部读真实账本与内核；
// - 状态四态语义派生（coreMemoryOps.deriveMemoryStatus）：弃用=merged_into、休眠=cold/dormant、归档=archived、其余=活跃；
// - 账本没有的字段（按条成本、同步游标、端别）如实写「未记录 / 未提供」，不用演示值冒充；
// - 冲突队列与 L0 会话只作页头/真源条读数；裁决在冲突裁决页（dispute.html）、L0 管理在安全页，本页不重复；
// - 批次57 起行右键 = 常驻详情菜单（点外部/滚动不关闭，Esc 或 × 关闭），行点击仍是右侧详情抽屉。

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { hostCapability } from '../../desktop/hostBridge.ts';
import { coreConflicts } from '../dispute/coreDispute.ts';
import { useHostTheme } from '../shared/hostTheme.ts';
import { useKernelLoad, useRefreshAll } from '../shared/kernelLoad.tsx';
import { pagerWindow } from '../shared/pagerWindow.ts';
import { autoPageSize } from '../shared/paginate.ts';
import { publishSelection } from '../shared/selectionChannel.ts';
import { useSessionContext } from '../shared/session.ts';
import { requestShellView } from '../shared/shellNavigate.ts';
import { focusSession } from '../shared/sessionFocus.ts';
import { formatRemaining, useL0Session } from '../shared/useL0Session.ts';
import {
  coreApplyOp, coreLayerPolicy, coreListMemories, coreUpdateContent, openMemoryFile, storageLocation,
  type LayerPolicySnapshot,
} from './coreMemoryOps.ts';
import { filterAndPaged, initialMemoryFilter, type MemoryFilter } from './memoryFilter.ts';
import type { MemoryOp, MemoryRecord } from './types.ts';

type TabId = 'memory' | 'attention' | 'layers';
const TAB_IDS: TabId[] = ['memory', 'attention', 'layers'];

const TAB_LABEL: Record<TabId, string> = {
  memory: '记忆',
  attention: '待处理',
  layers: '分层 L1–L6',
};

/** 状态筛选（设计稿：页签改为 记忆/待处理/分层，四态移到状态胶囊） */
const STATUS_TABS = ['active', 'dormant', 'archived', 'deprecated'] as const;

const LAYER_IDS = ['L1', 'L2', 'L3', 'L4', 'L5', 'L6'] as const;
type LayerId = typeof LAYER_IDS[number];

/** 四态语义派生后的展示标签（批次57 起 status 只有这四种，蛰伏/陈旧不再出现在本页） */
const STATUS_LABEL: Record<string, string> = {
  active: '活跃',
  dormant: '休眠',
  archived: '归档',
  deprecated: '弃用',
};

const TYPE_LABEL: Record<string, string> = {
  decision: '决策',
  pitfall: '踩坑',
  preference: '偏好',
  fact: '事实',
  project: '项目',
  feedback: '反馈',
};

const loadMemories = () => coreListMemories();
const loadLayerPolicy = () => coreLayerPolicy();
const loadConflicts = () => coreConflicts();
const loadStorage = () => storageLocation();

function initialTab(): TabId {
  try {
    const raw = new URLSearchParams(location.search).get('tab') ?? '';
    if (raw === 'attention' || raw === 'conflict') return 'attention';
    if (raw === 'layers') return 'layers';
    // 旧深链 tab=active/dormant/... 回到记忆列表，状态由 initialStatusFilter 承接。
  } catch {
    /* 无 location（测试/SSR）→ 记忆 */
  }
  return 'memory';
}

function readDensity(): 'comfortable' | 'compact' {
  try {
    return localStorage.getItem('memdesk.shell.density.v1') === 'compact' ? 'compact' : 'comfortable';
  } catch {
    return 'comfortable';
  }
}

function shortId(id: string, max = 14): string {
  if (id.length <= max) return id;
  return `${id.slice(0, max - 4)}…${id.slice(-3)}`;
}

function fmtWhen(value: string | null | undefined, withDate = true): string {
  if (!value) return '暂无记录';
  const d = new Date(value);
  if (!Number.isFinite(d.getTime())) return '时间不可读';
  const p = (n: number) => String(n).padStart(2, '0');
  return withDate
    ? `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
    : `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function fmtImportance(v: number | null): string {
  if (v === null) return '未记录';
  const n = Math.round(v * 100) / 100;
  return n === 0 ? '0.00' : n.toFixed(2);
}

function fmtCount(v: number | null): string {
  return v === null ? '未记录' : String(v);
}

/** 表头稿 ID 口径：去掉 mem_ 前缀；超 8 位保留前 4 + … + 后 3，避免同前缀撞车。 */
function displayId(id: string): string {
  const body = id.replace(/^mem_/, '');
  return body.length <= 8 ? body : `${body.slice(0, 4)}…${body.slice(-3)}`;
}

function decayText(value: string | null | undefined): string {
  if (!value) return '未记录';
  const labels: Record<string, string> = { hot: '热', warm: '温', cold: '冷', dormant: '休眠', archived: '归档', frozen: '冻结' };
  return labels[value] ?? value;
}

function refinedView(m: MemoryRecord): string {
  if (m.refined_by === 'llm') return 'LLM';
  if (m.refined_by === 'llm_partial') return 'LLM（部分）';
  if (m.refined_by === 'stub') return '模板（未接 LLM）';
  return '未记录';
}

function agedNow(m: MemoryRecord, halfLife: number | null = m.halfLifeDays): boolean {
  return halfLife !== null && m.ageDays !== null
    && Number.isFinite(halfLife) && halfLife > 0 && m.ageDays > halfLife;
}

function statusView(m: MemoryRecord): { label: string; cls: string } {
  const label = STATUS_LABEL[m.status] ?? m.status;
  const cls = m.status === 'active'
    ? 'ok'
    : m.status === 'archived' || m.status === 'deprecated'
      ? 'neutral'
      : 'warn';
  return { label, cls };
}

function syncView(m: MemoryRecord): { label: string; cls: string; title: string } {
  if (m.conflict_id) return { label: '冲突', cls: 'red', title: `冲突标记 ${m.conflict_id}；是否待裁决以「冲突裁决」页为准` };
  if (m.pending_sync) return { label: '待上行', cls: 'amber', title: '内核 pending_sync=true，尚待回传' };
  if (m.version !== undefined) return { label: `本端 v${m.version}`, cls: 'gray', title: '本端账本版本号；页面不读取同步游标，不断言已同步' };
  return { label: '本端账本', cls: 'gray', title: '本端账本记录；同步游标页面未读取' };
}

function layerOf(m: MemoryRecord): string {
  return m.layer ?? '未标层';
}

/** 表头「写入来源」：只展示账本真实 source_agent，不拿精炼成本冒充来源。 */
function writeSourceView(m: MemoryRecord): { label: string; auto: boolean; title: string } {
  const src = m.source_agent ?? '';
  if (!src) return { label: '未记录来源', auto: false, title: '账本未记录 source_agent；不推断为手动写入' };
  if (src === 'manual') return { label: '手动写入', auto: false, title: 'source_agent=manual' };
  if (src === 'webhook' || src === 'webchat') return { label: '网页采集', auto: true, title: `source_agent=${src}` };
  if (src === 'mcp') return { label: 'MCP', auto: true, title: 'source_agent=mcp' };
  return { label: src, auto: true, title: `source_agent=${src}` };
}

type AttentionReason = '冲突' | '待上行' | '锁定' | '到龄';

/** 待处理原因：全部来自行快照 / 冲突队列，不在页面里推测。 */
function attentionReasons(m: MemoryRecord): AttentionReason[] {
  const out: AttentionReason[] = [];
  if (m.conflict_id) out.push('冲突');
  if (m.pending_sync) out.push('待上行');
  if (m.locked) out.push('锁定');
  if (m.status === 'archived' || m.status === 'dormant' || agedNow(m)) {
    out.push('到龄');
  }
  return out;
}

function maxIso(a: string | null, b: string | null): string | null {
  if (!a) return b;
  if (!b) return a;
  const ta = Date.parse(a);
  const tb = Date.parse(b);
  if (Number.isNaN(ta)) return b;
  if (Number.isNaN(tb)) return a;
  return ta >= tb ? a : b;
}

interface LayerStat {
  id: LayerId;
  name: string;
  count: number;
  share: number;
  halfLife: string;
  limit: string;
  lastWrite: string | null;
  aged: number;
  policyKey: string;
}

/** 11 列账本（勾选 / ID / 摘要 / 层级 / 状态 / 重要性 / 半衰期 / 访问 / 最近更新 / 写入来源 / 操作）+ 行右键 */
export const COL_WIDTHS_DEFAULT = [32, 72, 0, 48, 78, 94, 60, 48, 90, 100, 52];
export const COL_WIDTHS_KEY = 'mm.grid.colWidths.v2';
/** 摘要列 0 = auto：吸收剩余宽度，保持其余列与设计稿同宽 */
const SUMMARY_COL = 2;

/** 列宽读盘：只接受与列数一致、且在 [44,520] 内的真实数值（勾选列可窄到 24），异常时回落默认（不写坏账） */
function readColWidths(): number[] {
  try {
    const raw = localStorage.getItem(COL_WIDTHS_KEY);
    const arr = raw ? (JSON.parse(raw) as unknown) : null;
    if (Array.isArray(arr) && arr.length === COL_WIDTHS_DEFAULT.length
      && arr.every((n, i) => typeof n === 'number' && Number.isFinite(n)
        && (i === SUMMARY_COL ? n >= 0 : n >= (i === 0 ? 24 : 44)) && n <= 520)) {
      return arr as number[];
    }
  } catch {
    /* 隐私模式/损坏值：回落默认 */
  }
  return COL_WIDTHS_DEFAULT;
}

export function MemoryGrid({
  paged, selectedId, onSelect, onOpenFile, canOpenFile, onRowContext,
  onEdit, onDelete, onGotoLayer, onToast,
}: {
  paged: ReturnType<typeof filterAndPaged>;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onOpenFile: (rec: MemoryRecord) => void;
  canOpenFile: boolean;
  onRowContext: (rec: MemoryRecord, x: number, y: number) => void;
  onEdit: (rec: MemoryRecord) => void;
  onDelete: (rec: MemoryRecord) => void;
  onGotoLayer: (layer: string) => void;
  onToast: (msg: string) => void;
}) {
  // 列宽可拖拽 + 本地持久化（刷新 / 切页 / 重登 / 重启后仍生效）
  const [widths, setWidths] = useState<number[]>(readColWidths);
  const [checkedIds, setCheckedIds] = useState<Set<string>>(() => new Set());
  const widthsRef = useRef(widths);
  widthsRef.current = widths;
  const dragRef = useRef<{ index: number; startX: number; startW: number; lastW?: number } | null>(null);
  /** 「更多」菜单：fixed 定位，避免被滚动容器裁切；点外部 / Esc 关闭 */
  const [menu, setMenu] = useState<{ rec: MemoryRecord; x: number; y: number } | null>(null);

  useEffect(() => {
    if (!menu) return;
    const onDown = (ev: PointerEvent) => {
      const t = ev.target as HTMLElement;
      if (t.closest('.mm-more-menu') || t.closest('[data-mm-more]')) return;
      setMenu(null);
    };
    const onKey = (ev: KeyboardEvent) => { if (ev.key === 'Escape') setMenu(null); };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [menu]);

  function startResize(index: number, ev: React.PointerEvent) {
    ev.preventDefault();
    ev.stopPropagation();
    const startW = widthsRef.current[index] || Math.round(ev.currentTarget.parentElement?.getBoundingClientRect().width ?? 300);
    dragRef.current = { index, startX: ev.clientX, startW };
    const move = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const w = Math.max(44, Math.min(520, Math.round(d.startW + (e.clientX - d.startX))));
      d.lastW = w;
      setWidths((prev) => {
        if (prev[d.index] === w) return prev;
        const next = [...prev];
        next[d.index] = w;
        return next;
      });
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      const d = dragRef.current;
      dragRef.current = null;
      try {
        // 用本次拖拽的最终宽度落盘：pointerup 可能先于 React 提交 state，
        // 直接读 widthsRef 会写回旧宽度（刷新后丢失最后一次拖拽）。
        const next = [...widthsRef.current];
        if (d && d.lastW !== undefined) next[d.index] = d.lastW;
        localStorage.setItem(COL_WIDTHS_KEY, JSON.stringify(next));
      } catch {
        /* 配额/隐私模式：本次仍生效，只是不跨会话 */
      }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  }

  async function copyText(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      onToast(`已复制${label}`);
    } catch {
      onToast(`复制${label}失败：当前环境未授权剪贴板`);
    }
  }

  function openMenu(rec: MemoryRecord, ev: React.MouseEvent<HTMLButtonElement>) {
    ev.stopPropagation();
    const r = ev.currentTarget.getBoundingClientRect();
    const x = Math.max(8, Math.min(r.right - 168, window.innerWidth - 176));
    const y = Math.max(8, Math.min(r.bottom + 4, window.innerHeight - 270));
    setMenu({ rec, x, y });
  }

  // 摘要列 auto 不参与固定宽度；其余列之和 + 摘要最小宽 = 表格最小宽度
  const fixedWidth = widths.reduce((sum, w, i) => sum + (i === SUMMARY_COL ? 0 : w), 0);
  const minTableWidth = Math.max(1040, fixedWidth + 44);
  const heads: { label: string; cls?: string; sort?: boolean }[] = [
    { label: '', cls: 'mm-check-col' }, { label: 'ID' }, { label: '摘要', sort: true }, { label: '层级' },
    { label: '状态' }, { label: '重要性', cls: 'num', sort: true }, { label: '半衰期', cls: 'num', sort: true },
    { label: '访问', cls: 'num', sort: true }, { label: '最近更新' }, { label: '写入来源' },
    { label: '操作', cls: 'ra' },
  ];
  const pageIds = paged.items.map((m) => m.id);
  const allChecked = pageIds.length > 0 && pageIds.every((id) => checkedIds.has(id));
  function toggleAll() {
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (allChecked) pageIds.forEach((id) => next.delete(id));
      else pageIds.forEach((id) => next.add(id));
      return next;
    });
  }
  function toggleOne(id: string) {
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  return (
    <div className="table-wrap mm-table-wrap">
      <table className="grid mm-grid" data-testid="memory-table" style={{ minWidth: minTableWidth }}>
        <colgroup>
          {widths.map((w, i) => (
            <col key={i} className={i === SUMMARY_COL ? 'mm-col-summary' : undefined} style={i === SUMMARY_COL && w === 0 ? undefined : { width: w }} />
          ))}
        </colgroup>
        <thead>
          <tr>
            {heads.map((h, i) => (
              <th key={h.label || 'check'} className={h.cls} data-col={i}>
                {i === 0 ? (
                  <input
                    type="checkbox"
                    aria-label="全选当前页"
                    data-testid="mm-check-all"
                    checked={allChecked}
                    onChange={toggleAll}
                    onClick={(e) => e.stopPropagation()}
                  />
                ) : h.label}
                {h.sort ? <span className="mm-sort" aria-hidden="true"><i /><i /></span> : null}
                {i > 0 && i < heads.length - 1 && (
                  <span
                    className="mm-col-resizer"
                    data-testid={`mm-col-resizer-${i}`}
                    role="separator"
                    aria-orientation="vertical"
                    title="拖拽调整列宽（自动保存，刷新/重登后保持）"
                    onPointerDown={(e) => startResize(i, e)}
                  />
                )}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {paged.items.map((m) => {
            const st = statusView(m);
            const ws = writeSourceView(m);
            return (
              <tr
                key={m.id}
                data-testid={`memory-row-${m.id}`}
                className={`${selectedId === m.id ? 'selected' : ''} ${m.locked ? 'locked' : ''}`}
                onClick={() => onSelect(m.id)}
                onContextMenu={(e) => {
                  // 批次57：行右键 = 常驻详情菜单；preventDefault 让壳层不再接管本 iframe 事件
                  e.preventDefault();
                  onRowContext(m, e.clientX, e.clientY);
                }}
              >
                <td className="mm-check-col">
                  <input
                    type="checkbox"
                    aria-label={`选择 ${m.id}`}
                    data-testid={`mm-check-${m.id}`}
                    checked={checkedIds.has(m.id)}
                    onClick={(e) => e.stopPropagation()}
                    onChange={() => toggleOne(m.id)}
                  />
                </td>
                <td className="mono idc" title={m.id}>{displayId(m.id)}</td>
                <td className="mm-summary" title={m.content}>
                  <span className="mm-type-chip">{TYPE_LABEL[m.type] ?? m.type}</span>
                  <span className="trunc">{m.content}</span>
                  {m.session_id ? (
                    <button
                      type="button"
                      className="mm-session-chip"
                      title={`来源会话 ${m.session_id}；打开交接页查看脱敏摘要`}
                      data-testid={`mm-session-chip-${m.id}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        focusSession(m.session_id!);
                        requestShellView('sessions');
                        if (window.parent === window) window.location.href = 'sessions.html';
                      }}
                    >
                      来源会话
                    </button>
                  ) : null}
                </td>
                <td><span className="tag gray mm-layer-chip">{layerOf(m)}</span></td>
                <td>
                  <span className={`cell-status ${st.cls}`}>
                    <i className={`dot ${st.cls}`} />
                    {st.label}
                    {m.pinned ? <span className="mm-pin-mark" title="pinned：置顶">顶</span> : null}
                    {m.locked ? <span className="mm-lock-mark" title="locked：内核拒绝改写">锁</span> : null}
                  </span>
                </td>
                <td className="num">
                  <span className={`mm-impcell ${m.importance === null ? 'missing' : ''}`}>
                    <span className="mm-impbar"><i style={{ width: `${Math.round((m.importance ?? 0) * 100)}%` }} /></span>
                    <span>{fmtImportance(m.importance)}</span>
                  </span>
                </td>
                <td className="num">{m.halfLifeDays === null ? '未记录' : `${m.halfLifeDays} 天`}</td>
                <td className="num">{fmtCount(m.access_count)}</td>
                <td title={m.updated_at ?? undefined}>{fmtWhen(m.updated_at)}</td>
                <td className="mm-source" title={ws.title}><i className={`dot-src ${ws.auto ? 'auto' : ''}`} />{ws.label}</td>
                <td className="ra">
                  <span className="mm-row-actions">
                    <button
                      type="button"
                      className="mm-icon-btn"
                      title="查看详情并同步到状态栏与底部审计"
                      aria-label="查看详情"
                      onClick={(e) => { e.stopPropagation(); onSelect(m.id); }}
                    >
                      <Glyph name="eye" />
                    </button>
                    <button
                      type="button"
                      className="mm-icon-btn"
                      title="更多动作：编辑 / 复制 ID / 复制内容 / 跳分层 / 打开文件 / 删除"
                      aria-label="更多动作"
                      data-mm-more="1"
                      data-testid={`mm-more-${m.id}`}
                      onClick={(e) => openMenu(m, e)}
                    >
                      <Glyph name="more" />
                    </button>
                  </span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {menu ? (
        <div className="mm-more-menu" role="menu" style={{ left: menu.x, top: menu.y }} data-testid="mm-more-menu">
          <button type="button" role="menuitem" onClick={() => { setMenu(null); onSelect(menu.rec.id); }}>查看详情</button>
          <button type="button" role="menuitem" data-testid="mm-more-edit" disabled={menu.rec.locked} onClick={() => { setMenu(null); onEdit(menu.rec); }}>编辑内容</button>
          <button type="button" role="menuitem" data-testid="mm-more-copy-id" onClick={() => { void copyText(menu.rec.id, ' ID'); setMenu(null); }}>复制 ID</button>
          <button type="button" role="menuitem" data-testid="mm-more-copy-content" onClick={() => { void copyText(menu.rec.content, '内容'); setMenu(null); }}>复制内容</button>
          <button type="button" role="menuitem" data-testid="mm-more-goto-layer" onClick={() => { setMenu(null); onGotoLayer(layerOf(menu.rec)); }}>跳到分层 {layerOf(menu.rec)}</button>
          <button type="button" role="menuitem" disabled={!canOpenFile} onClick={() => { setMenu(null); onOpenFile(menu.rec); }}>打开记忆文件</button>
          <button type="button" role="menuitem" className="danger" data-testid="mm-more-delete" disabled={menu.rec.locked} onClick={() => { setMenu(null); onDelete(menu.rec); }}>删除</button>
        </div>
      ) : null}
    </div>
  );
}

function Glyph({ name }: { name: 'search' | 'refresh' | 'layers' | 'lock' | 'unlock' | 'eye' | 'open' | 'warn' | 'info' | 'user' | 'shield' | 'check' | 'x' | 'chev' | 'more' }) {
  const paths: Record<typeof name, ReactNode> = {
    search: <><circle cx="7" cy="7" r="4.2" /><path d="M10.2 10.2l3.3 3.3" /></>,
    refresh: <><path d="M13.5 6.5A5.2 5.2 0 1 0 14 10" /><path d="M13.5 3.5v3h-3" /></>,
    layers: <><path d="M8 2.6l5.4 2.7L8 8 2.6 5.3z" /><path d="M2.6 8L8 10.7 13.4 8" /><path d="M2.6 10.7L8 13.4 13.4 10.7" /></>,
    lock: <><rect x="3.4" y="7" width="9.2" height="6.2" rx="1.2" /><path d="M5.6 7V5.2a2.4 2.4 0 0 1 4.8 0V7" /></>,
    unlock: <><rect x="3.4" y="7" width="9.2" height="6.2" rx="1.2" /><path d="M5.6 7V5.2a2.4 2.4 0 0 1 4.8 0" /></>,
    eye: <><path d="M1.8 8S4.2 4.2 8 4.2 14.2 8 14.2 8 11.8 11.8 8 11.8 1.8 8 1.8 8z" /><circle cx="8" cy="8" r="1.9" /></>,
    open: <><path d="M6 3.6H3.2v9.2h9.2V10" /><path d="M8.4 3.2h4.4v4.4" /><path d="M12.6 3.4L7.2 8.8" /></>,
    warn: <><path d="M8 2.8l5.4 9.4H2.6z" /><path d="M8 6.2v3" /><circle cx="8" cy="11" r=".7" /></>,
    info: <><circle cx="8" cy="8" r="5.4" /><path d="M8 7.2v3.4" /><circle cx="8" cy="5.2" r=".7" /></>,
    user: <><circle cx="8" cy="5.2" r="2.4" /><path d="M3.8 13c.5-2.3 2.1-3.5 4.2-3.5s3.7 1.2 4.2 3.5" /></>,
    shield: <><path d="M8 2.8l4.4 1.6v3.4c0 2.6-1.7 4.4-4.4 5.4-2.7-1-4.4-2.8-4.4-5.4V4.4z" /></>,
    check: <><path d="M3 8.4l3.2 3.1 6.8-7.1" /></>,
    x: <><path d="M4 4l8 8" /><path d="M12 4L4 12" /></>,
    chev: <><path d="M5 6.4l3 3 3-3" /></>,
    more: <><circle cx="3.4" cy="8" r="1.1" /><circle cx="8" cy="8" r="1.1" /><circle cx="12.6" cy="8" r="1.1" /></>,
  };
  return (
    <svg className="ic" viewBox="0 0 16 16" aria-hidden="true" focusable="false">{paths[name]}</svg>
  );
}

export function MemoryManagementPage() {
  useHostTheme();
  const [density, setDensity] = useState(readDensity);
  const [tab, setTab] = useState<TabId>(initialTab);
  const [filter, setFilter] = useState<MemoryFilter>(() => {
    const f = initialMemoryFilter(location.search);
    const raw = (() => {
      try { return new URLSearchParams(location.search).get('tab') ?? ''; } catch { return ''; }
    })();
    if ((STATUS_TABS as readonly string[]).includes(raw)) return { ...f, status: raw };
    return f;
  });
  const [page, setPage] = useState(1);
  // 分页容量按账本滚动区真实可见高度自适应：行高 44 + 表头 32（设计稿），最少 8 行
  const [pageSize, setPageSize] = useState<number>(10);
  const tableAreaRef = useRef<HTMLDivElement>(null);
  const [selectedLayer, setSelectedLayer] = useState<LayerId | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [snapshotAt, setSnapshotAt] = useState<Date | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [infoOpen, setInfoOpen] = useState(false);
  const [opBusy, setOpBusy] = useState(false);
  const [attentionFilter, setAttentionFilter] = useState<'all' | AttentionReason>('all');

  const memories = useKernelLoad('memory-management-list', loadMemories);
  const layerPolicy = useKernelLoad('memory-management-layers', loadLayerPolicy);
  // 冲突队列只作页头/真源条读数（裁决在冲突裁决页 dispute.html，本页不再重复四模式 UI）
  const conflictLoad = useKernelLoad('memory-management-conflicts', loadConflicts);
  const storage = useKernelLoad('memory-management-storage', loadStorage);
  /**
   * 页面级「刷新」= 本页全部数据源一起重取（2026-11-10 统一刷新逻辑）。
   * 批次57：个人记忆/待重放页签已删除，不再加载对应数据源。
   */
  const refreshAll = useRefreshAll([memories, layerPolicy, conflictLoad, storage]);
  const session = useSessionContext();

  useEffect(() => {
    const onStorage = () => setDensity(readDensity());
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  useEffect(() => {
    if (memories.phase === 'ok') setSnapshotAt(new Date());
    else setSnapshotAt(null);
  }, [memories.phase, memories.data]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 4200);
    return () => clearTimeout(timer);
  }, [toast]);

  const canOpenFile = hostCapability() !== 'none';

  function goTab(next: TabId) {
    setTab(next);
    setPage(1);
    setSelectedId(null);
    setSelectedLayer(null);
    try {
      const params = new URLSearchParams(location.search);
      params.set('tab', next);
      const qs = params.toString();
      history.replaceState(null, '', `${location.pathname}${qs ? `?${qs}` : ''}`);
    } catch {
      /* history 不可用不影响切换 */
    }
  }

  function goView(id: string, file: string) {
    requestShellView(id);
    try {
      if (window.parent === window) {
        const params = new URLSearchParams(location.search);
        const backend = params.get('backend');
        const qs = backend ? `?backend=${encodeURIComponent(backend)}` : '';
        location.href = `/${file}${qs}`;
      }
    } catch {
      /* 导航失败不编造成功 */
    }
  }

  const tableSource = useMemo(() => {
    const list = memories.data ?? [];
    if (selectedLayer) return list.filter((m) => m.layer === selectedLayer);
    return list;
  }, [memories.data, selectedLayer]);

  const paged = useMemo(() => filterAndPaged(tableSource, filter, { page, pageSize }), [tableSource, filter, page, pageSize]);

  // 每页行数跟随账本滚动区的真实可见高度（窗口/底栏开合/分辨率变化都会重新量）
  useEffect(() => {
    const el = tableAreaRef.current;
    if (!el) return;
    const measure = () => setPageSize(autoPageSize(el.clientHeight, 45, 33, 8));
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [tab]);

  const layerTotal = useMemo(
    () => (memories.data ?? []).filter((m) => m.layer && m.layer !== 'L0').length,
    [memories.data],
  );

  const layerStats = useMemo<LayerStat[]>(() => {
    const specs: LayerPolicySnapshot[] = layerPolicy.data ?? [];
    const rows = memories.data ?? [];
    return specs.map((s) => {
      const layerRows = rows.filter((m) => m.layer === s.layer);
      const count = layerRows.length;
      const share = layerTotal > 0 ? count / layerTotal : 0;
      let halfLife: string;
      if (s.halfLifeDays !== undefined) {
        halfLife = `${s.halfLifeDays} 天（全局覆盖）`;
      } else if (count > 0) {
        const hs = layerRows
          .map((m) => m.halfLifeDays)
          .filter((n): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0);
        const min = hs.length > 0 ? Math.min(...hs) : null;
        const max = hs.length > 0 ? Math.max(...hs) : null;
        halfLife = min !== null && max !== null
          ? (min === max ? `${min} 天（按类别）` : `${min}–${max} 天（按类别）`)
          : '按类别默认';
      } else {
        halfLife = '按类别默认';
      }
      const limit = s.maxChars !== null
        ? `${s.maxChars} 字`
        : s.maxKeywords !== undefined && s.maxKeywords !== null
          ? `${s.maxKeywords} 关键词`
          : '不限';
      let lastWrite: string | null = null;
      let aged = 0;
      for (const m of layerRows) {
        lastWrite = maxIso(lastWrite, m.updated_at);
        const half = s.halfLifeDays ?? m.halfLifeDays;
        if (m.status === 'archived' || m.status === 'dormant' || agedNow(m, half)) {
          aged += 1;
        }
      }
      const policyKey = s.maxChars !== null
        ? `layerSpecs.${s.layer}.maxChars`
        : s.maxKeywords !== undefined && s.maxKeywords !== null
          ? `layerSpecs.${s.layer}.maxKeywords`
          : `layerSpecs.${s.layer}.maxChars（不限）`;
      return { id: s.layer, name: s.name, count, share, halfLife, limit, lastWrite, aged, policyKey };
    });
  }, [layerPolicy.data, memories.data, layerTotal]);

  const selectedRecord = useMemo(
    () => (memories.data ?? []).find((m) => m.id === selectedId) ?? null,
    [memories.data, selectedId],
  );

  // 2026-11-22：详情抽屉内联编辑（真实 coreUpdateContent 写回原条目）；行「更多 → 编辑内容」直达
  const [drawerEdit, setDrawerEdit] = useState<{ id: string; text: string; busy: boolean } | null>(null);
  useEffect(() => {
    setDrawerEdit((prev) => (prev && prev.id !== selectedId ? null : prev));
  }, [selectedId]);

  useEffect(() => {
    if (!selectedRecord) {
      publishSelection(null);
      return;
    }
    const st = statusView(selectedRecord);
    publishSelection({
      v: 1,
      page: 'memory.html',
      title: `记忆 ${shortId(selectedRecord.id, 22)}`,
      subtitle: `${TYPE_LABEL[selectedRecord.type] ?? selectedRecord.type} · ${st.label} · ${layerOf(selectedRecord)}`,
      fields: [
        { k: 'ID', v: selectedRecord.id, mono: true },
        { k: '层级', v: layerOf(selectedRecord), mono: true },
        { k: '状态', v: st.label },
        { k: '重要度', v: fmtImportance(selectedRecord.importance), mono: true },
        { k: '置信度', v: selectedRecord.confidence === null ? '未记录' : selectedRecord.confidence.toFixed(2), mono: true },
        { k: '访问', v: fmtCount(selectedRecord.access_count), mono: true },
        { k: '最近更新', v: selectedRecord.updated_at ?? '未记录' },
        { k: '冲突', v: selectedRecord.conflict_id ?? '无记录' },
      ],
    });
  }, [selectedRecord]);

  useEffect(() => () => publishSelection(null), []);

  async function openFile(rec: MemoryRecord) {
    const r = await openMemoryFile(rec.id);
    if (r.ok) setToast(r.path ? `已在系统中打开：${r.path}` : '已请求系统打开记忆文件');
    else setToast(`打开失败：${r.error ?? '主进程未返回原因'}`);
  }

  /** 行「更多 → 编辑内容」/ 抽屉「编辑」：打开详情并进入内联编辑（locked 由内核拒绝，这里先提示） */
  function startDrawerEdit(rec: MemoryRecord) {
    if (rec.locked) {
      setToast('locked：内核拒绝改写该条记忆');
      return;
    }
    setSelectedId(rec.id);
    setDrawerEdit({ id: rec.id, text: rec.content, busy: false });
  }

  /** 待处理 / 分层卡 → 回到记忆列表并打开同一条（不另造详情数据）。 */
  function openRecord(rec: MemoryRecord) {
    setTab('memory');
    setSelectedLayer(null);
    setFilter({ search: '', type: 'all', status: 'all', source: 'all' });
    setPage(1);
    setSelectedId(rec.id);
  }

  /** 内联编辑保存：真实 coreUpdateContent 写回原条目（版本 +1、落审计），成功后刷新账本 */
  async function saveDrawerEdit() {
    if (!selectedRecord || !drawerEdit || drawerEdit.id !== selectedRecord.id) return;
    const text = drawerEdit.text.trim();
    if (!text) {
      setToast('内容为空：未保存（原条目保持原样）');
      return;
    }
    setDrawerEdit({ ...drawerEdit, busy: true });
    try {
      const r = await coreUpdateContent(selectedRecord.id, text);
      if (!r?.ok) {
        setDrawerEdit({ ...drawerEdit, busy: false });
        setToast(`保存失败：${r?.error ?? '内核未返回原因'}`);
        return;
      }
      setDrawerEdit(null);
      refreshAll();
      setToast(`已保存：写回记忆 ${shortId(selectedRecord.id)}（v${r.rec?.version ?? '更新'}，未新增重复）`);
    } catch (e) {
      setDrawerEdit({ ...drawerEdit, busy: false });
      setToast(`保存失败：${String((e as Error)?.message ?? e)}`);
    }
  }

  /** 详情动作：全部走 coreApplyOp 的真实内核通道，成功后重读账本。 */
  async function runRecordOp(rec: MemoryRecord, op: MemoryOp) {
    if (opBusy) return;
    if (rec.locked && op !== 'unlock') {
      setToast('已锁定：先解锁再操作');
      return;
    }
    setOpBusy(true);
    try {
      const r = await coreApplyOp(rec, op);
      if (!r?.ok) {
        setToast(r?.audit === 'locked_blocked' ? '操作失败：条目已锁定' : '操作失败：内核未执行');
        return;
      }
      const msg: Partial<Record<MemoryOp, string>> = {
        pin: '已置顶', unpin: '已取消置顶', lock: '已锁定', unlock: '已解锁',
        archive: '已归档', restore: '已恢复', delete: '已删除',
      };
      setToast(`${msg[op] ?? '已完成'} · 审计 ${r.audit}`);
      refreshAll();
    } catch (e) {
      setToast(`操作失败：${String((e as Error)?.message ?? e)}`);
    } finally {
      setOpBusy(false);
    }
  }

  /** 行「更多 → 删除」：二次确认后走内核真实 delete（写墓碑/审计），成功后退出详情并刷新 */
  async function deleteRecord(rec: MemoryRecord) {
    const ok = typeof window !== 'undefined' && typeof window.confirm === 'function'
      ? window.confirm(`删除记忆 ${shortId(rec.id)}？\n\n删除后立即退出检索与召回；账本保留墓碑可追溯，页面不再显示。`)
      : false;
    if (!ok) {
      setToast('已取消删除：记忆未改动');
      return;
    }
    try {
      const r = await coreApplyOp(rec, 'delete');
      if (!r?.ok) {
        setToast(r?.audit === 'locked_blocked' ? '删除失败：locked 条目被内核拒绝改写' : '删除失败：内核未执行该操作');
        return;
      }
      if (selectedId === rec.id) setSelectedId(null);
      refreshAll();
      setToast(`已删除 ${shortId(rec.id)}（审计 ${r.audit}）`);
    } catch (e) {
      setToast(`删除失败：${String((e as Error)?.message ?? e)}`);
    }
  }

  function resetFilter() {
    setFilter({ search: '', type: 'all', status: 'all', source: 'all' });
    setSelectedLayer(null);
    setPage(1);
  }

  const filtersActive = Boolean(
    (filter.search ?? '').trim()
    || (filter.type && filter.type !== 'all')
    || (filter.status && filter.status !== 'all')
    || (filter.source && filter.source !== 'all')
    || selectedLayer,
  );

  // L0 会话状态只作页头/真源条读数；解锁与查阅已归安全页，本页不再承载解锁表单
  const l0 = useL0Session({
    onExpired: (reason) => {
      setToast(reason === 'idle_5min' ? 'L0 已自动上锁：空闲满 5 分钟。' : `L0 已自动上锁：${reason}`);
    },
  });

  // 常驻右键详情菜单（批次57）：右键行打开，点外部/滚动不关闭，Esc 或 × 关闭；右键另一行切换内容
  const [ctxDetail, setCtxDetail] = useState<{ rec: MemoryRecord; x: number; y: number } | null>(null);

  useEffect(() => {
    if (!ctxDetail) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCtxDetail(null);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [ctxDetail]);

  const attentionAll = useMemo(() => {
    const rows = (memories.data ?? []).map((m) => ({ rec: m, reasons: attentionReasons(m) }));
    const rank = (r: { rec: MemoryRecord }) => (r.rec.conflict_id ? 0 : r.rec.pending_sync ? 1 : r.rec.locked ? 2 : 3);
    return rows
      .filter((r) => r.reasons.length > 0)
      .sort((a, b) => rank(a) - rank(b) || Date.parse(b.rec.updated_at ?? '') - Date.parse(a.rec.updated_at ?? ''));
  }, [memories.data]);

  const attentionCounts = useMemo(() => {
    const rows = memories.data ?? [];
    return {
      conflict: conflictLoad.phase === 'ok' ? Math.max(conflictLoad.data?.length ?? 0, rows.filter((m) => m.conflict_id).length) : null,
      pending: rows.filter((m) => m.pending_sync).length,
      locked: rows.filter((m) => m.locked).length,
      aged: rows.filter((m) => m.status === 'archived' || m.status === 'dormant' || agedNow(m)).length,
      categories: new Set(attentionAll.flatMap((r) => r.reasons)).size,
    };
  }, [memories.data, conflictLoad.phase, conflictLoad.data, attentionAll]);

  const attentionRows = attentionFilter === 'all'
    ? attentionAll
    : attentionAll.filter((r) => r.reasons.includes(attentionFilter));

  const statusCounts = useMemo(() => {
    const rows = memories.data ?? [];
    return {
      all: rows.length,
      active: rows.filter((m) => m.status === 'active').length,
      dormant: rows.filter((m) => m.status === 'dormant').length,
      archived: rows.filter((m) => m.status === 'archived').length,
      deprecated: rows.filter((m) => m.status === 'deprecated').length,
    };
  }, [memories.data]);

  const tabCount = (id: TabId): string | null => {
    if (memories.phase !== 'ok') return null;
    if (id === 'memory') return String(memories.data?.length ?? 0);
    if (id === 'attention') return String(attentionAll.length);
    if (id === 'layers') return layerPolicy.phase === 'ok' ? String(layerStats.length) : null;
    return null;
  };

  const storageText = storage.phase === 'loading'
    ? '账本位置读取中'
    : storage.phase === 'error'
      ? '账本位置读取失败'
      : storage.data?.kind === 'file'
        ? `账本文件 ${storage.data.path ? storage.data.path.split(/[\\/]/).pop() : '（路径未返回）'}`
        : storage.data?.kind === 'memory'
          ? (storage.data.source === 'http-backend'
            ? `登录后端账本 ${storage.data.path ?? ''}（只读镜像）`
            : '浏览器内存账本（无磁盘）')
          : '账本位置未知';

  const sessionText = session.loading ? '会话读取中' : session.role === 'admin' ? '管理员' : session.role === 'member' ? '普通成员' : '未登录';
  const l0Text = l0.session ? `已解锁 ${formatRemaining(l0.remainingMs)}` : '已锁定';
  const conflictText = conflictLoad.phase === 'error'
    ? '冲突读取失败'
    : conflictLoad.phase === 'loading'
      ? '冲突读取中'
      : `${attentionCounts.conflict ?? 0} 冲突`;

  return (
    <div className="mm-app mm-library-app" data-density={density} data-testid="mm-page">
      <div className="mm-page">
        {/* 设计稿页头：单行 19px 标题 + 条数/冲突/读取时间；其余读数收进「库信息」。 */}
        <header className="mm-head" data-testid="mm-head">
          <div className="mm-head-main">
            <div className="mm-title-row">
              <h1>记忆库</h1>
              <span className="mm-total-count" data-testid="mm-head-count">{(memories.data ?? []).length} 条</span>
              <button
                type="button"
                className={`mm-conflict-chip${(attentionCounts.conflict ?? 0) > 0 ? ' bad' : ''}`}
                onClick={() => goTab('attention')}
                title="打开待处理队列（冲突 / 待上行 / 锁定 / 到龄）"
              >
                {conflictText}
              </button>
              <span className="mm-snap" title="本页读取账本的完成时间，不是账本版本时间">
                {`读取于 ${snapshotAt ? fmtWhen(snapshotAt.toISOString(), false) : '尚未读取'}`}
              </span>
            </div>
          </div>
          <div className="mm-head-actions">
            <button
              type="button"
              className={`mm-l0-badge ${l0.session ? 'on' : ''}`}
              onClick={() => goView('security', 'security.html')}
              title={l0.session ? `L0 已解锁（剩余 ${formatRemaining(l0.remainingMs)}）；管理与上锁在安全页` : 'L0 已锁定；解锁与管理在安全页'}
            >
              <Glyph name={l0.session ? 'unlock' : 'lock'} />
              {l0.session ? `L0 已解锁 ${formatRemaining(l0.remainingMs)}` : 'L0 已锁'}
            </button>
            <button type="button" className="mm-btn mm-info-btn" onClick={() => setInfoOpen((v) => !v)} aria-expanded={infoOpen}>
              库信息
            </button>
            <button type="button" className="mm-btn" onClick={refreshAll} title="重新读取本页全部数据（列表 / 分层策略 / 冲突队列 / 库位置）">
              刷新
            </button>
            <button type="button" className="mm-btn primary" onClick={() => goView('write', 'write.html')}>
              ＋ 新建记忆
            </button>
            {infoOpen ? (
              <div className="mm-info-pop" role="dialog" aria-label="记忆库信息" data-testid="mm-info-pop">
                <div className="mm-info-hd"><b>记忆库信息</b><button type="button" className="mm-icon-btn" aria-label="关闭库信息" onClick={() => setInfoOpen(false)}><Glyph name="x" /></button></div>
                <dl className="mm-detail-list">
                  <div><dt>账本位置</dt><dd title={storageText}>{storageText}</dd></div>
                  <div><dt>会话</dt><dd>{sessionText}</dd></div>
                  <div><dt>L0</dt><dd>{l0Text}</dd></div>
                  <div><dt>冲突队列</dt><dd>{conflictText}</dd></div>
                  <div><dt>读取时间</dt><dd>{snapshotAt ? fmtWhen(snapshotAt.toISOString(), false) : '尚未读取'}</dd></div>
                </dl>
                <div className="mm-info-actions">
                  <button type="button" className="mm-btn" onClick={() => goView('security', 'security.html')}>L0 与安全</button>
                  <button type="button" className="mm-btn" onClick={() => { setInfoOpen(false); goTab('attention'); }}>打开待处理</button>
                </div>
              </div>
            ) : null}
          </div>
        </header>

        <div className="tabstrip mm-tabstrip" role="tablist" aria-label="记忆管理标签">
          {TAB_IDS.map((id) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              data-testid={`mm-tab-${id}`}
              className={`vtab ${tab === id ? 'active' : ''}`}
              onClick={() => goTab(id)}
            >
              {TAB_LABEL[id]}
              {tabCount(id) ? <span className="vcount">{tabCount(id)}</span> : null}
            </button>
          ))}
        </div>

        {tab === 'memory' ? (
          <div className="mm-filterbar mm-toolbar" data-testid="mm-filter">
            <div className="mm-status-pills" role="group" aria-label="状态筛选">
              {([
                ['all', '全部'], ['active', '活跃'], ['dormant', '休眠'], ['archived', '归档'], ['deprecated', '弃用'],
              ] as const).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  data-testid={`mm-status-${id}`}
                  className={`mm-pill ${(filter.status ?? 'all') === id ? 'on' : ''}`}
                  onClick={() => { setFilter((f) => ({ ...f, status: id })); setPage(1); }}
                >
                  {label}<b>{memories.phase === 'ok' ? statusCounts[id] : '未取数'}</b>
                </button>
              ))}
            </div>
            <div className="mm-tools">
              <label className="mm-search">
                <Glyph name="search" />
                <input
                  value={filter.search ?? ''}
                  placeholder="搜索内容 / ID / 标签"
                  aria-label="搜索记忆"
                  onChange={(e) => { setFilter((f) => ({ ...f, search: e.target.value })); setPage(1); }}
                />
              </label>
              <select
                className="mm-in"
                aria-label="类型筛选"
                value={filter.type ?? 'all'}
                onChange={(e) => { setFilter((f) => ({ ...f, type: e.target.value })); setPage(1); }}
              >
                <option value="all">全部类型</option>
                {Object.entries(TYPE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
              <select
                className="mm-in"
                aria-label="来源筛选"
                value={filter.source ?? 'all'}
                onChange={(e) => { setFilter((f) => ({ ...f, source: e.target.value })); setPage(1); }}
              >
                <option value="all">全部来源</option>
                <option value="collected">网页采集 / MCP</option>
                <option value="manual">手动写入</option>
              </select>
              {selectedLayer ? (
                <button type="button" className="mm-layer-filter" onClick={() => { setSelectedLayer(null); setPage(1); }} title="取消层筛选">
                  层 {selectedLayer}<span>×</span>
                </button>
              ) : null}
              <button type="button" className="mm-btn" onClick={resetFilter} disabled={!filtersActive}>重置</button>
            </div>
          </div>
        ) : null}

      <div className={`mm-body mm-body-${tab}`}>
        {tab === 'memory' ? (
          <div className={`mm-workbench ${selectedRecord ? 'has-detail' : ''}`}>
            <div className="mm-list-card">
            <div className="mm-table-area" ref={tableAreaRef}>
              {memories.phase === 'loading' ? (
                <div className="p0-empty">正在读取真实账本…</div>
              ) : memories.phase === 'error' ? (
                <div className="p0-empty dashed mm-error-panel">
                  <b>账本没读到</b>
                  <div>原因：{memories.error}</div>
                  <div className="p0-row-actions"><button type="button" className="mm-btn" onClick={memories.retry}>重试</button></div>
                </div>
              ) : (memories.data?.length ?? 0) === 0 ? (
                <div className="p0-empty dashed" data-testid="mm-empty-ledger">
                  <b>账本暂无记忆（真实 0 条）</b>
                  <div>写入第一条记忆后显示。</div>
                </div>
              ) : paged.total === 0 ? (
                <div className="p0-empty dashed" data-testid="mm-empty-filter">
                  <b>当前筛选无命中</b>
                  <div>{selectedLayer ? `层 ${selectedLayer} 无匹配记录。` : '当前筛选无匹配。'}</div>
                  <div className="p0-row-actions"><button type="button" className="mm-btn" onClick={resetFilter}>重置筛选</button></div>
                </div>
              ) : (
                <>
                  <MemoryGrid
                    paged={paged}
                    selectedId={selectedId}
                    onSelect={(id) => setSelectedId((prev) => (prev === id ? null : id))}
                    onOpenFile={openFile}
                    canOpenFile={canOpenFile}
                    onRowContext={(rec, x, y) => setCtxDetail({ rec, x, y })}
                    onEdit={startDrawerEdit}
                    onDelete={(rec) => void deleteRecord(rec)}
                    onGotoLayer={(layer) => { setTab('memory'); setSelectedLayer(layer as LayerId); setFilter({ search: '', type: 'all', status: 'all', source: 'all' }); setPage(1); setSelectedId(null); }}
                    onToast={setToast}
                  />
                  <div className="center-foot p0-tblft mm-table-foot">
                    <span className="cf-strong">共 {paged.total} 条</span>
                    <span>· 第 {paged.page}/{Math.max(1, paged.totalPages)} 页</span>
                    {selectedLayer ? <span className="mm-foot-chip">层 {selectedLayer}</span> : null}
                    <span className="lf-sp" />
                    <span className="mm-foot-dim">
                      显示 {paged.total === 0 ? 0 : (paged.page - 1) * pageSize + 1}–{Math.min(paged.page * pageSize, paged.total)} · 每页 {pageSize} 条
                    </span>
                    <div className="p0-pager">
                      <button type="button" disabled={paged.page <= 1} onClick={() => setPage(paged.page - 1)} aria-label="上一页" data-testid="mm-page-prev">‹</button>
                      {pagerWindow(paged.page, paged.totalPages).map((cell, i) =>
                        cell === '…' ? (
                          <span key={`gap-${i}`} aria-hidden="true">…</span>
                        ) : (
                          <button
                            key={cell}
                            type="button"
                            className={cell === paged.page ? 'on' : undefined}
                            data-testid={`mm-page-${cell}`}
                            onClick={() => setPage(cell)}
                            aria-label={`第 ${cell} 页`}
                          >
                            {cell}
                          </button>
                        ),
                      )}
                      <button type="button" disabled={paged.page >= paged.totalPages} onClick={() => setPage(paged.page + 1)} aria-label="下一页" data-testid="mm-page-next">›</button>
                    </div>
                  </div>
                </>
              )}
            </div>
            </div>

            {selectedRecord ? (
              <button type="button" className="mm-scrim-detail" aria-label="关闭详情" onClick={() => setSelectedId(null)} />
            ) : null}

            {selectedRecord ? (() => {
              const rec = selectedRecord;
              const st = statusView(rec);
              const ws = writeSourceView(rec);
              return (
                <aside className="mm-inspector" aria-label="记忆详情" data-testid="mm-inspector">
                  <div className="mm-ins-head">
                    <span className="mm-type-chip">{TYPE_LABEL[rec.type] ?? rec.type}</span>
                    <span className="cell-status"><i className={`dot ${st.cls}`} />{st.label}</span>
                    <span className="mm-spacer" />
                    <button type="button" className="mm-icon-btn" disabled={!canOpenFile} title={canOpenFile ? '打开记忆文件' : '浏览器模式无法打开记忆文件'} onClick={() => void openFile(rec)} aria-label="打开记忆文件"><Glyph name="open" /></button>
                    <button type="button" className="mm-icon-btn" onClick={() => setSelectedId(null)} aria-label="关闭详情"><Glyph name="x" /></button>
                  </div>
                  <div className="mm-ins-badges">
                    <span className="tag gray">{layerOf(rec)}</span>
                    {rec.pinned ? <span className="tag blue">置顶</span> : null}
                    {rec.locked ? <span className="tag red">锁定</span> : null}
                    {rec.conflict_id ? <span className="tag red">冲突</span> : null}
                  </div>
                  <h2 className="mm-ins-title" title={rec.content} data-testid="mm-detail-content">{rec.content}</h2>
                  {drawerEdit && drawerEdit.id === rec.id ? (
                    <textarea
                      className="mm-drawer-edit"
                      value={drawerEdit.text}
                      disabled={drawerEdit.busy}
                      onChange={(e) => setDrawerEdit({ ...drawerEdit, text: e.target.value })}
                      aria-label="编辑记忆正文"
                      data-testid="mm-edit-input"
                    />
                  ) : null}
                  <div className="mm-ins-facts">
                    <div><span>重要性</span><b>{fmtImportance(rec.importance)}</b><i className="mm-impbar"><i style={{ width: `${Math.round((rec.importance ?? 0) * 100)}%` }} /></i></div>
                    <div><span>半衰期</span><b>{rec.halfLifeDays === null ? '未记录' : `${rec.halfLifeDays} 天`}</b></div>
                    <div><span>访问 / 强化</span><b>{fmtCount(rec.access_count)} / {fmtCount(rec.reinforce_count)}</b></div>
                    <div><span>写入来源</span><b>{ws.label}</b></div>
                  </div>
                  <div className="mm-ins-tags" data-testid="mm-detail-tags">
                    <span className="mm-ins-label">标签</span>
                    {rec.tags.length > 0 ? rec.tags.map((tag) => <span key={tag} className="tag gray">{tag}</span>) : (
                      <span className="mm-ins-missing">{rec.tags_recorded === false ? '未记录' : '无标签'}</span>
                    )}
                  </div>
                  <dl className="mm-detail-list mm-ins-meta">
                    <div><dt>ID</dt><dd className="mono">{rec.id}</dd></div>
                    <div><dt>层级</dt><dd>{layerOf(rec)}</dd></div>
                    <div><dt>温度</dt><dd>{decayText(rec.decay_class)}</dd></div>
                    <div><dt>置信度</dt><dd>{rec.confidence === null ? '未记录' : rec.confidence.toFixed(2)}</dd></div>
                    <div><dt>精炼</dt><dd>{refinedView(rec)}</dd></div>
                    <div><dt>锁定</dt><dd>{rec.locked ? '已锁定' : '未锁定'}</dd></div>
                    <div><dt>版本</dt><dd>{rec.version ?? '未记录'}</dd></div>
                    <div><dt>同步</dt><dd>{syncView(rec).label}</dd></div>
                    <div><dt>创建</dt><dd>{fmtWhen(rec.created_at)}</dd></div>
                    <div><dt>最近更新</dt><dd>{fmtWhen(rec.updated_at)}</dd></div>
                    <div><dt>冲突 ID</dt><dd className="mono">{rec.conflict_id ?? '无记录'}</dd></div>
                    <div><dt>合并谱系</dt><dd className="mono">{rec.merged_from?.join(' , ') ?? rec.merged_into ?? '无记录'}</dd></div>
                  </dl>
                  <div className="mm-drawer-actions mm-ins-actions">
                    {drawerEdit && drawerEdit.id === rec.id ? (
                      <>
                        <button type="button" className="mm-btn primary" disabled={drawerEdit.busy} onClick={() => void saveDrawerEdit()} data-testid="mm-edit-save">
                          {drawerEdit.busy ? '保存中…' : '保存'}
                        </button>
                        <button type="button" className="mm-btn" disabled={drawerEdit.busy} onClick={() => setDrawerEdit(null)}>取消</button>
                      </>
                    ) : (
                      <>
                        <button type="button" className="mm-btn primary" disabled={rec.locked || opBusy} title={rec.locked ? '已锁定：先解锁' : '编辑正文并写回原条目'} onClick={() => startDrawerEdit(rec)} data-testid="mm-edit-btn">
                          编辑
                        </button>
                        <button type="button" className="mm-btn" disabled={rec.locked || opBusy} title={rec.locked ? '已锁定：先解锁' : '置顶这条记忆'} onClick={() => void runRecordOp(rec, rec.pinned ? 'unpin' : 'pin')} data-testid="mm-pin-btn">
                          {rec.pinned ? '取消置顶' : '置顶'}
                        </button>
                        <button type="button" className="mm-btn" disabled={opBusy} title={rec.locked ? '解锁后可再次操作' : '锁定后仅可解锁'} onClick={() => void runRecordOp(rec, rec.locked ? 'unlock' : 'lock')} data-testid="mm-lock-btn">
                          {rec.locked ? '解锁' : '锁定'}
                        </button>
                        <button type="button" className="mm-btn" disabled={rec.locked || opBusy} title={rec.locked ? '已锁定：先解锁' : rec.archived ? '恢复为活跃' : '归档这条记忆'} onClick={() => void runRecordOp(rec, rec.archived ? 'restore' : 'archive')} data-testid="mm-archive-btn">
                          {rec.archived ? '恢复' : '归档'}
                        </button>
                      </>
                    )}
                  </div>
                </aside>
              );
            })() : null}
          </div>
        ) : tab === 'attention' ? (
          <section className="mm-panel mm-attention" data-testid="mm-attention">
            <div className="mm-panel-head">
              <h2>待处理</h2>
              <span className="mm-panel-count">{attentionAll.length} 项 · {attentionCounts.categories} 类</span>
              <span className="mm-spacer" />
              <button type="button" className="mm-link" onClick={() => goView('dispute', 'dispute.html')}>打开冲突裁决 →</button>
              <button type="button" className="mm-link" onClick={() => goView('lifecycle', 'lifecycle.html')}>去生命周期 →</button>
            </div>
            <div className="mm-stat-grid">
              {([
                { key: '冲突', label: '冲突', n: attentionCounts.conflict, sub: '含 conflict_id', tone: 'bad', cta: '去裁决 →', go: () => goView('dispute', 'dispute.html') },
                { key: '待上行', label: '待上行', n: attentionCounts.pending, sub: '尚未回传', tone: 'warn', cta: '查看 →' },
                { key: '锁定', label: '已锁定', n: attentionCounts.locked, sub: '仅可解锁', tone: '', cta: '查看 →' },
                { key: '到龄', label: '到龄', n: attentionCounts.aged, sub: '超过半衰期', tone: 'warn', cta: '去生命周期 →', go: () => goView('lifecycle', 'lifecycle.html') },
              ] as const).map((d) => (
                <div
                  key={d.key}
                  role="button"
                  tabIndex={0}
                  data-testid={`mm-attention-stat-${d.key}`}
                  className={`mm-stat ${d.tone} ${attentionFilter === d.key ? 'on' : ''}`}
                  onClick={() => setAttentionFilter((prev) => (prev === d.key ? 'all' : d.key))}
                  onKeyDown={(e) => { if (e.key === 'Enter') setAttentionFilter((prev) => (prev === d.key ? 'all' : d.key)); }}
                >
                  <span className="st-top"><span>{d.label}</span><b>{d.n === null ? '未取数' : d.n}</b></span>
                  <span className="st-sub">{d.sub}</span>
                  {'go' in d && d.go ? (
                    <button type="button" className="st-link" onClick={(e) => { e.stopPropagation(); d.go?.(); }}>{d.cta}</button>
                  ) : <span className="st-link">{d.cta}</span>}
                </div>
              ))}
            </div>
            <div className="mm-panel-card mm-queue-card">
              <div className="mm-panel-card-hd">
                <h3>处理队列</h3>
                <span className="mm-panel-count">{attentionRows.length}</span>
                <span className="mm-spacer" />
                <span className="mm-queue-filter">{attentionFilter === 'all' ? '全部' : `仅看 ${attentionFilter}`}</span>
                {attentionFilter !== 'all' ? <button type="button" className="mm-link" onClick={() => setAttentionFilter('all')}>清除</button> : null}
              </div>
              {memories.phase === 'loading' ? (
                <div className="p0-empty">正在读取真实账本…</div>
              ) : memories.phase === 'error' ? (
                <div className="p0-empty dashed"><b>账本没读到</b><div>原因：{memories.error}</div><div className="p0-row-actions"><button type="button" className="mm-btn" onClick={memories.retry}>重试</button></div></div>
              ) : attentionRows.length === 0 ? (
                <div className="p0-empty" data-testid="mm-attention-empty"><b>没有待处理项</b><div>当前账本无待处理记录。</div></div>
              ) : (
                <div className="mm-queue-wrap">
                  <table className="mm-queue" data-testid="mm-attention-table">
                    <colgroup><col /><col style={{ width: 172 }} /><col style={{ width: 54 }} /><col style={{ width: 96 }} /><col style={{ width: 62 }} /></colgroup>
                    <thead><tr><th>记忆</th><th>原因</th><th>层</th><th>更新</th><th /></tr></thead>
                    <tbody>
                      {attentionRows.map(({ rec, reasons }) => (
                        <tr key={rec.id} onClick={() => openRecord(rec)}>
                          <td><div className="mm-q-content"><span className="mm-type-chip">{TYPE_LABEL[rec.type] ?? rec.type}</span><span className="trunc">{rec.content}</span></div></td>
                          <td>{reasons.map((r) => <span key={r} className={`mm-reason ${r === '冲突' ? 'bad' : r === '锁定' ? 'lock' : 'warn'}`}>{r}</span>)}</td>
                          <td><span className="tag gray">{layerOf(rec)}</span></td>
                          <td>{fmtWhen(rec.updated_at)}</td>
                          <td><button type="button" className="mm-link" onClick={(e) => { e.stopPropagation(); openRecord(rec); }}>查看</button></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <div className="mm-panel-foot">
                <span>{attentionRows.length} 项</span>
                <span className="lf-sp" />
                <span>冲突去裁决页；到龄/归档去生命周期页</span>
              </div>
            </div>
          </section>
        ) : (
          <section className="mm-panel mm-layers" data-testid="mm-layers">
            <div className="mm-panel-head">
              <h2>分层策略</h2>
              <span className="mm-panel-count">{layerStats.length} 层 · {layerTotal} 条</span>
              <span className="mm-spacer" />
              <button type="button" className="mm-link" onClick={() => goView('params', 'params.html')}>查看参数 →</button>
              <button type="button" className="mm-link" onClick={() => goView('security', 'security.html')}>L0 与安全 →</button>
            </div>
            {layerPolicy.phase === 'loading' ? (
              <div className="p0-empty">正在读取分层策略…</div>
            ) : layerPolicy.phase === 'error' ? (
              <div className="p0-empty dashed"><b>分层策略没读到</b><div>原因：{layerPolicy.error}</div><div className="p0-row-actions"><button type="button" className="mm-btn" onClick={layerPolicy.retry}>重试</button></div></div>
            ) : (
              <div className="mm-layer-cards" data-testid="mm-layer-cards">
                {layerStats.map((row) => (
                  <button
                    key={row.id}
                    type="button"
                    className={`mm-layer-card ${row.count === 0 ? 'zero' : ''}`}
                    data-testid={`layer-card-${row.id}`}
                    onClick={() => { setTab('memory'); setSelectedLayer(row.id); setFilter({ search: '', type: 'all', status: 'all', source: 'all' }); setPage(1); setSelectedId(null); }}
                    title={`${row.id} ${row.name}：点击查看该层记忆`}
                  >
                    <span className="lc-top"><span className="layer-badge">{row.id}</span><span className="lc-name">{row.name}</span><span className="lc-go">→</span></span>
                    <span className="lc-big">{row.count}<small>条</small></span>
                    <span className="lc-bar"><i style={{ width: `${Math.round(row.share * 100)}%` }} /></span>
                    <span className="lc-meta">
                      <span>占比 <b>{layerTotal > 0 ? `${(row.share * 100).toFixed(1)}%` : '未取数'}</b></span>
                      <span>半衰期 <b>{row.halfLife.replace('（全局覆盖）', '').replace('（按类别）', '')}</b></span>
                      <span>上限 <b>{row.limit}</b></span>
                    </span>
                    <span className="lc-foot"><span>最近写入 {fmtWhen(row.lastWrite)}</span><span className={row.aged ? 'aged' : 'aged zero'}>到龄 {row.aged}</span></span>
                  </button>
                ))}
              </div>
            )}
            <div className="mm-panel-foot">
              <span>分层记录 {layerTotal} 条；L0 密文不计入此表</span>
              <span className="lf-sp" />
              <span>到龄按行快照判定</span>
            </div>
          </section>
        )}
      </div>

      {/* 批次57：常驻右键详情菜单（点外部/滚动不关闭；Esc 或 × 关闭；右键另一行切换内容） */}
      {ctxDetail ? (() => {
        const rec = ctxDetail.rec;
        const top = Math.min(ctxDetail.y, Math.max(8, window.innerHeight - 90));
        const left = Math.min(ctxDetail.x, Math.max(8, window.innerWidth - 364));
        return (
          <div
            className="mm-ctx-detail"
            role="dialog"
            aria-label="记忆详情（右键常驻）"
            data-testid="mm-ctx-menu"
            style={{ left, top, maxHeight: `calc(100vh - ${top + 8}px)` }}
          >
            <div className="mm-ctx-head">
              <b>记忆详情</b>
              <span className="mm-spacer" />
              <span className="mm-ctx-hint">常驻</span>
              <button type="button" className="mm-icon-btn" onClick={() => setCtxDetail(null)} aria-label="关闭详情" data-testid="mm-ctx-close"><Glyph name="x" /></button>
            </div>
            <div className="mm-drawer-sub">
              <span className="tag gray">{TYPE_LABEL[rec.type] ?? rec.type}</span>
              <span className="tag blue">{layerOf(rec)}</span>
              <span>{statusView(rec).label}</span>
              {rec.locked ? <span className="tag red">locked</span> : null}
            </div>
            <div className="mm-ins-tags">
              <span className="mm-ins-label">标签</span>
              {rec.tags.length > 0 ? rec.tags.map((tag) => <span key={tag} className="tag gray">{tag}</span>) : (
                <span className="mm-ins-missing">{rec.tags_recorded === false ? '未记录' : '无标签'}</span>
              )}
            </div>
            <dl className="mm-detail-list">
              <div><dt>ID</dt><dd className="mono">{rec.id}</dd></div>
              <div><dt>层级</dt><dd>{layerOf(rec)}</dd></div>
              <div><dt>温度</dt><dd>{decayText(rec.decay_class)}</dd></div>
              <div><dt>重要度</dt><dd>{fmtImportance(rec.importance)}</dd></div>
              <div><dt>置信度</dt><dd>{rec.confidence === null ? '未记录' : rec.confidence.toFixed(2)}</dd></div>
              <div><dt>访问 / 强化</dt><dd>{fmtCount(rec.access_count)} / {fmtCount(rec.reinforce_count)}</dd></div>
              <div><dt>精炼</dt><dd>{refinedView(rec)}</dd></div>
              <div><dt>锁定</dt><dd>{rec.locked ? '已锁定' : '未锁定'}</dd></div>
              <div><dt>创建</dt><dd>{fmtWhen(rec.created_at)}</dd></div>
              <div><dt>最近更新</dt><dd>{fmtWhen(rec.updated_at)}</dd></div>
              <div><dt>半衰期</dt><dd>{rec.halfLifeDays === null ? '未记录' : `${rec.halfLifeDays} 天`}</dd></div>
              <div><dt>来源</dt><dd>{writeSourceView(rec).label}</dd></div>
              <div><dt>版本</dt><dd>{rec.version ?? '未记录'}</dd></div>
              <div><dt>同步</dt><dd>{syncView(rec).label}</dd></div>
              <div><dt>冲突 ID</dt><dd className="mono">{rec.conflict_id ?? '无记录'}</dd></div>
              <div><dt>合并谱系</dt><dd className="mono">{rec.merged_from?.join(' , ') ?? rec.merged_into ?? '无记录'}</dd></div>
            </dl>
            {drawerEdit && drawerEdit.id === rec.id ? (
              <textarea
                className="mm-drawer-edit"
                value={drawerEdit.text}
                disabled={drawerEdit.busy}
                onChange={(e) => setDrawerEdit({ ...drawerEdit, text: e.target.value })}
                aria-label="编辑记忆正文"
                data-testid="mm-edit-input"
              />
            ) : (
              <div className="mm-drawer-content">{rec.content}</div>
            )}
            <div className="mm-drawer-actions">
              {drawerEdit && drawerEdit.id === rec.id ? (
                <>
                  <button type="button" className="mm-btn primary" disabled={drawerEdit.busy} onClick={() => void saveDrawerEdit()} data-testid="mm-edit-save">
                    {drawerEdit.busy ? '保存中…' : '保存'}
                  </button>
                  <button type="button" className="mm-btn" disabled={drawerEdit.busy} onClick={() => setDrawerEdit(null)}>取消</button>
                </>
              ) : (
                <>
                  <button type="button" className="mm-btn" disabled={rec.locked} title={rec.locked ? 'locked：内核拒绝改写' : '编辑正文并写回原条目'} onClick={() => startDrawerEdit(rec)} data-testid="mm-edit-btn">
                    编辑
                  </button>
                  <button type="button" className="mm-btn" disabled={!canOpenFile} title={canOpenFile ? '在系统中打开记忆文件' : '浏览器模式无法打开记忆文件'} onClick={() => void openFile(rec)}>
                    <Glyph name="open" />打开记忆文件
                  </button>
                  <button type="button" className="mm-btn" onClick={() => setCtxDetail(null)}>关闭</button>
                </>
              )}
            </div>
          </div>
        );
      })() : null}

      {toast ? <div className="mm-toast" role="status">{toast}</div> : null}
      </div>
    </div>
  );
}
