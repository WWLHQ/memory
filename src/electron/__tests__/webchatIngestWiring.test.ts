// 批次166：webchatIpc 真实接线 + 真实接收端 HTTP 服务（不再 mock createWebchatIngestServer）。
// 钉住：监听端口探测、令牌持久化、runtime.json 落盘、真实 POST 落盘到导出目录、
// onSaved → webchat-export-status.json → chatExportsStatus 状态回执、/clear 回调、
// stopWebchatAuto 真正释放监听端口。
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createNetServer, type Server as NetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  stableDir: { value: '' },
}));

vi.mock('electron', () => ({
  app: { getAppPath: () => '/app', isPackaged: false },
  BrowserWindow: { fromWebContents: () => null, getFocusedWindow: () => null },
  dialog: { showOpenDialog: vi.fn() },
  shell: { openPath: vi.fn(async () => '') },
  clipboard: { writeText: vi.fn() },
}));
vi.mock('../webchatExtensionPath.ts', () => ({ resolveWebchatExtensionDir: () => '/bundled-ext' }));
vi.mock('../webchatExtensionCopy.ts', () => ({
  ensureStableExtensionDir: () => ({ dir: m.stableDir.value, copied: [], ok: true }),
}));

import { IPC } from '../ipcChannels.ts';
import { classifiedPath } from '../../shared/dataLayout.ts';
import { registerWebchatIpc, getWebchatAuto, stopWebchatAuto, type WebchatIpcDeps } from '../ipc/webchatIpc.ts';
import { readExportConflicts } from '../../core/memagent/webchatRepair.ts';
import type { TenantContext } from '../../types/home.ts';

type Handler = (e: unknown, ...args: unknown[]) => unknown;
const roots: string[] = [];
const heldServers: NetServer[] = [];

afterEach(async () => {
  stopWebchatAuto();
  while (heldServers.length > 0) {
    const s = heldServers.pop()!;
    await new Promise<void>((ok) => { try { s.close(() => ok()); } catch { ok(); } });
  }
  while (roots.length > 0) {
    const dir = roots.pop()!;
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

const CTX = {
  user_id: 'u1', team_id: 't1', enterprise_id: 'e1', role: 'admin', perspective: 'desktop', session_id: 'sid',
} as unknown as TenantContext;

async function waitFor<T>(check: () => T | null | undefined | false, timeoutMs = 3000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = check();
    if (v) return v;
    if (Date.now() > deadline) throw new Error('waitFor timeout');
    await new Promise((r) => setTimeout(r, 15));
  }
}

async function waitUntil(check: () => Promise<boolean>, timeoutMs = 3000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await check()) return true;
    if (Date.now() > deadline) return false;
    await new Promise((r) => setTimeout(r, 20));
  }
}

async function canListen(port: number): Promise<boolean> {
  return await new Promise<boolean>((resolve) => {
    const s = createNetServer();
    s.once('error', () => resolve(false));
    s.listen(port, '127.0.0.1', () => { s.close(() => resolve(true)); });
  });
}

