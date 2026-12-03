// 外部链接判定：主进程 shell.openExternal 的唯一判据。
//
// 设计口径：
// - 只接受 http/https，拒绝 file:、javascript:、data: 等可执行/本地协议；
// - 拒绝带 userinfo 的 URL（https://trusted.com@evil.com 这类钓鱼写法）；
// - 仅少数与产品登录链路直接相关、且必须是 https 的域名免确认；
// - 其余外部站点一律由主进程弹确认框，用户明确点「打开」后才交给系统浏览器。
//
// 纯函数，不依赖 Electron，便于单测；主进程只负责弹框与调用 shell.openExternal。

export type ExternalLinkRejectReason = 'invalid_url' | 'protocol' | 'credentials';

export type ExternalLinkDecision =
  | { ok: true; url: string; host: string; trusted: boolean }
  | { ok: false; reason: ExternalLinkRejectReason };

/** 免确认域名：精确域名或其子域；只对 https 生效。 */
const TRUSTED_EXTERNAL_HOSTS = ['deepseek.com'] as const;

function isTrustedHost(host: string): boolean {
  return TRUSTED_EXTERNAL_HOSTS.some((root) => host === root || host.endsWith(`.${root}`));
}

export function classifyExternalLink(raw: string): ExternalLinkDecision {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return { ok: false, reason: 'invalid_url' };
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    return { ok: false, reason: 'protocol' };
  }
  if (u.username || u.password) {
    return { ok: false, reason: 'credentials' };
  }
  const host = u.hostname.toLowerCase();
  return {
    ok: true,
    url: u.toString(),
    host,
    trusted: u.protocol === 'https:' && isTrustedHost(host),
  };
}
