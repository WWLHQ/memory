// 安全页 · 按 L0 原文重建 L1–L6 卡（批次37-E）
// 用户口径：「删的只是 L1–L6 那份库，不用重新采集，直接从 L0 重新生成」。
// 与批次36 重判卡的分工：重判只看行上**已有的旧 L1**（读不到原文，也看不出原文本该被拦）；
// 本卡把每行拉回它的 L0 原文，重走写入管道：原文 →（当前质量门）→ 新 L1 →（勾选且有真引擎才）逐层 L2–L6
// → 重算 sha256 / 语义向量 / layer_specs / layers_generated_at / quality_gate_v。
// 原文只有两条来源：行上的历史明文，或经**管理员的 L0 查阅会话**解密——本卡不开新的解密口子：
// 密文行没解锁就整类判 view_locked，执行时主进程在**备份之前**就如实拒绝（§4.4.3，绝不猜正文）。
// 执行走主进程 IPC：仅管理员 + 逐字口令 REBUILD + 强制先备份双库与密钥环，备份失败一律拒绝改写；
// 取不到原文的行、pinned/locked 行一行都不碰——重建不是「顺手清理」。
import { useCallback, useEffect, useState } from 'react';
import { hostCall, hostCapability } from '../../desktop/hostBridge.ts';
import { currentSessionId } from '../shared/session.ts';
import type { RebuildDecision, RebuildPreview, RebuildReport } from '../../core/memagent/rebuild.ts';

const errText = (e: unknown): string => String((e as Error)?.message ?? e);
const CONFIRM_WORD = 'REBUILD';

