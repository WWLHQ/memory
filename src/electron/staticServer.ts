// ── §7 静态服务与请求来源判定（批次178 QUAL-07 第八批从 main.ts 抽出）──────────
// 含：静态页服务（只服务 dist/、限制路径穿越）、IPC 信任来源判定（isTrustedUrl/isTrustedSender）、
// 外链统一出口 openExternalGuarded。trustedIpcOrigins / trustedFileRoot 由 bootstrap 注入（值对象，原地改）。
import { BrowserWindow, dialog, shell } from 'electron';
import { readFile } from 'node:fs/promises';
import { createServer as httpCreateServer } from 'node:http';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { classifyExternalLink } from '../shared/externalLink.ts';

/** 诊断日志口（main.ts 的 mlog：step + 可选 detail） */
export type StaticServerMlog = (step: string, detail?: unknown) => Promise<void> | void;

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.map': 'application/json',
};

export interface StaticServerDeps {
  /** dist 根目录（解析一次后的绝对路径） */
  dist: string;
  /** 信任的 IPC 页面来源（bootstrap 拿到静态端口后填充；同一 Set 对象原地修改） */
  trustedIpcOrigins: Set<string>;
  /** 信任的 file: 根目录（bootstrap 填 DIST） */
  setTrustedFileRoot: (root: string | null) => void;
  getTrustedFileRoot: () => string | null;
  mlog: StaticServerMlog;
}

export interface StaticServerApi {
  /** 静态页服务：监听 0（系统分配），只服务 dist/ 且限制路径穿越；返回实际端口 */
  startStaticServer: () => Promise<number>;
  /** 只信任本机页面：精确静态端口（bootstrap 填充）或 dist 下的 file: 页面 */
  isTrustedUrl: (raw: string) => boolean;
  /** 只信任本机渲染进程：拒绝被导航到外部页面的 frame 直接调用 IPC（纵深防御） */
  isTrustedSender: (event: { senderFrame?: { url?: string } | null }) => boolean;
  /** 外部链接统一出口：协议/凭据先过滤；非白名单 https 域名必须经用户确认 */
  openExternalGuarded: (raw: string, parent: BrowserWindow | null) => Promise<void>;
}

export function createStaticServerApi(deps: StaticServerDeps): StaticServerApi {
  const { dist: DIST, trustedIpcOrigins, mlog } = deps;

  function startStaticServer(): Promise<number> {
    return new Promise((resolve) => {
      const srv = httpCreateServer((req, res) => {
        // 批次41-G：畸形 % 序列会让 decodeURIComponent 抛 URIError，未捕获会打断整个请求回调
        let urlPath: string;
        try {
          urlPath = decodeURIComponent((req.url ?? '/').split('?')[0]);
        } catch {
          res.writeHead(400);
          res.end('bad request');
          return;
        }
        if (urlPath === '/') urlPath = '/workspace.html';
        const filePath = normalize(join(DIST, urlPath));
        // 前缀边界必须是「目录分隔符」而非字符串前缀：否则 dist-evil/ 也能通过 startsWith(DIST)
        if (filePath !== DIST && !filePath.startsWith(DIST + sep)) {
          res.writeHead(403);
          res.end('forbidden');
          return;
        }
        readFile(filePath)
          .then((buf) => {
            res.writeHead(200, { 'Content-Type': MIME[extname(filePath)] ?? 'application/octet-stream' });
            res.end(buf);
          })
          .catch(() => {
            res.writeHead(404);
            res.end('not found');
          });
      });
      srv.listen(0, '127.0.0.1', () => {
        const addr = srv.address();
        resolve(typeof addr === 'object' && addr ? addr.port : 0);
      });
    });
  }

  function isTrustedUrl(raw: string): boolean {
    try {
      const u = new URL(raw);
      if (u.protocol === 'file:') {
        const root = deps.getTrustedFileRoot();
        if (!root) return false;
        // 批次27 P3-6：Windows 下 file:///D:/... 的 u.pathname 是 /D:/...，旧实现直接 normalize
        // 得到 \d:\...，永远匹配不上 d:\... 根目录——该分支在 Windows 上从未生效过。
        // fileURLToPath 按平台正确转换；根目录拼 sep 保证目录边界（dist-evil 同样拒绝）。
        let filePath: string;
        try {
          filePath = normalize(fileURLToPath(u)).toLowerCase();
        } catch {
          return false; // file: URL 无法转为本机路径（畸形）→ 不信任
        }
        return filePath.startsWith(normalize(root + sep).toLowerCase());
      }
      if (u.protocol !== 'http:') return false;
      return trustedIpcOrigins.has(`${u.protocol}//${u.host}`);
    } catch {
      return false;
    }
  }

  function isTrustedSender(event: { senderFrame?: { url?: string } | null }): boolean {
    return isTrustedUrl(event.senderFrame?.url ?? '');
  }

  async function openExternalGuarded(raw: string, parent: BrowserWindow | null): Promise<void> {
    const decision = classifyExternalLink(raw);
    if (!decision.ok) {
      void mlog('app:external-blocked', { reason: decision.reason });
      return;
    }
    if (decision.trusted) {
      await shell.openExternal(decision.url);
      return;
    }
    const opts = {
      type: 'question' as const,
      title: '打开外部链接？',
      message: `即将用系统浏览器打开：${decision.host}`,
      detail: '请核对域名，谨防钓鱼。只有你点「打开」后才会离开本应用。',
      buttons: ['取消', '打开'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    };
    const { response } = parent && !parent.isDestroyed()
      ? await dialog.showMessageBox(parent, opts)
      : await dialog.showMessageBox(opts);
    if (response === 1) {
      void mlog('app:external-open', { host: decision.host });
      await shell.openExternal(decision.url);
    }
  }

  return { startStaticServer, isTrustedUrl, isTrustedSender, openExternalGuarded };
}
