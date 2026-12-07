// 规则块回归锁（2026-12-07）。
// 变异锚点：把「标记区替换」改成「直接追加」→ 幂等用例红灯。
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyRuleBlock, buildRuleBlock, detectRuleDrift, planApply, undoRuleBlock } from '../share/rules.ts';

let dir = '';
let target = '';

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'share-rules-'));
  target = join(dir, 'AGENTS.md');
  writeFileSync(target, '# 本地规则\n\n原有内容\n', 'utf8');
});
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

const block = (rev = 3): string => buildRuleBlock({ rev, root: dir });

describe('applyRuleBlock', () => {
  it('无标记 → 追加；二次执行字节不变（幂等）', () => {
    const first = applyRuleBlock(dir, target, block(3));
    expect(first.ok && first.applied).toBe(true);
    const after1 = readFileSync(target, 'utf8');
    const second = applyRuleBlock(dir, target, block(3));
    expect(second.ok && second.changed).toBe(false);
    expect(readFileSync(target, 'utf8')).toBe(after1);
  });

  it('有标记 → 整段替换，不重复堆叠', () => {
    applyRuleBlock(dir, target, block(3));
    applyRuleBlock(dir, target, block(4));
    const text = readFileSync(target, 'utf8');
    expect(text.match(/BEGIN agent-memory-share/g)).toHaveLength(1);
    expect(text).toContain('rev=4');
  });

  it('undo 恢复到应用前字节', () => {
    const before = readFileSync(target, 'utf8');
    const r = applyRuleBlock(dir, target, block(3));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    undoRuleBlock(target, { backup: r.backup });
    expect(readFileSync(target, 'utf8')).toBe(before);
  });

  it('目标非 AGENTS.md → 拒绝', () => {
    const other = join(dir, 'README.md');
    writeFileSync(other, 'x');
    const r = applyRuleBlock(dir, other, block());
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('E_SHARE_RULE_TARGET_FORBIDDEN');
  });

  it('写后超限 → 拒绝，不截断半条规则', () => {
    const r = applyRuleBlock(dir, target, block(), { maxChars: 30 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('E_SHARE_RULE_BUDGET');
    expect(readFileSync(target, 'utf8')).not.toContain('BEGIN agent-memory-share');
  });

  it('人工改过块 → hash 漂移；无 force 拒绝覆盖', () => {
    applyRuleBlock(dir, target, block(3));
    const tampered = readFileSync(target, 'utf8').replace('开工前按顺序读', '开工前不要读');
    writeFileSync(target, tampered, 'utf8');
    expect(detectRuleDrift(target)).toBe(true);
    const r = applyRuleBlock(dir, target, block(4));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('E_SHARE_CONFLICT');
  });

  it('dryRun 不落盘', () => {
    const before = readFileSync(target, 'utf8');
    const plan = planApply(target, block());
    expect(plan.changed).toBe(true);
    const r = applyRuleBlock(dir, target, block(), { dryRun: true });
    expect(r.ok).toBe(true);
    expect(readFileSync(target, 'utf8')).toBe(before);
  });
});
