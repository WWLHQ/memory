// 批次165（QUAL-07 第六批）：从 main.ts 抽出的 ipc/webchatIpc.ts 行为契约。
// electron / 接收端 / 自动采集器 / 扩展目录全部用 fake：只验证门禁、落盘、状态回执与清理口径。
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  showOpenDialog: vi.fn((..._a: unknown[]) => undefined),
  openPath: vi.fn(async (..._a: unknown[]) => ''),
  stableDir: { value: '' },
  listenPorts: [] as number[],
  autoStop: vi.fn((..._a: unknown[]) => undefined),
  writeRuntime: vi.fn((..._a: unknown[]) => 'runtime.json'),
}));

vi.mock('electron', () => ({
  app: { getAppPath: () => '/app', isPackaged: false },
  BrowserWindow: { fromWebContents: () => null, getFocusedWindow: () => null },
  dialog: { showOpenDialog: (...a: unknown[]) => m.showOpenDialog(...a) },
  shell: { openPath: (...a: unknown[]) => m.openPath(...a) },
  clipboard: { writeText: vi.fn() },
}));
vi.mock('../webchatExtensionPath.ts', () => ({ resolveWebchatExtensionDir: () => '/bundled-ext' }));
vi.mock('../webchatExtensionCopy.ts', () => ({
  ensureStableExtensionDir: () => ({ dir: m.stableDir.value, copied: [], ok: true }),
}));
vi.mock('../webchatIngest.ts', () => ({
  createWebchatIngestServer: () => ({
    once: () => {},
    on: () => {},
    removeListener: () => {},
    listen: (port: number, _host: string, cb: () => void) => { m.listenPorts.push(port); cb(); },
  }),
  newWebchatIngestToken: () => 't'.repeat(24),
  writeWebchatRuntime: (...a: unknown[]) => m.writeRuntime(...a),
}));
vi.mock('../webchatAutoCollect.ts', () => ({
  createWebchatAutoCollector: () => ({
    state: () => ({ config: { enabled: false, intervalMinutes: 5 } }),
    stop: (...a: unknown[]) => m.autoStop(...a),
  }),
}));

import { IPC } from '../ipcChannels.ts';
import { classifiedPath } from '../../shared/dataLayout.ts';
import { resolveAuditDir, writeAuditSnapshot } from '../../core/memagent/webchatAuditStore.ts';
import { appendExportConflict, readExportConflicts } from '../../core/memagent/webchatRepair.ts';
import { registerWebchatIpc, getWebchatAuto, stopWebchatAuto, type WebchatIpcDeps } from '../ipc/webchatIpc.ts';
import type { TenantContext } from '../../types/home.ts';

type Handler = (e: unknown, ...args: unknown[]) => unknown;