function wiringHarness() {
  const root = mkdtempSync(join(tmpdir(), 'mam-wcwire-'));
  roots.push(root);
  for (const name of ['webchat-ingest.json', 'webchat-export-status.json', 'chat-exports.json']) {
    mkdirSync(dirname(classifiedPath(root, name)), { recursive: true });
  }
  const exportDir = join(root, 'chat-exports');
  mkdirSync(exportDir, { recursive: true });
  const stableDir = join(root, 'stable-ext');
  mkdirSync(join(stableDir, 'shared'), { recursive: true });
  writeFileSync(join(stableDir, 'manifest.json'), '{}');
  writeFileSync(join(stableDir, 'shared', 'core.js'), '// fake core\n');
  m.stableDir.value = stableDir;

  const handlers = new Map<string, Handler>();
  const logs: Array<{ scope: string; action: string; data?: Record<string, unknown> }> = [];
  let dir = exportDir;
  const deps: WebchatIpcDeps = {
    handleIpc: ((channel: string, fn: Handler) => { handlers.set(channel, fn); }) as unknown as WebchatIpcDeps['handleIpc'],
    requireSessionContext: () => CTX,
    requireAdminContext: () => CTX,
    requireSession: () => ({ ok: true, ctx: CTX }),
    requireAdmin: () => ({ ok: true, ctx: CTX }),
    l0Fail: (e) => ({ ok: false, error: String(e) }) as never,
    actionLog: ((scope: string, action: string, data?: unknown) => {
      logs.push({ scope, action, data: data as Record<string, unknown> });
      return false;
    }) as unknown as WebchatIpcDeps['actionLog'],
    mlog: () => {},
    storage: { listMemories: vi.fn(async () => []) } as never,
    vector: {} as never,
    backupBeforeKernelChange: vi.fn(async () => join(root, 'bk')),
    userData: root,
    getChatExportsDir: () => dir,
    setChatExportsDir: (d: string) => { dir = d; },
    pluginChatExportsDir: null,
    chatExportsCfgFile: classifiedPath(root, 'chat-exports.json'),
    getDownloadSubdir: () => 'chat-exports',
    setDownloadSubdir: (v: string) => v,
    vaultExport: {
      getConfig: () => ({
        enabled: false, agentName: '',
        archiveDir: join(root, 'vault', '08_Material_素材', 'AI对话归档'),
        agentArchiveDir: join(root, 'vault', '08_Material_素材', 'Agent对话归档'),
      }),
      setConfig: (p) => ({
        enabled: p.enabled === true, agentName: p.agentName ?? '',
        archiveDir: p.archiveDir ?? join(root, 'vault', '08_Material_素材', 'AI对话归档'),
        agentArchiveDir: p.agentArchiveDir ?? join(root, 'vault', '08_Material_素材', 'Agent对话归档'),
      }),
      exportOnce: () => ({
        ok: true, written: 0, skipped: 0, skippedExisting: 0, skippedDuplicate: 0, empty: 0, rejected: 0,
        redacted: { sessions: 0, secret: 0, path: 0, injection: 0 }, files: [], errors: [], dir: '',
      }),
      exportAgentOnce: () => ({
        ok: true, written: 0, skipped: 0, skippedExisting: 0, skippedDuplicate: 0, empty: 0, rejected: 0,
        redacted: { sessions: 0, secret: 0, path: 0, injection: 0 }, files: [], errors: [], dir: '',
      }),
      exportAgentCollected: () => ({
        ok: true, written: 0, skipped: 0, skippedExisting: 0, skippedDuplicate: 0, empty: 0, rejected: 0,
        redacted: { sessions: 0, secret: 0, path: 0, injection: 0 }, files: [], errors: [], dir: '',
      }),
      exportCollected: () => ({
        ok: true, written: 0, skipped: 0, skippedExisting: 0, skippedDuplicate: 0, empty: 0, rejected: 0,
        redacted: { sessions: 0, secret: 0, path: 0, injection: 0 }, files: [], errors: [], dir: '',
      }),
      getDir: () => join(root, 'vault', '08_Material_素材', 'AI对话归档'),
      getAgentDir: () => join(root, 'vault', '08_Material_素材', 'Agent对话归档'),
    },
  };
  const start = () => { registerWebchatIpc(deps); return awaitRuntime(stableDir); };
  return { root, handlers, logs, deps, exportDir, stableDir, start, getDir: () => dir };
}

async function awaitRuntime(stableDir: string) {
  const file = join(stableDir, 'runtime.json');
  const runtime = await waitFor(() => {
    if (!existsSync(file)) return null;
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as { port: number; token: string };
    return parsed.port > 0 && parsed.token ? parsed : null;
  });
  return { file, runtime };
}

function postExport(port: number, token: string, payload: Record<string, unknown>) {
  return fetch(`http://127.0.0.1:${port}/export`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify(payload),
  });
}