function kv(by: Record<string, number>): string {
  const parts = Object.entries(by).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} × ${n}`);
  return parts.length > 0 ? parts.join('、') : '无';
}

function clip(s: string, n = 40): string {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
}

export function RebuildFromL0Card({ enabled }: { enabled: boolean }) {
  const [preview, setPreview] = useState<RebuildPreview | null>(null);
  const [report, setReport] = useState<RebuildReport | null>(null);
  const [backup, setBackup] = useState<string | undefined>(undefined);
  const [llmReady, setLlmReady] = useState(false);
  const [useLlm, setUseLlm] = useState(false);
  const [l0SessionId, setL0SessionId] = useState('');
  const [l0Pwd, setL0Pwd] = useState('');
  const [confirmText, setConfirmText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const hostReady = hostCapability() !== 'none';

  const refresh = useCallback(async () => {
    if (!hostReady) return;
    setBusy(true);
    try {
      const res = await hostCall<{
        ok: boolean; llm_ready?: boolean; preview?: RebuildPreview; error?: string;
      }>('l0:rebuildPreview', [{ l0_session_id: l0SessionId || undefined, use_llm: useLlm }, currentSessionId()]);
      if (res?.ok) {
        setPreview(res.preview ?? null);
        setLlmReady(res.llm_ready === true);
        setErr(null);
      } else setErr(res?.error ?? '预览失败（主进程未返回结果）');
    } catch (e) {
      setPreview(null);
      setErr(`预览失败：${errText(e)}`);
    } finally {
      setBusy(false);
    }
  }, [hostReady, l0SessionId, useLlm]);

  useEffect(() => {
    if (enabled && hostReady) void refresh();
  }, [enabled, hostReady, refresh]);

  const doUnlock = async () => {
    setBusy(true);
    try {
      const res = await hostCall<{ ok: boolean; l0_session_id?: string; error?: string }>(
        'l0:unlock', [{ password: l0Pwd }, currentSessionId()],
      );
      if (res?.ok && res.l0_session_id) {
        setL0SessionId(res.l0_session_id);
        setL0Pwd('');
        setErr(null);
      } else setErr(res?.error ?? '解锁失败（主进程未返回结果）');
    } catch (e) {
      setErr(`解锁失败：${errText(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const doLock = async () => {
    setBusy(true);
    try {
      await hostCall<{ ok: boolean; error?: string }>('l0:lock', [l0SessionId, currentSessionId()]);
    } catch {
      /* 主进程按空闲自行回收：页面态照样清掉 */
    }
    setL0SessionId('');
    setBusy(false);
  };

  const doRun = async () => {
    setBusy(true);
    setErr(null);
    try {
      const res = await hostCall<{
        ok: boolean; report?: RebuildReport; backup_dir?: string; error?: string;
      }>('l0:rebuildRun', [{
        confirm_text: confirmText.trim(),
        l0_session_id: l0SessionId || undefined,
        use_llm: useLlm,
      }, currentSessionId()]);
      if (res?.ok) {
        setReport(res.report ?? null);
        setBackup(res.backup_dir);
        setConfirmText('');
        setPreview(res.report ?? null);
      } else {
        setErr(res?.error ?? '重建失败（主进程未返回结果）');
      }
    } catch (e) {
      setErr(`重建失败：${errText(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const willRebuild = preview?.rebuild ?? 0;
  const willPurge = preview?.purge ?? 0;
  const locked = preview?.by_unavailable.view_locked ?? 0;
  const canRun = enabled && hostReady && (willRebuild > 0 || willPurge > 0)
    && locked === 0
    && confirmText.trim().toUpperCase() === CONFIRM_WORD && !busy;

  return (
    <div className="card" data-testid="l0-rebuild-card">
      <div className="section-title">
        按 L0 重建 L1–L6
        {preview && <span className="dim"> · 质量门 v{preview.gate_version}</span>}
      </div>
      {!hostReady && (
        <div className="note" data-testid="l0-rebuild-unavailable">
          桌面端执行；浏览器只读。
        </div>
      )}
      {hostReady && !enabled && (
        <div className="note" data-testid="l0-rebuild-need-admin">🔒 仅管理员；执行需双库备份，密文需查阅会话。</div>
      )}
      {enabled && hostReady && (
        <>
          <div className="row">
            <button type="button" className="btn" data-testid="l0-rebuild-preview" disabled={busy} onClick={() => void refresh()}>
              重新预览
            </button>
            <span className="dim">只读预判，不写盘</span>
          </div>
          <div className="row" data-testid="l0-rebuild-llm">
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <input
                type="checkbox" data-testid="l0-rebuild-use-llm" checked={useLlm} disabled={busy || !llmReady}
                onChange={(e) => setUseLlm(e.target.checked)}
              />
              同时用 LLM 重炼 L2–L6
            </label>
            <span className="dim" data-testid="l0-rebuild-llm-note">
              {llmReady
                ? '勾选后逐行真调引擎；判废即停该层。'
                : '无可用引擎：只能重建到 L1；L2–L6 清空。'}
            </span>
          </div>
          <div className="row" data-testid="l0-rebuild-view">
            {l0SessionId ? (
              <>
                <span className="status active" data-testid="l0-rebuild-view-on">L0 查阅会话已解锁</span>
                <button type="button" className="btn danger" data-testid="l0-rebuild-view-lock" disabled={busy} onClick={() => void doLock()}>
                  立即锁上
                </button>
                <span className="dim">解密仅用于判定，不落日志；空闲 5 分钟自动锁。</span>
              </>
            ) : (
              <>
                <input
                  type="password" data-testid="l0-rebuild-view-pw" value={l0Pwd} placeholder="L0 管理密码"
                  onChange={(e) => setL0Pwd(e.target.value)} aria-label="L0 管理密码"
                />
                <button type="button" className="btn" data-testid="l0-rebuild-view-unlock" disabled={busy || !l0Pwd.trim()} onClick={() => void doUnlock()}>
                  解锁 L0 查阅会话
                </button>
                <span className="dim">未解锁的 L0 密文行不处理。</span>
              </>
            )}
          </div>
          {preview && (
            <div className="note" data-testid="l0-rebuild-preview-report">
              库内 <b>{preview.total}</b> 条（墓碑 {preview.tombstones} · pinned/locked 受保护 <b>{preview.protected_total}</b> 条不碰）
              <div>
                按原文重炼 <b>{preview.rebuild}</b> 条
                （其中新 L1 与现有 L1 不同、正文真的会变 <b>{preview.rebuild_l1_changed}</b> 条）·
                按当前质量门原文就不该进库、应删 <b>{preview.purge}</b> 条
              </div>
              {!preview.llm_available && preview.rebuild_deep_cleared > 0 && (
                <div style={{ color: 'var(--warn)' }}>
                  本次不调 LLM：<b>{preview.rebuild_deep_cleared}</b> 行 L2–L6 将清空，仅保留 L1。
                </div>
              )}
              {preview.purge > 0 && <div>拦截码分布：{kv(preview.by_code)} · 原层级 {kv(preview.by_layer)}</div>}
              {preview.unavailable > 0 && (
                <div>
                  取不到原文 <b>{preview.unavailable}</b> 条，本轮不碰：{kv(preview.by_unavailable)}
                  {locked > 0 && <span style={{ color: 'var(--err)' }}>（view_locked = 密文未解锁，解锁后重新预览即可）</span>}
                </div>
              )}
            </div>
          )}
          {preview && preview.sample.length > 0 && (
            <div className="note" data-testid="l0-rebuild-sample">
              样本（最多 20 条，只记 id / 处置 / 原因码 / 原文来源，正文一个字都不显示）：
              <ul style={{ margin: '4px 0 0 18px', padding: 0 }}>
                {preview.sample.slice(0, 8).map((s: RebuildDecision) => (
                  <li key={s.mem_id} className="dim">
                    <code>{s.mem_id}</code> [{s.action}{s.code ? ` · ${s.code}` : ''} · {s.layer} · 原文 {s.source}] {clip(s.reason ?? '')}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {preview && willRebuild === 0 && willPurge === 0 && (
            <div className="note" data-testid="l0-rebuild-clean">
              按质量门 v{preview.gate_version} 与当前层级规格复核：没有需要重炼或删除的行。
              {preview.unavailable > 0 && '但仍有取不到原文的行——那些行本轮不碰，需先解锁 L0 查阅或从备份恢复。'}
            </div>
          )}
          {(willRebuild > 0 || willPurge > 0) && (
            <div className="row" data-testid="l0-rebuild-confirm">
              <span className="dim">
                {locked > 0
                  ? `有 ${locked} 行 L0 密文：先解锁查阅会话。`
                  : '覆盖不可逆：先备份双库 + 密钥环，失败即拒绝。逐字输入 ' + CONFIRM_WORD + ' 才能点执行。'}
              </span>
              <input
                data-testid="l0-rebuild-word" value={confirmText}
                onChange={(e) => setConfirmText(e.target.value)}
                placeholder={`输入 ${CONFIRM_WORD}`} aria-label="按 L0 重建确认口令"
              />
              <button type="button" className="btn danger" data-testid="l0-rebuild-run" disabled={!canRun} onClick={() => void doRun()}>
                按 L0 重建（炼 {willRebuild} · 删 {willPurge}）
              </button>
            </div>
          )}
          {report && (
            <div className="note" data-testid="l0-rebuild-report">
              已重炼 <b>{report.rebuilt}</b> 条（正文变化 {report.rebuilt_l1_changed} · 新产出深层 {report.deep_generated} 层 ·
              真调 LLM {report.llm_calls} 次 · 判废/失败 {report.refine_failed} 条）·
              已删除 <b>{report.purged}</b> 条 · 未调 LLM 被清空 L2–L6 <b>{report.deep_cleared}</b> 条 ·
              受保护跳过 <b>{report.skipped_protected}</b> 条 · 取不到原文跳过 <b>{report.skipped_unavailable}</b> 条 ·
              写盘失败 <b>{report.failed}</b> 条
              {report.failed_ids.length > 0 && <div className="dim">失败行 id：<code>{report.failed_ids.join(' ')}</code>（单行失败不中断整轮）</div>}
              {backup && <div>备份：<code>{backup}</code></div>}
              <div className="dim">
                审计：memory_op / l0_rebuild_row、rebuild_purge + security_change / layers_rebuild。
              </div>
            </div>
          )}
        </>
      )}
      {err && <div className="note" data-testid="l0-rebuild-error" style={{ color: 'var(--err)' }}>{err}</div>}
      <div className="note">
        只重炼正文；不重采/不新建；旧 L1–L6 从备份恢复。
      </div>
    </div>
  );
}
