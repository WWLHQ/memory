// MCP 召回工具编排（批次11/13/29/32/33）：项目自动定位 / 列表 / 提示行与明细组装 / 按客户端能力选档位。
// 两条传输（HTTP 8204、TCP 8202）共用；所有数字来自 storage 真实账本与 recall 审计。
import { randomBytes } from 'node:crypto';
import type { MemAgent, Memory, ProjectRecord, RecallMode, RecallResult, Scene, StorageBackend } from './types.ts';
import { findParamsSnapshot, growthConfigFromLedger } from './paramsSnapshot.ts';
import { projectInScope, DEFAULT_MCP_ACCOUNT, type McpAccount } from './mcpAuth.ts';
import { RECALL_DETAIL_TTL_MS } from './recallDetailTickets.ts';
import {
  buildRecallBubbleMarkdown, buildRecallCardData, buildRecallCompactMarkdown, buildRecallDetailPage, buildRecallHint, buildRecallMarkdown,
  normalizeUnitPrice, rollupRecalls,
  type RecallCardData, type RecallEchoSnapshot, type RecallMoney, type RecallRollup,
} from './recallInsight.ts';
import type { EchoState } from './recallEchoState.ts';
import { growthCardSummary } from './mcpGrowthTools.ts';
import { autoFeedbackOnRecall, runAutoFeedbackPolicy } from './autoFeedback.ts';
import { refreshUtilityProjection } from './echoUtility.ts';
import { classifiedPath } from '../../shared/dataLayout.ts';
import { parseQueryTimestampValue } from './timeIndex.ts';

import { issueEchoReceipt, type EchoReceipt } from './echoReceipt.ts';
import {
  normalizeClientId, readAgentProfile, resolveEchoProfile, type AgentCapabilityProfile,
  type DeclaredCapabilities, type EchoDisplayMode, type EchoProfileSeed,
} from './echoProfile.ts';

/** 批次32-C：聊天窗口明细档位（HTML 折叠 / 纯 Markdown 四小节 / 短摘要 + 按需展开）。
 *  ECHO-LOOP v2（E0）起由 echoProfile.EchoDisplayMode 统一定义，这里保持同名导出兼容旧调用方。 */
export type RecallDisplayMode = EchoDisplayMode;

/**
 * 2026-11-21：富媒体宿主判定——只有这些能渲染组件卡片的宿主才下发 display.card 结构化数据。
 * 口径与 mcpSchema/mcpHttp 文案一致（WorkBuddy / CodeBuddy 桌面端 / DSH 折叠卡插件）。
 * 注意：这是「下不下发卡片结构」的判定，**不是**判档（判档仍由 recallDisplayMode 决定）。
 *
 * 2027-01-01 统一协议：**WorkBuddy 为富媒体宿主**，每轮命中必用 show_widget 出卡；
 * 位置固定在「复盘后沉淀前」：回答→凭证→唯一复盘→恰好一次 show_widget→唯一沉淀行（详见 WORKBUDDY_WIDGET_FLOW）；
 * 覆盖 12-01「移除 WorkBuddy / card 恒 null / 纯文本单行」的口径。WorkBuddy 不吃 HTML
 * 的事实不变（`clientSupportsHtmlDetails` 仍为 false、判档仍 markdown-compact），
 * 但「不吃 HTML」约束的是文本通道，不影响组件卡片；两者是两条独立通道。
 */
export function clientIsRichCardHost(client: string | undefined): boolean {
  if (!client) return false;
  const low = client.toLowerCase();
  return low.includes('workbuddy') || low.includes('codebuddy') || low.includes('dsh') || low.includes('deepseek-harness');
}

/** WorkBuddy 不吃 `<details>`（2026-12-01 两次实测；20:57 截图气泡把整块平铺展开）。
 *  该判据只管**文本通道**：`clientSupportsHtmlDetails('workbuddy')` 恒 false、判档恒 markdown-compact，
 *  绝不把 `<details>/<summary>` 当 Markdown 下发。**不**影响组件卡：2026-12-04 用户终裁后
 *  WorkBuddy 已是富媒体宿主，`display.card` 非 null、走 show_widget 折叠卡。两条通道互不覆盖。 */

