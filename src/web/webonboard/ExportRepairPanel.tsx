// 「导出与修复」真实性核对 + 修复建议（2026-12-26 用户要求）。
// 不再沿用设计稿静态文案：核对行与三条建议全部来自主进程真实审计（webchatAudit:run / webchatRepair:op）。
//   · 缺时间 → 扩展重新导出，保留原始时间（真调用 reexport，把原导出时间随 runtime.json 下发）
//   · 缺角色 → 检查站点选择器（真跳到自定义站点的角色选择器配置）
//   · ID 冲突 → 不合并，转为人工确认（逐条列待确认冲突，人工二选一）
// UI 铁律：整页人话、不渲染原始 JSON / payload / 正文。
import { useCallback, useEffect, useState } from 'react';
import { hostCall } from '../../desktop/hostBridge.ts';
import { deriveRepairChecks, type RepairAdvice } from '../../core/memagent/webchatRepair.ts';
import type { WebchatAutoSummary } from './WebchatAutoCard.tsx';

interface RepairSignals {
  snapshots: number;
  missingTime: number;
  roleMismatch: number;
  selectorDiagnostics: number;
  pendingConflicts: number;
}

interface PublicConflict {
  id: string;
  site: string;
  conversationId: string;
  status: 'pending' | 'keep_existing' | 'use_incoming';
  at: number;
  resolvedAt?: number;
}

interface AuditSummaryLike {
  sessions: number;
  sessionsWithSnapshot: number;
  accuracy: number | null;
  missing: number;
  extra: number;
  truncated: number;
  rewritten: number;
  roleMismatch: number;
}

const EMPTY_AUDIT: AuditSummaryLike = {
  sessions: 0, sessionsWithSnapshot: 0, accuracy: null,
  missing: 0, extra: 0, truncated: 0, rewritten: 0, roleMismatch: 0,
};
const EMPTY_SIGNALS: RepairSignals = {
  snapshots: 0, missingTime: 0, roleMismatch: 0, selectorDiagnostics: 0, pendingConflicts: 0,
};

