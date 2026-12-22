// B-28：历史导出失败项不得被记为「已处理」断点（否则永久漏采）。
// 用 node:vm 加载真实 content.js，注入最小 core/DOM/chrome mock 走完整 EXPORT_HISTORY 链路。
// @vitest-environment node
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const contentSrc = readFileSync(join(here, '..', '..', '..', 'browser-extension', 'webchat-exporter', 'content.js'), 'utf8');

interface HistoryResult {
  ok: boolean;
  delivered: number;
  processedLabels: string[];
  skipped: Array<{ title: string; reason: string }>;
  duplicate?: number;
}

/** 跑一次 EXPORT_HISTORY：第一条交付失败，第二条成功。返回后台回执。 */
function runHistory(deliverOk: (label: string) => boolean): Promise<HistoryResult> {
  const items = [
    { label: '会话A', el: { click: () => { loc.href = 'https://chat.example/c/A'; loc.pathname = '/c/A'; } } },
    { label: '会话B', el: { click: () => { loc.href = 'https://chat.example/c/B'; loc.pathname = '/c/B'; } } },
  ];
  const loc = { href: 'https://chat.example/c/original', pathname: '/c/original' };
  const core = {
    listSidebarItems: () => items,
    describeSidebar: () => ({ semantic: 2, groupRows: 0 }),
    matchSite: () => ({ key: 'deepseek', label: 'DeepSeek' }),
    // 点击后用当前 pathname 作为消息签名，保证 waitForChange 判定「内容已变」
    extractMessages: () => [{ role: 'user', text: loc.pathname }],
    signature: (msgs: Array<{ text: string }>) => msgs.map((m) => m.text).join('|'),
    contentKey: (site: string, sig: string) => `${site}:${sig}`,
    needsDiagnostics: () => false,
    findScrollAncestor: () => null,
    // Q-04：seenEls 判重/记录已抽到 core.js 纯函数，mock core 需同步提供
    isSeenElement: (m: Map<unknown, string>, el: unknown, label: string) => m.get(el) === label,
    recordSeenElement: (m: Map<unknown, string>, el: unknown, label: string) => { m.set(el, label); },
  };
  const sandbox: Record<string, unknown> = {
    console,
    setInterval, clearInterval, setTimeout, clearTimeout, Date,
    globalThis: {} as Record<string, unknown>,
    location: loc,
    document: {},
    WebchatExporterCore: core,
    URIError, Error, Promise, Map, Set, JSON, Math,
    chrome: {
      runtime: {
        onMessage: {
          addListener: (fn: (msg: { type: string }, sender: unknown, send: (r: unknown) => void) => boolean) => {
            sandbox.__listener = fn;
          },
        },
        lastError: undefined,
        sendMessage: (msg: { payload?: { label?: string } }, cb: (r: unknown) => void) => {
          const label = msg.payload?.label ?? '';
          const ok = deliverOk(label);
          cb({ ok });
        },
      },
    },
  };
  (sandbox.globalThis as Record<string, unknown>).WebchatExporterCore = core;
  vm.createContext(sandbox);
  vm.runInContext(contentSrc, sandbox);
  const listener = sandbox.__listener as (msg: unknown, sender: unknown, send: (r: unknown) => void) => boolean;
  return new Promise((resolve) => {
    listener({ type: 'EXPORT_HISTORY', waitMs: 2000, budgetMs: 8000, maxItems: 5 }, {}, (r: unknown) => resolve(r as HistoryResult));
  });
}

describe('B-28：失败项不得进入 processedLabels 断点', () => {
  it('交付失败会话不记为断点，成功会话才记为断点', async () => {
    const result = await runHistory((label) => label === '会话B');
    expect(result.ok).toBe(true);
    expect(result.delivered).toBe(1);
    expect(result.skipped.some((s) => s.title === '会话A' && s.reason.includes('交付失败'))).toBe(true);
    expect(result.processedLabels).toEqual(['会话B']);
    expect(result.processedLabels).not.toContain('会话A');
  });
});
