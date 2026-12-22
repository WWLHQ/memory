// 标准 MCP（Model Context Protocol）streamable-http 服务器
// DSH 的 dsh-mcp-client 用标准 MCP 协议（initialize / tools/list / tools/call）连接，
// 而不是我们私有 TCP JSON-RPC。本端点暴露标准 MCP HTTP（POST /mcp，JSON 响应）。
// 复用 MemAgent 内核（storage 共享主进程 FileStorage），四个工具：
//   recall_memory / write_memory / list_projects / get_preferences
// 批次11/12/13：initialize 下发 MCP_INSTRUCTIONS（关键词触发召回 + 回显提示）；recall 结果末块加回显约束；
//         结果块顺序 = [display.line, 完整 JSON, display.markdown（RAG 统计汇总 + 编号依据 + 折叠明细）, 展示要求]；
//         另附 structuredContent（含背景/省量/金额/折叠明细）。
import { createServer as httpCreateServer } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createMemAgent } from './agent.ts';
import { InMemoryStorage } from './storage.ts';
import { JsVectorBackend } from './vector.ts';
import { FakeLlmProvider } from './llm.ts';
import { ulid } from './ulid.ts';
import { assertMcpToken, tokenFromHeaders, DEFAULT_MCP_ACCOUNT, projectInScope, type McpAccount } from './mcpAuth.ts';
import { scopedStorageForAccount, storageForAccount } from './mcpAccountStorage.ts';
import { resolveAccountFor, type TokenStorePort } from './tokenStore.ts';
import type { MemberStorePort } from './memberStore.ts';
import {
  mcpInstructions, withRecallFirstNotes, RECALL_FIRST_REMINDER,
  RECALL_FIRST_GATE_MSG, RECALL_FIRST_STRICT_GATE_MSG, RECALL_ROUND_GATE_MSG, RECALL_SOURCE_BOUNDARY,
  RECALL_FEEDBACK_FAST_NOTE, RECALL_FACT_QUALITY_NOTE,
} from './mcpSchema.ts';
import { readLatestHookRoundAt } from './recallHook.ts';
import { runListProjectsTool, runRecallTool, type RecallDisplayMode } from './mcpRecall.ts';
import { RecallDetailTickets, type RecallDetailPayload } from './recallDetailTickets.ts';
import { consumeEchoReceipt, recordCoverageGap } from './echoReceipt.ts';
import {
  MCP_CAPABILITIES_HEADER, MCP_RECEIPT_HEADER, MCP_RECALL_HEADER, MCP_SESSION_HEADER, MCP_TURN_HEADER,
  parseCapabilityHeader, type DeclaredCapabilities,
} from './echoProfile.ts';
import { buildRecallDetailExpiredPage } from './recallInsight.ts';
import { rejectUntrustedHost } from '../../shared/localOrigin.ts';
import type { StorageBackend, Pref, L0Port, LlmProvider, MemReq, WriteResult, AuditRecord, HybridRecallOptions } from './types.ts';
import { CATEGORIES, isCategory } from './types.ts';
import { parseWriteKnobs } from './memories.ts';
import { isL0LockedError } from './errors.ts';
import { MemoryPendingStore, type PendingStore, type WriteKnobs } from './pendingWrites.ts';
import type { PersonalMemoryStore } from './personalStore.ts';
import { runGetMemoryTool, runListMemoriesTool } from './mcpReadTools.ts';
import { deleteAllowed, runFeedbackTool, runManageMemoryTool } from './mcpManageTools.ts';
import { runLifecycleOpTool } from './mcpLifecycleTools.ts';
import { LifecycleOutbox, createFileOutboxIo, reconcilePendingOnRestart } from './lifecycleOutbox.ts';
import { runGcReportTool } from './mcpGcTools.ts';
import { runGrowthEvolveTool } from './mcpGrowthTools.ts';
import { runHookStatusTool } from './mcpHookTools.ts';
import { runCreateProjectTool, runMintTokenTool } from './mcpProjectTools.ts';
import { runReflectTool } from './mcpReflectTool.ts';
import type { SessionStore } from './sessionStore.ts';
import type { SessionSummaryAuditEvent } from './sessionSummary.ts';
import {
  runForgetSessionTool, runGetSessionTool, runHandoffContextTool, runHandoffOfferTool, runHandoffTakeTool, runListSessionsTool, runShareSessionTool,
} from './mcpSessionTools.ts';
import { dispatchShareTool } from './share/mcp.ts';

const PROTOCOL_VERSION = '2025-06-18';

/** 会话上限（防无限增长；超出后淘汰最早建立的会话） */
const MAX_CLIENT_SESSIONS = 256;

/** 截断/压平调用方标识，避免把超长头写进审计 */
export function normalizeClientLabel(value: string): string {
  return value.replace(/\s+/g, ' ').trim().slice(0, 80);
}

/** initialize.params.clientInfo → "name/version"（MCP 客户端自报，最可信） */
export function clientFromInitialize(params: Record<string, unknown>): string | undefined {
  const info = params.clientInfo;
  if (!info || typeof info !== 'object') return undefined;
  const name = (info as { name?: unknown }).name;
  const version = (info as { version?: unknown }).version;
  if (typeof name !== 'string' || !name.trim()) return undefined;
  const label = `${name}${typeof version === 'string' && version.trim() ? `/${version.trim()}` : ''}`;
  return normalizeClientLabel(label);
}

/** User-Agent 兜底识别（客户端不维护会话时仍能区分主流 Agent；识别不出 → unknown） */
export function clientFromUserAgent(ua: string | undefined): string {
  if (!ua) return 'unknown';
  const low = ua.toLowerCase();
  const known: Array<[string, string]> = [
    ['qoder', 'Qoder'], ['claude', 'Claude Code'], ['codex', 'Codex'], ['cursor', 'Cursor'],
    ['gemini', 'Gemini CLI'], ['qwen', 'Qwen Code'], ['trae', 'Trae'], ['workbuddy', 'WorkBuddy'],
    ['zcode', 'Zcode'], ['deepseek', 'DeepSeek Harness'],
  ];
  const hit = known.find(([pattern]) => low.includes(pattern));
  return hit ? `${hit[1]} (UA)` : 'unknown';
}

/**
 * 批次41-S（方案 A）：UA 是否「有辨识度」——能否据它把「同 UA 最近一次 initialize 的自报名」
 * 归给当前这次调用。通用运行时 UA 一律判否：Node/Electron 的 fetch 默认发字面量 `node`，
 * curl、Python-urllib 等也是多客户端共用的运行时标识，凭它们归并身份会把甲客户端的调用
 * 记成乙客户端的自报名（本机 2026-11-04 实测串号，见 AGENTS §9 批次41-S）。
 * 命中下方前缀/相等即判否；含可识别厂商词（见 `clientFromUserAgent`）的一律判是。
 */
export function isIdentifiableUserAgent(ua: string | undefined): boolean {
  if (!ua) return false;
  const low = ua.trim().toLowerCase();
  if (!low) return false;
  // 明确无辨识度的通用运行时 UA：不相等/不前缀命中即视为有辨识度
  if (low === 'node') return false;
  const genericPrefixes = ['curl/', 'python-urllib/', 'wget/', 'go-http-client/', 'okhttp/', 'java/', 'axios/'];
  if (genericPrefixes.some((p) => low.startsWith(p))) return false;
  // 能认出具体客户端的 UA（含厂商词）保留；其余未知 UA 不作跨请求归并依据（fail-safe）
  return clientFromUserAgent(low) !== 'unknown';
}

/**
 * 批次41-S（方案 B）：自报名是否「已知客户端产品」——首段命中下表即认。
 * 用途：允许「UA 是通用运行时串（如 Electron 主进程发出的 `node`）、且不回传 `Mcp-Session-Id`」
 * 的**合法客户端**凭其在 `initialize` 里的自报名保住身份（否则会被 41-S 方案 A 一律降为 `unknown`，
 * 连带丢掉气泡内联折叠档——用户口径「能内联就内联，做不到才用 HTML 页兜底」）。
 * 与方案 A 的区别只在「信什么」：A 只信有辨识度的 UA；B 额外信**已知产品名**这一类自报名。
 * 任意/探测名（`verify-41r` 这种不在表里的）仍判否——既不覆盖别人的记录，也不会被归并出来。
 * 残留（诚实声明）：同一条通用 UA 键上，若已登记某已知产品，则后续「不带会话头、同 UA」的调用
 * 会被归并成那个产品（本机主要就是 Qoder 宿主一家用 `node`，风险有限；彻底消除需客户端回传会话头，属方案 C）。
 */
const TRUSTED_CLIENT_SELF_IDS = new Set([
  'qoder', 'qoder-cn', 'qoder-desktop-mcp-host', 'claude', 'claude-code', 'codex', 'cursor',
  'gemini', 'gemini-cli', 'qwen', 'qwen-code', 'trae', 'trae-cn', 'workbuddy',
  'zcode', 'deepseek', 'deepseek-harness', 'dsh-mcp-client',
]);
export function isTrustedClientSelfName(client: string | undefined): boolean {
  if (!client) return false;
  const seg = client.split('/')[0].trim().toLowerCase();
  return TRUSTED_CLIENT_SELF_IDS.has(seg);
}

/** 批次41-X：显式身份请求头名。一键接入会把本客户端的规范 id 写进这个头，
 *  于是每次调用都自带身份，不再依赖「同 UA 最近一次 initialize 的自报名」归并（41-S 方案 B 的残留串号）。 */
export const MCP_CLIENT_HEADER = 'x-memagent-client';

/** 允许进字符集之外的头值一律不采信（防把控制字符/超长串写进审计）。 */
const CLIENT_HEADER_VALUE_RE = /^[A-Za-z0-9 ._:/@+-]{1,64}$/;

/**
 * 批次41-X（方案 C）：从显式身份头取调用方身份。
 * 与 UA 归并的区别：这是**每次请求自己声明**的，不共用任何键，因此不存在「甲的调用记成乙」。
 * 仍是自报（不是鉴权，鉴权归令牌）：它只影响「这次调用记在谁名下 + 给哪一档展示格式」，
 * 冒充它拿不到额外数据。取不到/非法值 → undefined，交回原有 会话头 → UA → UA 识别 链，绝不因此拒服务。
 */
export function clientFromExplicitHeader(raw: string | string[] | undefined): string | undefined {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== 'string') return undefined;
  const label = normalizeClientLabel(value);
  if (!label || !CLIENT_HEADER_VALUE_RE.test(label)) return undefined;
  return label;
}

/** 2026-11-12（T8）能力声明头：客户端显式声明「我的气泡能渲染折叠」。
 *  为什么需要它：白名单只能收**已实测**渲染 `<details>` 的客户端（DSH 两次实测把标签露成文本，
 *  所以默认 fail-safe）；新客户端 / 自研 agent 不可能都等我们去实测一遍 →
 *  由客户端或接入配置自己声明 `X-Memagent-Render: fold`，一次配置即吃到与 Qoder 相同的折叠档。
 *  取值：fold / html / details / 1 / true（逗号分隔多值时任一命中即可），其余值忽略。 */
export const MCP_RENDER_HEADER = 'x-memagent-render';

export function clientDeclaresFold(raw: string | string[] | undefined): boolean {
  const value = Array.isArray(raw) ? raw.join(',') : raw;
  if (typeof value !== 'string' || !value.trim()) return false;
  return value.split(',').some((part) => {
    const s = part.trim().toLowerCase();
    return s === 'fold' || s === 'html' || s === 'details' || s === '1' || s === 'true';
  });
}

