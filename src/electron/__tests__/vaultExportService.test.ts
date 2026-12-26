import { describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createVaultExportService, siteFromAgent } from '../vaultExportService.ts';
import { sanitizeL1 } from '../../core/memagent/layerRules.ts';
import type { SessionStore } from '../../core/memagent/sessionStore.ts';

const NOW = Date.parse('2026-12-25T12:00:00.000Z');

function fakeSessionStore(rows: Array<{
  session_id: string; source_agent: string; title: string; source_locator?: string;
  turns: Array<{ role: 'user' | 'assistant'; content: string }>;
}>): SessionStore {
  const sessions = rows.map((r, i) => ({
    session_id: r.session_id,
    source_agent: r.source_agent,
    title: r.title,
    source_locator: r.source_locator ?? '',
    created_at: NOW + i,
  }));
  return {
    listSessions: (filter: { offset?: number; limit?: number } = {}) => {
      const items = sessions.slice(filter.offset ?? 0, (filter.offset ?? 0) + (filter.limit ?? 200));
      return { items, total: sessions.length, limit: 200, offset: filter.offset ?? 0, hasMore: (filter.offset ?? 0) + items.length < sessions.length };
    },
    getSession: (sessionId: string) => {
      const s = sessions.find((x) => x.session_id === sessionId);
      const r = rows.find((x) => x.session_id === sessionId);
      if (!s || !r) return null;
      return {
        session: s,
        turns: r.turns.map((t, seq) => ({ role: t.role, content: t.content, seq })),
        total_turns: r.turns.length,
      };
    },
  } as unknown as SessionStore;
}

