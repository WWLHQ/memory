// 跨 iframe 会话桥（2026-12-09 事故）：此前只有「发送方」才建立 BroadcastChannel，
// 接收方从不订阅 → 登录发生在 iframe 加载之后时，iframe 永远收不到 SESSION_SET，
// 只能一直显示「请先登录」，而壳层状态栏却显示已登录。
// 本用例锁死两件事：① 模块加载即订阅频道；② 收到 SESSION_SET / SESSION_CLEAR 能真实生效。
import { afterEach, describe, expect, test, vi } from 'vitest';

class FakeChannel {
  static instances: FakeChannel[] = [];
  onmessage: ((e: MessageEvent) => void) | null = null;
  posted: unknown[] = [];
  constructor(public name: string) { FakeChannel.instances.push(this); }
  postMessage(data: unknown): void { this.posted.push(data); }
  close(): void { /* noop */ }
}

async function loadModule() {
  vi.resetModules();
  sessionStorage.clear();
  return import('../crossTabAuth.ts');
}

afterEach(() => {
  vi.unstubAllGlobals();
  FakeChannel.instances = [];
  sessionStorage.clear();
});

describe('crossTabAuth · 跨 iframe 订阅', () => {
  test('模块加载即建立频道：接收方也要订阅，否则永远收不到登录广播', async () => {
    vi.stubGlobal('BroadcastChannel', FakeChannel as unknown as typeof BroadcastChannel);
    await loadModule();
    expect(FakeChannel.instances.length).toBeGreaterThan(0);
    expect(FakeChannel.instances[0].name).toBe('mam-session-v1');
  });

  test('其它窗口广播 SESSION_SET → 本帧拿到会话；SESSION_CLEAR → 清空', async () => {
    vi.stubGlobal('BroadcastChannel', FakeChannel as unknown as typeof BroadcastChannel);
    const mod = await loadModule();
    const ch = FakeChannel.instances[0];

    ch.onmessage?.({ data: { type: 'mam-session-set', sid: 'sess_x' } } as MessageEvent);
    expect(mod.getStoredSessionId()).toBe('sess_x');

    ch.onmessage?.({ data: { type: 'mam-session-clear' } } as MessageEvent);
    expect(mod.getStoredSessionId()).toBeNull();
  });
});
