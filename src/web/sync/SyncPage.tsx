// 同步与裁决页（批次42-C）：「立即同步」（真实 push/pull 报告）+ 中枢对账 + §9.7 人工裁决队列
// + 通道与游标（真实 PgSyncHub 状态）+ L0 排除。
// 数据真相 = 内核引擎 + 主进程中枢；失败（含权限 401/403）如实展示错误码与原因，绝不显示「已同步」。
// 批次53-R：版式按用户截图重做为密集表格流（对齐冲突裁决页），数据逻辑与全部 testid 零改动。
// 批次63：对齐设计稿 pg-sync——页头 implemented 徽标、同步/对账双列 af-g2、pushed/pulled stat 卡、
// §9.7 面板头「去冲突裁决 →」链接、底部「形态」说明条；通道与游标 / L0 排除两分区原样保留。
import { useCallback, useEffect, useState } from 'react';
import { useHostTheme } from '../shared/hostTheme.ts';
import {
  hubOverview, listSyncConflicts, resolveConflict, runSync, syncChannels,
  type HubOverviewView, type SyncChannelsView, type SyncRunView,
} from './coreSyncPage.ts';
import type { SyncConflict } from '../../core/memagent/sync.ts';
import '../shared/connPage.css';

const clip = (s: string | undefined, n = 80): string =>
  s && s.length > n ? `${s.slice(0, n)}…` : (s ?? '');

function errText(e: unknown): string {
  const o = e as { code?: string; message?: string };
  const msg = String(o?.message ?? e).replace(/^\[[A-Z0-9_]+\]\s*/, '');
  return `${o?.code ? `[${o.code}] ` : ''}${msg}`;
}

const fmtTime = (ts: number | null): string =>
  ts ? new Date(ts).toLocaleString('zh-CN', { hour12: false }) : '未取数';

const CH_STATUS: Record<string, { text: string; cls: string }> = {
  ok: { text: '正常', cls: 'ok' },
  warn: { text: '待处理', cls: 'warn' },
  fail: { text: '失败', cls: 'bad' },
  idle: { text: '未运行', cls: '' },
  info: { text: '规则', cls: 'acc' },
};

export function SyncPage() {
  useHostTheme();
  // 批次54：去掉页签，四个分区直接堆叠（与冲突裁决页同一版式语言）；全部 testid 与数据逻辑零改动。
  const [run, setRun] = useState<SyncRunView | null>(null);
  const [overview, setOverview] = useState<HubOverviewView | null>(null);
  const [conflicts, setConflicts] = useState<SyncConflict[] | null>(null);
  const [conflictErr, setConflictErr] = useState('');
  const [channels, setChannels] = useState<SyncChannelsView | null>(null);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [resolving, setResolving] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const ov = await hubOverview().catch((e) => ({
      ok: false, mirror_rows: 0, losers: 0, integrity_issues: [], team_id: '-',
      local_memories: null, local_audits: null, error: errText(e),
    }));
    let cf: SyncConflict[] = [];
    let cErr = '';
    try {
      cf = await listSyncConflicts();
    } catch (e) {
      cErr = errText(e);
    }
    setOverview(ov);
    setConflicts(cf);
    setConflictErr(cErr);
  }, []);

  const loadChannels = useCallback(async () => {
    try {
      setChannels(await syncChannels());
    } catch (e) {
      setToast({ kind: 'err', text: `通道状态读取失败：${errText(e)}` });
    }
  }, []);

  useEffect(() => { void refresh(); void loadChannels(); }, [refresh, loadChannels]);

  async function handleSync() {
    setBusy(true);
    setToast(null);
    try {
      const r = await runSync();
      setRun(r);
      if (!r.ok) {
        // 失败如实：错误码 + 阶段 + 原因；绝不显示「已同步」
        const phase = r.phase === 'push' ? '上行未完成（未进入下行）' : '上行已返回，下行失败';
        setToast({ kind: 'err', text: `同步失败：${phase} · ${r.error ?? '未知错误'}` });
      } else {
        setToast({ kind: 'ok', text: `同步完成：上行 push ${r.pushed}，下行 pull ${r.pulled}，冲突 ${r.conflicts}（真实回执）` });
      }
      await Promise.all([refresh(), loadChannels()]);
    } catch (e) {
      setToast({ kind: 'err', text: `同步失败：${errText(e)}` });
    } finally {
      setBusy(false);
    }
  }

  async function handleResolve(conflictId: string, winner: 'local' | 'remote') {
    setResolving(conflictId);
    setToast(null);
    try {
      await resolveConflict(conflictId, winner);
      setToast({ kind: 'ok', text: `已裁决 ${conflictId}：保留${winner === 'local' ? '本端' : '镜像'}（conflict_resolve 审计已落中枢）` });
      await refresh();
    } catch (e) {
      setToast({ kind: 'err', text: `裁决失败：${errText(e)}` });
    } finally {
      setResolving(null);
    }
  }

