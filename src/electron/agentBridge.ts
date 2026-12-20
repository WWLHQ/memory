// ── Agent 入口装配：MCP（8202/8204）+ Webhook（8203）（批次165 QUAL-07 第六批从 main.ts 抽出）──
// 口径未变：三端口共用 mcp-token；HTTP MCP 走 streamable-http + /recall/<id> 明细页；
// webhook 经 coreWrite 走三池门禁与质量门（filtered 记 error 不伪装 duplicate）。
// 运行期变量（sessionStore / personalStoreRef / llmGateway / recallHard / tenantTriple）走 deps getter。
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { HOOK_STATUS_FILE } from '../core/memagent/recallHook.ts';
import { runMcpServer } from '../core/memagent/mcp.ts';
import { runMcpHttpServer } from '../core/memagent/mcpHttp.ts';
import { createWebhook, HashIndex } from '../core/memagent/webhook.ts';
import { createWebhookHttpServer } from './webhookServer.ts';
import { coreWrite } from '../core/memagent/memories.ts';
import { JsVectorBackend } from '../core/memagent/vector.ts';
import { classifiedPath } from '../shared/dataLayout.ts';
import type { PendingStore } from '../core/memagent/pendingWrites.ts';
import type { TokenStorePort } from '../core/memagent/tokenStore.ts';
import type { FileMemberStore } from '../core/memagent/memberStore.ts';
import type { FilePersonalStore } from '../core/memagent/personalStoreFile.ts';
import type { SessionStore } from '../core/memagent/sessionStore.ts';
import type { SqliteStorage } from '../core/memagent/sqliteStorage.ts';
import type { L0Vault } from '../core/memagent/l0vault.ts';
import type { FileL0BlobStore } from '../core/memagent/l0Store.ts';
import type { TenantTriple } from '../shared/tenantDefaults.ts';
import type { LlmGatewayProvider } from './llmGateway.ts';
import type { RecallHardController } from './recallHard.ts';
import type { HybridRecallOptions } from '../core/memagent/types.ts';
import type { McpAccount } from '../core/memagent/mcpAuth.ts';
import type { ReflectNotifyEvent } from '../core/memagent/reflectionNotify.ts';
import type { ModelGateConfig } from '../core/memagent/qualityGate.ts';
import type { ModelJudgeOptions } from '../core/memagent/modelGate.ts';
import type { actionLog as actionLogFn } from './actionLog.ts';

export interface AgentBridgeDeps {
  storage: SqliteStorage;
  l0Vault: L0Vault;
  l0BackupStore: FileL0BlobStore;
  hybrid: HybridRecallOptions | undefined;
  tokenStore: TokenStorePort;
  memberStore: FileMemberStore;
  account: McpAccount;
  pending: PendingStore;
  mcpToken: string;
  getPersonalStore: () => FilePersonalStore | null;
  getSessionStore: () => SessionStore | null;
  getLlmGateway: () => LlmGatewayProvider | null;
  getRecallHard: () => RecallHardController | null;
  getTenantTriple: () => TenantTriple;
  reflectNotify: (ev: ReflectNotifyEvent) => Promise<boolean>;
  gateRuntime: () => { gateJudge: ModelJudgeOptions; gateConfig: Partial<ModelGateConfig> };
  actionLog: typeof actionLogFn;
  mlog: (step: string, detail?: unknown) => void | Promise<void>;
  userData: string;
  trustedOrigins: Set<string>;
  ports: { mcp: number; mcpHttp: number; webhook: number };
}