/** 2026-11-29：`X-Memagent-Render: fold-flat` —— 「能折叠，但只支持一层」。
 *  实测背景：SCNet 桌面端把气泡里的**嵌套** `<details>` 提升成与外层同级的独立折叠行，
 *  四段（项目背景/命中记忆/Token/费用）看起来跑到了卡片之外。声明本值后服务端仍下发气泡档，
 *  但四段改为卡内小节（`<p><strong>` + `<ul>`），全程只有一层折叠。
 *  取值：fold-flat / flat（逗号分隔多值时任一命中即可）；声明即视为同时声明了 fold。 */
export function clientDeclaresFlatFold(raw: string | string[] | undefined): boolean {
  const value = Array.isArray(raw) ? raw.join(',') : raw;
  if (typeof value !== 'string' || !value.trim()) return false;
  return value.split(',').some((part) => {
    const s = part.trim().toLowerCase();
    return s === 'fold-flat' || s === 'flat';
  });
}

/** C 方案：严格首步召回门禁的显式声明头。
 *  服务端 opts.strictRecallGate 为全局开关（主进程注入），此头让单个客户端/单次请求也能自证要求严格门禁。
 *  取值 strict / 1 / true；其它值忽略（默认关闭，老客户端逐字不变）。 */
export const MCP_STRICT_GATE_HEADER = 'x-memagent-recall-gate';

export function clientDeclaresStrictGate(raw: string | string[] | undefined): boolean {
  const value = Array.isArray(raw) ? raw.join(',') : raw;
  if (typeof value !== 'string' || !value.trim()) return false;
  return value.split(',').some((part) => {
    const s = part.trim().toLowerCase();
    return s === 'strict' || s === '1' || s === 'true';
  });
}

export interface McpHttpOptions {
  storage?: StorageBackend;
  /** T4（2026-12-04）hybrid 召回注入（装配层构造；缺省 = 单路 hash 逐字不变） */
  hybrid?: HybridRecallOptions;
  /** L0 写密钥端口（主进程 L0Vault）；缺省 → 写入诚实报 E_L0_LOCKED */
  l0?: L0Port;
  /** L0-first 拦截标记写入口：质量门拦截条目以 bak_* 键落主 L0 库；缺省 = 旧行为（只写审计） */
  l0Backup?: { put(mem_id: string, blob: import('./l0Store.ts').L0Blob): Promise<void> };
  port?: number;
  host?: string;
  /** RISK-05（批次156）：慢速连接超时（毫秒），缺省与 home/agentOnboard 同口径 30000/60000/5000 */
  headersTimeoutMs?: number;
  requestTimeoutMs?: number;
  keepAliveTimeoutMs?: number;
  /** 必填：访问令牌（Authorization: Bearer / x-mcp-token） */
  token: string;
  /** 会话租户（客户端不得越过该 user_id）；缺省本机单用户。D6-4 起为**引导令牌**的账户；
   *  库令牌（tokenStore 签发）按各自记录解析账户。 */
  account?: McpAccount;
  /** D6-4 令牌代理：受限令牌库（缺省无库 = 仅引导令牌可用，现状行为不变） */
  tokenStore?: TokenStorePort;
  /** 批次45-B3：成员 API 密钥库（apk_）——鉴权链第三环；缺省未装配 = 仅引导/令牌库可用（现状不变） */
  memberStore?: MemberStorePort;
  /** 请求体上限（字节），缺省 1 MiB */
  maxBodyBytes?: number;
  /**
   * 批次33-C：明细页访问回调（供主进程落一条动作日志，只给命中/未命中，不含 id 与正文）。
   * 缺省不记——内核/审计里没有明细正文，页面内容也绝不写进数据根。
   */
  onViewDetail?: (outcome: 'ok' | 'miss', detail?: { recall_id: string; memIds: string[] }) => void;
  /** 批次44-D4：pending 队列存储端口；缺省内存实现，桌面建议注入 FilePendingStore */
  pending?: PendingStore;
  /** 批次44-D5-2：是否放行 manage_memory(action=delete)；缺省读环境变量 MCP_ALLOW_DELETE=1 */
  allowDelete?: boolean;
  /** 第一轮个人记忆：召回准入读同一独立存储（缺省 = 不追加个人条目，行为不变） */
  personal?: PersonalMemoryStore;
  /**
   * C 方案：严格首步召回门禁全局开关。缺省 false = 批次47 原行为逐字不变
   * （只硬拦写入/治理类工具，读类只软提醒）。开启后，可靠会话未召回时**所有**非 recall 工具都硬拦。
   * 只影响带 Mcp-Session-Id 的可靠会话；无会话头一律不硬拦（防 §9 跨客户端串号误杀）。
   * 批次62 UI 开关：可传**求值函数**，由主进程在每次请求时读当前 UI 设置，切换即时生效、无需重启；
   * 传布尔值时行为与批次62 之前逐字一致（既有测试与老客户端零影响）。
   */
  strictRecallGate?: boolean | (() => boolean);
  /**
   * 强制召回钩子的状态文件绝对路径（recall_hook_status 用）。
   * 缺省走 hookStatusFilePath()；主进程应显式传 join(USER_DATA, HOOK_STATUS_FILE)，
   * 保证 MCP 读的和钩子写的是同一个文件（否则会误报 never_ran）。
   */
  hookStatusFile?: string;
  /**
   * 第四层·轮级放行（2026-11-17 用户明确）：把「是否已召回」从**会话级**收紧到**轮级**。
   * 缺省 false = 会话级（批次47/62 行为逐字不变，既有测试与老客户端零影响）。
   * 开启后：每次用户提问都由钩子账本追加一行，时间为本轮起点；只有当本会话的召回时间
   * **晚于**账本里最近一轮的时间戳时才算「本轮已召回」，否则照样硬拦。
   * 可传求值函数（同 strictRecallGate），由主进程按运行时配置决定。
   */
  roundScopedRecall?: boolean | (() => boolean);
  /**
   * 「钩子账本最近一轮」的时间戳读取器（ms，读不到返回 null）。缺省读本机
   * `recall-hook-log.jsonl` 尾部；单测注入桩函数，避免读到真实用户账本导致结果不稳定。
   */
  latestRoundAt?: () => Promise<number | null>;
  /** R3：Reflect 真实模型 accessor；每次调用现取以匹配配置热替换，缺省 null */
  reflectionProvider?: () => LlmProvider | null | undefined;
  /**
   * 批次91（2026-12-12）：质量门「模型判定」注入点。
   * MCP 内核的 llm 是显式 stub（写入只落 L1），语义判定必须借宿主网关；
   * 缺省不注入 = 判定层如实 unavailable（fail-open，规则门照旧生效）。
   */
  gateJudge?: { llm?: LlmProvider; model?: string; maxChars?: number; timeoutMs?: number };
  gateConfig?: Partial<{ mode: 'off' | 'observe' | 'block'; minConfidence: number; maxChars: number; timeoutMs: number; sensitiveScan: boolean }>;
  /** S5-H15：反思完成通知端口（主进程 outbox + webhook）；缺省不通知 */
  reflectNotify?: import('./reflectionNotify.ts').ReflectNotifyPort;
  /** Phase 2：会话存储（跨 Agent 会话共享）；缺省未装配时四个会话工具明确报错 */
  sessionStore?: SessionStore;
  /** 跨 Agent 共享投影：数据根绝对路径；缺省 = 五个 share_* 工具如实报未配置 */
  shareRoot?: string;
  /**
   * ECHO-LOOP v2（E0）：数据根绝对路径——读写 `config/agent-profiles/` 能力档案。
   * 缺省 = 不读档案，判档只用能力声明与种子（单测 / 纯内核场景行为与改造前一致）。
   */
  dataRoot?: string;
  /**
   * 生命周期执行器落盘（2026-11-30）：outbox JSONL 绝对路径。
   * 缺省 = 不装配 → lifecycle_op(action=outbox) 如实回 available:false，apply 照常执行但不入队。
   */
  lifecycleOutboxFile?: string;
  /** 审批 HMAC 密钥文件（keys/lifecycle-approval.key）。缺省 = 未配置 → approve 只能出 unsigned，apply 不强制验签 */
  lifecycleApprovalKeyFile?: string;
  /** S3-4：启动对账结果回调（有 pending 才回；调用方负责落日志，本模块不打印） */
  onLifecycleReconcile?: (r: { processed: number; failed: number; resumed: number }) => void;
}

export interface McpHttpHandle {
  /** 监听就绪后的实际端口（port:0 时由系统分配） */
  ready: Promise<number>;
  stop: () => void;
}

const DEFAULT_MAX_BODY_BYTES = 1024 * 1024;

/** 批次47（L2）：受「首步召回」硬门禁约束的写入/治理类工具（读类与 recall 自身不在内）。
 *  可靠会话（带 Mcp-Session-Id）尚未召回即调用它们 → 服务端硬拦；读类只软提醒，不硬拦。 */
const WRITE_GATE_TOOLS = new Set([
  'write_memory', 'manage_memory', 'feedback', 'gc_report', 'create_project', 'mint_token',
  // 2026-11-30：lifecycle_op 可写（approve/apply），不在首步召回后不放行
  'lifecycle_op',
  // Phase 2：share_session 会改可见性/归档，属于写操作
  'share_session',
  // P1：forget_session 删除轮次/摘要，属于不可逆写操作
  'forget_session',
  // 跨 Agent 共享（2026-12-07）：写回 / 重导出 / 导入都会改状态
  'share_write', 'share_export', 'share_import',
]);

/** 召回等价入口：handoff_context 自带项目背景/决策/证据，可直接作为首步调用。 */
const RECALL_EQUIVALENT_TOOLS = new Set(['recall_memory', 'handoff_context']);

/** 就地标注 [n] 的统一硬规则（2026-12-20 用户拍板「必须就地标 [n]」）。
 *  真因：Stop 钩子 auto_feedback.mjs 的 extractNRefs 只认正文 [n] 并提交 implicit 弱信号；
 *  正文不写 [n] 就 pass:no-refs 空跑。富媒体宿主走 compact 档但 display.card.hits[].index
 *  已带编号，照样必须标；只有纯文本 compact（无依据段）才不得凭空标。 */
const RAG_CITE_RULE = '**【RAG 就地引用·硬性】正文里凡采用本次召回的某条命中作为事实依据，必须在该事实句末就地标注 [n]**（n 取本次依据段的编号：富媒体卡取 display.card.hits[].index，明细档取「🎯 本次用上的依据」编号）；编号必须存在于本次返回，不得编造编号，hits=0 或未采用任何命中时不得标。这是回执/隐式反馈的唯一信号源，不写正文 [n] 钩子就 pass:no-refs 空跑。';

/** 结果末块：模型未必读 initialize.instructions，这里再要求一次展示方式。
 *  bubble-details（Qoder / fold 自证客户端）是真 <details>/<summary> 气泡，summary 不含 ▶ 且数字直连本次召回；
 *  其余三档是零 HTML 的纯 Markdown，摘要行首保留 ▶ + ⚙ 模式段，display.line 单行兜底同源。
 *  四档统一要求正文就地标注 [n]（RAG_CITE_RULE；纯文本 compact 无依据段则不得凭空标）、不得编造编号、不预展开；
 *  WorkBuddy/CodeBuddy 等富媒体宿主走 markdown-compact + display.card + show_widget 组件卡，不输出 HTML 文本标签。 */
