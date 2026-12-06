// SessionTypes（Phase 1）：可见性/摘要 schema 校验。LLM 输出不合法时必须回退，不能被静默修好。
import { describe, expect, it } from 'vitest';
import {
  isSessionVisibility,
  normalizeSessionTitle,
  resolveDefaultSessionVisibility,
  validateSessionSummary,
  SESSION_SUMMARY_SCHEMA_VERSION,
} from '../sessionTypes.ts';

describe('sessionTypes', () => {
  it('可见性枚举只认 private/project/team', () => {
    expect(isSessionVisibility('private')).toBe(true);
    expect(isSessionVisibility('project')).toBe(true);
    expect(isSessionVisibility('team')).toBe(true);
    expect(isSessionVisibility('public')).toBe(false);
    expect(isSessionVisibility(1)).toBe(false);
  });

  it('project_share 决定新会话默认可见性：全开=project，任一关闭=private，无开关按历史兼容=project', () => {
    expect(resolveDefaultSessionVisibility([])).toBe('project');
    expect(resolveDefaultSessionVisibility(['x', null])).toBe('project');
    expect(resolveDefaultSessionVisibility([true, true])).toBe('project');
    expect(resolveDefaultSessionVisibility([true, false, true])).toBe('private');
  });

  it('标题压平空白、控制字符并截断，不伪造内容', () => {
    expect(normalizeSessionTitle('  a\n\tb  ')).toBe('a b');
    expect(normalizeSessionTitle('x'.repeat(200)).length).toBeLessThanOrEqual(80);
  });

  it('合法摘要通过并保留 turn_ids 证据', () => {
    const r = validateSessionSummary({
      schema_version: SESSION_SUMMARY_SCHEMA_VERSION,
      goal: '实现会话共享',
      background: ['已有记忆库'],
      decisions: [{ text: '复用 project_id', rationale: '避免双源', turn_ids: ['t1'] }],
      constraints: ['L0 原文不出本机'],
      open_questions: ['UI 何时做'],
      next_actions: [{ text: '接 MCP', owner: 'dev', turn_ids: ['t2'] }],
      key_files: [{ path: 'src/electron/main.ts', why: '装配', turn_ids: ['t2'] }],
      pitfalls: ['格式漂移'],
    });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.decisions[0].turn_ids).toEqual(['t1']);
      expect(r.value.key_files[0].path).toBe('src/electron/main.ts');
    }
  });

  it('缺字段/错误 schema 版本/非字符串 turn_ids 都必须报错，不静默通过', () => {
    const bad = validateSessionSummary({
      schema_version: 99,
      goal: 'x',
      background: 'not-array',
      decisions: [{ text: 'd', turn_ids: [1] }],
      constraints: [],
      open_questions: [],
      next_actions: [],
      key_files: [],
      pitfalls: [],
    });
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.errors.join('|')).toContain('schema_version');
      expect(bad.errors.join('|')).toContain('background');
      expect(bad.errors.join('|')).toContain('turn_ids');
    }
  });
});