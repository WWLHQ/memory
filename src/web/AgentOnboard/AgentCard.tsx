// 单家宿主 Agent 接入卡片（设计稿右栏 1:1：身份 + 四块指标 + 分区配置 + 操作钮）。
// 真实口径：安装痕迹命中（install）与 MCP 实测连通（tools/list）分开显示，绝不把「已安装」写成「已连通」。
import type { UiAgentCard, AgentRealStats } from '../../types/agentOnboard.ts';
import type { Form } from '../../types/agentOnboard.ts';
import { McpToolConfig, toolRef } from './McpToolConfig.tsx';
import { ChannelConfig } from './ChannelConfig.tsx';
import { IsolationConfig } from './IsolationConfig.tsx';
import { KeyMgmt } from './KeyMgmt.tsx';
import { TestPanel, type TestEvidence } from './TestPanel.tsx';

/** 相对时间（真实 lastRotateAt / lastTestAt 展示用） */
function formatAgo(ts: number): string {
  const s = Math.floor((Date.now() - ts) / 1000);
  if (s < 60) return '刚刚';
  if (s < 3600) return `${Math.floor(s / 60)} 分钟前`;
  if (s < 86400) return `${Math.floor(s / 3600)} 小时前`;
  return `${Math.floor(s / 86400)} 天前`;
}

/** 本机时区 HH:mm（秒不展示，避免同一次扫描的同一秒被误读成逐家独立时间） */
function fmtClock(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}`;
}

function fmtMs(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`;
}

function initials(name: string): string {
  return name.replace(/[^A-Za-z\u4e00-\u9fa5]/g, '').slice(0, 2).toUpperCase() || 'AG';
}

export interface AgentCardProps {
  agent: UiAgentCard;
  /** R4 违规提示文案（空 = 无违规） */
  error: string;
  /** 熔断 OPEN → 禁测试 */
  testDisabled: boolean;
  /** R4 违规 → 禁保存 */
  saveDisabled: boolean;
  /** 点击「测试接入」后显示注入预览 */
  injectVisible: boolean;
  onToolChange: (tool: 'recall' | 'write' | 'pref', checked: boolean) => void;
  onIsoChange: (key: 'projShare' | 'prefCross', checked: boolean) => void;
  onChanChange: (ch: 'webhook' | 'api', checked: boolean) => void;
  onAct: (act: 'test' | 'rotate' | 'save') => void;
  onRidClick: (agentName: string, rid?: string) => void;
  /** 吊销（撤销自动绑定，写审计 unbound）；容器对任何已建档卡片都传入 */
  onRevoke?: () => void;
  /** 是否有可写的 MCP 配置面；false = 纯文案接入（缺省 true，保持既有契约） */
  mcpCapable?: boolean;
  /** 真实统计（接入后端审计 + 本机探测）；传入即启用真实口径，无数据显「未取数」。 */
  stats?: AgentRealStats;
  /** 本次测试的真实回执（真实 rid + 账本注入预览）；缺省 → 如实显示「尚未测试」。 */
  testEvidence?: TestEvidence;
  /** 真实探测失败原因（服务层 lastTest）；降级告警如实展示，不冒充熔断文案。 */
  failureReason?: string;
  /** 真实租户覆盖（来自 TenantContext）；传入则覆盖卡片 tenant 字段。 */
  tenantOverride?: string;
  /** 详情栏只展示当前选中的一张；其余仍挂载（保留真实状态与既有测试契约）。 */
  hidden?: boolean;
}

/** 状态徽标：安装命中与 MCP 连通分开；未验证就明说未验证。
 *  mcpCapable=false（没有可写的 MCP 配置面）→ 如实写「仅文案」，不再误导成「待验证」。 */
export function statusOf(a: UiAgentCard, mcpCapable = true): { text: string; cls: string } {
  if (a.circuit === 'OPEN') return { text: '熔断中', cls: 'bad' };
  if (a.circuit === 'HALF_OPEN') return { text: '半开探测中', cls: 'warn' };
  if (a.state === 'degraded') return { text: '已降级', cls: 'warn' };
  if (a.mcp?.checked) return a.mcp.ok
    ? { text: 'MCP 已连通', cls: 'ok' }
    : { text: 'MCP 未连通', cls: 'warn' };
  if (a.installHit || a.state === 'connected') {
    return mcpCapable
      ? { text: '已安装 · 连通未验证', cls: '' }
      : { text: '已安装 · 仅文案（无 MCP）', cls: 'muted' };
  }
  return { text: '未配置', cls: '' };
}