export function recallEchoNote(mode: RecallDisplayMode, cardRender: 'auto' | 'widget' | null = null): string {
  // 2026-11-29 用户纠偏：富媒体宿主 display.card 非 null 时，模型再输出一行文本摘要就是重复。
  // 旧文案同时要求「原样输出 display.markdown」和「二选一出卡」，轻量模型稳定执行前者 → 卡片上方永远多一行。
  // 富媒体分支提到最前，写成唯一口径、不再出现「原样输出」的相反要求；
  // 两种出卡方式分开写明，避免把 WorkBuddy/CodeBuddy 的 show_widget 一并禁掉。
  if (cardRender) {
    const how = cardRender === 'auto'
      ? '折叠卡已由宿主本地插件自动渲染在回答末尾，不要调用任何出卡工具'
      : '**必须调用 show_widget 工具**渲染那张默认收起的折叠卡（本轮 transcript 必须出现 show_widget 调用才算完成回显）';
    const widgetNote = cardRender === 'widget'
      // 2026-11-30 根治「卡片每次都变」：服务端下发固定 widget_code，模型原样传，禁止手写样式。
      ? '**【最高优先·固定卡模板】把 display.card.widget_code 的值原样传入 show_widget 的 widget_code 参数，一个字符都不要改、不要手写 HTML/CSS、不要自行增删段落或换图标**——该模板由服务端生成、结构恒定，是根治卡片每次变形的唯一方式；本轮所有字段数字已在模板里填好，不得重算或替换。'
        + '**【出卡顺序·根治重复输出】卡在末尾是目标，但 agent loop 里工具返回后运行时**必然再要一条 assistant 消息**——旧口径「show_widget 之后不得再输出任何文字」结构上做不到，模型只好把整段正文重写一遍，于是正文渲染两次（2026-12-06 实测「卡前 3053 字 / 卡后 3051 字」）。按下面唯一形态执行：① 正文一次性写完（含复盘、沉淀、🔎 凭证行）；② 调用 show_widget 出卡，固定模板原样传；③ 出卡后若运行时仍要一条消息，**只给空内容，一个字都不要写**——严禁重写正文、严禁追加「卡片已输出 / 卡后零文字」这类确认语、严禁为回显纠偏重写整条回答。若该宿主不接受空消息，则改为「先出卡（卡前零正文）→ 正文一次写完 → 结束」，同样绝不允许同一段正文出现两次（Stop 钩子按「卡前卡后重复」判定违规）。**'
      : '';
    return '【展示要求·卡片即回显·只出卡不出文本】本次 display.card 非 null。'
      + how + '。' + widgetNote
      + '**不要输出任何文本摘要行、不要原样输出 display.markdown、不要自行补写或展开明细**；'
      + '正文照常写，正文结束后不要再追加任何回显文本。'
      + RAG_CITE_RULE
      + RECALL_SOURCE_BOUNDARY + RECALL_FACT_QUALITY_NOTE;
  }
  const keep = '数字与金额不得改写、省略或补全。';
  const noRebuild = '【仅非富媒体宿主适用】不得按「摘要行」的行数自行重建 display.markdown：行首的黑三角 ▶ 与「⚙ 模式（如「自动（事实优先）」）」段是本次结果的一部分，必须随整段原样输出、不得省略（会话视图显示「⚙ 会话」时仍有 ▶）；';
  /** 2026-11-21 用户口径：摘要恒为**一整行**，行首 ▶ 黑三角 + ⚙ 模式，告警内联行尾 */
  const summaryShape = '**一整行**加粗摘要（固定五段）：行首「▶ ⚙ 模式」，模式必须显示具体模式，如「自动（事实优先）」「手动（事实优先）」「会话」；接着「🎯 命中 N 条 ｜ 📎 背景 N 条 ｜ ⚡ 本次注入 …t（¥…） ｜ 📅 今日消费 …t（¥…）」（命中用 🎯、背景用 📎，二者一一对应；只报条数，零命中写「命中 0 条」），告警短版（⚠ …）内联在行尾；金额缺失时显示「不可核算」，不得补 0';
  const noHtml = '**文本里不要输出任何 HTML 标签**（折叠标签、高亮标签等一律不用）：黑三角 ▶ 只是纯文本标记，真正的折叠展开由客户端气泡卡承载；';
  const bubbleCard = '【富媒体宿主回显·卡片即回显】WorkBuddy / CodeBuddy 桌面端等 **display.card 非 null** 的宿主——'
    + '2026-12-04 用户终裁：WorkBuddy 必出卡、卡后零文字；它不吃 HTML 仅指文本通道，不影响组件卡。'
    + '本次召回回显**只用一张默认收起的折叠卡承载**，回答里**不要再原样输出那行 `⚙ 模式 …` 文本摘要**（红框位置由卡片独占，文本行与卡片二选一、绝不并存）。'
    + '**必须且只调用 show_widget 工具渲染这张卡**（本轮 transcript 必须出现 show_widget 调用才算完成回显，只输出文本摘要行不算出卡）。**最高优先级：display.card 非 null 的宿主（如 CodeBuddy）下，本文内所有「原样输出 display.markdown 文本摘要行 / ▶ 黑三角行」的要求一律不适用，不得与卡片并存。**卡片放在回答末尾的召回回显区（不要插在正文中间）：'
    + '**卡片标题压成 2 行、不要大黑三角 ▶、用小箭头（▸/▾）标示可展开，箭头要放大到清晰可见**（默认小箭头太小看不清）；'
    + '**标题固定排成两行，各项分区明确**：第一行 = ⚙ 模式（含具体模式，如「自动（事实优先）」） ｜ 🎯 命中 N 条 ｜ 📎 背景 N 条 ｜ ⚡ 本次注入 …t（¥…） ｜ 📅 今日消费 …t（¥…），**在行尾紧跟灰色小字「点击查阅详细内容」**（不要另起一行）；第二行只在有告警时放 ⚠ 短版；各项取自 display.line 并去掉行首 ▶；'
    + '**卡片之后不要再输出任何文字**——不写「卡片已作为会话最后一条内容输出」这类括注/说明，卡片必须是本次回答的最后一条内容；'
    + '**富媒体宿主另有结构化字段 display.card（非 null 时）**：含 titleLine1 / titleLine2 / hint / mode / summary / background / hits / basis / secondary（次模式参考内容，null 不渲染，展开区放在各明细段之前）/ warnings / snapshot_hash / observed_at / token_quality / cost_quality，**直接按这些字段渲染卡片，不要自己从 display.line 拆字符串、也不要重算数字**；display.card 为 null 时只能如实降级，不得从摘要行补数或复用其它会话的最近结果。'
    + '**卡片 hits 每条含 feedback_hint（反馈入口提示）与 reinforce_count（累计被用户确认/强化次数，无则不显示）**：把 feedback_hint 里的 N 替换为该条 [n] 编号后逐条渲染；用户按提示回复「N 有用 / N 没用」后，用 feedback 工具提交（明确表态用普通 confirm/reject；agent 自己采信了 [n] 也可在同轮提交一次 implicit=true 的弱信号，幂等去重、不会重复计分）。'
    + '**支持会话按钮且 display.card 非 null 的宿主（如 CodeBuddy 桌面端）应把反馈提示升级为交互按钮**：每条命中渲染「N 有用 ↗」「N 没用 ↗」小按钮，点击经宿主 sendPrompt 类机制把该文案作为用户消息发出（Agent 收到后调 feedback 提交，幂等去重）；无按钮能力的宿主保留文字提示，不要伪造按钮。'
    + RECALL_FEEDBACK_FAST_NOTE
    + '**展开后必须能同时查到汇总与明细**：展开区最顶部先放一行召回模式——取 display.card.mode（如「⚙ 模式：自动（分流建议极简 · 本轮按默认口径执行）」），这是本次生效模式的完整分流依据，标题第一行只有简称、展开区必须补上完整口径；mode 为 null（会话视图）时不渲染这一行；紧接其下放「📊 本次召回统计汇总」（四行，含 Token 与费用数字）；'
    + '明细按用户指定的固定顺序 📎 项目背景（**逐条独立成行**，每条含类别与正文片段，不压缩成一整段）→ 💠 命中记忆 → 🎯 本次用上的依据（每条含 [n]、层级/相关度、🎯 命中词、正文片段）→ ⚠ 证据不足（仅真有告警时出现，放在最后）；'
    + noHtml + '卡内正文只能取自本次工具返回，不得编造、不得改写数字，也不要在文本里写任何明细页链接。'
    + '宿主没有卡片/折叠面板能力时忽略本条，按纯文本方式输出即可；**`display.card` 为 null 的宿主一律按纯文本档输出下发的那段 markdown；WorkBuddy 已属富媒体宿主、不在此列，必须出卡**。';
  const citeFull = RAG_CITE_RULE;
  const citeCompact = '**【RAG 就地引用·硬性】**本次摘要行不含 [n] 编号（纯文本档）：正文若未看到依据段，不得凭空标注编号；要先让用户说「看明细」，用同一 query 再调用 recall_memory 并置 detail=true，按那次返回的「🎯 本次用上的依据」编号就地标注 [n]，不得编造编号。富媒体宿主有 display.card.hits[].index 编号的，按 RAG_CITE_RULE 必须就地标 [n]，本条不豁免；'
  if (mode === 'bubble-details') {
    // 2026-11-26 气泡档：markdown 里是真 <details>/<summary>，模型必须原样保留，不得转义或包进代码块。
    return '【展示要求·气泡折叠档】本次服务端下发的是**真 HTML 折叠块**（<details>/<summary>）：'
      + '把上一条 display.markdown 整段原样输出到最终回答末尾，**不得删除、改写或转义其中的 <details>/<summary> 标签**——'
      + '它们就是折叠气泡本身，客户端会渲染成默认收起、点击展开的气泡；也不要加 ```html 代码围栏把标签变成纯文本。'
      + '气泡 summary 已由服务端按本次真实召回数据生成，形如「🧠 Memory ｜ ⚙ 模式：自动 ｜ 命中 …」，不含黑三角 ▶；不得自行添加 ▶ 或重写其中（包括模式段）的内容。'
      + '气泡内（summary 之外）是「📊 本次召回统计汇总」+「🎯 本次用上的依据」[n] + 四段二级折叠。'
      // 2026-11-30：卡内卡外都不出链接（卡内会被顶成链接预览、卡不显示；卡后链接实机也有问题），用户拍板整条零链接。
      + '本段**不得出现任何 `<a>` 链接**（卡内、卡后都不行）：宿主一看到链接就整条改按链接预览渲染，折叠卡直接不显示。明细页地址只在 display.detail_url 字段里，**不要写进正文、也不要补一行卡后链接**。'
      + citeFull + keep + RECALL_SOURCE_BOUNDARY + RECALL_FACT_QUALITY_NOTE;
  }
  if (mode === 'html-details') {
    return '【展示要求】本次是可折叠档：把上一条 display.markdown 整段原样输出到最终回答末尾。'
      + `摘要行以黑三角 ▶ 开头（${summaryShape}），`
      + '其后依次是「📊 本次召回统计汇总」、「🎯 本次用上的依据」[n] 编号列表，以及 📎 项目背景 / 💠 命中记忆 / ⚡ Token 用量 / 💰 省钱与费用四段加粗标题平铺（告警段仅在真有告警时出现）。'
      + noRebuild + citeFull + bubbleCard
      + '不要替用户预先展开明细、不要给回答添加 HTML 标签、不要自行补写命中条目或明细。'
      + '若客户端不能承载气泡折叠卡，改为单独一行原样输出 display.line（以 ▶ 开头的提示行，随后是 ⚙ 模式，必须显示具体模式如「自动（事实优先）」，不得省略）；两种情况均适用：' + keep
      + RECALL_SOURCE_BOUNDARY + RECALL_FACT_QUALITY_NOTE;
  }
  if (mode === 'markdown-full') {
    return '【展示要求】本次是 detail=true 的明细返回：把上一条 display.markdown 整段原样输出到最终回答末尾，不要给回答添加任何 HTML 标签。'
      + `结构是${summaryShape} +「📊 本次召回统计汇总」+「🎯 本次用上的依据」[n] 编号列表 + 📎 项目背景 / 💠 命中记忆 / ⚡ Token 用量 / 💰 省钱与费用四个加粗小节。`
      + noRebuild + citeFull + bubbleCard + '禁止自行补写或预先展开明细。' + keep + RECALL_SOURCE_BOUNDARY + RECALL_FACT_QUALITY_NOTE;
  }
  return '【展示要求】本次按「默认收起 + 点击展开」下发——**富媒体宿主与纯文本宿主二选一，绝不并存**：'
    + bubbleCard
    + '【纯文本宿主回退】宿主确实没有组件卡片/折叠面板能力时，才把上一条 display.markdown 单行原样输出到回答末尾的召回回显区——'
    + `它**只有一整行摘要**（${summaryShape}），没有第二行、没有明细页链接、也没有任何提示语，输出的文本必须与此完全一致，不要多加一行；`
    + '有组件能力的宿主不要走这条回退、更不要同时输出文本行与卡片。'
    + citeCompact
    + '禁止自行补写命中条目、项目背景、Token 或费用明细，禁止编造 URL 或明细页链接，也禁止替用户预先展开（不要因为觉得『这样更完整』而调用 detail=true）。'
    + '只有用户在聊天里明确要看明细时，才用同一个 query 再调用 recall_memory 并置 detail=true，然后按明细档展示。'
    + keep + RECALL_SOURCE_BOUNDARY + RECALL_FACT_QUALITY_NOTE;
}