/** 批次41-Q：白名单——首段命中即给 HTML <details> 折叠档。
 *  `qoder` = Qoder CN IDE/CLI 自报名（批次13 实测渲染过折叠块）；
 *  `qoder-desktop-mcp-host` = Qoder Desktop 的 MCP 宿主自报名（本机 2026-11-04 实测 recall 审计里
 *  出现的就是这一条，原先「精确等于 `qoder`」的判据把它挡在门外 → `html-details` 档在该机从未生效，
 *  见 AGENTS §1.1 / §9 批次29 校正）。
 *  fail-safe：其余客户端一律不走 HTML 档——DSH 两次实测都不渲染 `<details>`（批次29 2026-10-31 截图
 *  + 批次33 2026-11-01 09:33 实机复读，标签原样露成文本，其「点开才看明细」改用本机明细页链接 33-C）；
 *  dsh-mcp-client / zcode / 无 clientInfo 的 TCP / `unknown` 同理。
 *  批次41-X 补 `qoder-cn`：显式身份头 `X-Memagent-Client` 的值取**配方 id**（Qoder 即 `qoder-cn`），
 *  与原先的自报名 `qoder-desktop-mcp-host` 是两个口径。不加进来就等于重演批次41-S 方案 A——
 *  为消除串号把 Qoder 宿主自己打回 `markdown-compact`，丢掉已实机证实的气泡折叠档
 *  （用户口径「能内联就内联，做不到才用 HTML 页兜底」）。
 *  2026-11-12（T8）Qoder 真机验证折叠档可用后，用户要求「其他 agent 也按这个折叠效果」：
 *  ① 同厂商派生名按前缀放行（qoder-*）；② 运行时白名单 MEMAGENT_HTML_DETAILS_CLIENTS；
 *  ③ 请求头 X-Memagent-Render: fold 自证能力（见 RecallToolDetailOpts.renderFold）。
 *  仍**不**把未实测客户端硬塞进白名单——DSH 会把 `<details>` 露成文本，加了反而破坏效果。 */
const HTML_DETAILS_CLIENT_IDS = new Set(['qoder', 'qoder-cn', 'qoder-desktop-mcp-host']);

/** 2026-11-12（T8）同厂商派生名：`qoder-desktop` / `qoder-ide` / `qoder-cli` / `qoder-cn-xxx` 等
 *  同一渲染栈的变体，按前缀放行，避免再出现「宿主换了个自报名就丢折叠档」的 41-Q 类事故。
 *  **只放同厂商**——不按「看起来像 GUI」去赌未实测客户端（DSH 两次实测把 `<details>` 露成文本）。 */
const HTML_DETAILS_CLIENT_PREFIXES = ['qoder-'];

/** 2026-11-12（T8）运行时白名单：`MEMAGENT_HTML_DETAILS_CLIENTS="cursor,my-agent"`。
 *  给「没法加请求头、也没被实测过」的客户端留的自助通道：用户自己在接入配置/环境变量里声明一次即可。
 *  缺省空集 = 行为与历史完全一致（不额外放行，也不额外拦截）。 */
export function extraHtmlDetailsClients(): Set<string> {
  const raw = typeof process !== 'undefined' ? process.env.MEMAGENT_HTML_DETAILS_CLIENTS ?? '' : '';
  return new Set(raw.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean));
}

export function clientSupportsHtmlDetails(client?: string): boolean {
  if (!client) return false;
  const name = client.split('/')[0].trim().toLowerCase();
  if (!name) return false;
  if (HTML_DETAILS_CLIENT_IDS.has(name)) return true;
  if (HTML_DETAILS_CLIENT_PREFIXES.some((p) => name.startsWith(p))) return true;
  return extraHtmlDetailsClients().has(name);
}

/** 参数快照专用项目（pinned preference，非用户项目；不参与项目定位/列表） */
const INTERNAL_PROJECT = 'P_SYSTEM';

/** 参数校验类错误 → JSON-RPC -32602；其余异常由传输层按 -32000 处理 */
export class McpToolError extends Error {
  readonly code: number;
  constructor(message: string, code = -32602) {
    super(message);
    this.name = 'McpToolError';
    this.code = code;
  }
}

export interface ProjectInfo {
  project_id: string;
  memories: number;
  last_activity: number;
}

export interface ResolvedProject {
  project_id: string;
  resolved_from: 'explicit' | 'single_project';
}

