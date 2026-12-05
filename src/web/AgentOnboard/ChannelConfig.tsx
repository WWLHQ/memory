// 采集通道配置行（规格 T6 / 19.3 · R4 双通道至少开一 + SHA-256 幂等不可关）
import type { UiChan } from '../../types/agentOnboard.ts';

interface Props {
  chan: UiChan;
  onChange: (ch: 'webhook' | 'api', checked: boolean) => void;
}

export function ChannelConfig({ chan, onChange }: Props) {
  return (
    <>
      <div className="config-row">
        <span>采集通道</span>
        <span className="right">
          <label className="sw" title="主 Webhook">
            <input type="checkbox" className="af-switch" data-chan="webhook" checked={chan.webhook} onChange={(e) => onChange('webhook', e.target.checked)} />
          </label>
          <span className="mini">推送</span>
          <label className="sw" title="补偿 API 拉取">
            <input type="checkbox" className="af-switch" data-chan="api" checked={chan.api} onChange={(e) => onChange('api', e.target.checked)} />
          </label>
          <span className="mini">拉取</span>
        </span>
      </div>
      <div className="config-row">
        <span>幂等与对账</span>
        <span className="right"><span className="badge">SHA-256</span><span className="badge ok">已开启</span></span>
      </div>
    </>
  );
}