describe('批次166：webchatIpc 真实接收端接线', () => {
  it('真实监听 + runtime/令牌落盘 + POST 落盘到导出目录 + 状态文件与 IPC 回执 + /clear 回调', async () => {
    const h = wiringHarness();
    const { runtime } = await h.start();
    expect(getWebchatAuto()).not.toBeNull();
    expect(runtime.port).toBeGreaterThanOrEqual(8206);

    // 令牌同时写进 webchat-ingest.json（重启复用真源）
    const cfg = JSON.parse(readFileSync(classifiedPath(h.root, 'webchat-ingest.json'), 'utf8')) as { token: string };
    expect(cfg.token).toBe(runtime.token);

    // 错误令牌不落盘
    const denied = await postExport(runtime.port, 'wrong-token', { site: 'deepseek', markdown: 'x' });
    expect(denied.status).toBe(401);
    expect(readdirSync(h.exportDir)).toEqual([]);

    // 真实落盘：有 conversationId → 文件名即 ID，内容原样
    const ok1 = await postExport(runtime.port, runtime.token, {
      site: 'deepseek', conversationId: 'conv-1', markdown: '## 用户\n你好',
    });
    expect(ok1.status).toBe(200);
    const body1 = await ok1.json() as { ok: boolean; path: string };
    expect(body1.ok).toBe(true);
    expect(body1.path).toBe(join(h.exportDir, 'deepseek', 'conv-1.md'));
    expect(readFileSync(body1.path, 'utf8')).toBe('## 用户\n你好');

    // onSaved 已落状态文件；chatExportsStatus 如实回执
    const statusFile = classifiedPath(h.root, 'webchat-export-status.json');
    expect(existsSync(statusFile)).toBe(true);
    const st1 = h.handlers.get(IPC.webchatExportStatus)!(null, 's') as Record<string, unknown>;
    expect(st1).toMatchObject({ ok: true, todayCount: 1 });
    expect((st1.last as Record<string, unknown>).site).toBe('deepseek');
    expect((st1.last as Record<string, unknown>).file).toBe(body1.path);

    // 同一会话 ID 收到不同正文 → 不覆盖、不合并：旧文件原样，新正文落隔离副本并登记冲突账
    const ok2 = await postExport(runtime.port, runtime.token, {
      site: 'deepseek', conversationId: 'conv-1', markdown: '## 用户\n更新后的内容',
    });
    expect(ok2.status).toBe(200);
    const body2 = await ok2.json() as { ok: boolean; conflict?: boolean; conflictId?: string; conflictPath?: string };
    expect(body2.conflict).toBe(true);
    expect(body2.conflictId).toBeTruthy();
    expect(readdirSync(join(h.exportDir, 'deepseek'))).toEqual(['conv-1.md']);
    expect(readFileSync(body1.path, 'utf8')).toBe('## 用户\n你好');
    expect(readFileSync(body2.conflictPath!, 'utf8')).toBe('## 用户\n更新后的内容');
    const conflictRecs = readExportConflicts(h.root);
    expect(conflictRecs.some((c) => c.id === body2.conflictId && c.status === 'pending')).toBe(true);
    const st2 = h.handlers.get(IPC.webchatExportStatus)!(null, 's') as Record<string, unknown>;
    expect(st2).toMatchObject({ ok: true, todayCount: 2 });

    // POST /clear 走同一接收端，删掉导出文件并触发 onCleared 留痕
    const cleared = await fetch(`http://127.0.0.1:${runtime.port}/clear`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${runtime.token}` },
      body: JSON.stringify({ site: 'deepseek' }),
    });
    expect(cleared.status).toBe(200);
    expect(await cleared.json()).toMatchObject({ ok: true, deleted: 1 });
    expect(existsSync(body1.path)).toBe(false);
    const log = h.logs.find((x) => x.action === 'webchat-exports-cleared');
    expect(log?.data).toMatchObject({ deleted: 1, sites: 'deepseek' });
  });

  it('8206 被占时自动 +1 探测，runtime 写真实端口；stopWebchatAuto 关闭服务并释放端口', async () => {
    await new Promise<void>((resolve) => {
      const blocker = createNetServer();
      blocker.once('error', () => resolve()); // 已被别的进程占用：同样满足「8206 不可用」
      blocker.listen(8206, '127.0.0.1', () => { heldServers.push(blocker); resolve(); });
    });

    const h = wiringHarness();
    const { runtime } = await h.start();
    expect(runtime.port).toBeGreaterThan(8206);

    const ping = await fetch(`http://127.0.0.1:${runtime.port}/ping`);
    expect(ping.status).toBe(200);
    expect((await ping.json()) as { service: string }).toMatchObject({ service: 'webchat-ingest' });

    const port = runtime.port;
    stopWebchatAuto();
    expect(getWebchatAuto()).toBeNull();
    expect(await waitUntil(() => canListen(port), 3000)).toBe(true);
  });

  it('同一数据根重启：复用已持久化令牌，旧令牌继续可用', async () => {
    const h = wiringHarness();
    const first = await h.start();
    stopWebchatAuto();
    await waitUntil(() => canListen(first.runtime.port), 3000);
    rmSync(first.file, { force: true });

    const second = await h.start();
    expect(second.runtime.token).toBe(first.runtime.token);
    const ok = await postExport(second.runtime.port, first.runtime.token, {
      site: 'doubao', conversationId: 'conv-2', markdown: '## 助手\n历史会话',
    });
    expect(ok.status).toBe(200);
    const body = await ok.json() as { ok: boolean; path: string };
    expect(body.ok).toBe(true);
    expect(existsSync(body.path)).toBe(true);
  });
});