/** 项目列表：排除内部参数项目、合并影子与墓碑；按最近活动倒序（确定性） */
export function projectInfosFromMemories(mems: Memory[]): ProjectInfo[] {
  const map = new Map<string, ProjectInfo>();
  for (const m of mems) {
    if (!m.project_id || m.project_id === INTERNAL_PROJECT || m.deleted || m.merged_into) continue;
    const ts = m.updated_at ?? m.created_at ?? 0;
    const cur = map.get(m.project_id);
    if (cur) {
      cur.memories++;
      cur.last_activity = Math.max(cur.last_activity, ts);
    } else {
      map.set(m.project_id, { project_id: m.project_id, memories: 1, last_activity: ts });
    }
  }
  return [...map.values()].sort(
    (a, b) => b.last_activity - a.last_activity || a.project_id.localeCompare(b.project_id),
  );
}

/** 显式 project_id 优先；否则账本唯一项目自动定位；0/多项目 → 明确报错（不猜） */
export function resolveProjectId(infos: ProjectInfo[], explicit: unknown): ResolvedProject {
  if (typeof explicit === 'string' && explicit.trim()) {
    return { project_id: explicit.trim(), resolved_from: 'explicit' };
  }
  if (explicit !== undefined && explicit !== null && typeof explicit !== 'string') {
    throw new McpToolError('project_id 必须是字符串');
  }
  if (infos.length === 1) return { project_id: infos[0].project_id, resolved_from: 'single_project' };
  if (infos.length === 0) {
    throw new McpToolError('未提供 project_id，且账本暂无记忆：请先写入一条记忆，或显式传入 project_id（可调用 list_projects 查看）');
  }
  const preview = infos.slice(0, 5).map((p) => p.project_id).join('、');
  throw new McpToolError(
    `未提供 project_id，且账本有 ${infos.length} 个项目：${preview}${infos.length > 5 ? ' 等' : ''}。`
    + '请先询问用户，或调用 list_projects 后显式传入 project_id。',
  );
}

export interface RecallToolPayload extends RecallResult {
  project_id: string;
  resolved_from: ResolvedProject['resolved_from'];
  display: {
    line: string;
    money: RecallMoney | null;
    rollup: RecallRollup;
    /** 按客户端能力下发真气泡、纯 Markdown 明细或单行摘要；气泡 summary 直连本次真实数据。 */
    markdown: string;
    /** 四档回显：bubble-details / legacy html-details / markdown-full / markdown-compact。 */
    mode: RecallDisplayMode;
    /**
     * 批次33-C：一次性本机明细页的完整可点地址（http://127.0.0.1:<端口>/recall/<随机 id>）。
     * 仅默认收起档下发；TCP 8202（无端口概念）与 HTML 折叠档为 null，聊天侧退回文字指引。
     */
    detail_url: string | null;
    /**
     * 2026-11-21 用户拍板：只给富媒体宿主（WorkBuddy / CodeBuddy 桌面端）下发的**结构化卡片数据**。
     * 宿主直接按字段渲染组件折叠卡，不必再从 display.line 里拆字符串（避免文本与卡片两套口径）。
     * 其余客户端恒 null——它们走文本摘要行，不需要这份结构。
     */
    card: RecallCardData | null;
    /** R0-T：本次回显唯一事实快照；文本、明细页与卡片均从它取值。 */
    echo: RecallEchoSnapshot;
    /**
     * E3（ECHO-LOOP v2）：六态回显。`growth:v1.echo.echo_style='glance-v2'` 时下发；
     * classic 档恒 null（该档输出与改造前逐字一致，不看这个字段也不受影响）。
     */
    state: EchoState | null;
    /**
     * ECHO-LOOP v2（E0）ERP-1 回执：每次召回一个（与 recall_id 一对一，确定性可复算）。
     * 宿主钩子 / stdio 桥接 / 明细页把它回传，即可把后续行为归因回本次召回。
     * `receipt_mode='off'` 时为 null（不签票）。
     */
    receipt: EchoReceipt | null;
  };
}

/**
 * 明细页签发口（批次33-C，由 HTTP 传输提供）：默认收起档给聊天窗口一个**可点链接**，
 * 页面本身是真 HTML（能折叠），绕开「客户端不渲染 <details>」的限制。
 * TTL 单一真源 = RECALL_DETAIL_TTL_MS：服务端须用默认 TTL 构造票据表，页面里写的「多少分钟内有效」才与实际一致。
 */
