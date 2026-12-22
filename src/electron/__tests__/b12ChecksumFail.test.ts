// B-12：账本读取 / JSON 解析失败不得折叠成「0 个校验失败」，必须报不可用并带诊断。
import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checksumFailOf, getMonitorStats } from '../agentProbe.ts';

function withDir(fn: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'agent-probe-'));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('B-12 checksumFailOf：账本不可读 → null + 诊断（不是 0）', () => {
  it('未初始化 → checksumFail / checksumError 都是 null', () => {
    const s = getMonitorStats();
    expect(s.checksumFail).toBeNull();
    expect(s.checksumError).toBeNull();
  });

  it('账本缺失 → 不可用 + 不存在诊断', () => {
    withDir((dir) => {
      const r = checksumFailOf(dir);
      expect(r.fail).toBeNull();
      expect(r.error).toMatch(/账本不存在/);
    });
  });

  it('JSON 非法 → 不可用 + 解析诊断', () => {
    withDir((dir) => {
      writeFileSync(join(dir, 'memories.db.json'), '{not-json', 'utf8');
      const r = checksumFailOf(dir);
      expect(r.fail).toBeNull();
      expect(r.error).toMatch(/读取\/解析失败/);
    });
  });

  it('结构非法（顶层非对象 / memories 类型不对）→ 不可用 + 结构诊断', () => {
    withDir((dir) => {
      const p = join(dir, 'memories.db.json');
      writeFileSync(p, 'null', 'utf8');
      const a = checksumFailOf(dir);
      expect(a.fail).toBeNull();
      expect(a.error).toMatch(/结构非法/);
      writeFileSync(p, JSON.stringify({ memories: 'oops' }), 'utf8');
      const b = checksumFailOf(dir);
      expect(b.fail).toBeNull();
      expect(b.error).toMatch(/结构非法/);
    });
  });

  it('成功扫描才算数：条数不一致 → 真实失败数，全部一致 → 0', () => {
    withDir((dir) => {
      const p = join(dir, 'memories.db.json');
      const content = 'hello';
      const sha256 = createHash('sha256').update(content, 'utf8').digest('hex');
      writeFileSync(p, JSON.stringify({
        memories: [
          { content, sha256 },
          { content: 'tampered', sha256 },
        ],
      }), 'utf8');
      expect(checksumFailOf(dir)).toEqual({ fail: 1, error: null });
      writeFileSync(p, JSON.stringify({ memories: [{ content, sha256 }] }), 'utf8');
      expect(checksumFailOf(dir)).toEqual({ fail: 0, error: null });
    });
  });
});
