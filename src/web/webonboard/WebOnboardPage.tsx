// AI 助手接入页（2026-11-19 新增时名「网页端接入」；2026-12-13 用户要求更名「AI 助手接入」；2026-11-22 按真实使用场景重排）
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
import { ExportRepairPanel } from './ExportRepairPanel.tsx';
import { DesktopAppsCard } from './DesktopAppsCard.tsx';
import '../shared/afPage.css';
import '../shared/connPage.css';

/** 页面级动作 = 真点下方卡片里的真实按钮（不复制业务逻辑，回执由卡片原样显示） */
function clickIn(testid: string) {
  document.querySelector<HTMLButtonElement>(`[data-testid="${testid}"]`)?.click();
}

export function WebOnboardPage() {
  useHostTheme();
  const [sum, setSum] = useState<WebchatAutoSummary | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const s = sum;
  const live = s?.available === true;
  const [tab, setTab] = useState(0);
  const need = s ? s.needRelogin + s.failed : 0;
  const okSites = live && s ? Math.max(0, s.sites - need) : null;
  const needLabels = s?.needReloginLabels ?? [];
  const runTop = () => {
    setTab(0);
    setTimeout(() => clickIn('wa-run-btn'), 80);
  };
  // 缺角色 → 跳到自动采集页签并定位站点选择器配置
  const checkSelectors = () => {
    setTab(0);
    setTimeout(() => document.querySelector('[data-testid="wa-sites"]')?.scrollIntoView({ behavior: 'smooth' }), 80);
  };
  // 2026-12-10 用户要求：插件导出设置独立成页签，自带插件导出卡不再挤在「导出与修复」里
  const panes: Array<{ key: 'auto' | 'sites' | 'import' | 'export' | 'plugin' | 'apps'; label: string; num?: number }> = [
    { key: 'auto', label: '自动采集', num: live ? s?.sites : undefined },
    { key: 'sites', label: '站点', num: live ? s?.sites : undefined },
    { key: 'import', label: '导入记录', num: live ? s?.exported : undefined },
    { key: 'export', label: '导出与修复' },
    { key: 'plugin', label: '插件导出设置' },
    // 2026-12-12：聊天桌面端不属 Agent 接入，统一放这里如实展示（不建 Agent 卡）
    { key: 'apps', label: 'APP' },
  ];

  return (
    <div className="cn-page" data-testid="webonboard-page">
      <div className="page">
        <div className="page-head" data-testid="webonboard-head">
          <div>
            <h1>AI 助手接入</h1>
            <div className="page-sub">
              <span className={`live${s?.available ? '' : ' bad'}`} />
              <b>{live ? s?.sites : '未取数'}</b> 个站点已启用
              <span className="sep" />
              <b>{okSites ?? '未取数'}</b> 个正常
              <span className="sep" />
              <b>{live ? s?.needRelogin : '未取数'}</b> 个需重新登录
              <span className="sep" />
              本轮新导出 <b>{live ? s?.exported : '未取数'}</b> 个会话文件
            </div>
            <div className="lead">AI 助手对话 → 本地记忆；失败即停。</div>
          </div>
          <div className="ph-actions">
            <button className="btn" type="button" data-testid="webonboard-refresh" onClick={() => setReloadKey((k) => k + 1)}>刷新状态</button>
            <button className="btn primary" type="button" data-testid="webonboard-run-top" disabled={!s?.available || s?.running} onClick={runTop}>立即采集</button>
          </div>
        </div>

        <div className="kpis" data-testid="webonboard-summary">
          <div className="kpi">
            <div className="k">启用站点</div>
            <div className="v">{live ? s?.sites : '未取数'}{live && <em>个</em>}</div>
            <div className="d">{live ? '内置与自定义合计' : '宿主未连接 · 采集不可用'}</div>
          </div>
          <div className="kpi">
            <div className="k">正常</div>
            <div className="v">{okSites ?? '未取数'}{okSites !== null && <em>个</em>}</div>
            <div className="d">{live ? '按最近一轮结果推算' : '未连接宿主'}</div>
          </div>
          <div className={`kpi${need ? ' warn' : ''}`}>
            <div className="k">需登录</div>
            <div className="v">{live ? s?.needRelogin : '未取数'}{live && <em>个</em>}</div>
            <div className="d">{live ? (needLabels.length ? needLabels.join('、') : '没有登录失效站点') : '未连接宿主'}</div>
          </div>
          <div className="kpi">
            <div className="k">本轮新导出文件</div>
            <div className="v">{live ? s?.exported : '未取数'}{live && <em>个</em>}</div>
            <div className="d">{live ? `仅指导出会话文件，不等于记忆入库 · 跳过 ${s?.skipped ?? 0} 条重复 · 待重试 ${s?.missing ?? 0} 条` : '未连接宿主'}</div>
          </div>
        </div>

        {need > 0 && (
          <div className="notice warn" data-testid="webonboard-issues">
            <span className="ni">!</span>
            <div><b>{need} 个站点需要处理。</b>登录失效或采集失败：已停，原因见站点。</div>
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
          <WebchatAutoCard key={`auto-${reloadKey}`} onSummary={setSum} pane="auto" />
        </div>
        <div hidden={tab !== 1}>
          <WebchatAutoCard key={`sites-${reloadKey}`} onSummary={setSum} pane="sites" />
        </div>
        <div hidden={tab !== 2}>
          <WebchatAutoCard key={`import-${reloadKey}`} onSummary={setSum} pane="import" />
        </div>
        <div hidden={tab !== 3}>
          <ExportRepairPanel active={tab === 3} summary={sum} onCheckSelectors={checkSelectors} />
        </div>
        {/* 插件导出设置：自带插件导出卡独立页签（2026-12-10 用户要求） */}
        <div hidden={tab !== 4} data-testid="webonboard-pane-plugin">
          <div data-testid="webonboard-group-export">
            <div className="card" data-testid="webchat-export-card-wrap">
              <WebChatExportCard />
            </div>
          </div>
        </div>
        {/* APP：聊天类桌面端（非 Agent）真实安装状态，2026-12-12 用户口径 */}
        <div hidden={tab !== 5} data-testid="webonboard-pane-apps">
          <DesktopAppsCard />
        </div>
      </div>
    </div>
  );
}
