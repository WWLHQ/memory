// 批次159 QUAL-07：备份域从 main.ts 抽出后的契约（init 注入路径、配置读写、备份路径映射）
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  backupPaths, initBackupService, listBackups, loadBackupConfig, resetBackupServiceForTests, saveBackupConfig,
} from '../backupService.ts';

const silent = () => {};
function setup(root: string): string {
  const cfg = join(root, 'backup-config.json');
  initBackupService({
    userData: () => root,
    dbPath: () => join(root, 'memories.db.json'),
    l0DbPath: () => join(root, 'memories.l0.json'),
    l0KeyringPath: () => join(root, 'l0-keyring.json'),
    auditPath: () => join(root, 'audit.jsonl'),
    configPath: () => cfg,
    dataRootPointer: () => join(root, 'data-root.json'),
    mlog: silent,
    flushJournal: silent,
    appendAudit: silent,
    relaunch: silent,
  });
  return cfg;
}

describe('批次159 QUAL-07：backupService（main.ts 备份域抽出）', () => {
  afterEach(() => resetBackupServiceForTests());

  it('未初始化时明确抛错，不静默用空路径', () => {
    resetBackupServiceForTests();
    expect(() => loadBackupConfig()).toThrow('尚未初始化');
  });

  it('saveBackupConfig 原子落盘，loadBackupConfig 合并缺省值', () => {
    const root = mkdtempSync(join(tmpdir(), 'mam-bk-svc-'));
    try {
      const cfg = setup(root);
      expect(loadBackupConfig()).toEqual({ enabled: false, dir: '', hour: 3, minute: 0, keepCount: 7 });
      saveBackupConfig({ ...loadBackupConfig(), enabled: true, hour: 5, minute: 30 });
      expect(existsSync(cfg)).toBe(true);
      expect(existsSync(`${cfg}.tmp`)).toBe(false);
      expect((JSON.parse(readFileSync(cfg, 'utf8')) as { hour: number }).hour).toBe(5);
      writeFileSync(cfg, JSON.stringify({ enabled: true }), 'utf8'); // 缺字段 → 补缺省
      const merged = loadBackupConfig();
      expect(merged.enabled).toBe(true);
      expect(merged.hour).toBe(3);
      expect(merged.keepCount).toBe(7);
    } finally {
      resetBackupServiceForTests();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('backupPaths 跟随注入的库/密钥环/审计路径；空备份目录 listBackups 返回空列表', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mam-bk-svc2-'));
    try {
      setup(root);
      expect(backupPaths()).toEqual({
        ledger: join(root, 'memories.db.json'),
        journal: `${join(root, 'memories.db.json')}.journal.jsonl`,
        l0: join(root, 'memories.l0.json'),
        keyring: join(root, 'l0-keyring.json'),
        audit: join(root, 'audit.jsonl'),
      });
      const listed = await listBackups();
      expect(listed.items).toEqual([]);
    } finally {
      resetBackupServiceForTests();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