export function startAgentBridges(deps: AgentBridgeDeps): {
  mcp: ReturnType<typeof runMcpServer>;
  mcpHttp: ReturnType<typeof runMcpHttpServer>;
  webhookSrv: ReturnType<typeof createWebhookHttpServer>;
} {
  const { storage, l0Vault, l0BackupStore, hybrid, tokenStore, memberStore, account, pending, mcpToken, reflectNotify, actionLog, mlog, trustedOrigins, ports } = deps;
  const USER_DATA = deps.userData;

  const mcp = runMcpServer({ storage, port: ports.mcp, token: mcpToken, l0: l0Vault, l0Backup: l0BackupStore, tokenStore, memberStore, account: account, pending: pending, personal: deps.getPersonalStore() ?? undefined, hookStatusFile: classifiedPath(USER_DATA, HOOK_STATUS_FILE), reflectionProvider: () => deps.getLlmGateway(), reflectNotify: reflectNotify, hybrid, sessionStore: deps.getSessionStore() ?? undefined, shareRoot: USER_DATA, ...deps.gateRuntime() });
  mcp.ready
    .then((p) => { void mlog('bootstrap:mcp-listening', { port: p }); })
    .catch((e) => { void mlog('bootstrap:mcp-listen-error', String((e as Error)?.message ?? e)); });

  // 标准 MCP streamable-http（DSH dsh-mcp-client 走这条路连记忆库；POST /mcp → initialize/tools/list/tools/call）
  // 批次33-C：同一端口另开 GET /recall/<一次性 id> = 聊天里「展开明细」链接指向的本机明细页（真折叠），只记命中与否，不记 id 与正文。
  // C 方案：严格首步召回门禁由界面开关控制（运行时 getter，每次 tools/call 求值，切换即时生效、无需重启）；
  // 只影响带 Mcp-Session-Id 的可靠会话，无会话头的 UA 兜底客户端不硬拦。
  // 逃生开关 MAM_STRICT_RECALL_GATE=0：仅在**还没有配置文件**时把默认值压成关闭（之后界面可再开）。
  const recallHard = deps.getRecallHard();
  const strictRecallGate = recallHard
    ? recallHard.cStrict
    : () => process.env.MAM_STRICT_RECALL_GATE !== '0';
  const mcpHttp = runMcpHttpServer({
    storage, port: ports.mcpHttp, token: mcpToken, l0: l0Vault, l0Backup: l0BackupStore, tokenStore, memberStore, account: account,
    hybrid,
    // 批次91：MCP 内核是 stub，质量门的语义判定借主进程网关（配置按 quality-gate.json）
    ...deps.gateRuntime(),
    pending: pending,
    personal: deps.getPersonalStore() ?? undefined,
    strictRecallGate,
    /**
     * 第四层·轮级放行（2026-11-17 用户明确）：会话级口径下「一次召回解锁整个会话」，
     * 硬拦截形同虚设。开启后按「钩子账本最近一轮的时间戳」判定本轮是否召回。
     * 账本读不到（钩子没装）时内核会自动退回会话级，不会把工具全锁死。
     * 逃生阀 MAM_ROUND_SCOPED_GATE=0 可退回会话级，不需要改代码重打包。
     */
    roundScopedRecall: process.env.MAM_ROUND_SCOPED_GATE !== '0',
    // 钩子健康度自检：读钩子写的同一份状态文件（recall_hook_status）
    hookStatusFile: classifiedPath(USER_DATA, HOOK_STATUS_FILE),
    // ECHO-LOOP v2（E0）：能力档案 ACP-1 落 <数据根>/config/agent-profiles/（dataLayout 归类）
    dataRoot: USER_DATA,
    // 2026-11-30：生命周期执行器落盘（outbox 意向队列 + 审批 HMAC 密钥，各自按 dataLayout 归类）
    lifecycleOutboxFile: classifiedPath(USER_DATA, 'lifecycle-outbox.jsonl'),
    lifecycleApprovalKeyFile: classifiedPath(USER_DATA, 'lifecycle-approval.key'),
    // S3-4：启动对账（只报有 pending 的情况）；明细见 actions.log 的 lifecycle_outbox_reconcile。
    onLifecycleReconcile: (r) => {
      void mlog('bootstrap:lifecycle-outbox-reconciled', r);
      actionLog('kernel', 'lifecycle_outbox_reconcile', r);
    },
    reflectionProvider: () => deps.getLlmGateway(),
    // S5-H15：HTTP MCP 路径的反思完成也入同一 outbox（与页面路径同源，event_id 幂等）
    reflectNotify: reflectNotify,
    // Phase 2：四个会话共享工具（list/get/handoff/share）
    sessionStore: deps.getSessionStore() ?? undefined,
    // 跨 Agent 共享投影：五个 share_* 工具的数据根
    shareRoot: USER_DATA,
    // 批次41-R：同一条也落 actions.log（批次34 对 llm:* 的同一口径）——日志页读的是 actions.log，
    // 只写 main.log 等于「明细页有没有被点开过」对用户不可见。值只有 ok/miss，无 id、无正文。
    onViewDetail: (outcome, detail) => {
      void mlog('mcp:recall_detail_view', { outcome });
      actionLog('mcp', 'recall_detail_view', { outcome });
      // 2026-12-13（P0）：明细页被真实打开 = 对本次召回的独立弱信号 S5（只记 id 白名单，不含正文）。
      if (outcome === 'ok' && detail?.recall_id && detail.memIds.length) {
        void storage.appendAudit({
          request_id: detail.recall_id,
          action: 'auto_feedback_signal',
          ts: Date.now(),
          detail: { signal: 'S5', recall_id: detail.recall_id, mem_ids: detail.memIds },
        }).catch(() => undefined);
      }
    },
  });
  mcpHttp.ready
    .then((p) => { void mlog('bootstrap:mcp-http-listening', { port: p }); })
    .catch((e) => { void mlog('bootstrap:mcp-http-listen-error', String((e as Error)?.message ?? e)); });

  // Webhook 入口（19.3）：POST /ingest 收外部 agent 推送 → SHA-256 去重 → coreWrite 走 L0 加密与 L1~L6 分层精炼
  // 批次26-A P0-4：信任边界与 MCP 同源（mcp-token.txt 令牌 + 受信 Origin + 1 MiB 上限）；status/hash 只回 id 与状态。
  const webhookVector = new JsVectorBackend();
  // P2-9：幂等索引落盘（重启后不会把同内容重复写入）。索引只存 hash + 结果元数据，无正文。
  const webhookHashFile = classifiedPath(USER_DATA, 'webhook-hash-index.json');
  const webhookHashIndex = new HashIndex({
    maxEntries: 2000,
    snapshot: {
      read: () => { try { return readFileSync(webhookHashFile, 'utf8'); } catch { return null; } },
      write: (raw) => {
        const tmp = `${webhookHashFile}.tmp-${process.pid}-${Date.now()}`;
        writeFileSync(tmp, raw, { encoding: 'utf8', mode: 0o600 });
        renameSync(tmp, webhookHashFile);
      },
    },
  });
  const webhook = createWebhook({
    storage,
    hashIndex: webhookHashIndex,
    // P2-10：webhook 是机器级写入通道，用本机属主账户走三池门禁（不绕过 projectInScope）。
    account: { user_id: deps.getTenantTriple().user_id, scope_project_ids: ['*'], is_admin: true },
    refinePipeline: async (input) => {
      const r = await coreWrite(
        {
          content: input.content,
          category: input.category,
          project_id: input.project_id,
          source_agent: input.source_agent,
        },
        { storage, vector: webhookVector, account: deps.getTenantTriple(), request_id: `req_wh_${Date.now()}`, now: Date.now(), l0: l0Vault, l0Backup: l0BackupStore, ...deps.gateRuntime() },
      );
      const filtered = r.dedup.action === 'filtered';
      return {
        ok: !filtered,
        // filtered 未入库 → error（不伪装成 duplicate）；grafted 已新建但嫁接到既有记忆 → grafted
        dedup: filtered ? 'error' : r.dedup.action === 'duplicated' ? 'duplicate' : r.dedup.action === 'grafted' ? 'grafted' : 'new',
        mem_id: r.mem_id,
        l2_preview: r.layers?.content_l2,
        refined_by: r.refined_by,
        error: filtered ? `L0→L1 质量门拦截：${(r.spec_violations ?? []).join('；')}` : undefined,
        ts: new Date().toISOString(),
      };
    },
  });

  const webhookSrv = createWebhookHttpServer({
    token: mcpToken,
    webhook,
    trustedOrigins: trustedOrigins,
    onLog: (action, detail) => { actionLog('webhook', action, detail); },
  });
  webhookSrv.listen(ports.webhook, '127.0.0.1', () => {
    console.log(`[webhook] listening 127.0.0.1:${ports.webhook} (19.3 入口，需 mcp-token)`);
  });
  webhookSrv.on('error', (err) => {
    console.error('[webhook] listen failed', err.message);
  });
  void mlog('bootstrap:webhook-listening', { port: ports.webhook });
  return { mcp, mcpHttp, webhookSrv };
}