describe('vaultExportService', () => {
  it('站点提取只认 webchat-export 前缀', () => {
    expect(siteFromAgent('webchat-export:kimi')).toBe('kimi');
    expect(siteFromAgent('webchat-export')).toBe('');
    expect(siteFromAgent('workbuddy')).toBe('');
  });

  it('只导出网页对话会话；自动导出默认关、开启后自动落盘并幂等', () => {
    const root = mkdtempSync(join(tmpdir(), 'vault-svc-'));
    const webDir = join(root, 'vault', 'web');
    const agentDir = join(root, 'vault', 'agent');
    mkdirSync(webDir, { recursive: true });
    mkdirSync(agentDir, { recursive: true });
    const store = fakeSessionStore([
      {
        session_id: 'ses_WEBCHAT_0000000000000001',
        source_agent: 'webchat-export:deepseek',
        title: '网页会话',
        turns: [
          { role: 'user', content: sanitizeL1('邮箱 test@example.com 与 API_KEY=sk-abcdefgh1234567890') },
          { role: 'assistant', content: sanitizeL1('已经脱敏，链接 https://example.com/a') },
        ],
      },
      {
        session_id: 'ses_LOCAL_00000000000000002',
        source_agent: 'workbuddy',
        title: '本地 Agent 会话',
        turns: [{ role: 'user', content: '不该进 Vault' }],
      },
    ]);
    const logs: Array<{ scope: string; action: string; data?: unknown }> = [];
    const svc = createVaultExportService({
      userData: root,
      sessionStore: store,
      actionLog: ((scope: string, action: string, data?: unknown) => {
        logs.push({ scope, action, data });
        return false;
      }) as never,
      mlog: () => {},
    });
    expect(svc.getConfig().enabled).toBe(false);
    expect(svc.exportCollected(['ses_WEBCHAT_0000000000000001']).written).toBe(0);

    svc.setConfig({ enabled: true, archiveDir: webDir, agentArchiveDir: agentDir });
    const r = svc.exportCollected(['ses_WEBCHAT_0000000000000001']);
    expect(r.written).toBe(1);
    expect(readdirSync(svc.getDir())).toHaveLength(1);
    expect(readdirSync(svc.getDir())[0]).toContain('DeepSeek');
    const again = svc.exportCollected(['ses_WEBCHAT_0000000000000001']);
    expect(again.written).toBe(0);
    expect(again.skipped).toBe(1);

    const all = svc.exportOnce();
    expect(all.written).toBe(0);
    expect(all.skipped).toBe(1);
    expect(logs.some((l) => l.action === 'vault-export:auto')).toBe(true);
    rmSync(root, { recursive: true, force: true });
  });

  it('开关关闭时：手动导出仍可落盘，自动导出零写入（两条路径互相独立）', () => {
    const root = mkdtempSync(join(tmpdir(), 'vault-svc-'));
    const webDir = join(root, 'vault', 'web');
    mkdirSync(webDir, { recursive: true });
    const store = fakeSessionStore([
      {
        session_id: 'ses_WEBCHAT_0000000000000001',
        source_agent: 'webchat-export:kimi',
        title: '手动导出会话',
        turns: [{ role: 'user', content: sanitizeL1('普通对话正文') }],
      },
    ]);
    const svc = createVaultExportService({
      userData: root,
      sessionStore: store,
      actionLog: (() => false) as never,
      mlog: () => {},
    });
    svc.setConfig({ enabled: false, archiveDir: webDir });
    // 自动路径：关着就零写入、连归档目录都不建
    expect(svc.exportCollected(['ses_WEBCHAT_0000000000000001']).written).toBe(0);
    // 手动按钮：不受开关约束
    const manual = svc.exportOnce();
    expect(manual.written).toBe(1);
    expect(readdirSync(svc.getDir())).toHaveLength(1);
    rmSync(root, { recursive: true, force: true });
  });

  it('导出目录是独立绝对路径，可在配置里改：改后落到自定义目录；相对路径拒绝', () => {
    const root = mkdtempSync(join(tmpdir(), 'vault-svc-'));
    const defDir = join(root, 'vault', '08_Material_素材', 'AI对话归档');
    const customDir = join(root, '我的归档', '对话');
    mkdirSync(defDir, { recursive: true });
    mkdirSync(customDir, { recursive: true });
    const store = fakeSessionStore([
      {
        session_id: 'ses_WEBCHAT_0000000000000001',
        source_agent: 'webchat-export:deepseek',
        title: '自定义目录会话',
        turns: [{ role: 'user', content: sanitizeL1('普通对话正文') }],
      },
    ]);
    const svc = createVaultExportService({
      userData: root,
      sessionStore: store,
      actionLog: (() => false) as never,
      mlog: () => {},
    });
    svc.setConfig({ enabled: true, archiveDir: defDir });
    expect(svc.getDir()).toBe(defDir);
    svc.setConfig({ archiveDir: customDir });
    expect(svc.getDir()).toBe(customDir);
    const r = svc.exportOnce();
    expect(r.written).toBe(1);
    expect(readdirSync(customDir)).toHaveLength(1);
    expect(() => svc.setConfig({ archiveDir: '../outside' })).toThrow();
    rmSync(root, { recursive: true, force: true });
  });

  it('Agent 对话导出：只导非网页来源，落到 08_Material_素材/Agent对话归档，走同一套脱敏门与幂等', () => {
    const root = mkdtempSync(join(tmpdir(), 'vault-svc-'));
    const webDir = join(root, 'vault', 'web');
    const agentDir = join(root, 'vault', 'agent');
    mkdirSync(webDir, { recursive: true });
    mkdirSync(agentDir, { recursive: true });
    const store = fakeSessionStore([
      {
        session_id: 'ses_WEBCHAT_0000000000000001',
        source_agent: 'webchat-export:deepseek',
        title: '网页会话',
        turns: [{ role: 'user', content: '不该进 Agent 归档' }],
      },
      {
        session_id: 'ses_AGENT_000000000000001',
        source_agent: 'workbuddy',
        title: 'Agent 会话一',
        turns: [{ role: 'user', content: 'key 是 sk-abcdefghijklmnopqrstu，帮我看下' }],
      },
      {
        session_id: 'ses_AGENT_000000000000002',
        source_agent: 'claude-code',
        title: 'Agent 会话二（同正文副本）',
        turns: [{ role: 'user', content: 'key 是 sk-abcdefghijklmnopqrstu，帮我看下' }],
      },
      {
        session_id: 'ses_AGENT_000000000000003',
        source_agent: 'qoder-cn',
        title: 'Agent 会话三',
        turns: [{ role: 'user', content: '另一段独立正文' }],
      },
    ]);
    const logs: Array<{ action: string; data?: unknown }> = [];
    const svc = createVaultExportService({
      userData: root,
      sessionStore: store,
      actionLog: ((_s: string, action: string, data?: unknown) => { logs.push({ action, data }); return false; }) as never,
      mlog: () => {},
    });
    svc.setConfig({ enabled: true, archiveDir: webDir, agentArchiveDir: agentDir });
    expect(svc.getAgentDir()).toBe(agentDir);

    const r = svc.exportAgentOnce();
    expect(r.written).toBe(2);
    expect(r.skipped).toBe(1);
    expect(r.skippedDuplicate).toBe(1);
    expect(r.skippedExisting).toBe(0);
    expect(r.empty).toBe(0);
    expect(r.rejected).toBe(0);
    expect(r.redacted).toEqual({ sessions: 1, secret: 1, path: 0, injection: 0 });
    const files = readdirSync(svc.getAgentDir());
    expect(files).toHaveLength(2);
    expect(files.join('|')).toContain('workbuddy');
    expect(files.join('|')).toContain('qoder-cn');
    expect(files.join('|')).not.toContain('DeepSeek');
    const all = files.map((f) => readFileSync(join(svc.getAgentDir(), f), 'utf8')).join('\n');
    expect(all).not.toContain('sk-abcdefghijklmnopqrstu');
    expect(all).not.toContain('不该进 Agent 归档');
    // 网页归档目录未被 Agent 导出写入
    expect(readdirSync(svc.getDir())).toHaveLength(0);

    const again = svc.exportAgentOnce();
    expect(again.written).toBe(0);
    expect(again.skipped).toBe(3);
    expect(again.skippedExisting).toBe(3);
    expect(again.skippedDuplicate).toBe(0);
    expect(logs.some((l) => l.action === 'vault-export:manual')).toBe(true);
    rmSync(root, { recursive: true, force: true });
  });

  it('采集自动导出：各自采集器按会话来源分派（网页→AI对话归档、Agent→Agent对话归档），开关关闭零写入', () => {
    const root = mkdtempSync(join(tmpdir(), 'vault-svc-'));
    const webDir = join(root, 'vault', 'web');
    const agentDir = join(root, 'vault', 'agent');
    mkdirSync(webDir, { recursive: true });
    mkdirSync(agentDir, { recursive: true });
    const store = fakeSessionStore([
      {
        session_id: 'ses_WEBCHAT_0000000000000001',
        source_agent: 'webchat-export:deepseek',
        title: '网页会话',
        turns: [{ role: 'user', content: '网页对话正文' }],
      },
      {
        session_id: 'ses_AGENT_000000000000001',
        source_agent: 'trae-code-cn',
        title: 'Agent 会话',
        turns: [{ role: 'user', content: 'Agent 对话正文' }],
      },
    ]);
    const logs: Array<{ action: string; data?: unknown }> = [];
    const svc = createVaultExportService({
      userData: root,
      sessionStore: store,
      actionLog: ((_s: string, action: string, data?: unknown) => { logs.push({ action, data }); return false; }) as never,
      mlog: () => {},
    });
    // 默认关：两类自动导出都零写入（目录保持为空）
    svc.setConfig({ enabled: false, archiveDir: webDir, agentArchiveDir: agentDir });
    expect(svc.exportCollected(['ses_WEBCHAT_0000000000000001', 'ses_AGENT_000000000000001']).written).toBe(0);
    expect(svc.exportAgentCollected(['ses_WEBCHAT_0000000000000001', 'ses_AGENT_000000000000001']).written).toBe(0);
    expect(readdirSync(svc.getDir())).toHaveLength(0);
    expect(readdirSync(svc.getAgentDir())).toHaveLength(0);

    svc.setConfig({ enabled: true, archiveDir: webDir, agentArchiveDir: agentDir });
    // 同一次采集回调把全部 id 传给两条链路：各按来源只导自己那类
    const web = svc.exportCollected(['ses_WEBCHAT_0000000000000001', 'ses_AGENT_000000000000001']);
    expect(web.written).toBe(1);
    expect(readdirSync(svc.getDir())).toHaveLength(1);
    expect(readdirSync(svc.getAgentDir())).toHaveLength(0);

    const agent = svc.exportAgentCollected(['ses_WEBCHAT_0000000000000001', 'ses_AGENT_000000000000001']);
    expect(agent.written).toBe(1);
    expect(agent.dir).toBe(agentDir);
    expect(readdirSync(svc.getAgentDir())).toHaveLength(1);
    expect(readdirSync(svc.getAgentDir())[0]).toContain('trae-code-cn');
    // 网页目录未被 Agent 会话污染
    expect(readdirSync(svc.getDir())).toHaveLength(1);

    // 幂等：同 id 再触发自动导出不重复写
    const again = svc.exportAgentCollected(['ses_AGENT_000000000000001']);
    expect(again.written).toBe(0);
    expect(again.skippedExisting).toBe(1);

    // 自定义 Agent 导出路径（独立绝对路径）：改后落到用户指定目录；相对路径拒绝
    const customAgent = join(root, '我的归档', 'Agent对话');
    mkdirSync(customAgent, { recursive: true });
    svc.setConfig({ agentArchiveDir: customAgent });
    expect(svc.getAgentDir()).toBe(customAgent);
    expect(() => svc.setConfig({ agentArchiveDir: '../outside' })).toThrow();
    expect(logs.some((l) => l.action === 'vault-export:auto' && (l.data as { kind?: string })?.kind === 'agent')).toBe(true);
    rmSync(root, { recursive: true, force: true });
  });
});
