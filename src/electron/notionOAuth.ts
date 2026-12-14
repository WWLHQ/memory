// P4 宿主层 · Notion OAuth 授权流程（KB-MOUNT v1 §5A）。
// 分层：纯函数负责 state/PKCE/URL/校验（可变异验证）；回环服务器与网络交换在下面薄薄一层。
// 铁律：authorize URL 里绝不出现 client_secret；token 交换的响应只经 saveToken 落密文，明文变量即刻丢弃。
import { createHash, randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { saveToken } from '../core/memagent/knowledge/notionAuth.ts';
import type { TokenCipher } from '../core/memagent/knowledge/notionAuth.ts';
import type { NotionOAuthConfig, NotionTokenEnvelope } from '../core/memagent/knowledge/notionTypes.ts';

export const NOTION_AUTHORIZE_URL = 'https://api.notion.com/v1/oauth/authorize';
export const NOTION_TOKEN_URL = 'https://api.notion.com/v1/oauth/token';
/** pending 授权 10 分钟过期：防止一个很早的 state 被拿来重放 */
export const OAUTH_PENDING_TTL_MS = 10 * 60 * 1000;

export interface PkcePair {
  verifier: string;
  challenge: string;
  method: 'S256';
}

/** PKCE：verifier 43–128 位 base64url；challenge = base64url(sha256(verifier)) */
export function pkcePair(random: (n: number) => Buffer = (n) => randomBytes(n)): PkcePair {
  const verifier = random(32)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
  const challenge = createHash('sha256')
    .update(verifier)
    .digest('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
  return { verifier, challenge, method: 'S256' };
}

/** 一次性 state：16 字节随机，base64url */
export function makeState(random: (n: number) => Buffer = (n) => randomBytes(n)): string {
  return random(16).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export interface BeginResult {
  authorizeUrl: string;
  state: string;
  verifier: string;
  redirectUri: string;
  expiresAt: number;
}

/** 拼授权 URL（纯函数）：只带 client_id/redirect_uri/response_type/state/PKCE，不带任何密钥 */
export function buildAuthorizeUrl(
  cfg: Pick<NotionOAuthConfig, 'clientId' | 'redirectUri' | 'scopes'>,
  pkce: PkcePair,
  state: string,
): string {
  const params = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: cfg.redirectUri,
    response_type: 'code',
    owner: 'user',
    state,
    code_challenge: pkce.challenge,
    code_challenge_method: pkce.method,
  });
  if (cfg.scopes.length > 0) params.set('scope', cfg.scopes.join(' '));
  return `${NOTION_AUTHORIZE_URL}?${params.toString()}`;
}

export function beginAuthorization(
  cfg: Pick<NotionOAuthConfig, 'clientId' | 'redirectUri' | 'scopes'>,
  now: number = Date.now(),
): BeginResult {
  const pkce = pkcePair();
  const state = makeState();
  return {
    authorizeUrl: buildAuthorizeUrl(cfg, pkce, state),
    state,
    verifier: pkce.verifier,
    redirectUri: cfg.redirectUri,
    expiresAt: now + OAUTH_PENDING_TTL_MS,
  };
}

export type CallbackVerdict =
  | { ok: true; code: string }
  | { ok: false; code: 'state_mismatch' | 'expired' | 'denied' | 'missing_code'; detail: string };

/**
 * 校验回调：state 必须逐字一致且未过期；用户点「拒绝」时 error 优先于 code。
 * 失败分支一律不返回 code，调用方无从拿别的 state 的 code 去换 token。
 */
export function verifyCallback(
  pending: { state: string; expiresAt: number },
  query: { state?: string | null; code?: string | null; error?: string | null },
  now: number = Date.now(),
): CallbackVerdict {
  if (query.error) return { ok: false, code: 'denied', detail: `用户拒绝授权：${query.error}` };
  if (now > pending.expiresAt) return { ok: false, code: 'expired', detail: '授权请求已过期（超过 10 分钟），请重新发起' };
  if (!query.state || query.state !== pending.state) {
    return { ok: false, code: 'state_mismatch', detail: 'state 不匹配：可能不是本次授权发起的回调' };
  }
  if (!query.code) return { ok: false, code: 'missing_code', detail: '回调缺少 code' };
  return { ok: true, code: query.code };
}

/** token 交换请求体：Notion 用 Basic(client_id:client_secret)；client_secret 只在这里出现，不落日志 */
export function buildTokenExchange(
  cfg: { clientId: string; clientSecret: string; redirectUri: string },
  args: { code: string; verifier: string },
): { url: string; headers: Record<string, string>; body: Record<string, unknown> } {
  const basic = Buffer.from(`${cfg.clientId}:${cfg.clientSecret}`, 'utf8').toString('base64');
  return {
    url: NOTION_TOKEN_URL,
    headers: {
      authorization: `Basic ${basic}`,
      'content-type': 'application/json',
      accept: 'application/json',
    },
    body: {
      grant_type: 'authorization_code',
      code: args.code,
      redirect_uri: cfg.redirectUri,
      code_verifier: args.verifier,
    },
  };
}

export interface TokenExchangeOutcome {
  ok: boolean;
  accessToken?: string;
  scopes?: string[];
  expiresAt?: number | null;
  code?: 'denied' | 'invalid_grant' | 'server_error' | 'no_token';
  detail?: string;
}

/** 解析 token 响应：Notion 不回 expires_in 时按 null（长期有效），由上层按 401 触发重授权 */
export function parseTokenResponse(json: unknown, now: number = Date.now()): TokenExchangeOutcome {
  const body = json as { access_token?: unknown; scope?: unknown; expires_in?: unknown; error?: unknown; error_description?: unknown };
  if (!body || typeof body !== 'object') return { ok: false, code: 'server_error', detail: 'token 响应不是对象' };
  if (typeof body.error === 'string') {
    const desc = typeof body.error_description === 'string' ? body.error_description : body.error;
    const code = body.error === 'invalid_grant' || body.error === 'invalid_request' ? 'invalid_grant' : 'server_error';
    return { ok: false, code, detail: desc };
  }
  if (typeof body.access_token !== 'string' || body.access_token.length === 0) {
    return { ok: false, code: 'no_token', detail: 'token 响应缺少 access_token' };
  }
  const scopes = typeof body.scope === 'string' ? body.scope.split(/[\s,]+/).filter(Boolean) : [];
  const expiresAt = typeof body.expires_in === 'number' && body.expires_in > 0 ? now + body.expires_in * 1000 : null;
  return { ok: true, accessToken: body.access_token, scopes, expiresAt };
}

export interface LoopbackServer {
  redirectUri: string;
  /** 等一次回调（超时返回 null）；成功后自动关服 */
  waitForCallback(): Promise<Record<string, string>>;
  close(): void;
}

/**
 * 只监听 127.0.0.1 的一次性回环服务器（§5A 回调口径）。
 * 只接受 `/oauth/notion/callback` 且方法 GET；其它路径 404，不落任何请求体。
 */
export async function startLoopbackServer(
  opts: { path?: string; timeoutMs?: number; port?: number } = {},
): Promise<LoopbackServer> {
  const path = opts.path ?? '/oauth/notion/callback';
  const timeoutMs = opts.timeoutMs ?? OAUTH_PENDING_TTL_MS;
  let resolveOnce: ((q: Record<string, string>) => void) | null = null;
  let closed = false;
  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname !== path) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('not found');
      return;
    }
    const query: Record<string, string> = {};
    url.searchParams.forEach((v, k) => {
      query[k] = v;
    });
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(
      '<!doctype html><meta charset="utf-8"><title>授权完成</title>' +
        '<body style="font:15px system-ui;padding:40px">授权已完成，可关闭此页返回应用。</body>',
    );
    const fn = resolveOnce;
    resolveOnce = null;
    if (fn) fn(query);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port ?? 0, '127.0.0.1', () => resolve());
  });
  const addr = server.address() as AddressInfo;
  const port = addr.port;
  const close = (): void => {
    if (closed) return;
    closed = true;
    server.close();
  };
  return {
    redirectUri: `http://127.0.0.1:${port}${path}`,
    waitForCallback() {
      return new Promise<Record<string, string>>((resolve) => {
        resolveOnce = resolve;
        setTimeout(() => {
          if (resolveOnce === resolve) {
            resolveOnce = null;
            resolve({ __timeout: '1' });
          }
        }, timeoutMs).unref?.();
      }).finally(close);
    },
    close,
  };
}

