// P5 · 飞书开放平台调用层（KB-MOUNT v1 §6.3 / §6.7）。
// §6.7：并发 2、串行分页；429 尊重 Retry-After；5xx 指数退避 3 次；403 不重试轰炸；单文档失败隔离。
// 传输（fetch）由宿主注入：内核不直接发网络，测试用假 API 即可跑完 D2/D7。
import { ConcurrencyGate, backoffMs } from './notionMcp.ts';
import { FEISHU_PAGE_SIZE } from './feishuTypes.ts';

export interface FeishuRequest {
  method: 'GET' | 'POST';
  /** 相对路径，如 `/wiki/v2/spaces`；不含基址与查询串 */
  path: string;
  query?: Record<string, string | number | undefined>;
  body?: unknown;
}

export interface FeishuHttpResponse {
  status: number;
  /** 响应头（只用到 retry-after）；键统一小写 */
  headers?: Record<string, string>;
  body?: unknown;
}

export interface FeishuHttp {
  request(req: FeishuRequest, signal?: { token: string }): Promise<FeishuHttpResponse>;
}

export type FeishuErrorCode =
  | 'permission_denied'
  | 'rate_limited'
  | 'auth_expired'
  | 'server_error'
  | 'network_error'
  | 'invalid_response';

export interface FeishuResult<T = unknown> {
  ok: boolean;
  data?: T;
  code?: FeishuErrorCode;
  /** 只放安全摘要（HTTP 码/飞书 code/重试次数），绝不放 token 或正文 */
  detail?: string;
}

/** HTTP 状态 → 判定码；200 返回 null 表示继续读体 */
export function classifyFeishuStatus(status: number): FeishuErrorCode | null {
  if (status === 200) return null;
  if (status === 401) return 'auth_expired';
  if (status === 403) return 'permission_denied';
  if (status === 429) return 'rate_limited';
  if (status >= 500) return 'server_error';
  if (status >= 400) return 'invalid_response';
  return null;
}

/** §6.7：429 尊重 Retry-After（秒或 HTTP 日期都见过，先只认秒数），缺省走指数退避 */
export function retryAfterMs(headers: Record<string, string> | undefined, fallbackMs: number): number {
  const raw = headers?.['retry-after'] ?? headers?.['Retry-After'];
  if (!raw) return fallbackMs;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, 60_000);
  return fallbackMs;
}

/**
 * 飞书业务错误码 → 判定码。
 * 99991668/99991663 是 token 失效族；1254xxx 属权限；其它非 0 一律 invalid_response（不猜）。
 */
export function classifyFeishuBizCode(code: number | undefined): FeishuErrorCode | null {
  if (code === undefined || code === 0) return null;
  if (code === 99991668 || code === 99991663 || code === 99991661) return 'auth_expired';
  if (code === 99991400) return 'rate_limited';
  if (code >= 1254000 && code < 1255000) return 'permission_denied';
  return 'invalid_response';
}

export interface FeishuCallOptions {
  maxRetries: number;
  baseMs: number;
  capMs: number;
  sleep: (ms: number) => Promise<void>;
  /** 是否在每次尝试前重取 token（过期→刷新由上层做；这里只负责取值） */
  token: string;
}

/**
 * 单次 API 调用（含重试）。
 * - 401/auth_expired：立即返回，交给上层刷新后整批重来（不在这一层刷新，避免刷新风暴）。
 * - 403：立即返回，标 permission_denied（§6.7 不重试轰炸）。
 * - 429/5xx：退避重试，最多 maxRetries 次。
 * - 单文档失败隔离由调用方按 per-item 捕获——本函数不吞异常，返回判定码。
 */
