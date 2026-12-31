// 批次32：LLM 精炼网关（主进程唯一真源）——通用 OpenAI 兼容**多引擎**，路由口径「哪个能用、哪个快用哪个」。
// 为什么放主进程：内核在渲染层运行，直连外部 LLM 会撞 CORS 且 apiKey 必须进渲染层；
// 网关收口在主进程后，密钥只存数据根 llm-keys.json（0600，同 mcp-token.txt 先例），
// 渲染层经 llm:refine IPC 代理逐层调用，浏览器模式无宿主能力 → 维持 stub（诚实不伪造）。
// 路由（批次32 改口径，取消 L2/L3–L6 分层绑定）：按各引擎**最近一次真实拨测延时**升序排队，
// 未拨测的按列表顺序排后；逐个试，首个成功即用，失败回退下一个；全部不可用 → 抛错由内核记 refine_error 诚实回退。
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { dirname } from 'node:path';
import type { Category, LlmCallResponse, LlmProvider, ModelInfo } from '../core/memagent/types.ts';
import { classifiedPath } from '../shared/dataLayout.ts';
import { layerBand, layerSpecOf, type RefineLayer } from '../core/memagent/layerRules.ts';
// 单条引擎预算的单一真源在批次39 的队列模块（core → electron 依赖方向不变），避免两处各写一个 3
import { REFINE_MAX_ENGINES_PER_CALL } from '../core/memagent/refineQueue.ts';
import { UNSET_PROXY_ACCOUNTING, proxyModelMeta, type ProxyAccounting } from '../shared/proxyAccounting.ts';
import { UNSET_MANUAL_BILLING, normalizeManualBilling, type ManualBilling } from '../shared/billing.ts';
import { isPeakHours } from '../shared/llmPeakHours.ts';

// ── 配置与密钥落盘（数据根，随迁移白名单走）────────────────────────────────────

export const LLM_CONFIG_FILE = 'llm-config.json';
/** 各引擎 API Key 集中落盘（0600；绝不进 llm-config.json / 日志 / 审计 / IPC 返回值） */
export const LLM_KEYS_FILE = 'llm-keys.json';
/** 批次31 的旧密钥文件：仅在 llm-keys.json 缺 deepseek 条目时只读兜底（不自动改写用户文件） */
export const LEGACY_DEEPSEEK_KEY_FILE = 'llm-deepseek-key.txt';
const HTTP_TIMEOUT_MS = 60_000;

/**
 * 批次108（用户口径 2026-12-13）：CITATION_INVALID 属**模型输出质量问题**，不是本机故障——
 * 发现一次即熔断该引擎，后续调用不再把同一份提示词重投给同一个模型。
 * 24h 自动到期（自愈：厂商可能只是当天某次版本抖动），也允许在参数页手动恢复。
 */
export const LLM_BLOCK_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * 2026-12-31（P1 引擎白名单）：Reflect 用途排除 qwen2.5:3b——它 7 天内 10 次输出都被严格校验判废。
 * 白名单 = 除它以外的全部引擎；若候选只剩它一台，仍回退全量（不把反思打成「无可用引擎」）。
 */
export const REFLECT_EXCLUDED_MODEL_PATTERN = /qwen2\.5:3b/i;

export interface LlmBlockedEngine {
  engine_id: string;
  /** 熔断时的模型名（引擎改了模型名也应能看到是哪个模型出的问题） */
  model: string;
  /** 触发原因（CITATION_INVALID / 具体校验失败摘要），截断 120 字 */
  reason: string;
  at: number;
  until: number;
}

export interface LlmEngineConfig {
  /** 稳定标识（预设 id 或 custom_<ts>）；密钥表与拨测结果都按它关联 */
  id: string;
  name: string;
  enabled: boolean;
  /** OpenAI 兼容 base（不含 /chat/completions） */
  baseURL: string;
  model: string;
  /** 是否需要 API Key（本地 Ollama = false） */
  needsKey: boolean;
  /** 最近一次真实拨测（「测试连通」）延时毫秒；null = 从未拨测 */
  lastLatencyMs: number | null;
  /** 拨测时刻（epoch 毫秒，UI 侧按 UTC+08:00 展示） */
  lastProbeAt: number | null;
  lastProbeOk: boolean | null;
  /**
   * 批次48 A31-c：该引擎的计费手工兜底配置（余额/日配额/单价）。
   * 厂商 API 不提供配额与单价，厂商余额接不了时也只能手工填；这里随 llm-config.json 持久化，
   * 与密钥（llm-keys.json）分文件，renderer 只读配置值、不接触凭据明文。
   */
  billing: ManualBilling;
  /**
   * 高峰时段限用（仅 DeepSeek 展示该开关；默认 true = 选中「限用」，不选「不限」）。
   * true：北京时间 09:00–12:00 / 18:00–23:00 不参与自动精炼排队（若无其它可用引擎仍兜底）；
   * false / undefined：全天照常按拨测延时排队。
   */
  peakLimit?: boolean;
}

export interface LlmGatewayConfig {
  engines: LlmEngineConfig[];
  /** 批次108：被熔断的引擎（只挡住路由，不改 enabled——用户勾选状态是他自己的意志） */
  blocked?: LlmBlockedEngine[];
}

export interface LlmPreset {
  preset: string;
  name: string;
  baseURL: string;
  model: string;
  needsKey: boolean;
}

