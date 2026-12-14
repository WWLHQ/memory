// P4 宿主层 · 最小 MCP Streamable HTTP 客户端（KB-MOUNT v1 §5A）。
// 为什么不用官方 SDK：仓库没有 `@modelcontextprotocol/sdk` 依赖，为一个只读传输引入整包不值当；
// MCP streamable-http 的最小面只有「POST JSON-RPC + 可选 SSE 响应 + Mcp-Session-Id 回传」。
// 本模块只做传输：只读白名单/重试由内核 notionMcp.ts 负责，不在这里重复判。
import type { McpResult, NotionMcpTransport } from '../core/memagent/knowledge/notionMcp.ts';
import type { NotionReadonlyTool } from '../core/memagent/knowledge/notionTypes.ts';

/** JSON-RPC 2.0 响应（只取本模块用得到的字段） */
export interface JsonRpcResponse {
  jsonrpc?: string;
  id?: number | string | null;
  result?: unknown;
  error?: { code?: number; message?: string };
}

export interface NotionMcpClientOptions {
  url: string;
  /** 每次调用现取 token：过期重授权后无需重建客户端 */
  token: () => string | null | Promise<string | null>;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  clientName?: string;
  clientVersion?: string;
}

/** HTTP 状态 → 内核判定码；200/202/204 返回 null 表示「正常，继续读体」 */
export function classifyHttpStatus(status: number): McpResult | null {
  if (status === 401 || status === 403) {
    return { ok: false, code: 'permission_denied', detail: `MCP HTTP ${status}` };
  }
  if (status === 429) return { ok: false, code: 'rate_limited', detail: 'MCP HTTP 429' };
  if (status >= 500) return { ok: false, code: 'server_error', detail: `MCP HTTP ${status}` };
  if (status >= 400) return { ok: false, code: 'server_error', detail: `MCP HTTP ${status}` };
  return null;
}

/**
 * 解析 SSE 响应体：MCP streamable-http 用 `data: {json}` 逐条回包。
 * 只挑出能 JSON.parse 的 data 行；注释行/冒号心跳行忽略。
 */
export function parseSseMessages(text: string): JsonRpcResponse[] {
  const out: JsonRpcResponse[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith('data:')) continue;
    const payload = line.slice(5).trim();
    if (!payload || payload === '[DONE]') continue;
    try {
      const parsed = JSON.parse(payload) as JsonRpcResponse;
      if (parsed && typeof parsed === 'object') out.push(parsed);
    } catch {
      // 非 JSON 的 data 行直接丢弃：宁可少一条，也不把半截流当结果
    }
  }
  return out;
}

/** 从 tools/call 的 result 里取正文：content[].text 拼接，能 JSON.parse 就用结构化值 */
export function unwrapToolResult(result: unknown): { ok: boolean; data?: unknown; detail?: string } {
  const r = result as { isError?: boolean; content?: Array<{ type?: string; text?: string }> } | null;
  if (!r || typeof r !== 'object') return { ok: false, detail: 'MCP 返回体不是对象' };
  const parts = Array.isArray(r.content) ? r.content : [];
  const text = parts
    .filter((p) => p && p.type === 'text' && typeof p.text === 'string')
    .map((p) => p.text as string)
    .join('\n')
    .trim();
  if (r.isError === true) {
    // 工具级错误：只回长度，不回正文（正文可能含被拒页面内容）
    return { ok: false, detail: `MCP 工具返回错误（${text.length} 字符）` };
  }
  if (!text) return { ok: true, data: null };
  try {
    return { ok: true, data: JSON.parse(text) };
  } catch {
    return { ok: true, data: text };
  }
}

export class NotionMcpHttpClient implements NotionMcpTransport {
  private readonly url: string;
  private readonly token: NotionMcpClientOptions['token'];
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly clientName: string;
  private readonly clientVersion: string;
  private sessionId: string | null = null;
  private nextId = 1;
  private initialized = false;

  constructor(opts: NotionMcpClientOptions) {
    this.url = opts.url;
    this.token = opts.token;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.timeoutMs = opts.timeoutMs ?? 30_000;
    this.clientName = opts.clientName ?? 'memagent-kb';
    this.clientVersion = opts.clientVersion ?? '1.0.0';
  }

  get session(): string | null {
    return this.sessionId;
  }

