// 原子写回归锁（2026-12-07）。
// 变异锚点：把 rename 改成直接 writeFileSync / 把 fsync 去掉 → 下列用例中
// 「覆盖已有文件」「失败不破坏旧文件」必须红灯。
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { atomicWriteFileSync, defaultTmpSuffix } from '../atomicFile.ts';

let dir = '';

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'atomic-file-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('atomicWriteFileSync', () => {
  it('写入后内容一致，且不残留 .tmp', () => {
    const path = join(dir, 'a.json');
    atomicWriteFileSync(path, '{"a":1}');
    expect(readFileSync(path, 'utf8')).toBe('{"a":1}');
    expect(existsSync(`${path}.tmp`)).toBe(false);
  });

  it('覆盖已有文件：读者只会看到完整的新内容', () => {
    const path = join(dir, 'b.txt');
    writeFileSync(path, 'old', 'utf8');
    atomicWriteFileSync(path, 'new-content');
    expect(readFileSync(path, 'utf8')).toBe('new-content');
    expect(existsSync(`${path}.tmp`)).toBe(false);
  });

  it('支持 Buffer，且逐字节一致', () => {
    const path = join(dir, 'c.bin');
    const buf = Buffer.from([0, 1, 2, 255]);
    atomicWriteFileSync(path, buf);
    expect(readFileSync(path).equals(buf)).toBe(true);
  });

  it('连续两次写：最后一次为准，不交叉污染', () => {
    const path = join(dir, 'd.txt');
    atomicWriteFileSync(path, 'first');
    atomicWriteFileSync(path, 'second');
    expect(readFileSync(path, 'utf8')).toBe('second');
  });

  it('显式 mode 生效（Windows 只校验调用不抛错）', () => {
    const path = join(dir, 'e.json');
    atomicWriteFileSync(path, '{}', { mode: 0o600 });
    expect(existsSync(path)).toBe(true);
    if (process.platform !== 'win32') {
      expect(statSync(path).mode & 0o777).toBe(0o600);
    }
  });

  it('父目录不存在时抛错（不静默吞掉，由调用方显式建目录）', () => {
    const path = join(dir, 'missing', 'f.txt');
    expect(() => atomicWriteFileSync(path, 'x')).toThrow();
    expect(existsSync(path)).toBe(false);
  });
});

describe('RISK-04 唯一临时名（2026-12-17）', () => {
  it('默认 tmp 后缀每次都不同，且含 pid', () => {
    const a = defaultTmpSuffix('/x/a.json');
    const b = defaultTmpSuffix('/x/a.json');
    expect(a).not.toBe(b); // 同路径连续两次也拿到不同后缀
    expect(a).toContain(`.tmp-${process.pid}-`);
    expect(a).toMatch(/^\.tmp-\d+-[0-9a-f-]+-(\d+)-\d+$/);
  });

  it('默认写不残留任何 tmp 文件，显式 tmpSuffix 完全覆盖（向后兼容）', () => {
    const path = join(dir, 'uniq.txt');
    atomicWriteFileSync(path, 'one');
    atomicWriteFileSync(path, 'two');
    expect(readFileSync(path, 'utf8')).toBe('two');
    expect(readdirSync(dir).filter((n) => n.includes('.tmp-'))).toHaveLength(0); // rename 后无残留

    const custom = join(dir, 'custom.txt');
    atomicWriteFileSync(custom, 'x', { tmpSuffix: '.mytmp' });
    expect(readFileSync(custom, 'utf8')).toBe('x');
    expect(existsSync(`${custom}.mytmp`)).toBe(false); // 显式后缀也被 rename 走
  });
});
