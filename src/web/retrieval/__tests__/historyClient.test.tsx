// 检索页「最近查询」表客户端列（2026-12-06）：列名必须存在，值只认审计 detail.client，
// 旧行没有该字段时写「未记录」，不得拿最近一次调用或 UA 补猜。
import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { RetrievalPage } from '../RetrievalPage.tsx';
import { getKernelStorage, resetKernelForTests } from '../../kernel.ts';

describe('检索页最近查询 · 客户端列', () => {
  it('显示审计记录的调用方；旧行显示未记录', async () => {
    resetKernelForTests();
    const storage = getKernelStorage();
    await storage.appendAudit({
      request_id: 'req_hist_with', action: 'recall', ts: Date.now(), project_id: 'P1',
      detail: { query: '带调用方的查询', hits: 2, client: 'workbuddy/1.4.2', latency_ms: 120 },
    });
    await storage.appendAudit({
      request_id: 'req_hist_legacy', action: 'recall', ts: Date.now() - 60_000, project_id: 'P1',
      detail: { query: '旧行没记调用方', hits: 0 },
    });

    render(<RetrievalPage />);
    await waitFor(() => expect(screen.getByTestId('ret-tab-history')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('ret-tab-history'));
    await waitFor(() => expect(screen.getByTestId('history-refresh')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('history-refresh'));
    await waitFor(() => expect(screen.getByTestId('history-client-req_hist_with')).toBeInTheDocument());

    const table = screen.getByTestId('history-client-req_hist_with').closest('table')!;
    expect(within(table).getByText('客户端')).toBeInTheDocument();
    expect(screen.getByTestId('history-client-req_hist_with')).toHaveTextContent('workbuddy');
    expect(screen.getByTestId('history-client-req_hist_legacy')).toHaveTextContent('未记录');
  });
});
