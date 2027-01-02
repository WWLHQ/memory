// 硬前置召回 A 方案 · 钩子主体逻辑（单一真源）。
//
// 为什么单独成文件：开发态由 `.codebuddy/hooks/force_recall.mjs` 动态 import 本模块（Node 22 原生 TS 剥离），
// 打包态由 `tools/build-electron.cjs` 用 esbuild 把 `recallHookCli.ts`（本模块 + CLI 壳）bundle 成
// `dist-electron/recall-hard/force_recall.mjs` 自包含单文件。两条路径共用**同一份**实现，不各写一遍。
//
// 契约（与 src/core/memagent/recallPrelude.ts 一致）：
//   · 只注入 hits[].content 正文，不注入 display.markdown 文本档 / 令牌；
//   · 例外（2027-01-01 用户要求）：命中时附服务端固定 widget_code + show_widget 指令，
//     让「钩子预召回轮次」也能出卡（模型原样转发，不产生文本回显）；
//   · 不硬编码令牌，令牌只从本机 mcp-token.txt 读，且只发往 loopback；
//   · MCP 未启动 / 超时 / 令牌缺失 → fail-open（只回 {continue:true}），绝不阻断用户提问。
import { readFile, writeFile, mkdir, appendFile, stat, open } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import {
  MAX_QUERY_CHARS, buildHookOutput, buildRecallPrelude, extractRecallHits, extractRecallCardWidget,
  appendCardPrelude, lastUserQuery,
  parseMcpRpcBody, RECALL_PRELUDE_OPEN, RECALL_EMPTY_HINT, injectSystemPrelude,
  buildHookRunState, serializeHookRunState, parseHookRunState, type HookRunState,
  appendSharePrelude,
} from './recallPrelude.ts';
import { readSharePrelude } from './share/prelude.ts';
import { resolveRecallDataRoot } from './pointerRoot.ts';
import { classifiedPath } from '../../shared/dataLayout.ts';

export const DEFAULT_MCP_URL = 'http://127.0.0.1:8204/mcp';
export const HOOK_TIMEOUT_MS = 4500;
/** 自检通过时打印的标签前缀（回归脚本按它判绿）；条数由实际断言数决定，不写死。 */
export const HOOK_SELFTEST_PREFIX = 'SELFTEST_OK';
/** 钩子执行状态文件：相对数据根，与桌面端共享同一路径（不依赖 cwd）。 */
export const HOOK_STATUS_FILE = 'recall-hook-status.json';
/**
 * 钩子执行**流水账**（第 3 层防复发，2026-11-17 用户明确）。
 *
 * 为什么另开一个文件：`recall-hook-status.json` 是覆盖写，只留最后一次 ——
 * 事后根本回答不了「第几轮没查」，于是每次争论都只能靠模型自述（等于没有证据）。
 * 这里逐轮追加一行；配合 MCP 审计里的 `first_call` / `recalled_before`，
 * 就能把「你觉得我没查」变成「账本里第几轮没查」。
 */
export const HOOK_LOG_FILE = 'recall-hook-log.jsonl';
/** 流水账超过这个大小就裁剪，只留最近 HOOK_LOG_KEEP_LINES 行（防无界增长）。 */
export const HOOK_LOG_MAX_BYTES = 512 * 1024;
export const HOOK_LOG_KEEP_LINES = 2000;
export const DEFAULT_RECALL_HOOK_CLIENT = 'codebuddy-recall-hook';
export const DEFAULT_RECALL_PROJECT_ID = 'P1';

export interface RecallHookOptions {
  /**
   * Codex 要求“先召回”不可跳过：严格模式下任何无法证明已成功召回的状态都必须阻断。
   * 其它宿主继续使用 fail-open，避免升级时改变既有 WorkBuddy/CodeBuddy 行为。
   */
  strict?: boolean;
  /** 写入 x-memagent-client 与 MCP initialize.clientInfo.name 的调用方身份。 */
  client?: string;
  /** 召回项目作用域；缺省读取 MEMAGENT_PROJECT_ID，再回退本机默认业务项目 P1。 */
  projectId?: string;
}

function log(msg: string): void {
  // 只写 stderr：stdout 必须是纯 JSON，且绝不打印令牌、prompt 正文。
  process.stderr.write(`[force_recall] ${msg}\n`);
}

/**
 * 状态文件路径：环境变量（测试注入）> 引导指针解析的真实数据根 > 旧 appData 硬编码。
 * 数据根切到 D 盘后，钩子是外部 node 进程读不到 USER_DATA，必须从固定指针解析，
 * 否则状态文件落在 C 盘、主进程读 D 盘 → 硬召回门禁误判 never_ran。
 */