const roots: string[] = [];
afterEach(() => {
  while (roots.length > 0) {
    const dir = roots.pop()!;
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
  stopWebchatAuto();
  m.showOpenDialog.mockReset();
  m.listenPorts.length = 0;
  m.autoStop.mockClear();
});

const CTX = {
  user_id: 'u1', team_id: 't1', enterprise_id: 'e1', role: 'admin', perspective: 'desktop', session_id: 'sid',
} as unknown as TenantContext;

function harness(opts: {
  pluginDir?: string | null; dirExists?: boolean;
  exportResult?: ReturnType<WebchatIpcDeps['vaultExport']['exportOnce']>;
  agentExportResult?: ReturnType<WebchatIpcDeps['vaultExport']['exportOnce']>;
} = {}, over: Partial<WebchatIpcDeps> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'mam-webchat-'));
  roots.push(root);
  const pluginDir = opts.pluginDir === undefined ? null : opts.pluginDir;
  let dir = join(root, 'chat-exports');
  if (opts.dirExists !== false) mkdirSync(dir, { recursive: true });
  const cfgFile = join(root, 'config', 'chat-exports.json');
  mkdirSync(join(root, 'config'), { recursive: true });
  const stableDir = join(root, 'stable-ext');
  mkdirSync(join(stableDir, 'shared'), { recursive: true });
  writeFileSync(join(stableDir, 'manifest.json'), '{}');
  m.stableDir.value = stableDir;

  const handlers = new Map<string, Handler>();
  const handleIpc = ((channel: string, fn: Handler) => { handlers.set(channel, fn); }) as unknown as WebchatIpcDeps['handleIpc'];
  const logs: Array<{ scope: string; action: string; data?: unknown }> = [];
  const actionLog = ((scope: string, action: string, data?: unknown) => {
    logs.push({ scope, action, data });
    return false;
  }) as unknown as WebchatIpcDeps['actionLog'];
  const backups = vi.fn(async () => join(root, 'bk'));
  const listMemories = vi.fn(async () => []);
  const setDir = vi.fn((d: string) => { dir = d; });
  const vaultState = {
    enabled: false, agentName: '',
    archiveDir: join(root, 'vault', '08_Material_素材', 'AI对话归档'),
    agentArchiveDir: join(root, 'vault', '08_Material_素材', 'Agent对话归档'),
  };
  const agentCollected: string[][] = [];
  const deps: WebchatIpcDeps = {
    handleIpc, actionLog, mlog: () => {},
    requireSessionContext: () => CTX,
    requireAdminContext: () => CTX,
    requireSession: () => ({ ok: true, ctx: CTX }),
    requireAdmin: () => ({ ok: true, ctx: CTX }),
    l0Fail: (e) => ({ ok: false, error: String(e) }) as never,
    storage: { listMemories } as never,
    vector: {} as never,
    backupBeforeKernelChange: backups,
    userData: root,
    getChatExportsDir: () => dir,
    setChatExportsDir: setDir,
    pluginChatExportsDir: pluginDir,
    chatExportsCfgFile: cfgFile,
    getDownloadSubdir: () => 'chat-exports',
    setDownloadSubdir: (v: string) => v,
    vaultExport: {
      getConfig: () => ({ ...vaultState }),
      setConfig: (p) => {
        const absOk = (v: string) => /^[A-Za-z]:[\\/]/.test(v) || v.startsWith('/');
        if (typeof p.archiveDir === 'string' && (!absOk(p.archiveDir) || p.archiveDir.includes('..'))) throw new Error('请填写完整的绝对路径');
        if (typeof p.agentArchiveDir === 'string' && (!absOk(p.agentArchiveDir) || p.agentArchiveDir.includes('..'))) throw new Error('请填写完整的绝对路径');
        vaultState.enabled = p.enabled === true;
        vaultState.agentName = p.agentName ?? '';
        if (p.archiveDir) vaultState.archiveDir = p.archiveDir;
        if (p.agentArchiveDir) vaultState.agentArchiveDir = p.agentArchiveDir;
        return { ...vaultState };
      },
      exportOnce: () => opts.exportResult ?? {
        ok: true, written: 0, skipped: 0, skippedExisting: 0, skippedDuplicate: 0, empty: 0, rejected: 0,
        redacted: { sessions: 0, secret: 0, path: 0, injection: 0 }, files: [], errors: [], dir: '',
      },
      exportCollected: () => ({
        ok: true, written: 0, skipped: 0, skippedExisting: 0, skippedDuplicate: 0, empty: 0, rejected: 0,
        redacted: { sessions: 0, secret: 0, path: 0, injection: 0 }, files: [], errors: [], dir: '',
      }),
      exportAgentCollected: (ids: string[]) => {
        agentCollected.push([...ids]);
        return {
          ok: true, written: 0, skipped: 0, skippedExisting: 0, skippedDuplicate: 0, empty: 0, rejected: 0,
          redacted: { sessions: 0, secret: 0, path: 0, injection: 0 }, files: [], errors: [], dir: '',
        };
      },
      exportAgentOnce: () => opts.agentExportResult ?? {
        ok: true, written: 0, skipped: 0, skippedExisting: 0, skippedDuplicate: 0, empty: 0, rejected: 0,
        redacted: { sessions: 0, secret: 0, path: 0, injection: 0 }, files: [], errors: [], dir: '',
      },
      getDir: () => vaultState.archiveDir,
      getAgentDir: () => vaultState.agentArchiveDir,
    },
    ...over,
  };
  registerWebchatIpc(deps);
  return { root, handlers, logs, backups, listMemories, setDir, getDir: () => dir, cfgFile, stableDir, vaultState, agentCollected };
}

