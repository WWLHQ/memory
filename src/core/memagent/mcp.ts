// MCP Server（§19.5）：JSON-RPC 2.0 over TCP，暴露记忆工具，供 Agent 调用记忆助手。
// 运行在主进程内，复用现有 storage/agent/vector 实例，零额外依赖。
//
// 工具：recall_memory / write_memory / list_projects / get_preferences
// 批次11：initialize 下发 MCP_INSTRUCTIONS；recall 返回项目背景/省量/金额提示（与 HTTP 8204 共用 mcpSchema/mcpRecall）。
// 错误：JSON-RPC error 对象；不抛未捕获异常（stderr 作为兜底）。
import { createServer as createNetServer } from 'node:net';
import type { Socket } from 'node:net';
import { StringDecoder } from 'node:string_decoder';
import { createMemAgent } from './agent.ts';
import { InMemoryStorage } from './storage.ts';
import { JsVectorBackend } from './vector.ts';
import { FakeLlmProvider } from './llm.ts';
import { assertMcpToken, DEFAULT_MCP_ACCOUNT, projectInScope, type McpAccount } from './mcpAuth.ts';
import { scopedStorageForAccount } from './mcpAccountStorage.ts';
import { resolveAccountFor, type TokenStorePort } from './tokenStore.ts';
import type { MemberStorePort } from './memberStore.ts';
import { MCP_INSTRUCTIONS, withRecallFirstNotes } from './mcpSchema.ts';
import { McpToolError, runListProjectsTool, runRecallTool } from './mcpRecall.ts';
import type { StorageBackend, Pref, L0Port, LlmProvider, MemReq, WriteResult, HybridRecallOptions } from './types.ts';
import { CATEGORIES, isCategory } from './types.ts';
import { parseWriteKnobs } from './memories.ts';
import { isL0LockedError } from './errors.ts';
import { ulid } from './ulid.ts';
import { MemoryPendingStore, type PendingStore, type WriteKnobs } from './pendingWrites.ts';
import type { PersonalMemoryStore } from './personalStore.ts';
import { runGetMemoryTool, runListMemoriesTool } from './mcpReadTools.ts';
import { deleteAllowed, runFeedbackTool, runManageMemoryTool } from './mcpManageTools.ts';
import { runGcReportTool } from './mcpGcTools.ts';
import { runGrowthEvolveTool } from './mcpGrowthTools.ts';
import { runHookStatusTool } from './mcpHookTools.ts';
import { runCreateProjectTool, runMintTokenTool } from './mcpProjectTools.ts';
import { runReflectTool } from './mcpReflectTool.ts';
import type { SessionStore } from './sessionStore.ts';
import {
  runForgetSessionTool, runGetSessionTool, runHandoffContextTool, runHandoffOfferTool, runHandoffTakeTool, runListSessionsTool, runShareSessionTool,
} from './mcpSessionTools.ts';
import type { SessionSummaryAuditEvent } from './sessionSummary.ts';
import { runLifecycleOpTool } from './mcpLifecycleTools.ts';
import { dispatchShareTool } from './share/mcp.ts';

const VERSION = '2.0';

/**
 * BUG-11：JSON-RPC 元方法集。tools/call 会把 name 当 method 递归调 handleRequest；
 * 若 name 本身是 tools/call（或 initialize / tools/list）就会无限自递归。这些名字不得作为工具名转发。
 */
const JSONRPC_META_METHODS = new Set(['tools/call', 'tools/list', 'initialize']);

type RpcId = string | number | null | undefined;

type JsonRpcRequest = {
  jsonrpc: typeof VERSION;
  id?: RpcId;
  method: string;
  params?: unknown;
};

type JsonRpcResponse =
  | { jsonrpc: typeof VERSION; id: RpcId; result: unknown }
  | { jsonrpc: typeof VERSION; id: RpcId; error: { code: number; message: string; data?: unknown } };