export function hookStatusFilePath(): string {
  if (process.env.MEMAGENT_HOOK_STATUS_FILE) return process.env.MEMAGENT_HOOK_STATUS_FILE;
  return classifiedPath(resolveRecallDataRoot(), HOOK_STATUS_FILE);
}

/** 流水账路径：与状态文件同目录，可被 MEMAGENT_HOOK_LOG_FILE 覆盖（测试注入用）。 */
export function hookLogFilePath(): string {
  if (process.env.MEMAGENT_HOOK_LOG_FILE) return process.env.MEMAGENT_HOOK_LOG_FILE;
  // 状态文件被显式指定时（测试 / 多实例），流水账跟着放同目录——
  // 否则单测会写进真实用户目录 %APPDATA%/MultiAgent Memory，污染线上账本。
  if (process.env.MEMAGENT_HOOK_STATUS_FILE) {
    return join(dirname(process.env.MEMAGENT_HOOK_STATUS_FILE), HOOK_LOG_FILE);
  }
  return classifiedPath(resolveRecallDataRoot(), HOOK_LOG_FILE);
}

/** 追加一行流水账；超过上限时保留最近 N 行。任何失败都只记 stderr，不影响钩子返回。 */
async function appendRunLog(state: HookRunState): Promise<void> {
  try {
    const path = hookLogFilePath();
    await mkdir(dirname(path), { recursive: true });
    await appendFile(path, serializeHookRunState(state), 'utf8');
    const info = await stat(path);
    if (info.size <= HOOK_LOG_MAX_BYTES) return;
    const text = await readFile(path, 'utf8');
    const kept = text.split('\n').filter(Boolean).slice(-HOOK_LOG_KEEP_LINES).join('\n');
    await writeFile(path, `${kept}\n`, 'utf8');
  } catch (e) {
    log(`run-log-write-failed: ${String((e as Error)?.message ?? e).slice(0, 120)}`);
  }
}

/**
 * 读「钩子账本里最近一轮」的时间戳（ms）；读不到（没装钩子/没有流水账）返回 null。
 *
 * 为什么需要它（第四层·轮级放行，2026-11-17 用户明确）：
 *   MCP 内核原来用 `recalledBySession`（会话级）判「召回过没有」——一次召回就把整个会话
 *   解锁了，之后每一轮都放行，硬拦截形同虚设。改判「轮」才符合真实要求：
 *   每轮用户提问都必须重新召回。而「现在是第几轮」的唯一可靠信号就是钩子账本——
 *   它由 UserPromptSubmit 每轮追加一行，时间戳即本轮起点。
 *
 * 只读文件尾部 8KB：门禁每次工具调用都要问一次，账本可能有几百 KB，不能整读。
 */
export async function readLatestHookRoundAt(): Promise<number | null> {
  try {
    const fh = await open(hookLogFilePath(), 'r');
    try {
      const info = await fh.stat();
      const size = info.size;
      if (size <= 0) return null;
      const take = Math.min(size, 8192);
      const buf = Buffer.alloc(take);
      await fh.read(buf, 0, take, size - take);
      const lines = buf.toString('utf8').split('\n').filter(Boolean);
      const st = parseHookRunState(lines[lines.length - 1] ?? '');
      if (!st) return null;
      const ms = Date.parse(st.at);
      return Number.isFinite(ms) ? ms : null;
    } finally {
      await fh.close();
    }
  } catch {
    return null;
  }
}

/** 读最近 N 轮流水账（新的在后）。读不到返回空数组，不猜、不抛。 */
export async function readHookRunLog(limit = 50): Promise<HookRunState[]> {
  try {
    const text = await readFile(hookLogFilePath(), 'utf8');
    const lines = text.split('\n').filter(Boolean).slice(-Math.max(1, limit));
    return lines
      .map((line) => parseHookRunState(line))
      .filter((s): s is HookRunState => s !== null);
  } catch {
    return [];
  }
}

/**
 * 写一次执行状态；失败只记 stderr，绝不影响钩子返回（fail-open 的延伸）。
 * 结构化 stderr 行以 STATUS 开头，便于日志检索，且不含任何敏感正文。
 * 第 3 层：除覆盖写最新快照外，再**逐轮追加**一条流水账（可事后核验）。
 */
