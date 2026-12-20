// 落盘与提交点回归锁（2026-12-07）。
// 变异锚点：把 commitManifest 提前到内容写入之前 → 第 2 条红灯。
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertSafeRel, commitManifest, detectDrift, ensureDirs, pruneArchive, readManifest, shareRoot, writeShareFile } from '../share/store.ts';
import { SHARE_SCHEMA, type ShareManifest, type ShareState } from '../share/types.ts';

let dir = '';
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'share-store-')); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

const manifest = (rev: number): ShareManifest => ({
  schema: SHARE_SCHEMA.manifest,
  rev,
  generated_at: 1,
  generated_at_iso: '2026-12-07T00:00:00+08:00',
  source: { memory_count: 1, selected: 1, audit_tail: 0 },
  selection: { excluded: 0, reasons: {} },
  files: [],
  degraded: [],
  rules: { applied_rev: null, targets: [] },
  gates: { sanitize: 'pass', secret_scan: 'pass', injection_scan: 'pass' },
});

describe('store 提交点', () => {
  it('没有 manifest 时读者看到「未导出」，不会读到半套', () => {
    ensureDirs(dir);
    writeShareFile(dir, 'FACT.md', '半套内容', { maxFileBytes: 1024 });
    expect(readManifest(dir)).toBeNull();
  });

  it('旧 manifest 在新内容写入后仍然指向旧 rev（崩溃安全）', () => {
    ensureDirs(dir);
    commitManifest(dir, manifest(1));
    writeShareFile(dir, 'FACT.md', '新内容', { maxFileBytes: 1024 });
    expect(readManifest(dir)?.rev).toBe(1);
  });

  it('外部手改投影 → drifted，不自动吸收', () => {
    ensureDirs(dir);
    const r = writeShareFile(dir, 'FACT.md', '原始', { maxFileBytes: 1024 });
    commitManifest(dir, { ...manifest(2), files: [{ path: 'FACT.md', bytes: (r as { bytes: number }).bytes, sha256: (r as { sha256: string }).sha256 }] });
    const state: ShareState = { schema: SHARE_SCHEMA.state, rev: 2, last_export_at: 1, last_mode: 'full', source_digest: null, files: { 'FACT.md': { sha256: (r as { sha256: string }).sha256, bytes: 3, count: 1 } }, rules: {}, last_error: null };
    expect(detectDrift(dir, state).drifted).toBe(false);
    writeFileSync(join(shareRoot(dir), 'FACT.md'), '被手改', 'utf8');
    expect(detectDrift(dir, state).drifted).toBe(true);
  });

  it('归档只保留最近 keep 份', () => {
    ensureDirs(dir);
    for (let i = 1; i <= 7; i += 1) mkdirSync(join(shareRoot(dir), 'archive', `rev-${i}`), { recursive: true });
    const removed = pruneArchive(dir, 5);
    expect(removed).toEqual(['rev-1', 'rev-2']);
    expect(existsSync(join(shareRoot(dir), 'archive', 'rev-7'))).toBe(true);
  });

  it('拒绝路径穿越', () => {
    ensureDirs(dir);
    expect(() => writeShareFile(dir, '../escape.md', 'x', { maxFileBytes: 10 })).toThrow();
    expect(existsSync(join(dir, 'escape.md'))).toBe(false);
  });

  it('RISK-10：拒绝 Windows ADS、保留设备名与尾随点/空格，正常相对路径放行', () => {
    expect(assertSafeRel('memory/FACT.md')).toBeTruthy();
    for (const bad of ['a.md:$DATA', 'CON', 'sub/NUL.txt', 'dir./x.md', 'dir /x.md', 'C:/x', '../x']) {
      expect(() => assertSafeRel(bad)).toThrow();
    }
  });
});
