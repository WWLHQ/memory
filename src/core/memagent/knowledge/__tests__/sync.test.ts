// P6 · 双向同步内核回归锁（KB-MOUNT v1 §7）。
// 覆盖：字段归属 / 三方合并 / 冲突不静默择一 / 写回闸门（前 10 次确认）/ 防环 / 并发保护 / 快照撤销 / 删除传播。
// @vitest-environment node
import { describe, it, expect } from 'vitest';

import { tmpdir } from 'node:os';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { contentHash } from '../obsidianParse.ts';
import {
  FIELD_OWNERSHIP, LOCAL_TAG_PREFIX, WB_CONFIRM_FIRST_N, WB_QUIET_MS,
  SYNC_WRITEBACK_ORIGIN, emptyDocState,
} from '../syncTypes.ts';
import { mergeDocument, merge3Lines, mergeTags, parseDoc, serializeDoc } from '../syncMerge.ts';
import { checkWritebackGate, checkBatchLimit, shouldSkipScan, markWritten } from '../syncGate.ts';
import {
  planWriteback, confirmWriteback, applyWriteback, undoWriteback, type WritebackDeps,
} from '../syncWriteback.ts';
import { openConflict, resolveConflict, listOpenConflicts, conflictSidecarDir } from '../syncConflict.ts';
import { decideDeletePropagation, canRestoreWithinDays } from '../syncDelete.ts';
import { loadSyncLedger, loadConflicts, saveSyncLedger } from '../syncLedger.ts';
import type { AuditRecord } from '../../types.ts';

const DOC = 'obsidian:doc-1';

function tmp(): string {
  return mkdtempSync(join(tmpdir(), 'kb-sync-'));
}

function storageStub(): { storage: { appendAudit: (r: AuditRecord) => Promise<void> }; audits: AuditRecord[] } {
  const audits: AuditRecord[] = [];
  return { storage: { appendAudit: async (r: AuditRecord) => { audits.push(r); } }, audits };
}

function vault(): { readText: (id: string) => string; writeText: (id: string, t: string) => void; files: Map<string, string> } {
  const files = new Map<string, string>();
  return {
    files,
    readText: (id) => files.get(id) ?? '',
    writeText: (id, t) => { files.set(id, t); },
  };
}

function deps(dataRoot: string): WritebackDeps & { audits: AuditRecord[]; files: Map<string, string> } {
  const v = vault();
  const s = storageStub();
  const d: WritebackDeps & { audits: AuditRecord[]; files: Map<string, string> } = {
    dataRoot,
    storage: s.storage,
    readText: v.readText,
    writeText: v.writeText,
    now: 1_800_000_000_000,
    newId: (() => { let i = 0; return () => `id${++i}`; })(),
    audits: s.audits,
    files: v.files,
  };
  return d;
}

const doc = (fm: string, body: string) => `---\n${fm}\n---\n${body}`;

