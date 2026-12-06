// 检索页「审计链路上下文」卡（阶段5-A / A15 接线）。
// 真查内核审计账本，按 ?request_id= 过滤：无参数不渲染、查无记录如实显示空、读取失败显式报错。
// 红线：本卡只回放已发生的审计行，不模拟召回结果、不注入任何演示数据。
import { useEffect, useState } from 'react';
import type { AuditEntry } from '../audit/types.ts';
import { coreLoadAuditPage } from '../audit/coreAudit.ts';
import { actionLabel } from '../audit/logic.ts';
import { readTrailRequestId, trailEntries } from '../audit/auditLink.ts';

function fmtBeijing(iso: string): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '时间不可读';
  return d.toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });
}

export function AuditTrailCard({ search }: { search: string }) {
  const requestId = readTrailRequestId(search);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [rows, setRows] = useState<AuditEntry[]>([]);

  useEffect(() => {
    if (!requestId) return;
    let alive = true;
    setState('loading');
    void coreLoadAuditPage({ request_id: requestId }, 1, 500)
      .then((r) => {
        if (!alive) return;
        setRows(trailEntries(r.items, requestId));
        setState('ready');
      })
      .catch(() => {
        if (alive) setState('error');
      });
    return () => { alive = false; };
  }, [requestId]);

  if (!requestId) return null;

  return (
    <div className="ret-card ret-trail" data-testid="audit-trail-card">
      <div className="ret-trail-hd">
        <h3>审计链路上下文</h3>
        <span className="ret-note">请求号 {requestId}</span>
      </div>
      {state === 'loading' && <div className="ret-note" data-testid="trail-loading">读取内核审计账本…</div>}
      {state === 'error' && <div className="ret-note" style={{ color: 'var(--bad)' }} data-testid="trail-error">读取审计账本失败。</div>}
      {state === 'ready' && rows.length === 0 && (
        <div className="ret-note" data-testid="trail-empty">账本中无该请求号的审计记录。</div>
      )}
      {state === 'ready' && rows.length > 0 && (
        <div data-testid="trail-rows">
          {rows.map((e, i) => (
            <div className="ret-trail-row" key={`${e.request_id}-${i}`} data-testid={`trail-row-${i}`}>
              {fmtBeijing(e.created_at)} · <span className="ret-act">{actionLabel(e.action)}</span> · 对象 {e.resource_id || '未记录'}
              {typeof e.payload_tokens === 'number' ? ` · 注入 ${e.payload_tokens}t` : ' · 注入未记录'}
            </div>
          ))}
        </div>
      )}
      <div className="ret-note">来源：内核审计（只读）</div>
    </div>
  );
}