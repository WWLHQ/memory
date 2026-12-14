// P5 宿主层 · 飞书 user OAuth（KB-MOUNT v1 §6.2）。
// 分层与 P4 的 Notion 授权保持一致：纯函数（state/URL/回调校验/响应解析）可单测，
// 回环服务器与网络交换在下面薄薄一层。三条硬口径：
// 1) authorize URL 只带 client_id / redirect_uri / state / scope，**绝不带 app_secret**；
// 2) 回调只监听 127.0.0.1 随机端口，state 一次性且 10 分钟过期；
// 3) 换到的 access_token 与 refresh_token 只经 saveFeishuToken 落密文，明文变量即刻丢弃。
import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { saveFeishuToken, type FeishuTokenPair } from '../core/memagent/knowledge/feishuAuth.ts';
import type { TokenCipher } from '../core/memagent/knowledge/notionAuth.ts';
import type { FeishuTokenEnvelope } from '../core/memagent/knowledge/feishuTypes.ts';

export const FEISHU_AUTHORIZE_URL = 'https://accounts.feishu.cn/open-apis/authen/v1/authorize';
export const FEISHU_TOKEN_URL = 'https://open.feishu.cn/open-apis/authen/v2/oauth/token';
/** 待完成授权 10 分钟过期：防旧 state 被拿来重放 */
export const FEISHU_OAUTH_TTL_MS = 10 * 60 * 1000;

/** 一次性 state：16 字节随机，base64url */
export function makeState(random: (n: number) => Buffer = (n) => randomBytes(n)): string {
  return random(16).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export interface FeishuAuthorizeInput {
  appId: string;
  redirectUri: string;
  state: string;
  /** 空格分隔的只读 scope；空则用应用默认权限 */
  scope?: string[];
}

/** 拼授权 URL（纯函数）：参数里没有 app_secret 的位置 */
export function buildFeishuAuthorizeUrl(input: FeishuAuthorizeInput): string {
  const params = new URLSearchParams({
    client_id: input.appId,
    redirect_uri: input.redirectUri,
    response_type: 'code',
    state: input.state,
  });
  const scope = (input.scope ?? []).filter((s) => s.trim().length > 0).join(' ');
  if (scope) params.set('scope', scope);
  return `${FEISHU_AUTHORIZE_URL}?${params.toString()}`;
}

export type FeishuCallbackCheck =
  | { ok: true; code: string }
  | { ok: false; reason: 'expired' | 'state_mismatch' | 'denied' | 'no_code' };

/** 回调校验（纯函数）：过期/state 不符/用户拒绝/缺 code 全部拒 */
export function verifyFeishuCallback(args: {
  pending: { state: string; expiresAt: number };
  query: { state?: string | null; code?: string | null; error?: string | null };
  now: number;
  /** 允许注入时钟偏移的容差（默认 0） */
  skewMs?: number;
}): FeishuCallbackCheck {
  const skew = args.skewMs ?? 0;
  if (args.now > args.pending.expiresAt + skew) return { ok: false, reason: 'expired' };
  if (!args.query.state || args.query.state !== args.pending.state) return { ok: false, reason: 'state_mismatch' };
  if (args.query.error) return { ok: false, reason: 'denied' };
  if (!args.query.code) return { ok: false, reason: 'no_code' };
  return { ok: true, code: args.query.code };
}

export interface FeishuTokenResponse {
  accessToken: string;
  refreshToken: string;
  /** 毫秒时间点 */
  accessExpiresAt: number;
  refreshExpiresAt: number | null;
  scopes: string[];
}

function pickString(obj: Record<string, unknown>, keys: readonly string[]): string | null {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === 'string' && v.length > 0) return v;
  }
  return null;
}

function pickNumber(obj: Record<string, unknown>, keys: readonly string[]): number | null {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  }
  return null;
}

/**
 * 解析 token 响应（纯函数）：飞书 v2 把字段放在顶层，部分代理会包一层 data，两种都认。
 * code 非 0 或缺 access_token → 返回人话原因，不抛。
 */
export function parseFeishuTokenResponse(
  payload: unknown,
  now: number,
): { ok: true; token: FeishuTokenResponse } | { ok: false; reason: string; feishuCode?: number } {
  const top = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;
  const code = pickNumber(top, ['code']);
  const inner = (top.data && typeof top.data === 'object' ? top.data : top) as Record<string, unknown>;
  const accessToken = pickString(inner, ['access_token', 'accessToken', 'user_access_token']);
  if (code !== null && code !== 0 && !accessToken) {
    return { ok: false, reason: `飞书返回 code ${code}`, feishuCode: code };
  }
  if (!accessToken) return { ok: false, reason: '响应里没有 access_token' };
  const refreshToken = pickString(inner, ['refresh_token', 'refreshToken']) ?? '';
  const expiresIn = pickNumber(inner, ['expires_in', 'expiresIn']) ?? 7200;
  const refreshExpiresIn = pickNumber(inner, ['refresh_token_expires_in', 'refreshExpiresIn']);
  const scopeRaw = pickString(inner, ['scope', 'scopes']);
  return {
    ok: true,
    token: {
      accessToken,
      refreshToken,
      accessExpiresAt: now + expiresIn * 1000,
      refreshExpiresAt: refreshExpiresIn === null ? now + 30 * 24 * 3600 * 1000 : now + refreshExpiresIn * 1000,
      scopes: scopeRaw ? scopeRaw.split(/[\s,]+/).filter((s) => s.length > 0) : [],
    },
  };
}

