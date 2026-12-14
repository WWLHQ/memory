// 知识库宿主桥三态：native 直连 / 同源 iframe 走消息桥 / 真浏览器如实降级。
// 背景（2026-12-14 实测）：壳层中心区是同源 iframe，preload 只在主 frame 执行，
// 旧实现只看 window.__ELECTRON__ → 页面嵌在桌面壳里也回「未连接桌面宿主」，点「选择」必失败。
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

const hostCall = vi.fn();
const hostCapability = vi.fn();

vi.mock('../../../desktop/hostBridge.ts', () => ({
  hostCall: (...args: unknown[]) => hostCall(...args),
  hostCapability: () => hostCapability(),
}));

async function load() {
  // 每个用例重新求值，避免模块级缓存串味
  vi.resetModules();
  return import('../knowledgeApi.ts');
}

describe('kbInvoke 宿主桥三态', () => {
  beforeEach(() => {
    hostCall.mockReset();
    hostCapability.mockReset();
    delete (window as unknown as { __ELECTRON__?: boolean }).__ELECTRON__;
    delete (window as unknown as { api?: unknown }).api;
  });

  afterEach(() => {
    delete (window as unknown as { __ELECTRON__?: boolean }).__ELECTRON__;
    delete (window as unknown as { api?: unknown }).api;
  });

  it('native：顶层窗口有 preload 时直连 api.knowledge，不经消息桥', async () => {
    const invoke = vi.fn(async () => ({ ok: true, data: { docs: 3 } }));
    (window as unknown as { __ELECTRON__?: boolean }).__ELECTRON__ = true;
    (window as unknown as { api?: unknown }).api = { knowledge: { invoke } };
    hostCapability.mockReturnValue('native');

    const { kbInvoke } = await load();
    const r = await kbInvoke('status', {});

    expect(r.ok).toBe(true);
    expect(invoke).toHaveBeenCalledWith('status', {});
    expect(hostCall).not.toHaveBeenCalled();
  });

  it('bridge：同源 iframe 内无 __ELECTRON__ 时改走 knowledge:invoke，参数顺序 op 在前', async () => {
    hostCapability.mockReturnValue('bridge');
    hostCall.mockResolvedValue({ ok: true, data: { picked: 'D:/vault' } });

    const { kbInvoke } = await load();
    const r = await kbInvoke('pickDirectory', { title: '选目录' });

    expect(r.ok).toBe(true);
    expect(hostCall).toHaveBeenCalledWith('knowledge:invoke', ['pickDirectory', { title: '选目录' }]);
  });

  it('bridge 抛出时回 bridge_error，不把异常栈透给用户', async () => {
    hostCapability.mockReturnValue('bridge');
    hostCall.mockRejectedValue(new Error('宿主已受理但结果未取回'));

    const { kbInvoke } = await load();
    const r = await kbInvoke('status');

    expect(r.ok).toBe(false);
    expect(r.code).toBe('bridge_error');
    expect(r.error).toContain('宿主已受理');
  });

  it('none：纯浏览器打开时如实回 host_unavailable，不编造数据', async () => {
    hostCapability.mockReturnValue('none');

    const { kbInvoke } = await load();
    const r = await kbInvoke('status');

    expect(r).toMatchObject({ ok: false, code: 'host_unavailable' });
    expect(hostCall).not.toHaveBeenCalled();
  });
});