async function recordStatus(state: HookRunState): Promise<void> {
  const line = `STATUS status=${state.status} at=${state.at} hits=${state.hits}${state.reason ? ` reason=${state.reason}` : ''}`;
  log(line);
  try {
    const path = hookStatusFilePath();
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, serializeHookRunState(state), 'utf8');
  } catch (e) {
    log(`status-write-failed: ${String((e as Error)?.message ?? e).slice(0, 120)}`);
  }
  await appendRunLog(state);
}

function tokenFile(): string {
  if (process.env.MEMAGENT_MCP_TOKEN_FILE) return process.env.MEMAGENT_MCP_TOKEN_FILE;
  // 与状态文件同一口径：从引导指针解析真实数据根 + 子目录归类，避免切 D 盘后钩子读 C 盘旧令牌
  return classifiedPath(resolveRecallDataRoot(), 'mcp-token.txt');
}

/** 令牌只允许发往 loopback：防配置被改成远端地址时把机器级凭据送出去。 */
export function hookIsLoopback(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '[::1]');
  } catch {
    return false;
  }
}

function recallHookClient(options: RecallHookOptions): string {
  const raw = options.client?.trim() || DEFAULT_RECALL_HOOK_CLIENT;
  return /^[a-z0-9][a-z0-9._-]{0,63}$/i.test(raw) ? raw : DEFAULT_RECALL_HOOK_CLIENT;
}

async function rpc(
  url: string,
  token: string,
  client: string,
  body: unknown,
  sid?: string,
): Promise<{ newSid: string; raw: string }> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'Accept': 'application/json, text/event-stream',
    'Authorization': `Bearer ${token}`,
    'x-memagent-client': client,
  };
  if (sid) headers['Mcp-Session-Id'] = sid;
  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(HOOK_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`http ${res.status}`);
  const newSid = res.headers.get('Mcp-Session-Id') || res.headers.get('mcp-session-id') || '';
  return { newSid, raw: await res.text() };
}

function successfulRpcResult(parsed: Record<string, unknown> | null): Record<string, unknown> | null {
  if (!parsed || Object.prototype.hasOwnProperty.call(parsed, 'error')) return null;
  const result = parsed.result;
  if (result === null || typeof result !== 'object' || Array.isArray(result)) return null;
  return result as Record<string, unknown>;
}

function successfulToolResult(
  parsed: Record<string, unknown> | null,
  requireHits = false,
): Record<string, unknown> | null {
  const result = successfulRpcResult(parsed);
  if (!result || result.isError === true) return null;
  if (requireHits) {
    const structured = result.structuredContent;
    if (structured === null || typeof structured !== 'object' || Array.isArray(structured)) return null;
    if (!Array.isArray((structured as Record<string, unknown>).hits)) return null;
  }
  return result;
}

/**
 * 处理一条 UserPromptSubmit 事件（stdin 原文）→ stdout 契约对象。
 * 默认保持 fail-open；Codex 通过 --strict 启用 fail-closed，确保“先召回”不可跳过。
 */