  private async post(body: Record<string, unknown>): Promise<{ res: Response; text: string } | McpResult> {
    const token = await this.token();
    if (!token) return { ok: false, code: 'permission_denied', detail: '未授权：缺少 Notion token' };
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: `Bearer ${token}`,
    };
    if (this.sessionId) headers['mcp-session-id'] = this.sessionId;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), this.timeoutMs);
    try {
      const res = await this.fetchImpl(this.url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: ctl.signal,
      });
      // 服务端在 initialize 时签发会话；后续每个请求都要带上，否则会被当成新会话
      const sid = res.headers.get('mcp-session-id');
      if (sid) this.sessionId = sid;
      const text = await res.text();
      const mapped = classifyHttpStatus(res.status);
      if (mapped) return mapped;
      return { res, text };
    } catch (error) {
      const aborted = error instanceof Error && error.name === 'AbortError';
      return {
        ok: false,
        code: 'network_error',
        detail: aborted ? `MCP 请求超时（${this.timeoutMs}ms）` : 'MCP 网络不可达',
      };
    } finally {
      clearTimeout(timer);
    }
  }

  private pickResponse(text: string, contentType: string, id: number): JsonRpcResponse | null {
    const messages = contentType.includes('text/event-stream') ? parseSseMessages(text) : (() => {
      try {
        const one = JSON.parse(text) as JsonRpcResponse;
        return one && typeof one === 'object' ? [one] : [];
      } catch {
        return [] as JsonRpcResponse[];
      }
    })();
    if (messages.length === 0) return null;
    return messages.find((m) => m.id === id) ?? messages[messages.length - 1];
  }

  /** MCP 握手：initialize + notifications/initialized。失败不抛，交回判定码 */
  async initialize(): Promise<{ ok: boolean; code?: string; detail?: string }> {
    const id = this.nextId++;
    const init = await this.post({
      jsonrpc: '2.0',
      id,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: { roots: { listChanged: false } },
        clientInfo: { name: this.clientName, version: this.clientVersion },
      },
    });
    if ('ok' in init) return { ok: false, code: init.code, detail: init.detail };
    const msg = this.pickResponse(init.text, init.res.headers.get('content-type') ?? '', id);
    if (!msg || msg.error) {
      return { ok: false, code: 'server_error', detail: msg?.error?.message ?? 'initialize 无有效响应' };
    }
    // initialized 通知不需要回包；失败也不阻塞（规范允许服务端忽略）
    await this.post({ jsonrpc: '2.0', method: 'notifications/initialized' });
    this.initialized = true;
    return { ok: true };
  }

  async call(tool: NotionReadonlyTool, args: Record<string, unknown>): Promise<McpResult> {
    if (!this.initialized) {
      const handshake = await this.initialize();
      if (!handshake.ok) {
        // 透传判定码：缺 token 就是 permission_denied，不能一律糊成 network_error（上层据此决定重授权）
        const code = handshake.code === 'permission_denied' || handshake.code === 'rate_limited'
          || handshake.code === 'server_error'
          ? handshake.code
          : 'network_error';
        return { ok: false, code, detail: handshake.detail ?? 'MCP 握手失败' };
      }
    }
    const id = this.nextId++;
    const sent = await this.post({
      jsonrpc: '2.0',
      id,
      method: 'tools/call',
      params: { name: tool, arguments: args },
    });
    if ('ok' in sent) return sent;
    const msg = this.pickResponse(sent.text, sent.res.headers.get('content-type') ?? '', id);
    if (!msg) return { ok: false, code: 'server_error', detail: 'tools/call 无有效响应' };
    if (msg.error) {
      // JSON-RPC 层错误：不把 message 原文外抛，避免把服务端细节写进审计
      return { ok: false, code: 'server_error', detail: `JSON-RPC 错误 ${msg.error.code ?? ''}`.trim() };
    }
    const unwrapped = unwrapToolResult(msg.result);
    if (!unwrapped.ok) return { ok: false, code: 'server_error', detail: unwrapped.detail };
    return { ok: true, data: unwrapped.data };
  }
}

/** 便利构造：给了 token 才能建，避免「空 token 客户端」被误当成已授权 */
export function createNotionMcpClient(
  opts: NotionMcpClientOptions & { hasToken: boolean },
): NotionMcpHttpClient | null {
  if (!opts.hasToken) return null;
  return new NotionMcpHttpClient(opts);
}
