// 同步中枢页（批次42-C / 批次64）：真实 push/pull 回执 + 中枢对账 + 9.7 人工裁决 + 通道/L0。
// 数据真相 = 内核引擎 + 主进程 PgSyncHub。错误/未知一律「未取数 / 未完成」，绝不用 0 冒充。
// 批次64：按设计稿恢复三页签与 sync-grid 双栏；除「两边都留」外不新增后端权限面。
import { useCallback, useEffect, useState } from 'react';
import { useHostTheme } from '../shared/hostTheme.ts';
import {
  hubOverview, listResolvedConflicts, listSyncConflicts, rebuildMirror, resolveConflict,
  runReconcile, runSync, syncChannels,
  type HubOverviewView, type ResolvedListView, type SyncChannelsView, type SyncRunView,
} from './coreSyncPage.ts';
import type { ResolveWinner, SyncConflict } from '../../core/memagent/sync.ts';
import '../shared/connPage.css';

const fmtNum = (v: number | null | undefined): string => (v === null || v === undefined ? '未取数' : String(v));
const fmtTime = (ts: number | null | undefined): string => {
  if (!ts) return '未取数';
  const d = new Date(ts);
  const now = new Date();
  const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  return d.toLocaleString('zh-CN', sameDay
    ? { hour: '2-digit', minute: '2-digit', hour12: false }
    : { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
};
const fmtDuration = (ms: number | null | undefined): string => {
  if (ms === null || ms === undefined) return '未记录';
  return ms < 1000 ? `${Math.round(ms)} 毫秒` : `${(ms / 1000).toFixed(1)} 秒`;
};
const fmtVersion = (v: string | null | undefined): string => {
  if (!v) return '未取数';
  return v.length > 34 ? `${v.slice(0, 34)}…` : v;
};
function errText(e: unknown): string {
  const o = e as { code?: string; message?: string };
  const msg = String(o?.message ?? e).replace(/^\[[A-Z0-9_]+\]\s*/, '');
  return `${o?.code ? `[${o.code}] ` : ''}${msg}`;
}

const CH_STATUS: Record<string, { text: string; cls: string }> = {
  ok: { text: '正常', cls: 'ok' },
  warn: { text: '待处理', cls: 'warn' },
  fail: { text: '失败', cls: 'bad' },
  idle: { text: '未运行', cls: '' },
  info: { text: '规则', cls: 'acc' },
};
const WINNER_LABEL: Record<string, string> = { local: '保留本端', remote: '保留镜像', both: '两边都留' };
const CONFIRM_TEXT: Record<ResolveWinner, string> = {
  local: '确认保留本端？镜像值记为败者，不删除。',
  remote: '确认保留镜像？本端值记为败者，不删除。',
  both: '确认两边都留？生成两条带来源的新记忆，原记录转墓碑。',
};

export function SyncPage() {
  useHostTheme();
  const [tab, setTab] = useState(0);
  const [run, setRun] = useState<SyncRunView | null>(null);
  const [overview, setOverview] = useState<HubOverviewView | null>(null);
  const [conflicts, setConflicts] = useState<SyncConflict[] | null>(null);
  const [conflictErr, setConflictErr] = useState('');
  const [resolved, setResolved] = useState<ResolvedListView | null>(null);
  const [channels, setChannels] = useState<SyncChannelsView | null>(null);
  const [busy, setBusy] = useState(false);
  const [reconciling, setReconciling] = useState(false);
  const [rebuilding, setRebuilding] = useState(false);
  const [rebuildOpen, setRebuildOpen] = useState(false);
  const [confirm, setConfirm] = useState<{ id: string; winner: ResolveWinner } | null>(null);
  const [resolving, setResolving] = useState<string | null>(null);
  const [toast, setToast] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const refreshAll = useCallback(async () => {
    const ov = await hubOverview().catch((e) => ({
      ok: false, mirror_rows: null, mirror_live: null, mirror_tombstones: null,
      losers: null, integrity_issues: null, local_memories: null, local_tombstones: null,
      local_pending: null, local_audits: null, team_id: '-', error: errText(e),
    }) satisfies HubOverviewView);
    let cf: SyncConflict[] | null = null;
    let cErr = '';
    try {
      cf = await listSyncConflicts();
    } catch (e) {
      cErr = errText(e);
    }
    const rs = await listResolvedConflicts().catch((e) => ({ ok: false, items: [], error: errText(e) }));
    const ch = await syncChannels().catch((e) => {
      setToast({ kind: 'err', text: `通道状态读取失败：${errText(e)}` });
      return null;
    });
    setOverview(ov);
    setConflicts(cf);
    setConflictErr(cErr);
    setResolved(rs);
    if (ch) setChannels(ch);
  }, []);

  useEffect(() => { void refreshAll(); }, [refreshAll]);

  async function handleSync() {
    setBusy(true);
    setToast(null);
    try {
      const r = await runSync();
      setRun(r);
      if (!r.ok) {
        const phase = r.phase === 'push' ? '上行未完成' : '下行失败';
        const code = r.code ? `[${r.code}] ` : '';
        setToast({ kind: 'err', text: `同步失败：${phase} · ${code}${r.error ?? '未知错误'}` });
      } else {
        setToast({ kind: 'ok', text: `同步完成：上行 ${r.pushed ?? '未取数'} · 下行 ${r.pulled ?? '未取数'}` });
      }
      await refreshAll();
    } catch (e) {
      setToast({ kind: 'err', text: `同步失败：${errText(e)}` });
    } finally {
      setBusy(false);
    }
  }

  async function handleReconcile() {
    setReconciling(true);
    setToast(null);
    try {
      const r = await runReconcile();
      if (!r.ok) setToast({ kind: 'err', text: `对账失败：${r.code ? `[${r.code}] ` : ''}${r.error ?? '未知错误'}` });
      else setToast({ kind: 'ok', text: `对账完成：补缺 ${r.backfilled ?? '未取数'} 行 · ${fmtDuration(r.duration_ms)}` });
      await refreshAll();
    } catch (e) {
      setToast({ kind: 'err', text: `对账失败：${errText(e)}` });
    } finally {
      setReconciling(false);
    }
  }

  async function handleResolve(conflictId: string, winner: ResolveWinner) {
    setResolving(conflictId);
    setToast(null);
    try {
      const r = await resolveConflict(conflictId, winner);
      setToast({
        kind: 'ok',
        text: winner === 'both'
          ? `已两边都留：生成 ${r.mem_ids.length} 条新记忆`
          : `已裁决：${WINNER_LABEL[winner]}（conflict_resolve 已落审计）`,
      });
      setConfirm(null);
      await refreshAll();
    } catch (e) {
      setToast({ kind: 'err', text: `裁决失败：${errText(e)}` });
      await refreshAll();
    } finally {
      setResolving(null);
    }
  }

  async function handleRebuild() {
    setRebuilding(true);
    setToast(null);
    try {
      const r = await rebuildMirror();
      if (!r.ok) {
        setToast({ kind: 'err', text: `重建失败：${r.code ? `[${r.code}] ` : ''}${r.error ?? '未知错误'}` });
      } else {
        const d = r.deleted;
        setToast({
          kind: 'ok',
          text: d
            ? `镜像已重建：清空记忆 ${d.memories} / 败者 ${d.losers} / 冲突 ${d.conflicts}；请各端全量上行`
            : '镜像已重建；删除计数未返回，请各端全量上行',
        });
        setRebuildOpen(false);
      }
      await refreshAll();
    } catch (e) {
      setToast({ kind: 'err', text: `重建失败：${errText(e)}` });
    } finally {
      setRebuilding(false);
    }
  }

  const nodeOk = channels?.node.status === 'ok';
  const nodeText = !channels ? '读取中' : nodeOk ? '连通' : '不可达';
  const conflictCount = conflicts?.length ?? null;
  const info = channels?.node.info ?? null;
  const lastSuccess = run?.ok
    ? { at: Date.now(), duration: run.duration_ms ?? null }
    : channels?.last_success_at
      ? { at: channels.last_success_at, duration: channels.last_success_duration_ms }
      : null;

  const pushValue = run ? run.pushed : (channels?.last_up_count ?? null);
  const pullValue = run ? run.pulled : (channels?.last_down_count ?? null);
  // 上行已返回、仅下行失败时，上行统计仍然真实可用；不得把整轮都写成「未完成」
  const pushKnown = run !== null && (run.ok || run.phase === 'pull');
  const pushDesc = run ? (pushKnown ? (run.ok ? '本次上行' : '上行已完成') : '本次未完成') : '最近一次上行';
  const pullDesc = run ? (run.pulled !== null ? '本次下行' : '本次未完成') : '最近一次下行';
  const queuePreview = conflicts?.slice(0, 3) ?? [];
  const recentRows = [...(channels?.recent ?? [])].reverse();

  const stepPush = busy ? 'cur' : run ? (run.ok ? 'ok' : run.phase === 'push' ? 'bad' : 'ok') : '';
  const stepPull = busy ? '' : run ? (run.ok ? 'ok' : run.phase === 'pull' ? 'bad' : '') : '';
  const stepDone = run?.ok ? 'ok' : '';
  const localMem = overview?.local_memories ?? null;
  const localTomb = overview?.local_tombstones ?? null;
  const mirrorLive = overview?.mirror_live ?? null;
  const mirrorTomb = overview?.mirror_tombstones ?? null;
  const memDiff = localMem !== null && mirrorLive !== null ? mirrorLive - localMem : null;
  const tombDiff = localTomb !== null && mirrorTomb !== null ? mirrorTomb - localTomb : null;

  return (
    <div className="cn-page" data-testid="sync-page">
      <div className="page">
        <div className="page-head">
          <div>
            <h1>同步中枢</h1>
            <div className="page-sub">
              <span className={`live${channels && !nodeOk ? ' bad' : ''}`} />
              <span>本机节点 {nodeText}</span>
              <span className="sep" />
              <span>最近同步 {fmtTime(channels?.last_sync_at ?? run?.started_at)}</span>
              <span className="sep" />
              <span><b>{fmtNum(conflictCount)}</b>{conflictCount !== null ? ' 条待裁决' : ' 待裁决'}</span>
              <span className="sep" />
              <span>上行 {fmtNum(channels?.last_up_count)} · 下行 {fmtNum(channels?.last_down_count)}</span>
            </div>
            <div className="lead">镜像可重建；并发按 LWW，平局转人工。</div>
          </div>
          <div className="ph-actions">
            <button className="btn" type="button" data-testid="sync-check-node" onClick={() => void refreshAll()}>刷新状态</button>
            <button className="btn primary" data-testid="sync-now-head" type="button" disabled={busy} onClick={() => void handleSync()}>
              {busy ? '同步中…' : '立即同步'}
            </button>
          </div>
        </div>

        <div className="kpis">
          <div className="kpi">
            <div className="k">上行</div>
            <div className="v">{fmtNum(pushValue)}{pushValue !== null && <em>条</em>}</div>
            <div className="d">{pushDesc}</div>
          </div>
          <div className="kpi">
            <div className="k">下行</div>
            <div className="v">{fmtNum(pullValue)}{pullValue !== null && <em>条</em>}</div>
            <div className="d">{pullDesc}</div>
          </div>
          <div className={`kpi${overview?.ok === false ? ' bad' : ''}`}>
            <div className="k">镜像</div>
            <div className="v">{fmtNum(overview?.mirror_live)}{overview?.mirror_live !== null && overview?.mirror_live !== undefined && <em>行</em>}</div>
            <div className="d">{overview?.ok === false ? '中枢不可用 · 未取数' : `墓碑 ${fmtNum(overview?.mirror_tombstones)} · 可重建`}</div>
          </div>
          <div className={`kpi${conflictCount && conflictCount > 0 ? ' warn' : ''}`}>
            <div className="k">待裁决</div>
            <div className="v">{conflicts === null ? (conflictErr ? '未取数' : '读取中') : conflictCount}{conflicts !== null && <em>条</em>}</div>
            <div className="d">{conflictErr ? '读取失败' : '同刻平局 · 不自动选边'}</div>
          </div>
        </div>

        {run && !run.ok && (
          <div className="notice bad" data-testid="sync-error" style={{ marginBottom: 12 }}>
            <span className="ni">!</span>
            <div><b>{run.phase === 'push' ? '上行未完成。' : '上行已返回，下行失败。'}</b> {run.code ? `[${run.code}] ` : ''}{run.error}</div>
            <div className="right"><button className="btn xs" type="button" onClick={() => void handleSync()}>重试</button></div>
          </div>
        )}

        <div className="tabs" role="tablist">
          {['同步', '冲突', '通道与游标'].map((label, i) => (
            <button
              key={label} type="button" role="tab" aria-selected={tab === i}
              className={`tab${tab === i ? ' active' : ''}`} data-testid={`sync-tab-${i}`}
              onClick={() => setTab(i)}
            >
              {label}
              {i === 1 && <span className="num">{conflicts === null ? '·' : conflictCount}</span>}
            </button>
          ))}
        </div>

        <div hidden={tab !== 0}>
          <div className="sync-grid">
            <div className="stack">
              <section className="card">
                <div className="card-hd">
                  <h2>立即同步</h2>
                  <span className={`badge ${busy ? 'warn' : run?.ok ? 'ok' : run ? 'bad' : ''}`}>
                    {busy ? '运行中' : run ? (run.ok ? '完成' : '失败') : '未运行'}
                  </span>
                  <span className="right mini">先上行，再下行</span>
                </div>
                <div className="card-bd">
                  <div className="sync-steps" data-testid="sync-steps">
                    <span className={`s ${stepPush}`}><i />上行</span>
                    <span className="arr">→</span>
                    <span className={`s ${stepPull}`}><i />下行</span>
                    <span className="arr">→</span>
                    <span className={`s ${stepDone}`}><i />完成</span>
                  </div>
                  <div className="row sy-actions" data-testid="sync-actions" style={{ marginTop: 8 }}>
                    <button className="btn primary sm" id="btnSyncNow" data-testid="btnSyncNow" type="button" disabled={busy} onClick={() => void handleSync()}>
                      {busy ? '同步中…' : '立即同步'}
                    </button>
                    <button className="btn sm" type="button" data-testid="btnReconcile" disabled={busy || reconciling} onClick={() => void handleReconcile()}>
                      {reconciling ? '对账中…' : '仅对账'}
                    </button>
                    <span className="mini" id="sync-last" data-testid="sync-last">
                      {lastSuccess ? `上次成功：${fmtTime(lastSuccess.at)} · 用时 ${fmtDuration(lastSuccess.duration)}` : '尚无成功记录'}
                    </span>
                  </div>
                  <div className="mini-stats" style={{ marginTop: 10 }}>
                    <div className="mini-stat"><span>上行</span><b data-testid="pushed">{run ? fmtNum(run.pushed) : '未取数'}</b></div>
                    <div className="mini-stat"><span>下行</span><b data-testid="pulled">{run ? fmtNum(run.pulled) : '未取数'}</b></div>
                    <div className="mini-stat"><span>L0 排除</span><b data-testid="l0skipped">{pushKnown ? fmtNum(run?.l0_skipped) : '未测量'}</b></div>
                  </div>
                  {run && (
                    <div id="syncReport" className="sync-report" data-testid="sync-report">
                      <div><b>上行 {fmtNum(run.pushed)}</b>{run.pushed !== null ? ' 条' : ''}{pushKnown ? ` · LWW 胜 ${fmtNum(run.lww)} · 幂等 ${fmtNum(run.dedup)} · 落后 ${fmtNum(run.behind)}` : ' · 未完成'}</div>
                      <div><b>下行 {fmtNum(run.pulled)}</b>{run.pulled !== null ? ' 条' : ''}{run.pulled !== null ? ` · 游标 ${fmtNum(run.cursor)}` : ' · 未完成'}</div>
                      <div><b>平局入队 {pushKnown ? fmtNum(run.conflicts) : '未取数'}</b>{pushKnown ? ' 条' : ''} · L0 排除 {pushKnown ? `${fmtNum(run.l0_skipped)} 条` : '未测量'}{run.duration_ms !== undefined ? ` · 用时 ${fmtDuration(run.duration_ms)}` : ''}</div>
                    </div>
                  )}
                </div>
              </section>

              <section className="card" data-testid="sync-reconcile">
                <div className="card-hd">
                  <h2>镜像对账</h2>
                  <span className={`badge ${overview?.ok ? 'ok' : overview ? 'bad' : ''}`}>
                    {overview?.ok ? '已对账' : overview ? '不可用' : '读取中'}
                  </span>
                  <span className="right mini">team {overview?.team_id ?? '-'}</span>
                </div>
                <div className="card-bd" id="hubOverview" data-testid="hub-overview">
                  {overview?.ok === false && (
                    <div className="banner err" data-testid="overview-error">中枢不可用：{overview.error}</div>
                  )}
                  <table className="tbl" data-testid="recon-table">
                    <thead><tr><th style={{ width: '42%' }}>对象</th><th style={{ width: '18%' }}>本端</th><th style={{ width: '18%' }}>镜像</th><th style={{ width: '22%' }}>差异</th></tr></thead>
                    <tbody>
                      <tr>
                        <td><b>记忆行</b></td>
                        <td data-testid="localMemories">{fmtNum(localMem)}</td>
                        <td data-testid="mirrorRows">{fmtNum(mirrorLive)}</td>
                        <td>{memDiff !== null
                          ? <span className={`badge ${memDiff === 0 ? 'ok' : 'warn'}`}>{memDiff === 0 ? '一致' : `${memDiff > 0 ? '+' : ''}${memDiff}`}</span>
                          : <span className="badge">未取数</span>}</td>
                      </tr>
                      <tr>
                        <td><b>审计条目</b></td>
                        <td data-testid="localAudits">{fmtNum(overview?.local_audits)}</td>
                        <td>不适用</td>
                        <td><span className="badge">口径不同</span></td>
                      </tr>
                      <tr>
                        <td><b>删除墓碑</b></td>
                        <td>{fmtNum(localTomb)}</td>
                        <td>{fmtNum(mirrorTomb)}</td>
                        <td>{tombDiff !== null
                          ? <span className={`badge ${tombDiff === 0 ? 'ok' : 'warn'}`}>{tombDiff === 0 ? '一致' : `${tombDiff > 0 ? '+' : ''}${tombDiff}`}</span>
                          : <span className="badge">未取数</span>}</td>
                      </tr>
                      <tr>
                        <td><b>指纹异常</b></td>
                        <td>—</td>
                        <td data-testid="integrity">{overview?.integrity_issues === null || overview?.integrity_issues === undefined ? '未取数' : overview.integrity_issues.length}</td>
                        <td>{overview?.integrity_issues === null || overview?.integrity_issues === undefined
                          ? <span className="badge">未取数</span>
                          : overview.integrity_issues.length
                            ? <span className="badge warn">需修复</span>
                            : <span className="badge ok">无</span>}</td>
                      </tr>
                    </tbody>
                  </table>
                  <div className="note" style={{ marginTop: 7 }}>
                    败者留档 <b data-testid="losers">{fmtNum(overview?.losers)}</b>{overview?.losers !== null && overview?.losers !== undefined ? ' 条' : ''} · 差异只说明镜像进度，以各端账本为准。
                  </div>
                </div>
              </section>

              <section className="card">
                <div className="card-hd">
                  <h2>待裁决</h2>
                  <span className={`badge ${conflictCount ? 'warn' : conflictErr ? 'bad' : ''}`}>
                    {conflicts === null ? (conflictErr ? '未取数' : '读取中') : `${conflictCount} 条`}
                  </span>
                  <span className="right"><button className="btn xs" type="button" onClick={() => setTab(1)}>去裁决 →</button></span>
                </div>
                <div className="card-bd">
                  {conflictErr && <div className="banner err">队列读取失败：{conflictErr}</div>}
                  {!conflictErr && conflicts !== null && queuePreview.length === 0 && (
                    <div className="empty sm"><div className="ec">✓</div><b>没有待裁决</b><span>镜像与本端一致。</span></div>
                  )}
                  {queuePreview.map((c) => (
                    <div className="found-row" key={c.conflict_id}>
                      <span className="badge warn">同刻冲突</span>
                      <b className="name">#{c.mem_id.slice(0, 12)} · {c.local.category}</b>
                      <span className="meta">
                        <span className="mini">{fmtTime(c.local.updated_at ?? c.local.created_at)} / {fmtTime(c.remote.updated_at ?? c.remote.created_at)}</span>
                        <button className="btn xs" type="button" onClick={() => setTab(1)}>查看</button>
                      </span>
                    </div>
                  ))}
                </div>
              </section>
            </div>

            <aside className="rail">
              <section className="card">
                <div className="card-hd"><h2>节点</h2><span className={`badge ${nodeOk ? 'ok' : channels ? 'bad' : ''}`} data-testid="node-badge">{nodeText}</span></div>
                <div className="card-bd">
                  <div className="config-row"><span>地址</span><span className="right"><b className="mono">{info?.endpoint ?? '未取数'}</b></span></div>
                  <div className="config-row"><span>后端</span><span className="right"><span className="badge">{info ? (info.backend === 'postgres' ? 'Postgres' : '进程内 pglite') : '未取数'}</span></span></div>
                  <div className="config-row"><span>版本</span><span className="right"><span className="mini" title={info?.version ?? ''}>{fmtVersion(info?.version)}</span></span></div>
                  <div className="config-row"><span>延迟</span><span className="right"><b>{info?.latency_ms !== null && info?.latency_ms !== undefined ? `${info.latency_ms}ms` : '未取数'}</b></span></div>
                  <div className="config-row"><span>连接数</span><span className="right"><b>{info?.connections ? `${info.connections.active} / ${info.connections.max}` : '未取数'}</b></span></div>
                  <div className="config-row"><span>最近校验</span><span className="right"><span className="mini">{fmtTime(info?.checked_at)}</span></span></div>
                  <div className="note" style={{ marginTop: 7 }}>镜像损坏可由各端全量上行重建。</div>
                </div>
              </section>

              <section className="card">
                <div className="card-hd"><h2>同步范围</h2></div>
                <div className="card-bd">
                  <dl className="kv">
                    <dt>L0</dt><dd>永不入镜像</dd>
                    <dt>删除</dt><dd>墓碑同步，不复活</dd>
                    <dt>冲突</dt><dd>LWW；平局入人工队列</dd>
                    <dt>附件</dt><dd>未接入</dd>
                  </dl>
                </div>
              </section>

              <section className="card">
                <div className="card-hd"><h2>最近同步</h2></div>
                <div className="card-bd" data-testid="recent-sync">
                  {recentRows.length === 0 && <div className="note">尚无同步审计记录。</div>}
                  {recentRows.map((r, i) => (
                    <div className="diag-row" key={`${r.ts}-${r.action}-${i}`}>
                      <span className={`badge ${r.status === 'warn' ? 'warn' : 'ok'}`}>{r.label}</span>
                      <span>{r.count === null ? '条数未记录' : `${r.count} 条`}</span>
                      <b>{fmtTime(r.ts)}</b>
                    </div>
                  ))}
                </div>
              </section>
            </aside>
          </div>
        </div>

        <div hidden={tab !== 1}>
          <div className="stack">
            <div className="notice" id="conflict-rule">
              <span className="ni">i</span>
              <div><b>同刻平局不自动选边。</b> 保留任一边会留下裁决记录；两边都留生成两条带来源的记忆。</div>
              <div className="right"><span className="badge warn">{conflicts === null ? '未取数' : `${conflictCount} 条`}</span></div>
            </div>

            <section className="card" id="conflict-list">
              <div className="card-hd">
                <h2>待裁决</h2>
                <span className={`badge ${conflictCount ? 'warn' : conflictErr ? 'bad' : ''}`}>{conflicts === null ? (conflictErr ? '未取数' : '读取中') : `${conflictCount} 条`}</span>
                <span className="right mini">裁决后下一次同步生效</span>
              </div>
              <div className="card-bd">
                {conflictErr && <div className="banner err" data-testid="conflict-error">裁决队列读取失败：{conflictErr}</div>}
                {!conflictErr && conflicts !== null && conflicts.length === 0 && (
                  <div className="empty" id="noConflicts" data-testid="noConflicts"><div className="ec">✓</div><b>没有待裁决冲突</b><span>新的同刻冲突会出现在这里。</span></div>
                )}
                {!conflictErr && (conflicts ?? []).map((c) => (
                  <div className="conflict-item" data-testid={`conflict-${c.conflict_id}`} key={c.conflict_id}>
                    <div className="row" style={{ alignItems: 'flex-start' }}>
                      <div>
                        <div className="agent-name"><b>#{c.mem_id.slice(0, 12)} · {c.local.category}</b><span className="badge warn">同刻冲突</span></div>
                        <div className="agent-sub">
                          <span>本端 {fmtTime(c.local.updated_at ?? c.local.created_at)}</span>
                          <span className="sep" />
                          <span>镜像 {fmtTime(c.remote.updated_at ?? c.remote.created_at)}</span>
                          <span className="sep" />
                          <span>同键不同值</span>
                        </div>
                      </div>
                      <span className="right mini mono">{c.conflict_id.slice(0, 14)}</span>
                    </div>
                    <div className="conflict-compare">
                      <div className="conflict-side"><div className="k">本端账本</div><p title={c.local.content}>{c.local.content || '（空）'}</p></div>
                      <div className="conflict-side"><div className="k">中枢镜像</div><p title={c.remote.content}>{c.remote.content || '（空）'}</p></div>
                    </div>
                    <div className="conflict-actions">
                      {(['local', 'remote', 'both'] as const).map((w) => (
                        <button
                          key={w} className={`btn xs${w === 'local' ? ' primary' : ''}`} type="button"
                          disabled={resolving === c.conflict_id}
                          onClick={() => setConfirm({ id: c.conflict_id, winner: w })}
                        >{WINNER_LABEL[w]}</button>
                      ))}
                    </div>
                    {confirm?.id === c.conflict_id && (
                      <div className="confirm-bar">
                        <span>{CONFIRM_TEXT[confirm.winner]}</span>
                        <div className="right">
                          <button className="btn xs primary" type="button" disabled={resolving === c.conflict_id} onClick={() => void handleResolve(c.conflict_id, confirm.winner)}>
                            {resolving === c.conflict_id ? '处理中…' : '确认'}
                          </button>
                          <button className="btn xs" type="button" disabled={resolving === c.conflict_id} onClick={() => setConfirm(null)}>取消</button>
                        </div>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </section>

            <div className="grid-2">
              <section className="card">
                <div className="card-hd"><h2>已处理</h2><span className="badge">{resolved?.ok ? `最近 ${resolved.items.length} 条` : '未取数'}</span></div>
                <div className="card-bd" data-testid="resolved-list">
                  {resolved && !resolved.ok && <div className="banner err">已处理记录不可读：{resolved.error}</div>}
                  {resolved?.ok && resolved.items.length === 0 && <div className="note">暂无已处理记录。</div>}
                  {resolved?.ok && resolved.items.slice(0, 6).map((r) => (
                    <div className="found-row" key={r.conflict_id}>
                      <span className={`badge ${r.winner ? 'ok' : ''}`}>{r.winner ? WINNER_LABEL[r.winner] : '结果未记录'}</span>
                      <b className="name">#{r.mem_id.slice(0, 12)}</b>
                      <span className="meta"><span className="mini">{fmtTime(r.resolved_at)}{r.resolved_by ? ` · ${r.resolved_by}` : ''}</span></span>
                    </div>
                  ))}
                </div>
              </section>
              <section className="card">
                <div className="card-hd"><h2>裁决口径</h2><span className="badge">审计留痕</span></div>
                <div className="card-bd">
                  <dl className="kv">
                    <dt>败者</dt><dd>保留为 archived 历史版本</dd>
                    <dt>两边都留</dt><dd>两个新 id，带来源标签</dd>
                    <dt>同步</dt><dd>裁决后下一次下行生效</dd>
                  </dl>
                </div>
              </section>
            </div>
          </div>
        </div>

        <div hidden={tab !== 2}>
          <div className="sync-grid">
            <div className="stack">
              <section className="card" data-testid="sync-channels">
                <div className="card-hd">
                  <h2>通道与游标</h2>
                  <span className={`badge ${nodeOk ? 'ok' : channels ? 'bad' : ''}`}>{nodeText}</span>
                  <span className="right"><button className="btn xs" type="button" onClick={() => void refreshAll()}>刷新游标</button></span>
                </div>
                <div className="card-bd">
                  {!channels && <div className="note">读取真实中枢通道状态中…</div>}
                  {channels && (
                    <>
                      {!channels.ok && channels.code && <div className="banner err" data-testid="channel-error">[{channels.code}] {channels.error}</div>}
                      <table className="tbl channel-table" data-testid="channel-table">
                        <thead><tr><th style={{ width: '27%' }}>通道</th><th style={{ width: '13%' }}>方向</th><th style={{ width: '15%' }}>游标</th><th style={{ width: '12%' }}>滞后</th><th style={{ width: '14%' }}>状态</th><th style={{ width: '19%' }}>最近推进</th></tr></thead>
                        <tbody>
                          {channels.channels.map((c) => (
                            <tr key={c.channel} data-testid={`channel-${c.direction}-${c.channel}`}>
                              <td><div>{c.channel}</div><div className="mini">{c.detail}</div></td>
                              <td>{c.direction}</td>
                              <td className="mono">{c.cursor === null ? '未取数' : c.cursor}</td>
                              <td>{c.lag === null ? '未取数' : c.lag}</td>
                              <td><span className={`badge ${CH_STATUS[c.status]?.cls ?? ''}`}>{CH_STATUS[c.status]?.text ?? c.status}</span></td>
                              <td><div>{fmtTime(c.last_at)}</div><div className="mini">{c.last_action ?? '未记录'}</div></td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                      <div className="note" style={{ marginTop: 7 }}>游标只前进；失败不推进。</div>
                    </>
                  )}
                </div>
              </section>

              <section className="card">
                <div className="card-hd">
                  <h2>L0 排除</h2>
                  <span className="badge ok">{run?.ok ? `本次排除 ${fmtNum(run.l0_skipped)} 条` : '本次未测量'}</span>
                  <span className="right mini">硬规则，页面不可关闭</span>
                </div>
                <div className="card-bd">
                  <div className="l0-facts">
                    <div className="f"><b>不进镜像</b>中枢不含 L0 密文。</div>
                    <div className="f"><b>不参与对账</b>删除与指纹均排除。</div>
                    <div className="f"><b>不参与裁决</b>不进冲突队列。</div>
                    <div className="f"><b>逐条计数</b>上行跳过数如实回执。</div>
                  </div>
                  <div className="note" data-testid="l0-run-fact" style={{ marginTop: 8 }}>
                    {run?.ok ? `最近一次同步：L0 红线跳过 ${fmtNum(run.l0_skipped)} 行。` : '尚未成功同步 → 跳过行数未测量。'}
                  </div>
                </div>
              </section>
            </div>

            <aside className="rail">
              <section className="card">
                <div className="card-hd"><h2>中枢连接</h2><span className={`badge ${nodeOk ? 'ok' : channels ? 'bad' : ''}`} id="channel-node">{nodeText}</span></div>
                <div className="card-bd">
                  <div className="endpoint"><span>{info?.endpoint ?? '未取数'}</span></div>
                  <dl className="kv" style={{ marginTop: 7 }}>
                    <dt>协议</dt><dd>{info ? (info.backend === 'postgres' ? 'Postgres' : 'pglite（WASM）') : '未取数'}</dd>
                    <dt>版本</dt><dd title={info?.version ?? ''}>{fmtVersion(info?.version)}</dd>
                    <dt>延迟</dt><dd>{info?.latency_ms !== null && info?.latency_ms !== undefined ? `${info.latency_ms}ms` : '未取数'}</dd>
                    <dt>连接数</dt><dd>{info?.connections ? `${info.connections.active} / ${info.connections.max}` : '未取数'}</dd>
                    <dt>最近校验</dt><dd>{fmtTime(info?.checked_at)}</dd>
                  </dl>
                </div>
              </section>
              <section className="card">
                <div className="card-hd"><h2>重建镜像</h2><span className="badge warn">谨慎</span></div>
                <div className="card-bd">
                  <div className="note">只清空本团队镜像与派生记录，不动端账本。</div>
                  <button className="btn sm danger" type="button" style={{ marginTop: 7 }} data-testid="rebuild-open" onClick={() => setRebuildOpen(true)}>重建镜像</button>
                </div>
              </section>
            </aside>
          </div>
        </div>
      </div>

      {rebuildOpen && (
        <div className="modal-mask show" role="dialog" aria-modal="true" aria-labelledby="rebuild-title">
          <div className="modal">
            <div className="modal-hd"><span id="rebuild-title">重建同步镜像</span><button className="x" type="button" aria-label="关闭" onClick={() => !rebuilding && setRebuildOpen(false)}>×</button></div>
            <div className="modal-bd">
              将清空团队 <b className="mono">{overview?.team_id ?? '未取数'}</b> 的镜像行、幂等账本、冲突与已处理记录；端账本不动。
              其他端全量上行前，镜像不完整。
            </div>
            <div className="modal-ft">
              <button className="btn sm" type="button" disabled={rebuilding} onClick={() => setRebuildOpen(false)}>取消</button>
              <button className="btn sm danger" type="button" data-testid="rebuild-confirm" disabled={rebuilding} onClick={() => void handleRebuild()}>
                {rebuilding ? '重建中…' : '确认重建'}
              </button>
            </div>
          </div>
        </div>
      )}

      {toast && (
        <div className={toast.kind === 'ok' ? 'toast show ok' : 'toast show err'} id="syncToast" data-testid="syncToast">{toast.text}</div>
      )}
    </div>
  );
}