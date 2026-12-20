// 批次165（QUAL-07 第六批）：从 main.ts 抽出的 agentBridge.ts（MCP 8202/8204 + Webhook 8203 装配）行为契约。
// 内核 server 与入口全部 mock：验证装配参数、门禁 getter、幂等/过滤回执与监听口径原样保留。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  runMcpServer: vi.fn((_d?: Record<string, unknown>) => ({ ready: Promise.resolve(38202), stop: vi.fn() })),
  runMcpHttpServer: vi.fn((_d?: Record<string, unknown>) => ({ ready: Promise.resolve(38204), stop: vi.fn() })),
  createWebhook: vi.fn((_d?: Record<string, unknown>) => ({ handle: vi.fn() })),
  createWebhookHttpServer: vi.fn((_d?: Record<string, unknown>) => ({
    listen: vi.fn((_p: number, _h: string, cb?: () => void) => cb?.()),
    on: vi.fn(),
    close: vi.fn(),
  })),
  coreWrite: vi.fn(),
  HashIndex: vi.fn(),
}));

vi.mock('../../core/memagent/mcp.ts', () => ({ runMcpServer: (...a: unknown[]) => m.runMcpServer(...(a as [Record<string, unknown>])) }));
vi.mock('../../core/memagent/mcpHttp.ts', () => ({ runMcpHttpServer: (...a: unknown[]) => m.runMcpHttpServer(...(a as [Record<string, unknown>])) }));
vi.mock('../../core/memagent/webhook.ts', () => ({
  createWebhook: (...a: unknown[]) => m.createWebhook(...(a as [Record<string, unknown>])),
  HashIndex: class { constructor(...a: unknown[]) { m.HashIndex(...a); } },
}));
vi.mock('../webhookServer.ts', () => ({
  createWebhookHttpServer: (...a: unknown[]) => m.createWebhookHttpServer(...(a as [Record<string, unknown>])),
}));
vi.mock('../../core/memagent/memories.ts', () => ({ coreWrite: (...a: unknown[]) => m.coreWrite(...a) }));

import { startAgentBridges, type AgentBridgeDeps } from '../agentBridge.ts';
import { classifiedPath } from '../../shared/dataLayout.ts';
import { HOOK_STATUS_FILE } from '../../core/memagent/recallHook.ts';

const TRIPLE = { user_id: 'kernel', team_id: 't1', enterprise_id: 'e1' };

function deps(over: Partial<AgentBridgeDeps> = {}): AgentBridgeDeps {
  return {
    storage: {} as never,
    l0Vault: {} as never,
    l0BackupStore: {} as never,
    hybrid: undefined,
    tokenStore: {} as never,
    memberStore: {} as never,
    account: { user_id: 'u1', team_id: 't1', enterprise_id: 'e1', scope_project_ids: ['*'], is_admin: true },
    pending: {} as never,
    mcpToken: 'tok-123',
    getPersonalStore: () => ({ personal: true }) as never,
    getSessionStore: () => ({ session: true }) as never,
    getLlmGateway: () => null,
    getRecallHard: () => ({ cStrict: () => false }) as never,
    getTenantTriple: () => TRIPLE,
    reflectNotify: vi.fn(async () => true) as never,
    gateRuntime: () => ({ gateJudge: { model: 'm' } as never, gateConfig: { mode: 'off' } }),
    actionLog: (() => false) as never,
    mlog: vi.fn(),
    userData: 'C:/data-root',
    trustedOrigins: new Set(['http://127.0.0.1:1']),
    ports: { mcp: 38202, mcpHttp: 38204, webhook: 38203 },
    ...over,
  };
}

const envBackup = process.env.MAM_ROUND_SCOPED_GATE;

beforeEach(() => {
  m.runMcpServer.mockClear();
  m.runMcpHttpServer.mockClear();
  m.createWebhook.mockClear();
  m.createWebhookHttpServer.mockClear();
  m.coreWrite.mockReset();
  m.HashIndex.mockClear();
  delete process.env.MAM_ROUND_SCOPED_GATE;
});
afterEach(() => {
  if (envBackup === undefined) delete process.env.MAM_ROUND_SCOPED_GATE;
  else process.env.MAM_ROUND_SCOPED_GATE = envBackup;
});

