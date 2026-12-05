// 2026-12-05：桌面壳状态条「F5 仍离线」根因锁定 —— probeHealth 3s 超时被 CPU 尖峰拖过。
// B：8s 超时能等到慢响应（200）；真离线（fetch 立即拒绝）仍如实 down。
// A：常量逐字锁定，防回退到 3000ms。
import { describe, expect, it, vi } from 'vitest';
import { HEALTH_PROBE_TIMEOUT_MS, probeHealth } from '../overview.ts';

describe('probeHealth 抗 CPU 尖峰（2026-12-05）', () => {
  it('超时常量 = 8000ms，逐字锁定（旧值 3000 曾被 ONNX/collector 尖峰拖过）', () => {
    expect(HEALTH_PROBE_TIMEOUT_MS).toBe(8000);
  });

  it('慢响应（4.5s）在 8s 窗口内返回 200 → status=ok，不再误报离线', async () => {
    vi.useFakeTimers();
    try {
      const slowFetch = vi.fn((_url: string, init?: { signal?: AbortSignal }) => new Promise<Response>((resolve, reject) => {
        const t = setTimeout(() => resolve({ ok: true, status: 200 } as Response), 4500);
        init?.signal?.addEventListener('abort', () => {
          clearTimeout(t);
          reject(new Error('aborted'));
        });
      }));
      const p = probeHealth('http://127.0.0.1:8201', HEALTH_PROBE_TIMEOUT_MS, slowFetch as unknown as typeof fetch);
      await vi.advanceTimersByTimeAsync(4500);
      const r = await p;
      expect(r.status).toBe('ok');
      expect(r.detail).toBe('HTTP 200');
      expect(slowFetch).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('真离线（fetch 立即拒绝）仍 down，detail 给人类可读原因', async () => {
    const failFetch = vi.fn(async () => { throw new Error('ECONNREFUSED'); });
    const r = await probeHealth('http://127.0.0.1:8201', 8000, failFetch as unknown as typeof fetch);
    expect(r.status).toBe('down');
    expect(r.detail).toContain('不可达：');
  });

  it('空 base 如实 down，不发起请求', async () => {
    const f = vi.fn();
    const r = await probeHealth('', 8000, f as unknown as typeof fetch);
    expect(r.status).toBe('down');
    expect(f).not.toHaveBeenCalled();
  });
});
