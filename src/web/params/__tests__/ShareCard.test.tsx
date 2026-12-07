// 参数页共享卡片组件锁（2026-12-07）。
// 变异锚点：未启用时不禁用「立即导出」→ 首个用例红灯；保存开关不调 configSet → 第二用例红灯。
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  status: vi.fn(),
  configGet: vi.fn(),
  configSet: vi.fn(),
  export: vi.fn(),
  exportDryRun: vi.fn(),
}));

vi.mock('../sharePort.ts', () => ({
  ShareUnavailableError: class ShareUnavailableError extends Error {},
  sharePort: {
    status: mocks.status,
    configGet: mocks.configGet,
    configSet: mocks.configSet,
    export: mocks.export,
    exportDryRun: mocks.exportDryRun,
    rulesPreview: vi.fn(),
    rulesApply: vi.fn(),
    rulesUndo: vi.fn(),
    importPreview: vi.fn(),
    importApply: vi.fn(),
    openDir: vi.fn(),
  },
}));

import { ShareCard } from '../ShareCard.tsx';

const cfg = {
  schema: 'memagent.share.config.v1', enabled: false, auto_export: 'share_only',
  retention: { episodic_days: 14, archive_revs: 5, journal_max_bytes: 1048576 },
  limits: { max_file_bytes: 262144, max_total_bytes: 2097152, max_episodes_per_day: 40 },
  rules: { enabled: false, targets: [], max_block_chars: 4000 },
  import: { enabled: false, require_checksums: true },
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.status.mockResolvedValue({
    enabled: false, root: 'D:\\data\\exports\\agent-memory-share', rev: null, last_export_at: null,
    last_mode: null, degraded: [], drifted: false, last_error: null, excluded: { l0: 2 }, files: [],
  });
  mocks.configGet.mockResolvedValue({ config: cfg, errors: [], exists: true, path: 'x' });
  mocks.configSet.mockResolvedValue(cfg);
});

describe('ShareCard', () => {
  it('未启用：状态如实显示，导出/打开目录禁用，点开关前零写调用', async () => {
    render(<ShareCard />);
    await waitFor(() => expect(screen.getByText('○ 未启用')).toBeTruthy());
    expect((screen.getByRole('button', { name: '立即导出' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: '打开目录' }) as HTMLButtonElement).disabled).toBe(true);
    expect(mocks.configSet).not.toHaveBeenCalled();
    expect(screen.getByText(/L0 密文 2/)).toBeTruthy();
  });

  it('勾选启用 → 调 configSet 并重新拉状态', async () => {
    render(<ShareCard />);
    await waitFor(() => expect(screen.getByText('○ 未启用')).toBeTruthy());
    fireEvent.click(screen.getByRole('checkbox'));
    await waitFor(() => expect(mocks.configSet).toHaveBeenCalledTimes(1));
    expect(mocks.configSet.mock.calls[0][0].enabled).toBe(true);
  });
});
