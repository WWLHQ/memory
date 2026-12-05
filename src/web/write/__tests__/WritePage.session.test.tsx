// 写入页 session_id 真实性：只认当前登录会话（useSessionContext.sid），不再每次挂载随机生成。
// 变异算子：把 session_id 改回 newRequestId('sess') → 本文件断言必失败。
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const h = vi.hoisted(() => ({ sid: 'sid_e2e_real' }));
vi.mock('../../shared/session.ts', () => ({
  currentSessionId: () => h.sid,
  fetchSessionContext: async () => null,
  useSessionContext: () => ({
    sid: h.sid,
    context: { role: 'admin', user_id: 'admin', enterprise_id: 'e1', team_id: 't1' },
    role: 'admin',
    loading: false,
  }),
}));

import { WritePage } from '../WritePage.tsx';
import { resetKernelForTests, setKernelL0ForTests } from '../../kernel.ts';
import { createTestVault } from '../../../core/memagent/__tests__/l0Kit.ts';
import * as coreWriteMod from '../coreWrite.ts';

vi.mock('../coreWrite.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../coreWrite.ts')>();
  return {
    ...actual,
    coreWrite: vi.fn(async () => ({
      dedup_action: 'create',
      mem_id: 'mem_test',
      layers: {},
      sim: 1,
      refined_by: 'stub',
      request_id: 'req_test',
    })),
    coreListExisting: vi.fn(async () => []),
  };
});

const typedCoreWrite = coreWriteMod.coreWrite as ReturnType<typeof vi.fn>;

describe('WritePage session_id 取当前登录会话', () => {
  beforeEach(async () => {
    h.sid = 'sid_e2e_real';
    vi.clearAllMocks();
    resetKernelForTests();
    const { vault } = await createTestVault();
    setKernelL0ForTests({ l0: vault, l0Admin: vault });
  });

  it('session_id 原样使用当前 sid，不是演示值或随机值', async () => {
    render(<WritePage />);
    fireEvent.change(screen.getByTestId('write-content'), { target: { value: 'session 真实性验证内容' } });
    fireEvent.click(screen.getByTestId('submit'));
    await waitFor(() => expect(typedCoreWrite).toHaveBeenCalled());
    expect(typedCoreWrite.mock.calls[0]![0].session_id).toBe('sid_e2e_real');
  });

  it('未登录（sid=null）→ 不编造 session_id', async () => {
    h.sid = null as unknown as string;
    render(<WritePage />);
    const session = screen.getByTestId('f-session') as HTMLInputElement;
    expect(session.value).toBe('未登录');
    fireEvent.change(screen.getByTestId('write-content'), { target: { value: '未登录写入不应伪造会话' } });
    fireEvent.click(screen.getByTestId('submit'));
    await waitFor(() => expect(typedCoreWrite).toHaveBeenCalled());
    expect(typedCoreWrite.mock.calls[0]![0].session_id).toBe('');
  });
});
