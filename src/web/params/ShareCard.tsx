// 参数页「跨 Agent 共享」卡片（不新增独立页面）。
// 只做四个动作：开关、导出、规则、导入；读写历史去审计页看。
import { useCallback, useEffect, useState } from 'react';
import type { ShareConfig, ShareExportResult, ShareImportResult, ShareStatus } from '../../core/memagent/share/types.ts';
import { ShareDrawer } from './ShareDrawer.tsx';
import { ShareUnavailableError, sharePort, type RulePreview, type ShareConfigEnvelope } from './sharePort.ts';

const fmtTime = (ms: number | null): string => (ms ? new Date(ms).toLocaleString('zh-CN', { hour12: false }) : '未记录');

const REASON_LABEL: Record<string, string> = {
  l0: 'L0 密文', private: '私密会话', unconfirmed: '未确认', low_stability: '稳定度不足',
  sensitivity_private: '敏感私密', expired: '已过期', disabled: '停用/越权',
};

function fmtExcluded(x: Record<string, number> | undefined): string {
  const rows = Object.entries(x ?? {}).filter(([, n]) => n > 0);
  if (rows.length === 0) return '无';
  return rows.map(([k, n]) => `${REASON_LABEL[k] ?? k} ${n}`).join(' · ');
}

export function ShareCard() {
  const [status, setStatus] = useState<ShareStatus | null>(null);
  const [cfg, setCfg] = useState<ShareConfigEnvelope | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const [exportReceipt, setExportReceipt] = useState<ShareExportResult | null>(null);
  const [importReceipt, setImportReceipt] = useState<ShareImportResult | null>(null);
  const [rulePreview, setRulePreview] = useState<RulePreview | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [s, c] = await Promise.all([sharePort.status(), sharePort.configGet()]);
      setStatus(s);
      setCfg(c);
      setErr(null);
    } catch (e) {
      setErr(e instanceof ShareUnavailableError ? e.message : String((e as Error)?.message ?? e));
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
      setErr(null);
    } catch (e) {
      setErr(String((e as Error)?.message ?? e));
    } finally {
      setBusy(false);
    }
  };

  const saveCfg = (patch: Partial<ShareConfig>) => run(async () => {
    if (!cfg) return;
    const next: ShareConfig = {
      ...cfg.config,
      ...patch,
      retention: { ...cfg.config.retention, ...patch.retention },
      limits: { ...cfg.config.limits, ...patch.limits },
      rules: { ...cfg.config.rules, ...patch.rules },
      import: { ...cfg.config.import, ...patch.import },
    };
    await sharePort.configSet(next);
    await refresh();
  });

  const enabled = status?.enabled === true;

  return (
    <section className="af-card" style={{ padding: 16 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
        <h3 style={{ margin: 0 }}>跨 Agent 共享</h3>
        <span style={{ fontSize: 12, color: enabled ? '#0a7' : '#888' }}>{enabled ? '● 已启用' : '○ 未启用'}</span>
      </div>
      <p style={{ fontSize: 13, color: '#555', margin: '8px 0' }}>
        把已准入的记忆投影成只读文件，供其它 Agent 开工时读取；写回统一走 <code>share_write</code>。
        <strong>投影不是真源，手改会被下次导出覆盖。</strong>
      </p>

      {err && <p role="alert" style={{ color: '#b00', fontSize: 13 }}>{err}</p>}

      <table style={{ fontSize: 13, marginBottom: 12 }}>
        <tbody>
          <tr><td style={{ color: '#666', paddingRight: 12 }}>投影根</td><td style={{ fontFamily: 'monospace' }}>{status?.root ?? '未加载'}</td></tr>
          <tr><td style={{ color: '#666' }}>rev</td><td>{status?.rev ?? '未导出'}</td></tr>
          <tr><td style={{ color: '#666' }}>上次导出</td><td>{fmtTime(status?.last_export_at ?? null)}（{status?.last_mode ?? '未记录'}）</td></tr>
          <tr>
            <td style={{ color: '#666' }}>状态</td>
            <td>
              {status?.drifted ? '⚠ 检测到外部修改' : '一致'}
              {status?.degraded?.length ? ` · 降级：${status.degraded.join('、')}` : ''}
              {status?.last_error ? ` · 上次错误：${status.last_error}` : ''}
            </td>
          </tr>
          <tr>
            <td style={{ color: '#666' }}>已排除</td>
            <td>{fmtExcluded(status?.excluded)}</td>
          </tr>
        </tbody>
      </table>

      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
        <label style={{ fontSize: 13 }}>
          <input
            type="checkbox"
            checked={enabled}
            disabled={busy || !cfg}
            onChange={(e) => void saveCfg({ enabled: e.target.checked })}
          />{' '}
          启用共享
        </label>
        <label style={{ fontSize: 13 }}>
          自动导出{' '}
          <select
            value={cfg?.config.auto_export ?? 'share_only'}
            disabled={busy || !cfg}
            onChange={(e) => void saveCfg({ auto_export: e.target.value as ShareConfig['auto_export'] })}
          >
            <option value="off">关闭</option>
            <option value="share_only">仅 share_write 后</option>
            <option value="all">全部写入后</option>
          </select>
        </label>
        <label style={{ fontSize: 13 }}>
          情景保留{' '}
          <input
            type="number"
            min={1}
            max={90}
            value={cfg?.config.retention.episodic_days ?? 14}
            disabled={busy || !cfg}
            style={{ width: 56 }}
            onChange={(e) => {
              const days = Math.max(1, Math.min(90, Number(e.target.value) || 14));
              void saveCfg({ retention: { ...(cfg?.config.retention ?? { episodic_days: 14, archive_revs: 5, journal_max_bytes: 1048576 }), episodic_days: days } });
            }}
          />{' '}天
        </label>
        <button type="button" disabled={busy || !enabled} onClick={() => void run(async () => setExportReceipt(await sharePort.export('incremental')))}>
          立即导出
        </button>
        <button type="button" disabled={busy} onClick={() => setDrawer(true)}>明细 / 规则 / 导入</button>
        <button type="button" disabled={busy || !enabled} onClick={() => void run(async () => { await sharePort.openDir(); })}>
          打开目录
        </button>
      </div>

      {cfg?.errors?.length ? <p style={{ color: '#b00', fontSize: 12 }}>配置告警：{cfg.errors.join('；')}</p> : null}
      {exportReceipt && (
        <p style={{ fontSize: 12, color: '#555' }}>
          rev {exportReceipt.rev} · 变更 {exportReceipt.changed.length} 个文件 · {exportReceipt.bytes} 字节
          {exportReceipt.error ? ` · 失败：${exportReceipt.error.message}` : ''}
        </p>
      )}

      {drawer && (
        <ShareDrawer
          status={status}
          exportReceipt={exportReceipt}
          rulePreview={rulePreview}
          importReceipt={importReceipt}
          busy={busy}
          onClose={() => setDrawer(false)}
          onExport={(mode) => void run(async () => setExportReceipt(await sharePort.export(mode)))}
          onExportDryRun={() => void run(async () => setExportReceipt(await sharePort.exportDryRun('incremental')))}
          onPreviewRules={() => void run(async () => setRulePreview(await sharePort.rulesPreview()))}
          onRulesApply={() => void run(async () => { await sharePort.rulesApply(); setRulePreview(await sharePort.rulesPreview()); })}
          onRulesUndo={() => void run(async () => { await sharePort.rulesUndo(); setRulePreview(await sharePort.rulesPreview()); })}
          onImportPreview={(bundle) => void run(async () => setImportReceipt(await sharePort.importPreview(bundle)))}
          onImportApply={(bundle, resolve) => void run(async () => setImportReceipt(await sharePort.importApply(bundle, resolve)))}
        />
      )}
    </section>
  );
}
