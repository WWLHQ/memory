// 回执收件箱侧栏（ECHO-LOOP v2 · E6，specs/tasks/ECHO-LOOP-V2.md §4.7）：
// 与 Agent 无关的系统级只读侧栏——所有 Agent 打同一个 8204，这里统一看回执与自动动作。
// 只读：数字全部来自真实审计（buildReceiptInbox 纯函数），不重算、不落 L0、不碰正文；
// 唯一写操作是「撤销」T0/T1 未过期动作（服务端仍做管理员校验与 version+1 恢复）。
// 崩溃/读取失败只影响本面板，不影响召回、回显与写入（fail-open for read-only UI）。
import { useEffect, useRef, useState } from 'react';
import { getKernelStorage } from '../kernel.ts';
import { buildReceiptInbox, type ReceiptInboxModel } from '../../core/memagent/echoInbox.ts';
import { undoLifecycleAction } from '../lifecycle/lifecycleOpApi.ts';
import { uiLog } from '../shared/actionLog.ts';
import './echoInboxPanel.css';

/** 北京时间 HH:mm（UTC+08:00，跨项目约定：时间一律按北京时，不随本机时区漂移） */
function hhmm(ts: number): string {
  const d = new Date(ts + 8 * 3600_000);
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
}

function percent(v: number | null): string {
  return v === null ? '不可核算' : `${v}%`;
}

const STATE_LABEL: Record<string, string> = {
  ok: '可信', verify: '待核', conflict: '冲突', empty: '未命中', degraded: '降级', stale: '可能过时',
};

/** 触发侧栏重读的审计动作（与主进程广播白名单同源；其它动作忽略） */
const LIVE_ACTIONS = new Set([
  'recall', 'echo_receipt', 'coverage_gap', 'echo_state', 'echo_action',
  'auto_feedback_decision', 'reflection_feedback', 'echo_profile_card', 'sleep_cycle',
]);