export async function runHook(text: string, options: RecallHookOptions = {}): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = { continue: true };
  const strict = options.strict === true;
  const client = recallHookClient(options);
  const now = (): string => new Date().toISOString();
  const fail = async (reason: Parameters<typeof buildHookRunState>[3], message: string): Promise<Record<string, unknown>> => {
    await recordStatus(buildHookRunState('failed', now(), 0, reason));
    if (!strict) return out;
    log(`strict-block: ${reason}`);
    return { continue: false, stopReason: message };
  };
  // 每个失败/空分支都 recordStatus —— 这是「失败锁」：钩子跑没跑、成没成，必须留痕，绝不静默。
  try {
    const raw = (text || '').trim();
    if (!raw) {
      return await fail('empty_input', '记忆召回钩子未收到有效输入，已阻断本轮提问。');
    }

    let event: { prompt?: unknown };
    try {
      event = JSON.parse(raw) as { prompt?: unknown };
    } catch {
      return await fail('bad_event', '记忆召回钩子收到损坏的事件 JSON，已阻断本轮提问。');
    }
    const prompt = typeof event.prompt === 'string' ? event.prompt.trim() : '';
    if (!prompt) {
      return await fail('bad_event', '记忆召回钩子未找到 prompt，已阻断本轮提问。');
    }
    const projectId = (
      options.projectId
      ?? process.env.MEMAGENT_PROJECT_ID
      ?? DEFAULT_RECALL_PROJECT_ID
    ).trim();
    if (!projectId || projectId.length > 128) {
      return await fail('bad_project', '记忆召回项目作用域无效，已阻断本轮提问。');
    }

    const url = process.env.MEMAGENT_MCP_URL || DEFAULT_MCP_URL;
    if (!hookIsLoopback(url)) {
      return await fail('loopback_guard', '记忆服务地址不是 loopback，已阻断本轮提问以保护凭据。');
    }

    let token: string;
    try {
      token = (await readFile(tokenFile(), 'utf8')).trim();
    } catch {
      token = '';
    }
    if (!token) {
      return await fail('token_missing', '记忆服务令牌缺失，无法完成召回，已阻断本轮提问。');
    }

    const init = await rpc(url, token, client, {
      jsonrpc: '2.0', id: 1, method: 'initialize',
      params: {
        protocolVersion: '2025-06-18', capabilities: {},
        clientInfo: { name: client, version: '1.0' },
      },
    });
    const initParsed = parseMcpRpcBody(init.raw);
    if (!successfulRpcResult(initParsed)) {
      return await fail('bad_response', '记忆服务返回了无效的 initialize 响应，已阻断本轮提问。');
    }
    const recall = await rpc(url, token, client, {
      jsonrpc: '2.0', id: 2, method: 'tools/call',
      params: {
        name: 'recall_memory',
        arguments: {
          query: prompt.slice(0, MAX_QUERY_CHARS),
          project_id: projectId,
          top_k: 5,
          scene: 'task_start',
        },
      },
    }, init.newSid);

    const parsed = parseMcpRpcBody(recall.raw);
    const toolResult = successfulRpcResult(parsed);
    if (toolResult?.isError === true) {
      return await fail('tool_error', `记忆服务拒绝召回（project_id=${projectId}），已阻断本轮提问。`);
    }
    if (!successfulToolResult(parsed, true)) {
      return await fail('bad_response', '记忆服务返回了无法解析的 MCP 响应，已阻断本轮提问。');
    }
    const hits = extractRecallHits(parsed);
    const prelude = buildRecallPrelude(hits);
    /**
     * 状态必须按「注入了什么」判，不能按「prelude 是否为 null」判：
     * 第 2 层起零命中也会下发强制重试指令 → prelude 恒非 null，
     * 若仍写 `prelude ? 'ok' : 'empty'` 会把零命中误记成成功（等于把漏洞藏起来）。
     * 成功但零命中 = 合法结果（如新项目），记 empty 而非 failed，避免误报故障。
     */
    const hasHits = prelude !== RECALL_EMPTY_HINT;
    // 二期 S7 通道④：命中块之后追加共享投影摘要；读取失败/未启用一律 null，不影响召回。
    const injected = appendSharePrelude(prelude, readSharePrelude(resolveRecallDataRoot()));
    // 2027-01-01 钩子预召回出卡：同一响应里的 display.card.widget_code 附在注入块末尾；
    // 提取失败 / 卡模板超限 → appendCardPrelude 原样返回（fail-open，正文召回不受影响）。
    const withCard = hasHits
      ? appendCardPrelude(injected, extractRecallCardWidget(parsed))
      : injected;
    await recordStatus(buildHookRunState(hasHits ? 'ok' : 'empty', now(), hasHits ? hits.length : 0));
    return buildHookOutput(withCard);
  } catch (e) {
    log(`skip: ${String((e as Error)?.message ?? e).slice(0, 120)}`);
    return await fail('rpc_error', '记忆服务不可达或 RPC 失败，无法完成召回，已阻断本轮提问。');
  }
}