function send(socket: Socket, msg: JsonRpcResponse): void {
  socket.write(JSON.stringify(msg) + '\n');
}

function jsonError(id: RpcId, code: number, message: string, data?: unknown): JsonRpcResponse {
  return { jsonrpc: VERSION, id: id ?? null, error: { code, message, data } };
}

function ok(id: RpcId, result: unknown): JsonRpcResponse {
  return { jsonrpc: VERSION, id: id ?? null, result };
}

function parsePayload(raw: string): JsonRpcRequest {
  const o = JSON.parse(raw) as Record<string, unknown>;
  return {
    jsonrpc: VERSION,
    id: o.id as RpcId,
    method: String(o.method ?? ''),
    params: o.params,
  };
}

/** 会话状态（per-socket，防止复用旧内存） */
class Session {
  ma: ReturnType<typeof createMemAgent>;
  readonly account: McpAccount;
  readonly storage: StorageBackend;
  constructor(account: McpAccount, storage?: StorageBackend, l0?: L0Port, pending?: PendingStore, personal?: PersonalMemoryStore, l0Backup?: { put(mem_id: string, blob: import('./l0Store.ts').L0Blob): Promise<void> }, hybrid?: HybridRecallOptions, sessionStore?: SessionStore,
    gateJudge?: { llm?: import('./types.ts').LlmProvider; model?: string; maxChars?: number; timeoutMs?: number },
    gateConfig?: Partial<{ mode: 'off' | 'observe' | 'block'; minConfidence: number; maxChars: number; timeoutMs: number; sensitiveScan: boolean }>) {
    this.account = account;
    const baseStorage = storage ?? new InMemoryStorage();
    this.storage = scopedStorageForAccount(baseStorage, account);
    this.ma = createMemAgent({
      form: 'desktop',
      account,
      // 显式 stub 装配点：MCP 写入只落 L1
      llm: new FakeLlmProvider(),
      vector: new JsVectorBackend(),
      storage: this.storage,
      l0,
      l0Backup,
      // 批次44-D4：跨 socket 共享同一 pending 队列，避免多连接各自暂存互不重放
      pending,
      // 第一轮个人记忆召回准入：只读 owner 的 confirmed 条目（未注入 = 零改变）
      personal,
      // T4：hybrid 双路召回（缺省 undefined = 单路 hash 逐字不变）
      hybrid,
      // 批次91：质量门模型判定（stdio 内核是 stub，判定器由宿主网关注入；缺省 = 如实 unavailable）
      gateJudge,
      gateConfig,
      sessionRefResolver: (ref) => sessionStore?.resolveSessionRef(ref) ?? null,
    });
  }
}
export interface McpOptions {
  /** 注入已有 StorageBackend（如主进程共享的 FileStorage）；缺省用 InMemoryStorage */
  storage?: StorageBackend;
  /** T4（2026-12-04）hybrid 召回注入（装配层构造；缺省 = 单路 hash 逐字不变） */
  hybrid?: HybridRecallOptions;
  /** L0 写密钥端口（主进程 L0Vault）；缺省 → 写入诚实报 E_L0_LOCKED */
  l0?: L0Port;
  /** L0-first 拦截标记写入口：质量门拦截条目以 bak_* 键落主 L0 库；缺省 = 旧行为（只写审计） */
  l0Backup?: { put(mem_id: string, blob: import('./l0Store.ts').L0Blob): Promise<void> };
  /** 监听端口，缺省 8202；0 = 随机端口（测试） */
  port?: number;
  /** 必填：访问令牌（initialize / 任意请求的 params.token） */
  token: string;
  /** 会话租户（客户端不得越过该 user_id）；缺省本机单用户。D6-4 起为**引导令牌**的账户；
   *  库令牌（tokenStore 签发）按各自记录解析账户。 */
  account?: McpAccount;
  /** D6-4 令牌代理：受限令牌库（缺省无库 = 仅引导令牌可用，现状行为不变） */
  tokenStore?: TokenStorePort;
  /** 批次45-B3：成员 API 密钥库（apk_）——鉴权链第三环；缺省未装配 = 仅引导/令牌库可用（现状不变） */
  memberStore?: MemberStorePort;
  /** 单行 JSON 上限（字节），缺省 1 MiB */
  maxLineBytes?: number;
  /** 批次44-D4：共享 pending 队列存储端口；缺省内存实现，桌面建议注入 FilePendingStore */
  pending?: PendingStore;
  /** 批次44-D5-2：是否放行 manage_memory(action=delete)；缺省读环境变量 MCP_ALLOW_DELETE=1 */
  allowDelete?: boolean;
  /** 第一轮个人记忆：召回准入读同一独立存储（缺省 = 不追加个人条目，行为不变） */
  personal?: PersonalMemoryStore;
  /**
   * 强制召回钩子的状态文件绝对路径（recall_hook_status 用）。
   * 缺省走 hookStatusFilePath()（env 覆盖 > %APPDATA%/MultiAgent Memory）；
   * 主进程应显式传 join(USER_DATA, HOOK_STATUS_FILE)，保证与钩子写的是同一个文件。
   */
  hookStatusFile?: string;
  /** 批次91：质量门模型判定注入点（stdio 内核是 stub，判定借宿主网关；缺省 = 规则门） */
  gateJudge?: { llm?: import('./types.ts').LlmProvider; model?: string; maxChars?: number; timeoutMs?: number };
  gateConfig?: Partial<{ mode: 'off' | 'observe' | 'block'; minConfidence: number; maxChars: number; timeoutMs: number; sensitiveScan: boolean }>;
  /** R3：Reflect 真实模型 accessor；配置热替换后每次调用现取，缺省 null = LLM_UNAVAILABLE */
  reflectionProvider?: () => LlmProvider | null | undefined;
  /** S5-H15：反思完成通知端口（主进程 outbox + webhook）；缺省不通知 */
  reflectNotify?: import('./reflectionNotify.ts').ReflectNotifyPort;
  /** Phase 2：会话存储；缺省时四个会话工具明确报错（不伪造空数据） */
  sessionStore?: SessionStore;
  /** 跨 Agent 共享投影：数据根绝对路径；缺省 = 五个 share_* 工具如实报未配置 */
  shareRoot?: string;
  /** RISK-06（批次156）：单连接空闲超时（毫秒），缺省 120000；超时发错误后断开，释放 SocketState */
  idleTimeoutMs?: number;
  /** RISK-06（批次156）：同时存活 TCP 连接上限，缺省 64；超限连接回错误后立即关闭 */
  maxConnections?: number;
}

