// 网页端接入页（2026-11-19 新增；2026-11-22 按真实使用场景重排）
//
// 版式对齐概览页：顶部摘要读数条 + af-panel 三列网格（宽项跨列）。
// 分组：导入入口 / 导入结果与去重 / 来源与最近导入时间 / 导出卡；
// 读数全部来自 WebchatAutoCard 上报的主进程真值（onSummary），取不到就写未采样/不可用并给原因。
// 原有自动采集与导出卡的全部控件（站点、周期、每轮条数、登录窗、立即采一轮、补齐历史、导出目录、
// 插件安装、体检、清理）一个未删，深链 tab 参数不涉及本页。
import { useState } from 'react';
import { useHostTheme } from '../shared/hostTheme.ts';
import { WebchatAutoCard, type WebchatAutoSummary } from './WebchatAutoCard.tsx';
import { WebChatExportCard } from '../AgentOnboard/WebChatExportCard.tsx';
import '../shared/afPage.css';
import '../shared/connPage.css';

/** 时间显示：无值写人话，不用破折号冒充读数 */
function fmt(ts: number | null): string {
  if (!ts) return '还没有采过';
  return new Date(ts).toLocaleString('zh-CN', { hour12: false });
}

/** 页面级动作 = 真点下方卡片里的真实按钮（不复制业务逻辑，回执由卡片原样显示） */
function clickIn(testid: string) {
  document.querySelector<HTMLButtonElement>(`[data-testid="${testid}"]`)?.click();
}