export interface RecallDetailTicketsPort {
  issue(payload: import('./recallDetailTickets.ts').RecallDetailPayload, now?: number): { id: string; expiresAt: number };
}

export interface RecallToolDetailOpts {
  tickets: RecallDetailTicketsPort;
  /** 明细页基址（含协议与端口），如 http://127.0.0.1:8204 */
  base: string;
  /** 2026-11-12（T8）能力声明通道：请求头 `X-Memagent-Render: fold` 显式声明「我的气泡能渲染折叠」。
   *  与白名单**并列**而非替代——声明了就发折叠档（新客户端不必等我们去实测），
   *  没声明仍按白名单 + fail-safe；TCP 8202 无 HTTP 头，恒 false。 */
  renderFold?: boolean;
  /** 2026-11-29：`X-Memagent-Render: fold-flat` 声明的「只能折叠一层」客户端（SCNet 实测会把嵌套
   *  `<details>` 提为同级行）——仍发气泡档，但四段改为卡内小节、不嵌套。未声明时逐字不变。 */
  renderFoldFlat?: boolean;
  /**
   * ECHO-LOOP v2（E0）ACP-1：能力声明（`X-Memagent-Capabilities` 解析结果）。
   * 优先级最高；缺省 null = 未声明，判档由种子（旧判据）决定，输出与改造前逐字一致。
   */
  declaredCapabilities?: DeclaredCapabilities | null;
  /**
   * ECHO-LOOP v2（E0）：数据根绝对路径——读 `config/agent-profiles/` 能力档案。
   * TCP 8202 没有数据根（且是进程内直连）→ 不传，判档只走种子。
   */
  dataRoot?: string;
  /** ECHO-LOOP v2（E0）ERP-1：桥接注入的会话/轮次，绑定到本次回执 */
  sessionId?: string | null;
  turnId?: number | null;
}

export interface RecallToolOutput {
  /** 工具结果对象（HTTP structuredContent / TCP result） */
  payload: RecallToolPayload;
  /** 聊天窗口提示行（HTTP content[0]；Agent 须原样回显） */
  text: string;
}

async function readPricingAndRollup(
  storage: StorageBackend, now: number,
): Promise<{ price: number | null; rollup: RecallRollup }> {
  const [mems, audits] = await Promise.all([
    storage.listMemories({}),
    storage.queryAudit({ action: 'recall' }),
  ]);
  const price = normalizeUnitPrice(findParamsSnapshot(mems)?.cfg?.cost_cny_per_mtok);
  return { price, rollup: rollupRecalls(audits, now) };
}

/** 执行 recall_memory：解析项目 → 内核召回 → 组装提示（含本次/今日/全部金额）
 *  client：调用方标识（批次15），落 recall 审计，便于按 Agent 核验是否真的检索。
 *  detail（批次33-C）：HTTP 传输提供明细页签发口时，默认收起档附带一个可点的本机明细页链接。 */
