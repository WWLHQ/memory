// MCP 接入页（2026-11-21 新增；2026-11-22 按真实使用场景重排）
//
// 职责：承载 MCP 客户端接入状态面板（自 Agent 接入页整块迁入，避免两处重复展示）。
// 版式对齐概览页：顶部摘要读数条 + af-panel 三列网格（宽项跨列），按
// 「接入状态 / 服务端监听与端口 / 扫描探测结果 / 客户端清单 / 错误码」分组。
// 数据口径与迁入前完全一致：全部来自主进程 mcp:clients 真扫（onSummary 上报），
// 无宿主桥时如实降级，绝不伪造「已接入」。
import { useState } from 'react';
import { useHostTheme } from '../shared/hostTheme.ts';
import { McpClientsPanel, type McpSummary } from '../AgentOnboard/McpClientsPanel.tsx';
import '../AgentOnboard/theme.css';
import '../shared/afPage.css';
import '../shared/connPage.css';

function clock(ts: number | null): string {
  if (!ts) return '尚未扫描';
  return new Date(ts).toLocaleTimeString('zh-CN', { hour12: false });
}

export function McpPage() {
  useHostTheme();
  const [sum, setSum] = useState<McpSummary | null>(null);
  const s = sum;
  const errCount = s ? s.missingAuth + s.conflict + s.invalid + s.failed : 0;

const [tab, setTab] = useState(0);
  const stateCounts: Array<[string, number, string]> = [
    ['已接入', s?.wired ?? 0, 'ok'],
    ['缺令牌', s?.missingAuth ?? 0, s?.missingAuth ? 'warn' : ''],
    ['冲突', s?.conflict ?? 0, s?.conflict ? 'bad' : ''],
    ['无法解析', s?.invalid ?? 0, s?.invalid ? 'bad' : ''],
    ['实测失败', s?.failed ?? 0, s?.failed ? 'bad' : ''],
  ];

  return (
    <div className="cn-page mcp-page" data-testid="mcp-page">
      <div className="page">
        <div className="page-head" data-testid="mcp-head">
          <div>
            <h1>MCP 接入</h1>
            <div className="page-sub">
              <span className={`live${s?.scanError ? ' bad' : ''}`} />
              本机 <b>{s?.installed ?? '未取数'}</b> 个客户端
              <span className="sep" />
              <b>{s?.wired ?? '未取数'}</b> 个配置已写入
              <span className="sep" />
              最近扫描 <b>{clock(s?.scannedAt ?? null)}</b>
            </div>
            <div className="lead">一处管理本机 MCP 客户端：写入现有配置，保留其他条目，再用真实工具清单验证连通。</div>
          </div>
          <div className="ph-actions">
            <button className="btn" type="button" data-testid="mcp-rescan" onClick={() => document.querySelector<HTMLButtonElement>('[data-act="mcp-refresh"]')?.click()}>重新扫描</button>
            <button className="btn primary" type="button" data-testid="mcp-batch" onClick={() => document.querySelector<HTMLButtonElement>('[data-act="mcp-wire-all"]')?.click()}>一键适配待处理</button>
          </div>
        </div>

        <div className="kpis" data-testid="mcp-summary">
          <div className="kpi">
            <div className="k">客户端</div>
            <div className="v">{s?.installed ?? '未取数'}{s && <em>个</em>}</div>
            <div className="d">有配置 / 安装痕迹 / 仅标记</div>
          </div>
          <div className="kpi">
            <div className="k">已写入配置</div>
            <div className="v">{s?.wired ?? '未取数'}{s && <em>个</em>}</div>
            <div className="d">保留原有条目，只增量写入</div>
          </div>
          <div className={`kpi${errCount > 0 ? ' warn' : ''}`}>
            <div className="k">待处理</div>
            <div className="v">{s ? errCount : '未取数'}{s && <em>个</em>}</div>
            <div className="d">缺令牌 {s?.missingAuth ?? 0} · 冲突 {s?.conflict ?? 0} · 解析失败 {s?.invalid ?? 0}</div>
          </div>
          <div className={`kpi${s?.failed ? ' bad' : ''}`}>
            <div className="k">实测失败</div>
            <div className="v">{s?.failed ?? '未取数'}{s && <em>个</em>}</div>
            <div className="d">{s?.serverOk === null || s?.serverOk === undefined ? '服务端未实测' : s.serverOk ? `服务端 HTTP ${s.serverStatus} · ${s.installed - s.failed} 个可用` : `服务端不可达 · HTTP ${s.serverStatus ?? '未取数'}`}</div>
          </div>
        </div>

        {s?.scanError && (
          <div className="notice err" data-testid="mcp-page-scan-error">
            <span className="ni">!</span>
            <div><b>本机扫描失败。</b>{s.scanError}（下方不展示客户端状态，避免把未知当成已接入）</div>
          </div>
        )}

        <div className="tabs" role="tablist">
          <button className={`tab${tab === 0 ? ' active' : ''}`} type="button" role="tab" aria-selected={tab === 0} data-testid="mcp-tab-0" onClick={() => setTab(0)}>
            客户端 <span className="num">{s?.installed ?? '·'}</span>
          </button>
          <button className={`tab${tab === 1 ? ' active' : ''}`} type="button" role="tab" aria-selected={tab === 1} data-testid="mcp-tab-1" onClick={() => setTab(1)}>服务端与诊断</button>
        </div>

        <div hidden={tab !== 0}>
          <div className="mcp-toolbar">
            <div className="chips">
              <span className="chip on">全部 <b>{s?.installed ?? 0}</b></span>
              <span className="chip">已接入 <b>{s?.wired ?? 0}</b></span>
              <span className="chip">待处理 <b>{errCount}</b></span>
            </div>
            <div className="right">
              <span className="badge">12 秒轮询</span>
              <button className="btn sm" type="button" onClick={() => document.querySelector<HTMLButtonElement>('[data-act="mcp-wire-all"]')?.click()}>一键适配待处理</button>
            </div>
          </div>
          <McpClientsPanel onSummary={setSum} />
        </div>

        <div hidden={tab !== 1}>
          <div className="conn-layout">
            <div className="stack">
              <section className="card" data-testid="mcp-readout">
                <div className="card-hd"><h2>本机 MCP 服务端</h2><span className={`badge ${s?.serverOk ? 'ok' : s?.serverOk === false ? 'bad' : ''}`}>{s?.serverOk === null || s?.serverOk === undefined ? '未实测' : s.serverOk ? '运行中' : '不可达'}</span><span className="right mini">{s?.endpoint ?? '端点读取中'}</span></div>
                <div className="card-bd">
                  <div className="endpoint"><span>{s?.endpoint ?? '读取中'}</span><span className="right"><button className="btn xs" type="button" onClick={() => { void navigator.clipboard?.writeText(s?.endpoint ?? ''); }}>复制</button></span></div>
                  <div className="mini-stats" style={{ marginTop: 8 }}>
                    <div className="mini-stat"><span>服务端</span><b className={s?.serverOk === false ? 'bad' : ''}>{s?.serverOk === null || s?.serverOk === undefined ? '未实测' : s.serverOk ? '可用' : '不可达'}</b></div>
                    <div className="mini-stat"><span>HTTP</span><b>{s?.serverStatus ?? '未返回'}</b></div>
                    <div className="mini-stat"><span>最近扫描</span><b>{clock(s?.scannedAt ?? null)}</b></div>
                  </div>
                  <div className="note" style={{ marginTop: 7 }}>只监听本机回环地址；令牌只注入客户端配置，不在页面回显完整值。</div>
                </div>
              </section>

              <section className="card">
                <div className="card-hd"><h2>接入状态总览</h2><span className="right mini">按客户端实测归类，不混用配置状态</span></div>
                <div className="card-bd">
                  <div className="state-board">
                    {stateCounts.map(([label, n, cls]) => (
                      <div className={`state-cell${cls ? ` ${cls}` : ''}`} key={label}><span>{label}</span><b>{n}</b></div>
                    ))}
                  </div>
                </div>
              </section>

              <section className="card">
                <div className="card-hd"><h2>诊断</h2><span className="badge">真实回执</span><span className="right mini">只保留错误码与发生时间</span></div>
                <div className="card-bd">
                  <div className="diag-row"><span className={`badge ${errCount ? 'warn' : 'ok'}`}>{errCount ? '待处理' : '200'}</span><span>{errCount ? `缺令牌 ${s?.missingAuth ?? 0} · 冲突 ${s?.conflict ?? 0} · 解析失败 ${s?.invalid ?? 0} · 实测失败 ${s?.failed ?? 0}` : '本机客户端扫描与实测均无异常'}</span><b>{clock(s?.scannedAt ?? null)}</b></div>
                  <div className="diag-row"><span className={`badge ${s?.serverOk ? 'ok' : 'warn'}`}>{s?.serverStatus ?? '未取数'}</span><span>{s?.serverOk ? '本机 MCP 服务端 tools/list 实测成功' : '本机 MCP 服务端未实测或不可达'}</span><b>{s?.endpoint ?? '未取数'}</b></div>
                  {s?.scanError && <div className="diag-row"><span className="badge bad">扫描</span><span>{s.scanError}</span><b>未取数</b></div>}
                </div>
              </section>
            </div>

            <aside className="rail">
              <section className="card">
                <div className="card-hd"><h2>接入顺序</h2></div>
                <div className="card-bd">
                  <div className="pipeline" style={{ gridTemplateColumns: 'minmax(0,1fr)' }}>
                    <div className="step done"><div className="n">1</div><b>扫描本机配置</b><span>先识别客户端类型与现有条目</span></div>
                    <div className="step done"><div className="n">2</div><b>增量写入</b><span>只新增 memagent，不动其他服务器</span></div>
                    <div className="step cur"><div className="n">3</div><b>实测工具清单</b><span>200 且工具数&gt;0 才算连通</span></div>
                  </div>
                </div>
              </section>
              <section className="card">
                <div className="card-hd"><h2>错误码</h2><span className={`badge ${errCount ? 'warn' : 'ok'}`}>{errCount}</span></div>
                <div className="card-bd">
                  {s?.invalid ? <div className="diag-row"><span className="badge bad">解析</span><span>{s.invalid} 个配置文件无法解析</span></div> : null}
                  {s?.conflict ? <div className="diag-row"><span className="badge bad">CONFLICT</span><span>{s.conflict} 个同名条目指向其它端点</span></div> : null}
                  {s?.missingAuth ? <div className="diag-row"><span className="badge warn">401</span><span>{s.missingAuth} 个客户端缺令牌</span></div> : null}
                  {!errCount && <div className="note">当前没有异常客户端。</div>}
                </div>
              </section>
            </aside>
          </div>
        </div>
      </div>
    </div>
  );
}