export function AgentCard(props: AgentCardProps) {
  const { agent: a, error, testDisabled, saveDisabled, injectVisible, stats: st, tenantOverride } = props;
  const badge = statusOf(a, props.mcpCapable !== false);
  const tests = st?.tests ?? 0;
  const passed = st?.passed ?? 0;
  const successPct = tests > 0 ? (passed / tests) * 100 : null;
  const success = successPct != null ? `${Math.round(successPct)}%` : '未取数';
  const rtt = st?.avgRtt ?? st?.lastRtt;
  const latency = rtt != null ? fmtMs(rtt) : '未取数';
  const lastAt = st?.lastTestAt;
  const lastOk = st?.lastTestOk ?? (props.failureReason ? false : undefined);
  const keyTail = a.key.tail || (a.key.mask?.match(/([0-9A-Za-z]{4})$/)?.[1] ?? '');
  const credential = !!keyTail || !!a.key.rotatedAt || (!!a.key.last && !['未记录', '未配置', '已吊销'].includes(a.key.last));
  const keyMask = keyTail ? `•••• ${keyTail}` : '统一令牌';
  const keyLast = st?.lastRotateAt != null
    ? formatAgo(st.lastRotateAt)
    : a.key.rotatedAt != null
      ? formatAgo(a.key.rotatedAt)
      : a.key.last || '未记录';
  const staleDays = st?.lastRotateAt != null
    ? Math.floor((Date.now() - st.lastRotateAt) / 86_400_000)
    : null;
  const mcpFail = a.mcp?.checked && !a.mcp.ok;
  const installed = a.installHit || a.state === 'connected';

  return (
    <section className="af-panel" data-agent={a.name} hidden={props.hidden}>
      <div className="af-ph">
        <h3>{a.name}</h3>
        <span className={`af-badge ${badge.cls}`} data-testid={`agent-badge-${a.name}`}>{badge.text}</span>
      </div>
      <div className="af-pb">
        <div className="detail-ident">
          <div className="agent-logo">{initials(a.name)}</div>
          <div style={{ minWidth: 0 }}>
            <h2>{a.name}</h2>
            <div className="sub">{tenantOverride ?? a.tenant}</div>
          </div>
        </div>

        <div className="detail-metrics">
          <div className="m">
            <span>探测通过率</span>
            <b className={successPct != null && successPct < 95 ? 'warn' : ''} data-testid={`detail-success-${a.name}`}>{success}<em>{tests > 0 ? `${passed}/${tests}` : '无样本'}</em></b>
          </div>
          <div className="m">
            <span>平均耗时</span>
            <b className={rtt != null && rtt > 5000 ? 'warn' : ''}>{latency}<em>{tests > 0 ? `${tests} 次` : '未取数'}</em></b>
          </div>
          <div className="m">
            <span>最近检测</span>
            <b data-testid={`agent-lasttest-${a.name}`}>{lastAt ? fmtClock(lastAt) : '未取数'}<em>{lastOk === undefined ? '' : lastOk ? 'ok' : 'fail'}</em></b>
          </div>
          <div className="m">
            <span>凭据</span>
            <b data-mask>{keyMask}<em>{credential ? keyLast : '无逐卡密钥'}</em></b>
          </div>
        </div>

        {(a.circuit === 'OPEN' || props.failureReason || mcpFail) && (
          <div className="af-alert warn" role="alert" data-testid={`agent-degraded-${a.name}`}>
            {a.circuit === 'OPEN'
              ? `主通道 Webhook 熔断，已降级为仅补偿通道${props.failureReason ? `：${props.failureReason}` : ''}`
              : props.failureReason
                ? `最近检测未通过：${props.failureReason}`
                : `MCP 实测未连通：${a.mcp?.reason ?? '原因未记录'}`}
          </div>
        )}
        {error && <div className="af-alert bad" role="alert" data-err>{error}</div>}

        <div className="config-sec">
          <h4>MCP 工具 <span className="hint">仅档案，执行端未按 Agent 禁用</span></h4>
          <McpToolConfig tools={a.tools} onChange={props.onToolChange} />
        </div>

        <div className="config-sec">
          <h4>隔离与采集</h4>
          <IsolationConfig iso={a.iso} onChange={props.onIsoChange} />
          <ChannelConfig chan={a.chan} onChange={props.onChanChange} />
        </div>

        <div className="config-sec">
          <h4>密钥</h4>
          <KeyMgmt apiKey={{ ...a.key, mask: keyMask, last: keyLast }} staleDays={staleDays} />
        </div>

        <div className="config-sec">
          <h4>最近一次测试</h4>
          <TestPanel agent={a} injectVisible={injectVisible} evidence={props.testEvidence} onRidClick={props.onRidClick} />
        </div>

        <div className="detail-actions">
          <button
            className="btn sm primary"
            data-act="test"
            disabled={testDisabled}
            title={testDisabled ? '熔断 OPEN 已停止主通道' : '检测本机安装痕迹；MCP 连通以 MCP 接入页实测为准'}
            onClick={() => props.onAct('test')}
          >
            测试接入
          </button>
          <button className="btn sm" data-act="rotate" onClick={() => props.onAct('rotate')}>轮换密钥</button>
          <span className="right">
            <button className="btn sm" data-act="save" disabled={saveDisabled} onClick={() => props.onAct('save')}>保存</button>
            {props.onRevoke && (
              <button className="btn sm ghost" data-act="unbind" onClick={props.onRevoke}>吊销</button>
            )}
          </span>
        </div>

        {installed && !a.mcp?.checked && (
          <p className="af-note" data-mcp-unverified>
            {props.mcpCapable === false
              ? '该 Agent 没有可写的 MCP 配置（仅文案接入），无法实测 tools/list；本卡不会再显示「待验证」。'
              : '已命中安装痕迹；MCP 连通未验证（以「MCP 接入」页的实测 tools/list 为准）。'}
          </p>
        )}
      </div>
    </section>
  );
}

// re-export 供容器层做工具归一化（原型 pref 可能是布尔 false）
export { toolRef };
export type { Form };
