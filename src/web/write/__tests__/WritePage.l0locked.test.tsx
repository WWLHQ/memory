// 批次41-W：写入页「L0 写密钥锁定」端到端——提交被挡 → 原地出解锁卡 → 管理员解锁后自动重放 → 出回执。
// 用真内核（真 L0Vault 封存），只 mock 会话为管理员（解锁卡需要管理员分支才出按钮）。
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';

// 会话角色可变（hoisted），便于同一 describe 内切换管理员 / 成员
const h = vi.hoisted(() => ({ session: { role: 'admin' as 'admin' | 'member', user_id: 'admin' } }));
vi.mock('../../shared/session.ts', () => ({
  currentSessionId: () => null,
  fetchSessionContext: async () => null,
  useSessionContext: () => ({ sid: null, context: { role: h.session.role, user_id: h.session.user_id }, role: h.session.role, loading: false }),
}));

import { WritePage } from '../WritePage.tsx';
import { resetKernelForTests, setKernelL0ForTests } from '../../kernel.ts';
import { createTestVault, TEST_ADMIN_PW, TEST_ADMIN_ID } from '../../../core/memagent/__tests__/l0Kit.ts';
import { L0_WRITE_LOCK_SIGNAL_KEY } from '../../shared/l0WriteLockSignal.ts';