/** 北京时间展示（与项目其余日期口径一致） */
function fmtTime(ts: number | null): string {
  if (!ts) return '还没有采过';
  const d = new Date(ts + 8 * 60 * 60_000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

export function ExportRepairPanel(props: {
  active: boolean;
  summary: WebchatAutoSummary | null;
  onCheckSelectors: () => void;
}) {
  const [signals, setSignals] = useState<RepairSignals>(EMPTY_SIGNALS);
  const [advice, setAdvice] = useState<RepairAdvice[]>([]);
  const [conflicts, setConflicts] = useState<PublicConflict[]>([]);
  const [audit, setAudit] = useState<AuditSummaryLike>(EMPTY_AUDIT);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [showConflicts, setShowConflicts] = useState(false);

  const loadStatus = useCallback(async () => {
    try {
      const res = await hostCall<{
        ok: boolean; signals?: RepairSignals; advice?: RepairAdvice[];
        conflicts?: PublicConflict[]; error?: string;
      }>('webchatRepair:op', ['status']);
      if (!res?.ok) { setErr(res?.error ?? '读取核对结果失败'); return; }
      setSignals(res.signals ?? EMPTY_SIGNALS);
      setAdvice(res.advice ?? []);
      setConflicts(res.conflicts ?? []);
      setLoaded(true);
    } catch (e) {
      setErr(String((e as Error)?.message ?? e));
    }
  }, []);

  const runAudit = useCallback(async () => {
    setBusy(true); setErr(null); setNote(null);
    try {
      const r = await hostCall<{
        ok: boolean; summary?: AuditSummaryLike; signals?: RepairSignals;
        advice?: RepairAdvice[]; conflicts?: PublicConflict[]; error?: string;
      }>('webchatAudit:run', []);
      if (!r?.ok) { setErr(r?.error ?? '核对失败'); return; }
      setAudit(r.summary ?? EMPTY_AUDIT);
      if (r.signals && r.advice && r.conflicts) {
        setSignals(r.signals); setAdvice(r.advice); setConflicts(r.conflicts);
        setLoaded(true);
      } else {
        await loadStatus();
      }
      setNote('已按真实导出快照重新核对');
    } catch (e) {
      setErr(String((e as Error)?.message ?? e));
    } finally {
      setBusy(false);
    }
  }, [loadStatus]);

  useEffect(() => {
    if (!props.active || loaded) return;
    void runAudit();
  }, [props.active, loaded, runAudit]);

  const reexport = useCallback(async () => {
    setBusy(true); setErr(null); setNote(null);
    try {
      const r = await hostCall<{ ok: boolean; preservedTimes?: number; error?: string }>('webchatRepair:op', ['reexport']);
      if (!r?.ok) { setErr(r?.error ?? '通知扩展重新导出失败'); return; }
      setNote(`已通知扩展重新导出，保留 ${r.preservedTimes ?? 0} 份原始时间`);
    } catch (e) {
      setErr(String((e as Error)?.message ?? e));
    } finally {
      setBusy(false);
    }
  }, []);

  const resolve = useCallback(async (id: string, decision: 'keep_existing' | 'use_incoming') => {
    setBusy(true); setErr(null); setNote(null);
    try {
      const r = await hostCall<{ ok: boolean; error?: string }>('webchatRepair:op', ['resolve', { id, decision }]);
      if (!r?.ok) { setErr(r?.error ?? '人工确认失败'); return; }
      setNote(decision === 'keep_existing' ? '已保留原文件，未合并' : '已采用新导出覆盖原文件，未合并两段正文');
      await loadStatus();
    } catch (e) {
      setErr(String((e as Error)?.message ?? e));
    } finally {
      setBusy(false);
    }
  }, [loadStatus]);

  const s = props.summary;
  const live = s?.available === true;
  const rows = deriveRepairChecks({
    dirOk: Boolean(s?.dir && !s?.dirError),
    dir: s?.dir ?? null,
    lastAt: s?.lastAt ?? null,
    live,
    skipped: s?.skipped ?? 0,
    sites: s?.sites ?? 0,
    auditSummary: audit,
    signals,
    advice,
  });
  const passed = rows.filter((r) => r.status === 'ok').length;
  const pending = conflicts.filter((c) => c.status === 'pending');

  return (
    <div className="wa-grid" data-testid="webonboard-repair-panel">
      <div className="stack">
        <section className="card" data-testid="webonboard-checks">
          <div className="card-hd">
            <h2>完整性核对</h2>
            <span className="badge">已取数 {passed} / {rows.length}</span>
            <span className="right">
              <button className="btn xs" type="button" data-testid="webonboard-audit-recheck" disabled={busy} onClick={() => void runAudit()}>
                {busy ? '核对中…' : '重新核对'}
              </button>
            </span>
          </div>
          <div className="card-bd">
            {rows.map((r) => (
              <div className="diag-row" key={r.label}>
                <span className={`badge ${r.status}`}>{r.status === 'ok' ? '通过' : r.status === 'warn' ? '待处理' : '未取数'}</span>
                <span>{r.label}</span>
                <b>{r.label === '有最近导入回执' && s?.lastAt ? fmtTime(s.lastAt) : r.value}</b>
              </div>
            ))}
            <div className="note" style={{ marginTop: 7 }}>
              未取数的项不冒充通过；核对口径来自真实导出快照与冲突账本。
            </div>
          </div>
        </section>
        <section className="card" data-testid="webonboard-accept">
          <div className="card-hd"><h2>验收</h2><span className="right mini">写入后可在层级页查看来源</span></div>
          <div className="card-bd">
            <div className="row">
              <button className="btn sm primary" type="button" onClick={() => clickIn('webchat-trigger-now')}>写入并验收</button>
              <a className="btn sm" href="../layered.html">去层级页查看</a>
              <span className="mini">写入前仍可取消</span>
            </div>
          </div>
        </section>
      </div>
      <aside className="rail">
        <section className="card">
          <div className="card-hd"><h2>导出目录</h2><span className={`badge ${s?.dir && !s?.dirError ? 'ok' : 'warn'}`}>{s?.dir && !s?.dirError ? '可写' : '未确认'}</span></div>
          <div className="card-bd">
            <div className="endpoint"><span>{s?.dir ?? '未读取'}</span></div>
            <dl className="kv" style={{ marginTop: 7 }}>
              <dt>待处理</dt><dd>未取数（导出卡回执）</dd>
              <dt>最近写入</dt><dd>{s?.lastAt ? fmtTime(s.lastAt) : '还没有采过'}</dd>
              <dt>本轮新导出</dt><dd>{live ? `${s?.exported ?? 0} 个会话文件（非入库数）` : '未取数'}</dd>
            </dl>
            <div className="row" style={{ marginTop: 8 }}>
              <button className="btn sm" type="button" data-testid="webonboard-open-dir" disabled={!s?.available || !s?.dir} onClick={() => clickIn('wa-export-dir-open')}>打开导出目录</button>
            </div>
          </div>
        </section>
        <section className="card" data-testid="webonboard-repair-advice">
          <div className="card-hd">
            <h2>修复建议</h2>
            <span className={`badge ${advice.length > 0 ? 'warn' : loaded ? 'ok' : ''}`}>
              {loaded ? (advice.length > 0 ? `${advice.length} 项待处理` : '无异常') : '未取数'}
            </span>
          </div>
          <div className="card-bd">
            {!loaded && <div className="dim">正在读取真实核对结果…</div>}
            {loaded && advice.length === 0 && (
              <div className="dim" data-testid="webonboard-repair-clean">
                {signals.snapshots > 0 || signals.pendingConflicts > 0
                  ? `已核对 ${signals.snapshots} 份，未发现缺时间、缺角色或 ID 冲突`
                  : '尚未读到原对话快照与冲突账，不生成建议'}
              </div>
            )}
            {advice.map((a) => (
              <div className="repair-item" key={a.kind} data-testid={`webonboard-repair-${a.kind}`} style={{ marginBottom: 10 }}>
                <dl className="kv">
                  <dt>{a.title}</dt><dd>{a.advice}（{a.count}）</dd>
                </dl>
                {a.action === 'reexport' && (
                  <button className="btn xs" type="button" data-testid="webonboard-repair-reexport-btn" disabled={busy} onClick={() => void reexport()}>
                    重新导出（保留原始时间）
                  </button>
                )}
                {a.action === 'check_selectors' && (
                  <button className="btn xs" type="button" data-testid="webonboard-repair-selectors-btn" onClick={props.onCheckSelectors}>
                    检查站点选择器
                  </button>
                )}
                {a.action === 'manual_confirm' && (
                  <button className="btn xs" type="button" data-testid="webonboard-repair-conflicts-btn" onClick={() => setShowConflicts((v) => !v)}>
                    {showConflicts ? '收起冲突清单' : `人工确认（${pending.length} 条）`}
                  </button>
                )}
              </div>
            ))}
            {showConflicts && pending.length > 0 && (
              <div data-testid="webonboard-conflict-list" style={{ marginTop: 6 }}>
                {pending.map((c) => (
                  <div key={c.id} data-testid={`webonboard-conflict-${c.id}`} style={{ marginBottom: 8 }}>
                    <div className="dim">{c.site} · 会话 {c.conversationId} · 正文不同，未合并</div>
                    <div className="row" style={{ marginTop: 4 }}>
                      <button className="btn xs" type="button" disabled={busy} onClick={() => void resolve(c.id, 'keep_existing')}>保留原文件</button>
                      <button className="btn xs" type="button" disabled={busy} onClick={() => void resolve(c.id, 'use_incoming')}>采用新导出</button>
                    </div>
                  </div>
                ))}
              </div>
            )}
            {note && <div className="note" data-testid="webonboard-repair-note" style={{ marginTop: 6 }}>{note}</div>}
            {err && <div className="dim" data-testid="webonboard-repair-err" style={{ marginTop: 6 }}>{err}</div>}
          </div>
        </section>
      </aside>
    </div>
  );
}

function clickIn(testid: string) {
  document.querySelector<HTMLButtonElement>(`[data-testid="${testid}"]`)?.click();
}