describe('批次165：ipc/webchatIpc（网页导出域抽出）', () => {
  it('注册即起接收端（8206）并构造自动采集器；stopWebchatAuto 停采集器并清引用', () => {
    const h = harness();
    expect(m.listenPorts).toEqual([8206]);
    expect(getWebchatAuto()).not.toBeNull();
    expect(m.writeRuntime).toHaveBeenCalled();
    stopWebchatAuto();
    expect(m.autoStop).toHaveBeenCalledTimes(1);
    expect(getWebchatAuto()).toBeNull();
    expect(h.handlers.has(IPC.chatExportsGet)).toBe(true);
  });

  it('chatExportsGet：目录存在与插件落点一致 → aligned=true；目录缺失 → ok=false 带原因', () => {
    const root = mkdtempSync(join(tmpdir(), 'mam-webchat-same-'));
    roots.push(root);
    const dir = join(root, 'chat-exports');
    mkdirSync(dir, { recursive: true });
    const h2 = harness({ pluginDir: dir });
    h2.setDir(dir);
    const r = h2.handlers.get(IPC.chatExportsGet)!(null, 's') as Record<string, unknown>;
    expect(r).toMatchObject({ ok: true, pluginDir: dir, aligned: true });

    const missing = harness({ dirExists: false });
    const r2 = missing.handlers.get(IPC.chatExportsGet)!(null, 's') as Record<string, unknown>;
    expect(r2.ok).toBe(false);
    expect(String(r2.error)).toContain('采集路径不存在');
    expect(String(r2.error)).toContain('更换');
  });

  it('chatExportsFollow：无插件落点拒绝；有则写配置并切目录（setChatExportsDir）', async () => {
    const none = harness({ pluginDir: null });
    const r0 = none.handlers.get(IPC.chatExportsFollow)!(null, 's') as Record<string, unknown>;
    expect(r0).toMatchObject({ ok: false });
    expect(String(r0.error)).toContain('没探测到浏览器下载目录');

    const plugin = join(tmpdir(), 'mam-plugin-follow');
    const h = harness({ pluginDir: plugin });
    try {
      const r = h.handlers.get(IPC.chatExportsFollow)!(null, 's') as Record<string, unknown>;
      expect(r).toEqual({ ok: true, dir: plugin });
      expect(h.setDir).toHaveBeenCalledWith(plugin);
      expect(JSON.parse(readFileSync(h.cfgFile, 'utf8'))).toEqual({ dir: plugin });
      expect(existsSync(plugin)).toBe(true);
    } finally {
      try { rmSync(plugin, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  });

  it('chatExportsSet：无可用窗口时如实拒绝且不写配置、不切目录', async () => {
    const h = harness();
    const r = await h.handlers.get(IPC.chatExportsSet)!({ sender: {} }, 's') as Record<string, unknown>;
    expect(r).toMatchObject({ ok: false, error: '找不到可显示目录选择框的窗口' });
    expect(m.showOpenDialog).not.toHaveBeenCalled();
    expect(h.setDir).not.toHaveBeenCalled();
    expect(existsSync(h.cfgFile)).toBe(false);
  });

  it('webchatExportStatus：无记录 → 全零；有记录 → 返回今日计数与最近一次', () => {
    const h = harness();
    const r0 = h.handlers.get(IPC.webchatExportStatus)!(null, 's');
    expect(r0).toEqual({ ok: true, todayCount: 0, day: '', last: null, recent: [] });
    const f = classifiedPath(h.root, 'webchat-export-status.json');
    mkdirSync(join(h.root, 'config'), { recursive: true });
    writeFileSync(f, JSON.stringify({
      day: '2026-12-20', count: 3,
      recent: [{ at: 11, site: 'kimi', file: 'a.md', bytes: 9 }, { at: 10, site: 'deepseek', file: 'b.md', bytes: 8 }],
    }));
    const r1 = h.handlers.get(IPC.webchatExportStatus)!(null, 's') as Record<string, unknown>;
    expect(r1).toMatchObject({ ok: true, todayCount: 3, day: '2026-12-20' });
    expect((r1.last as Record<string, unknown>).site).toBe('kimi');
    expect((r1.recent as unknown[]).length).toBe(2);
  });

  it('chatExportsSites：按站点目录统计 .md 数量，非站点目录忽略', () => {
    const h = harness();
    mkdirSync(join(h.getDir(), 'deepseek'), { recursive: true });
    writeFileSync(join(h.getDir(), 'deepseek', 'a.md'), '#');
    writeFileSync(join(h.getDir(), 'deepseek', 'b.md'), '#');
    writeFileSync(join(h.getDir(), 'deepseek', 'c.txt'), 'x');
    mkdirSync(join(h.getDir(), '中文目录'), { recursive: true });
    writeFileSync(join(h.getDir(), '中文目录', 'a.md'), '#');
    const r = h.handlers.get(IPC.chatExportsSites)!(null, 's') as Record<string, unknown>;
    expect(r).toMatchObject({ ok: true, sites: [{ site: 'deepseek', count: 2 }], total: 2 });
  });

  it('webchatPurgePreview：会话门禁拒绝；允许时按 webchat-export 前缀挑候选', async () => {
    const hDeny = harness({}, { requireSession: () => ({ ok: false, error: '未登录' }) });
    expect(await hDeny.handlers.get(IPC.webchatPurgePreview)!(null, undefined, 's')).toEqual({ ok: false, error: '未登录' });
    const h = harness();
    h.listMemories.mockResolvedValueOnce([
      { mem_id: 'm1', created_by_agent: 'collector:webchat-export:deepseek', layer: 1, deleted: false } as never,
      { mem_id: 'm2', created_by_agent: 'collector:claude', layer: 1, deleted: false } as never,
    ]);
    const r = await h.handlers.get(IPC.webchatPurgePreview)!(null, undefined, 's') as Record<string, unknown>;
    expect(r.ok).toBe(true);
    expect(r.preview).toMatchObject({ total: 1, by_site: { deepseek: 1 } });
  });

  it('webchatPurgeRun：口令不对直接拒绝且不备份；备份失败如实报错不清理', async () => {
    const h = harness();
    const r0 = await h.handlers.get(IPC.webchatPurgeRun)!(null, 'nope', undefined, 's') as Record<string, unknown>;
    expect(r0).toMatchObject({ ok: false });
    expect(String(r0.error)).toContain('PURGE');
    expect(h.backups).not.toHaveBeenCalled();

    h.backups.mockRejectedValueOnce(new Error('磁盘满'));
    const r1 = await h.handlers.get(IPC.webchatPurgeRun)!(null, 'purge', undefined, 's') as Record<string, unknown>;
    expect(r1).toMatchObject({ ok: false });
    expect(String(r1.error)).toContain('清理前备份失败：磁盘满');
    expect(h.backups).toHaveBeenCalledWith('webchat-purge', 'webchat:purge-backup');
  });

  it('webchatExtGet / OpenBrowser：目录存在才 ok；未知浏览器类型直接拒绝', async () => {
    const h = harness();
    expect(h.handlers.get(IPC.webchatExtGet)!(null, 's')).toEqual({ ok: true, path: h.stableDir });
    const bad = await h.handlers.get(IPC.webchatExtOpenBrowser)!(null, 'chrome', 's') as Record<string, unknown>;
    expect(bad).toEqual({ ok: false, error: '未知的浏览器类型' });
  });

  it('vaultExport:get/set/run + chatExportsDownloadSubdirSet：人话回执与目录穿越拒绝；⑤ 区全部走成员权限', async () => {
    // ⑤ 区（导出到知识库）所有 IPC 必须是成员权限：管理员校验一旦调用就抛错，仍应正常工作
    const h = harness({}, {
      requireAdminContext: () => { throw new Error('E_AUTH_FORBIDDEN: 不应要求管理员'); },
    });
    const g = h.handlers.get(IPC.vaultExportGet)!(null, 's') as Record<string, unknown>;
    expect(g).toMatchObject({ ok: true, config: { enabled: false } });

    const customWeb = join(h.root, 'vault', '我的归档', '对话');
    const s = h.handlers.get(IPC.vaultExportSet)!(null, { enabled: true, agentName: 'DeepSeek', archiveDir: customWeb }, 's') as Record<string, unknown>;
    expect(s).toMatchObject({ ok: true, config: { enabled: true, agentName: 'DeepSeek', archiveDir: customWeb } });
    const bad = h.handlers.get(IPC.vaultExportSet)!(null, { archiveDir: '../outside' }, 's') as Record<string, unknown>;
    expect(bad.ok).toBe(false);
    expect(String(bad.error)).toContain('绝对路径');
    const r = await h.handlers.get(IPC.vaultExportRun)!(null, 'all', 's') as Record<string, unknown>;
    expect(r).toMatchObject({ ok: true, written: 0, skipped: 0, rejected: 0 });
    const picked = await h.handlers.get(IPC.vaultExportPickDir)!({ sender: {} }, 's') as Record<string, unknown>;
    expect(picked.ok).toBe(false); // 无窗口时不崩，说明已跳过管理员校验进入业务分支
    const opened = await h.handlers.get(IPC.vaultExportOpen)!(null, 's') as Record<string, unknown>;
    expect(opened.ok).toBe(false);

    const h2 = harness();
    const badSub = h2.handlers.get(IPC.chatExportsDownloadSubdirSet)!(null, '../../evil', 's') as Record<string, unknown>;
    expect(badSub.ok).toBe(false);
    const okSub = h2.handlers.get(IPC.chatExportsDownloadSubdirSet)!(null, 'my-exports', 's') as Record<string, unknown>;
    expect(okSub).toEqual({ ok: true, downloadSubdir: 'my-exports' });
  });

  it('vaultExport:run 原样返回全部拒收原因（不截断），并透传脱敏统计（100% 导出）', async () => {
    const errors = Array.from({ length: 12 }, () => '含用户绝对路径，已整篇拒收');
    const h = harness({
      exportResult: {
        ok: true, written: 844, skipped: 2753, skippedExisting: 0, skippedDuplicate: 2753, empty: 0, rejected: 0,
        redacted: { sessions: 197, secret: 8, path: 187, injection: 2 },
        files: [], errors, dir: '',
      },
    });
    const r = await h.handlers.get(IPC.vaultExportRun)!(null, 'all', 's') as Record<string, unknown>;
    expect(r).toMatchObject({ ok: true, written: 844, skipped: 2753, rejected: 0 });
    expect(r.redacted).toEqual({ sessions: 197, secret: 8, path: 187, injection: 2 });
    expect((r.errors as string[]).length).toBe(12);
    expect((r.errors as string[]).every((x) => x === '含用户绝对路径，已整篇拒收')).toBe(true);
    expect(r.skippedExisting).toBe(0);
    expect(r.skippedDuplicate).toBe(2753);
  });

  it('agentArchive:get/run/open：成员权限可用，透传跳过拆分/脱敏统计与目录计数', async () => {
    const h = harness({
      agentExportResult: {
        ok: true, written: 2, skipped: 1, skippedExisting: 0, skippedDuplicate: 1, empty: 0, rejected: 0,
        redacted: { sessions: 1, secret: 1, path: 0, injection: 0 }, files: [], errors: [], dir: '',
      },
    }, {
      requireAdminContext: () => { throw new Error('E_AUTH_FORBIDDEN: 不应要求管理员'); },
    });
    const g = h.handlers.get(IPC.agentArchiveGet)!(null, 's') as Record<string, unknown>;
    expect(g).toMatchObject({ ok: true, dir: join(h.root, 'vault', '08_Material_素材', 'Agent对话归档') });
    const r = await h.handlers.get(IPC.agentArchiveRun)!(null, 'all', 's') as Record<string, unknown>;
    expect(r).toMatchObject({ ok: true, written: 2, skipped: 1, skippedExisting: 0, skippedDuplicate: 1, empty: 0, rejected: 0 });
    expect(r.redacted).toEqual({ sessions: 1, secret: 1, path: 0, injection: 0 });
    const o = await h.handlers.get(IPC.agentArchiveOpen)!(null, 's') as Record<string, unknown>;
    expect(o.ok).toBe(false);
    expect(String(o.error)).toContain('Agent 归档目录不存在');
  });

  it('agentArchive:set：成员权限可改绝对导出路径与自动导出开关，相对路径拒绝；agentArchive:get 回读 archiveDir/autoEnabled', async () => {
    const h = harness({}, {
      requireAdminContext: () => { throw new Error('E_AUTH_FORBIDDEN: 不应要求管理员'); },
    });
    const customAgent = join(h.root, 'vault', '我的归档', 'Agent对话');
    const g0 = h.handlers.get(IPC.agentArchiveGet)!(null, 's') as Record<string, unknown>;
    expect(g0).toMatchObject({ ok: true, archiveDir: join(h.root, 'vault', '08_Material_素材', 'Agent对话归档'), autoEnabled: false });

    const saved = h.handlers.get(IPC.agentArchiveSet)!(null, { agentArchiveDir: customAgent, enabled: true }, 's') as Record<string, unknown>;
    expect(saved).toMatchObject({
      ok: true, archiveDir: customAgent, dir: customAgent,
      config: { enabled: true, agentArchiveDir: customAgent },
    });
    expect(h.vaultState.agentArchiveDir).toBe(customAgent);

    const g1 = h.handlers.get(IPC.agentArchiveGet)!(null, 's') as Record<string, unknown>;
    expect(g1).toMatchObject({ ok: true, archiveDir: customAgent, autoEnabled: true, dir: customAgent });

    const bad = h.handlers.get(IPC.agentArchiveSet)!(null, { agentArchiveDir: '../outside' }, 's') as Record<string, unknown>;
    expect(bad.ok).toBe(false);
    expect(String(bad.error)).toContain('绝对路径');
    expect(h.vaultState.agentArchiveDir).toBe(customAgent);

    const picked = await h.handlers.get(IPC.agentArchivePickDir)!({ sender: {} }, 's') as Record<string, unknown>;
    expect(picked.ok).toBe(false); // 无窗口时不崩，且走成员权限

    const badPatch = h.handlers.get(IPC.agentArchiveSet)!(null, null, 's') as Record<string, unknown>;
    expect(badPatch.ok).toBe(false);
  });

  it('webchatAudit:run + webchatRepair:op：真实信号、冲突人工裁决、重导保留原始时间（均成员权限）', async () => {
    const h = harness({}, {
      requireAdminContext: () => { throw new Error('E_AUTH_FORBIDDEN: 不应要求管理员'); },
    });
    const auditDir = resolveAuditDir(h.root);
    const url = 'https://chat.deepseek.com/a/chat/s/abc';
    const originalAt = Date.parse('2026-12-26T09:00:00+08:00');
    writeAuditSnapshot(auditDir, {
      site: 'deepseek', title: '有原始时间', url, exportedAt: originalAt,
      source: [{ role: 'user', text: '你好' }],
      exportedMarkdown: '# 网页对话导出\n\n- 导出时间：2026-12-26T09:00:00.000+08:00\n\n## 用户\n\n你好\n',
    });
    writeAuditSnapshot(auditDir, {
      site: 'deepseek', title: '缺时间', url: 'https://chat.deepseek.com/a/chat/s/def', exportedAt: 0,
      source: [{ role: 'user', text: '早' }], exportedMarkdown: '## 用户\n\n早\n',
    });
    const audit = h.handlers.get(IPC.webchatAuditRun)!(null, 's') as Record<string, unknown>;
    expect(audit.signals).toMatchObject({ snapshots: 2, missingTime: 1, roleMismatch: 0, pendingConflicts: 0 });
    expect((audit.advice as Array<{ kind: string }>).map((a) => a.kind)).toEqual(['missing_time']);

    const status = h.handlers.get(IPC.webchatRepairOp)!(null, 'status', {}, 's') as Record<string, unknown>;
    expect(status.signals).toMatchObject({ missingTime: 1 });

    m.writeRuntime.mockClear();
    const reexport = h.handlers.get(IPC.webchatRepairOp)!(null, 'reexport', {}, 's') as Record<string, unknown>;
    expect(reexport).toMatchObject({ ok: true, preservedTimes: 1 });
    const runtimeArg = m.writeRuntime.mock.calls[m.writeRuntime.mock.calls.length - 1][0] as {
      reexportRequest?: { id: string; preserveAt: Record<string, number> };
    };
    expect(runtimeArg.reexportRequest?.preserveAt[url]).toBe(originalAt);

    const existing = join(h.root, 'chat-exports', 'deepseek', 'conv-1.md');
    const incoming = join(h.root, 'conflicts', 'deepseek', 'conv-1-1.md');
    mkdirSync(join(h.root, 'chat-exports', 'deepseek'), { recursive: true });
    mkdirSync(join(h.root, 'conflicts', 'deepseek'), { recursive: true });
    writeFileSync(existing, '旧正文');
    writeFileSync(incoming, '新正文');
    appendExportConflict(h.root, {
      id: 'conf-1', site: 'deepseek', conversationId: 'conv-1',
      existingPath: existing, incomingPath: incoming,
      existingHash: 'a', incomingHash: 'b', at: Date.now(), status: 'pending',
    });
    const badResolve = h.handlers.get(IPC.webchatRepairOp)!(null, 'resolve', { id: 'conf-1', decision: 'merge' }, 's') as Record<string, unknown>;
    expect(badResolve.ok).toBe(false);
    expect(readFileSync(existing, 'utf8')).toBe('旧正文');

    const resolved = h.handlers.get(IPC.webchatRepairOp)!(null, 'resolve', { id: 'conf-1', decision: 'use_incoming' }, 's') as Record<string, unknown>;
    expect(resolved.ok).toBe(true);
    expect(readFileSync(existing, 'utf8')).toBe('新正文');
    expect(readExportConflicts(h.root).find((c) => c.id === 'conf-1')?.status).toBe('use_incoming');
  });
});