describe('WritePage · 批次41-W L0 写密钥锁定', () => {
  beforeEach(() => {
    h.session.role = 'admin';
    h.session.user_id = 'admin';
  });

  async function unlockedVault() {
    resetKernelForTests();
    const { vault } = await createTestVault();
    setKernelL0ForTests({ l0: vault, l0Admin: vault });
    return vault;
  }

  it('锁定的写密钥 → 提交被挡且右栏解锁卡转「被挡」态（不出回执、提示自动重放）', async () => {
    const vault = await unlockedVault();
    await vault.lockWrite({ admin_user_id: TEST_ADMIN_ID });
    render(<WritePage />);
    fireEvent.change(screen.getByTestId('write-content'), { target: { value: '部署流水线构建失败：Node 版本需统一为 22 LTS' } });
    fireEvent.click(screen.getByTestId('submit'));
    // 批次58：解锁卡常驻右栏，被挡后从「将被挡」转「这条写入被挡（E_L0_LOCKED）」
    await waitFor(() => expect(screen.getByTestId('l0-unlock-alert')).toBeInTheDocument());
    expect(screen.getByTestId('l0-unlock-alert').textContent).toContain('写密钥未解锁');
    expect(screen.getByTestId('l0-unlock-alert').textContent).toContain('被挡');
    expect(screen.getByTestId('l0-unlock-password')).toBeInTheDocument();
    expect(screen.queryByTestId('receipt')).toBeNull(); // 没写进去就别出回执
    expect(screen.getByTestId('toast').textContent).toContain('L0 写密钥未解锁');
  });

  it('解锁成功后自动重放被挡的那条 → 出回执（用户不必再点一次「写入」）', async () => {
    const vault = await unlockedVault();
    await vault.lockWrite({ admin_user_id: TEST_ADMIN_ID });
    render(<WritePage />);
    fireEvent.change(screen.getByTestId('write-content'), { target: { value: '部署流水线构建失败：Node 版本需统一为 22 LTS' } });
    fireEvent.click(screen.getByTestId('submit'));
    await waitFor(() => expect(screen.getByTestId('l0-unlock-password')).toBeInTheDocument());
    fireEvent.change(screen.getByTestId('l0-unlock-password'), { target: { value: TEST_ADMIN_PW } });
    fireEvent.click(screen.getByTestId('l0-unlock-submit'));
    await waitFor(() => expect(screen.getByTestId('receipt')).toBeInTheDocument());
    expect(screen.getByTestId('receipt-id')).toHaveTextContent(/^mem_/);
    // 解锁成功后解锁卡按设计稿收起（已解锁不渲染解锁卡），被挡 alert 也消失
    expect(screen.queryByTestId('l0-unlock-password')).toBeNull();
    expect(screen.queryByTestId('l0-unlock-alert')).toBeNull();
    // 修复轮4：解锁成功广播写锁变化信号 → 首页红条/壳层状态栏的 storage 监听会立刻重读真实锁状态
    expect(localStorage.getItem(L0_WRITE_LOCK_SIGNAL_KEY)).toBeTruthy();
  });

  it('解锁失败（密码错）→ 原地报错、密码被清、不谎称解锁', async () => {
    const vault = await unlockedVault();
    await vault.lockWrite({ admin_user_id: TEST_ADMIN_ID });
    render(<WritePage />);
    fireEvent.change(screen.getByTestId('write-content'), { target: { value: '部署流水线构建失败：Node 版本需统一为 22 LTS' } });
    fireEvent.click(screen.getByTestId('submit'));
    await waitFor(() => expect(screen.getByTestId('l0-unlock-password')).toBeInTheDocument());
    fireEvent.change(screen.getByTestId('l0-unlock-password'), { target: { value: 'wrong-pass' } });
    fireEvent.click(screen.getByTestId('l0-unlock-submit'));
    await waitFor(() => expect(screen.getByTestId('l0-unlock-error')).toBeInTheDocument());
    expect((screen.getByTestId('l0-unlock-password') as HTMLInputElement).value).toBe('');
    expect(screen.queryByTestId('receipt')).toBeNull();
  });

  it('§4.4.4-B 成员自解锁：管理员先发放写解锁口令 → 成员登录后锁态下用口令解锁 → 自动重放被挡那条 → 出回执', async () => {
    h.session.role = 'member';
    h.session.user_id = 'mem_1';
    const MEM_PW = 'MemKeypass-1';
    const vault = await unlockedVault(); // 此时 writeDek 在内存（解锁态）
    // 管理员发放成员写解锁口令（需写密钥在内存，满足）
    await vault.addMemberWriteWrap({ member_id: 'mem_1', passphrase: MEM_PW, admin_user_id: TEST_ADMIN_ID });
    // 锁回，模拟成员登录后写密钥是锁着的
    await vault.lockWrite({ admin_user_id: TEST_ADMIN_ID });
    render(<WritePage />);
    fireEvent.change(screen.getByTestId('write-content'), { target: { value: '部署流水线构建失败：Node 版本需统一为 22 LTS' } });
    fireEvent.click(screen.getByTestId('submit'));
    await waitFor(() => expect(screen.getByTestId('l0-unlock-password')).toBeInTheDocument());
    // 成员分支：口令框占位为「你的写解锁口令」，且不被「请管理员解锁」挡住
    expect(screen.queryByTestId('l0-unlock-need-admin')).toBeNull();
    fireEvent.change(screen.getByTestId('l0-unlock-password'), { target: { value: MEM_PW } });
    fireEvent.click(screen.getByTestId('l0-unlock-submit'));
    await waitFor(() => expect(screen.getByTestId('receipt')).toBeInTheDocument());
    expect(screen.getByTestId('receipt-id')).toHaveTextContent(/^mem_/);
    // 解锁成功后解锁卡按设计稿收起（已解锁不渲染解锁卡），被挡 alert 也消失
    expect(screen.queryByTestId('l0-unlock-password')).toBeNull();
    expect(screen.queryByTestId('l0-unlock-alert')).toBeNull();
    expect(localStorage.getItem(L0_WRITE_LOCK_SIGNAL_KEY)).toBeTruthy();
  });

  it('§4.4.4-B 成员无口令自解锁 → 解锁卡报错、不出回执（越权/未发放由内核拒）', async () => {
    h.session.role = 'member';
    h.session.user_id = 'mem_2';
    const vault = await unlockedVault();
    // 不给 mem_2 发放口令
    await vault.lockWrite({ admin_user_id: TEST_ADMIN_ID });
    render(<WritePage />);
    fireEvent.change(screen.getByTestId('write-content'), { target: { value: '部署流水线构建失败：Node 版本需统一为 22 LTS' } });
    fireEvent.click(screen.getByTestId('submit'));
    await waitFor(() => expect(screen.getByTestId('l0-unlock-password')).toBeInTheDocument());
    fireEvent.change(screen.getByTestId('l0-unlock-password'), { target: { value: 'whatever-1' } });
    fireEvent.click(screen.getByTestId('l0-unlock-submit'));
    await waitFor(() => expect(screen.getByTestId('l0-unlock-error')).toBeInTheDocument());
    expect(screen.queryByTestId('receipt')).toBeNull();
  });

  // 2026-11-12 用户报障：「账号安全密钥锁已解锁，但是写入页密钥锁提示还未解锁」。
  // 写入页原先把写密钥状态只在 receipt/refusal/sid 变化时重读，别的页面解锁后本页停在旧值。
  // 批次47 STRATUM 重建：页头状态徽标取消，锁状态由解锁卡承载——锁定时渲染、解锁后收起。
  it('在别处解锁写密钥（广播写锁信号）→ 本页解锁卡立刻收起（已解锁不渲染解锁卡）', async () => {
    const vault = await unlockedVault();
    await vault.lockWrite({ admin_user_id: TEST_ADMIN_ID });
    render(<WritePage />);
    // 初始：内核真实锁定 → 先出锁定横幅；点「就地解锁」才展开解锁表单
    await waitFor(() => expect(screen.getByTestId('l0-lock-banner')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('l0-unlock-inline'));
    await waitFor(() => expect(screen.getByTestId('l0-unlock-card')).toBeInTheDocument());
    // 模拟「安全页 → 本账号写密钥」卡里解锁（不经过本页 UI），随后广播信号
    await vault.unlockWrite({ password: TEST_ADMIN_PW, admin_user_id: TEST_ADMIN_ID });
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', { key: L0_WRITE_LOCK_SIGNAL_KEY }));
    });
    // 重读真实锁状态后：解锁卡收起，不再停留在「未解锁」
    await waitFor(() => expect(screen.queryByTestId('l0-unlock-card')).toBeNull());
  });
});