const [tab, setTab] = useState(0);
  const nodeOk = channels?.node.status === 'ok';
  const nodeText = !channels ? '读取中' : nodeOk ? '连通' : '不可达';
  const conflictCount = conflicts?.length ?? 0;

  return (
    <div className="cn-page" data-testid="sync-page">
      <div className="page">
        <div className="page-head">
          <div>
            <h1>同步中枢</h1>
            <div className="page-sub">
              <span className={`live${channels && !nodeOk ? ' bad' : ''}`} />
              本机节点 {nodeText}
              <span className="sep" />
              中枢镜像 <b>{overview?.mirror_rows ?? '未取数'}</b> 行
              <span className="sep" />
              待裁决 <b>{conflicts === null ? '读取中' : conflictCount}</b> 条
              <span className="sep" />
              本次上行 <b>{run ? (run.ok ? run.pushed : '未完成') : '未取数'}</b>
            </div>
            <div className="lead">单机 pglite 进程内 Postgres · 衍生可重建数据，不进备份四源。</div>
          </div>
          <div className="ph-actions">
            <button className="btn" type="button" data-testid="sync-check-node" onClick={() => void loadChannels()}>检查节点</button>
            <button className="btn primary" data-testid="sync-now-head" type="button" disabled={busy} onClick={() => void handleSync()}>
              {busy ? '同步中…' : '立即同步'}
            </button>
          </div>
        </div>

        <div className="kpis">
          <div className={`kpi${channels && !nodeOk ? ' bad' : ''}`}>
            <div className="k">本机节点</div>
            <div className="v" style={{ fontSize: 18 }}>{channels?.node.name ?? '读取中'}</div>
            <div className="d">{channels?.node.detail ?? '直读本机中枢状态'}</div>
          </div>
          <div className="kpi">
            <div className="k">中枢镜像</div>
            <div className="v">{overview?.mirror_rows ?? '未取数'}{overview && <em>行</em>}</div>
            <div className="d">{overview?.error ? `中枢不可用：${overview.error}` : `team ${overview?.team_id ?? '-'}`}</div>
          </div>
          <div className={`kpi${conflictCount > 0 ? ' warn' : ''}`}>
            <div className="k">待裁决冲突</div>
            <div className="v">{conflicts === null ? '未取数' : conflictCount}{conflicts !== null && <em>条</em>}</div>
            <div className="d">{conflictErr ? `读取失败：${conflictErr}` : '人工保留本端 / 保留镜像'}</div>
          </div>
          <div className="kpi">
            <div className="k">本次同步</div>
            <div className="v">{run ? run.pushed : '未取数'}{run && <em>上行</em>}</div>
            <div className="d">{run ? (run.ok ? `下行 ${run.pulled} · 冲突 ${run.conflicts}` : '失败 · 见回执') : '尚未运行同步'}</div>
          </div>
        </div>

        <div className="tabs" role="tablist">
          {['同步与对账', '冲突裁决', '通道与 L0'].map((label, i) => (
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
          <div className="grid-2 sync-pair" data-testid="sync-pair">
            <section className="card">
              <div className="card-hd">
                <h2>立即同步</h2>
                <span className={`badge ${busy ? 'warn' : run?.ok ? 'ok' : run ? 'bad' : ''}`}>{busy ? '运行中' : run ? (run.ok ? '完成' : '失败') : '未运行'}</span>
                <span className="right mini">上行 sha256 幂等 + LWW · 下行 since 增量</span>
              </div>
              <div className="card-bd">
                <div className="row">
                  <span className="badge bad">红线</span>
                  <span className="note">L0 密文行不上行 · 向量时钟保证不丢不重</span>
                </div>
                <div className="mini-stats" style={{ marginTop: 10 }}>
                  <div className="mini-stat"><span>上行 pushed</span><b data-testid="pushed">{run ? String(run.pushed) : '未取数'}</b></div>
                  <div className="mini-stat"><span>下行 pulled</span><b data-testid="pulled">{run ? (run.ok ? String(run.pulled) : '未取数') : '未取数'}</b></div>
                </div>
                <div className="row sy-actions" data-testid="sync-actions" style={{ marginTop: 10 }}>
                  <button className="btn primary" id="btnSyncNow" data-testid="btnSyncNow" type="button" disabled={busy} onClick={() => void handleSync()}>
                    {busy ? '同步中…' : '立即同步'}
                  </button>
                  <button className="btn" type="button" onClick={() => void loadChannels()}>检查节点</button>
                </div>
                <span className="note sy-actions-note" style={{ display: 'block', marginTop: 8 }}>
                  req 链路可查 · 每日全量对账只补缺不覆盖 · 失败如实报错
                </span>
                {run && (
                  <div id="syncReport" className="report" data-testid="sync-report" style={{ marginTop: 10 }}>
                    {!run.ok && (
                      <div className="banner err" data-testid="sync-error">
                        {run.phase === 'push' ? '上行未完成（未进入下行）' : '上行已返回，下行失败'} · {run.error}
                      </div>
                    )}
                    <div>上行明细：LWW 胜 <b>{run.lww ?? 0}</b> / 幂等跳过 <b>{run.dedup ?? 0}</b> / 中枢更新 <b>{run.behind ?? 0}</b>{!run.ok && run.phase === 'push' ? '（未完成，非成功计数）' : ''}</div>
                    <div>下行明细：新游标 {run.ok ? (run.cursor ?? '-') : '未取得'}</div>
                    <div>语义互斥冲突：<b data-testid="conflicts">{run.ok ? run.conflicts : '未取数'}</b>；L0 红线跳过：<b data-testid="l0skipped">{run.l0_skipped ?? '未取数'}</b></div>
                  </div>
                )}
              </div>
            </section>

            <section className="card">
              <div className="card-hd">
                <h2>中枢对账 · team {overview?.team_id ?? '-'}</h2>
                <span className="badge">{overview?.error ? '不可用' : '真实回执'}</span>
              </div>
              <div className="card-bd">
                <div className="note" style={{ marginBottom: 6 }}>差异 = 中枢镜像 − 本端账本（团队镜像可能含其他端的行）</div>
                {overview && !overview.error && (
                  <div id="hubOverview" className="report" data-testid="hub-overview">
                    <table className="tbl" data-testid="recon-table">
                      <thead><tr><th>对象</th><th>本端（内核账本）</th><th>中枢镜像</th><th>差异</th></tr></thead>
                      <tbody>
                        <tr><td>记忆行</td><td data-testid="localMemories">{overview.local_memories ?? '不可读'}</td><td data-testid="mirrorRows">{overview.mirror_rows}</td><td>{overview.local_memories != null ? overview.mirror_rows - overview.local_memories : '未取数'}</td></tr>
                        <tr><td>审计条目</td><td data-testid="localAudits">{overview.local_audits ?? '不可读'}</td><td>—（中枢仅有引擎同步审计）</td><td>—</td></tr>
                        <tr><td>败者留档</td><td>—</td><td data-testid="losers">{overview.losers}</td><td>—</td></tr>
                        <tr><td>待裁决冲突</td><td>—</td><td>—</td><td>{conflicts?.length ?? '读取中'}</td></tr>
                        <tr><td>指纹异常</td><td>—</td><td>—</td><td data-testid="integrity">{overview.integrity_issues.length}</td></tr>
                      </tbody>
                    </table>
                    <div className="note">{overview.integrity_issues.length > 0 && `指纹异常 ids：${overview.integrity_issues.join(', ')}`}</div>
                  </div>
                )}
                {overview?.error && <div className="banner err">中枢不可用：{overview.error}</div>}
              </div>
            </section>
          </div>

          <section className="card" style={{ marginTop: 10 }}>
            <div className="card-hd"><h2>同步范围</h2><span className="badge">程序事实</span><span className="right mini">不是页面约定，由内核执行</span></div>
            <div className="card-bd">
              <div className="grid-2">
                <div className="config-row"><span>L0 密文行</span><span className="right"><span className="badge bad">不上行</span><span className="mini">逐条计数</span></span></div>
                <div className="config-row"><span>冲突</span><span className="right"><span className="badge warn">人工裁决</span><span className="mini">保留本端 / 保留镜像</span></span></div>
                <div className="config-row"><span>删除</span><span className="right"><span className="badge">LWW 墓碑</span><span className="mini">不静默丢行</span></span></div>
                <div className="config-row"><span>附件</span><span className="right"><span className="badge plain">未单独统计</span><span className="mini">本页不伪造条数</span></span></div>
              </div>
            </div>
          </section>
        </div>

        <div hidden={tab !== 1}>
          <section className="card">
            <div className="card-hd">
              <h2>冲突裁决队列</h2>
              <span className="badge warn">{conflictErr ? '读取失败' : `${conflicts?.length ?? '未取数'} 条待裁决`}</span>
              <a className="sy-link" href="../dispute.html" data-testid="goto-dispute">去冲突裁决 →</a>
            </div>
            <div className="card-bd">
              {conflictErr && <div className="banner err" data-testid="conflict-error">裁决队列读取失败：{conflictErr}</div>}
              {conflicts !== null && !conflictErr && conflicts.length === 0 && (
                <p className="note" id="noConflicts" data-testid="noConflicts">当前无待裁决冲突（自动 LWW 已处理全部语义并发）。</p>
              )}
              {conflicts !== null && !conflictErr && conflicts.length > 0 && (
                <table className="tbl" id="conflictTable">
                  <thead><tr><th>conflict_id</th><th>mem_id</th><th>本端版本</th><th>镜像版本</th><th>裁决</th></tr></thead>
                  <tbody>
                    {conflicts.map((c) => (
                      <tr key={c.conflict_id} data-testid={`conflict-${c.conflict_id}`}>
                        <td className="mono">{clip(c.conflict_id, 20)}</td>
                        <td className="mono">{clip(c.mem_id, 16)}</td>
                        <td>{clip(c.local?.content)}</td>
                        <td>{clip(c.remote?.content)}</td>
                        <td>
                          <div className="row" style={{ gap: 4, flexWrap: 'nowrap' }}>
                            <button className="btn xs" type="button" disabled={resolving === c.conflict_id} onClick={() => handleResolve(c.conflict_id, 'local')}>保留本端</button>
                            <button className="btn xs" type="button" disabled={resolving === c.conflict_id} onClick={() => handleResolve(c.conflict_id, 'remote')}>保留镜像</button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              <div className="note" style={{ marginTop: 7 }}>程序仅提供 保留本端 / 保留镜像（内核 resolve 只接受 local | remote）。</div>
            </div>
          </section>
        </div>

        <div hidden={tab !== 2}>
          <div className="grid-2">
            <section className="card" data-testid="sync-channels">
              <div className="card-hd"><h2>通道与游标</h2><span className={`badge ${nodeOk ? 'ok' : 'bad'}`}>{nodeText}</span><span className="right mini">直读本机中枢</span></div>
              <div className="card-bd">
                {channels ? (
                  <>
                    <div className="note">{channels.node.name}：{channels.node.detail}</div>
                    {!channels.ok && channels.code && (
                      <div className="banner err" data-testid="channel-error">[{channels.code}] {channels.error}</div>
                    )}
                    <table className="tbl" data-testid="channel-table">
                      <thead><tr><th>通道</th><th>方向</th><th>游标</th><th>最近动作</th><th>最近时间</th><th>状态</th><th>说明</th></tr></thead>
                      <tbody>
                        {channels.channels.map((c) => (
                          <tr key={c.channel} data-testid={`channel-${c.direction}-${c.channel}`}>
                            <td>{c.channel}</td><td>{c.direction}</td><td>{c.cursor ?? '未取数'}</td>
                            <td>{c.last_action ?? '未取数'}</td><td>{fmtTime(c.last_at)}</td>
                            <td><span className={`badge ${CH_STATUS[c.status]?.cls ?? ''}`}>{CH_STATUS[c.status]?.text ?? c.status}</span></td>
                            <td>{c.detail}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    <div className="row" style={{ marginTop: 8 }}>
                      <button className="btn sm" type="button" onClick={() => void loadChannels()}>刷新通道状态</button>
                    </div>
                  </>
                ) : <div className="note">读取真实中枢通道状态中…</div>}
              </div>
            </section>

            <section className="card">
              <div className="card-hd"><h2>L0 排除</h2><span className="badge bad">红线</span><span className="right mini">内核执行</span></div>
              <div className="card-bd">
                <ul className="note" style={{ margin: 0, paddingLeft: 16, lineHeight: 1.8 }}>
                  <li>L0 密文行不参与上行，引擎逐条计数，绝不静默丢弃。</li>
                  <li>L0 不参与下游检索与镜像对账；中枢镜像不含 L0 内容。</li>
                  <li>L0 驳回写入的回执只给密文哈希，不回显明文。</li>
                  <li>未解锁会话不展示 L0 条数（页面不提供查看接口）。</li>
                </ul>
                <div className="note" data-testid="l0-run-fact" style={{ marginTop: 8 }}>
                  {run?.ok ? `最近一次真实同步：L0 红线跳过 ${run.l0_skipped ?? 0} 行（来自上行真实回执）。` : '尚未运行同步 → L0 跳过行数未测量（不显示 0 充当读数）。'}
                </div>
              </div>
            </section>
          </div>
        </div>

        <div className="sy-alert" style={{ marginTop: 10 }}>
          <span className="tag">形态</span>
          <span>同步中枢是衍生可重建数据 · 真源在各端本地账本 · 丢失恢复 = 任一端全量上行（sha256 幂等 + 向量时钟不丢不重）</span>
        </div>
      </div>

      {toast && (
        <div className={toast.kind === 'ok' ? 'toast ok' : 'toast err'} id="syncToast" data-testid="syncToast">{toast.text}</div>
      )}
    </div>
  );
}
