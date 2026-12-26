import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  appendExportConflict, conflictLedgerFile, deriveRepairAdvice, deriveRepairChecks,
  deriveRepairSignals, readExportConflicts, resolveExportConflict, snapshotMissingTime,
  type ExportConflict,
} from '../webchatRepair.ts';
import type { WebchatAuditSnapshot } from '../webchatAuditStore.ts';

const snap = (over: Partial<WebchatAuditSnapshot> = {}): WebchatAuditSnapshot => ({
  site: 'deepseek',
  title: '测试会话',
  url: 'https://chat.deepseek.com/a/chat/s/1',
  exportedAt: Date.parse('2026-12-26T10:00:00+08:00'),
  source: [{ role: 'user', text: '你好' }],
  exportedMarkdown: '# 网页对话导出\n\n- 导出时间：2026-12-26T10:00:00.000+08:00\n\n## 用户\n\n你好\n',
  ...over,
});

const conflict = (over: Partial<ExportConflict> = {}): ExportConflict => ({
  id: 'c1', site: 'deepseek', conversationId: 'conv-1',
  existingPath: 'deepseek/20261226-100000.md', incomingPath: 'conflicts/conv-1-1.md',
  existingHash: 'aaa', incomingHash: 'bbb', at: Date.parse('2026-12-26T10:00:00+08:00'),
  status: 'pending', ...over,
});

describe('webchatRepair · 真实信号与修复建议', () => {
  it('三类异常都来自真实证据；计数与用户口径逐字一致', () => {
    const signals = deriveRepairSignals({
      snapshots: [snap(), snap({ exportedAt: 0, exportedMarkdown: '## 用户\n\n无时间' })],
      auditSummary: { roleMismatch: 2, sessionsWithSnapshot: 2 },
      conflicts: [conflict(), conflict({ id: 'c2', status: 'keep_existing' })],
      selectorDiagnostics: 1,
    });
    expect(signals).toMatchObject({ snapshots: 2, missingTime: 1, roleMismatch: 2, selectorDiagnostics: 1, pendingConflicts: 1 });
    expect(deriveRepairAdvice(signals)).toEqual([
      { kind: 'missing_time', title: '缺时间', advice: '扩展重新导出，保留原始时间', count: 1, action: 'reexport' },
      { kind: 'missing_role', title: '缺角色', advice: '检查站点选择器', count: 3, action: 'check_selectors' },
      { kind: 'id_conflict', title: 'ID 冲突', advice: '不合并，转为人工确认', count: 1, action: 'manual_confirm' },
    ]);
  });

  it('无异常时一条静态建议都不出', () => {
    const signals = deriveRepairSignals({
      snapshots: [snap()], auditSummary: { roleMismatch: 0, sessionsWithSnapshot: 1 }, conflicts: [],
    });
    expect(deriveRepairAdvice(signals)).toEqual([]);
  });

  it('缺时间判据：exportedAt 非法或 Markdown 头缺导出时间', () => {
    expect(snapshotMissingTime(snap())).toBe(false);
    expect(snapshotMissingTime(snap({ exportedAt: Number.NaN }))).toBe(true);
    expect(snapshotMissingTime(snap({ exportedMarkdown: '# 网页对话导出\n\n## 用户\n\n你好' }))).toBe(true);
  });

  it('完整性核对行全来自真实读数；无快照写未取数不冒充通过', () => {
    const signals = deriveRepairSignals({
      snapshots: [], auditSummary: { roleMismatch: 0, sessionsWithSnapshot: 0 }, conflicts: [],
    });
    const rows = deriveRepairChecks({
      dirOk: false, dir: null, lastAt: null, live: false, skipped: 0, sites: 0,
      auditSummary: { sessionsWithSnapshot: 0, accuracy: null, missing: 0, extra: 0, truncated: 0, rewritten: 0, roleMismatch: 0 },
      signals, advice: deriveRepairAdvice(signals),
    });
    expect(rows[0]).toMatchObject({ status: 'warn', value: '未读取' });
    expect(rows[4]).toMatchObject({ status: 'unknown', value: '未取数 · 暂无原对话快照' });
    expect(rows[5]).toMatchObject({ status: 'unknown' });
    expect(rows.some((r) => r.value.includes('接口未提供'))).toBe(false);
  });
});

describe('webchatRepair · 追加式冲突账本与人工裁决', () => {
  it('登记、读取、人工二选一裁决；同 id 以最后一条为准', () => {
    const dir = mkdtempSync(join(tmpdir(), 'webchat-repair-'));
    try {
      expect(readExportConflicts(dir)).toEqual([]);
      appendExportConflict(dir, conflict());
      appendExportConflict(dir, conflict({ id: 'c2' }));
      expect(readExportConflicts(dir).map((c) => c.id)).toEqual(['c1', 'c2']);
      const r = resolveExportConflict(dir, 'c1', 'use_incoming', 12345);
      expect(r.ok).toBe(true);
      const all = readExportConflicts(dir);
      expect(all.find((c) => c.id === 'c1')).toMatchObject({ status: 'use_incoming', resolvedAt: 12345 });
      expect(all.find((c) => c.id === 'c2')?.status).toBe('pending');
      expect(resolveExportConflict(dir, 'missing', 'keep_existing').ok).toBe(false);
      expect(conflictLedgerFile(dir)).toContain('webchat-conflicts.jsonl');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