export interface CompleteResult {
  ok: boolean;
  envelope?: NotionTokenEnvelope;
  code?: string;
  detail?: string;
}

/**
 * 完成授权：校验回调 → 换 token → 立刻加密落盘。
 * plaintext token 只在 transfer 变量里存活；函数返回后不再引用，也不进 detail/日志。
 */
export async function completeAuthorization(args: {
  dataRoot: string;
  authRef: string;
  cfg: { clientId: string; clientSecret: string; redirectUri: string };
  pending: { state: string; verifier: string; expiresAt: number };
  query: { state?: string | null; code?: string | null; error?: string | null };
  cipher: TokenCipher;
  fetchImpl?: typeof fetch;
  now?: number;
}): Promise<CompleteResult> {
  const now = args.now ?? Date.now();
  const verdict = verifyCallback(args.pending, args.query, now);
  if (!verdict.ok) return { ok: false, code: verdict.code, detail: verdict.detail };

  const exchange = buildTokenExchange(args.cfg, { code: verdict.code, verifier: args.pending.verifier });
  const doFetch = args.fetchImpl ?? fetch;
  let payload: unknown;
  try {
    const res = await doFetch(exchange.url, {
      method: 'POST',
      headers: exchange.headers,
      body: JSON.stringify(exchange.body),
    });
    payload = await res.json();
  } catch {
    return { ok: false, code: 'network_error', detail: 'token 交换网络失败' };
  }
  const parsed = parseTokenResponse(payload, now);
  if (!parsed.ok || !parsed.accessToken) {
    return { ok: false, code: parsed.code ?? 'server_error', detail: parsed.detail ?? 'token 交换失败' };
  }
  const envelope = saveToken(args.dataRoot, args.authRef, parsed.accessToken, args.cipher, {
    expires_at: parsed.expiresAt ?? null,
    scopes: parsed.scopes ?? [],
    obtained_at: now,
  });
  return { ok: true, envelope };
}