export function WebOnboardPage() {
  useHostTheme();
  const [sum, setSum] = useState<WebchatAutoSummary | null>(null);
  const s = sum;
  const [tab, setTab] = useState(0);
  const need = s ? s.needRelogin + s.failed : 0;
  const okSites = s ? Math.max(0, s.sites - need) : null;
  const runTop = () => {
    setTab(0);
    setTimeout(() => clickIn('wa-run-btn'), 80);
  };
  const panes: Array<{ key: 'auto' | 'sites' | 'import' | 'export'; label: string; num?: number }> = [
    { key: 'auto', label: '自动采集', num: s?.sites },
    { key: 'sites', label: '站点', num: s?.sites },
    { key: 'import', label: '导入记录', num: s?.exported },
    { key: 'export', label: '导出与修复' },
  ];

  return (
    <div className="cn-page" data-testid="webonboard-page">
      <div className="page">
        <div className="page-head" data-testid="webonboard-head">
          <div>
            <h1>网页端接入</h1>
            <div className="page-sub">
              <span className={`live${s?.available ? '' : ' bad'}`} />
              <b>{s?.sites ?? '未取数'}</b> 个站点已启用
              <span className="sep" />
              <b>{okSites ?? '未取数'}</b> 个正常
              <span className="sep" />
              <b>{s?.needRelogin ?? '未取数'}</b> 个需重新登录
              <span className="sep" />
              本轮新增 <b>{s?.exported ?? '未取数'}</b> 条
            </div>
            <div className="lead">从网页对话采集到本地记忆；采集走真实浏览器，失败会停下并说明原因。</div>
          </div>
          <div className="ph-actions">
            <button className="btn" type="button" data-testid="webonboard-refresh" onClick={() => window.location.reload()}>刷新状态</button>
            <button className="btn primary" type="button" data-testid="webonboard-run-top" disabled={!s?.available || s?.running} onClick={runTop}>立即采集</button>
          </div>
        </div>

        <div className="kpis" data-testid="webonboard-summary">
          <div className="kpi">
            <div className="k">启用站点</div>
            <div className="v">{s?.sites ?? '未取数'}{s && <em>个</em>}</div>
            <div className="d">内置与自定义站点合计</div>
          </div>
          <div className="kpi">
            <div className="k">正常</div>
            <div className="v">{okSites ?? '未取数'}{okSites !== null && okSites !== undefined && <em>个</em>}</div>
            <div className="d">{s?.available ? '最近一轮无登录失效' : '非桌面宿主 · 采集不可用'}</div>
          </div>
          <div className={`kpi${need ? ' warn' : ''}`}>
            <div className="k">需登录</div>
            <div className="v">{s?.needRelogin ?? '未取数'}{s && <em>个</em>}</div>
            <div className="d">{s?.failures.length ? s.failures.map((f) => f.label).join('、') : '没有登录失效站点'}</div>
          </div>
          <div className="kpi">
            <div className="k">本轮新增</div>
            <div className="v">{s?.exported ?? '未取数'}{s && <em>条</em>}</div>
            <div className="d">跳过 {s?.skipped ?? 0} 条重复 · 待重试 {s?.missing ?? 0} 条</div>
          </div>
        </div>

        {need > 0 && (
          <div className="notice warn" data-testid="webonboard-issues">
            <span className="ni">!</span>
            <div><b>{need} 个站点需要处理。</b>登录失效或采集失败会停下并保留原因，不会写「已同步」。</div>
            <div className="right">
              <button className="btn xs" type="button" data-testid="webonboard-clear-issues" onClick={() => clickIn('wa-clear-issues-btn')}>一键修复异常</button>
            </div>
          </div>
        )}
        {s?.error && <div className="notice err" data-testid="webonboard-err"><span className="ni">!</span><div>主进程错误：{s.error}</div></div>}
        {s?.dirError && <div className="notice err" data-testid="webonboard-dir-err"><span className="ni">!</span><div>导出目录：{s.dirError}</div></div>}

        <div className="tabs" role="tablist">
          {panes.map((p, i) => (
            <button
              key={p.key} type="button" role="tab" aria-selected={tab === i}
              className={`tab${tab === i ? ' active' : ''}`} data-testid={`webonboard-tab-${i}`}
              onClick={() => setTab(i)}
            >
              {p.label}{p.num !== undefined && <span className="num">{p.num ?? '·'}</span>}
            </button>
          ))}
        </div>

        <div hidden={tab !== 0}>
          <WebchatAutoCard onSummary={setSum} pane="auto" />
        </div>
        <div hidden={tab !== 1}>
          <WebchatAutoCard onSummary={setSum} pane="sites" />
        </div>
        <div hidden={tab !== 2}>
          <WebchatAutoCard onSummary={setSum} pane="import" />
        </div>
        <div hidden={tab !== 3}>
          <div className="wa-grid">
            <div className="stack">
              <div data-testid="webonboard-group-export">
                <div className="card" data-testid="webchat-export-card-wrap">
                  <WebChatExportCard />
                </div>
              </div>
              <section className="card">
                <div className="card-hd"><h2>完整性核对</h2><span className="badge">真实回执</span><span className="right mini">写入后可在层级页查看来源</span></div>
                <div className="card-bd">
                  <div className="diag-row"><span className="badge">目录</span><span>{s?.dir ?? '未读取'}</span><b>{s?.dirError ? '不可写' : '可写'}</b></div>
                  <div className="diag-row"><span className="badge">最近导入</span><span>{s?.lastAt ? fmt(s.lastAt) : '还没有采过'}</span><b>{s?.exported ?? '未取数'} 条</b></div>
                  <div className="diag-row"><span className="badge">去重</span><span>导出目录已有同名会话跳过</span><b>{s?.skipped ?? 0} 条</b></div>
                  <div className="note" style={{ marginTop: 7 }}>只清理已成功导入的旧 JSON，不碰原始对话与记忆账本。</div>
                </div>
              </section>
            </div>
            <aside className="rail">
              <section className="card">
                <div className="card-hd"><h2>导出目录</h2><span className={`badge ${s?.dir && !s?.dirError ? 'ok' : 'warn'}`}>{s?.dir && !s?.dirError ? '可写' : '未确认'}</span></div>
                <div className="card-bd">
                  <div className="endpoint"><span>{s?.dir ?? '未读取'}</span></div>
                  <dl className="kv" style={{ marginTop: 7 }}>
                    <dt>待处理</dt><dd>由导出卡回执给出</dd>
                    <dt>最近写入</dt><dd>{s?.lastAt ? fmt(s.lastAt) : '还没有采过'}</dd>
                    <dt>本轮新增</dt><dd>{s?.exported ?? 0} 条</dd>
                  </dl>
                  <div className="row" style={{ marginTop: 8 }}>
                    <button className="btn sm" type="button" data-testid="webonboard-open-dir" disabled={!s?.available || !s?.dir} onClick={() => clickIn('wa-export-dir-open')}>打开导出目录</button>
                  </div>
                </div>
              </section>
              <section className="card">
                <div className="card-hd"><h2>修复建议</h2></div>
                <div className="card-bd">
                  <dl className="kv"><dt>缺时间</dt><dd>扩展重新导出，保留原始时间</dd><dt>缺角色</dt><dd>检查站点选择器</dd><dt>ID 冲突</dt><dd>不合并，转为人工确认</dd></dl>
                </div>
              </section>
            </aside>
          </div>
        </div>
      </div>
    </div>
  );
}
