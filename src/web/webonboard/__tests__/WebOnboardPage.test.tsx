// AI 助手接入页单测（批次55 补；页面 2026-12-13 由「网页端接入」更名）：页面只渲染 p0-page 外壳 + WebchatAutoCard。
// 浏览器模式（无 window.__ELECTRON__/window.api）下卡片如实降级为「不可用」，
// 挂载路径无宿主 IPC 依赖，无需 mock（口径同 WebchatAutoCard.test.tsx 的「浏览器模式」用例）。
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebOnboardPage } from '../WebOnboardPage.tsx';

afterEach(() => {
  delete (window as unknown as { __ELECTRON__?: boolean }).__ELECTRON__;
  delete (window as unknown as { api?: unknown }).api;
  vi.restoreAllMocks();
});

describe('WebOnboardPage（批次55：深色主题适配）', () => {
  it('跟随壳层深色主题：挂载即设置 html[data-theme="dark"]', () => {
    // 批次55：深色主题适配正向断言
    localStorage.setItem('memdesk.shell.theme.v1', 'dark');
    try {
      render(<WebOnboardPage />);
      expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    } finally {
      localStorage.setItem('memdesk.shell.theme.v1', 'light');
      document.documentElement.removeAttribute('data-theme');
    }
  });

  it('失败 2 站：摘要与结果卡都给「一键修复异常」，一点真重采，不铺解释文本', async () => {
    const clear = vi.fn(async () => ({ ok: true, fixed: 2, stillFailed: 0, sites: ['deepseek', 'kimi'], state: { ok: true, config: { enabled: true, intervalMinutes: 60, perRound: 3, sites: ['deepseek'] }, running: false, lastRound: null, nextAt: null, loginWindows: [], sites: [{ key: 'deepseek', label: 'DeepSeek' }, { key: 'kimi', label: 'Kimi' }], blocked: '', relogins: {} } }));
    (window as unknown as { __ELECTRON__: boolean }).__ELECTRON__ = true;
    (window as unknown as { api: unknown }).api = {
      webchatAuto: {
        state: async () => ({
          ok: true,
          config: { enabled: true, intervalMinutes: 60, perRound: 3, sites: ['deepseek'] },
          running: false,
          lastRound: {
            at: Date.now(), trigger: 'timer',
            results: [
              { site: 'deepseek', status: 'dom_changed', scanned: 3, exported: 0, reason: '识别到 3 条但正文都没抽到' },
              { site: 'kimi', status: 'error', scanned: 0, exported: 0, reason: '本机接收端未就绪' },
            ],
          },
          nextAt: null,
          loginWindows: [],
          sites: [{ key: 'deepseek', label: 'DeepSeek' }, { key: 'kimi', label: 'Kimi' }],
          blocked: '',
          relogins: {},
        }),
        set: async () => ({ ok: true }), run: async () => ({ ok: true }), sweep: async () => ({ ok: true }), clearIssues: clear, login: async () => ({ ok: true }),
      },
      chatExports: { get: async () => ({ ok: true, dir: 'C:\\chat-exports' }), open: async () => ({ ok: true }), set: async () => ({ ok: true }) },
    };
    render(<WebOnboardPage />);
    await waitFor(() => expect(screen.getByTestId('webonboard-clear-issues')).toBeTruthy());
    expect(screen.getByTestId('webonboard-group-result').textContent).toContain('失败 2');
    expect(screen.queryByTestId('webonboard-failure-detail')).toBeNull();
    expect(screen.getByTestId('webonboard-group-result').textContent).not.toContain('正文都没抽到');
    expect(screen.getByTestId('webonboard-clear-issues-result')).toBeTruthy();

    await userEvent.click(screen.getByTestId('webonboard-clear-issues'));

    await waitFor(() => expect(clear).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByTestId('webonboard-clear-issues')).toBeNull());
  });

  it('插件导出设置独立页签：自带插件导出卡只在该页签内', async () => {
    render(<WebOnboardPage />);
    expect(screen.getByTestId('webonboard-tab-4')).toHaveTextContent('插件导出设置');
    expect(screen.getByTestId('webonboard-pane-plugin')).toHaveAttribute('hidden');
    expect(screen.getByTestId('webchat-export-card-wrap').closest('[data-testid="webonboard-pane-plugin"]')).not.toBeNull();

    await userEvent.click(screen.getByTestId('webonboard-tab-4'));
    expect(screen.getByTestId('webonboard-pane-plugin')).not.toHaveAttribute('hidden');
  });

  it('导出与修复页签：接真实核对面板，不再写死静态三条修复建议', async () => {
    render(<WebOnboardPage />);
    expect(screen.getByTestId('webonboard-tab-3')).toHaveTextContent('导出与修复');
    await userEvent.click(screen.getByTestId('webonboard-tab-3'));
    expect(screen.getByTestId('webonboard-repair-panel')).toBeTruthy();
    expect(screen.getByTestId('webonboard-checks')).toBeTruthy();
    expect(screen.getByTestId('webonboard-repair-advice')).toBeTruthy();
    // 没有真实信号时不得铺设计稿的三条静态建议
    expect(screen.queryByTestId('webonboard-repair-missing_time')).toBeNull();
    expect(screen.queryByTestId('webonboard-repair-missing_role')).toBeNull();
    expect(screen.queryByTestId('webonboard-repair-id_conflict')).toBeNull();
  });

  it('APP 页签：聊天类桌面端不属 Agent，浏览器模式如实显示未取数', async () => {
    render(<WebOnboardPage />);
    expect(screen.getByTestId('webonboard-tab-5')).toHaveTextContent('APP');
    expect(screen.getByTestId('webonboard-pane-apps')).toHaveAttribute('hidden');
    await userEvent.click(screen.getByTestId('webonboard-tab-5'));
    expect(screen.getByTestId('webonboard-pane-apps')).not.toHaveAttribute('hidden');
    await waitFor(() => expect(screen.getByTestId('desktop-apps-degraded')).toBeTruthy());
    expect(screen.getByTestId('desktop-app-腾讯 ima').textContent).toContain('腾讯 ima');
    expect(screen.getByTestId('desktop-apps-card').textContent).toContain('不属于 Agent 接入');
  });
});
