// 会话自愈（2026-12-09 事故）：服务端不认这个 sid（重启/过期/被吊销）时，
// /api/me 会回 401。此时必须就地清掉本地会话标记，否则界面继续显示「已登录 · member」，
// 而每个读取接口都 401 → 假登录态与满屏「请先登录」同时出现。
// 反向约束：5xx / 网络失败属于「后端暂时不可用」，绝不当成登出（否则一次抖动就把人踢下线）。
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { clearStoredSessionId, getStoredSessionId, storeSessionId } from '../../Home/crossTabAuth.ts';
import { fetchSessionContext } from '../session.ts';

function stubFetch(status: number, body: unknown = {}) {
  const fn = vi.fn().mockResolvedValue({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  });
  vi.stubGlobal('fetch', fn);
  return fn;
}

const CTX = {
  enterprise_id: 'e1',
  team_id: 't1',
  user_id: 'u1',
  perspective: 'team' as const,
  session_id: 'sess_ok',
  role: 'member' as const,
};

beforeEach(() => { clearStoredSessionId(); });

afterEach(() => { vi.unstubAllGlobals(); clearStoredSessionId(); });

describe('fetchSessionContext · 会话有效性', () => {
  test('200：返回真实上下文且保留本地会话', async () => {
    storeSessionId('sess_ok');
    stubFetch(200, { context: CTX });
    await expect(fetchSessionContext()).resolves.toEqual(CTX);
    expect(getStoredSessionId()).toBe('sess_ok');
  });

  test('401：服务端不认这个会话 → 清掉本地会话，不留假登录态', async () => {
    storeSessionId('sess_dead');
    stubFetch(401, { ok: false, reason: 'no_session' });
    await expect(fetchSessionContext()).resolves.toBeNull();
    expect(getStoredSessionId()).toBeNull();
  });

  test('403：同样视为会话失效并清理', async () => {
    storeSessionId('sess_dead');
    stubFetch(403, { ok: false });
    await expect(fetchSessionContext()).resolves.toBeNull();
    expect(getStoredSessionId()).toBeNull();
  });

  test('500：后端故障不是登出，保留会话以便重试', async () => {
    storeSessionId('sess_ok');
    stubFetch(500, { ok: false });
    await expect(fetchSessionContext()).resolves.toBeNull();
    expect(getStoredSessionId()).toBe('sess_ok');
  });

  test('网络失败：保留会话（后端暂时不可达 ≠ 会话无效）', async () => {
    storeSessionId('sess_ok');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('ECONNREFUSED')));
    await expect(fetchSessionContext()).resolves.toBeNull();
    expect(getStoredSessionId()).toBe('sess_ok');
  });
});
