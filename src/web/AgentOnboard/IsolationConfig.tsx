// 隔离粒度配置行（规格 19.4 · R1 project_id 共享 / user_id 偏好跨项目）
// Phase 3：project_share 真正决定「新采集会话」默认 visibility；已有会话不追溯。
// preference_cross_project 仍只保存策略档案，不得写成「已按 Agent 强制执行」。
import type { UiIso } from '../../types/agentOnboard.ts';

interface Props {
  iso: UiIso;
  onChange: (key: 'projShare' | 'prefCross', checked: boolean) => void;
}

export function IsolationConfig({ iso, onChange }: Props) {
  return (
    <>
      <div className="config-row">
        <span>项目内共享</span>
        <span className="right">
          <label className="sw" title="开启：新会话默认项目共享；关闭：新会话默认私有。已采集会话不追溯">
            <input type="checkbox" className="af-switch" data-iso="projShare" checked={iso.projShare} onChange={(e) => onChange('projShare', e.target.checked)} />
          </label>
        </span>
      </div>
      <div className="config-row">
        <span>偏好跨项目</span>
        <span className="right">
          <label className="sw" title="仅保存策略档案；执行端尚未按 Agent 强制">
            <input type="checkbox" className="af-switch" data-iso="prefCross" checked={iso.prefCross} onChange={(e) => onChange('prefCross', e.target.checked)} />
          </label>
        </span>
      </div>
      <div className="note" style={{ marginTop: 6 }}>
        「项目内共享」只影响新采集会话的默认可见性：全部已接入 Agent 开启才默认项目共享，任一关闭则新会话私有；已有会话不追溯。
      </div>
    </>
  );
}
