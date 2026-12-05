// 职责：审计归档备份清单必须跟随 ledgerDir，且只复制普通归档文件。
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { listAuditArchiveSources } from '../auditArchiveBackup.ts';

describe('auditArchiveBackupSources（2026-12-05）', () => {
  it('枚举 AUDIT_PATH 同级 audit-archive，保留 audit-archive/ 相对名并忽略子目录', () => {
    const root = mkdtempSync(join(tmpdir(), 'mam-audit-archive-'));
    const data = join(root, 'custom-ledger-dir');
    const archive = join(data, 'audit-archive');
    mkdirSync(join(archive, 'nested'), { recursive: true });
    writeFileSync(join(data, 'audit.jsonl'), '{"seq":1}\n');
    writeFileSync(join(archive, 'audit-2026-12-01.jsonl'), '{"seq":0}\n');
    writeFileSync(join(archive, 'audit-2026-12-02.jsonl'), '{"seq":1}\n');
    const sources = listAuditArchiveSources(join(data, 'audit.jsonl'));
    expect(sources.map((s) => s.name)).toEqual([
      join('audit-archive', 'audit-2026-12-01.jsonl'),
      join('audit-archive', 'audit-2026-12-02.jsonl'),
    ]);
    expect(sources[0]?.src.startsWith(data)).toBe(true);
  });

  it('没有归档目录时返回空清单，不影响五源常规备份', () => {
    const root = mkdtempSync(join(tmpdir(), 'mam-audit-noarchive-'));
    expect(listAuditArchiveSources(join(root, 'audit.jsonl'))).toEqual([]);
  });
});
