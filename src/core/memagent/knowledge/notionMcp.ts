// P4 · Notion Remote MCP 传输抽象 + 只读闸门 + 限流退避（KB-MOUNT v1 §5A）。
// §5A：只启用 search/fetch/list 类只读工具，禁用 create/update/delete；
//       并发 2、429 退避、5xx 重试 3 次；403 标 permission_denied，不删已有条目。
// 传输由宿主注入（官方 Remote MCP 客户端只在 Electron 主进程装配）；内核只认接口。

import {
  NOTION_DENIED_TOOLS,
  NOTION_READONLY_TOOLS,
  type NotionReadonlyTool,
} from './notionTypes.ts';

/** MCP 调用结果：成功返回 data；权限/限流/错误分类返回判定码，不抛异常 */
export interface McpResult {
  ok: boolean;
  data?: unknown;
  code?: 'permission_denied' | 'rate_limited' | 'server_error' | 'invalid_tool' | 'network_error';
  /** 只放安全摘要（工具名/计数），绝不放 token 或页面正文 */
  detail?: string;
}

/** 宿主注入的 MCP 传输（fetch/list/search 的最小面） */
export interface NotionMcpTransport {
  call(tool: NotionReadonlyTool, args: Record<string, unknown>): Promise<McpResult>;
}

/** 只读工具判定：不在白名单 或 命中禁用表 → 拒绝（fail-closed） */
export function isReadOnlyTool(tool: string): tool is NotionReadonlyTool {
  if ((NOTION_DENIED_TOOLS as readonly string[]).includes(tool.toLowerCase())) return false;
  return (NOTION_READONLY_TOOLS as readonly string[]).includes(tool.toLowerCase());
}

/** 网关前硬闸：写工具直接返回 invalid_tool，绝不发到传输层 */
export function guardTool(tool: string): { ok: true } | { ok: false; code: 'invalid_tool'; detail: string } {
  if (!isReadOnlyTool(tool)) {
    return { ok: false, code: 'invalid_tool', detail: `工具 ${tool} 非只读白名单，拒绝调用` };
  }
  return { ok: true };
}

/** 并发闸门：最多 N 个在途（§5A 并发 2） */
export class ConcurrencyGate {
  private active = 0;
  private readonly queue: Array<() => void> = [];

  constructor(private readonly limit: number = 2) {
    if (limit < 1) throw new Error('并发上限必须 ≥1');
  }

  async acquire(): Promise<() => void> {
    if (this.active < this.limit) {
      this.active += 1;
      return this.release.bind(this);
    }
    await new Promise<void>((resolve) => this.queue.push(resolve));
    this.active += 1;
    return this.release.bind(this);
  }

  private release(): void {
    this.active -= 1;
    const next = this.queue.shift();
    if (next) next();
  }

  get inFlight(): number {
    return this.active;
  }
}

/** 退避计算：429/5xx 用指数退避 + 抖动上限（§5A）；纯函数便于变异验证 */
export function backoffMs(attempt: number, baseMs = 500, capMs = 8000): number {
  const raw = baseMs * Math.pow(2, Math.max(0, attempt - 1));
  return Math.min(raw, capMs);
}

export interface RetryOptions {
  maxRetries: number;
  baseMs: number;
  capMs: number;
  sleep: (ms: number) => Promise<void>;
}

/** 带限流/重试的只读调用：5xx 与 rate_limited 重试 maxRetries 次；403 立即停；写工具在闸外已拒 */
export async function callReadOnly(
  transport: NotionMcpTransport,
  tool: string,
  args: Record<string, unknown>,
  opts: RetryOptions,
): Promise<McpResult> {
  const g = guardTool(tool);
  if (!g.ok) return { ok: false, code: g.code, detail: g.detail };

  let last: McpResult = { ok: false, code: 'network_error' };
  for (let attempt = 0; attempt <= opts.maxRetries; attempt += 1) {
    if (attempt > 0) await opts.sleep(backoffMs(attempt, opts.baseMs, opts.capMs));
    last = await transport.call(tool as NotionReadonlyTool, args);
    if (last.ok) return last;
    if (last.code === 'permission_denied' || last.code === 'invalid_tool') return last;
    if (last.code !== 'rate_limited' && last.code !== 'server_error') return last;
  }
  return last;
}