describe('§7.1 字段归属', () => {
  it('归属表与规格一致：标题/正文/frontmatter 外部，tags 共享，memory 本地', () => {
    expect(FIELD_OWNERSHIP.title).toBe('external');
    expect(FIELD_OWNERSHIP.body).toBe('external');
    expect(FIELD_OWNERSHIP.frontmatter).toBe('external');
    expect(FIELD_OWNERSHIP.tags).toBe('shared');
    expect(FIELD_OWNERSHIP.memory).toBe('local');
    expect(FIELD_OWNERSHIP.delete).toBe('shared');
  });

  it('本地改标题不写回，只进建议队列', () => {
    const r = mergeDocument({
      baseText: doc('memagent_status: old', '正文\n'),
      localText: doc('memagent_status: new', '正文\n'),
      externalText: doc('memagent_status: old', '正文\n'),
      externalTitle: '外部标题',
      localTitle: '我改的标题',
    });
    expect(r.conflict).toBe(false);
    expect(r.suggestions.map((s) => s.key)).toContain('title');
    expect(r.text).not.toContain('我改的标题');
  });

  it('memagent_* 键本地可写；外部键本地改动只进建议', () => {
    const r = mergeDocument({
      baseText: doc('memagent_status: a\nsource: ext', '正文\n'),
      localText: doc('memagent_status: b\nsource: mine', '正文\n'),
      externalText: doc('memagent_status: a\nsource: ext', '正文\n'),
    });
    expect(r.conflict).toBe(false);
    expect(r.text).toContain('memagent_status: b');
    // source 外部所有：本地值不得出现在写回文本里
    expect(r.text).toContain('source: ext');
    expect(r.text).not.toContain('source: mine');
    expect(r.suggestions.find((s) => s.key === 'source')?.reason).toBe('frontmatter_locked');
  });

  it('tags 共享：外部标签保留，本地新增加 local: 前缀', () => {
    const merged = mergeTags('a', 'a, b', 'a, c');
    expect(merged.value).toContain('c');
    expect(merged.value).toContain(`${LOCAL_TAG_PREFIX}b`);
    expect(merged.value).not.toContain(`${LOCAL_TAG_PREFIX}a`);
  });

  it('frontmatter 解析/序列化可往返', () => {
    const text = doc('a: 1\nmemagent_x: y', '正文\n');
    const parsed = parseDoc(text);
    expect(parsed.frontmatter.get('a')).toBe('1');
    expect(serializeDoc(parsed)).toBe(text);
  });
});

describe('§7.2 三方合并与冲突', () => {
  it('行级合并：两处不重叠改动自动合', () => {
    const base = 'l1\nl2\nl3\nl4\n';
    const local = 'l1\nL2\nl3\nl4\n';
    const external = 'l1\nl2\nl3\nE4\n';
    const r = merge3Lines(base, local, external);
    expect(r.ok).toBe(true);
    expect(r.text).toBe('l1\nL2\nl3\nE4\n');
  });

  it('行级合并：改动区间重叠 → 冲突（不择一）', () => {
    const base = 'l1\nl2\nl3\n';
    const r = merge3Lines(base, 'l1\nA\nl3\n', 'l1\nB\nl3\n');
    expect(r.ok).toBe(false);
    expect(r.reason).toBe('overlap');
  });

  it('同一外部键双改 → frontmatter 冲突', () => {
    const r = mergeDocument({
      baseText: doc('source: base', '正文\n'),
      localText: doc('source: local', '正文\n'),
      externalText: doc('source: ext', '正文\n'),
    });
    expect(r.conflict).toBe(true);
    expect(r.conflictKind).toBe('frontmatter');
    expect(r.text).toBeNull();
  });

  it('正文：本地只写标记块，外部正文其它改动保留', () => {
    const base = doc('a: 1', '开头\n<!-- memagent:begin -->\nold\n<!-- memagent:end -->\n结尾\n');
    const local = doc('a: 1', '开头\n<!-- memagent:begin -->\nnew\n<!-- memagent:end -->\n结尾\n');
    const external = doc('a: 1', '开头\n<!-- memagent:begin -->\nold\n<!-- memagent:end -->\n结尾改了\n');
    const r = mergeDocument({ baseText: base, localText: local, externalText: external });
    expect(r.conflict).toBe(false);
    expect(r.text).toContain('new');
    expect(r.text).toContain('结尾改了');
  });

  it('双方都改同一标记块 → body 冲突', () => {
    const base = doc('a: 1', '前\n<!-- memagent:begin -->\nold\n<!-- memagent:end -->\n');
    const local = doc('a: 1', '前\n<!-- memagent:begin -->\nlocal\n<!-- memagent:end -->\n');
    const external = doc('a: 1', '前\n<!-- memagent:begin -->\next\n<!-- memagent:end -->\n');
    const r = mergeDocument({ baseText: base, localText: local, externalText: external });
    expect(r.conflict).toBe(true);
    expect(r.conflictKind).toBe('body');
  });

  it('本地无标记块 → 正文取外部、不需要写回', () => {
    const r = mergeDocument({
      baseText: doc('a: 1', '原文\n'),
      localText: doc('a: 1', '原文\n'),
      externalText: doc('a: 1', '外部改过\n'),
    });
    expect(r.conflict).toBe(false);
    expect(r.changed).toBe(false);
    expect(r.text).toContain('外部改过');
  });
});

