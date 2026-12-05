// 隔离粒度配置行（规格 19.4 · R1 project_id 共享 / user_id 偏好跨项目）
// 仅保存策略档案；执行端尚未按 Agent 强制，文案不得写成「已隔离」。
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
          <label className="sw" title="仅保存接入档案">
            <input type="checkbox" className="af-switch" data-iso="projShare" checked={iso.projShare} onChange={(e) => onChange('projShare', e.target.checked)} />
          </label>
        </span>
      </div>
      <div className="config-row">
        <span>偏好跨项目</span>
        <span className="right">
          <label className="sw" title="仅保存接入档案">
            <input type="checkbox" className="af-switch" data-iso="prefCross" checked={iso.prefCross} onChange={(e) => onChange('prefCross', e.target.checked)} />
          </label>
        </span>
      </div>
    </>
  );
}
