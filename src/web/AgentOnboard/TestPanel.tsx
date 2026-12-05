// 接入测试面板（规格 T8 / AC-003.8 · R7 必记 request_id · 注入预览）
// 真实化：只有拿到后端回执才显示可点击 request_id；后端不可达/未测试如实标注，不伪造回执。
import type { UiAgentCard } from '../../types/agentOnboard.ts';

export interface TestEvidence {
  /** 后端真实回执的 request_id（R7）；后端不可达时为 null */
  rid?: string | null;
  /** 真实注入预览（账本 top5）；账本为空 → null */
  inject?: { count: number; tokens: number } | null;
  /** 后端不可达 → 本地未验证 */
  local?: boolean;
  /** 本次真实探测是否通过（缺省 = 未知） */
  ok?: boolean;
  /** 本次探测真实耗时（ms） */
  rtt?: number;
  /** 未通过/不可达的真实原因 */
  reason?: string;
}

interface Props {
  agent: UiAgentCard;
  /** 注入预览条（点击「测试接入」后显示） */
  injectVisible: boolean;
  /** 本次测试的真实回执（无 → 如实标注未测试/未验证） */
  evidence?: TestEvidence;
  /** request_id 点击 → 跳审计页（18.2-E） */
  onRidClick: (agentName: string, rid?: string) => void;
}

export function TestPanel({ agent, injectVisible, evidence, onRidClick }: Props) {
  const rid = evidence?.rid ?? '';
  const reason = evidence?.reason ?? '';
  const label = !evidence
    ? '尚未测试 · 点「测试接入」'
    : rid
      ? rid
      : evidence.local
        ? '后端不可达 · 本次未验证'
        : '未生成审计回执 · 本次未验证';
  const clickable = !!rid;
  const showReason = !!evidence && !!reason && evidence.ok !== true;
  const inject = evidence?.inject;
  const result = !evidence
    ? { text: '尚未测试', cls: '' }
    : evidence.ok
      ? { text: `通过${typeof evidence.rtt === 'number' ? ` · ${evidence.rtt}ms` : ''}`, cls: 'ok' }
      : { text: '未通过', cls: 'warn' };
  return (
    <div className="test" data-test>
      <div className="config-row">
        <span>结果</span>
        <span className="right"><span className={`badge ${result.cls}`}>{result.text}</span></span>
      </div>
      <div className="config-row">
        <span>审计回执</span>
        <span className="right">
          <span
            className={`rid mono mini${clickable ? '' : ' rid-muted'}`}
            data-rid
            data-rid-live={clickable ? 'true' : 'false'}
            title={clickable ? '点击到审计页定位本次 request_id' : '尚未拿到后端回执，不能定位审计'}
            onClick={clickable ? () => onRidClick(agent.name, rid) : undefined}
          >
            {label}
          </span>
        </span>
      </div>
      <div className="config-row">
        <span>注入预览</span>
        <span className="right">
          <span className="mini" data-inject style={injectVisible ? undefined : { display: 'none' }}>
            {inject
              ? `${inject.count} 条 · 约 ${inject.tokens} 词元`
              : '账本暂无可注入记忆'}
          </span>
        </span>
      </div>
      {showReason ? <div className="test-reason" data-test-reason>原因：{reason}</div> : null}
      <div className="test-hint" data-test-hint>
        测试只验本机安装痕迹；MCP 连通以「MCP 接入」页实测为准。
      </div>
    </div>
  );
}
