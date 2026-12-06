// 链路追踪（18.2-E）：5 段只连真实事件，缺失段显示「未记录」；链路事件表按时间正序。
import { useEffect, useMemo, useState } from 'react';
import { chainStages, actionCategory, actionLabel, auditClock, auditStamp, durationText, objectText, resultLabel, resultTone, sourceLabel, statusLabel } from './logic.ts';
import type { AuditEntry } from './types.ts';
import { DEFAULT_PAGE_SIZE, paginate } from '../shared/paginate.ts';
import { PageNav } from '../shared/PageNav.tsx';
import { retrievalContextHref } from './auditLink.ts';

function chainResult(rows: AuditEntry[]): { label: string; tone: string } | null {
  const known = rows.filter((e) => e.result);
  if (!known.length) return null;
  const bad = known.some((e) => resultTone(e.result) !== 'ok');
  return bad ? { label: '含异常', tone: 'warn' } : { label: '成功', tone: 'ok' };
}

function noteOf(e: AuditEntry): string {
  if (e.note) return e.note;
  if (e.old_status && e.new_status) return `${statusLabel(e.old_status)} → ${statusLabel(e.new_status)}`;
  if (e.old_id && e.new_id) return `${e.old_id} → ${e.new_id}`;
  return '';
}

export function ChainView({
  requestId,
  rows,
  onCopy,
}: {
  requestId: string;
  rows: AuditEntry[];
  onCopy?: (text: string) => void;
}) {
  const [page, setPage] = useState(1);
  useEffect(() => { setPage(1); }, [requestId]);
  const stages = useMemo(() => chainStages(rows), [rows]);
  const evidence = stages.filter((s) => s.evidence).length;
  const first = rows[0];
  const last = rows[rows.length - 1];
  const result = chainResult(rows);
  const paged = useMemo(
    () => paginate(rows, { page, pageSize: DEFAULT_PAGE_SIZE }),
    [rows, page],
  );

  return (
    <>
      <section className="cx-panel audit-chain-summary" data-testid="chain-view">
        <div className="cx-ph">
          <h3 className="chain-rid mono">{requestId}</h3>
          <button type="button" className="cx-btn" onClick={() => onCopy?.(requestId)}>复制</button>
          {result && <span className={`cx-badge ${result.tone}`}>{result.label}</span>}
          <span className="hint chain-meta">
            <b>{rows.length}</b> 行
            <span className="p0-ph-sep" />
            <b>{evidence}</b> / 5 段有证据
            <span className="p0-ph-sep" />
            <span className="mono">{first && last ? `${auditClock(first.created_at)} → ${auditClock(last.created_at)}` : '未记录'}</span>
          </span>
        </div>
        <ol className="audit-stages">
          {stages.map((s, i) => (
            <li key={s.key} className={`audit-stage${s.evidence ? '' : ' missing'}`} data-testid={`chain-node-${i}`}>
              <span className="audit-stage-dot" aria-hidden="true">{i + 1}</span>
              <div className="audit-stage-body">
                <b>{s.label}</b>
                <div className="audit-stage-val mono" title={s.value}>{s.value}</div>
                <div className="audit-stage-sub">{s.evidence ? '真实事件' : '未记录'}</div>
              </div>
            </li>
          ))}
        </ol>
      </section>

      <section className="cx-panel audit-chain-events">
        <div className="cx-ph">
          <h3>链路事件</h3>
          <span className="hint">{rows.length} 行 · 时间正序</span>
        </div>
        <div className="tbl-scroll">
          <table className="atable p0-table audit-table chain-table" data-testid="chain-table">
            <thead>
              <tr>{['时间', '事件', '对象', '结果', '来源', '耗时', '备注'].map((h) => <th key={h}>{h}</th>)}</tr>
            </thead>
            <tbody>
              {paged.items.map((e, n) => {
                const idx = (paged.page - 1) * paged.pageSize + n;
                const note = noteOf(e);
                const res = resultLabel(e.result);
                return (
                  <tr key={`${e.request_id}-${idx}`} data-testid={`chain-row-${requestId}-${idx}`}>
                    <td className="dim mono" title={e.created_at}>{auditStamp(e.created_at)}</td>
                    <td><div className="ev-name" title={e.action}><i className={`audit-cat cat-${actionCategory(e.action)}`} aria-hidden="true" />{actionLabel(e.action)}</div></td>
                    <td><span className="audit-obj" title={objectText(e)}>{objectText(e)}</span>{e.evidence_thin && <span className="ev"> · 证据不足</span>}</td>
                    <td>{res ? <span className={`p0-tag ${resultTone(e.result)}`} title={e.result}>{res}</span> : <span className="dim">未记录</span>}</td>
                    <td className="dim src" title={sourceLabel(e)}>{sourceLabel(e)}</td>
                    <td className="num">{durationText(e.duration_ms)}</td>
                    <td>
                      <div className="audit-note-row">
                        <span className="dim audit-note" title={note || '未记录'}>{note || '未记录'}</span>
                        <a href={retrievalContextHref(e.request_id)} title="查看检索页链路上下文">↗</a>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="p0-tblft" data-testid="chain-tblft">
          <span>共 <b>{rows.length}</b> 行</span>
          <span className="p0-ph-sep" />
          <span>缺值显示「未记录」</span>
          <PageNav paged={paged} onPage={setPage} />
        </div>
      </section>
    </>
  );
}
