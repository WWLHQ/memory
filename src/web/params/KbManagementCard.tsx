// 全局参数页 · 数据位置 / 自动备份（可分段渲染，系统页拆成两张独立卡）。
// 桌面壳（native/bridge）= 真实读写；浏览器模式 = 诚实禁用。
import { useEffect, useState } from 'react';
import {
  backupAvailable, backupGetConfig, backupSaveConfig, backupChooseDir,
  backupRunNow, backupList,
  BACKUP_KIND_LABEL,
  type BackupConfigView, type BackupItem,
} from '../memory/backup.ts';
import {
  changeDataRoot, getDataRoot, openDataRoot, restoreDefaultDataRoot,
  type DataRootInfo,
} from '../memory/dataRoot.ts';
import { useSessionContext } from '../shared/session.ts';
import { useToast } from './useToast.tsx';

function pad2(n: number): string { return String(n).padStart(2, '0'); }

type Section = 'all' | 'data' | 'backup';

export function KbManagementCard({ section = 'all' }: { section?: Section } = {}) {
  const { show } = useToast();
  const available = backupAvailable();
  const { role, loading: sessionLoading } = useSessionContext();
  const isAdmin = role === 'admin';
  const showData = section !== 'backup';
  const showBackup = section !== 'data';
  const title = section === 'data' ? '数据位置' : section === 'backup' ? '自动备份' : '记忆库管理';

  const [cfg, setCfg] = useState<BackupConfigView | null>(null);
  const [rootInfo, setRootInfo] = useState<DataRootInfo | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [items, setItems] = useState<BackupItem[]>([]);
  const [listDir, setListDir] = useState('');

  useEffect(() => {
    if (!available) return;
    let alive = true;
    void getDataRoot().then((r) => {
      if (!alive) return;
      if (r.ok && r.info) setRootInfo(r.info);
      else setLoadErr('数据位置读取失败');
    });
    if (showBackup) {
      void backupGetConfig().then((r) => {
        if (!alive) return;
        if (r.ok && r.cfg) setCfg(r.cfg);
        else setLoadErr(!r.ok ? (r.error ?? '自动备份读取失败') : '自动备份配置为空');
      });
      void backupList().then((r) => { if (alive && r.ok) { setItems(r.items ?? []); setListDir(r.dir ?? ''); } });
    }
    return () => { alive = false; };
  }, [available, showBackup]);

  async function save(patch: Partial<BackupConfigView>) {
    if (!cfg) return;
    setBusy(true);
    const r = await backupSaveConfig(patch);
    setBusy(false);
    if (!r.ok) { show(`保存失败：${r.error ?? '未知错误'}`); return; }
    if (!r.cfg) { show('保存失败：设置没有生效，请重试'); return; }
    setCfg(r.cfg);
    show('备份设置已保存。');
  }

  async function chooseBackupDir() {
    setBusy(true);
    const r = await backupChooseDir();
    setBusy(false);
    if (r.ok && r.dir) {
      const g = await backupGetConfig();
      if (g.ok && g.cfg) setCfg(g.cfg);
      show(`备份位置已设为：${r.dir}`);
    } else if (!r.ok && r.error !== '已取消选择') {
      show(`选择目录失败：${r.error}`);
    }
  }

  async function runNow() {
    setBusy(true);
    const r = await backupRunNow();
    setBusy(false);
    if (!r.ok) { show(`备份失败：${r.error}`); return; }
    const got = (r.receipt?.files ?? []).map((f) => BACKUP_KIND_LABEL[f.kind]);
    const lost = (r.receipt?.missing ?? []).map((k) => BACKUP_KIND_LABEL[k]);
    show([
      `已备份 ${got.length} 个文件：${got.join('、') || '（无）'}`,
      lost.length ? `未备（文件不存在）：${lost.join('、')}` : '',
    ].filter(Boolean).join(' · '));
    void backupList().then((res) => { if (res.ok) { setItems(res.items ?? []); setListDir(res.dir ?? ''); } });
  }

  async function changeRoot() {
    setBusy(true);
    const r = await changeDataRoot();
    setBusy(false);
    if (r.ok) {
      show(r.restartRequired ? '已登记新位置：应用将重启并复制数据，原目录保留。' : '当前已是该数据位置。');
    } else if (!r.canceled) {
      show(`更改失败：${r.error ?? '未知错误'}`);
    }
  }

  async function restoreRoot() {
    setBusy(true);
    const r = await restoreDefaultDataRoot();
    setBusy(false);
    if (r.ok) {
      show(r.restartRequired ? '已登记恢复默认位置：应用将重启并复制数据。' : '当前已在默认数据位置。');
    } else if (!r.canceled) {
      show(`恢复失败：${r.error ?? '未知错误'}`);
    }
  }

  async function openRoot() {
    const r = await openDataRoot();
    if (r.ok) show(`已打开：${r.path ?? rootInfo?.root ?? ''}`);
    else show(`无法打开目录：${r.error ?? '未知错误'}`);
  }

  if (!available) {
    return (
      <div className="card" data-testid={section === 'backup' ? 'kb-backup-card' : 'kb-data-card'}>
        <div className="note">浏览器模式不可用</div>
      </div>
    );
  }

  if (!rootInfo || (showBackup && !cfg)) {
    return (
      <div className="card" data-testid={section === 'backup' ? 'kb-backup-card' : 'kb-data-card'}>
        {loadErr
          ? <div className="note warn" data-testid="kb-load-error">读取失败：{loadErr}</div>
          : <div className="note" data-testid="kb-loading">正在读取{title}…</div>}
      </div>
    );
  }

  const timeLabel = `${pad2(cfg?.hour ?? 4)}:${pad2(cfg?.minute ?? 30)}`;
  const backupDirLabel = cfg?.dir || `默认（${rootInfo.root}/backups）`;
  const groupedHint = cfg && (cfg.ledgerDir || cfg.l0Dir)
    ? `记忆库 → ${cfg.ledgerDir || backupDirLabel} · 原文库 → ${cfg.l0Dir || backupDirLabel}`
    : '';
  const adminNote = !isAdmin ? (
    <div className="note warn" data-testid="kb-admin-required">
      需管理员{getRoleText(role, sessionLoading)}。
    </div>
  ) : null;

  return (
    <div className="card" data-testid={section === 'backup' ? 'kb-backup-card' : 'kb-data-card'}>
      {adminNote}

      {showData && (
        <div data-testid="kb-data-root">
          <div className="params-line">
            <div className="params-line-main">
              <div className="params-label">当前目录</div>
              <code className="params-path">{rootInfo.root}{rootInfo.isDefault ? '（默认）' : ''}</code>
            </div>
            <div className="params-actions">
              <button type="button" className="btn" data-testid="kb-data-root-open" disabled={busy} onClick={() => void openRoot()}>打开</button>
              <button type="button" className="btn" data-testid="kb-data-root-change" disabled={busy || !isAdmin} onClick={() => void changeRoot()}>更改</button>
              {!rootInfo.isDefault && (
                <button type="button" className="btn" data-testid="kb-data-root-restore" disabled={busy || !isAdmin} onClick={() => void restoreRoot()}>恢复默认</button>
              )}
            </div>
          </div>

          <details className="params-details">
            <summary><b>路径详情</b><span>记忆库 · 原文库 · 操作记录 · 日志</span></summary>
            <div className="params-detail-body">
              <div className="params-mini"><span>记忆库</span><code>{rootInfo.activeDbPath}</code></div>
              {rootInfo.activeL0Path && (
                <div className="params-mini" data-testid="kb-l0-path">
                  <span>原文库</span><code>{rootInfo.activeL0Path}</code>
                  {rootInfo.l0ReadOnly && <em>只读</em>}
                </div>
              )}
              {rootInfo.activeAuditPath && (
                <div className="params-mini" data-testid="kb-audit-path">
                  <span>操作记录</span><code>{rootInfo.activeAuditPath}</code>
                  {rootInfo.audit && <em>{rootInfo.audit.rows} 行 · 归档 {rootInfo.audit.archived_rows} 行</em>}
                </div>
              )}
              <div className="params-mini">
                <span>日志</span><code data-testid="kb-actions-log">{rootInfo.actionsLogPath ?? `${rootInfo.root}/actions.log`}</code>
              </div>
            </div>
          </details>
          <div className="note">更改会复制并重启</div>
        </div>
      )}

      {showBackup && cfg && (
        <div data-testid="kb-auto-backup">
          <div className="params-line">
            <label className="params-toggle">
              <input
                type="checkbox"
                data-testid="backup-enabled"
                checked={cfg.enabled}
                disabled={!isAdmin || busy}
                onChange={(e) => void save({ enabled: e.target.checked })}
              />
              自动备份
            </label>
            <span className={`params-badge ${cfg.enabled ? 'ok' : ''}`}>{cfg.enabled ? `每天 ${timeLabel}` : '已关闭'}</span>
            <button type="button" className="btn primary" data-testid="backup-run-now" disabled={busy || !isAdmin} onClick={() => void runNow()}>
              {busy ? '备份中…' : '立即备份'}
            </button>
          </div>

          <div className="params-line">
            <span className="params-label">执行时间</span>
            <span className="params-controls">
              <select data-testid="backup-hour" value={cfg.hour} disabled={!isAdmin || busy}
                onChange={(e) => void save({ hour: Number(e.target.value) })}>
                {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{pad2(h)}</option>)}
              </select>
              <span>:</span>
              <select data-testid="backup-minute" value={cfg.minute} disabled={!isAdmin || busy}
                onChange={(e) => void save({ minute: Number(e.target.value) })}>
                {Array.from({ length: 60 }, (_, m) => <option key={m} value={m}>{pad2(m)}</option>)}
              </select>
            </span>
            <span className="params-label">保留</span>
            <input
              type="number" min={1} max={50} data-testid="backup-keep" className="params-num"
              value={cfg.keepCount} disabled={!isAdmin || busy}
              onChange={(e) => void save({ keepCount: Number(e.target.value) || 7 })}
            />
            <span className="params-muted">份</span>
          </div>

          <div className="params-line">
            <span className="params-label">备份位置</span>
            <code className="params-path">{backupDirLabel}</code>
            <button type="button" className="btn" data-testid="backup-choose-dir" disabled={busy || !isAdmin} onClick={() => void chooseBackupDir()}>更改</button>
          </div>

          <div className="params-muted" data-testid="backup-last-run">
            {cfg.lastRun
              ? `上次 ${new Date(cfg.lastRun).toLocaleString('zh-CN', { hour12: false })} · ${cfg.lastOk ? '成功' : '失败'}`
              : '尚未执行过备份'}
          </div>
          {groupedHint && <div className="note" data-testid="kb-backup-grouped">{groupedHint}</div>}

          {items.length > 0 && (
            <details className="params-details">
              <summary><b>最近备份</b><span>{items.length} 份 · {listDir}</span></summary>
              <div className="params-detail-body">
                {items.map((it) => (
                  <div className="params-mini" key={it.name}>
                    <span>{BACKUP_KIND_LABEL[it.kind ?? 'ledger']}</span>
                    <code>{it.name}</code>
                    <em>{new Date(it.time).toLocaleString('zh-CN', { hour12: false })} · {(it.size / 1024).toFixed(1)} KB</em>
                  </div>
                ))}
              </div>
            </details>
          )}

          <div className="note">包含记忆库、原文库、密钥与操作记录</div>
        </div>
      )}
    </div>
  );
}

function getRoleText(role: string | null, loading: boolean): string {
  if (loading) return '（正在确认登录身份）';
  if (role === 'member') return '（当前为普通成员）';
  return '（当前未登录）';
}