export async function runRecallTool(
  ma: MemAgent,
  storage: StorageBackend,
  args: Record<string, unknown>,
  now?: number,
  client?: string,
  account: McpAccount = DEFAULT_MCP_ACCOUNT,
  detail?: RecallToolDetailOpts,
): Promise<RecallToolOutput> {
  const query = typeof args.query === 'string' ? args.query.trim() : '';
  if (!query) throw new McpToolError('recall_memory.query 必填且不能为空（传入用户问题/关键词）');

  // 批次44-D5-4：scope/session_id 参数校验（MCP 层给 -32602，内核再兜一层）
  const viewScope = args.scope === undefined ? 'project' : args.scope;
  if (viewScope !== 'project' && viewScope !== 'session') {
    throw new McpToolError(`recall_memory.scope 非法：${String(viewScope)}（允许：project/session）`);
  }
  let sessionId: string | undefined;
  if (args.session_id !== undefined) {
    if (typeof args.session_id !== 'string' || !args.session_id.trim()) {
      throw new McpToolError('recall_memory.session_id 须为非空字符串');
    }
    sessionId = args.session_id.trim();
  }
  if (viewScope === 'session' && !sessionId) {
    throw new McpToolError('recall_memory.scope=session 时 session_id 必填且须为非空字符串');
  }
  if (viewScope === 'session' && args.top_k !== undefined) {
    const n = Number(args.top_k);
    if (!Number.isInteger(n) || n < 1 || n > 14) {
      throw new McpToolError('recall_memory.top_k 须为 1–14 的整数（scope=session 时为最近 N 条上限）');
    }
  }

  const allMems = await storage.listMemories({});
  const infos = projectInfosFromMemories(allMems);
  const project = resolveProjectId(infos, args.project_id);
  // 三池可见性门禁（D6-2）：shared 恒可见 / user 仅 owner 或 admin / archive 仅 admin / general 按令牌 scope 列表
  if (!projectInScope(account, project.project_id)) {
    throw new McpToolError(`当前 MCP 令牌作用域不含项目 ${project.project_id}（三池可见性校验，D6-2）`);
  }
  // S5-H11：时间索引参数（非法值明确拒绝；未传时字段不出现，内核行为逐字不变）
  const rawTimeFilter = args.time_filter;
  if (rawTimeFilter !== undefined && rawTimeFilter !== 'off' && rawTimeFilter !== 'as_of') {
    throw new McpToolError(`recall_memory.time_filter 非法：${String(rawTimeFilter)}（允许 off / as_of）`);
  }
  let queryTimestamp: number | undefined;
  if (args.query_timestamp !== undefined) {
    const parsed = parseQueryTimestampValue(args.query_timestamp, Date.now());
    if (parsed === null) throw new McpToolError('recall_memory.query_timestamp 须为 ISO 8601 时间字符串或毫秒数');
    queryTimestamp = parsed;
  }
  if (args.graph_expand !== undefined && typeof args.graph_expand !== 'boolean') {
    throw new McpToolError('recall_memory.graph_expand 须为布尔值');
  }
  const recall = await ma.recall({
    project_id: project.project_id,
    query,
    top_k: args.top_k === undefined ? 5 : Number(args.top_k),
    scene: (args.scene as Scene) ?? 'default',
    mode: (args.mode as RecallMode) ?? null,
    client,
    // 批次44-D5-4：scope=project 时两个字段均为 undefined/缺省，项目召回路径行为完全不变
    scope: viewScope,
    session_id: sessionId,
    ...(rawTimeFilter === undefined ? {} : { time_filter: rawTimeFilter }),
    ...(queryTimestamp === undefined ? {} : { query_timestamp: queryTimestamp }),
    ...(args.graph_expand === undefined ? {} : { graph_expand: args.graph_expand as boolean }),
  });
  // 累计口径必须包含本次召回：时钟取召回完成之后（召回审计的 ts 不晚于此刻）
  const stamp = now ?? Date.now();
  const { price, rollup } = await readPricingAndRollup(storage, stamp);
  // E3：回显文风来自 growth:v1.echo.echo_style（缺省 classic）。提前读配置，判档与回显共用同一份。
  const echoCfg = growthConfigFromLedger(allMems).echo;
  const hint = buildRecallHint(recall, rollup, price, stamp, {
    echoStyle: echoCfg.echo_style,
    memories: allMems,
  });
  const echo = hint.echoSnapshot!;
  const echoState = hint.state ?? null;
  // E6：六态分布的真实账本来源（只做 glance-v2 已判态时记一行，classic 不计、不补零）。
  // 与 recall 审计同 request_id、不同 action；写失败不影响召回（看板如实显示不可核算）。
  if (echoState) {
    void storage.appendAudit({
      request_id: recall.request_id,
      action: 'echo_state',
      ts: stamp,
      project_id: project.project_id,
      detail: {
        state: echoState.state,
        hits: recall.hits.length,
        verify: echoState.verify_count,
        conflict: echoState.conflict_count,
        stale: echoState.stale_count,
      },
    }).catch(() => { /* 旁路 */ });
  }
  const detailWanted = detailRequested(args);
  // ECHO-LOOP v2（E0）ACP-1：能力档案协商。档位默认仍由旧判据的种子复现（ACP-2 逐字一致），
  // 只有显式能力声明或（agent_profile=active 时的）已存档案才会改变输出。
  let agentProfile: AgentCapabilityProfile | null = null;
  const profileWarnings: string[] = [];
  if (detail?.dataRoot && echoCfg.agent_profile !== 'off') {
    const read = readAgentProfile(detail.dataRoot, client ?? 'unknown');
    agentProfile = read.profile;
    if (read.corrupt) profileWarnings.push('profile_corrupt');
    if (read.forbidden.length) profileWarnings.push(`forbidden_capability:${read.forbidden.join(',')}`);
  }
  const seed: EchoProfileSeed = {
    // 旧判据原样作为种子：白名单 fold + 请求头 fold/fold-flat + 富媒体卡片名单
    fold: clientSupportsHtmlDetails(client) || detail?.renderFold === true,
    fold_flat: detail?.renderFoldFlat === true,
    card: clientIsRichCardHost(client),
    detail_link: Boolean(detail),
  };
  const resolved = resolveEchoProfile({
    clientId: normalizeClientId(client),
    declared: detail?.declaredCapabilities ?? null,
    seed,
    profile: agentProfile,
    detail: detailWanted,
    now: stamp,
    mode: echoCfg.agent_profile,
  });
  const mode = resolved.display_mode;
  if (echoCfg.agent_profile !== 'off') {
    // 判档决策审计（§3.5.6）：只记客户端/来源/档位/通道，不含任何正文。
    void storage.appendAudit({
      request_id: recall.request_id,
      action: 'echo_profile_decision',
      project_id: project.project_id,
      agent: client,
      ts: stamp,
      detail: {
        client_id: resolved.client_id,
        source: resolved.source,
        confidence: resolved.confidence,
        display_mode: mode,
        card: resolved.card,
        receipt_channels: resolved.receipt_channels,
        warnings: [...resolved.warnings, ...profileWarnings],
      },
    }).catch(() => { /* 观测旁路，失败不影响召回 */ });
  }
  // ERP-1：回执与 recall_id 一对一；receipt_mode='off' 不签票（老账本行为逐字不变）。
  const receipt: EchoReceipt | null = echoCfg.receipt_mode === 'off' ? null : issueEchoReceipt({
    recallId: recall.request_id,
    projectId: project.project_id,
    hits: recall.hits.map((h) => ({
      mem_id: h.mem_id,
      version: allMems.find((m) => m.mem_id === h.mem_id)?.version,
    })),
    sessionId: detail?.sessionId ?? null,
    turnId: detail?.turnId ?? null,
    evidenceThin: recall.evidence_thin === true,
    now: stamp,
  });
  let detailUrl: string | null = null;
  /** 批次33-C 起 compact 档签发票据；2026-11-30（A 方案）起气泡档也签——文本通道做不出按钮，
   *  就把按钮放进本机明细页，卡内挂可点链接。未提供 detail（TCP 8202）时返回 null，行为不变。 */
  const issueDetailPage = (): string | null => {
    if (!detail) return null;
    // P2-17：每次签票生成一次性 CSP nonce；页面内联脚本只认它，CSP 不再需要 script-src unsafe-inline。
    const nonce = randomBytes(18).toString('base64');
    const page = buildRecallDetailPage(recall, hint, price, {
      project_id: project.project_id,
      query,
      client,
      issuedAt: stamp,
      expiresAt: stamp + RECALL_DETAIL_TTL_MS,
      snapshot_hash: echo.snapshot_hash,
      observed_at: echo.observed_at,
    }, nonce);
    const ticket = detail.tickets.issue({
      html: page,
      nonce,
      recall_id: recall.request_id,
      memIds: recall.hits.map((h) => h.mem_id),
      account: {
        user_id: account.user_id,
        team_id: account.team_id,
        enterprise_id: account.enterprise_id,
        scope_project_ids: [...account.scope_project_ids],
        is_admin: account.is_admin === true,
        ...(account.kernel_user_id ? { kernel_user_id: account.kernel_user_id } : {}),
      },
    }, stamp);
    return `${detail.base}/recall/${ticket.id}`;
  };
  let markdown: string;
  if (mode === 'html-details') {
    markdown = buildRecallMarkdown(recall, hint, price, { htmlDetails: true });
  } else if (mode === 'bubble-details') {
    // Qoder 系与显式声明 X-Memagent-Render: fold 的客户端拿真 <details> 气泡，默认收起。
    // fold-flat 声明者（只能折叠一层：SCNet）四段不嵌套，全部留在同一张卡内。
    // 零命中不签票（没有可反馈的条目，不发一个用不上的链接）。
    detailUrl = recall.hits.length ? issueDetailPage() : null;
    markdown = buildRecallBubbleMarkdown(recall, hint, price, {
      // fold-flat 可由请求头声明，也可由能力档案（种子/声明）给出；两者同一出口。
      flatSections: resolved.fold_flat,
      detailUrl,
    });
  } else if (mode === 'markdown-full') {
    markdown = buildRecallMarkdown(recall, hint, price, { htmlDetails: false });
  } else if (detail) {
    // 批次33-C「默认收起 + 点击展开」：明细正文渲染成本机一次性页面（客户端不渲染 HTML 也能点），
    // 聊天侧只留两行摘要 + 链接。页面写的有效期 = 签发时钟 + RECALL_DETAIL_TTL_MS，与票据表默认 TTL 同一常量。
    detailUrl = issueDetailPage();
    markdown = buildRecallCompactMarkdown(hint, detailUrl ?? undefined);
  } else {
    markdown = buildRecallCompactMarkdown(hint);
  }
  // 批次 B：进化状态行只在富媒体宿主算（非富媒体不下发卡片，不白扫审计）
  // E0：卡片能力改由能力档案协商结果决定（种子 = 旧 clientIsRichCardHost，ACP-2 不变）。
  const richHost = resolved.card;
  const growthRow = richHost
    ? growthCardSummary(allMems, await storage.queryAudit({ action: 'growth_op' }), stamp)
    : null;
  const card = richHost ? buildRecallCardData(recall, hint, price, growthRow) : null;
  // 2026-12-09：自动回显反馈——召回成功后异步把「近期复用」写成隐式 confirm + 分流正标签。
  // 只写事件/标签，不改 trust；失败静默，不阻断本次召回。
  void autoFeedbackOnRecall(storage, {
    recall_id: recall.request_id,
    project_id: project.project_id,
    mem_ids: recall.hits.map((h) => h.mem_id),
    actor: account.user_id,
    now: stamp,
  });
  // 2026-12-13（P0-P2）：自动裁决引擎——读最近账本，把真实行为信号折算成弱标签/生命周期候选。
  // 开关读 growth:v1.feedback_policy.auto_mode（off/shadow/active，缺省 active）；内部 10 分钟节流，
  // 全程失败静默，绝不阻断召回。shadow 只写审计，active 只写 implicit confirm（trust 不变）。
  void runAutoFeedbackPolicy(storage, {
    mode: growthConfigFromLedger(allMems).feedback_policy.auto_mode,
    actor: account.user_id,
    now: stamp,
  });
  // ECHO-LOOP v2（E2）：效用投影——shadow 只写快照、active 才进排序/冷热；内部 10 分钟节流，
  // off 直接返回；全程失败静默，绝不阻断召回（排序侧读的是上一轮快照）。
  if (echoCfg.projection !== 'off') {
    void refreshUtilityProjection(storage, { mode: echoCfg.projection, now: stamp });
  }
  // ECHO-LOOP v2（E4）：T0/T1 自动执行层旁路触发。仅 mode='active' 时进入（默认 shadow 由
  // cron/睡眠轮观察，绝不在召回热路径上产生写入）；动态 import 避免 mcpRecall ↔ lifecycleProposal
  // 的静态循环依赖。失败静默：自动层永远不能阻断召回。
  if (echoCfg.lifecycle_auto.mode === 'active' && detail?.dataRoot) {
    const autoCfg = echoCfg.lifecycle_auto;
    void import('./lifecycleAuto.ts')
      .then(({ runLifecycleAuto }) => runLifecycleAuto(storage, {
        mode: autoCfg.mode, t0: autoCfg.t0, t1: autoCfg.t1, now: stamp,
        dailyQuotaPerProject: autoCfg.daily_quota_per_project,
        dailyImpactRatio: autoCfg.daily_impact_ratio,
        perMemoryCooldownH: autoCfg.per_memory_cooldown_h,
        verifyDays: autoCfg.verify_days,
        approvalKeyFile: classifiedPath(detail!.dataRoot!, 'lifecycle-approval.key'),
      }))
      .catch(() => { /* 自动层失败不影响召回 */ });
  }
  return {
    payload: {
      ...recall,
      project_id: project.project_id,
      resolved_from: project.resolved_from,
      display: { line: hint.line, money: hint.money, rollup: hint.rollup, markdown, mode, detail_url: detailUrl, card, echo, state: echoState, receipt },
    },
    text: hint.line,
  };
}

