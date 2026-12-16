// 共享投影抽屉：只读文件清单 + 规则块 diff + 导入预演。
// 明确不做编辑器：投影不是真源，手改会被下次导出覆盖。
import type { ShareExportResult, ShareImportResult, ShareStatus } from '../../core/memagent/share/types.ts';
import type { RulePreview } from './sharePort.ts';
import { humanErrorText } from '../shared/kernelLoad.tsx';

interface Props {
  status: ShareStatus | null;
  exportReceipt: ShareExportResult | null;
  rulePreview: RulePreview | null;
  importReceipt: ShareImportResult | null;
  busy: boolean;
  onClose: () => void;
  onExport: (mode: 'full' | 'incremental') => void;
  onExportDryRun: () => void;
  onPreviewRules: () => void;
  onRulesApply: () => void;
  onRulesUndo: () => void;
  onImportPreview: (bundle: string) => void;
  onImportApply: (bundle: string, resolve?: 'keep_local' | 'overwrite') => void;
}

const fmtTime = (ms: number | null): string => (ms ? new Date(ms).toLocaleString('zh-CN', { hour12: false }) : '未记录');

export function ShareDrawer(p: Props) {
  const files = p.status?.files ?? [];
  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.35)', zIndex: 50 }} onClick={p.onClose}>
      <div
        style={{
          position: 'absolute', right: 0, top: 0, bottom: 0, width: 'min(720px, 92vw)', background: '#fff',
          boxShadow: '-8px 0 24px rgba(0,0,0,.18)', padding: 20, overflow: 'auto',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h3 style={{ margin: 0 }}>跨 Agent 共享 · 明细</h3>
          <button type="button" onClick={p.onClose}>关闭</button>
        </div>

        <section style={{ marginTop: 16 }}>
          <h4 style={{ margin: '0 0 8px' }}>共享文件（只读）</h4>
          {files.length === 0 && <p style={{ color: '#666' }}>还没有共享文件：先执行一次导出。</p>}
          {files.length > 0 && (
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead>
                <tr style={{ textAlign: 'left', borderBottom: '1px solid #ddd' }}>
                  <th>文件</th><th>条目</th><th>字节</th><th>校验码</th>
                </tr>
              </thead>
              <tbody>
                {files.map((f) => (
                  <tr key={f.path} style={{ borderBottom: '1px solid #f0f0f0' }}>
                    <td style={{ padding: '4px 0', fontFamily: 'monospace' }}>{f.path}</td>
                    <td>{f.count ?? 0}</td>
                    <td>{f.bytes}</td>
                    <td style={{ fontFamily: 'monospace' }}>{f.sha256.slice(0, 8)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p style={{ color: '#666', fontSize: 12 }}>
            上次导出：{fmtTime(p.status?.last_export_at ?? null)} · 方式 {p.status?.last_mode ?? '未记录'}
            {p.status?.degraded?.length ? ' · 部分内容已降级' : ''}
            {p.status?.drifted ? ' · ⚠ 检测到外部修改（不会自动吸收）' : ''}
          </p>
        </section>

        <section style={{ marginTop: 16 }}>
          <h4 style={{ margin: '0 0 8px' }}>导出</h4>
          <button type="button" disabled={p.busy} onClick={() => p.onExport('incremental')}>增量导出</button>{' '}
          <button type="button" disabled={p.busy} onClick={() => p.onExport('full')}>全量导出</button>{' '}
          <button type="button" disabled={p.busy} onClick={p.onExportDryRun}>只预演</button>
          {p.exportReceipt && (
            <p style={{ fontSize: 13 }}>
              版本 {p.exportReceipt.rev} · 更新 {p.exportReceipt.changed.length} 个文件 · {p.exportReceipt.bytes} 字节 ·{' '}
              耗时 {p.exportReceipt.ms} 毫秒{p.exportReceipt.dry_run ? '（预演，未落盘）' : ''}
              {p.exportReceipt.error ? ` · 失败：${humanErrorText(p.exportReceipt.error.message)}` : ''}
            </p>
          )}
        </section>

        <section style={{ marginTop: 16 }}>
          <h4 style={{ margin: '0 0 8px' }}>规则块预览</h4>
          <button type="button" disabled={p.busy} onClick={p.onPreviewRules}>生成差异</button>{' '}
          <button type="button" disabled={p.busy} onClick={() => { if (window.confirm('将整段替换目标 AGENTS.md 的标记区（先自动备份）。确认应用？')) p.onRulesApply(); }}>应用规则块</button>{' '}
          <button type="button" disabled={p.busy} onClick={() => { if (window.confirm('从备份恢复目标 AGENTS.md？')) p.onRulesUndo(); }}>撤销规则块</button>
          {p.rulePreview && (
            <div style={{ marginTop: 8 }}>
              <p style={{ fontSize: 12, color: '#666' }}>版本 {p.rulePreview.rev} · 目标 {p.rulePreview.previews.length} 个</p>
              {p.rulePreview.previews.map((r) => (
                <pre key={r.target} style={{ background: '#f7f7f7', padding: 10, overflow: 'auto', fontSize: 12 }}>
                  {r.target}（{r.chars} 字符{r.drifted ? ' · 人工改过' : ''}）{'\n'}{r.diff}
                </pre>
              ))}
            </div>
          )}
        </section>

        <section style={{ marginTop: 16 }}>
          <h4 style={{ margin: '0 0 8px' }}>导入迁移包</h4>
          <p style={{ fontSize: 12, color: '#666' }}>默认只预演；真导入需二次确认，私密内容、原文库条目和含密钥的条目会被剔除。</p>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const el = (e.currentTarget.elements.namedItem('bundle') as HTMLInputElement | null);
              if (el?.value.trim()) p.onImportPreview(el.value.trim());
            }}
          >
            <input name="bundle" placeholder="迁移包绝对路径" style={{ width: '70%' }} />
            <button type="submit" disabled={p.busy}>预演</button>
          </form>
          {p.importReceipt && (
            <div style={{ fontSize: 13 }}>
              <p>
                可导入 {p.importReceipt.accepted} · 重复跳过 {p.importReceipt.deduped} · 剔除 {p.importReceipt.rejected} · 冲突 {p.importReceipt.conflicts}
                {p.importReceipt.dry_run ? '（预演）' : '（已导入）'}
                {p.importReceipt.error ? ` · ${humanErrorText(p.importReceipt.error.message)}` : ''}
              </p>
              {p.importReceipt.dry_run && p.importReceipt.ok && (
                <button
                  type="button"
                  disabled={p.busy}
                  onClick={() => {
                    const el = document.querySelector<HTMLInputElement>('input[name="bundle"]');
                    const bundle = el?.value.trim();
                    if (!bundle) return;
                    if (window.confirm(`确认导入 ${p.importReceipt?.accepted ?? 0} 条？冲突时保留本地版本。`)) p.onImportApply(bundle, 'keep_local');
                  }}
                >
                  确认导入
                </button>
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