export async function callFeishu<T = unknown>(
  api: FeishuHttp,
  req: FeishuRequest,
  opts: FeishuCallOptions,
): Promise<FeishuResult<T>> {
  let last: FeishuResult<T> = { ok: false, code: 'network_error' };
  for (let attempt = 0; attempt <= opts.maxRetries; attempt += 1) {
    if (attempt > 0) await opts.sleep(backoffMs(attempt, opts.baseMs, opts.capMs));
    let res: FeishuHttpResponse;
    try {
      res = await api.request(req, { token: opts.token });
    } catch {
      last = { ok: false, code: 'network_error', detail: `网络失败（第 ${attempt + 1} 次）` };
      continue;
    }
    const httpCode = classifyFeishuStatus(res.status);
    if (httpCode === 'rate_limited') {
      last = { ok: false, code: 'rate_limited', detail: `HTTP 429（第 ${attempt + 1} 次）` };
      await opts.sleep(retryAfterMs(res.headers, backoffMs(attempt + 1, opts.baseMs, opts.capMs)));
      continue;
    }
    if (httpCode) {
      // 401/403 立即返回：重试只会放大封禁（§6.7 不重试轰炸）
      if (httpCode !== 'server_error') return { ok: false, code: httpCode, detail: `HTTP ${res.status}` };
      // 5xx 才是可重试的（§6.7 指数退避 3 次）
      last = { ok: false, code: 'server_error', detail: `HTTP ${res.status}（第 ${attempt + 1} 次）` };
      continue;
    }
    const body = (res.body ?? {}) as { code?: number; msg?: string; data?: T };
    const bizCode = classifyFeishuBizCode(typeof body.code === 'number' ? body.code : undefined);
    if (bizCode) {
      if (bizCode === 'rate_limited' || bizCode === 'server_error') {
        last = { ok: false, code: bizCode, detail: `飞书 code ${body.code}（第 ${attempt + 1} 次）` };
        continue;
      }
      return { ok: false, code: bizCode, detail: `飞书 code ${body.code}` };
    }
    return { ok: true, data: (body.data ?? body) as T };
  }
  return last;
}

/** 分页游标：`page_token`；失效（99991401）时由调用方从当前页重取，不从头开始（§6.7） */
export interface PageChunk<T> {
  items: T[];
  nextToken: string | null;
}

export function readPage<T>(data: unknown, pick: (d: Record<string, unknown>) => unknown[]): PageChunk<T> {
  const d = (data ?? {}) as Record<string, unknown>;
  const rawItems = pick(d);
  const items = Array.isArray(rawItems) ? (rawItems as T[]) : [];
  const hasMore = d.has_more === true;
  const next = typeof d.page_token === 'string' && d.page_token.length > 0 ? d.page_token : null;
  return { items, nextToken: hasMore ? next : null };
}

export interface PaginateOptions extends FeishuCallOptions {
  /** 起始游标（断点续跑用）；null 从头 */
  startToken?: string | null;
  /** 硬上限，防止服务端 has_more 恒 true 时无限翻页 */
  maxPages?: number;
  /** 并发闸（§6.7 并发 2）；不传则新建 */
  gate?: ConcurrencyGate;
}

/** 串行翻页（§6.7 串行分页）：每页一次调用，返回累计 items 与最后游标 */
export async function paginateFeishu<T>(
  api: FeishuHttp,
  req: FeishuRequest,
  pick: (d: Record<string, unknown>) => unknown[],
  opts: PaginateOptions,
): Promise<FeishuResult<{ items: T[]; lastToken: string | null; pages: number }>> {
  const gate = opts.gate ?? new ConcurrencyGate(2);
  const maxPages = opts.maxPages ?? 200;
  const items: T[] = [];
  let token: string | null = opts.startToken ?? null;
  let pages = 0;
  for (;;) {
    const release = await gate.acquire();
    const res = await (async () => {
      try {
        return await callFeishu<unknown>(
          api,
          { ...req, query: { ...(req.query ?? {}), page_size: FEISHU_PAGE_SIZE, ...(token ? { page_token: token } : {}) } },
          opts,
        );
      } finally {
        release();
      }
    })();
    if (!res.ok) return { ok: false, code: res.code, detail: res.detail };
    pages += 1;
    const page = readPage<T>(res.data, pick);
    items.push(...page.items);
    if (!page.nextToken) return { ok: true, data: { items, lastToken: token, pages } };
    token = page.nextToken;
    if (pages >= maxPages) return { ok: true, data: { items, lastToken: token, pages } };
  }
}