class InvalidRpcRequestError extends Error {}

function sendRpcError(res: ServerResponse, code: number, message: string, id: string | number | null = null): void {
  if (res.headersSent || res.writableEnded) return;
  res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }));
}

function rpcErrorId(payload: Record<string, unknown>): string | number | null {
  const id = payload.id;
  return typeof id === 'string' || typeof id === 'number' ? id : null;
}

/** 启动标准 MCP streamable-http 服务器 */
export function runMcpHttpServer(opts: McpHttpOptions): McpHttpHandle {
  const { port = 8204, host = '127.0.0.1', maxBodyBytes = DEFAULT_MAX_BODY_BYTES } = opts;
  const token = assertMcpToken(opts.token);
  const account = opts.account ?? DEFAULT_MCP_ACCOUNT;
  const storage = opts.storage ?? new InMemoryStorage();
  // 批次44-D5-2：delete 门禁在启动时定一次，两端同判据（显式注入 > 环境变量）
  const allowDelete = opts.allowDelete ?? deleteAllowed();
  const sharedPending = opts.pending ?? new MemoryPendingStore();
  const agentCache = new Map<string, ReturnType<typeof createMemAgent>>();
  const agentFor = (acct: McpAccount): ReturnType<typeof createMemAgent> => {
    // 身份维度必须全部入键：同租户/同用户但令牌 scope 或内核账号不同时，不能复用同一 agent。
    const scopeKey = [...(acct.scope_project_ids ?? [])].sort().join(',');
    const key = `${acct.enterprise_id || 'e1'}/${acct.team_id || 't1'}/${acct.user_id}/${acct.is_admin === true ? 'admin' : 'member'}/${acct.kernel_user_id ?? ''}/${scopeKey}`;
    const cached = agentCache.get(key);
    if (cached) return cached;
    const agent = createMemAgent({
      form: 'desktop',
      account: acct,
      // 显式 stub 装配点：MCP HTTP 写入只落 L1
      llm: new FakeLlmProvider(),
      vector: new JsVectorBackend(),
      // 非 admin 在存储读取边界应用租户/用户过滤；内核写入仍使用当前 acct。
      storage: scopedStorageForAccount(storage, acct),
      l0: opts.l0,
      l0Backup: opts.l0Backup,
      pending: sharedPending,
      personal: opts.personal,
      hybrid: opts.hybrid,
      // 批次91：质量门模型判定器（本内核 llm 是 stub，判定借宿主网关注入的那一份）
      gateJudge: opts.gateJudge,
      gateConfig: opts.gateConfig,
      sessionRefResolver: (ref) => opts.sessionStore?.resolveSessionRef(ref) ?? null,
    });
    agentCache.set(key, agent);
    if (agentCache.size > 64) {
      const oldest = agentCache.keys().next().value;
      if (oldest) agentCache.delete(oldest);
    }
    return agent;
  };
  // 工具调用统一走 agentFor(acct)；此处预热引导账户，保持启动即发现配置/存储问题。
  agentFor(account);

  /** 会话 → 调用方（批次15：initialize.clientInfo 自报）；客户端不维护会话时用 UA 兜底 */
  const clientBySession = new Map<string, string>();
  /** P2-4：服务端签发的会话 → 绑定指纹（令牌哈希 + 租户身份）。
   *  客户端自报的 Mcp-Session-Id 只有在本表命中且指纹一致时才算「可靠会话」，
   *  否则不继承任何召回状态/调用方归因（防伪造「已召回」与污染 client 审计）。 */
  const bindingBySession = new Map<string, string>();
  /**
   * 批次47（L2）+ 第四层（2026-11-17）+ 2026-12-06 归因改造：
   * 归因键 → **最近一次调用 recall_memory 的时间戳**。
   * 只跟踪「带 Mcp-Session-Id 的可靠会话」——会话身份由服务端在 initialize 时签发并关联（协议级，不依赖客户端配置），
   * 因此对标准 MCP 客户端身份可靠；不带会话头的 UA 兜底请求一律按「不可靠」处理（只软提醒、不硬拦，防 §9 串号误杀）。
   *
   * 为什么从布尔改成时间戳：布尔是会话级口径——一次召回就把整个会话解锁，之后每一轮都放行，
   * 硬拦截等于形同虚设。存时间戳才能和「钩子账本里最近一轮的起点」比大小，判出「本轮有没有召回」。
   *
   * 为什么 key 从 sid 换成 actor（2026-12-06）：富媒体宿主每次 tools/call 重建 Mcp-Session-Id，
   * 用 sid 作 key 会让「recall 记在 sid-A、write 落在 sid-B」→ 明明召回过却被硬拦。
   * 改成 client（显式身份头优先）+ 租户三元组 + 轮起点：同一宿主同一用户跨 sid 共享召回状态，
   * 不同 client / 不同 user 仍严格隔离，硬拦强度不变（不降级软提醒）。
   * roundAt 为 null（账本读不到）时带 'session' 后缀 → 退化为进程内会话级，不跨轮误放行。
   */
  const recallAtByActor = new Map<string, number>();
  /**
   * 只有声明了 X-Memagent-Client 显式身份头的宿主才启用跨 sid 归因。
   * 未声明的客户端一律退回 sid（既有行为逐字不变，A 闸门零回归）。
   */
  const actorKey = (attributionClient: string | undefined, acct: McpAccount, sid: string, roundAt: number | null): string =>
    attributionClient
      ? ['actor', attributionClient, acct.enterprise_id, acct.team_id, acct.user_id, roundAt ?? 'session'].join('\u0000')
      : ['sid', sid].join('\u0000');
  /** 轮级开关（可传求值函数，与 strictRecallGate 同法） */
  const roundScoped = (): boolean => {
    const v = opts.roundScopedRecall;
    return typeof v === 'function' ? v() === true : v === true;
  };
  /**
   * 读「钩子账本里最近一轮」的起点（ms）。
   * 刻意**不做缓存**：只读文件尾部 8KB 本身很便宜，而缓存会带来一个更糟的失败模式——
   * 新一轮刚开始时读到上一轮的旧时间戳 → 把「本轮没召回」误判成「已召回」，门禁又形同虚设。
   * 读不到（没装钩子 / 文件被删 / 解析失败）返回 null，调用方退回会话级。
   */
  const currentRoundAt = async (): Promise<number | null> => {
    try {
      const raw = await (opts.latestRoundAt ?? readLatestHookRoundAt)();
      return typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
    } catch {
      return null; // 读盘故障 → 退回会话级，绝不因为读不到账本就把工具全锁死
    }
  };
  /**
   * 批次47（L3-b）：会话 → 是否已发生过任意 tools/call（用于算「首调合规率」）。
   * 同样只跟踪可靠会话（带 sid）；不可靠会话按 UA 兜底无法可靠归因，session_id 记 'ua-fallback' 且仅作观察。
   */
  const calledBySession = new Map<string, boolean>();
  /** UA → 最近一次 initialize 的调用方（部分客户端每次请求不带 Mcp-Session-Id） */
  const clientByUa = new Map<string, string>();
  /**
   * 批次33-C：默认收起档的一次性明细页票据（id → 已渲染 HTML）。
   * 只在内存里，30 分钟过期、上限 200 条；不落数据根、不进审计，明细正文不外泄到 URL。
   */
  const detailTickets = new RecallDetailTickets<RecallDetailPayload>();
  /** 实际监听端口（port:0 时由系统分配）——明细页基址与 Host 校验都以它为准 */
  let servedPort = port;
  const detailBase = () => `http://${host}:${servedPort}`;
  /** P1-1：所有按会话记账的 Map 都封顶，防止令牌持有者用任意 Mcp-Session-Id 撑爆内存。 */
  const rememberSession = <V>(map: Map<string, V>, key: string, value: V): void => {
    map.delete(key);
    map.set(key, value);
    if (map.size > MAX_CLIENT_SESSIONS) {
      const oldest = map.keys().next().value;
      if (oldest !== undefined) map.delete(oldest);
    }
  };

  /** 执行单个 MCP 工具调用（tools/call 的参数 name + arguments）；text = 供聊天窗口回显的提示行。
   *  D6-4：acct = 本请求令牌解析出的会话账户（引导令牌 → 引导账户；库令牌 → 各自账户）。 */
  // 2026-11-30：生命周期 outbox（缺省不装配）。按请求现取一次即可，文件读写本身幂等。
  const lifecycleOutbox = opts.lifecycleOutboxFile
    ? new LifecycleOutbox(createFileOutboxIo(opts.lifecycleOutboxFile))
    : null;

  // S3-4：启动对账（批次S3）。上次进程在 enqueue 与 settle 之间崩掉时，pending 会留到下次启动：
  // 审计可证已 applied 的落 applied；其余保持 pending 并记录需人工重放，不静默丢弃。
  // 对账失败不阻断启动：pending 原样保留，下次启动再对。
  if (lifecycleOutbox) {
    void reconcilePendingOnRestart(lifecycleOutbox, async (entry) => {
      const rows = await storage.queryAudit({ action: 'lifecycle_op' });
      return rows.some((row) => {
        const detail = (row.detail ?? {}) as { status?: unknown; proposal?: { proposal_id?: string } };
        return String(detail.status ?? '') === 'applied' && detail.proposal?.proposal_id === entry.proposal_id;
      });
    }).then((r) => {
      if (r.processed > 0 || r.failed > 0) opts.onLifecycleReconcile?.(r);
    }).catch(() => { /* 对账失败不阻断启动 */ });
  }

  /** Phase 2：handoff/get_session 即时补规则摘要时落 session_summary 审计（不含正文）。 */
  const appendSessionSummaryAudit = async (acct: McpAccount, e: SessionSummaryAuditEvent): Promise<void> => {
    try {
      await storage.appendAudit({
        request_id: `req_sesssum_${ulid()}`,
        action: 'session_summary',
        ts: Date.now(),
        project_id: e.project_id,
        enterprise_id: acct.enterprise_id,
        team_id: acct.team_id,
        user_id: acct.user_id,
        detail: {
          session_id: e.session_id,
          source: e.source,
          version: e.version,
          ...(e.model ? { model: e.model } : {}),
          warnings_count: e.warnings_count,
        },
      });
    } catch { /* 审计失败不阻断 */ }
  };
  async function callTool(
    name: string, args: Record<string, unknown>, client: string, acct: McpAccount,
    renderFold = false, renderFoldFlat = false,
    /** ECHO-LOOP v2（E0）：能力声明 / 桥接会话轮次（来自请求头，非工具参数） */
    echoCtx?: { declaredCapabilities?: DeclaredCapabilities | null; sessionId?: string | null; turnId?: number | null },
  ): Promise<{ result: unknown; text?: string }> {
    const currentMa = agentFor(acct);
    const scopedStorage = storageForAccount(storage, acct);
    switch (name) {
      case 'recall_memory': {
        const out = await runRecallTool(currentMa, scopedStorage, args, undefined, client, acct, {
          tickets: detailTickets, base: detailBase(), renderFold, renderFoldFlat,
          declaredCapabilities: echoCtx?.declaredCapabilities ?? null,
          dataRoot: opts.dataRoot,
          sessionId: echoCtx?.sessionId ?? null,
          turnId: echoCtx?.turnId ?? null,
        });
        return { result: out.payload, text: out.text };
      }
      case 'reflect_memory': {
        const out = await runReflectTool(currentMa, scopedStorage, args, {
          provider: opts.reflectionProvider ?? (() => null),
          client,
          ...(opts.reflectNotify ? { notify: opts.reflectNotify } : {}),
        }, acct);
        return { result: out.payload, text: out.text };
      }
      case 'list_projects':
        // 隐式项目由记忆反推条数；必须走账户视图，否则会把其它租户在同一 project_id 的行
        // 计入 memories 计数（reviewer 2026-12-05 指出的规模泄露）。
        return { result: await runListProjectsTool(scopedStorage, acct) };
      case 'write_memory': {
        const p = args;
        if (!p.content || typeof p.content !== 'string') throw new Error('write_memory.content 必填');
        if (!p.project_id || typeof p.project_id !== 'string') throw new Error('write_memory.project_id 必填');
        // 三池可见性门禁（D6-2）：shared 恒可见 / user 仅 owner 或 admin / archive 仅 admin / general 按令牌 scope 列表
        if (!projectInScope(acct, p.project_id)) {
          throw new Error(`当前 MCP 令牌作用域不含项目 ${p.project_id}（三池可见性校验，D6-2）`);
        }
        // 租户闭包：客户端只能以会话身份写入，禁止冒用其它 user_id
        if (p.user_id !== undefined && String(p.user_id) !== acct.user_id) {
          throw new Error('write_memory.user_id 与会话租户不一致（禁止跨租户写入）');
        }
        const category = p.category ?? 'pitfall';
        if (!isCategory(category)) {
          throw new Error(`write_memory.category 非法：${String(category)}（允许：${CATEGORIES.join('/')}）`);
        }
        // A5（§7.1）：来源 agent 必须显式标识，禁止依赖默认 'mcp'
        const sa = typeof p.source_agent === 'string' ? p.source_agent.trim().toLowerCase() : '';
        if (!sa || sa === 'mcp') {
          throw new Error('write_memory.source_agent 必填且须显式标识来源 agent（禁止依赖默认 mcp，命名见 §7.1）');
        }
        // A4（§2.3）：扩展打分旋钮（可选；未传 → 记录不带该字段，scoreMemory 走默认 0.5）
        const { knobs, error: knobError } = parseWriteKnobs(p);
        if (knobError) throw new Error(knobError);
        const writeReq: MemReq & WriteKnobs = {
          content: p.content,
          category,
          project_id: p.project_id,
          user_id: acct.user_id,
          session_id: p.session_id ? String(p.session_id) : undefined,
          source_agent: sa,
          client,
          ...knobs,
        };
        // A3 / 批次44-D4：L0 锁定时不丢——暂存 pending 队列，解锁后自动重放落库。
        // 诚实降级：绝不伪造 mem_id，status=pending 明确表示「未落库」。
        let result: WriteResult;
        try {
          result = await currentMa.write(writeReq);
        } catch (e) {
          if (!isL0LockedError(e)) throw e;
          const pending_id = await currentMa.enqueuePending(writeReq);
          // 批次147：入队即写 pending_enqueue 审计——「到底入库没有」的对账凭据：
          // 只有 pending_enqueue = 暂存未入库；出现 pending_replay（带 mem_id）= 已入库。
          try {
            await scopedStorage.appendAudit({
              request_id: `req_pendenqueue_${ulid()}`, action: 'pending_enqueue',
              project_id: p.project_id, enterprise_id: acct.enterprise_id, team_id: acct.team_id,
              user_id: acct.user_id, ts: Date.now(),
              detail: { pending_id, content_chars: writeReq.content.length, source_agent: sa, reason: 'E_L0_LOCKED' },
            });
          } catch { /* 审计失败不影响入队回执 */ }
          return {
            result: {
              status: 'pending',
              pending_id,
              reason: 'E_L0_LOCKED',
              message: 'L0 写密钥未解锁：本次写入已暂存 pending 队列，解锁写密钥后由桌面端主进程自动重放入库。这不是写入成功，请勿据此认为已落库；是否入库以审计 pending_replay 为准。',
            },
          };
        }
        // 解锁后自动重放：本次写入成功（必然已解锁），顺带清空历史 pending 条目。
        // 批次148（RISK-04）：重放失败不得把已成功的写入变成错误响应（同 8202 口径）。
        const replay = await currentMa.flushPending().catch((e) => {
          console.warn('[mcp-http] 重放历史 pending 失败（本次写入已成功，不影响结果）', String((e as Error)?.message ?? e));
          return { flushed: 0, failed: 0, skipped: 0, deferred: 0 };
        });
        return { result: replay.flushed > 0 ? { ...result, replayed_pending: replay.flushed } : result };
      }
      case 'get_write_status': {
        // 批次44-D4：写前探锁 + 解锁态顺带重放历史 pending
        return { result: await currentMa.getWriteStatus() };
      }
      case 'recall_hook_status': {
        // 钩子健康度自检：读宿主侧钩子写的状态文件（只读本机文件，不碰记忆库）
        return { result: runHookStatusTool({ statusFilePath: opts.hookStatusFile }) };
      }
      case 'list_memories': {
        // 批次44-D5-1：治理盘点（与 TCP 共用 runListMemoriesTool）
        return { result: await runListMemoriesTool(scopedStorage, args, acct) };
      }
      case 'get_memory': {
        // 批次44-D5-1：按 mem_id 精确读（与 TCP 共用 runGetMemoryTool）
        return { result: await runGetMemoryTool(scopedStorage, args, acct) };
      }
      case 'feedback': {
        // 批次44-D5-2：用户反馈（与 TCP 共用 runFeedbackTool）；T2 把已解析的 client 落进 memory_op 审计
        return { result: await runFeedbackTool(currentMa, scopedStorage, args, acct, { client }) };
      }
      case 'manage_memory': {
        // 批次44-D5-2：单条生命周期治理（与 TCP 共用 runManageMemoryTool，delete 受同一门禁）
        // 2026-12-06：把已解析的 client 落进 memory_op 审计（与 feedback 同口径）
        return { result: await runManageMemoryTool(currentMa, scopedStorage, args, acct, { allowDelete, client }) };
      }
      case 'gc_report': {
        // 批次44-D5-3：遗忘周期报告（与 TCP 共用 runGcReportTool，默认 dry_run=true）
        // 批次61 GAP-3：同 TCP 端，附只读 Agent 侧聚合
        return { result: await runGcReportTool(currentMa, args, acct, { storage: scopedStorage }) };
      }
      case 'growth_evolve': {
        // 批次 B/C/D：自进化与场景画像（与 TCP 共用 runGrowthEvolveTool；status/profile 只读，adopt/policy 写配置）
        return { result: await runGrowthEvolveTool(scopedStorage, args, { form: 'desktop', account: acct }) };
      }
      case 'lifecycle_op': {
        // 2026-11-30：生命周期执行器对外暴露（plan 零写入 / approve 签名 / apply 执行 / outbox 只读）
        return {
          result: await runLifecycleOpTool(scopedStorage, args, acct, {
            outbox: lifecycleOutbox ?? undefined,
            approvalKeyFile: opts.lifecycleApprovalKeyFile,
          }),
        };
      }
      case 'create_project': {
        // D6-5：受管创建项目（管理员专属，与 TCP 共用 runCreateProjectTool）
        return { result: await runCreateProjectTool(storage, args, acct) };
      }
      case 'mint_token': {
        // D6-5：签发受限令牌（管理员专属，与 TCP 共用 runMintTokenTool；明文一次性回显）
        return { result: await runMintTokenTool(opts.tokenStore, args, acct) };
      }
      case 'get_preferences': {
        const p = args;
        if (!p.user_id || typeof p.user_id !== 'string') throw new Error('get_preferences.user_id 必填');
        // 租户闭包：只能读会话身份自己的偏好
        if (String(p.user_id) !== acct.user_id) {
          throw new Error('get_preferences.user_id 与会话租户不一致（禁止跨租户读取）');
        }
        const out: Pref[] = await currentMa.getPrefs(acct.user_id);
        // structuredContent 必须是 JSON 对象（MCP 规范），数组统一包一层 items
        return { result: { items: out } };
      }
      // ── Phase 2：跨 Agent 会话共享（两通道共用 mcpSessionTools） ──
      case 'list_sessions':
        return { result: await runListSessionsTool(opts.sessionStore, args, acct) };
      case 'get_session':
        return {
          result: await runGetSessionTool(opts.sessionStore, scopedStorage, args, acct, {
            onSummaryAudit: (e) => appendSessionSummaryAudit(acct, e),
          }),
        };
      case 'handoff_context': {
        const out = await runHandoffContextTool(opts.sessionStore, scopedStorage, args, acct, {
          client,
          onSummaryAudit: (e) => appendSessionSummaryAudit(acct, e),
        });
        return { result: out.pack, text: out.text };
      }
      case 'handoff_offer':
        return {
          result: await runHandoffOfferTool(opts.sessionStore, args, acct, {
            client,
            onSummaryAudit: (e) => appendSessionSummaryAudit(acct, e),
          }),
        };
      case 'handoff_take': {
        const out = await runHandoffTakeTool(opts.sessionStore, scopedStorage, args, acct, {
          client,
          onSummaryAudit: (e) => appendSessionSummaryAudit(acct, e),
        });
        return { result: out.pack, text: out.text };
      }
      case 'share_session':
        return { result: await runShareSessionTool(opts.sessionStore, scopedStorage, args, acct) };
      case 'forget_session':
        return { result: await runForgetSessionTool(opts.sessionStore, scopedStorage, args, acct) };
      // ── 跨 Agent 共享投影（2026-12-07）：只读/写回/导出/导入 ──
      case 'share_status':
      case 'share_read':
      case 'share_write':
      case 'share_export':
      case 'share_import':
        return {
          result: await dispatchShareTool(name, args, {
            root: opts.shareRoot,
            storage: scopedStorage,
            account: acct,
            write: async (input) => {
              const r = await currentMa.write({
                content: input.content,
                category: input.category,
                project_id: input.project_id,
                user_id: acct.user_id,
                source_agent: 'share',
                client,
              });
              return { mem_id: r.mem_id };
            },
          }),
        };
      default:
        throw new Error(`未知工具 ${name}`);
    }
  }

  /**
   * 批次47（L3-b）：合规审计。每次 tools/call 写一条 `mcp_call` 审计，记录会话首调是否命中 recall_memory，
   * 供算「首调合规率」（可靠会话 = 带 Mcp-Session-Id；不可靠会话 session_id 记 'ua-fallback'，仅作观察）。
   * 审计是 observability 而非关键路径：任何失败都吞掉，绝不阻断工具调用本身。
   */
  async function emitMcpCallAudit(
    toolName: string, reliable: boolean, firstCall: boolean, recalledBefore: boolean, sid: string,
    client: string, acct: McpAccount,
    /** 第四层：把「这次按什么口径判的」也写进审计——否则事后无法区分会话级与轮级 */
    round?: { roundScoped: boolean; roundAt: number | null; recallAt: number | null; actor?: string; actorAttribution?: boolean },
  ): Promise<void> {
    try {
      const record: AuditRecord = {
        request_id: ulid(),
        action: 'mcp_call',
        agent: client,
        user_id: acct.user_id,
        ts: Date.now(),
        detail: {
          // 2026-12-06（用户要求）：client 同步落 detail（审计页「客户端」列读 detail.client；
          // 记录级 agent 字段是首调合规口径，两者不混用）
          client,
          session_id: reliable ? sid : 'ua-fallback',
          reliable,
          first_call: reliable ? firstCall : false,
          recalled_before: reliable ? recalledBefore : false,
          tool: toolName,
          ...(round?.actorAttribution && round.actor
            ? {
              // 归因键只落脱敏哈希，禁止明文 client+user 进审计（脱敏红线）。
              actor_key_hash: createHash('sha256').update(round.actor, 'utf8').digest('hex').slice(0, 12),
              attribution: 'actor',
            }
            : { attribution: 'sid' }),
          ...(round?.roundScoped
            ? { round_scoped: true, round_at: round.roundAt, recall_at: round.recallAt }
            : {}),
        },
      };
      await storage.appendAudit(record);
    } catch {
      /* 审计失败吞掉，不影响主流程 */
    }
  }

  /**
   * P1-9 延迟分段埋点（MCP 侧）：内核 recall 的 latency_ms 只覆盖「纯管线」，而聊天里感受到的是
   * 端到端——还包含门禁读盘、工具分发、JSON 序列化、回显拼装。两段对不上时无法归因（隔离 A/B
   * 416.8→38.3ms vs 审计 p95 1983ms 就是这种情形），所以这里单独落一条 mcp_timing。
   * 只在 recall_memory 落，避免给 write/治理类调用制造审计噪音；失败吞掉不影响主流程。
   */
  async function emitTimingAudit(result: unknown, timing: Record<string, number>, client: string, acct: McpAccount): Promise<void> {
    try {
      const rid = (result as { request_id?: unknown }).request_id;
      const record: AuditRecord = {
        request_id: typeof rid === 'string' && rid ? rid : ulid(),
        action: 'mcp_timing',
        agent: client,
        user_id: acct.user_id,
        ts: Date.now(),
        detail: { ...timing },
      };
      await storage.appendAudit(record);
    } catch {
      /* 埋点失败绝不影响召回 */
    }
  }

  /** 处理一个 JSON-RPC 请求对象（MCP 单请求/单响应；不支持批量）
   *  @param incomingSid 本请求携带的 Mcp-Session-Id（空串 = 不带会话头，按 UA 兜底/不可靠处理）
   *  @param renderFold 本请求是否声明了折叠渲染能力（`X-Memagent-Render: fold`，T8）；只影响 recall 档位
   *  @param renderFoldFlat 本请求是否声明「只能折叠一层」（`X-Memagent-Render: fold-flat`，2026-11-29）；
   *         仍走气泡档，但四段不嵌套（SCNet 实测会把嵌套 `<details>` 提升为同级行） */
  async function handleRpc(
    req: Record<string, unknown>, client: string, acct: McpAccount, incomingSid: string,
    renderFold = false, strictGate = false, renderFoldFlat = false, attributionClient?: string,
    /** ECHO-LOOP v2（E0）：能力声明 + 桥接回执/会话/轮次（全部来自请求头） */
    echoCtx?: {
      declaredCapabilities?: DeclaredCapabilities | null; sessionId?: string | null;
      turnId?: number | null; receiptId?: string | null; recallId?: string | null;
    },
  ): Promise<Record<string, unknown>> {
    const method = String(req.method ?? '');
    const id = ('id' in req ? (req.id as number | string | null | undefined) : null) ?? null;
    const params = (req.params && typeof req.params === 'object' ? req.params : {}) as Record<string, unknown>;
    const base = { jsonrpc: '2.0', id };

    switch (method) {
      case 'initialize':
        return {
          ...base,
          result: {
            protocolVersion: PROTOCOL_VERSION,
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: 'memagent-mcp', version: '1.0.0' },
            // 批次11：MCP 指令下发（关键词触发召回 + 原样回显 display.line + 不编造金额）
            // C 方案：严格门禁开启时追加第 10 条声明；默认关闭 → 与原常量逐字相同。
            instructions: mcpInstructions(strictGate),
          },
        };
      case 'notifications/initialized':
      case 'notifications/cancelled':
        // HTTP 层已把「无 id 通知」静默处理；这里只兼容显式带 id 的旧客户端，按原 id 回包。
        return { ...base, result: {} };
      case 'tools/list':
        // 批次47（L1）：下发带「首步召回」前缀的工具清单，从工具元数据层把召回优先级顶到最高。
        // C 方案：严格门禁开启时，非 recall 工具描述追加「会被硬拦」声明；默认关闭 → 与原清单逐字相同。
        return { ...base, result: { tools: withRecallFirstNotes(strictGate) } };
      case 'tools/call': {
        // P1-9：端到端分段起点（门禁 → 工具执行 → 序列化/回显拼装）
        const tCallStart = Date.now();
        const name = String(params.name ?? '');
        const args = (params.arguments && typeof params.arguments === 'object' ? params.arguments : {}) as Record<string, unknown>;
        // ECHO-LOOP v2（E0）S9 前半：桥接在召回后的后续 tools/call 里带上回执头 → 记一次 turn_continued。
        // 幂等键 (receipt_id, kind, payload) 固定 → 同一回执不管后续调用多少次都只计一次；失败静默。
        if (echoCtx?.receiptId && echoCtx.receiptId.startsWith('rcp_')) {
          void consumeEchoReceipt(storageForAccount(storage, acct), {
            receipt_id: echoCtx.receiptId,
            // 回执 id 是 recall_id 的哈希、不可反推 → 桥接同时带 X-Memagent-Recall；
            // 缺它时服务端只会判 unknown_receipt（不猜、不扫全量账本）。
            ...(echoCtx.recallId ? { recall_id: echoCtx.recallId } : {}),
            kind: 'turn_continued',
            ...(echoCtx.sessionId ? { session_id: echoCtx.sessionId } : {}),
            ...(echoCtx.turnId !== null && echoCtx.turnId !== undefined ? { turn_id: echoCtx.turnId } : {}),
          }).catch(() => { /* 回执是旁路，绝不阻断工具调用 */ });
        }
        // 批次47（L2）：会话门禁。可靠会话（带 Mcp-Session-Id，服务端 initialize 签发并关联）尚未召回即调用
        // 写入/治理类工具 → 硬拦返回 MCP 错误；读类工具未召回只软提醒（追加提示、不拦截，保体验）；
        // 不带会话头的 UA 兜底请求一律按「不可靠」处理——只软提醒、不硬拦，防 §9 跨客户端串号误杀。
        const reliable = Boolean(incomingSid);
        /**
         * 第四层：轮级判定。
         *   会话级（默认）：本会话召回过一次就放行（批次47 原口径）。
         *   轮级（roundScopedRecall）：召回时间必须晚于「钩子账本里最近一轮」的起点。
         * 账本读不到（钩子没装 / 文件被删）→ 退回会话级，不让读盘故障把工具全锁死。
         */
        const useRound = reliable && roundScoped();
        const roundAt = useRound ? await currentRoundAt() : null;
        // 归因键按 client+user+轮起点取（仅显式身份头宿主）；computed 必须在 roundAt 之后。
        const actor = actorKey(attributionClient, acct, incomingSid, roundAt);
        const recallAt = reliable ? recallAtByActor.get(actor) : undefined;
        const recalled = recallAt !== undefined && (!useRound || roundAt === null || recallAt > roundAt);
        // 批次47（L3-b）：首调合规审计（在标记 called/recalled 之前取快照，确保 first_call / recalled_before 准确）。
        const firstCall = reliable && !calledBySession.has(incomingSid);
        await emitMcpCallAudit(name, reliable, firstCall, recalled, incomingSid, client, acct, {
          roundScoped: useRound,
          roundAt,
          recallAt: recallAt ?? null,
          actor,
          actorAttribution: Boolean(attributionClient),
        });
        if (reliable) rememberSession(calledBySession, incomingSid, true);
        // P1-9：门禁段结束——含 currentRoundAt() 读钩子账本 + emitMcpCallAudit 落盘，二者都在内核之外
        const tGateDone = Date.now();
        // C 方案：严格门禁开启时覆盖**所有**非 recall 工具（含原本只软提醒的读类）；
        // recall_memory 自身永远放行，否则会话永远无法解锁（死锁）。默认关闭时判定与批次47 逐字相同。
        // T3（2026-11-29）：implicit 采信事件是**纯写入**（只追加 reflection_feedback，不改记忆/信任/生命周期，
        // 且必须绑定既有 recall_id 才会被内核接受）→ 允许在首调前提交，否则 Stop 钩子侧永远被门禁挡死。
        // 其余任何 feedback（含显式 confirm/reject）仍照旧受门禁约束。
        const implicitEventOnly = name === 'feedback'
          && args.implicit === true && String(args.recall_id ?? '').trim() !== '';
        if (reliable && !recalled && !RECALL_EQUIVALENT_TOOLS.has(name) && !implicitEventOnly
          && (WRITE_GATE_TOOLS.has(name) || strictGate)) {
          // 轮级判定下「本会话尚未调用」会变成假话（上一轮明明查过）→ 用专用文案，说清是「本轮」没查
          const blockedText = useRound && recallAt !== undefined && roundAt !== null
            ? RECALL_ROUND_GATE_MSG
            : strictGate ? RECALL_FIRST_STRICT_GATE_MSG : RECALL_FIRST_GATE_MSG;
          return {
            ...base,
            result: {
              content: [{ type: 'text', text: blockedText }],
              isError: true,
            },
          };
        }
        // BUG-02：recall 门禁时间戳必须在 callTool 成功之后才记。
        // 旧实现记在 await 之前：参数非法的 recall 抛错时时间戳已落库，硬门禁被绕过。
        // key 用 client+user+轮起点而非 sid：宿主每次调用换 sid 时仍能跨调用共享召回状态。
        try {
          const out = await callTool(name, args, client, acct, renderFold, renderFoldFlat, echoCtx);
          // Phase 2：handoff_context 是召回等价入口；成功后才解锁，失败不冒充已召回。
          // recall_memory 同口径：仅可靠会话跟踪，失败不记。
          if ((name === 'handoff_context' || name === 'recall_memory') && reliable) {
            rememberSession(recallAtByActor, actor, Date.now());
          }
          // P1-9：工具段结束——recall_memory 时它 ≈ 内核 latency_ms（差值即 runRecallTool 的包装开销）
          const tToolDone = Date.now();
          // recall 首块 = 提示行（兼容纯文本客户端），随后完整 JSON、折叠明细（批次13）；同时给 structuredContent。
          // 批次12：模型常忽略 initialize.instructions → 结果末块再给一次展示方式硬约束（Qoder 实测必需）。
          const markdown = (out.result as { display?: { markdown?: string } }).display?.markdown;
          const displayMode = ((out.result as { display?: { mode?: RecallDisplayMode } }).display?.mode) ?? 'markdown-compact';
          // 2026-11-29：富媒体宿主只留 JSON（插件/组件据此渲染卡片）+ 新说明，不再下发摘要行/display.markdown 文本块，
          // 让模型没有可照抄的文本行；非富媒体宿主沿袭原四块拼装，行为逐字不变。
          // auto = DSH 本地插件自动出卡；widget = WorkBuddy/CodeBuddy 须调 show_widget；null = 纯文本宿主。
          const recallCard = name === 'recall_memory'
            ? (out.result as { display?: { card?: unknown } }).display?.card
            : undefined;
          const cardRender = recallCard
            ? (/\b(dsh|deepseek[-_]?harness)\b/i.test(client ?? '') ? 'auto' as const : 'widget' as const)
            : null;
          const echoNote = name === 'recall_memory' ? recallEchoNote(displayMode, cardRender) : '';
          const content = name === 'recall_memory' && out.text
            ? cardRender
              ? [
                  { type: 'text', text: JSON.stringify(out.result, null, 2) },
                  { type: 'text', text: echoNote },
                ]
              : [
                  { type: 'text', text: out.text },
                  { type: 'text', text: JSON.stringify(out.result, null, 2) },
                  { type: 'text', text: markdown ?? out.text },
                  { type: 'text', text: echoNote },
                ]
            : out.text
              ? [{ type: 'text', text: out.text }, { type: 'text', text: JSON.stringify(out.result, null, 2) }]
              : [{ type: 'text', text: JSON.stringify(out.result, null, 2) }];
          // 批次47（L2）：未召回（任意会话）且非 recall 自身 → 末块追加软提醒，不拦截，保体验。
          // 可靠会话召回后 recalled 变 true 即不再提醒；不可靠会话无法确认召回，常驻软提醒（推动其带会话头）。
          if (!recalled && !RECALL_EQUIVALENT_TOOLS.has(name)) {
            content.push({ type: 'text', text: RECALL_FIRST_REMINDER });
          }
          // P1-9：序列化/回显拼装段结束（结构化 JSON + markdown + 回显约束三块文本都在这里生成）
          const tRenderDone = Date.now();
          if (name === 'recall_memory') {
            await emitTimingAudit(out.result, {
              gate_ms: tGateDone - tCallStart,
              tool_ms: tToolDone - tGateDone,
              render_ms: tRenderDone - tToolDone,
              total_ms: tRenderDone - tCallStart,
            }, client, acct);
          }
          return {
            ...base,
            result: {
              content,
              structuredContent: out.result,
              isError: false,
            },
          };
        } catch (e) {
          return {
            ...base,
            result: {
              content: [{ type: 'text', text: `错误：${String((e as Error)?.message ?? e)}` }],
              isError: true,
            },
          };
        }
      }
      case 'ping':
        return { ...base, result: {} };
      default:
        return { ...base, error: { code: -32601, message: `method not found: ${method}` } };
    }
  }

  // RISK-05：Node 的 headersTimeout 由周期性检查器执行（缺省 30s 才检查一次）；允许选项覆盖时同步缩短检查间隔
  const httpOpts = opts.headersTimeoutMs !== undefined
    ? { connectionsCheckingInterval: Math.max(10, Math.min(opts.headersTimeoutMs, 1_000)) }
    : {};
  const server = httpCreateServer(httpOpts, (req: IncomingMessage, res: ServerResponse) => {
    // 精确路径（`/mcpanything` 不命中）；path 需在 Origin 闸门之前算，
    // 因为明细页就地反馈是唯一放行的浏览器 POST（它自己严格校验 Origin/Host）。
    const path = (req.url ?? '/').split('?')[0];
    const isDetailFeedback = req.method === 'POST' && /^\/recall\/[A-Za-z0-9_-]{16,32}\/feedback$/.test(path);
    // MCP 是机器对机器协议：带 Origin 的请求来自浏览器上下文，一律拒绝（防任意网页驱动记忆库）。
    // 唯一例外 = 上面的明细页就地反馈同源 POST（票据 + mem_id 白名单 + Origin/Host 三重闸门）。
    if (req.headers.origin !== undefined && !isDetailFeedback) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32001, message: 'origin_not_allowed' } }));
      return;
    }

    // 批次33-C：GET /recall/<id> = 聊天里「▶ 展开本次召回明细」链接指向的一次性明细页。
    // 为什么可以不带令牌：MCP 令牌是机器级凭据，绝不下进聊天窗口/URL；此处改由 22 字符随机 id + 30 分钟过期把守，
    // 页面只回显这一次召回已经算好的数字（无新查询能力），并按 Host 绑定拒绝 DNS rebinding。
    if (req.method === 'GET' && (path === '/recall' || path.startsWith('/recall/'))) {
      if (rejectUntrustedHost(req, res, [servedPort])) return;
      const id = path.slice('/recall/'.length);
      const ticket = /^[A-Za-z0-9_-]{16,32}$/.test(id) ? detailTickets.view(id) : null;
      const html = ticket ? ticket.html : null;
      // P2-17：页面脚本只允许票据绑定的 nonce；不再放行 unsafe-inline / 事件处理器。
      const nonce = ticket?.nonce ?? randomBytes(18).toString('base64');
      const scriptSrc = `script-src 'nonce-${nonce}'`;
      // 2026-11-30（用户实机回归）：非 404 而回 200 的诚实失效页。为什么：SCNet/CodeBuddy 这类宿主把
      // 内嵌预览的非 2xx 当成「页面加载失败」弹自己的错误屏（“重新打开 / 返回登录页”），
      // 用户看到的是一堆看不懂的报错而不是我们写的退路。页面本身不带任何数据，仍由票据+白名单把守。
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy':
          `default-src 'none'; base-uri 'none'; object-src 'none'; style-src 'unsafe-inline'; ${scriptSrc}; img-src 'none'; connect-src 'self'; frame-src 'none'; worker-src 'none'; frame-ancestors 'none'; form-action 'none'`,
      });
      res.end(html ?? buildRecallDetailExpiredPage());
      if (opts.onViewDetail) {
        opts.onViewDetail(
          html ? 'ok' : 'miss',
          ticket ? { recall_id: ticket.recall_id, memIds: [...ticket.memIds] } : undefined,
        );
      }
      return;
    }

    // 建议①：明细页「有用/没用」真写入。票据即能力（30 分钟过期、随机不可枚举）+ mem_id 白名单；
    // 同源 POST 会带 Origin，这里单独严格校验 Origin/Host，不放宽其它任何浏览器请求。
    if (isDetailFeedback) {
      if (rejectUntrustedHost(req, res, [servedPort])) return;
      const origin = req.headers.origin;
      const allowed = new Set([`http://127.0.0.1:${servedPort}`, `http://localhost:${servedPort}`, `http://[::1]:${servedPort}`]);
      if (typeof origin !== 'string' || !allowed.has(origin.trim().replace(/\/+$/, ''))) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: 'origin_not_allowed' }));
        return;
      }
      const id = path.slice('/recall/'.length, -'/feedback'.length);
      // P1-2：先读 body 校验；非法 mem_id/verdict 只回 400，不烧掉唯一一次反馈机会。
      // BUG-01：先聚合字节再一次性解码，分片落在多字节 UTF-8 字符中间不会被割成 U+FFFD。
      const chunks: Buffer[] = [];
      let size = 0;
      let bad = false;
      req.on('data', (c: Buffer) => {
        if (bad) return;
        size += c.length;
        if (size > 4096) {
          bad = true;
          res.writeHead(413, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ok: false, error: 'payload_too_large' }));
          return;
        }
        chunks.push(c);
      });
      req.on('end', () => {
        if (bad) return;
        const raw = Buffer.concat(chunks).toString('utf8');
        void (async () => {
          try {
            const p = JSON.parse(raw) as Record<string, unknown>;
            const memId = p.mem_id;
            const verdict = p.verdict;
            const peeked = detailTickets.peekFeedback(id);
            if (!peeked) {
              res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
              res.end(JSON.stringify({ ok: false, error: 'ticket_expired' }));
              return;
            }
            if (typeof memId !== 'string' || !peeked.memIds.includes(memId)) {
              throw new Error('mem_id 不在本次召回白名单内');
            }
            if (verdict !== 'confirm' && verdict !== 'reject' && verdict !== 'disputed') {
              throw new Error('verdict 非法');
            }
            const ticket = detailTickets.consumeFeedback(id, (t) => t.memIds.includes(memId));
            if (!ticket) {
              res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
              res.end(JSON.stringify({ ok: false, error: 'ticket_expired' }));
              return;
            }
            const ticketMa = agentFor(ticket.account);
            const ticketStorage = ticket.account.is_admin === true ? storage : scopedStorageForAccount(storage, ticket.account);
            const out = await runFeedbackTool(ticketMa, ticketStorage, { mem_id: memId, verdict }, ticket.account, { client: 'recall-detail' });
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ ok: out.ok, mem_id: memId, verdict, trust_delta: out.trust_delta }));
          } catch (e) {
            res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ ok: false, error: String((e as Error)?.message ?? e) }));
          }
        })();
      });
      return;
    }

    // ECHO-LOOP v2（E0）ERP-1：宿主钩子 / 桥接把回执 POST 回 /recall/<recall_id>/receipt。
    // 机器对机器（无 Origin；浏览器来的会被上面的 origin 闸门拒掉），仍需 Bearer 令牌。
    if (req.method === 'POST' && /^\/recall\/[A-Za-z0-9_-]{16,40}\/receipt$/.test(path)) {
      if (rejectUntrustedHost(req, res, [servedPort])) return;
      const rcptToken = tokenFromHeaders(req.headers);
      const rcptAccount = resolveAccountFor(rcptToken, {
        serverToken: token, store: opts.tokenStore, bootstrap: account, memberStore: opts.memberStore,
      });
      if (!rcptAccount) {
        res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8', 'WWW-Authenticate': 'Bearer' });
        res.end(JSON.stringify({ ok: false, status: 'unauthorized', error: 'invalid_token' }));
        return;
      }
      const pathRecallId = path.slice('/recall/'.length, -'/receipt'.length);
      // BUG-01：先聚合字节再一次性解码（理由同上）。
      const rcptChunks: Buffer[] = [];
      let rcptSize = 0;
      let rcptBad = false;
      req.on('data', (c: Buffer) => {
        if (rcptBad) return;
        rcptSize += c.length;
        if (rcptSize > 8192) {
          rcptBad = true;
          res.writeHead(413, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ok: false, status: 'invalid', error: 'payload_too_large' }));
          return;
        }
        rcptChunks.push(c);
      });
      req.on('end', () => {
        if (rcptBad) return;
        const rcptRaw = Buffer.concat(rcptChunks).toString('utf8');
        void (async () => {
          // BUG-03：consumeEchoReceipt 内部要写账本，可抛错（只读镜像/磁盘写失败）。
          // 旧实现整段裸跑：异常逃出 async IIFE → 请求方挂起 + unhandled rejection（主进程可能崩）。
          // 统一 try/catch：任何异常都回 500，绝不静默挂起。
          try {
            let body: Record<string, unknown> = {};
            try {
              body = rcptRaw ? JSON.parse(rcptRaw) as Record<string, unknown> : {};
            } catch {
              res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
              res.end(JSON.stringify({ ok: false, status: 'invalid', error: 'bad_json' }));
              return;
            }
            const rcptStorage = storageForAccount(storage, rcptAccount);
            const result = await consumeEchoReceipt(rcptStorage, {
              receipt_id: body.receipt_id,
              recall_id: typeof body.recall_id === 'string' && body.recall_id ? body.recall_id : pathRecallId,
              kind: body.kind,
              project_id: body.project_id,
              cited: body.cited,
              session_id: body.session_id,
              turn_id: body.turn_id,
              payload: body.payload,
            });
            const okStatus = result.status === 'accepted' || result.status === 'duplicate';
            const softStatus = result.status === 'expired' || result.status === 'cross_project';
            if (!okStatus) {
              const clientId = (clientFromExplicitHeader(req.headers[MCP_CLIENT_HEADER]) ?? 'unknown');
              void recordCoverageGap(rcptStorage, {
                client_id: clientId,
                reason: result.status === 'unknown_receipt' ? 'unknown_receipt'
                  : result.status === 'expired' ? 'expired'
                  : result.status === 'cross_project' ? 'cross_project' : 'invalid',
                recall_id: result.receipt?.recall_id,
              }).catch(() => undefined); // 覆盖度缺口上报失败不能变成未处理拒绝
            }
            res.writeHead(softStatus || okStatus ? 200 : 400, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({
              ok: okStatus,
              status: result.status,
              receipt_id: result.receipt?.receipt_id ?? null,
              cited: result.cited,
              ...(result.status === 'duplicate' ? { duplicate: true } : {}),
              ...(okStatus ? {} : { reason: result.reason }),
            }));
          } catch (e) {
            if (!res.headersSent) {
              res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
            }
            res.end(JSON.stringify({ ok: false, status: 'internal_error', error: String((e as Error)?.message ?? e) }));
          }
        })();
      });
      return;
    }

    if (req.method !== 'POST' || path !== '/mcp') {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'not found' }));
      return;
    }
    // D6-4：令牌 → 账户按库解析（引导令牌 → 引导账户；库令牌 → 各自 scope/is_admin/user_id；
    // 未配置库时仅引导令牌可用 = 现状行为不变）。解析失败一律 401。
    const requestToken = tokenFromHeaders(req.headers);
    const reqAccount = resolveAccountFor(requestToken, {
      serverToken: token, store: opts.tokenStore, bootstrap: account, memberStore: opts.memberStore,
    });
    if (!reqAccount) {
      res.writeHead(401, { 'Content-Type': 'application/json', 'WWW-Authenticate': 'Bearer' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32001, message: 'unauthorized: 缺少或无效的 MCP token' } }));
      return;
    }

    // BUG-01：聚合字节后一次性解码；rejected 后继续消费剩余字节但不再累积。
    const bodyChunks: Buffer[] = [];
    let size = 0;
    let rejected = false;
    req.on('data', (c: Buffer) => {
      if (rejected) return;
      size += c.length;
      if (size > maxBodyBytes) {
        rejected = true;
        // 不销毁连接（保留 keep-alive 语义），继续消费剩余数据但不再累积
        res.writeHead(413, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'payload_too_large' } }));
        return;
      }
      bodyChunks.push(c);
    });
    req.on('end', () => {
      if (rejected) return;
      const body = Buffer.concat(bodyChunks).toString('utf8');
      void (async () => {
        let payload: Record<string, unknown>;
        try {
          const parsed = JSON.parse(body) as unknown;
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            throw new InvalidRpcRequestError('top-level must be object');
          }
          payload = parsed as Record<string, unknown>;
        } catch (e) {
          if (e instanceof InvalidRpcRequestError) {
            sendRpcError(res, -32600, 'invalid request: 顶层必须是 JSON 对象');
          } else {
            sendRpcError(res, -32700, `parse error: ${String((e as Error)?.message ?? e)}`);
          }
          return;
        }

        const requestId = rpcErrorId(payload);
        try {
          const method = String(payload.method ?? '');
          // JSON-RPC 通知没有 id，服务端必须静默接受；原先 RPC 层返回 result 属于协议违规。
          if (!('id' in payload) && method.startsWith('notifications/')) {
            res.writeHead(204);
            res.end();
            return;
          }
          const params = (payload.params && typeof payload.params === 'object' ? payload.params : {}) as Record<string, unknown>;
          const uaHeader = req.headers['user-agent'];
          const ua = typeof uaHeader === 'string' ? uaHeader : undefined;
          const sidHeader = req.headers['mcp-session-id'];
          let incomingSid = typeof sidHeader === 'string' ? sidHeader.trim() : '';
          // P2-4：会话指纹绑定 —— 令牌哈希（不存明文）+ 租户三元组。
          const tokenFingerprint = createHash('sha256').update(requestToken ?? '', 'utf8').digest('hex').slice(0, 32);
          const sessionBinding = [reqAccount.enterprise_id, reqAccount.team_id, reqAccount.user_id, tokenFingerprint].join('\u0000');
          // 非 initialize 请求若带会话头，必须是本服务签发且属于当前令牌；否则降级为不可靠请求。
          if (method !== 'initialize' && incomingSid) {
            if (bindingBySession.get(incomingSid) !== sessionBinding) incomingSid = '';
          }
          // 批次41-X（方案 C）：显式身份头优先——一键接入写进配置的 X-Memagent-Client 每次请求都带，
          // 不共用 UA/会话这类「别人也会命中」的键，从根上消除 41-S 的跨客户端串号。
          const declaredClient = clientFromExplicitHeader(req.headers[MCP_CLIENT_HEADER]);
          // 2026-11-12（T8）能力声明头：与身份头分开解析、互不覆盖——身份决定「记在谁名下」，能力决定「给哪一档」。
          // 缺省 false，未声明的客户端行为与历史完全一致。
          const renderFoldFlat = clientDeclaresFlatFold(req.headers[MCP_RENDER_HEADER]);
          const renderFold = renderFoldFlat || clientDeclaresFold(req.headers[MCP_RENDER_HEADER]);
          // C 方案：严格门禁 = 服务端全局开关 OR 本次请求显式声明；缺省两者都关，行为逐字不变。
          // 批次62 UI 开关：全局开关支持求值函数，**每次请求**读当前值（切换无需重启）；
          // 传布尔值时与批次62 之前完全等价。
          const globalGate = typeof opts.strictRecallGate === 'function'
            ? opts.strictRecallGate() === true
            : opts.strictRecallGate === true;
          const strictGate = globalGate
            || clientDeclaresStrictGate(req.headers[MCP_STRICT_GATE_HEADER]);
          // 批次15：initialize 时登记调用方并以 Mcp-Session-Id 关联后续 tools/call；
          // 客户端不带会话头时退化为「同 UA 最近一次 initialize」，再退化到 UA 识别。
          if (method === 'initialize') {
            const sid = ulid();
            const selfId = declaredClient ?? clientFromInitialize(params);
            rememberSession(bindingBySession, sid, sessionBinding);
            if (selfId) {
              rememberSession(clientBySession, sid, selfId);
              // 批次41-S（方案 B）：有辨识度 UA 才登记；或自报名本身是**已知客户端产品**也登记——
              // 让 Qoder 宿主这类「UA=`node`、不带会话头、但自报 qoder-desktop-mcp-host」的合法客户端
              // 保住气泡折叠档。任意/探测名（不在已知表里）仍不登记，从源头堵住被它抢注。
              // 批次41-X：显式带了身份头的客户端每次请求都自带身份，这条归并路径对它已无意义，
              // 所以不再按它的值去占通用 UA 那条键（那是 41-S 残留串号的来源）。
              const byUa = !declaredClient && ua
                && (isIdentifiableUserAgent(ua) || isTrustedClientSelfName(selfId));
              if (byUa) rememberSession(clientByUa, ua, selfId);
            }
            res.setHeader('Mcp-Session-Id', sid);
          }
          // 取值顺序（批次41-X 起）：显式身份头 → 会话头 → （有辨识度 UA，或该 UA 上登记的自报名是已知产品）
          // 同 UA 最近一次 initialize → UA 识别。通用 UA 上若没登记过已知产品，仍落到 unknown。
          const uaCached = ua ? clientByUa.get(ua) : undefined;
          const client = declaredClient
            ?? clientBySession.get(incomingSid)
            ?? (ua && (isIdentifiableUserAgent(ua) || isTrustedClientSelfName(uaCached)) ? uaCached : undefined)
            ?? clientFromUserAgent(ua);

          // ECHO-LOOP v2（E0）：能力声明头 + 桥接回执/会话/轮次（缺省全部 null，行为与改造前一致）。
          const declaredCapabilities = parseCapabilityHeader(req.headers[MCP_CAPABILITIES_HEADER] as string | undefined);
          const receiptHeader = req.headers[MCP_RECEIPT_HEADER];
          const sessionHeader = req.headers[MCP_SESSION_HEADER];
          const turnHeader = req.headers[MCP_TURN_HEADER];
          const turnRaw = Array.isArray(turnHeader) ? turnHeader[0] : turnHeader;
          const turnId = typeof turnRaw === 'string' && /^\d+$/.test(turnRaw.trim()) ? Number(turnRaw.trim()) : null;
          const recallHeader = req.headers[MCP_RECALL_HEADER];
          const echoCtx = {
            declaredCapabilities,
            receiptId: typeof receiptHeader === 'string' ? receiptHeader.trim() : null,
            recallId: typeof recallHeader === 'string' ? recallHeader.trim() : null,
            sessionId: typeof sessionHeader === 'string' ? sessionHeader.trim() : null,
            turnId,
          };
          const rpcResp = await handleRpc(payload, client, reqAccount, incomingSid, renderFold, strictGate, renderFoldFlat, declaredClient, echoCtx);
          let text: string;
          try {
            text = JSON.stringify(rpcResp);
          } catch (e) {
            sendRpcError(res, -32603, `internal error: ${String((e as Error)?.message ?? e)}`, requestId);
            return;
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(text);
        } catch (e) {
          sendRpcError(res, -32603, `internal error: ${String((e as Error)?.message ?? e)}`, requestId);
        }
      })();
    });
  });

  // RISK-05（批次156）：与本机 home / agentOnboard 同口径的慢速连接上限。
  // 不设则按 Node 默认 60s/300s，慢速或半开连接可长期占用服务；仅监听 127.0.0.1，不改变任何协议行为。
  server.headersTimeout = opts.headersTimeoutMs ?? 30_000;
  server.requestTimeout = opts.requestTimeoutMs ?? 60_000;
  server.keepAliveTimeout = opts.keepAliveTimeoutMs ?? 5_000;

  let resolveReady!: (port: number) => void;
  let rejectReady!: (err: Error) => void;
  const ready = new Promise<number>((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });

  server.listen(port, host, () => {
    const addr = server.address();
    const actual = addr && typeof addr === 'object' ? addr.port : port;
    servedPort = actual;
    console.log(`[mcp-http] 监听 http://${host}:${actual}/mcp（标准 MCP streamable-http，需 token）`
      + `；明细页 GET http://${host}:${actual}/recall/<一次性 id>（随机 id + 30 分钟过期，无需令牌）`);
    resolveReady(actual);
  });
  server.on('error', (err) => {
    console.error('[mcp-http] 启动失败', err.message);
    rejectReady(err);
  });
  return {
    ready,
    stop: () => {
      // 先停止接收新连接；活动请求给一个短暂宽限完成已开始的写入。
      // 不立即 destroy 所有 socket，否则退出时可能正好截断持久化操作。
      try { server.close(); } catch { /* 已关闭 */ }
      const timer = setTimeout(() => {
        try { server.closeAllConnections?.(); } catch { /* 尽力而为 */ }
      }, 3000);
      timer.unref?.();
    },
  };
}