async function postToken(
  body: Record<string, unknown>,
  fetchImpl: typeof fetch,
): Promise<unknown> {
  const res = await fetchImpl(FEISHU_TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json; charset=utf-8' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`换 token HTTP ${res.status}`);
  return res.json();
}

/** 授权码换 token；成功时落密文并返回信封（明文只在函数内存在） */
export async function exchangeFeishuCode(args: {
  dataRoot: string;
  authRef: string;
  appId: string;
  appSecret: string;
  code: string;
  redirectUri: string;
  cipher: TokenCipher;
  fetchImpl: typeof fetch;
  now: number;
}): Promise<{ ok: boolean; reason?: string; envelope?: FeishuTokenEnvelope }> {
  let payload: unknown;
  try {
    payload = await postToken({
      grant_type: 'authorization_code',
      client_id: args.appId,
      client_secret: args.appSecret,
      code: args.code,
      redirect_uri: args.redirectUri,
    }, args.fetchImpl);
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
  const parsed = parseFeishuTokenResponse(payload, args.now);
  if (!parsed.ok) return { ok: false, reason: parsed.reason };
  if (!parsed.token.refreshToken) return { ok: false, reason: '响应里没有 refresh_token：请确认应用开通了 offline_access' };
  const envelope = saveFeishuToken(
    args.dataRoot,
    args.authRef,
    toPair(parsed.token),
    args.cipher,
    { scopes: parsed.token.scopes, obtainedAt: args.now },
  );
  return { ok: true, envelope };
}

function toPair(token: FeishuTokenResponse): FeishuTokenPair {
  return {
    accessToken: token.accessToken,
    refreshToken: token.refreshToken,
    accessExpiresAt: token.accessExpiresAt,
    refreshExpiresAt: token.refreshExpiresAt,
  };
}

/** 刷新 access_token（refresh_token 轮换后重新落密文，旧密文覆盖） */
export async function refreshFeishuToken(args: {
  dataRoot: string;
  authRef: string;
  appId: string;
  appSecret: string;
  refreshToken: string;
  cipher: TokenCipher;
  fetchImpl: typeof fetch;
  now: number;
}): Promise<{ ok: boolean; reason?: string; envelope?: FeishuTokenEnvelope }> {
  let payload: unknown;
  try {
    payload = await postToken({
      grant_type: 'refresh_token',
      client_id: args.appId,
      client_secret: args.appSecret,
      refresh_token: args.refreshToken,
    }, args.fetchImpl);
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
  const parsed = parseFeishuTokenResponse(payload, args.now);
  if (!parsed.ok) return { ok: false, reason: parsed.reason };
  const envelope = saveFeishuToken(
    args.dataRoot,
    args.authRef,
    toPair(parsed.token),
    args.cipher,
    { scopes: parsed.token.scopes, obtainedAt: args.now },
  );
  return { ok: true, envelope };
}

export interface FeishuLoopbackServer {
  redirectUri: string;
  close: () => void;
  waitForCallback: () => Promise<Record<string, string>>;
}

/**
 * 回环服务器：只监听 127.0.0.1，随机端口，只接一条路径。
 * 超时返回 `{__timeout:'1'}`（与 P4 同约定），调用方据此判 auth_timeout。
 */
export async function startFeishuLoopback(args: {
  path?: string;
  timeoutMs?: number;
} = {}): Promise<FeishuLoopbackServer> {
  const path = args.path ?? '/oauth/feishu/callback';
  const timeoutMs = args.timeoutMs ?? FEISHU_OAUTH_TTL_MS;
  let resolveWait: (q: Record<string, string>) => void = () => {};
  const waiting = new Promise<Record<string, string>>((resolve) => { resolveWait = resolve; });

  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname !== path) {
      res.statusCode = 404;
      res.end('not found');
      return;
    }
    const query: Record<string, string> = {};
    url.searchParams.forEach((v, k) => { query[k] = v; });
    res.statusCode = 200;
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end('<!doctype html><meta charset="utf-8"><p>飞书授权已返回，可以关闭此页。</p>');
    resolveWait(query);
  });

  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', () => resolve()); });
  const address = server.address() as AddressInfo;
  const timer = setTimeout(() => resolveWait({ __timeout: '1' }), timeoutMs);
  timer.unref?.();

  return {
    redirectUri: `http://127.0.0.1:${address.port}${path}`,
    close: () => {
      clearTimeout(timer);
      try { server.close(); } catch { /* 已关闭 */ }
    },
    waitForCallback: () => waiting,
  };
}
