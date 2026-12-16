// 参数页「同步与团队」只读卡（批次63）。
// 这里没有任何 params:v1 参数：租户三元组来自内核 getTenant()，中枢游标/审计来自真实 PgSyncHub。
// 只读展示，绝不把「本页看不到」写成「已同步」，同步动作仍在「同步与裁决」页。
import { useEffect, useState } from 'react';
import { getTenant } from '../kernel.ts';
import { syncChannels, type SyncChannelsView } from '../sync/coreSyncPage.ts';

export function SyncTeamCard() {
  const tenant = getTenant();
  const [view, setView] = useState<SyncChannelsView | null>(null);

  useEffect(() => {
    let alive = true;
    void syncChannels().then((v) => { if (alive) setView(v); });
    return () => { alive = false; };
  }, []);

  return (
    <div className="card" data-testid="sync-team-card">
      <div className="note">
        只读；身份信息在登录后自动带出，同步进度来自本机同步服务。
      </div>
      <div data-testid="sync-tenant">
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <span className="dim">企业</span><code style={{ fontSize: 11 }}>{tenant.enterprise_id}</code>
        </div>
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <span className="dim">团队</span><code style={{ fontSize: 11 }}>{tenant.team_id}</code>
        </div>
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <span className="dim">账号</span><code style={{ fontSize: 11 }}>{tenant.user_id}</code>
        </div>
      </div>
      <div className="note" data-testid="sync-hub-state">
        {view === null
          ? '正在读取本机同步状态…'
          : view.ok
            ? `同步服务：${view.node.name} · ${view.node.detail}${view.cursor !== null ? ` · 进度 ${view.cursor}` : ''}`
            : `${/宿主能力不可用|非桌面壳环境/.test(view.error ?? '') || view.code === 'E_SYNC_HUB_UNREACHABLE' ? '本机同步只在桌面版可用' : '读取失败，请稍后重试'}`}
      </div>
      <div className="note">
        不同团队互相隔离；原文库不会同步到云端。
      </div>
    </div>
  );
}
