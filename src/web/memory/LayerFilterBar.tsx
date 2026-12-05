// 层级页单层过滤条（设计稿 2026-12-04）：搜索 / 类型 / 状态 / 更新日期 / 来源。
// 只列内核真实会产出的类型与状态，避免“项目 / 休眠中 / 陈旧”这类永远为空的死选项。
import type { CSSProperties } from 'react';
import type { LayerFilterState } from './layerFilter.ts';
import { STATUS_FILTER_OPTIONS, TYPE_FILTER_OPTIONS } from './layerLabels.ts';
import { PageNav } from '../shared/PageNav.tsx';
import type { Paged } from '../shared/paginate.ts';

const selStyle: CSSProperties = {
  height: 28, padding: '0 6px', background: 'var(--panel2)', border: '1px solid var(--line)',
  borderRadius: 6, color: 'var(--muted)', fontSize: 11,
};

const SOURCE_OPTS = [
  { value: 'all', label: '全部来源' },
  { value: 'manual', label: '写入' },
  { value: 'collected', label: '采集' },
  { value: 'webhook', label: 'Webhook' },
  { value: 'mcp', label: 'MCP' },
] as const;

export function LayerFilterBar({
  layer,
  state,
  onChange,
}: {
  layer: string;
  state: LayerFilterState;
  onChange: (next: LayerFilterState) => void;
}) {
  const update = (patch: Partial<LayerFilterState>) => {
    const filterKeys: (keyof LayerFilterState)[] = ['search', 'type', 'status', 'source', 'updatedWithinDays', 'pageSize'];
    const resetPage = filterKeys.some((k) => k in patch);
    onChange({ ...state, ...patch, ...(resetPage ? { page: 1 } : {}) });
  };

  return (
    <div className="filters" data-testid={`${layer}-filter-bar`}>
      <label className="search">
        <span aria-hidden="true">⌕</span>
        <input
          type="search"
          data-testid={`${layer}-filter-search`}
          placeholder="搜索记忆 / 层内容"
          value={state.search}
          onChange={(e) => update({ search: e.target.value })}
        />
      </label>
      <select data-testid={`${layer}-filter-type`} value={state.type} onChange={(e) => update({ type: e.target.value })} style={selStyle} aria-label="类型">
        {TYPE_FILTER_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
      <select data-testid={`${layer}-filter-status`} value={state.status} onChange={(e) => update({ status: e.target.value })} style={selStyle} aria-label="状态">
        {STATUS_FILTER_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
      <select
        data-testid={`${layer}-filter-updated`}
        value={String(state.updatedWithinDays)}
        onChange={(e) => update({ updatedWithinDays: Number(e.target.value) })}
        style={selStyle}
        aria-label="更新日期"
      >
        <option value="0">全部日期</option>
        <option value="7">近 7 天</option>
        <option value="30">近 30 天</option>
        <option value="90">近 90 天</option>
      </select>
      <span className="filter-sep" aria-hidden="true" />
      {SOURCE_OPTS.map((o) => (
        <button
          key={o.value}
          type="button"
          className={`chip${state.source === o.value ? ' on' : ''}`}
          data-testid={`filter-${o.value}`}
          onClick={() => update({ source: o.value })}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** 单表层底分页：共 N 条 · 第 x/y 页 + 每页条数。 */
export function LayerPager({
  layer,
  state,
  total,
  totalPages,
  onChange,
}: {
  layer: string;
  state: LayerFilterState;
  total: number;
  totalPages: number;
  onChange: (next: LayerFilterState) => void;
}) {
  if (total === 0) return null;
  const paged: Paged<never> = { items: [], total, totalPages, page: state.page, pageSize: state.pageSize };
  return (
    <div className="pager" data-testid={`${layer}-pager`}>
      <span data-testid="pager-info">共 {total} 条 · 第 {state.page} / {Math.max(1, totalPages)} 页</span>
      <div className="right">
        <PageNav
          paged={paged}
          onPage={(page) => onChange({ ...state, page })}
          onPageSize={(pageSize) => onChange({ ...state, pageSize, page: 1 })}
        />
      </div>
    </div>
  );
}
