// 审计日志页（REQ-006 / P11）审计列表（T4）· 定稿 9 列
// 时间 / 事件 / request_id / 对象 / 结果 / 会话主体 / 来源 / 耗时 / 备注
// 点 request_id 展开同链路全行（18.2-E）+ 备注列 ↗ 跳检索页真实链路上下文（阶段5-A 接真）。
// 固定表头 + 可拖拽列宽（固化到 localStorage，重登/刷新后保持）；分页由父组件持有，行序号用全局下标。
import type { AuditEntry } from './types.ts';
import {
  actionCategory, actionLabel, auditStamp, durationText, objectText, resultLabel, resultTone,
  sourceLabel, statusLabel,
} from './logic.ts';
import { retrievalContextHref } from './auditLink.ts';
import { ColResizeHandle, useColWidths } from '../shared/useColWidths.tsx';
import '../shared/tableResize.css';

/** 9 列默认宽度（px，取自设计稿 104/100/128/150/62/136/132/58/flex）；固化键 auditColWidths */
const AUDIT_COL_DEFAULTS = [104, 100, 128, 150, 62, 136, 132, 58, 160] as const;
const AUDIT_COL_KEY = 'auditColWidths';
const AUDIT_COL_LABELS = ['时间', '事件', 'request_id', '对象', '结果', '会话主体', '来源', '耗时', '备注'];

export interface AuditTableProps {
  /** 当前页要渲染的审计行（分页在父组件完成） */
  entries: AuditEntry[];
  activeRequestId?: string | null;
  onToggleChain: (requestId: string) => void;
  /** 首页偏移：翻页后行 testid 不串位 */
  indexOffset?: number;
}

function noteOf(e: AuditEntry): string {
  if (e.note) return e.note;
  if (e.old_status && e.new_status) return `${statusLabel(e.old_status)} → ${statusLabel(e.new_status)}`;
  if (e.old_id && e.new_id) return `${e.old_id} → ${e.new_id}`;
  return '';
}

export function AuditTable({ entries, activeRequestId, onToggleChain, indexOffset = 0 }: AuditTableProps) {
  const { widths, startResize, reset, isDefault } = useColWidths(AUDIT_COL_KEY, AUDIT_COL_DEFAULTS);
  return (
    <div>
      {!isDefault && (
        <div className="col-hint">
          <button type="button" className="btn" data-testid="audit-col-reset" onClick={reset}>恢复默认列宽</button>
        </div>
      )}
      <div className="tbl-scroll">
        <table className="atable col-fixed p0-table audit-table" data-testid="audit-table">
          <thead>
            <tr>
              {AUDIT_COL_LABELS.map((h, i) => (
                <th
                  key={i}
                  className={`audit-col-${i}`}
                  style={{ width: widths[i] }}
                  data-testid={`audit-th-${i}`}
                  data-w={widths[i]}
                >
                  {h}
                  <ColResizeHandle col={i} onCol={startResize} />
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {entries.length === 0 ? (
              <tr><td colSpan={AUDIT_COL_LABELS.length} className="p0-empty">无匹配审计记录</td></tr>
            ) : (
              entries.map((e, n) => {
                const i = indexOffset + n;
                const label = actionLabel(e.action);
                const res = resultLabel(e.result);
                const note = noteOf(e);
                const subject = e.user_id || '未记录';
                return (
                  <tr
                    key={`${e.request_id}-${i}`}
                    className={activeRequestId && e.request_id === activeRequestId ? 'chain' : ''}
                    data-testid={`row-${e.request_id}-${i}`}
                  >
                    <td className="dim mono audit-col-0" title={e.created_at}>{auditStamp(e.created_at)}</td>
                    <td className="audit-col-1">
                      <div className="ev-name" title={e.action}>
                        <i className={`audit-cat cat-${actionCategory(e.action)}`} aria-hidden="true" />
                        {label}
                      </div>
                    </td>
                    <td className="audit-col-2">
                      {e.request_id ? (
                        <span
                          className={`rid mono${activeRequestId === e.request_id ? ' active' : ''}`}
                          data-testid={`rid-${e.request_id}-${i}`}
                          title="展开该请求的链路视图"
                          onClick={() => onToggleChain(e.request_id)}
                        >
                          {e.request_id}
                        </span>
                      ) : <span className="dim">未记录</span>}
                    </td>
                    <td className="audit-col-3">
                      <span className="audit-obj" title={objectText(e)}>{objectText(e)}</span>
                      {e.evidence_thin && <span className="ev" data-testid="ev-thin"> · 证据不足</span>}
                    </td>
                    <td className="audit-col-4">
                      {res ? <span className={`p0-tag ${resultTone(e.result)}`} title={e.result}>{res}</span> : <span className="dim">未记录</span>}
                    </td>
                    <td className="audit-col-5">
                      <span>{subject}</span>
                      <span className="audit-ip"> · {e.ip_address || 'IP 未记录'}</span>
                    </td>
                    <td className="dim src audit-col-6" title={sourceLabel(e)}>{sourceLabel(e)}</td>
                    <td className="num audit-col-7">{durationText(e.duration_ms)}</td>
                    <td className="audit-col-8">
                      <div className="audit-note-row">
                        <span className="dim audit-note" title={note || '未记录'}>{note || '未记录'}</span>
                        <a
                          href={retrievalContextHref(e.request_id)}
                          data-testid={`jump-${e.request_id}-${i}`}
                          title="查看检索页链路上下文"
                        >↗</a>
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
