// 密钥管理行（规格 T7 / §4 · R5 恒脱敏不回显 / R6 轮换宽限 24h / 超 90 天告警）
// 真实化：mask/last 由容器层从后端回执与审计计算传入；无尾号不显示「已配置」。
import type { UiKey } from '../../types/agentOnboard.ts';

interface Props {
  apiKey: UiKey;
  /** 距上次轮换的真实天数；null/缺省 → 无告警 */
  staleDays?: number | null;
}

export function KeyMgmt({ apiKey, staleDays }: Props) {
  return (
    <>
      <div className="config-row">
        <span>接口密钥</span>
        <span className="right">
          <span className="badge acc" data-mask>{apiKey.mask}{apiKey.rotated ? '（新）' : ''}</span>
          <span className="mini">宽限 {apiKey.grace}h · 上次 {apiKey.last}</span>
        </span>
      </div>
      {typeof staleDays === 'number' && staleDays > 90 ? (
        <div className="config-row"><span>轮换提醒</span><span className="right"><span className="badge warn">超 90 天未轮换</span></span></div>
      ) : null}
    </>
  );
}
