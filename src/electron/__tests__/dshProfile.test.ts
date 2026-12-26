// 批次178（QUAL-02 残留）：dshProfile 写盘收敛到 atomicWriteFileSync —— 备份 + 原子替换 + 无 tmp 残留 + 备份轮转上限。
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DSH_MCP_ROW_ID, resolveDshProfile, wireDshProfile } from '../dshProfile.ts';

describe('批次178（QUAL-02 残留）：dshProfile 写盘收敛到 atomicWriteFileSync', () => {
  let home: string;
  beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'dshprof-')); });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  it('新增 memagent 行无 .tmp- 残留；重写先生成备份、备份最多保留 3 份', () => {
    const loc = resolveDshProfile(home, 'desktop');
    mkdirSync(loc.dir, { recursive: true });
    writeFileSync(loc.patchPath, '', 'utf8');
    const noPlugin = join(home, 'no-plugin');

    const r1 = wireDshProfile({
      home, profile: 'desktop', endpoint: 'http://127.0.0.1:8204/mcp', token: 'a'.repeat(32),
      pluginSourceDir: noPlugin, now: 1_700_000_000_000,
    });
    expect(r1.ok).toBe(true);
    expect(r1.changed).toBe(true);
    // 空文件已存在 → 先备份旧内容再原子替换
    expect(r1.backupPath).toBeTruthy();
    expect(readFileSync(r1.backupPath as string, 'utf8')).toBe('');
    expect(readFileSync(loc.patchPath, 'utf8')).toContain(DSH_MCP_ROW_ID);
    expect(readdirSync(loc.dir).some((f) => f.includes('.tmp-'))).toBe(false);

    let lastBackup: string | undefined;
    for (let i = 1; i <= 4; i++) {
      const r = wireDshProfile({
        home, profile: 'desktop', endpoint: 'http://127.0.0.1:8204/mcp', token: String(i).repeat(32),
        pluginSourceDir: noPlugin, now: 1_700_000_000_000 + i * 1000,
      });
      expect(r.ok).toBe(true);
      expect(r.changed).toBe(true);
      lastBackup = r.backupPath;
    }
    expect(lastBackup).toBeTruthy();
    expect(existsSync(lastBackup as string)).toBe(true);
    const backups = readdirSync(loc.dir).filter((f) => f.startsWith('cordis.patch.yml.bak-'));
    expect(backups.length).toBe(3);
    // 最新一份备份必须是上一版（令牌 3），证明备份发生在替换之前
    expect(readFileSync(lastBackup as string, 'utf8')).toContain('3'.repeat(32));
    expect(readdirSync(loc.dir).some((f) => f.includes('.tmp-'))).toBe(false);
    expect(readFileSync(loc.patchPath, 'utf8')).toContain('4'.repeat(32));
  });
});