/** 预设快选：全部为 OpenAI 兼容 /chat/completions 端点（用户实测过的 DeepSeek/Ollama 保持不变） */
export const LLM_PRESETS: readonly LlmPreset[] = [
  { preset: 'ollama', name: 'Ollama（本地）', baseURL: 'http://127.0.0.1:11434', model: '', needsKey: false },
  { preset: 'vllm', name: 'vLLM（本地）', baseURL: 'http://127.0.0.1:8000/v1', model: '', needsKey: false },
  { preset: 'lmstudio', name: 'LM Studio（本地）', baseURL: 'http://127.0.0.1:1234/v1', model: '', needsKey: false },
  { preset: 'deepseek', name: 'DeepSeek', baseURL: 'https://api.deepseek.com', model: 'deepseek-chat', needsKey: true },
  { preset: 'kimi', name: 'Kimi（月之暗面）', baseURL: 'https://api.moonshot.cn', model: 'moonshot-v1-8k', needsKey: true },
  { preset: 'zhipu', name: '智谱 GLM', baseURL: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4-plus', needsKey: true },
  { preset: 'qwen', name: '通义千问（DashScope 兼容模式）', baseURL: 'https://dashscope.aliyuncs.com/compatible-mode', model: 'qwen-plus', needsKey: true },
  { preset: 'siliconflow', name: '硅基流动 SiliconFlow', baseURL: 'https://api.siliconflow.cn/v1', model: 'deepseek-ai/DeepSeek-V3', needsKey: true },
  { preset: 'minimax', name: 'MiniMax（abab）', baseURL: 'https://api.minimaxi.com/v1', model: 'MiniMax-Text-01', needsKey: true },
  { preset: 'stepfun', name: '阶跃星辰 StepFun', baseURL: 'https://api.stepfun.com/v1', model: 'step-2-16k-exp', needsKey: true },
  { preset: 'spark', name: '讯飞星火 Spark', baseURL: 'https://spark-api-open.xf-yun.com/v1', model: 'generalv3.5', needsKey: true },
  { preset: 'groq', name: 'Groq', baseURL: 'https://api.groq.com/openai/v1', model: 'llama-3.3-70b-versatile', needsKey: true },
  { preset: 'openrouter', name: 'OpenRouter', baseURL: 'https://openrouter.ai/api/v1', model: '', needsKey: true },
];

function presetOf(id: string): LlmPreset | null {
  return LLM_PRESETS.find((p) => p.preset === id) ?? null;
}

function isLoopbackHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  return h === 'localhost' || h === '::1' || /^127\.\d+\.\d+\.\d+$/.test(h);
}

/** P1-11：字面 IP 是否落在内网/链路本地/保留段（域名解析结果复用同一判据）。 */
function isBlockedIp(host: string): boolean {
  const v = isIP(host);
  if (v === 4) {
    const [a, b] = host.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || a === 169 && b === 254
      || a === 172 && b >= 16 && b <= 31 || a === 192 && b === 168
      || a === 100 && b >= 64 && b <= 127 || a === 198 && (b === 18 || b === 19)
      || a >= 224;
  }
  if (v === 6) {
    const h = host.toLowerCase();
    return h === '::' || h.startsWith('::ffff:') || h.startsWith('fe80:')
      || h.startsWith('fc') || h.startsWith('fd') || h.startsWith('ff');
  }
  return false;
}

/**
 * P1-11：LLM baseURL 安全闸。只允许公网 https 或本机回环 http；
 * 拒绝云元数据/链路本地/RFC1918/保留地址与 URL 内嵌凭据，避免 SSRF 与密钥外送。
 * preset 非空时还锁死主机：预设引擎改地址不能把已有密钥发到别的域。
 */
