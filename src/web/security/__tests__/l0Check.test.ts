// L0 安全检查口径锁（2026-12-07）。
// 变异锚点：
//   · 把 unlocked 从 hint 改回 warn → 第 1 条红灯；
//   · 把动作文案固定成「去解锁」→ 第 2 条红灯；
//   · 把成员只读算成 err → 第 3 条红灯。
import { describe, expect, it } from 'vitest';
import { l0ActionLabel, l0CheckTone } from '../l0Check.ts';

describe('l0CheckTone', () => {
  it('管理员 + 写密钥解锁：提示而不是需处理', () => {
    expect(l0CheckTone({ write_unlocked: true }, '', false)).toBe('hint');
  });

  it('管理员 + 写密钥锁定：通过', () => {
    expect(l0CheckTone({ write_unlocked: false }, '', false)).toBe('ok');
  });

  it('成员读不到完整密钥环：只读，不是失败', () => {
    expect(l0CheckTone(null, 'E_ADMIN_REQUIRED', true)).toBe('info');
  });

  it('管理员读取失败：失败', () => {
    expect(l0CheckTone(null, 'E_IO', false)).toBe('err');
  });

  it('尚未读取：只读', () => {
    expect(l0CheckTone(null, '', false)).toBe('info');
  });
});

describe('l0ActionLabel', () => {
  it('解锁时动作是锁定写密钥', () => {
    expect(l0ActionLabel({ write_unlocked: true }, false)).toBe('锁定写密钥');
  });

  it('锁定时动作是去解锁', () => {
    expect(l0ActionLabel({ write_unlocked: false }, false)).toBe('去解锁');
  });

  it('成员或未读取时是去查看，不误导为去解锁', () => {
    expect(l0ActionLabel(null, true)).toBe('去查看');
    expect(l0ActionLabel(null, false)).toBe('去查看');
  });
});