export interface McpServerHandle {
  /** 监听就绪后的实际端口（port:0 时由系统分配） */
  ready: Promise<number>;
  stop: () => void;
}

const DEFAULT_MAX_LINE_BYTES = 1024 * 1024;
/** RISK-06：空闲连接与并发连接上限（缺省值；测试可经 opts 覆盖） */
const DEFAULT_IDLE_TIMEOUT_MS = 120_000;
const DEFAULT_MAX_CONNECTIONS = 64;

interface SocketState {
  authed: boolean;
  /** D6-4：鉴权成功后按令牌解析出的会话账户（引导令牌 → 引导账户；库令牌 → 库账户） */
  account: McpAccount | null;
  session: Session | null;
  buffer: string;
  /** BUG-01：跨 chunk 的 UTF-8 多字节字符由 StringDecoder 暂存，不在分片边界补 U+FFFD */
  decoder: StringDecoder;
}

export function runMcpServer(opts: McpOptions): McpServerHandle {
  const token = assertMcpToken(opts.token);
  const { port = 8202, maxLineBytes = DEFAULT_MAX_LINE_BYTES, account = DEFAULT_MCP_ACCOUNT, hookStatusFile } = opts;
  const idleTimeoutMs = opts.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
  const maxConnections = Math.max(1, opts.maxConnections ?? DEFAULT_MAX_CONNECTIONS);
  const sockets = new WeakMap<Socket, SocketState>();
  /** RISK-06：存活连接集合（WeakMap 不可枚举，无法限制并发数） */
  const liveSockets = new Set<Socket>();
  // 批次44-D4：所有 socket 共享一个 pending 队列（缺省内存；桌面可注入文件实现持久化）
  const sharedPending: PendingStore = opts.pending ?? new MemoryPendingStore();
  // 批次44-D5-2：delete 门禁在启动时定一次，两端同判据（显式注入 > 环境变量）
  const allowDelete = opts.allowDelete ?? deleteAllowed();

  function stateOf(socket: Socket): SocketState {
    let st = sockets.get(socket);
    if (!st) {
      st = { authed: false, account: null, session: null, buffer: '', decoder: new StringDecoder('utf8') };
      sockets.set(socket, st);
    }
    return st;
  }

  function sessionOf(socket: Socket): Session {
    const st = stateOf(socket);
    if (!st.session) {
      // D6-4：会话账户 = 鉴权时解析出的账户（st.account 已在鉴权点赋值，兜底引导账户防御）
      st.session = new Session(st.account ?? account, opts.storage, opts.l0, sharedPending, opts.personal, opts.l0Backup, opts.hybrid, opts.sessionStore, opts.gateJudge, opts.gateConfig);
    }
    return st.session;
  }

  async function handleRequest(socket: Socket, req: JsonRpcRequest): Promise<void> {
    try {
      const { method, params } = req;
      const p = (params && typeof params === 'object' ? params : {}) as Record<string, unknown>;

      // 鉴权：首个请求必须带 token（initialize/任意方法均可），之后该 socket 保持授权。
      // D6-4：令牌 → 账户按库解析（引导令牌 → 引导账户；库令牌 → 各自 scope/is_admin/user_id；
      // 未配置库时仅引导令牌可用 = 现状行为不变）。
      const st = stateOf(socket);
      if (!st.authed) {
        const resolved = resolveAccountFor(typeof p.token === 'string' ? p.token : undefined, {
          serverToken: token, store: opts.tokenStore, bootstrap: account, memberStore: opts.memberStore,
        });
        if (!resolved) {
          send(socket, jsonError(req.id, -32001, 'unauthorized: 缺少或无效的 MCP token'));
          return;
        }
        st.account = resolved;
        st.authed = true;
      }

      const sess = sessionOf(socket);
      const s = sess.ma;
      const sessionStorage = sess.storage;
      const acct = sess.account; // D6-4：会话账户（每 socket 各自，不再全局共享）
      const sessionUser = acct.user_id;
      const onSummaryAudit = async (e: SessionSummaryAuditEvent): Promise<void> => {
        try {
          await sessionStorage.appendAudit({
            request_id: `req_sesssum_${Date.now()}`,
            action: 'session_summary',
            ts: Date.now(),
            project_id: e.project_id,
            enterprise_id: acct.enterprise_id,
            team_id: acct.team_id,
            user_id: acct.user_id,
            detail: {
              session_id: e.session_id, source: e.source, version: e.version,
              ...(e.model ? { model: e.model } : {}), warnings_count: e.warnings_count,
            },
          });
        } catch { /* 审计失败不阻断 */ }
      };

      switch (method) {
        // ── recall_memory ──────────────────────────────────────────────
        case 'recall_memory': {
          // 批次11：project_id 可省略（唯一项目自动定位）；返回背景/省量/金额提示
          const out = await runRecallTool(s, sessionStorage, p, undefined, undefined, acct);
          send(socket, ok(req.id, out.payload));
          return;
        }

        case 'reflect_memory': {
          const out = await runReflectTool(s, sessionStorage, p, {
            provider: opts.reflectionProvider ?? (() => null),
            ...(opts.reflectNotify ? { notify: opts.reflectNotify } : {}),
          }, acct);
          send(socket, ok(req.id, out.payload));
          return;
        }

        // ── list_projects ──────────────────────────────────────────────
        case 'list_projects': {
          send(socket, ok(req.id, await runListProjectsTool(sessionStorage, acct)));
          return;
        }

        // ── write_memory ───────────────────────────────────────────────
        case 'write_memory': {
          if (!p.project_id || typeof p.project_id !== 'string') {
            send(socket, jsonError(req.id, -32602, 'write_memory.project_id 必填（R2）'));
            return;
          }
          // 三池可见性门禁（D6-2）：shared 恒可见 / user 仅 owner 或 admin / archive 仅 admin / general 按令牌 scope 列表
          if (!projectInScope(acct, p.project_id)) {
            send(socket, jsonError(req.id, -32602, `当前 MCP 令牌作用域不含项目 ${p.project_id}（三池可见性校验，D6-2）`));
            return;
          }
          if (!p.content || typeof p.content !== 'string') {
            send(socket, jsonError(req.id, -32602, 'write_memory.content 必填且须为字符串'));
            return;
          }
          // 租户闭包：客户端只能以会话身份写入，禁止冒用其它 user_id
          if (p.user_id !== undefined && String(p.user_id) !== sessionUser) {
            send(socket, jsonError(req.id, -32602, 'write_memory.user_id 与会话租户不一致（禁止跨租户写入）'));
            return;
          }
          const category = p.category ?? 'pitfall';
          if (!isCategory(category)) {
            send(socket, jsonError(req.id, -32602, `write_memory.category 非法：${String(category)}（允许：${CATEGORIES.join('/')}）`));
            return;
          }
          // A5（§7.1）：来源 agent 必须显式标识，禁止依赖默认 'mcp'
          const sa = typeof p.source_agent === 'string' ? p.source_agent.trim().toLowerCase() : '';
          if (!sa || sa === 'mcp') {
            send(socket, jsonError(req.id, -32602, 'write_memory.source_agent 必填且须显式标识来源 agent（禁止依赖默认 mcp，命名见 §7.1）'));
            return;
          }
          // A4（§2.3）：扩展打分旋钮（可选；未传 → 记录不带该字段，scoreMemory 走默认 0.5）
          const { knobs, error: knobError } = parseWriteKnobs(p);
          if (knobError) {
            send(socket, jsonError(req.id, -32602, knobError));
            return;
          }
          const writeReq: MemReq & WriteKnobs = {
            content: p.content,
            category,
            project_id: p.project_id,
            user_id: sessionUser,
            session_id: p.session_id ? String(p.session_id) : undefined,
            source_agent: sa,
            ...knobs,
          };
          // A3 / 批次44-D4：L0 锁定时不丢——暂存 pending 队列，解锁后自动重放落库。
          // 诚实降级：绝不伪造 mem_id，也不把「未解锁」伪装成写入成功。
          let result: WriteResult;
          try {
            result = await s.write(writeReq);
          } catch (e) {
            if (!isL0LockedError(e)) throw e;
            const pending_id = await s.enqueuePending(writeReq);
            // 批次147：入队即写 pending_enqueue 审计——「到底入库没有」的对账凭据：
            // 只有 pending_enqueue = 暂存未入库；出现 pending_replay（带 mem_id）= 已入库。
            try {
              await sessionStorage.appendAudit({
                request_id: `req_pendenqueue_${ulid()}`, action: 'pending_enqueue',
                project_id: p.project_id, enterprise_id: acct.enterprise_id, team_id: acct.team_id,
                user_id: sessionUser, ts: Date.now(),
                detail: { pending_id, content_chars: writeReq.content.length, source_agent: sa, reason: 'E_L0_LOCKED' },
              });
            } catch { /* 审计失败不影响入队回执 */ }
            send(socket, ok(req.id, {
              status: 'pending',
              pending_id,
              reason: 'E_L0_LOCKED',
              message: 'L0 写密钥未解锁：本次写入已暂存 pending 队列，解锁写密钥后由桌面端主进程自动重放入库。这不是写入成功，请勿据此认为已落库；是否入库以审计 pending_replay 为准。',
            }));
            return;
          }
          // 解锁后自动重放：本次写入成功（必然已解锁），顺带清空历史 pending 条目。
          // 批次148（RISK-04）：重放是「顺带」动作，失败绝不能把这次**已成功**的写入变成错误响应——
          // 那会让 Agent 重发导致重复写入，或误以为没写进去。
          const replay = await s.flushPending().catch((e) => {
            console.warn('[mcp] 重放历史 pending 失败（本次写入已成功，不影响结果）', String((e as Error)?.message ?? e));
            return { flushed: 0, failed: 0, skipped: 0, deferred: 0 };
          });
          send(socket, ok(req.id, replay.flushed > 0 ? { ...result, replayed_pending: replay.flushed } : result));
          return;
        }

        // ── get_preferences ───────────────────────────────────────
        case 'get_preferences': {
          if (!p.user_id || typeof p.user_id !== 'string') {
            send(socket, jsonError(req.id, -32602, 'get_preferences.user_id 必填'));
            return;
          }
          // 租户闭包：只能读会话身份自己的偏好
          if (String(p.user_id) !== sessionUser) {
            send(socket, jsonError(req.id, -32602, 'get_preferences.user_id 与会话租户不一致（禁止跨租户读取）'));
            return;
          }
          const result: Pref[] = await s.getPrefs(sessionUser);
          send(socket, ok(req.id, result));
          return;
        }

        // ── get_write_status（批次44-D4：写前探锁 + 解锁态顺带重放） ──────
        case 'get_write_status': {
          send(socket, ok(req.id, await s.getWriteStatus()));
          return;
        }

        // ── recall_hook_status（钩子健康度自检：让「钩子静默没跑」不再无从发现） ──
        case 'recall_hook_status': {
          send(socket, ok(req.id, runHookStatusTool({ statusFilePath: hookStatusFile })));
          return;
        }

        // ── list_memories / get_memory（批次44-D5-1：治理盘点 + 精确读） ──
        case 'list_memories': {
          send(socket, ok(req.id, await runListMemoriesTool(sessionStorage, p, acct)));
          return;
        }
        case 'get_memory': {
          send(socket, ok(req.id, await runGetMemoryTool(sessionStorage, p, acct)));
          return;
        }

        // ── feedback / manage_memory（批次44-D5-2：反馈与生命周期治理） ──
        case 'feedback': {
          send(socket, ok(req.id, await runFeedbackTool(s, sessionStorage, p, acct)));
          return;
        }
        case 'manage_memory': {
          send(socket, ok(req.id, await runManageMemoryTool(s, sessionStorage, p, acct, { allowDelete })));
          return;
        }
        // ── gc_report（批次44-D5-3：遗忘周期报告，默认只演算） ──
        case 'gc_report': {
          // 批次61 GAP-3：注入会话存储，供报告附只读 Agent 侧聚合（不改变 gc 本身的写入语义）
          send(socket, ok(req.id, await runGcReportTool(s, p, acct, { storage: sessionStorage })));
          return;
        }

        // ── growth_evolve（批次 B/C/D：自进化与场景画像；status/profile 只读，adopt/policy 写配置） ──
        case 'growth_evolve': {
          send(socket, ok(req.id, await runGrowthEvolveTool(sessionStorage, p, { form: 'desktop', account: acct })));
          return;
        }

        // ── lifecycle_op（2026-11-30：生命周期执行器对外暴露；plan 零写入 / approve 签名 / apply 执行 / outbox 只读） ──
        // TCP 通道不装配 outbox 与审批密钥：apply 会如实返回未签名路径的执行结果，不伪造已签名。
        case 'lifecycle_op': {
          send(socket, ok(req.id, await runLifecycleOpTool(sessionStorage, p, acct, {})));
          return;
        }

        // ── create_project / mint_token（D6-5：管理员专属管理工具） ──
        case 'create_project': {
          send(socket, ok(req.id, await runCreateProjectTool(sessionStorage, p, acct)));
          return;
        }
        case 'mint_token': {
          send(socket, ok(req.id, await runMintTokenTool(opts.tokenStore, p, acct)));
          return;
        }

        // ── Phase 2：跨 Agent 会话共享（与 HTTP 8204 共用 mcpSessionTools） ──
        case 'list_sessions': {
          send(socket, ok(req.id, await runListSessionsTool(opts.sessionStore, p, acct)));
          return;
        }
        case 'get_session': {
          send(socket, ok(req.id, await runGetSessionTool(opts.sessionStore, sessionStorage, p, acct, {
            onSummaryAudit,
          })));
          return;
        }
        case 'handoff_context': {
          const out = await runHandoffContextTool(opts.sessionStore, sessionStorage, p, acct, {
            onSummaryAudit,
          });
          send(socket, ok(req.id, out.pack));
          return;
        }
        case 'handoff_offer': {
          send(socket, ok(req.id, await runHandoffOfferTool(opts.sessionStore, p, acct, {
            onSummaryAudit,
          })));
          return;
        }
        case 'handoff_take': {
          const out = await runHandoffTakeTool(opts.sessionStore, sessionStorage, p, acct, {
            onSummaryAudit,
          });
          send(socket, ok(req.id, out.pack));
          return;
        }
        case 'share_session': {
          send(socket, ok(req.id, await runShareSessionTool(opts.sessionStore, sessionStorage, p, acct)));
          return;
        }
        case 'forget_session': {
          send(socket, ok(req.id, await runForgetSessionTool(opts.sessionStore, sessionStorage, p, acct)));
          return;
        }

        // ── 跨 Agent 共享投影（2026-12-07）：与 HTTP 8204 同参同回执 ──
        case 'share_status':
        case 'share_read':
        case 'share_write':
        case 'share_export':
        case 'share_import': {
          send(socket, ok(req.id, await dispatchShareTool(method, p, {
            root: opts.shareRoot,
            storage: sessionStorage,
            account: acct,
            write: async (input) => {
              const r = await s.write({
                content: input.content,
                category: input.category,
                project_id: input.project_id,
                user_id: sessionUser,
                source_agent: 'share',
              });
              return { mem_id: r.mem_id };
            },
          })));
          return;
        }

        // ── standard JSON-RPC 2.0 ──────────────────────────────────────
        case 'initialize':
          send(socket, ok(req.id, {
            protocolVersion: VERSION,
            capabilities: { tools: {} },
            serverInfo: { name: 'memagent-mcp', version: '1.0.0' },
            instructions: MCP_INSTRUCTIONS,
          }));
          break;

        case 'tools/list':
          // 批次47（L1）：与 HTTP 8204 共用 withRecallFirstNotes()，让 TCP 客户端工具描述也带「首步召回」前缀。
          // 注意：L2 会话门禁仅落 HTTP 8204（TCP 每 socket 独立会话且既有契约允许「不召回就写」，加门禁会破坏既有用例）。
          send(socket, ok(req.id, { tools: withRecallFirstNotes() }));
          break;

        case 'tools/call': {
          const toolName = String(p.name ?? '');
          // BUG-11：拒绝把 JSON-RPC 元方法当工具名转发，否则 tools/call(name=tools/call) 无限自递归。
          if (JSONRPC_META_METHODS.has(toolName)) {
            send(socket, jsonError(req.id, -32602, `非法工具名：${toolName} 是 JSON-RPC 方法，不能作为 tools/call 的目标`));
            return;
          }
          const toolParams = p.arguments;
          const fakeReq: JsonRpcRequest = { jsonrpc: VERSION, id: req.id, method: toolName, params: toolParams };
          await handleRequest(socket, fakeReq);
          return;
        }

        default:
          send(socket, jsonError(req.id, -32601, `未知方法: ${method}`));
      }
    } catch (e) {
      console.error('[mcp] handleError', e);
      // 参数/项目解析类错误 → -32602（与显式校验一致）；其余按 -32000
      const code = e instanceof McpToolError ? e.code : -32000;
      send(socket, jsonError(req.id ?? null, code, String((e as Error)?.message ?? e)));
    }
  }

  const server = createNetServer((socket: Socket) => {
    // RISK-06：并发连接上限——超限立即回错误并关闭，不再为每个连接建 SocketState
    if (liveSockets.size >= maxConnections) {
      liveSockets.add(socket);
      socket.on('close', () => liveSockets.delete(socket));
      socket.setTimeout(1_000, () => socket.destroy());
      try { socket.end(JSON.stringify(jsonError(null, -32000, '连接数已达上限')) + '\n'); } catch { /* 对端已断开 */ }
      return;
    }
    liveSockets.add(socket);
    // RISK-06：空闲/未认证连接超时（含未带 token 长期挂起的 socket），释放 SocketState 与句柄
    socket.setTimeout(idleTimeoutMs, () => {
      try { send(socket, jsonError(null, -32000, '连接空闲超时')); } catch { /* 写失败按断开处理 */ }
      socket.destroy();
    });
    const st = stateOf(socket);
    socket.on('data', (chunk: Buffer) => {
      // BUG-01：StringDecoder 缓冲跨分片的多字节序列，避免中文在 chunk 边界损坏。
      st.buffer += st.decoder.write(chunk);
      let idx: number;
      while ((idx = st.buffer.indexOf('\n')) !== -1) {
        const line = st.buffer.slice(0, idx).trim();
        st.buffer = st.buffer.slice(idx + 1);
        if (!line) continue;
        // 单行上限：超限直接断开，防止无换行的大包把主进程内存吃满
        if (Buffer.byteLength(line, 'utf8') > maxLineBytes) {
          send(socket, jsonError(null, -32600, '消息过大（超出单行上限）'));
          socket.destroy();
          return;
        }
        try {
          const req = parsePayload(line);
          void handleRequest(socket, req);
        } catch (e) {
          console.error('[mcp] parseError', e, '|', line.slice(0, 200));
          send(socket, jsonError(null, -32700, '解析错误'));
        }
      }
      if (Buffer.byteLength(st.buffer, 'utf8') > maxLineBytes) {
        send(socket, jsonError(null, -32600, '消息过大（超出单行上限）'));
        socket.destroy();
      }
    });
    socket.on('close', () => {
      sockets.delete(socket);
      liveSockets.delete(socket);
    });
  });

  let resolveReady!: (port: number) => void;
  let rejectReady!: (err: Error) => void;
  const ready = new Promise<number>((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });

  server.listen(port, '127.0.0.1', () => {
    const addr = server.address();
    const actual = addr && typeof addr === 'object' ? addr.port : port;
    console.log(`[mcp] 监听 127.0.0.1:${actual}（JSON-RPC over TCP，需 token）`);
    resolveReady(actual);
  });
  server.on('error', (err) => {
    console.error('[mcp] 启动失败', err.message);
    rejectReady(err);
  });

  return {
    ready,
    stop: () => {
      server.close();
      // RISK-06：不再保活空闲连接，避免 stop 后计时器/句柄悬挂
      for (const s of liveSockets) s.destroy();
      liveSockets.clear();
    },
  };
}
