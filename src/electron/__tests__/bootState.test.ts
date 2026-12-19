// P2-01 回归（2026-12-18）：启动状态机。核心判据——失败态重入必须 throw（显式报错），
// 不能再像旧布尔锁那样 quietly return（窗口起不来且无提示）。
import { describe, expect, it } from 'vitest';
import { nextPhase, onReentry, shouldRunBootstrap } from '../bootState.ts';

describe('启动状态机（P2-01）', () => {
  it('只有 idle 才执行 bootstrap 主体', () => {
    expect(shouldRunBootstrap('idle')).toBe(true);
    expect(shouldRunBootstrap('starting')).toBe(false);
    expect(shouldRunBootstrap('done')).toBe(false);
    expect(shouldRunBootstrap('failed')).toBe(false);
  });

  it('进行中/已完成重入 → return（不二次注册 IPC/抢端口）', () => {
    const err = new Error('首次失败');
    expect(onReentry('starting', err)).toBe('return');
    expect(onReentry('done', err)).toBe('return');
  });

  it('失败态重入 → throw，把首次错误抛给调用方显式报错（P2-01 核心）', () => {
    const err = new Error('首次失败');
    expect(onReentry('failed', err)).toBe('throw');
  });

  it('状态迁移：idle 成功→done；失败→failed；done 不被后续失败改写', () => {
    expect(nextPhase('idle', 'ok')).toBe('done');
    expect(nextPhase('starting', 'error')).toBe('failed');
    expect(nextPhase('done', 'error')).toBe('done');
  });
});