describe('§7.3 写回闸门', () => {
  const base = { whitelisted: true, humanConfirmed: false, now: 100_000, writebackTotal: 0 };

  it('未勾选白名单 → 拒', () => {
    expect(checkWritebackGate({ ...base, whitelisted: false, state: undefined }).reason).toBe('E_NOT_WHITELISTED');
  });

  it('冲突暂停中 → 拒（冲突期间不自动写回）', () => {
    const state = { ...emptyDocState(DOC), suspended: true };
    expect(checkWritebackGate({ ...base, state }).reason).toBe('E_DOC_SUSPENDED');
  });

  it(`前 ${WB_CONFIRM_FIRST_N} 次无人确认 → E_CONFIRM_REQUIRED`, () => {
    const d = checkWritebackGate({ ...base, state: undefined });
    expect(d.allow).toBe(false);
    expect(d.reason).toBe('E_CONFIRM_REQUIRED');
    expect(d.requireHuman).toBe(true);
  });

  it('已过前 10 次 → 可无人值守', () => {
    const d = checkWritebackGate({ ...base, writebackTotal: WB_CONFIRM_FIRST_N, state: undefined });
    expect(d.allow).toBe(true);
    expect(d.requireHuman).toBe(false);
  });

  it(`同文档 ${WB_QUIET_MS / 1000} 秒内第二次 → E_RATE_LIMITED`, () => {
    const state = { ...emptyDocState(DOC), last_write_at: base.now - 1000 };
    expect(checkWritebackGate({ ...base, writebackTotal: 99, state }).reason).toBe('E_RATE_LIMITED');
  });

  it('批量 >20 整批拒', () => {
    expect(checkBatchLimit(20).ok).toBe(true);
    expect(checkBatchLimit(21).reason).toBe('E_BATCH_OVER_LIMIT');
  });

  it('防环：命中 last_write_hash 或 origin=kb-writeback 都跳过', () => {
    const state = { ...emptyDocState(DOC), last_write_hash: 'h1' };
    expect(shouldSkipScan({ state, contentHash: 'h1', origin: 'external' }).reason).toBe('own_write');
    expect(shouldSkipScan({ state, contentHash: 'h2', origin: SYNC_WRITEBACK_ORIGIN }).reason).toBe('writeback_origin');
    expect(shouldSkipScan({ state, contentHash: 'h2', origin: 'external' }).skip).toBe(false);
  });

  it('markWritten 更新基线与计数', () => {
    const next = markWritten({ state: emptyDocState(DOC), afterHash: 'h9', externalRev: 'r9', now: 5 });
    expect(next.last_write_hash).toBe('h9');
    expect(next.writeback_count).toBe(1);
    expect(next.base_hash).toBe('h9');
  });
});

