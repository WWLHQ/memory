// 参数页「审计与同步」只读卡：签名封存读真实服务端 integrity，租户来自内核，
// 中枢游标来自本机 PgSyncHub。读不到就写读取中/不可用，不补零、不冒充已同步。
import { useEffect, useState } from 'react';
import { fetchMirrorIntegrity, type MirrorIntegrityView } from '../security/accountsClient.ts';
import { getTenant } from '../kernel.ts';
import { syncChannels, type SyncChannelsView } from '../sync/coreSyncPage.ts';
import { requestShellView } from '../shared/shellNavigate.ts';
import { humanErrorText } from '../shared/kernelLoad.tsx';

function syncErrorText(view: SyncChannelsView): string {
  if (/宿主能力不可用|非桌面壳环境/.test(view.error ?? '') || view.code === 'E_SYNC_HUB_UNREACHABLE') {
    return '仅桌面版可用';
  }
  return view.ok ? '' : '读取失败';
}

export function AuditSyncCard() {
  const tenant = getTenant();
  const [seal, setSeal] = useState<MirrorIntegrityView | null>(null);
  const [sync, setSync] = useState<SyncChannelsView | null>(null);

  useEffect(() => {
    let alive = true;
    void fetchMirrorIntegrity().then((v) => { if (alive) setSeal(v); });
    void syncChannels().then((v) => { if (alive) setSync(v); });
    return () => { alive = false; };
  }, []);

  const sealError = seal?.error ? humanErrorText(seal.error) : null;
  const needSeal = Boolean(sealError || (seal && seal.legacy_unsealed > 0));
  const syncErr = sync ? syncErrorText(sync) : '';

  return (
    <div className="card" data-testid="audit-sync-card">
      <div className="params-kv" data-testid="params-audit-seal">
        <span className="k">记录防篡改校验</span>
        <span className="v">
          {seal === null ? (
            <span className="params-muted">读取中</span>
          ) : sealError ? (
            <span className="params-bad" data-testid="params-audit-seal-state" title={sealError}>读取失败：{sealError}</span>
          ) : (
            <span data-testid="params-audit-seal-state">
              <span className="params-badge ok">已校验 {seal.sealed}</span>
              {seal.legacy_unsealed > 0 && <span className="params-badge warn">待校验 {seal.legacy_unsealed}</span>}
            </span>
          )}
        </span>
        <button type="button" className="btn" onClick={() => requestShellView('security')}>
          {needSeal ? '去处理' : '查看'}
        </button>
      </div>

      <div className="params-kv" data-testid="sync-tenant">
        <span className="k">当前身份</span>
        <span className="v params-chips">
          <span className="params-chip">{tenant.enterprise_id}</span>
          <span className="params-chip">{tenant.team_id}</span>
          <span className="params-chip">{tenant.user_id}</span>
        </span>
        <span className="params-muted">登录后自动带出</span>
      </div>

      <div className="params-kv" data-testid="param-group-sync">
        <span className="k">云端同步</span>
        <span className="v" data-testid="sync-hub-state">
          {sync === null ? (
            <span className="params-muted">读取中</span>
          ) : syncErr ? (
            <span className="params-muted" title={sync.error}>{syncErr}</span>
          ) : (
            <>
              <span className="params-badge ok">已连接</span>
              <span className="params-badge">游标 {sync.cursor ?? '未记录'}</span>
            </>
          )}
        </span>
        <span className="params-muted">原文库不同步</span>
      </div>
    </div>
  );
}