/** detail 参数只认布尔；其它类型如实报错（不静默当 false，避免用户点了展开却拿到摘要） */
function detailRequested(args: Record<string, unknown>): boolean {
  const v = args.detail;
  if (v === undefined || v === null) return false;
  if (typeof v !== 'boolean') throw new McpToolError('recall_memory.detail 必须是布尔值（true=要四段明细）');
  return v;
}

/**
 * 档位判定（批次32-C 建，2026-11-28 收敛 Qoder 为真气泡档）：
 * ① bubble-details —— 已实测可渲染 HTML 折叠的 Qoder 系、自证 fold 能力的客户端，
 *    拿**真** <details>/<summary> 气泡；summary 由服务端用本次真实召回数据生成且不含黑三角。
 *    注意 WorkBuddy **不在**本档：2026-12-01 实测气泡不折叠、整块平铺（见上方 clientUsesBubbleFold 的校正注释）。
 * ② html-details —— 旧纯 Markdown 明细档，保留给既有调用方；新客户端不再命中此档。
 * ③ markdown-full —— detail=true 时的纯 Markdown 四小节明细。
 * ④ markdown-compact —— 其余客户端默认只给一整行摘要，明细靠 detail=true 再取。
 * 只有 bubble-details 含 HTML 折叠标签；其余三档一律零 HTML（见 recallInsight.test.ts 的反向断言）。
 */
