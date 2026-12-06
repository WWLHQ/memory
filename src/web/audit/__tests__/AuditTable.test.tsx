import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { AuditTable } from '../AuditTable.tsx';
import type { AuditEntry } from '../types.ts';

const mk = (over: Partial<AuditEntry>): AuditEntry => ({
  enterprise_id: 'ent_001', user_id: 'u1', ip_address: '10.0.0.5', device_info: 'd',
  action: 'recall', resource_type: 'memory', resource_id: 'm1',
  request_id: 'r1', payload_tokens: 0, pipeline_llm_tokens: 0,
  created_at: '2026-10-08T09:00:00.000Z', ...over,
});

describe('AuditTable (T4)', () => {
  it('渲染审计行全量字段', () => {
    render(<AuditTable entries={[mk({})]} activeRequestId={null} onToggleChain={vi.fn()} />);
    expect(screen.getByTestId('audit-table')).toBeInTheDocument();
    expect(screen.getByText('召回')).toBeInTheDocument(); // 动作中文
    expect(screen.getByText('记忆 · m1')).toBeInTheDocument();
    expect(screen.getByText('u1')).toBeInTheDocument();
    expect(screen.getByText('· 10.0.0.5')).toBeInTheDocument();
  });

  it('evidence_thin 行显示证据不足', () => {
    render(<AuditTable entries={[mk({ evidence_thin: true })]} activeRequestId={null} onToggleChain={vi.fn()} />);
    expect(screen.getByTestId('ev-thin')).toHaveTextContent('证据不足');
  });

  it('点 request_id → onToggleChain 回调', () => {
    const onToggle = vi.fn();
    render(<AuditTable entries={[mk({ request_id: 'r9' })]} activeRequestId={null} onToggleChain={onToggle} />);
    fireEvent.click(screen.getByTestId('rid-r9-0'));
    expect(onToggle).toHaveBeenCalledWith('r9');
  });

  it('activeRequestId 匹配的行高亮 chain 类', () => {
    const { container } = render(
      <AuditTable entries={[mk({ request_id: 'r9' })]} activeRequestId="r9" onToggleChain={vi.fn()} />,
    );
    expect(container.querySelector('tr.chain')).not.toBeNull();
  });

  it('结果码 / 耗时映射为中文与真实毫秒，不铺英文', () => {
    render(<AuditTable entries={[mk({ result: 'fallback', duration_ms: 147 })]} activeRequestId={null} onToggleChain={vi.fn()} />);
    expect(screen.getByText('回退')).toBeInTheDocument();
    expect(screen.getByText('147 ms')).toBeInTheDocument();
    expect(screen.queryByText('fallback')).toBeNull();
  });

  it('缺主体 / IP / 耗时显示未记录，不拼默认值', () => {
    render(<AuditTable entries={[mk({ user_id: '', ip_address: '', duration_ms: undefined })]} activeRequestId={null} onToggleChain={vi.fn()} />);
    expect(screen.getAllByText('未记录').length).toBeGreaterThan(0);
    expect(screen.getByText('· IP 未记录')).toBeInTheDocument();
  });

  it('空列表显示无匹配', () => {
    render(<AuditTable entries={[]} activeRequestId={null} onToggleChain={vi.fn()} />);
    expect(screen.getByText('无匹配审计记录')).toBeInTheDocument();
  });

  it('跳检索页为带真实 request_id 的链路上下文链接（阶段5-A 接真）', () => {
    render(<AuditTable entries={[mk({ request_id: 'r1' })]} activeRequestId={null} onToggleChain={vi.fn()} />);
    const link = screen.getByTestId('jump-r1-0');
    expect(link).toHaveAttribute('href', '/retrieval.html?request_id=r1');
    expect(link.getAttribute('title')).not.toContain('占位');
  });

  it('request_id 含空格/& 时 URL 编码，不切断参数', () => {
    render(<AuditTable entries={[mk({ request_id: 'req a&b' })]} activeRequestId={null} onToggleChain={vi.fn()} />);
    expect(screen.getByTestId('jump-req a&b-0')).toHaveAttribute('href', '/retrieval.html?request_id=req%20a%26b');
  });
});
