// 网页对话导出的「真实性核对 + 修复建议」纯逻辑层（2026-12-26 用户要求）。
//
// 背景：AI 助手接入页「导出与修复」里的「完整性核对 / 修复建议」原先是设计稿沿用的
// 静态文案，与实际审计结果无关。本模块把所有判据接回真实信号：
//   · 缺时间   = 审计快照里 exportedAt 非法，或导出 Markdown 头部缺「- 导出时间：」；
//   · 缺角色   = 逐条比对的角色判错条数，或插件「没认出用户提问」的诊断线索；
//   · ID 冲突  = 同一会话 ID 收到不同正文（接收端不覆盖、不合并，落隔离副本等人工确认）。
//
// 原则：所有计数来自真实落盘证据；没有证据就写「未取数」，绝不把静态建议当成已检出问题。
// 冲突账本为追加式 JSONL（同 id 后写覆盖前写），不重写历史，避免并发丢记录。

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AuditSummary } from './webchatAudit.ts';
import type { WebchatAuditSnapshot } from './webchatAuditStore.ts';

export type ConflictDecision = 'pending' | 'keep_existing' | 'use_incoming';

export interface ExportConflict {
  /** 稳定 id：site + conversationId + 两份正文哈希，避免不同冲突互相覆盖 */
  id: string;
  site: string;
  conversationId: string;
  /** 已存在的导出文件（保持原样，绝不自动合并/覆盖） */
  existingPath: string;
  /** 本轮不同正文的隔离副本路径 */
  incomingPath: string;
  existingHash: string;
  incomingHash: string;
  /** 北京时间毫秒时间戳 */
  at: number;
  status: ConflictDecision;
  resolvedAt?: number;
}

export interface WebchatRepairSignals {
  /** 已读取的审计快照总数 */
  snapshots: number;
  /** 缺原始时间的快照数 */
  missingTime: number;
  /** 逐条比对出的角色判错条数 */
  roleMismatch: number;
  /** 插件「没认出用户提问」的诊断文件数（站点选择器线索） */
  selectorDiagnostics: number;
  /** 未裁决的 ID 冲突数 */
  pendingConflicts: number;
}

export type RepairKind = 'missing_time' | 'missing_role' | 'id_conflict';
export type RepairAction = 'reexport' | 'check_selectors' | 'manual_confirm';

export interface RepairAdvice {
  kind: RepairKind;
  title: string;
  advice: string;
  /** 触发该条建议的真实计数 */
  count: number;
  action: RepairAction;
}

export interface RepairCheckRow {
  label: string;
  status: 'ok' | 'warn' | 'unknown';
  value: string;
}

/** 冲突账本路径：默认落在数据根的独立文件，不进导出目录、不进记忆库 */
export function conflictLedgerFile(rootDir: string): string {
  return join(rootDir, 'webchat-conflicts.jsonl');
}

/** 追加式读取：同 id 取最后一条记录（即最新状态） */
export function readExportConflicts(rootDir: string): ExportConflict[] {
  const file = conflictLedgerFile(rootDir);
  if (!existsSync(file)) return [];
  let text = '';
  try { text = readFileSync(file, 'utf8'); } catch { return []; }
  const byId = new Map<string, ExportConflict>();
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const rec = JSON.parse(line) as ExportConflict;
      if (!rec || typeof rec.id !== 'string' || typeof rec.conversationId !== 'string') continue;
      byId.set(rec.id, rec);
    } catch {
      // 单行损坏不毁掉整本账
    }
  }
  return [...byId.values()];
}

/** 登记一条 ID 冲突（不覆盖、不合并，仅记账） */
export function appendExportConflict(rootDir: string, rec: ExportConflict): ExportConflict {
  writeFileSync(conflictLedgerFile(rootDir), `${JSON.stringify(rec)}\n`, { encoding: 'utf8', flag: 'a' });
  return rec;
}

/** 人工裁决：追加一条同 id 的新状态记录；只接受显式二选一，绝不静默合并 */
export function resolveExportConflict(
  rootDir: string,
  id: string,
  decision: Exclude<ConflictDecision, 'pending'>,
  at: number = Date.now(),
): { ok: boolean; conflict?: ExportConflict; error?: string } {
  const all = readExportConflicts(rootDir);
  const found = all.find((c) => c.id === id);
  if (!found) return { ok: false, error: '找不到这条待确认的 ID 冲突' };
  const next: ExportConflict = { ...found, status: decision, resolvedAt: at };
  appendExportConflict(rootDir, next);
  return { ok: true, conflict: next };
}

/** 判断一条审计快照是否缺少原始导出时间 */
export function snapshotMissingTime(snap: WebchatAuditSnapshot): boolean {
  if (!Number.isFinite(snap.exportedAt) || snap.exportedAt <= 0) return true;
  return !/^-\s*导出时间：\s*\S/m.test(String(snap.exportedMarkdown ?? ''));
}

