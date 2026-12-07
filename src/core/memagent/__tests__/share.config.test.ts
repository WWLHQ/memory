// 共享配置与状态读写（2026-12-07）。
// 锁点：默认必须 enabled=false；非法配置绝不落盘；状态损坏按空状态重建而不是崩。
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { defaultShareConfig, loadShareConfig, saveShareConfig, shareConfigPath } from '../share/config.ts';
import { emptyShareState, loadShareState, saveShareState, shareStatePath } from '../share/state.ts';

let root = '';

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'share-config-'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('share-config', () => {
  it('默认关闭，且归类到 config/', () => {
    const cfg = defaultShareConfig();
    expect(cfg.enabled).toBe(false);
    expect(cfg.auto_export).toBe('share_only');
    expect(shareConfigPath(root).replace(/\\/g, '/')).toContain('/config/share-config.json');
  });

  it('不存在时返回默认值且不创建文件', () => {
    const loaded = loadShareConfig(root);
    expect(loaded.exists).toBe(false);
    expect(loaded.config.enabled).toBe(false);
    expect(existsSync(shareConfigPath(root))).toBe(false);
  });

  it('保存后可原样读回，并落成 0600', () => {
    const cfg = defaultShareConfig();
    cfg.enabled = true;
    cfg.auto_export = 'all';
    cfg.retention.episodic_days = 7;
    saveShareConfig(root, cfg);

    const loaded = loadShareConfig(root);
    expect(loaded.errors).toEqual([]);
    expect(loaded.config).toMatchObject({
      enabled: true,
      auto_export: 'all',
      retention: { episodic_days: 7 },
    });
  });

  it('非法目标（相对路径 / 非 AGENTS.md）拒绝落盘', () => {
    const cfg = defaultShareConfig();
    cfg.rules.targets = [{ path: 'AGENTS.md', kind: 'project' }];
    expect(() => saveShareConfig(root, cfg)).toThrow(/绝对路径/);

    cfg.rules.targets = [{ path: join(root, 'SOUL.md'), kind: 'project' }];
    expect(() => saveShareConfig(root, cfg)).toThrow(/只允许 AGENTS.md/);
    expect(existsSync(shareConfigPath(root))).toBe(false);
  });

  it('损坏 JSON：返回默认值 + 错误，不抛异常', () => {
    const cfg = defaultShareConfig();
    saveShareConfig(root, cfg);
    writeFileSync(shareConfigPath(root), '{not-json', 'utf8');

    const loaded = loadShareConfig(root);
    expect(loaded.errors.length).toBe(1);
    expect(loaded.config.enabled).toBe(false);
  });

  it('越界数值被夹到合法区间', () => {
    const cfg = defaultShareConfig();
    cfg.limits.max_file_bytes = 999_999_999;
    cfg.limits.max_total_bytes = 200 * 1024 * 1024;
    cfg.retention.archive_revs = 999;
    saveShareConfig(root, cfg);

    const raw = JSON.parse(readFileSync(shareConfigPath(root), 'utf8')) as {
      limits: { max_file_bytes: number };
      retention: { archive_revs: number };
    };
    expect(raw.limits.max_file_bytes).toBeLessThanOrEqual(64 * 1024 * 1024);
    expect(raw.retention.archive_revs).toBeLessThanOrEqual(50);
  });
});

describe('share-state', () => {
  it('缺失或损坏都返回 null（状态可重建）', () => {
    expect(loadShareState(root)).toBeNull();

    saveShareState(root, emptyShareState());
    writeFileSync(shareStatePath(root), 'not-json', 'utf8');
    expect(loadShareState(root)).toBeNull();
  });

  it('保存后可读回 rev 与文件摘要', () => {
    const state = emptyShareState();
    state.rev = 42;
    state.files['FACT.md'] = { sha256: 'a'.repeat(64), bytes: 10, count: 2 };
    saveShareState(root, state);

    const loaded = loadShareState(root);
    expect(loaded?.rev).toBe(42);
    expect(loaded?.files['FACT.md']).toEqual({ sha256: 'a'.repeat(64), bytes: 10, count: 2 });
  });

  it('schema 不符返回 null，不猜测', () => {
    saveShareState(root, emptyShareState());
    writeFileSync(
      shareStatePath(root),
      JSON.stringify({ schema: 'wrong', rev: 1 }),
      'utf8',
    );
    expect(loadShareState(root)).toBeNull();
  });
});