describe('批次165：agentBridge（MCP/Webhook 装配抽出）', () => {
  it('MCP 两端口装配：端口/令牌/运行期 getter（personal/session/hookStatus/gateRuntime）逐项透传', () => {
    const d = deps();
    const out = startAgentBridges(d);
    expect(out.mcp).toBeTruthy();
    expect(out.mcpHttp).toBeTruthy();
    expect(out.webhookSrv).toBeTruthy();

    const mcpArg = m.runMcpServer.mock.calls[0][0] as Record<string, unknown>;
    expect(mcpArg).toMatchObject({
      port: 38202, token: 'tok-123', pending: d.pending, shareRoot: 'C:/data-root',
      personal: { personal: true }, sessionStore: { session: true },
      hookStatusFile: classifiedPath('C:/data-root', HOOK_STATUS_FILE),
    });
    expect(mcpArg.gateJudge).toEqual({ model: 'm' });
    expect(typeof mcpArg.reflectNotify).toBe('function');

    const httpArg = m.runMcpHttpServer.mock.calls[0][0] as Record<string, unknown>;
    expect(httpArg).toMatchObject({
      port: 38204, token: 'tok-123', dataRoot: 'C:/data-root',
      roundScopedRecall: true,
      personal: { personal: true }, sessionStore: { session: true },
      lifecycleOutboxFile: expect.stringContaining('lifecycle-outbox.jsonl'),
      lifecycleApprovalKeyFile: expect.stringContaining('lifecycle-approval.key'),
    });
    // 严格首步召回门禁读 recallHard.cStrict（运行时 getter，切换即时生效）
    expect(typeof httpArg.strictRecallGate).toBe('function');
    expect((httpArg.strictRecallGate as () => boolean)()).toBe(false);
    expect(typeof httpArg.onLifecycleReconcile).toBe('function');
    expect(typeof httpArg.onViewDetail).toBe('function');
  });

  it('recallHard 未装配时 strictRecallGate 回落环境变量（缺省开，MAM_STRICT_RECALL_GATE=0 才关）', () => {
    const d = deps({ getRecallHard: () => null });
    startAgentBridges(d);
    const arg = m.runMcpHttpServer.mock.calls[0][0] as { strictRecallGate: () => boolean };
    expect(arg.strictRecallGate()).toBe(true);
  });

  it('roundScopedRecall 默认 true，MAM_ROUND_SCOPED_GATE=0 时退回会话级', () => {
    process.env.MAM_ROUND_SCOPED_GATE = '0';
    startAgentBridges(deps());
    expect((m.runMcpHttpServer.mock.calls[0][0] as Record<string, unknown>).roundScopedRecall).toBe(false);
  });

  it('Webhook 装配：机器租户账号、幂等索引落盘路径、监听 8203 与 trustedOrigins', () => {
    const d = deps();
    startAgentBridges(d);
    const whArg = m.createWebhook.mock.calls[0][0] as Record<string, unknown>;
    expect(whArg.account).toEqual({ user_id: 'kernel', scope_project_ids: ['*'], is_admin: true });
    expect(typeof whArg.refinePipeline).toBe('function');
    expect(m.HashIndex).toHaveBeenCalledWith(expect.objectContaining({ maxEntries: 2000 }));
    const srvArg = m.createWebhookHttpServer.mock.calls[0][0] as Record<string, unknown>;
    expect(srvArg.token).toBe('tok-123');
    expect(srvArg.trustedOrigins).toBe(d.trustedOrigins);
    const srv = m.createWebhookHttpServer.mock.results[0].value as { listen: ReturnType<typeof vi.fn>; on: ReturnType<typeof vi.fn> };
    expect(srv.listen).toHaveBeenCalledWith(38203, '127.0.0.1', expect.any(Function));
    expect(srv.on).toHaveBeenCalledWith('error', expect.any(Function));
  });

  it('webhook refinePipeline：filtered → dedup=error 且 ok=false 带门禁原因；duplicate/grafted/new 原样映射', async () => {
    startAgentBridges(deps());
    const pipeline = (m.createWebhook.mock.calls[0][0] as { refinePipeline: (i: Record<string, unknown>) => Promise<Record<string, unknown>> }).refinePipeline;

    m.coreWrite.mockResolvedValueOnce({ dedup: { action: 'filtered' }, spec_violations: ['太短', '敏感'], refined_by: 'rule', mem_id: 'm1' });
    const r1 = await pipeline({ content: 'c', category: 'fact', project_id: 'P1', source_agent: 'a' });
    expect(r1).toMatchObject({ ok: false, dedup: 'error', mem_id: 'm1', refined_by: 'rule' });
    expect(String(r1.error)).toContain('L0→L1 质量门拦截：太短；敏感');
    expect(r1.ts).toEqual(expect.any(String));

    for (const [action, expectDedup] of [['duplicated', 'duplicate'], ['grafted', 'grafted'], ['created', 'new']] as const) {
      m.coreWrite.mockResolvedValueOnce({ dedup: { action }, mem_id: 'm2', layers: { content_l2: 'L2' }, refined_by: 'llm' });
      const r = await pipeline({ content: 'c', category: 'fact', project_id: 'P1', source_agent: 'a' });
      expect(r).toMatchObject({ ok: true, dedup: expectDedup, mem_id: 'm2', l2_preview: 'L2', refined_by: 'llm' });
    }
    const writeArg = m.coreWrite.mock.calls[0][1] as Record<string, unknown>;
    expect(writeArg.account).toEqual(TRIPLE);
  });
});