/** 不依赖 8204 在线的自检：验证拼装契约与 stdout 契约；返回 `SELFTEST_OK n/n`。 */
export async function hookSelfTest(): Promise<string> {
  let passed = 0;
  const assert = (ok: unknown, label: string): void => {
    if (!ok) throw new Error(`FAIL ${label}`);
    passed += 1;
  };

  const empty = buildHookOutput(null);
  assert(empty.continue === true && !empty.hookSpecificOutput, '空命中只放行、不塞空上下文');

  // 第 2 层（2026-11-17）：零命中必须下发「强制重试」指令，不能静默放行。
  const zero = buildRecallPrelude([]);
  assert(zero !== null && zero.includes('不同的 query'), '零命中下发强制重试指令');
  assert(zero !== null && zero.includes('已回退现查'), '零命中要求显式声明回退');
  const zeroOut = buildHookOutput(zero);
  const zeroHso = zeroOut.hookSpecificOutput as Record<string, unknown> | undefined;
  assert(typeof zeroHso?.additionalContext === 'string', '零命中指令真的进 additionalContext');

  const hits = extractRecallHits({ result: { structuredContent: { hits: [{ content: '记忆A' }, { content: '记忆B' }] } } });
  assert(hits.length === 2, '从 structuredContent 抽 hits');
  const block = buildRecallPrelude(hits);
  assert(block && block.includes('记忆A') && block.includes(RECALL_PRELUDE_OPEN), '拼装命中正文');
  assert(!block?.includes('display.markdown') && !block?.includes('【展示要求】'), '不注入回显话术');
  const out = buildHookOutput(block);
  const hso = out.hookSpecificOutput as Record<string, unknown> | undefined;
  assert(hso?.hookEventName === 'UserPromptSubmit', 'stdout 契约 hookEventName 正确');
  assert(hso?.additionalContext === block, 'additionalContext 命中正文');

  // 二期 S7：共享摘要追加在召回块之后，且不超总预算。
  const withShare = appendSharePrelude(block, '【跨 Agent 共享记忆 · rev 3】\n· 事实：共享事实A');
  assert(withShare?.startsWith(block ?? ''), '共享摘要不替换召回块');
  assert(withShare?.includes('共享事实A'), '共享摘要真的追加');
  assert((withShare?.length ?? 0) <= 6000, '追加后不超总预算');

  const sse = parseMcpRpcBody('event: message\ndata: {"result":{"structuredContent":{"hits":[]}}}\n\n');
  const sseResult = sse?.result as Record<string, unknown> | undefined;
  const sseSc = sseResult?.structuredContent as Record<string, unknown> | undefined;
  assert(Array.isArray(sseSc?.hits), 'SSE 兼容');
  assert(parseMcpRpcBody('not json') === null, '坏 JSON 返回 null');

  // 2027-01-01 钩子预召回出卡：从 structuredContent 提取 widget_code 并附块；缺失/超限 fail-open。
  const selfHits = [{ content: '记忆A' }, { content: '记忆B' }];
  const cardRpc = { result: { structuredContent: { hits: selfHits, display: { card: { widget_code: '<details data-recall-card-v1>卡</details>' } } } } };
  assert(extractRecallCardWidget(cardRpc) === '<details data-recall-card-v1>卡</details>', '从 structuredContent 提取卡模板');
  assert(extractRecallCardWidget({ result: { structuredContent: { hits: [] } } }) === null, '无卡模板 → null');
  const cardBase = buildRecallPrelude(selfHits)!;
  const withCard = appendCardPrelude(cardBase, '<w>模板A</w>') ?? '';
  assert(withCard.startsWith(cardBase), '卡块追加在 prelude 之后，不改写命中块');
  assert(withCard.includes('show_widget') && withCard.includes('<w>模板A</w>'), '卡块带指令与原样模板');
  assert(appendCardPrelude(cardBase, null) === cardBase, '无模板不附加');
  assert(appendCardPrelude(cardBase, 'x'.repeat(24001)) === cardBase, '模板超限不附加');
  assert(appendCardPrelude(null, '<w/>') === null, '零命中 prelude 不出卡');

  assert(lastUserQuery([{ role: 'system', content: 'sys' }, { role: 'user', content: [{ type: 'text', text: '最后一句' }] }]) === '最后一句', '取最后一条 user 文本');

  const injected = injectSystemPrelude([{ role: 'system', content: '原有规则' }, { role: 'user', content: 'hi' }], block);
  assert(injected[0].role === 'system' && String(injected[0].content).startsWith(RECALL_PRELUDE_OPEN), 'B：prelude 在 system 最前面');
  assert(String(injected[0].content).includes('原有规则'), 'B：原 system 内容不丢');
  const twice = injectSystemPrelude(injected, buildRecallPrelude([{ content: '记忆C' }]));
  assert((String(twice[0].content).match(/\[RECALL_PRELUDE_V1\]/g) || []).length === 1, '幂等：不重复叠加');

  assert(extractRecallHits({ result: { content: [{ text: '{"hits":[]}' }] } }).length === 0, '不猜 content 文本块');

  // 失败锁：状态记录的构造/序列化/解析闭环 + 坏数据不猜。
  const st = buildHookRunState('failed', '2026-01-01T00:00:00.000Z', 0, 'rpc_error');
  assert(st.status === 'failed' && st.reason === 'rpc_error' && st.schema === 1, '状态记录带原因分类');
  const round = parseHookRunState(serializeHookRunState(st));
  assert(round?.status === 'failed' && round.reason === 'rpc_error', '状态序列化→解析闭环');
  assert(parseHookRunState('not json') === null && parseHookRunState('{"schema":9}') === null, '坏状态不猜');
  assert(buildHookRunState('ok', 'x').reason === undefined, '成功态不写原因');
  return `${HOOK_SELFTEST_PREFIX} ${passed}/${passed}`;
}