export function recallDisplayMode(client: string | undefined, detail: boolean, renderFold = false): RecallDisplayMode {
  // E0：改为 resolveEchoProfile 的薄封装（mode='off' = 只用种子，行为与改造前逐字一致）。
  return resolveEchoProfile({
    clientId: normalizeClientId(client),
    seed: { fold: renderFold || clientSupportsHtmlDetails(client), card: clientIsRichCardHost(client) },
    detail,
    now: 0,
    mode: 'off',
  }).display_mode;
}

/** 执行 list_projects（D6-2 三池）：合并「注册表项目 + 记忆反推的隐式项目」，统一应用三池可见性。
 *  - 注册表项目：含显式 create_project 建立的（可能尚无记忆），按创建时间兜底 last_activity；
 *  - 隐式项目：记忆里出现但注册表没有的项目（按 general 兜底）；
 *  - 可见性：shared 恒可见 / user 仅 owner 或 admin / archive 仅 admin / general 按令牌 scope 列表。
 *  空账本 → 空数组（不造数据）。 */
export async function runListProjectsTool(
  storage: StorageBackend,
  account: McpAccount,
): Promise<{ projects: ProjectInfo[]; total: number }> {
  // 注册表项目（可能尚无记忆）
  let registry: ProjectRecord[] = [];
  try {
    registry = await storage.listProjects();
  } catch {
    registry = [];
  }
  // 记忆反推的隐式项目
  const implicit = projectInfosFromMemories(await storage.listMemories({}));
  const byId = new Map<string, ProjectInfo>();
  for (const rec of registry) {
    if (!projectInScope(account, rec.project_id)) continue;
    byId.set(rec.project_id, {
      project_id: rec.project_id,
      memories: 0,
      last_activity: rec.created_at ?? 0,
    });
  }
  for (const info of implicit) {
    if (!projectInScope(account, info.project_id)) continue;
    const cur = byId.get(info.project_id);
    if (cur) {
      cur.memories += info.memories;
      cur.last_activity = Math.max(cur.last_activity, info.last_activity);
    } else {
      byId.set(info.project_id, { ...info });
    }
  }
  const projects = [...byId.values()].sort(
    (a, b) => b.last_activity - a.last_activity || a.project_id.localeCompare(b.project_id),
  );
  return { projects, total: projects.length };
}

/** D6-2：启动自动建共享项目——若注册表无 P-shared 则建（只读镜像/无写权限时静默跳过，绝不阻碍启动）。 */
export async function ensureSharedProject(storage: StorageBackend): Promise<void> {
  try {
    const existing = await storage.getProject('P-shared');
    if (!existing) {
      await storage.createProject({ project_id: 'P-shared', kind: 'shared', created_by: 'bootstrap' });
    }
  } catch {
    // 只读镜像或创建失败：共享池缺省不阻断主流程
  }
}
