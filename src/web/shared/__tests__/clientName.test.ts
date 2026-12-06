import { describe, expect, it } from 'vitest';
import { clientName, clientTitle } from '../clientName.ts';

describe('审计客户端显示口径', () => {
  it('只显示调用方名字，去掉版本段（MCP 自报 name/version）', () => {
    expect(clientName('workbuddy/1.4.2')).toBe('workbuddy');
    expect(clientName('qoder-desktop-mcp-host/1.0.0')).toBe('qoder-desktop-mcp-host');
  });

  it('本机页面固定标识翻成中文，其它未知标识原样保留（不编厂商名）', () => {
    expect(clientName('desktop')).toBe('本机页面');
    expect(clientName('some-new-agent/2.0')).toBe('some-new-agent');
  });

  it('缺失或空串一律「未记录」，绝不回落最近一次调用', () => {
    expect(clientName(null)).toBe('未记录');
    expect(clientName(undefined)).toBe('未记录');
    expect(clientName('   ')).toBe('未记录');
    expect(clientTitle(null)).toBe('该次审计未记录调用方');
    expect(clientTitle('workbuddy/1.4.2')).toBe('审计记录调用方：workbuddy/1.4.2');
  });

  // 2026-12-06（用户：历史审计行为什么仍无 client）：写入审计 5.5 万行绝大多数是采集器写入，
  // 采集器没有 MCP/页面身份，同一行里只有 source_agent —— 用它照实显示，且只读当前这一行。
  it('采集器写入：client 缺失时按同一行 source_agent 显示「采集器 · xxx」，不跨行补猜', () => {
    expect(clientName(null, 'collector:qoder-cn')).toBe('采集器 · qoder-cn');
    expect(clientName('', 'collector:webchat-export:mimo')).toBe('采集器 · webchat-export:mimo');
    expect(clientTitle(null, 'collector:qoder-cn')).toContain('collector:qoder-cn');
  });

  it('有 client 时永远以 client 为准（source_agent 不覆盖真实调用方）；两者都缺才是「未记录」', () => {
    expect(clientName('workbuddy/1.4.2', 'collector:qoder-cn')).toBe('workbuddy');
    expect(clientName(null, '')).toBe('未记录');
    expect(clientName(null, null)).toBe('未记录');
  });
});
