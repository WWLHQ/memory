// 审计过滤栏（T3）· 批次 E 按设计稿收成一条工具栏。
// 5 维：动作 / 起止时间 / request_id / Agent；查询由 AuditPage 下推真实 storage.queryAudit。
import { ACTION_LABEL } from './logic.ts';
import type { AuditAction, AuditFilter } from './types.ts';

export function FilterBar({ filter, onChange, onQuery, onReset }: {
  filter: AuditFilter;
  onChange: (f: AuditFilter) => void;
  onQuery: () => void;
  onReset: () => void;
}) {
  const actions = Object.entries(ACTION_LABEL) as [AuditAction, string][];
  return (
    <div className="cx-panel audit-filter" data-testid="filter-bar">
      <div className="af-toolbar">
        <label className="af-field">
          <span>动作</span>
          <select className="cx-select" data-testid="f-action"
            value={filter.action ?? ''}
            onChange={(e) => onChange({ ...filter, action: e.target.value as AuditAction | '' })}>
            <option value="">全部动作</option>
            {actions.map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </label>
        <div className="af-field af-time-group">
          <span>时间</span>
          <div className="af-range">
            <input className="cx-input" data-testid="f-from" aria-label="起始时间" type="datetime-local"
              value={filter.from ?? ''}
              onChange={(e) => onChange({ ...filter, from: e.target.value })} />
            <span className="af-arrow" aria-hidden="true">→</span>
            <input className="cx-input" data-testid="f-to" aria-label="结束时间" type="datetime-local"
              value={filter.to ?? ''}
              onChange={(e) => onChange({ ...filter, to: e.target.value })} />
          </div>
        </div>
        <label className="af-field">
          <span>请求 ID</span>
          <input className="cx-input" data-testid="f-rid" placeholder="精确匹配" value={filter.request_id ?? ''}
            onChange={(e) => onChange({ ...filter, request_id: e.target.value })} />
        </label>
        <label className="af-field">
          <span>Agent</span>
          <input className="cx-input" data-testid="f-agent" placeholder="宿主 Agent"
            value={filter.agent ?? ''}
            onChange={(e) => onChange({ ...filter, agent: e.target.value })} />
        </label>
        <div className="af-actions">
          <button type="button" className="cx-btn primary" data-testid="query" onClick={onQuery}>查询</button>
          <button type="button" className="cx-btn" data-testid="reset" onClick={onReset}>重置</button>
        </div>
      </div>
    </div>
  );
}