export function EchoInboxPanel({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [phase, setPhase] = useState<'idle' | 'loading' | 'ok' | 'error'>('idle');
  const [model, setModel] = useState<ReceiptInboxModel | null>(null);
  const [error, setError] = useState('');
  const [busyUndo, setBusyUndo] = useState('');
  const [live, setLive] = useState(false);
  const reloadRef = useRef<() => void>(() => {});
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  reloadRef.current = () => { void load(); };

  async function load() {
    setPhase('loading');
    setError('');
    try {
      const storage = getKernelStorage();
      const audits = await storage.queryAudit({});
      setModel(buildReceiptInbox(audits, Date.now()));
      setPhase('ok');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setPhase('error');
    }
  }

  useEffect(() => {
    if (open && phase === 'idle') void load();
  }, [open, phase]);

  // E6 收尾：主进程审计广播 → 去抖重读（无广播时保持手动刷新；浏览器直开自动降级）
  useEffect(() => {
    if (!open) return;
    const api = (window as unknown as {
      api?: { echo?: { onAuditTick?: (cb: (e: { action: string; ts: number }) => void) => () => void } };
    }).api;
    const off = api?.echo?.onAuditTick?.((e) => {
      if (!LIVE_ACTIONS.has(e.action)) return;
      setLive(true);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        reloadRef.current();
      }, 600);
    });
    return () => {
      off?.();
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = null;
    };
  }, [open]);

  if (!open) return null;

  const grouped = new Map<string, ReceiptInboxModel['rows']>();
  for (const r of model?.rows ?? []) {
    const list = grouped.get(r.client) ?? [];
    list.push(r);
    grouped.set(r.client, list);
  }

  return (
    <aside className="ei-panel" aria-label="回执收件箱" data-testid="echo-inbox">
      <div className="ei-head">
        <b>回执收件箱</b>
        <span className="ei-sub">系统级只读 · 与 Agent 无关</span>
        <span className={`ei-live${live ? ' on' : ''}`} data-testid="echo-inbox-live">
          {live ? '实时' : '手动'}
        </span>
        <span className="ei-spacer" />
        <button type="button" className="ei-icon" title="重新读取" data-testid="echo-inbox-refresh" onClick={() => void load()}>↻</button>
        <button type="button" className="ei-icon" title="关闭" data-testid="echo-inbox-close" onClick={onClose}>×</button>
      </div>

      {phase === 'loading' && <div className="ei-note">读取账本中…</div>}
      {phase === 'error' && (
        <div className="ei-note ei-err" data-testid="echo-inbox-error">
          账本读不到（不是空的）：{error}。召回与回显不受影响。
        </div>
      )}

      {phase === 'ok' && model && (
        <>
          <div className="ei-kpis">
            <div className="ei-kpi" data-testid="ei-coverage">
              <span>近 24h 回执覆盖率</span><b>{percent(model.coverage.percent)}</b>
              <em>{model.coverage.with_receipt}/{model.coverage.recalls} 次召回</em>
            </div>
            <div className="ei-kpi" data-testid="ei-zero-click">
              <span>零点击标签</span><b>{percent(model.zero_click.percent)}</b>
              <em>自动 {model.zero_click.auto} · 人工 {model.zero_click.explicit}</em>
            </div>
            <div className="ei-kpi" data-testid="ei-pending-undo">
              <span>待撤销动作</span><b>{model.pending_undo}</b>
              <em>仅 T0/T1 且未过期</em>
            </div>
            <div className="ei-kpi" data-testid="ei-auto-success">
              <span>自动动作成功率</span><b>{percent(model.auto_success.percent)}</b>
              <em>生效 {model.auto_success.applied} · 回滚 {model.auto_success.rolled_back}</em>
            </div>
          </div>

          <div className="ei-sec-title">回执流（近 24h，按 Agent 分组）</div>
          {model.rows.length === 0 && <div className="ei-note">近 24h 没有召回：覆盖率不可核算（不是 0 次成功）。</div>}
          {model.rows.length > 0 && model.coverage.with_receipt === 0 && (
            <div className="ei-note" data-testid="ei-zero-receipt-hint">
              全部召回均未回执：覆盖率 0% 是真实缺口，不是统计故障。需在使用端安装回执上报钩子（auto_feedback）并让它读到含 [n] 引用的转录；侧栏只读，不代替回执。
            </div>
          )}
          {[...grouped.entries()].map(([client, rows]) => (
            <section className="ei-group" key={client} data-testid={`ei-group-${client}`}>
              <div className="ei-group-hd"><span className="ei-agent">{client === 'unknown' ? '未识别 Agent' : client}</span><span className="ei-count">{rows.length} 次</span></div>
              {rows.map((r) => (
                <div className="ei-row" key={`${r.recall_id}-${r.ts}`}>
                  <div className="ei-row-top">
                    <span className="ei-time">{hhmm(r.ts)}</span>
                    <span className={`ei-channel${r.receipt_kinds.length ? ' ok' : ' gap'}`}>{r.channel}</span>
                    {r.state && <span className="ei-state">{STATE_LABEL[r.state] ?? r.state}</span>}
                  </div>
                  <div className="ei-row-body">{r.summary}</div>
                  <div className="ei-row-foot">{r.project_id || '未记录项目'} · {r.recall_id.slice(-10)}</div>
                </div>
              ))}
            </section>
          ))}

          <div className="ei-sec-title">自动动作（近 30 天）</div>
          {model.actions.length === 0 && <div className="ei-note">近 30 天没有自动动作或冲突候选。</div>}
          {model.actions.map((a) => (
            <div className="ei-action" key={`${a.proposal_id}-${a.ts}-${a.status}`} data-testid={`ei-action-${a.proposal_id}`}>
              <div className="ei-row-top">
                <span className="ei-time">{hhmm(a.ts)}</span>
                <span className={`ei-tier t-${a.tier}`}>{a.tier}</span>
                <span className="ei-action-name">{a.action || '未记录'}</span>
                <span className="ei-status">{a.status}</span>
                {a.can_undo && (
                  <button
                    type="button"
                    className="ei-undo"
                    disabled={busyUndo === a.proposal_id}
                    data-testid={`ei-undo-${a.proposal_id}`}
                    onClick={async () => {
                      setBusyUndo(a.proposal_id);
                      try {
                        const r = await undoLifecycleAction(a.proposal_id);
                        uiLog('ui', 'echo-inbox:undo', { proposal_id: a.proposal_id, status: r.status });
                        await load();
                      } catch (e) {
                        setError(e instanceof Error ? e.message : String(e));
                      } finally {
                        setBusyUndo('');
                      }
                    }}
                  >{busyUndo === a.proposal_id ? '撤销中…' : '撤销'}</button>
                )}
              </div>
              <div className="ei-row-foot">{a.mem_id || '未记录记忆'} · {a.project_id || '未记录项目'}</div>
            </div>
          ))}
          <div className="ei-foot">数字与对话内回显同源（recall / echo_receipt / echo_action 审计）；侧栏不复制回答正文。「省 Xt」是语料与注入差值的估算上限，非实际节省。</div>
        </>
      )}
    </aside>
  );
}
