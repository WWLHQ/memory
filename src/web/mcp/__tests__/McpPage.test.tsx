// MCP 接入页（2026-11-21）：独立整页的渲染契约。
// 数据口径与迁入前一致：仅宿主真扫；浏览器（jsdom）无宿主桥时如实降级，不伪造客户端/「已接入」。
import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { McpPage } from '../McpPage.tsx';

describe('MCP 接入页', () => {
  it('渲染独立页头与客户端接入状态面板（同一真值面板，不复制数据源）', async () => {
    render(<McpPage />);
    expect(screen.getByTestId('mcp-page')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'MCP 接入' })).toBeInTheDocument();
    expect(await screen.findByTestId('mcp-clients')).toBeInTheDocument();
  });

  it('设计稿骨架：四格摘要 + 客户端/服务端双页签（浏览器模式如实空态）', async () => {
    render(<McpPage />);
    const summary = screen.getByTestId('mcp-summary');
    expect(summary).toBeInTheDocument();
    expect(summary).toHaveTextContent('客户端');
    expect(summary).toHaveTextContent('已写入配置');
    expect(summary).toHaveTextContent('待处理');
    // 浏览器模式：已安装 0、错误码 0，不伪造「已接入」
    expect(summary).toHaveTextContent('实测通过');
    expect(screen.getByTestId('mcp-tab-0')).toHaveAttribute('aria-selected', 'true');
    fireEvent.click(screen.getByTestId('mcp-tab-1'));
    expect(screen.getByTestId('mcp-tab-1')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('mcp-readout')).toHaveTextContent('本机 MCP 服务端');
    // 浏览器降级会回传全 0，但没有真实 scannedAt，不得把它当成扫描成功显示 200。
    const diag = screen.getByTestId('mcp-diagnostics');
    expect(diag).toHaveTextContent('暂无实测记录');
    expect(diag).not.toHaveTextContent('本次扫描未发现配置异常');
    expect(screen.getByText('尚未扫描，异常数未知；0 不代表正常。')).toBeInTheDocument();
  });

  it('浏览器模式无宿主桥 → 如实说明无法读取本机配置，不列客户端、不写「已接入」', async () => {
    render(<McpPage />);
    expect(await screen.findByTestId('mcp-browser-note')).toHaveTextContent('浏览器模式读不到本机配置');
    // 状态摘要只可能为空态文案，不会出现客户端表格
    expect(screen.queryByTestId('mcp-table')).toBeNull();
  });
});
