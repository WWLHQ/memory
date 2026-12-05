// P6-T3 告警时间线（设计稿 12.2：时间 / 级别 / 消息 / 来源 / 处置 / 审计）
// 账本历史与当前指标阈值告警都显示；实时项带「当前」标记，绝不冒充历史审计。
import type { AlertItem } from './types.ts';
import { levelBadge } from './logic.ts';

interface Props {
  alerts: AlertItem[];
  windowLabel?: string;
  /** 实时阈值告警的站内去向（查看后台任务 / 安全 / 冲突） */
  onOpen?: (a: AlertItem) => void;
  /** 页面已有卡片头时关闭组件内标题，避免重复 */
  showHead?: boolean;
}

function auditHref(rid: string): string {
  return `/audit.html?request_id=${encodeURIComponent(rid)}`;
}
function memoryHref(mid: string): string {
  return `/memory.html?mem_id=${encodeURIComponent(mid)}`;
}
function clock(ts: string): string {
  const t = Date.parse(ts);
  if (Number.isNaN(t)) return ts;
  return new Date(t).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
}

export function AlertTimeline({ alerts, windowLabel = '近 24 小时', onOpen, showHead = true }: Props) {
  if (alerts.length === 0) {
    return <div className="af-panel" data-testid="alert-empty"><div className="af-empty">当前筛选无告警</div></div>;
  }
  return (
    <div data-testid="alert-timeline">
      {showHead && (
        <div className="af-ph">
          <h3>告警时间线</h3>
          <span className="hint">告警审计 · {windowLabel} · {alerts.length} 条</span>
        </div>
      )}
      <div>
        {alerts.map((a, i) => (
          <div key={`${a.ts}-${i}`} className="alert-row" data-testid={`alert-${i}`} data-level={a.level}>
            <span className="tm">{clock(a.ts)}</span>
            <span className={`badge ${a.level === 'crit' ? 'bad' : 'warn'}`}>{levelBadge(a.level)}</span>
            <div className="msg">
              <b>{a.message}</b>
              <span>
                {a.live ? '当前指标' : (a.source ?? '告警审计')}
                {a.detail ? ` · ${a.detail}` : ''}
                {!a.live && a.agent && a.agent !== 'all' ? ` · ${a.agent}` : ''}
              </span>
            </div>
            <div className="act">
              {a.live && onOpen ? (
                <button type="button" className="btn xs ghost" data-testid={`alert-go-${i}`} onClick={() => onOpen(a)}>
                  {a.target === 'tasks' || a.target === 'dispute' ? '处理' : '查看'}
                </button>
              ) : null}
              {a.request_id && (
                <a className="btn xs ghost" href={auditHref(a.request_id)} data-testid={`alert-req-${i}`}>审计</a>
              )}
              {a.memory_id && (
                <a className="btn xs ghost" href={memoryHref(a.memory_id)} data-testid={`alert-mem-${i}`}>记忆</a>
              )}
              {!a.live && !a.request_id && !a.memory_id ? <span className="mini">无关联对象</span> : null}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
