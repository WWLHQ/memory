// 写入页回执与最近写入（按设计稿重建）：
// 回执 = 内容卡 + 四列只读字段；四类内核结果照实展示，被拒只出原因与请求号。
// 最近写入 = 通栏卡 + 动作筛选 + 真实落库行（质量门拦截不计入）。
import { useMemo, useState } from 'react';
import type { SourceKind, WriteReceipt, WriteReceiptHistoryRow, WriteRefusal } from './types.ts';
import { clientName, clientTitle } from '../shared/clientName.ts';

const ACTION_LABEL: Record<WriteReceipt['dedup_action'], string> = {
  create: '新建条目',
  graft: '嫁接新版本',
  keep: '保留原记忆',
  filtered: '质量门拦截（未入库）',
};

const ACTION_BADGE: Record<WriteReceipt['dedup_action'], string> = {
  create: 'ok', graft: 'info', keep: 'warn', filtered: 'warn',
};

const SOURCE_LABEL: Record<SourceKind, string> = {
  conversation: '会话', api: '接口', mcp: 'MCP',
};

export function fmtClock(iso: string): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '时间不可读';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** 本地 HH:MM:SS（账本 ts 是 epoch，用户可读时间一律本地时区） */
export function fmtHMS(ts: number): string {
  const d = new Date(ts);
  if (!Number.isFinite(d.getTime())) return '时间不可读';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** 写入回执（create / graft / keep / filtered）：字段全部来自内核本次返回，回执只读 */
export function WriteReceiptCard({ receipt }: { receipt: WriteReceipt }) {
  const filtered = receipt.dedup_action === 'filtered';
  return (
    <section className={`card receipt ${receipt.dedup_action}`} data-testid="receipt" aria-live="polite">
      <div className="card-hd">
        <h2>回执</h2>
        <div className="right">
          <span className={`badge ${ACTION_BADGE[receipt.dedup_action]}`}>{filtered ? '未入库' : ACTION_LABEL[receipt.dedup_action]}</span>
          <span className="mini">{fmtClock(receipt.created_at)} · 只读</span>
        </div>
      </div>
      <div className="card-bd">
        <div className="receipt-line" data-testid="receipt-action">
          <b>{filtered ? '本次写入未入库' : `已${ACTION_LABEL[receipt.dedup_action]}`}</b>
          <span className="mini">{filtered ? '质量门挡下，未签发编号' : '内核已落定 · 只读'}</span>
        </div>
        <div className="receipt-fields">
          <div className="f">
            <span>记忆编号</span>
            <b className="mono" data-testid="receipt-id">{receipt.memory_id || '未入库 · 质量门拦截'}</b>
          </div>
          <div className="f">
            <span>去重结果</span>
            <b>{ACTION_LABEL[receipt.dedup_action]}</b>
          </div>
          <div className="f">
            <span>精炼</span>
            <b>{receipt.refined_by === 'stub' ? '未精炼（未接入 LLM）' : receipt.refined_by === 'llm' ? '已完成' : '部分完成'}</b>
          </div>
          <div className="f">
            <span>写入时间</span>
            <b>{fmtClock(receipt.created_at)}</b>
          </div>
        </div>
        <p className="note mt8">
          请求号 <span className="mono" data-testid="receipt-request-id">{receipt.request_id || '账本无链路'}</span>
          {' '}· 字段来自内核 · 只读 · 不可重放。
        </p>
      </div>
    </section>
  );
}

/** 被内核拒绝：不生成成功回执，只展示原因 + 内核本次 request_id（未签发就如实写「未签发」） */
export function WriteRefusalCard({ refusal, source }: { refusal: WriteRefusal; source: SourceKind }) {
  return (
    <section className="card" data-testid="receipt-rejected">
      <div className="card-hd">
        <h2>回执</h2>
        <div className="right">
          <span className={`badge ${refusal.l0_locked ? 'warn' : 'bad'}`}>{refusal.l0_locked ? '未落库' : '未落库'}</span>
          <span className="mini">{refusal.request_id ? '已签发请求号' : '未签发编号'}</span>
        </div>
      </div>
      <div className="card-bd">
        <div className="receipt-line" data-testid="receipt-action">
          <b>{refusal.l0_locked ? '写入被 L0 锁定挡下' : '写入被拒'}</b>
          <span className="mini">{refusal.l0_locked ? '解锁后自动重放这条' : '未落库 · 不乐观成功'}</span>
        </div>
        {!refusal.l0_locked && (
          <p className="note mt8" data-testid="receipt-rejected-reason">原因：{refusal.reason}</p>
        )}
        <p className="note mt8">
          被挡请求 <span className="mono" data-testid="receipt-request-id">{refusal.request_id ?? '未签发'}</span>
          {' '}· {fmtHMS(new Date(refusal.created_at).getTime())} · {SOURCE_LABEL[source]} · 记忆编号未签发
        </p>
        <p className="note mt8">
          {refusal.l0_locked
            ? '被挡正文未落库；解锁后自动重放并生成回执。'
            : '被拒请求不留可重放回执；修正后重提。'}
        </p>
      </div>
    </section>
  );
}

type RecentFilter = 'all' | 'create' | 'graft' | 'keep';

const RECENT_FILTERS: Array<{ id: RecentFilter; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'create', label: '新建' },
  { id: 'graft', label: '嫁接' },
  { id: 'keep', label: '保留' },
];