export function normalizeBaseUrl(raw: string, preset: LlmPreset | null = null): string {
  const input = raw.trim();
  if (!input) throw new Error('LLM baseURL 不能为空');
  let u: URL;
  try {
    u = new URL(input);
  } catch {
    throw new Error(`LLM baseURL 不是合法 URL：${input}`);
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('LLM baseURL 只允许 http/https');
  if (u.username || u.password) throw new Error('LLM baseURL 不得内嵌用户名/密码');
  if (u.search || u.hash) throw new Error('LLM baseURL 不得带查询串或片段');
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) throw new Error('LLM baseURL 缺少主机名');
  const loopback = isLoopbackHost(host);
  if (u.protocol === 'http:' && !loopback) throw new Error('非本机 LLM 端点必须使用 https（防 API Key 明文外送）');
  if (!loopback) {
    if (host === 'metadata' || host === 'metadata.google.internal' || host === 'instance-data'
      || host.endsWith('.internal') || host.endsWith('.local')) {
      throw new Error(`LLM baseURL 指向内网/元数据主机，已拒绝：${host}`);
    }
    if (isBlockedIp(host)) {
      throw new Error(`LLM baseURL 指向内网/保留地址，已拒绝：${host}`);
    }
  }
  if (preset) {
    const presetHost = new URL(preset.baseURL).hostname.toLowerCase();
    // 回环地址允许用于测试/本机代理；公网必须与预设同主机，防已有密钥被改道外送。
    if (host !== presetHost && !loopback) {
      throw new Error(`预设引擎 ${preset.preset} 的 baseURL 主机固定为 ${presetHost}，不允许改成 ${host}`);
    }
  }
  return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, '')}`;
}

/**
 * P1-11 补口：字面地址过关后，域名仍可能解析到内网/元数据（DNS rebinding / nip.io 类）。
 * 请求前做一次解析并拒绝任何私网结果；fetch 仍会自行解析，故这是纵深防御而非 IP 钉扎。
 */
async function assertPublicResolution(baseURL: string): Promise<void> {
  const host = new URL(baseURL).hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (isLoopbackHost(host)) return;
  let addrs: Array<{ address: string }>;
  try {
    addrs = await lookup(host, { all: true });
  } catch {
    throw new Error(`LLM 端点域名无法解析：${host}`);
  }
  if (!addrs.length || addrs.some((a) => isBlockedIp(a.address))) {
    throw new Error(`LLM 端点域名解析到内网/保留地址，已拒绝：${host}`);
  }
}

function engine(preset: LlmPreset, over: Partial<LlmEngineConfig> = {}): LlmEngineConfig {
  return {
    id: preset.preset,
    name: preset.name,
    enabled: false,
    baseURL: preset.baseURL,
    model: preset.model,
    needsKey: preset.needsKey,
    lastLatencyMs: null,
    lastProbeAt: null,
    lastProbeOk: null,
    billing: { ...UNSET_MANUAL_BILLING },
    ...(preset.preset === 'deepseek' ? { peakLimit: true } : {}),
    ...over,
  };
}

/** 默认配置 = 批次31 的两个槽位（Ollama + DeepSeek），均未启用；用户可自行增删引擎 */
export function defaultLlmConfig(): LlmGatewayConfig {
  return { engines: [engine(presetOf('ollama')!), engine(presetOf('deepseek')!)] };
}

const str = (v: unknown, d = ''): string => (typeof v === 'string' ? v.trim() : d);
const numOrNull = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : null;

/** 仍在生效的熔断（过期条目读取即忽略；读路径不写盘，避免页面刷新产生副作用） */
export function activeBlocks(cfg: LlmGatewayConfig, now = Date.now()): LlmBlockedEngine[] {
  const list = Array.isArray(cfg.blocked) ? cfg.blocked : [];
  return list.filter((b) => b.until > now);
}

/** 落盘配置里的熔断清单：过期条目直接丢弃，reason 截断，非法项跳过（不拿脏数据挡路由） */
function clampBlocked(raw: unknown, now = Date.now()): LlmBlockedEngine[] {
  if (!Array.isArray(raw)) return [];
  const out: LlmBlockedEngine[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const b = item as Partial<LlmBlockedEngine>;
    const id = str(b.engine_id);
    const until = typeof b.until === 'number' && Number.isFinite(b.until) ? b.until : 0;
    if (!id || until <= now) continue;
    out.push({
      engine_id: id,
      model: str(b.model),
      reason: str(b.reason).slice(0, 120),
      at: typeof b.at === 'number' && Number.isFinite(b.at) ? b.at : now,
      until,
    });
  }
  return out;
}

function clampEngine(raw: unknown, fallback: LlmEngineConfig): LlmEngineConfig {
  const r = (raw ?? {}) as Partial<LlmEngineConfig>;
  const isPreset = !!presetOf(str(r.id) || fallback.id);
  const preset = presetOf(str(r.id) || fallback.id);
  // P1-11：落盘配置也过安全闸；旧文件里已有恶意地址时回落到安全默认，不直接拿去发请求。
  let base = fallback.baseURL;
  try { base = normalizeBaseUrl(str(r.baseURL) || fallback.baseURL, preset); } catch { /* 用 fallback */ }
  return {
    id: str(r.id) || fallback.id,
    name: str(r.name) || fallback.name,
    enabled: r.enabled === true,
    baseURL: base,
    model: str(r.model),
    needsKey: isPreset ? fallback.needsKey : r.needsKey !== false,
    lastLatencyMs: numOrNull(r.lastLatencyMs),
    lastProbeAt: numOrNull(r.lastProbeAt),
    lastProbeOk: typeof r.lastProbeOk === 'boolean' ? r.lastProbeOk : null,
    billing: normalizeManualBilling((r as { billing?: unknown }).billing ?? fallback.billing),
    peakLimit: r.peakLimit === undefined ? fallback.peakLimit : r.peakLimit === true,
  };
}

function clampConfig(raw: unknown): LlmGatewayConfig {
  const r = (raw ?? {}) as { engines?: unknown[] } & Partial<LlmGatewayConfig>;
  // 批次31 旧形状 {ollama:{...},deepseek:{...}} → 引擎列表（用户已保存的配置不丢）
  const legacy = raw as { ollama?: unknown; deepseek?: unknown } | null;
  const list: unknown[] = Array.isArray(r.engines)
    ? r.engines
    : legacy && (legacy.ollama || legacy.deepseek)
      ? [
          { id: 'ollama', ...(typeof legacy.ollama === 'object' && legacy.ollama ? legacy.ollama : {}) },
          { id: 'deepseek', ...(typeof legacy.deepseek === 'object' && legacy.deepseek ? legacy.deepseek : {}) },
        ]
      : [];
  if (list.length === 0) return defaultLlmConfig();
  const seen = new Set<string>();
  const engines: LlmEngineConfig[] = [];
  for (const item of list) {
    const id = str((item as Partial<LlmEngineConfig>)?.id);
    if (!id || seen.has(id)) continue; // id 缺失/重复 = 无法关联密钥与拨测结果，丢弃
    seen.add(id);
    const preset = presetOf(id);
    const fallback = preset ? engine(preset) : { ...engine(presetOf('ollama')!), id, name: id, needsKey: true };
    engines.push(clampEngine(item, fallback));
  }
  const blocked = clampBlocked((r as { blocked?: unknown }).blocked);
  return engines.length
    ? { engines, ...(blocked.length ? { blocked } : {}) }
    : defaultLlmConfig();
}

export function loadLlmConfig(dir: string): LlmGatewayConfig {
  try {
    return clampConfig(JSON.parse(readFileSync(classifiedPath(dir, LLM_CONFIG_FILE), 'utf8')));
  } catch {
    return defaultLlmConfig();
  }
}

export function saveLlmConfig(dir: string, cfg: LlmGatewayConfig): void {
  const file = classifiedPath(dir, LLM_CONFIG_FILE);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(clampConfig(cfg), null, 2) + '\n', 'utf8');
}

/** 密钥表：{引擎 id: key}；deepseek 缺条目时只读兜底批次31 旧文件 */
export function loadLlmKeys(dir: string): Record<string, string> {
  let map: Record<string, string> = {};
  try {
    const raw = JSON.parse(readFileSync(classifiedPath(dir, LLM_KEYS_FILE), 'utf8')) as Record<string, unknown>;
    for (const [k, v] of Object.entries(raw ?? {})) if (typeof v === 'string' && v.trim()) map[k] = v.trim();
  } catch {
    map = {};
  }
  if (!map.deepseek) {
    try {
      const legacy = readFileSync(classifiedPath(dir, LEGACY_DEEPSEEK_KEY_FILE), 'utf8').trim();
      if (legacy) map.deepseek = legacy;
    } catch {
      /* 无旧文件：正常 */
    }
  }
  return map;
}

/** 0600 落盘；空串 = 清除该引擎密钥 */
export function saveLlmKey(dir: string, id: string, key: string): Record<string, string> {
  const map = loadLlmKeys(dir);
  const v = key.trim();
  if (v) map[id] = v;
  else delete map[id];
  const file = classifiedPath(dir, LLM_KEYS_FILE);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(map, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  return map;
}

export function keyExists(dir: string, id: string): boolean {
  return !!loadLlmKeys(dir)[id];
}

// ── 提示词（层规格单一真源 layerRules）────────────────────────────────────────

/**
 * 逐层提示词：输入只能是上一层产物（§2.2 不变量 1 由调用方保证）。
 * 批次40-D：长度要求与 `checkLayerSpecDetailed` **同源**（都走 `layerBand`），
 * 不再给模型一个它达不到的绝对字数（批次39 实测 4/4 失败样例全是「18 字源 → 要求 ≥50 字」）；
 * 格式契约（开头词）也在这里明说，判废才说得通。
 */
export function buildLayerPrompt(layer: RefineLayer, input: string, category: Category): string {
  const s = layerSpecOf(layer);
  const band = layerBand(s, input);
  const srcLen = input.trim().length;
  const len = band.min === null && band.max === null
    ? ''
    : `长度：${band.min ?? 0}–${band.max ?? '不限'} 字（由上游 ${srcLen} 字按本层压缩比算出；写不够就是没内容，写超了就是没压缩，都算废）。`;
  const preserve = s.preserve?.length ? `保留：源文中出现的这些关键词不得丢弃（也不得凭空补造）——${s.preserve.join('、')}。` : '';
  const contract = s.mustStartWith
    ? `格式契约：第一个词必须是「${s.mustStartWith}」，紧跟内容，不许换成别的说法。`
    : '';
  const l6 = layer === 'L6'
    ? '输出格式：仅一个 JSON 对象 {"keywords":["…"],"projections":["…"]}，keywords 为检索关键词数组（≤30 个），projections 为适用投影场景数组。'
    : `只输出该层内容本身${s.mustStartWith ? '（开头的必需词除外）' : ''}，不要解释、不要标题、不要在结尾补说明。`;
  return [
    `你是多 Agent 记忆系统的层级精炼引擎。基于记忆分类「${category}」，把上游内容提炼为 ${s.id}（${s.name}）。`,
    len, preserve, contract, l6,
    '',
    '上游内容：',
    '"""',
    input,
    '"""',
  ].filter(Boolean).join('\n');
}

// ── OpenAI 兼容调用 ───────────────────────────────────────────────────────────

type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

/** base 已带版本段（…/v1、…/api/paas/v4）→ 直接接 /chat/completions；否则补 /v1/chat/completions */
export function chatEndpoint(baseURL: string): string {
  const base = normalizeBaseUrl(baseURL);
  return /\/v\d+$/i.test(base) ? `${base}/chat/completions` : `${base}/v1/chat/completions`;
}

/** 错误消息清洗：绝不让响应体/头部里的密钥形态进入异常文本（异常会进审计 refine_error） */
function safeErrorText(engine: string, status: number, bodyText: string): string {
  const brief = bodyText.replace(/\s+/g, ' ').slice(0, 200);
  return `${engine} HTTP ${status}：${brief || '(无响应体)'}`;
}

interface ChatUsage {
  /** 上游返回的真实用量；null = 响应未带 usage（如实未知，不按字符数估算） */
  tokens: number | null;
  prompt_tokens?: number;
  completion_tokens?: number;
}

/** OpenAI 兼容 usage 解析：优先 total_tokens，其次 prompt+completion；其余一律 null */
function parseUsage(raw: unknown): ChatUsage {
  const u = (raw && typeof raw === 'object' ? raw : null) as Record<string, unknown> | null;
  if (!u) return { tokens: null };
  const total = u.total_tokens;
  if (typeof total === 'number' && Number.isFinite(total) && total >= 0) {
    const prompt = u.prompt_tokens;
    const completion = u.completion_tokens;
    return {
      tokens: total,
      ...(typeof prompt === 'number' && Number.isFinite(prompt) && prompt >= 0 ? { prompt_tokens: prompt } : {}),
      ...(typeof completion === 'number' && Number.isFinite(completion) && completion >= 0 ? { completion_tokens: completion } : {}),
    };
  }
  const prompt = u.prompt_tokens;
  const completion = u.completion_tokens;
  if (typeof prompt === 'number' && Number.isFinite(prompt) && typeof completion === 'number' && Number.isFinite(completion)) {
    return { tokens: prompt + completion, prompt_tokens: prompt, completion_tokens: completion };
  }
  return { tokens: null };
}

export interface LlmCallOptions {
  /** 写入/裁决等用途温度；缺省保持历史值 0.2，judge 由 IPC 固定为 0。 */
  temperature?: number;
  timeoutSec?: number;
  /** S0：输出 token 上限；缺省保持历史 2048 */
  max_tokens?: number;
  /** RISK-02（2026-12-17）：调用方取消信号，桥接到 fetch 的 signal 以中止在途请求。 */
  signal?: AbortSignal;
  /** 2026-12-31：本次调用排除的引擎 id（输出判废后的重试换引擎；排除后无候选则回退全部候选） */
  exclude_engines?: string[];
  /** 调用用途（如 reflect）：用于按用途收窄引擎候选（见 REFLECT_EXCLUDED_MODEL_PATTERN） */
  usage?: string;
}

/** IPC 用途参数二次钳制；只接受数值，不接受端点或密钥。 */
export function normalizeLlmCallOptions(
  temperature: unknown, timeoutSec: unknown, maxTokens?: unknown,
): Required<Pick<LlmCallOptions, 'temperature' | 'timeoutSec'>> & Pick<LlmCallOptions, 'max_tokens'> {
  const options: Required<Pick<LlmCallOptions, 'temperature' | 'timeoutSec'>> & Pick<LlmCallOptions, 'max_tokens'> = {
    temperature: typeof temperature === 'number' && Number.isFinite(temperature)
      ? Math.min(2, Math.max(0, temperature))
      : 0.2,
    timeoutSec: typeof timeoutSec === 'number' && Number.isFinite(timeoutSec)
      ? Math.min(300, Math.max(1, Math.round(timeoutSec)))
      : HTTP_TIMEOUT_MS / 1000,
  };
  // OPT-2：越界钳制而不是报错（旧渲染层不传 = 保持历史 2048 默认）
  if (typeof maxTokens === 'number' && Number.isFinite(maxTokens)) {
    options.max_tokens = Math.min(4_096, Math.max(32, Math.round(maxTokens)));
  }
  return options;
}

/**
 * RISK-02（2026-12-17）：合并「调用方取消」与「本次请求超时」两个信号。
 * 两者任一中止 → 返回的 signal 中止，从而真正取消在途 fetch（而非只让 Promise.race 判负）。
 * 降级：旧运行时没有 AbortSignal.any 时退回纯超时信号（与修复前逐字等价）。
 */
function combineAbortSignals(external: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  if (!external) return timeout;
  const any = (AbortSignal as unknown as { any?: (s: AbortSignal[]) => AbortSignal }).any;
  if (typeof any === 'function') return any.call(AbortSignal, [external, timeout]);
  // 降级路径：手动把外部 signal 的 abort 转发到 timeout signal 上不可行（timeout signal 只读），
  // 这里返回一个 controller，把两个来源都桥接过去。
  const ctrl = new AbortController();
  const abort = () => ctrl.abort();
  external.addEventListener('abort', abort, { once: true });
  timeout.addEventListener('abort', abort, { once: true });
  if (external.aborted || timeout.aborted) ctrl.abort();
  return ctrl.signal;
}

async function chat(
  eng: LlmEngineConfig,
  apiKey: string,
  prompt: string,
  fetchImpl: FetchLike,
  options: LlmCallOptions = {},
): Promise<{ text: string; usage: ChatUsage; finish_reason?: string }> {
  if (!eng.model) throw new Error(`${eng.name} 未配置模型名`);
  await assertPublicResolution(eng.baseURL);
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (eng.needsKey) headers.Authorization = `Bearer ${apiKey}`; // 本地端点（needsKey=false）绝不带密钥
  const res = await fetchImpl(chatEndpoint(eng.baseURL), {
    method: 'POST',
    headers,
    // P1-11：禁止跟随重定向，防“公网 URL 302 到内网/元数据”绕过 baseURL 闸门。
    redirect: 'error',
    body: JSON.stringify({
      model: eng.model,
      messages: [{ role: 'user', content: prompt }],
      temperature: options.temperature ?? 0.2,
      // S0：调用方可按预算档收紧；仍保留历史上限 2048 作为缺省。
      max_tokens: typeof options.max_tokens === 'number' && Number.isFinite(options.max_tokens)
        ? Math.min(8_192, Math.max(1, Math.round(options.max_tokens)))
        : 2_048,
    }),
    // RISK-02：把调用方取消信号与本引擎自身的超时信号合并——超时或上游取消任一触发即中止 fetch。
    // AbortSignal.any 在旧运行时缺失时降级为仅超时信号（与修复前行为一致，不破坏调用方）。
    signal: combineAbortSignals(options.signal, (options.timeoutSec ?? HTTP_TIMEOUT_MS / 1000) * 1000),
  });
  if (!res.ok) throw new Error(safeErrorText(eng.name, res.status, await res.text().catch(() => '')));
  const data = (await res.json()) as {
    choices?: { message?: { content?: unknown }; finish_reason?: unknown }[];
    usage?: unknown;
  };
  const text = data.choices?.[0]?.message?.content;
  if (typeof text !== 'string' || !text.trim()) throw new Error(`${eng.name} 返回空内容`);
  const finishReason = typeof data.choices?.[0]?.finish_reason === 'string' ? data.choices[0].finish_reason : undefined;
  return { text: text.trim(), usage: parseUsage(data.usage), ...(finishReason ? { finish_reason: finishReason } : {}) };
}

// ── 路由 Provider（注入内核的 LlmProvider 实现）───────────────────────────────

/** 本地回环端点记 free 档；其余记 cheap 档。
 *  批次48 A16：price/quota 不再用占位数字 —— 云端单价/日配额由参数页写入参数快照，
 *  主进程经 applyProxyAccounting 下发；未设置 → 该云端引擎不进入路由（诚实「未设置」）。 */
const LOCAL_HOST = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\]|::1)$/i;

let proxyAccounting: ProxyAccounting = { ...UNSET_PROXY_ACCOUNTING };

/** 参数快照变化后由 main.ts 下发（与渲染层 hostLlm 同一份口径） */
export function applyProxyAccounting(acc: ProxyAccounting): void {
  proxyAccounting = acc;
}

/** 只看主机名判定是否本机回环：本机引擎常带路径（…/v1、…/api/show），不能整串匹配 */
function isLocalBase(baseURL: string): boolean {
  try {
    return LOCAL_HOST.test(new URL(baseURL).hostname);
  } catch {
    return false; // 解析不了的地址按远端对待：不擅自免密钥
  }
}

/** 云端未配置单价/配额 → null（不可路由）；本地 → free / 0 元 / 不限量 */
function modelInfoOf(eng: LlmEngineConfig): Omit<ModelInfo, 'model'> | null {
  return proxyModelMeta(isLocalBase(eng.baseURL), proxyAccounting, 0);
}

/** 引擎是否具备被调用的最低条件：启用 + 有模型名 +（不需要密钥 或 已配密钥） */
function runnable(eng: LlmEngineConfig, key: string): boolean {
  return eng.enabled && !!eng.model && (!eng.needsKey || !!key);
}

export class LlmGatewayProvider implements LlmProvider {
  /** 非 stub：内核 makeLayerGenerator 据此放开 L2–L6 生成 */
  readonly isStub = false;

  /**
   * 一次调用最多试几个引擎（批次39 用户拍板 D：单条 ≤3）。
   * 成本闸门的意义：排在后面的引擎再慢再贵，也不该被一条记忆无限追问下去；
   * 试满即抛错，由调用方（写入 / 补炼队列）如实记 refine_error，绝不降级成 stub 产物。
   */
  private readonly maxEnginesPerCall: number;

  /** 精炼调用的真实 usage 累计（批次48 A24；`unknown` = 有响应未带 usage） */
  private usageAcc = { calls: 0, tokens: 0, unknown: false };

  constructor(
    private cfg: LlmGatewayConfig,
    private keys: Record<string, string> = {},
    private fetchImpl: FetchLike = fetch,
    maxEnginesPerCall = REFINE_MAX_ENGINES_PER_CALL,
    /** 熔断落盘（缺省 = 只在内存生效；`loadLlmGateway` 会传 saveLlmConfig） */
    private persist: ((cfg: LlmGatewayConfig) => void) | null = null,
    private nowMs: () => number = Date.now,
  ) {
    this.maxEnginesPerCall = maxEnginesPerCall > 0 ? Math.floor(maxEnginesPerCall) : Number.POSITIVE_INFINITY;
  }

  /** 当前生效的熔断引擎 id（路由三处共用同一口径） */
  private blockedIds(): Set<string> {
    return new Set(activeBlocks(this.cfg, this.nowMs()).map((b) => b.engine_id));
  }

  /**
   * 自动排队候选池：熔断 + 高峰时段限用共用同一口径。
   * 高峰限用排除 peakLimit=true 的引擎；若排除后一个都不剩，仍保留它们作兜底（不把整机打死）。
   */
  private autoPool(): LlmEngineConfig[] {
    const blocked = this.blockedIds();
    const all = this.cfg.engines.filter((e) => !blocked.has(e.id) && runnable(e, this.keys[e.id] ?? ''));
    if (!isPeakHours(this.nowMs())) return all;
    const normal = all.filter((e) => e.peakLimit !== true);
    return normal.length > 0 ? normal : all;
  }

  usable(): boolean {
    return this.autoPool().length > 0;
  }

  listModels(): ModelInfo[] {
    const out: ModelInfo[] = [];
    for (const e of this.autoPool()) {
      const meta = modelInfoOf(e);
      if (meta) out.push({ model: e.model, ...meta });
    }
    return out;
  }

  /**
   * 批次108（用户口径）：模型输出质量问题 → 熔断该引擎。
   * 三条纪律：① 不熔断最后一个可用引擎（否则整机再没有模型可用）；
   * ② 只挡路由，不改 `enabled`（用户的勾选是他的意志）；③ 24h 到期自愈，也可在参数页手动恢复。
   * 返回 true = 本次确实熔断并已落盘。
   */
  block(engineId: string, reason: string): boolean {
    const id = engineId.trim();
    if (!id) return false;
    const target = this.cfg.engines.find((e) => e.id === id);
    if (!target) return false;
    const now = this.nowMs();
    const blocked = activeBlocks(this.cfg, now);
    if (blocked.some((b) => b.engine_id === id)) return false; // 已在熔断中，不刷新时间
    const remaining = this.autoPool().filter((e) => e.id !== id);
    if (remaining.length === 0) return false; // 唯一可用引擎：宁可继续用，也不把整机打死
    const next: LlmGatewayConfig = {
      ...this.cfg,
      blocked: [
        ...blocked,
        { engine_id: id, model: target.model, reason: reason.slice(0, 120), at: now, until: now + LLM_BLOCK_TTL_MS },
      ],
    };
    this.cfg = next;
    try { this.persist?.(next); } catch { /* 落盘失败仍保留内存熔断：本次运行不再重投同一个模型 */ }
    return true;
  }

  /** 调用顺序 = 最近拨测延时升序（未拨测排后，保持列表顺序）；同一次调用内固定 */
  private callOrder(): LlmEngineConfig[] {
    const ready = this.autoPool();
    return ready
      .map((e, i) => ({ e, i }))
      .sort((a, b) => (a.e.lastLatencyMs ?? Number.MAX_SAFE_INTEGER) - (b.e.lastLatencyMs ?? Number.MAX_SAFE_INTEGER) || a.i - b.i)
      .map(({ e }) => e);
  }

  /** 取用并清零精炼 usage 累计（无精炼调用 → null） */
  takeUsage(): { tokens: number | null } | null {
    if (this.usageAcc.calls === 0) return null;
    const out = { tokens: this.usageAcc.unknown ? null : this.usageAcc.tokens };
    this.usageAcc = { calls: 0, tokens: 0, unknown: false };
    return out;
  }

  private async race(prompt: string, options: LlmCallOptions = {}): Promise<{ text: string; engine: string; engineId: string; usage: ChatUsage; finish_reason?: string }> {
    const all = this.callOrder();
    // 2026-12-31：Reflect 引擎白名单——qwen2.5:3b 输出质量不达标，有其它候选时不参与反思；只剩它时才回退全量。
    const reflectAllowed = options.usage === 'reflect'
      ? all.filter((e) => !REFLECT_EXCLUDED_MODEL_PATTERN.test(e.model))
      : all;
    const scoped = reflectAllowed.length > 0 ? reflectAllowed : all;
    // 2026-12-31：调用方点名的引擎（上一轮输出判废的那台）先让位；全都排除时回退全部候选，
    // 保证「只有一台引擎」时仍按旧口径重答一次，而不是直接抛「无可用引擎」。
    const excluded = new Set(Array.isArray(options.exclude_engines) ? options.exclude_engines.filter((x) => typeof x === 'string') : []);
    const preferred = excluded.size > 0 ? scoped.filter((e) => !excluded.has(e.id)) : scoped;
    const pool = preferred.length > 0 ? preferred : scoped;
    const order = pool.slice(0, this.maxEnginesPerCall);
    const failures: string[] = [];
    for (const eng of order) {
      try {
        const r = await chat(eng, this.keys[eng.id] ?? '', prompt, this.fetchImpl, options);
        // 批次108：把「到底是哪个引擎答的」交还调用方——审计此前只记 listModels()[0]，
        // 与真实出答案的引擎可以不是同一个，导致「禁用该模型」无从归因。
        return { text: r.text, engine: eng.name, engineId: eng.id, usage: r.usage, ...(r.finish_reason ? { finish_reason: r.finish_reason } : {}) };
      } catch (e) {
        failures.push(String((e as Error)?.message ?? e));
      }
    }
    // 被预算挡在门外的引擎要说清楚：用户看到「试了 3 个」不会误以为全机只有 3 个可用
    const capped = scoped.length - order.length;
    const tail = capped > 0 ? `（本条引擎预算 ${order.length} 个已用完，还有 ${capped} 个未试）` : '';
    throw new Error(`${failures.join('；') || '无可用引擎（未启用 / 未填模型 / 未配密钥）'}${tail}`);
  }

  /** 逐层精炼（§2.2）：不分层绑定厂商，按延时顺序逐个试；全失败 → 抛错（内核记 refine_error 回退已生成层） */
  async refineLayer(model: string, layer: RefineLayer, input: string, category: Category, ctx: { request_id: string; usage: string; temperature?: number; timeoutSec?: number; max_tokens?: number }): Promise<string> {
    void model; // 厂商由内部排队决定；内核传入的 model 仅用于 routeProxy 记账
    const limit = typeof ctx.max_tokens === 'number' && Number.isFinite(ctx.max_tokens)
      ? Math.min(4_096, Math.max(32, Math.round(ctx.max_tokens)))
      : undefined;
    // OPT-2：物理上限 + 提示词双重约束；厂商忽略 max_tokens 时，这行提示仍能减少超长
    const prompt = buildLayerPrompt(layer, input, category)
      + (limit === undefined ? '' : `\n\n输出硬上限 ${limit} tokens（超过会被截断并判废；请一次写完整、不要重复）。`);
    try {
      const r = await this.race(prompt, ctx);
      // 精炼调用的真实 usage 计入本次写入（cost = tokens × 单价，见 agent.write）
      this.usageAcc.calls += 1;
      if (r.usage.tokens === null) this.usageAcc.unknown = true;
      else this.usageAcc.tokens += r.usage.tokens;
      return r.text;
    } catch (e) {
      throw new Error(`LLM 精炼失败（${layer}，request_id=${ctx.request_id}）：${String((e as Error)?.message ?? e)}`);
    }
  }

  /** 通用调用（judge/rerank 等用途）：同一套延时优先 + 逐个回退 */
  async call(model: string, prompt: string, ctx: { request_id: string; usage: string; temperature?: number; timeoutSec?: number; max_tokens?: number; signal?: AbortSignal; exclude_engines?: string[] }): Promise<LlmCallResponse> {
    void model;
    const r = await this.race(prompt, ctx);
    return {
      text: r.text,
      tokens: r.usage.tokens ?? 0,
      source: 'llm_gateway',
      fallback: false,
      engine: r.engineId,
      engine_name: r.engine,
      ...(r.finish_reason ? { finish_reason: r.finish_reason } : {}),
      ...(r.usage.tokens === null ? {} : {
        usage: {
          total_tokens: r.usage.tokens,
          ...(r.usage.prompt_tokens === undefined ? {} : { prompt_tokens: r.usage.prompt_tokens }),
          ...(r.usage.completion_tokens === undefined ? {} : { completion_tokens: r.usage.completion_tokens }),
        },
      }),
    };
  }
}

// ── 连通性真拨测（管理员「测试连通」按钮；真实 HTTP，不伪造成功）───────────────

export interface EngineTestResult {
  ok: boolean;
  model?: string;
  latencyMs?: number;
  error?: string;
  /** 该引擎当前是否勾选了「启用」——拨测成功但未启用时，渲染层要提示「勾选后才会参与精炼排队」（批次34） */
  enabled?: boolean;
}

/**
 * 真实拨测单个引擎（不落盘；调用方用 applyProbeResult 把结果写回配置）。
 * 批次34：**不再要求 enabled**——「测试连通」正是决定要不要启用它的手段，旧实现在未启用时 9ms 内直接返回
 * 「X 未启用」、一条 HTTP 都不发，用户看到 ❌ 只能理解成「连不通」。启用与否只影响精炼排队（callOrder）。
 * 仍然前提齐备才发请求：引擎存在、模型名非空、需要密钥的引擎必须已有密钥。
 */
export async function testEngine(
  cfg: LlmGatewayConfig,
  keys: Record<string, string>,
  id: string,
  fetchImpl: FetchLike = fetch,
): Promise<EngineTestResult> {
  const eng = cfg.engines.find((e) => e.id === id);
  if (!eng) return { ok: false, error: `未找到引擎 ${id}` };
  if (!eng.model) return { ok: false, error: '未填写模型名' };
  const key = keys[id] ?? '';
  if (eng.needsKey && !key) return { ok: false, model: eng.model, enabled: eng.enabled, error: '未配置 API Key' };
  const t0 = Date.now();
  try {
    await chat(eng, key, '只回复两个字符：OK', fetchImpl);
    return { ok: true, model: eng.model, latencyMs: Date.now() - t0, enabled: eng.enabled };
  } catch (e) {
    return { ok: false, model: eng.model, latencyMs: Date.now() - t0, enabled: eng.enabled, error: String((e as Error)?.message ?? e) };
  }
}

/** 把拨测结果写回配置（成功/失败都记时刻与延时——失败延时有用于 UI 排障；只有成功参与排序） */
export function applyProbeResult(
  cfg: LlmGatewayConfig, id: string, r: EngineTestResult, now: number = Date.now(),
): LlmGatewayConfig {
  // 2026-12-31：旧实现只返回 { engines }，把 cfg.blocked 整段丢掉——自动拨测每 10 分钟一轮、
  // 手动「测试连通」都会写回配置，一次写回就清空全部熔断，「已熔断 24h」名存实亡。
  // 拨测只改被拨测引擎的拨测字段，未过期的熔断清单原样保留（过期条目顺手丢弃）。
  const blocked = activeBlocks(cfg, now);
  return {
    engines: cfg.engines.map((e) =>
      e.id === id
        ? { ...e, lastProbeOk: r.ok, lastProbeAt: now, lastLatencyMs: r.ok ? (r.latencyMs ?? null) : null }
        : e,
    ),
    ...(blocked.length ? { blocked } : {}),
  };
}

/** 启动装配：读配置 + 密钥，可用则建网关；不可用返回 null（内核继续用 FakeLlmProvider 口径） */
export function loadLlmGateway(dir: string): LlmGatewayProvider | null {
  // 批次108：熔断由网关自己落盘（CITATION_INVALID 发生在调用链深处，不能指望每个调用方都记得保存）
  const p = new LlmGatewayProvider(
    loadLlmConfig(dir), loadLlmKeys(dir), fetch, REFINE_MAX_ENGINES_PER_CALL,
    (cfg) => saveLlmConfig(dir, cfg),
  );
  return p.usable() ? p : null;
}

// ── IPC 视图（新增/删除引擎、只回「密钥是否已设置」，绝不回显内容）──────────────

export type LlmEngineView = LlmEngineConfig & { keySet: boolean; blocked: LlmBlockedEngine | null };

export interface LlmGatewayView {
  usable: boolean;
  engines: LlmEngineView[];
  presets: LlmPreset[];
}

export function llmEngineViews(cfg: LlmGatewayConfig, keys: Record<string, string>): LlmGatewayView {
  const blocked = activeBlocks(cfg);
  const isBlocked = (id: string) => blocked.some((b) => b.engine_id === id);
  return {
    // 与 provider 同口径：被熔断的引擎不算「可用」，否则页面显示可用、实际一次都调不出去
    usable: cfg.engines.some((e) => !isBlocked(e.id) && runnable(e, keys[e.id] ?? '')),
    engines: cfg.engines.map((e) => ({
      ...e,
      keySet: !!keys[e.id],
      blocked: blocked.find((b) => b.engine_id === e.id) ?? null,
    })),
    presets: [...LLM_PRESETS],
  };
}

/** 渲染层可改的字段（其余由服务端维护：needsKey 来自预设、密钥单独落盘、拨测结果由 test 写入） */
export interface LlmEnginePatch {
  id: string;
  name?: string;
  enabled?: boolean;
  baseURL?: string;
  model?: string;
  /** 高峰时段限用开关（限用=true / 不限=false）；只改该项时其它配置不动 */
  peakLimit?: boolean;
  /** A31-c：手工兜底配置（余额/日配额/单价）；只提交改动字段，主进程合并并写 updatedAt */
  billing?: {
    balance?: number | null;
    currency?: string;
    dailyQuota?: number | null;
    priceCnyPerMTok?: number | null;
  };
}

export interface LlmAddEngine {
  preset?: string;
  name?: string;
  baseURL?: string;
  model?: string;
}

export interface LlmConfigPatch {
  engines?: LlmEnginePatch[];
  add?: LlmAddEngine;
  remove?: string;
  /** 密钥写入/清除：{id, value}；value 省略或空串 = 清除 */
  key?: { id: string; value?: string };
  /** 批次108：手动恢复被熔断的引擎（传引擎 id） */
  unblock?: string;
}

let customSeq = 0;

/** 应用一次配置补丁（纯函数：返回新配置 + 可选的密钥动作，由调用方落盘） */
export function mergeLlmConfig(cfg: LlmGatewayConfig, patch: LlmConfigPatch): { cfg: LlmGatewayConfig; keyOp?: { id: string; value: string } } {
  let engines = cfg.engines.map((e) => ({ ...e }));
  for (const p of patch.engines ?? []) {
    const i = engines.findIndex((e) => e.id === p.id);
    if (i < 0) continue;
    const cur = engines[i];
    const nextBilling = p.billing === undefined
      ? cur.billing
      : (() => {
          const merged = normalizeManualBilling({ ...cur.billing, ...p.billing });
          const filled = merged.balance !== null || merged.dailyQuota !== null || merged.priceCnyPerMTok !== null;
          // updatedAt 是「手工值写入时刻」：清空任何一项后只要还有值就刷新，全空则归 null（不当成 0）
          return { ...merged, updatedAt: filled ? Date.now() : null };
        })();
    engines[i] = clampEngine(
      {
        ...cur, name: p.name ?? cur.name, enabled: p.enabled ?? cur.enabled,
        baseURL: p.baseURL === undefined ? cur.baseURL : normalizeBaseUrl(p.baseURL, presetOf(cur.id)),
        model: p.model ?? cur.model, billing: nextBilling,
        peakLimit: p.peakLimit === undefined ? cur.peakLimit : p.peakLimit === true,
      },
      cur,
    );
  }
  if (patch.remove) engines = engines.filter((e) => e.id !== patch.remove);
  const add = patch.add;
  if (add) {
    const preset = add.preset ? presetOf(add.preset) : null;
    if (preset) {
      if (!engines.some((e) => e.id === preset.preset)) engines.push(engine(preset));
    } else if (str(add.name) && str(add.baseURL)) {
      const id = `custom_${Date.now().toString(36)}${(customSeq++).toString(36)}`;
      const name = str(add.name);
      const baseURL = normalizeBaseUrl(str(add.baseURL), null);
      engines.push(
        clampEngine(
          { id, name, baseURL, model: add.model, needsKey: !isLocalBase(baseURL) },
          { id, name, enabled: false, baseURL, model: str(add.model), needsKey: true, lastLatencyMs: null, lastProbeAt: null, lastProbeOk: null, billing: { ...UNSET_MANUAL_BILLING } },
        ),
      );
    }
  }
  const keyOp = patch.key ? { id: patch.key.id, value: patch.key.value ?? '' } : undefined;
  // 批次108：手动恢复熔断（与自动熔断走同一份持久化）；移除引擎时同步清掉它的熔断记录
  const blocked = activeBlocks(cfg)
    .filter((b) => b.engine_id !== patch.unblock && b.engine_id !== patch.remove)
    .filter((b) => engines.some((e) => e.id === b.engine_id));
  return { cfg: clampConfig({ engines, blocked }), keyOp };
}