/**
 * 从真实审计结果 + 冲突账本派生修复信号。
 * selectorDiagnostics 传 undefined 时按 0 计（未取数时不冒充检出问题）。
 */
export function deriveRepairSignals(opts: {
  snapshots: readonly WebchatAuditSnapshot[];
  auditSummary: Pick<AuditSummary, 'roleMismatch' | 'sessionsWithSnapshot'>;
  conflicts: readonly ExportConflict[];
  selectorDiagnostics?: number;
}): WebchatRepairSignals {
  return {
    snapshots: opts.snapshots.length,
    missingTime: opts.snapshots.filter(snapshotMissingTime).length,
    roleMismatch: Math.max(0, opts.auditSummary.roleMismatch ?? 0),
    selectorDiagnostics: Math.max(0, opts.selectorDiagnostics ?? 0),
    pendingConflicts: opts.conflicts.filter((c) => c.status === 'pending').length,
  };
}

/** 三条建议严格按用户口径；只有真实计数 > 0 才出现，0 时不铺静态文案 */
export function deriveRepairAdvice(signals: WebchatRepairSignals): RepairAdvice[] {
  const out: RepairAdvice[] = [];
  if (signals.missingTime > 0) {
    out.push({
      kind: 'missing_time', title: '缺时间', advice: '扩展重新导出，保留原始时间',
      count: signals.missingTime, action: 'reexport',
    });
  }
  const roleCount = signals.roleMismatch + signals.selectorDiagnostics;
  if (roleCount > 0) {
    out.push({
      kind: 'missing_role', title: '缺角色', advice: '检查站点选择器',
      count: roleCount, action: 'check_selectors',
    });
  }
  if (signals.pendingConflicts > 0) {
    out.push({
      kind: 'id_conflict', title: 'ID 冲突', advice: '不合并，转为人工确认',
      count: signals.pendingConflicts, action: 'manual_confirm',
    });
  }
  return out;
}

/** 完整性核对的每一行都对应一个真实读数；读不到就是 unknown，不冒充通过 */
export function deriveRepairChecks(opts: {
  dirOk: boolean;
  dir: string | null;
  lastAt: number | null;
  live: boolean;
  skipped: number;
  sites: number;
  auditSummary: Pick<AuditSummary, 'sessionsWithSnapshot' | 'accuracy' | 'missing' | 'extra' | 'truncated' | 'rewritten' | 'roleMismatch'>;
  signals: WebchatRepairSignals;
  advice: readonly RepairAdvice[];
}): RepairCheckRow[] {
  const s = opts.auditSummary;
  const auditStatus: RepairCheckRow['status'] = s.sessionsWithSnapshot === 0
    ? 'unknown'
    : s.accuracy === 1 && s.missing === 0 && s.extra === 0 && s.truncated === 0 && s.rewritten === 0 && s.roleMismatch === 0
      ? 'ok' : 'warn';
  const auditValue = s.sessionsWithSnapshot === 0
    ? '未取数 · 暂无原对话快照'
    : `${s.sessionsWithSnapshot} 份可比对 · 逐字一致率 ${((s.accuracy ?? 0) * 100).toFixed(1)}%`
      + (s.missing + s.extra + s.truncated + s.rewritten + s.roleMismatch > 0
        ? ` · 差异 ${s.missing + s.extra + s.truncated + s.rewritten + s.roleMismatch} 条` : '');
  const repairStatus: RepairCheckRow['status'] = opts.signals.snapshots === 0 && opts.signals.pendingConflicts === 0
    ? 'unknown' : opts.advice.length > 0 ? 'warn' : 'ok';
  const repairValue = opts.signals.snapshots === 0 && opts.signals.pendingConflicts === 0
    ? '未取数 · 尚未核对原对话与冲突账'
    : opts.advice.length > 0
      ? `${opts.advice.length} 类待处理（${opts.advice.map((a) => `${a.title} ${a.count}`).join(' · ')}）`
      : `已核对 ${opts.signals.snapshots} 份 · 未发现三类异常`;
  return [
    { label: '导出目录可写', status: opts.dirOk ? 'ok' : 'warn', value: opts.dir ?? '未读取' },
    { label: '有最近导入回执', status: opts.lastAt ? 'ok' : 'unknown', value: opts.lastAt ? String(opts.lastAt) : '未记录' },
    { label: '去重口径可读', status: opts.live ? 'ok' : 'unknown', value: opts.live ? `${opts.skipped} 条跳过` : '未取数' },
    { label: '来源站点可识别', status: opts.live && opts.sites > 0 ? 'ok' : 'unknown', value: opts.live ? `${opts.sites} 站` : '未取数' },
    { label: '导出逐条核对', status: auditStatus, value: auditValue },
    { label: '时间与角色 / ID', status: repairStatus, value: repairValue },
  ];
}