function recentKind(row: WriteReceiptHistoryRow): RecentFilter {
  if (row.dedup === 'new' || row.dedup === 'create') return 'create';
  if (row.dedup === 'grafted' || row.dedup === 'graft') return 'graft';
  return 'keep';
}

function contentText(content: string | null, source: string): string {
  if (!content) return `未记录内容 · ${source}`;
  return content.length > 56 ? `${content.slice(0, 56)}…` : content;
}

/** 最近写入通栏：只统计真实落库行（create/graft/keep），质量门拦截不计入 */
export function WriteRecentWritesCard({
  rows, phase, error, onRefresh, onCompose,
}: {
  rows: WriteReceiptHistoryRow[];
  phase: 'loading' | 'ready' | 'error';
  error?: string;
  onRefresh?: () => void;
  onCompose?: () => void;
}) {
  const [filter, setFilter] = useState<RecentFilter>('all');
  const shown = useMemo(() => (filter === 'all' ? rows : rows.filter((r) => recentKind(r) === filter)), [filter, rows]);

  return (
    <section className="card">
      <div className="card-hd">
        <h2>最近写入</h2>
        <span className="badge">最近 {rows.length} 条</span>
        <div className="right">
          <div className="seg" role="group" aria-label="写入动作筛选">
            {RECENT_FILTERS.map((f) => (
              <button
                key={f.id}
                type="button"
                className={filter === f.id ? 'on' : ''}
                aria-pressed={filter === f.id}
                onClick={() => setFilter(f.id)}
              >
                {f.label}
              </button>
            ))}
          </div>
          {onRefresh && <button type="button" className="btn xs ghost" onClick={onRefresh}>刷新</button>}
        </div>
      </div>
      {phase === 'loading' ? (
        <div className="empty" data-testid="recent-writes-loading">正在读取写入行…</div>
      ) : phase === 'error' ? (
        <div className="empty" data-testid="recent-writes-error">
          <div className="ec">!</div><b>写入行没读到</b><span>原因：{error}</span>
        </div>
      ) : rows.length === 0 ? (
        <div className="empty" data-testid="recent-writes-empty">
          <div className="ec">0</div>
          <b>账本暂无写入</b>
          <span>只计真实落库行；质量门拦截不是写入，不计入。</span>
          {onCompose && <button className="btn sm mt8" type="button" onClick={onCompose}>去写一条</button>}
        </div>
      ) : shown.length === 0 ? (
        <div className="empty" data-testid="recent-writes-filter-empty">
          <div className="ec">0</div><b>当前筛选没有记录</b><span>切回「全部」查看。</span>
        </div>
      ) : (
        <div className="table-wrap">
          <table className="table wr-recent-table" data-testid="recent-writes">
            <thead>
              <tr>
                <th style={{ width: 74 }}>时间</th>
                <th style={{ width: 160 }}>记忆编号</th>
                <th style={{ width: 104 }}>动作</th>
                <th style={{ width: 52 }}>层</th>
                <th style={{ width: 96 }}>客户端</th>
                <th>内容摘要</th>
                <th style={{ width: 68 }} className="act">操作</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.request_id} data-kind={recentKind(r)}>
                  <td className="num">{fmtHMS(r.ts)}</td>
                  <td className="num trunc" title={r.memory_id ?? '未写入'}>{r.memory_id ?? '未写入'}</td>
                  <td><span className={`badge ${recentKind(r) === 'create' ? 'ok' : recentKind(r) === 'graft' ? 'info' : 'warn'}`}>{r.result}</span></td>
                  <td className="num">{r.layers}</td>
                  <td className="trunc" title={clientTitle(r.client, r.source_agent)} data-testid={`recent-client-${r.request_id}`}>{clientName(r.client, r.source_agent)}</td>
                  <td className="trunc" title={r.content ?? `来源：${r.source}`}>{contentText(r.content, r.source)}</td>
                  <td className="act">
                    <button
                      type="button"
                      className="btn xs ghost"
                      onClick={() => { if (r.memory_id) window.location.href = `/memory.html?memory_id=${encodeURIComponent(r.memory_id)}`; }}
                      disabled={!r.memory_id}
                    >
                      查看
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="card-ft">
        <span>只计真实落库行</span>
        <span className="right">显示 {shown.length} / {rows.length} 条</span>
      </div>
    </section>
  );
}