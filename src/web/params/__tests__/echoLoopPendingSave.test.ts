// 2027-01-01（用户事故）：全局保存此前不落回显卡改动——登记处语义钉住：
// 无注册空过 ok、注册后冲刷透传结果、传 null 注销回到空过。
import { describe, expect, it, vi } from 'vitest';
import {
  flushEchoLoopPending, hasEchoLoopPending, registerEchoLoopFlush,
} from '../echoLoopPendingSave.ts';

describe('回显闭环未保存改动登记处', () => {
  it('未注册时冲刷空过 ok=true，hasPending=false', async () => {
    registerEchoLoopFlush(null);
    expect(hasEchoLoopPending()).toBe(false);
    await expect(flushEchoLoopPending()).resolves.toEqual({ ok: true });
  });

  it('注册后冲刷执行并透传保存结果', async () => {
    const fn = vi.fn(async () => ({ ok: true }));
    registerEchoLoopFlush(fn);
    expect(hasEchoLoopPending()).toBe(true);
    await flushEchoLoopPending();
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('冲刷失败结果原样透传（页面据此提示失败原因）', async () => {
    registerEchoLoopFlush(async () => ({ ok: false, error: '会话过期' }));
    await expect(flushEchoLoopPending()).resolves.toEqual({ ok: false, error: '会话过期' });
  });

  it('传 null 注销后回到空过', async () => {
    registerEchoLoopFlush(async () => ({ ok: true }));
    registerEchoLoopFlush(null);
    expect(hasEchoLoopPending()).toBe(false);
    await expect(flushEchoLoopPending()).resolves.toEqual({ ok: true });
  });
});
