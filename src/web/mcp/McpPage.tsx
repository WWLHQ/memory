// MCP 接入页（2026-11-21 新增；2026-12 按设计稿收敛口径与版式）
//
// 数据全部来自主进程 mcp:clients 真扫（面板 onSummary 上报）：
// KPI 用「客户端 / 已写入配置 / 待处理 / 实测通过」，不用 installed - failed 冒充可用数。
// 客户端清单交给 McpClientsPanel（variant="page"），页面本身不再套第二层工具栏。
import { useRef, useState } from 'react';
import { useHostTheme } from '../shared/hostTheme.ts';
import { McpClientsPanel, type McpPanelApi, type McpSummary } from '../AgentOnboard/McpClientsPanel.tsx';
import '../AgentOnboard/theme.css';
import '../shared/afPage.css';
import '../shared/connPage.css';

function clock(ts: number | null | undefined): string {
  if (!ts || !Number.isFinite(ts)) return '未实测';
  return new Date(ts).toLocaleTimeString('zh-CN', { hour12: false });
}

export function McpPage() {
  useHostTheme();
  const [sum, setSum] = useState<McpSummary | null>(null);
  const apiRef = useRef<McpPanelApi | null>(null);
  const [tab, setTab] = useState(0);
  const s = sum;
  // 浏览器降级也会回传全 0 摘要；只有真实 scannedAt 才能证明扫描发生过。
  const scanned = !!s && typeof s.scannedAt === 'number' && Number.isFinite(s.scannedAt) && s.scannedAt > 0;
  const errCount = scanned && s ? s.missingAuth + s.conflict + s.invalid + s.failed : 0;
  const checked = s?.checked ?? 0;
  const failed = s?.failed ?? 0;
  const passed = s?.passed ?? 0;
  const port = s?.endpoint?.match(/:(\d+)/)?.[1] ?? '未取数';

  const stateCounts: Array<[string, number, string]> = [
    ['已接入', s?.wired ?? 0, 'ok'],
    ['缺令牌', s?.missingAuth ?? 0, s?.missingAuth ? 'warn' : ''],
    ['需手工', s?.manual ?? 0, s?.manual ? 'warn' : ''],
    ['仅安装痕迹', s?.traceOnly ?? 0, s?.traceOnly ? 'warn' : ''],
    ['已停用', s?.stopped ?? 0, ''],
    ['未安装', s?.uninstalled ?? 0, ''],
    ['读取失败', s?.readFailed ?? 0, s?.readFailed ? 'bad' : ''],
  ];

  const diagnostics = (s?.history ?? []).filter((e) => e.kind === 'diagnostic').slice(-20).reverse();
  const events = (s?.history ?? []).filter((e) => e.kind !== 'diagnostic').slice(-6).reverse();

  return (
    <div className="cn-page mcp-page" data-testid="mcp-page">
      <div className="page">
        <div className="page-head" data-testid="mcp-head">
          <div>
            <h1>MCP 接入</h1>
            <div className="page-sub">
              <span className={`live${s?.scanError ? ' bad' : ''}`} />
              本机 <b>{s ? s.detected : '未取数'}</b> 个客户端
              <span className="sep" />
              <b>{s ? s.wired : '未取数'}</b> 个配置已写入
              <span className="sep" />
              最近实测 <b>{clock(s?.liveAt)}</b>
            </div>
            <div className="lead">管理本机 MCP 客户端：写入现有配置，再用真实工具清单验证连通。</div>
          </div>
          <div className="ph-actions">
            <button className="btn" type="button" data-testid="mcp-rescan" onClick={() => apiRef.current?.refresh({ announce: true })}>重新扫描</button>
            <button className="btn primary" type="button" data-testid="mcp-batch" onClick={() => apiRef.current?.wireAll()}>一键适配待处理</button>
          </div>
        </div>

        <div className="kpis" data-testid="mcp-summary">
          <div className="kpi">
            <div className="k">客户端</div>
            <div className="v">{s ? s.detected : '未取数'}{s && <em>个</em>}</div>
            <div className="d">有配置 {s?.installed ?? 0} · 仅痕迹 {s?.traceOnly ?? 0}</div>
          </div>
          <div className="kpi">
            <div className="k">已写入配置</div>
            <div className="v">{s ? s.wired : '未取数'}{s && <em>个</em>}</div>
            <div className="d">保留原有条目，只增量写入</div>
          </div>
          <div className={`kpi${(s?.pending ?? 0) > 0 ? ' warn' : ''}`}>
            <div className="k">待处理</div>
            <div className="v">{s ? s.pending : '未取数'}{s && <em>个</em>}</div>
            <div className="d">{s?.pendingDetail ?? '未扫描'}</div>
          </div>
          <div className={`kpi${failed > 0 ? ' bad' : ''}`}>
            <div className="k">实测通过</div>
            <div className="v">{s && checked > 0 ? passed : '未实测'}{s && checked > 0 && <em>/{checked}</em>}</div>
            <div className="d">{checked > 0 ? `实测 ${checked} · 失败 ${failed}` : '尚未实测工具清单'}</div>
          </div>
        </div>

        {s?.scanError && (
          <div className="notice err" data-testid="mcp-page-scan-error">
            <span className="ni">!</span>
            <div><b>本机扫描失败。</b>{s.scanError}（不把未知当成已接入）</div>
          </div>
        )}

        <div className="tabs" role="tablist">
          <button className={`tab${tab === 0 ? ' active' : ''}`} type="button" role="tab" aria-selected={tab === 0} data-testid="mcp-tab-0" onClick={() => setTab(0)}>
            客户端 <span className="num">{s?.detected ?? '·'}</span>
          </button>
          <button className={`tab${tab === 1 ? ' active' : ''}`} type="button" role="tab" aria-selected={tab === 1} data-testid="mcp-tab-1" onClick={() => setTab(1)}>服务端与诊断</button>
        </div>

        <div hidden={tab !== 0}>
          <McpClientsPanel variant="page" onSummary={setSum} apiRef={apiRef} />
        </div>

        <div hidden={tab !== 1}>
          <div className="conn-layout">
            <div className="stack">
              <section className="card" data-testid="mcp-readout">
                <div className="card-hd">
                  <h2>本机 MCP 服务端</h2>
                  <span className={`badge ${s?.serverOk ? 'ok' : s?.serverOk === false ? 'bad' : ''}`}>{s?.serverOk === null || s?.serverOk === undefined ? '未实测' : s.serverOk ? '运行中' : '不可达'}</span>
                  <span className="right mini">{s?.endpoint ?? '端点未取数'}</span>
                </div>
                <div className="card-bd">
                  <div className="endpoint"><span>{s?.endpoint ?? '未取数'}</span><span className="right"><button className="btn xs" type="button" disabled={!s?.endpoint} onClick={() => { void navigator.clipboard?.writeText(s?.endpoint ?? ''); }}>复制</button></span></div>
                  <div className="mini-stats" style={{ marginTop: 8 }}>
                    <div className="mini-stat"><span>端口</span><b>{port}</b></div>
                    <div className="mini-stat"><span>工具清单</span><b>{typeof s?.serverTools === 'number' ? `${s.serverTools} 个` : '未取数'}</b></div>
                    <div className="mini-stat"><span>最近实测</span><b>{clock(s?.liveAt)}</b></div>
                  </div>
                  <div className="note" style={{ marginTop: 7 }}>只监听本机回环地址；令牌只写入客户端配置，不回显完整值。</div>
                </div>
              </section>

              <section className="card">
                <div className="card-hd"><h2>接入状态总览</h2><span className="badge">{s ? s.detected : '未取数'} 个</span><span className="right mini">按真实配置与实测归类</span></div>
                <div className="card-bd">
                  <div className="state-board">
                    {stateCounts.map(([label, n, cls]) => (
                      <div className={`state-cell${cls ? ` ${cls}` : ''}`} key={label}><span>{label}</span><b>{n}</b></div>
                    ))}
                  </div>
                </div>
              </section>

              <section className="card" data-testid="mcp-diagnostics">
                <div className="card-hd"><h2>诊断</h2><span className="badge">最近 20 条</span><span className="right mini">本机真实观测</span></div>
                <div className="card-bd">
                  {diagnostics.length > 0 ? diagnostics.map((e) => (
                    <div className="diag-row" key={`${e.at}-${e.code}-${e.label}`}>
                      <span className={`badge ${e.status === 'ok' ? 'ok' : e.status === 'bad' ? 'bad' : 'warn'}`}>{e.code}</span>
                      <span>{e.label}</span>
                      <b>{clock(e.at)}</b>
                    </div>
                  )) : <div className="note">暂无实测记录。点「重新扫描」采集。</div>}
                  {scanned && errCount === 0 && diagnostics.length === 0 && <div className="note">本次扫描未发现配置异常。</div>}
                </div>
              </section>
            </div>

            <aside className="rail">
              <section className="card">
                <div className="card-hd"><h2>接入顺序</h2></div>
                <div className="card-bd">
                  <div className="pipeline" style={{ gridTemplateColumns: 'minmax(0,1fr)' }}>
                    <div className="step done"><div className="n">1</div><b>扫描本机配置</b><span>识别客户端与现有条目</span></div>
                    <div className="step done"><div className="n">2</div><b>增量写入</b><span>只新增 memagent，不动其他服务器</span></div>
                    <div className="step cur"><div className="n">3</div><b>实测工具清单</b><span>200 且工具数 &gt; 0 才算连通</span></div>
                  </div>
                </div>
              </section>

              <section className="card" data-testid="mcp-events">
                <div className="card-hd"><h2>最近事件</h2><span className="badge">{events.length}</span></div>
                <div className="card-bd">
                  {events.length > 0 ? events.map((e) => (
                    <div className="diag-row" key={`${e.at}-${e.code}-${e.label}`}>
                      <span className={`badge ${e.status === 'ok' ? 'ok' : e.status === 'bad' ? 'bad' : 'warn'}`}>{e.code}</span>
                      <span>{e.label}</span>
                      <b>{clock(e.at)}</b>
                    </div>
                  )) : <div className="note">暂无写入或状态变更事件。</div>}
                </div>
              </section>

              <section className="card">
                <div className="card-hd"><h2>错误码</h2><span className={`badge ${errCount ? 'warn' : 'ok'}`}>{errCount}</span></div>
                <div className="card-bd">
                  {s?.invalid ? <div className="diag-row"><span className="badge bad">解析</span><span>{s.invalid} 个配置文件无法解析</span></div> : null}
                  {s?.conflict ? <div className="diag-row"><span className="badge bad">CONFLICT</span><span>{s.conflict} 个同名条目指向其它端点</span></div> : null}
                  {s?.missingAuth ? <div className="diag-row"><span className="badge warn">401</span><span>{s.missingAuth} 个客户端缺令牌</span></div> : null}
                  {s?.failed ? <div className="diag-row"><span className="badge bad">LIVE</span><span>{s.failed} 个客户端实测失败</span></div> : null}
                  {!scanned && <div className="note">尚未扫描，异常数未知；0 不代表正常。</div>}
                  {scanned && !errCount && <div className="note">本次扫描未发现配置异常。</div>}
                </div>
              </section>

              <section className="card">
                <div className="card-hd"><h2>配置漂移</h2><span className={`badge ${s?.drift?.length ? 'warn' : 'ok'}`}>{s?.drift?.length ?? 0}</span></div>
                <div className="card-bd">
                  {s?.drift?.length ? s.drift.map((id) => <div className="diag-row" key={id}><span className="badge warn">DRIFT</span><span>{id} 的配置在写入后被外部改动</span></div>) : <div className="note">未发现外部改写。</div>}
                </div>
              </section>
            </aside>
          </div>
        </div>
      </div>
    </div>
  );
}
