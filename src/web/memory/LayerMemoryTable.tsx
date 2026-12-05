// 层级页“单层单表”（设计稿 2026-12-04）：记忆 / 层内容 / 类型 / 重要度 / 标记 / 状态 / 更新。
// 只渲染调用方已过滤、已分页的当前层数据；列宽由 p7Layer.css 的 .layer-tbl 统一约束。
import type { MemoryRecord } from './types.ts';
import type { LayerId } from './MemoryLayeredPage.tsx';
import { fmtLayerGen } from '../shared/layerTime.ts';
import { sourceLabel, statusLabel, typeLabel } from './layerLabels.ts';

const COLS = ['记忆', '层内容', '类型', '重要度', '标记', '状态', '更新'] as const;

function shortTime(iso: string | null): string {
  if (!iso) return '未记录';
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '未记录';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function shortId(id: string): string {
  return id.startsWith('mem_') ? id.slice(4) : id;
}

function Imp({ v }: { v: number | null }) {
  if (v === null) return <span className="mini">未记录</span>;
  const n = Math.max(0, Math.min(1, v));
  return (
    <span className="imp">
      <span className="impbar"><i style={{ width: `${Math.round(n * 100)}%` }} /></span>
      <span className="n">{n.toFixed(2)}</span>
    </span>
  );
}

export function LayerMemoryTable({
  layerId,
  memories,
  layerContent,
  selectedId,
  onSelect,
  emptyText = '该层暂无内容',
}: {
  layerId: LayerId;
  memories: MemoryRecord[];
  /** layerContent[layerId][memId] = 该层内容字符串 | null */
  layerContent: Record<string, string | null>;
  selectedId?: string | null;
  onSelect?: (memId: string, layer: LayerId) => void;
  emptyText?: string;
}) {
  return (
    <table className="layer-table layer-tbl" data-testid={`${layerId}-table`}>
      <thead>
        <tr>{COLS.map((label, i) => <th key={label} className={i === 6 ? 'num' : undefined}>{label}</th>)}</tr>
      </thead>
      <tbody>
        {memories.length === 0 ? (
          <tr className="empty-row"><td colSpan={COLS.length} data-testid={`${layerId}-empty`}>{emptyText}</td></tr>
        ) : memories.map((m) => {
          const content = layerContent[m.id] ?? '';
          const derived = layerId !== 'L0' && m.layer !== layerId;
          const selected = selectedId === m.id;
          return (
            <tr
              key={`${m.id}-${layerId}`}
              className={`row${selected ? ' sel' : ''}`}
              data-testid={`lrow-${m.id}`}
              data-layer={layerId}
              tabIndex={0}
              onClick={() => onSelect?.(m.id, layerId)}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') onSelect?.(m.id, layerId); }}
            >
              <td>
                <div className="mem-cell">
                  <div className="mid">{shortId(m.id)}{m.version ? <span className="ver">v{m.version}</span> : null}</div>
                  <div className="from">{sourceLabel(m.source_agent)}</div>
                </div>
              </td>
              <td>
                <span className="ct" title={content || '该层暂无内容'}>
                  {content ? content.slice(0, 90) + (content.length > 90 ? '…' : '') : <span className="empty">该层暂无内容</span>}
                </span>
              </td>
              <td><span className="badge plain">{typeLabel(m.type)}</span></td>
              <td><Imp v={m.importance} /></td>
              <td>
                {m.locked ? <span className="mk lock">锁定</span> : derived ? <span className="mk derived">派生</span> : <span className="mini">自身</span>}
              </td>
              <td><span className={`st ${m.status}`}>{statusLabel(m.status)}</span></td>
              <td
                className="num"
                title={`创建 ${shortTime(m.created_at)} · 层生成 ${fmtLayerGen(m.layers_generated_at)}`}
                data-testid={`layer-gen-at-${m.id}`}
              >
                {shortTime(m.updated_at)}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
