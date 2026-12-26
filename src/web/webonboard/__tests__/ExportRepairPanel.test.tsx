// 「导出与修复」真实核对面板单测（2026-12-26）：
// 三条修复建议必须来自真实主进程信号，计数为 0 时不展示静态文案；
// 三个动作分别真调 reexport / 检查站点选择器 / 冲突人工二选一（不合并）。
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { deriveRepairAdvice } from '../../../core/memagent/webchatRepair.ts';
import { ExportRepairPanel } from '../ExportRepairPanel.tsx';
import type { WebchatAutoSummary } from '../WebchatAutoCard.tsx';

const ZERO_SUMMARY: WebchatAutoSummary = {
  available: false, enabled: false, intervalMinutes: null, perRound: null,
  sites: 0, lastAt: null, exported: 0, skipped: 0, missing: 0,
  needRelogin: 0, needReloginLabels: [], failed: 0, failures: [],
  dir: null, dirError: null, error: null, running: false,
};

function installApi(opts: {
  signals: { snapshots: number; missingTime: number; roleMismatch: number; selectorDiagnostics: number; pendingConflicts: number };
  conflicts?: Array<{ id: string; site: string; conversationId: string; status: 'pending' | 'keep_existing' | 'use_incoming'; at: number }>;
  op?: ReturnType<typeof vi.fn>;
}) {
  const advice = deriveRepairAdvice(opts.signals);
  const conflicts = opts.conflicts ?? [];
  const op = opts.op ?? vi.fn(async (action: string) => {
    if (action === 'status') return { ok: true, signals: opts.signals, advice, conflicts };
    if (action === 'reexport') return { ok: true, id: 'r1', preservedTimes: 3 };
    if (action === 'resolve') return { ok: true };
    return { ok: false, error: '不支持的操作' };
  });
  const auditRun = vi.fn(async () => ({
    ok: true,
    summary: { sessions: opts.signals.snapshots, sessionsWithSnapshot: opts.signals.snapshots, accuracy: 1, missing: 0, extra: 0, truncated: 0, rewritten: 0, roleMismatch: opts.signals.roleMismatch },
    signals: opts.signals, advice, conflicts,
  }));
  (window as unknown as { __ELECTRON__: boolean }).__ELECTRON__ = true;
  (window as unknown as { api: unknown }).api = {
    webchatAudit: { run: auditRun },
    webchatRepair: { op },
  };
  return { op, auditRun };
}

afterEach(() => {
  delete (window as unknown as { __ELECTRON__?: boolean }).__ELECTRON__;
  delete (window as unknown as { api?: unknown }).api;
  vi.restoreAllMocks();
});

describe('ExportRepairPanel · 真实核对与可执行修复', () => {
  it('浏览器模式：不生成静态三条建议，核对行不冒充通过', async () => {
    render(<ExportRepairPanel active summary={ZERO_SUMMARY} onCheckSelectors={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId('webonboard-repair-err')).toBeTruthy());
    expect(screen.queryByTestId('webonboard-repair-missing_time')).toBeNull();
    expect(screen.queryByTestId('webonboard-repair-missing_role')).toBeNull();
    expect(screen.queryByTestId('webonboard-repair-id_conflict')).toBeNull();
    expect(screen.getByTestId('webonboard-checks').textContent).toContain('已取数 0 / 6');
  });

  it('三类真实计数均为 0：显示「尚未读到原对话快照与冲突账，不生成建议」', async () => {
    installApi({ signals: { snapshots: 0, missingTime: 0, roleMismatch: 0, selectorDiagnostics: 0, pendingConflicts: 0 } });
    render(<ExportRepairPanel active summary={ZERO_SUMMARY} onCheckSelectors={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId('webonboard-repair-clean')).toBeTruthy());
    expect(screen.getByTestId('webonboard-repair-clean').textContent).toContain('不生成建议');
    expect(screen.queryByTestId('webonboard-repair-missing_time')).toBeNull();
    expect(screen.queryByTestId('webonboard-repair-missing_role')).toBeNull();
    expect(screen.queryByTestId('webonboard-repair-id_conflict')).toBeNull();
  });

  it('真实信号 > 0：三条建议按用户口径出现，动作真调主进程', async () => {
    const onCheckSelectors = vi.fn();
    const { op, auditRun } = installApi({
      signals: { snapshots: 4, missingTime: 2, roleMismatch: 1, selectorDiagnostics: 0, pendingConflicts: 1 },
      conflicts: [{ id: 'c1', site: 'deepseek', conversationId: 'conv-1', status: 'pending', at: 1 }],
    });
    render(<ExportRepairPanel active summary={ZERO_SUMMARY} onCheckSelectors={onCheckSelectors} />);
    await waitFor(() => expect(screen.getByTestId('webonboard-repair-missing_time')).toBeTruthy());
    expect(auditRun).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('webonboard-repair-missing_time').textContent).toContain('扩展重新导出，保留原始时间');
    expect(screen.getByTestId('webonboard-repair-missing_role').textContent).toContain('检查站点选择器');
    expect(screen.getByTestId('webonboard-repair-id_conflict').textContent).toContain('不合并，转为人工确认');

    await userEvent.click(screen.getByTestId('webonboard-repair-reexport-btn'));
    await waitFor(() => expect(op).toHaveBeenCalledWith('reexport'));
    expect(screen.getByTestId('webonboard-repair-note').textContent).toContain('保留 3 份原始时间');

    await userEvent.click(screen.getByTestId('webonboard-repair-selectors-btn'));
    expect(onCheckSelectors).toHaveBeenCalledTimes(1);

    await userEvent.click(screen.getByTestId('webonboard-repair-conflicts-btn'));
    expect(screen.getByTestId('webonboard-conflict-list').textContent).toContain('正文不同，未合并');
    await userEvent.click(screen.getByTestId('webonboard-conflict-c1').querySelector('button')!);
    await waitFor(() => expect(op).toHaveBeenCalledWith('resolve', { id: 'c1', decision: 'keep_existing' }));
    expect(screen.getByTestId('webonboard-repair-note').textContent).toContain('未合并');
  });
});