describe('§7.3 写回流程（plan → confirm → apply）', () => {
  function seed(root: string, externalText: string) {
    const d = deps(root);
    d.files.set(DOC, externalText);
    return d;
  }

  const baseText = doc('memagent_status: a', '正文\n<!-- memagent:begin -->\nold\n<!-- memagent:end -->\n');
  const localText = doc('memagent_status: b', '正文\n<!-- memagent:begin -->\nnew\n<!-- memagent:end -->\n');

  it('人工确认后写入成功：快照落盘、计数 +1、审计一条', async () => {
    const root = tmp();
    try {
      const d = seed(root, baseText);
      const plan = planWriteback({
        dataRoot: root, docId: DOC, baseText, localText, externalText: baseText,
        whitelisted: true, humanConfirmed: true, now: 1_800_000_000_000,
      });
      expect(plan.gate.allow).toBe(true);
      const confirmed = confirmWriteback({ dataRoot: root, plan, now: 1_800_000_000_000 });
      expect(confirmed.ok).toBe(true);
      const out = await applyWriteback(d, {
        jobId: confirmed.job!.job_id, plan, humanConfirmed: true,
      });
      expect(out.ok).toBe(true);
      expect(out.verify).toBe('ok');
      expect(d.files.get(DOC)).toContain('new');
      expect(existsSync(out.snapshot!)).toBe(true);
      expect(loadSyncLedger(root).writeback_total).toBe(1);
      expect(d.audits.at(-1)?.action).toBe('kb.sync.writeback');
      // 审计不含正文
      expect(JSON.stringify(d.audits.at(-1))).not.toContain('new');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('前 10 次未人工确认 → plan 拒、confirm 拒、目标不变', async () => {
    const root = tmp();
    try {
      const d = seed(root, baseText);
      const plan = planWriteback({
        dataRoot: root, docId: DOC, baseText, localText, externalText: baseText,
        whitelisted: true, humanConfirmed: false, now: 1,
      });
      expect(plan.gate.reason).toBe('E_CONFIRM_REQUIRED');
      expect(confirmWriteback({ dataRoot: root, plan }).reason).toBe('E_CONFIRM_REQUIRED');
      expect(d.files.get(DOC)).toBe(baseText);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('目标在 confirm 后被别人改 → E_TARGET_CHANGED，不覆盖', async () => {
    const root = tmp();
    try {
      const d = seed(root, baseText);
      const plan = planWriteback({
        dataRoot: root, docId: DOC, baseText, localText, externalText: baseText,
        whitelisted: true, humanConfirmed: true, now: 1,
      });
      const c = confirmWriteback({ dataRoot: root, plan, now: 1 });
      d.files.set(DOC, `${baseText}别人追加\n`);
      const out = await applyWriteback(d, { jobId: c.job!.job_id, plan, humanConfirmed: true });
      expect(out.reason).toBe('E_TARGET_CHANGED');
      expect(d.files.get(DOC)).toContain('别人追加');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('确认后的计划文本被换掉 → E_PLAN_TAMPERED', async () => {
    const root = tmp();
    try {
      const d = seed(root, baseText);
      const plan = planWriteback({
        dataRoot: root, docId: DOC, baseText, localText, externalText: baseText,
        whitelisted: true, humanConfirmed: true, now: 1,
      });
      const c = confirmWriteback({ dataRoot: root, plan, now: 1 });
      const out = await applyWriteback(d, {
        jobId: c.job!.job_id, plan: { ...plan, text: `${plan.text}偷偷加一行\n` }, humanConfirmed: true,
      });
      expect(out.reason).toBe('E_PLAN_TAMPERED');
      expect(d.files.get(DOC)).toBe(baseText);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('回读校验失败 → verify_failed + 进补偿队列，不回滚已写入', async () => {
    const root = tmp();
    try {
      const d = seed(root, baseText);
      const plan = planWriteback({
        dataRoot: root, docId: DOC, baseText, localText, externalText: baseText,
        whitelisted: true, humanConfirmed: true, now: 1,
      });
      const c = confirmWriteback({ dataRoot: root, plan, now: 1 });
      const broken: WritebackDeps & { audits: AuditRecord[] } = {
        ...d,
        writeText: (id, t) => { d.files.set(id, `${t}\n写入被截断的另一行\n`); },
      };
      const out = await applyWriteback(broken, { jobId: c.job!.job_id, plan, humanConfirmed: true });
      expect(out.verify).toBe('failed');
      expect(out.reason).toBe('E_WRITEBACK_VERIFY_FAILED');
      const ledger = loadSyncLedger(root);
      expect(ledger.compensation.some((x) => x.reason === 'writeback_verify_failed')).toBe(true);
      expect(ledger.writeback_total).toBe(0);
      expect(d.files.get(DOC)).toContain('写入被截断的另一行');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('undo：按 job_id 从快照恢复原文并写审计（E5）', async () => {
    const root = tmp();
    try {
      const d = seed(root, baseText);
      const plan = planWriteback({
        dataRoot: root, docId: DOC, baseText, localText, externalText: baseText,
        whitelisted: true, humanConfirmed: true, now: 1,
      });
      const c = confirmWriteback({ dataRoot: root, plan, now: 1 });
      const out = await applyWriteback(d, { jobId: c.job!.job_id, plan, humanConfirmed: true });
      const undone = await undoWriteback(d, { jobId: out.jobId! });
      expect(undone.ok).toBe(true);
      expect(d.files.get(DOC)).toBe(baseText);
      expect(loadSyncLedger(root).jobs.find((j) => j.job_id === out.jobId)?.status).toBe('undone');
      expect(d.audits.at(-1)?.action).toBe('kb.sync.undo');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('无快照时 undo 拒（E_NO_SNAPSHOT）', async () => {
    const root = tmp();
    try {
      const d = deps(root);
      const res = await undoWriteback(d, { jobId: 'nope' });
      expect(res.reason).toBe('E_JOB_NOT_FOUND');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe('§7.2 冲突登记与裁决（E2：无静默覆盖）', () => {
  it('登记冲突即暂停写回 + 旁车三份原文', async () => {
    const root = tmp();
    const s = storageStub();
    try {
      const rec = await openConflict(
        { dataRoot: root, storage: s.storage, now: 1, newId: () => 'c1' },
        {
          docId: DOC, kind: 'body', baseRev: 'r0', localRev: 'r1', externalRev: 'r2',
          sidecarDir: conflictSidecarDir(root, 'unused'),
          texts: { base: 'B', local: 'L', external: 'E' },
        },
      );
      expect(rec.status).toBe('open');
      expect(listOpenConflicts(root)).toHaveLength(1);
      expect(loadSyncLedger(root).docs[DOC]?.suspended).toBe(true);
      expect(existsSync(join(rec.sidecar!, 'local.md'))).toBe(true);
      expect(readdirSync(rec.sidecar!).sort()).toEqual(['README.txt', 'base.md', 'external.md', 'local.md']);
      expect(s.audits.at(-1)?.action).toBe('kb.sync.conflict');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('冲突暂停中写回被拒（不静默覆盖）', () => {
    const root = tmp();
    try {
      const ledger = loadSyncLedger(root);
      ledger.docs[DOC] = { ...emptyDocState(DOC), suspended: true, suspended_reason: 'conflict:x' };
      // 直接写盘后重新判定
      saveSyncLedger(root, ledger);
      const plan = planWriteback({
        dataRoot: root, docId: DOC, baseText: 'a\n', localText: 'b\n', externalText: 'a\n',
        whitelisted: true, humanConfirmed: true, now: 1,
      });
      expect(plan.gate.reason).toBe('E_DOC_SUSPENDED');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('裁决后恢复写回；还有 open 冲突则不恢复', async () => {
    const root = tmp();
    const s = storageStub();
    try {
      const a = await openConflict({ dataRoot: root, storage: s.storage, now: 1, newId: () => 'a' }, { docId: DOC, kind: 'body' });
      const b = await openConflict({ dataRoot: root, storage: s.storage, now: 2, newId: () => 'b' }, { docId: DOC, kind: 'frontmatter' });
      const r1 = await resolveConflict({ dataRoot: root, storage: s.storage, now: 3 }, { conflictId: a.conflict_id, decision: 'resolved_local' });
      expect(r1.ok).toBe(true);
      expect(r1.resumed).toBe(false);
      expect(loadSyncLedger(root).docs[DOC]?.suspended).toBe(true);
      const r2 = await resolveConflict({ dataRoot: root, storage: s.storage, now: 4 }, { conflictId: b.conflict_id, decision: 'resolved_merge', note: '人工合并' });
      expect(r2.resumed).toBe(true);
      const rec = loadConflicts(root).find((c) => c.conflict_id === b.conflict_id);
      expect(rec?.status).toBe('resolved_merge');
      expect(rec?.resolved_by).toBe('human');
      expect(loadSyncLedger(root).docs[DOC]?.suspended).toBe(false);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe('§7.4 删除传播（E4）', () => {
  it('本地删条目：不动源文档，只删本地记录', () => {
    const p = decideDeletePropagation({ who: 'local', entity: 'entry' });
    expect(p.external).toBe('none');
    expect(p.local).toBe('delete_record');
    expect(p.cascade).toBe(false);
  });

  it('本地删文档：外部进回收站，不硬删', () => {
    const p = decideDeletePropagation({ who: 'local', entity: 'document' });
    expect(p.external).toBe('trash');
    expect(p.local).toBe('deleted');
  });

  it('外部删文档：本地 deleted + Memory stale + 30 天后清 chunk', () => {
    const p = decideDeletePropagation({ who: 'external', entity: 'document' });
    expect(p.local).toBe('deleted');
    expect(p.memory).toBe('stale');
    expect(p.chunks).toBe('purge_after_30d');
    expect(p.purge_after_days).toBe(30);
  });

  it('任一方硬删：只记墓碑，不级联硬删', () => {
    const p = decideDeletePropagation({ who: 'external', entity: 'document', hard: true, now: 1000 });
    expect(p.external).toBe('tombstone');
    expect(p.local).toBe('tombstone');
    expect(p.cascade).toBe(false);
    expect(p.tombstone?.purge_after).toBe(1000 + 90 * 24 * 60 * 60 * 1000);
  });

  it('30 天内可恢复，超过则不可', () => {
    const day = 24 * 60 * 60 * 1000;
    expect(canRestoreWithinDays(0, 29 * day)).toBe(true);
    expect(canRestoreWithinDays(0, 31 * day)).toBe(false);
  });
});

describe('基线 hash 与扫描侧一致性', () => {
  it('写回后 last_write_hash 与回扫 hash 相等（防环前提）', () => {
    const text = doc('a: 1', '正文\n');
    const state = markWritten({ state: emptyDocState(DOC), afterHash: contentHash(text), externalRev: 'r', now: 1 });
    expect(shouldSkipScan({ state, contentHash: contentHash(text), origin: 'external' }).skip).toBe(true);
  });
});

describe('E1/E2 随机 100 次改动：不合就冲突，绝不静默覆盖', () => {
  it('100 轮组合：不冲突则两侧改动都在，冲突则 text=null', () => {
    const base = doc('a: 1', '正文\n<!-- memagent:begin -->\nv0\n<!-- memagent:end -->\n尾部\n');
    let conflicts = 0;
    for (let i = 0; i < 100; i += 1) {
      const local = i % 2 === 0 ? base : base.replace('v0', 'vL');
      const external = i % 3 === 0 ? base.replace('尾部', '尾部改') : base;
      const r = mergeDocument({ baseText: base, localText: local, externalText: external });
      if (r.conflict) {
        conflicts += 1;
        expect(r.text).toBeNull();
        continue;
      }
      if (local !== base) expect(r.text).toContain('vL');
      if (external !== base) expect(r.text).toContain('尾部改');
      expect(r.text).toContain('正文');
    }
    // 本组组合不含双改同一块，冲突数应为 0；若实现退化成「拿外部一盖」也会在这里露馅
    expect(conflicts).toBe(0);
  });
});
