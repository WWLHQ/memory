// Agent 能力档案 ACP-1（ECHO-LOOP v2 · E0）：声明 → 种子 → 实测 → 默认，判档与回执通道的唯一协商入口。
//
// 目标（specs/tasks/ECHO-LOOP-V2.md §3.5）：新增 Agent 时不改代码、不重打包，由它自己声明
// 「能渲染什么、能回报什么」；声明错了能自愈，没声明就安全降级。
//  · 纯函数 resolveEchoProfile：零 I/O、可穷举单测；判档与卡片能力都从它出。
//  · 能力只影响「怎么显示、怎么回报」，**永不授予写/删/审批能力**（ACP-4：越权字段一律忽略并告警）。
//  · ACP-2 迁移红线：无声明、无档案时输出必须与改造前逐字一致——种子由调用方按旧判据注入。
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, chmodSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** 能力声明头（优先级 1）：`fold,card,hook` 或 JSON */
export const MCP_CAPABILITIES_HEADER = 'x-memagent-capabilities';
/** 回执头（桥接注入）：上一次召回的回执 id */
export const MCP_RECEIPT_HEADER = 'x-memagent-receipt';
/** 召回 id 头（桥接注入）：回执 id 是 recall_id 的哈希、不可反推，服务端需要它定位召回审计 */
export const MCP_RECALL_HEADER = 'x-memagent-recall';
/** 会话头（桥接注入）：客户端侧会话标识 */
export const MCP_SESSION_HEADER = 'x-memagent-session';
/** 轮次头（桥接注入）：同一会话内递增 */
export const MCP_TURN_HEADER = 'x-memagent-turn';

export const ECHO_PROFILE_SCHEMA = 'memagent.agent-profile.v1' as const;
export const ECHO_PROFILE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** 回显档位（与 mcpRecall.RecallDisplayMode 同值；在此定义避免循环依赖） */
export type EchoDisplayMode = 'bubble-details' | 'html-details' | 'markdown-full' | 'markdown-compact';

export interface AgentAbilities {
  markdown: boolean;
  fold: boolean;
  fold_flat: boolean;
  card: boolean;
  buttons: boolean;
  detail_link: boolean;
  max_detail_tokens: number;
}

export interface AgentReceipts {
  hook: boolean;
  bridge: boolean;
  detail_page: boolean;
  text: boolean;
}

export type ProfileSource = 'header' | 'initialize' | 'onboard' | 'seed' | 'probe' | 'observed' | 'default';
export type ProfileConfidence = 'declared' | 'verified' | 'observed' | 'default';

export interface AgentCapabilityProfile {
  schema: typeof ECHO_PROFILE_SCHEMA;
  client_id: string;
  display_name: string;
  transport: 'http' | 'stdio' | 'tcp';
  abilities: AgentAbilities;
  receipts: AgentReceipts;
  source: ProfileSource;
  confidence: ProfileConfidence;
  verified_at: number | null;
  last_seen_at: number;
  expires_at: number;
  failures: { render: number; receipt: number; last_at: number | null };
  evidence: string[];
}

/** 保守默认：能力字段缺失一律 false（不根据 UA 猜 GUI）；只有 markdown 与明细页入口是普遍可用的 */
export const CONSERVATIVE_ABILITIES: AgentAbilities = {
  markdown: true, fold: false, fold_flat: false, card: false,
  buttons: false, detail_link: true, max_detail_tokens: 1200,
};

export const CONSERVATIVE_RECEIPTS: AgentReceipts = {
  hook: false, bridge: false, detail_page: true, text: true,
};

/** 种子：调用方按既有判据注入（保持 ACP-2 逐字一致）。这里只定义形状。 */
export interface EchoProfileSeed {
  markdown?: boolean;
  fold?: boolean;
  fold_flat?: boolean;
  card?: boolean;
  buttons?: boolean;
  detail_link?: boolean;
  max_detail_tokens?: number;
  receipts?: Partial<AgentReceipts>;
}

export interface DeclaredCapabilities {
  abilities: Partial<AgentAbilities>;
  receipts: Partial<AgentReceipts>;
  /** 声明来源（头 / initialize / 接入配方），只用于审计 */
  source: 'header' | 'initialize' | 'onboard';
}

export interface ObservedCapability {
  abilities?: Partial<AgentAbilities>;
  receipts?: Partial<AgentReceipts>;
  /** 实测样本量（回执消费次数） */
  samples?: number;
  /** 消费率 0–1 */
  consume_rate?: number;
}

export interface ResolveEchoProfileInput {
  clientId: string;
  declared?: DeclaredCapabilities | null;
  seed?: EchoProfileSeed | null;
  observed?: ObservedCapability | null;
  /** 已持久化的档案；仅 active 模式生效（shadow 只审计不应用） */
  profile?: AgentCapabilityProfile | null;
  detail?: boolean;
  now: number;
  mode?: 'off' | 'shadow' | 'active';
}

export interface ResolvedEchoProfile {
  client_id: string;
  display_mode: EchoDisplayMode;
  card: boolean;
  fold_flat: boolean;
  abilities: AgentAbilities;
  receipt_channels: Array<keyof AgentReceipts>;
  source: ProfileSource;
  confidence: ProfileConfidence;
  warnings: string[];
}

/** 客户端 id 归一化：小写，仅 [a-z0-9._-]，最长 64；空 → unknown */
export function normalizeClientId(raw: string | undefined | null): string {
  if (typeof raw !== 'string') return 'unknown';
  const name = raw.split('/')[0].trim().toLowerCase().replace(/[^a-z0-9._-]/g, '-');
  const clipped = name.slice(0, 64).replace(/^-+|-+$/g, '');
  return clipped || 'unknown';
}

const ABILITY_KEYS: Array<keyof AgentAbilities> = [
  'markdown', 'fold', 'fold_flat', 'card', 'buttons', 'detail_link', 'max_detail_tokens',
];
const RECEIPT_KEYS: Array<keyof AgentReceipts> = ['hook', 'bridge', 'detail_page', 'text'];

/** 解析能力头：`fold,card,hook`（能力名 + 回执名混写）或 JSON 对象；解析失败返回 null（不抛错） */
export function parseCapabilityHeader(raw: string | undefined | null): DeclaredCapabilities | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const text = raw.trim();
  const abilities: Partial<AgentAbilities> = {};
  const receipts: Partial<AgentReceipts> = {};
  if (text.startsWith('{')) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return null; // 解析失败 → 调用方记 parse_failed 并走默认档
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const obj = parsed as Record<string, unknown>;
    for (const k of ABILITY_KEYS) {
      const v = obj[k];
      if (k === 'max_detail_tokens') {
        if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
          abilities.max_detail_tokens = Math.min(3000, Math.max(200, Math.round(v)));
        }
      } else if (typeof v === 'boolean') {
        (abilities as Record<string, unknown>)[k] = v;
      }
    }
    for (const k of RECEIPT_KEYS) {
      const v = obj[k];
      if (typeof v === 'boolean') (receipts as Record<string, unknown>)[k] = v;
    }
    return { abilities, receipts, source: 'header' };
  }
  for (const tokenRaw of text.split(/[,\s]+/)) {
    const token = tokenRaw.trim().toLowerCase();
    if (!token) continue;
    if (token === 'fold') abilities.fold = true;
    else if (token === 'fold-flat' || token === 'fold_flat') abilities.fold_flat = true;
    else if (token === 'card') abilities.card = true;
    else if (token === 'buttons') abilities.buttons = true;
    else if (token === 'detail-link' || token === 'detail_link') abilities.detail_link = true;
    else if (token === 'no-markdown' || token === 'text-only') abilities.markdown = false;
    else if (token === 'hook') receipts.hook = true;
    else if (token === 'bridge') receipts.bridge = true;
    else if (token === 'detail-page' || token === 'detail_page') receipts.detail_page = true;
    else if (token === 'text') receipts.text = true;
  }
  return { abilities, receipts, source: 'header' };
}

/** 越权字段检测（ACP-4）：档案/声明里出现 can_delete / can_approve 等一律忽略并告警 */
export const FORBIDDEN_CAPABILITY_KEYS = [
  'can_delete', 'can_approve', 'can_write', 'can_purge', 'can_unlock', 'can_migrate', 'can_admin',
];

export function findForbiddenCapabilityKeys(value: unknown): string[] {
  const found = new Set<string>();
  const walk = (v: unknown, depth: number): void => {
    if (depth > 4 || !v || typeof v !== 'object') return;
    if (Array.isArray(v)) {
      for (const x of v) walk(x, depth + 1);
      return;
    }
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      if (FORBIDDEN_CAPABILITY_KEYS.includes(k.toLowerCase()) && val !== false && val != null) found.add(k);
      walk(val, depth + 1);
    }
  };
  walk(value, 0);
  return [...found];
}

/**
 * 能力协商：声明 > 档案（仅 active） > 实测（仅 active 且样本达标） > 种子 > 保守默认。
 * 判档结果与旧 `recallDisplayMode` 等价由调用方用种子保证（ACP-2）。
 */
export function resolveEchoProfile(input: ResolveEchoProfileInput): ResolvedEchoProfile {
  const mode = input.mode ?? 'shadow';
  const warnings: string[] = [];
  const profile = mode === 'active' ? input.profile ?? null : null;
  const abilities: AgentAbilities = { ...CONSERVATIVE_ABILITIES, ...input.seed };
  const receipts: AgentReceipts = { ...CONSERVATIVE_RECEIPTS, ...input.seed?.receipts };
  let source: ProfileSource = input.declared ? input.declared.source : input.seed ? 'seed' : 'default';
  let confidence: ProfileConfidence = input.declared ? 'declared' : input.seed ? 'verified' : 'default';

  if (profile) {
    if (profile.expires_at > 0 && profile.expires_at <= input.now) {
      warnings.push('profile_expired');
    } else {
      Object.assign(abilities, profile.abilities);
      Object.assign(receipts, profile.receipts);
      if (!input.declared) {
        source = profile.source;
        confidence = profile.confidence;
      }
    }
  }
  const observed = input.observed;
  const observedUsable = mode === 'active' && observed
    && (observed.samples ?? 0) >= 5 && (observed.consume_rate ?? 0) >= 0.8;
  if (observedUsable) {
    Object.assign(abilities, observed.abilities ?? {});
    Object.assign(receipts, observed.receipts ?? {});
    if (!input.declared && !profile) {
      source = 'observed';
      confidence = 'observed';
    }
  }
  if (input.declared) {
    Object.assign(abilities, input.declared.abilities);
    Object.assign(receipts, input.declared.receipts);
    // 声明与档案冲突：以声明为准，但留一条告警供观测
    if (profile) {
      for (const k of ABILITY_KEYS) {
        const a = input.declared.abilities[k];
        if (a !== undefined && (profile.abilities as unknown as Record<string, unknown>)[k] !== a) warnings.push('capability_conflict');
      }
    }
  }
  // ACP-4：整块扫描（含档案顶层与 abilities 内嵌），越权字段只告警、绝不进入判档结果。
  const forbidden = findForbiddenCapabilityKeys({
    declared: input.declared ?? null,
    profile: input.profile ?? null,
  });
  if (forbidden.length) warnings.push(`forbidden_capability:${forbidden.join(',')}`);
  if (abilities.max_detail_tokens > 3000) abilities.max_detail_tokens = 3000;
  if (!Number.isFinite(abilities.max_detail_tokens) || abilities.max_detail_tokens < 200) abilities.max_detail_tokens = 1200;

  // 渲染失败自愈：档案里连续 3 次失败 → 不按 fold 判档（降 compact），7 天后由探针恢复。
  if (profile && profile.failures.render >= 3) {
    abilities.fold = false;
    abilities.fold_flat = false;
    warnings.push('render_broken');
  }

  let displayMode: EchoDisplayMode;
  if (!abilities.markdown) displayMode = 'markdown-compact';
  else if (abilities.fold || abilities.fold_flat) displayMode = 'bubble-details';
  else if (input.detail) displayMode = 'markdown-full';
  else displayMode = 'markdown-compact';

  const receiptChannels = RECEIPT_KEYS.filter((k) => receipts[k] === true);
  if (receiptChannels.length === 0) warnings.push('no_receipt_channel');
  return {
    client_id: normalizeClientId(input.clientId),
    display_mode: displayMode,
    card: abilities.card,
    fold_flat: abilities.fold_flat,
    abilities,
    receipt_channels: receiptChannels,
    source,
    confidence,
    warnings,
  };
}

/* ---------- 档案持久化（config/agent-profiles/<client_id>.json，原子写 0600） ---------- */

export function agentProfilesDir(root: string): string {
  return join(root, 'config', 'agent-profiles');
}

export function agentProfilePath(root: string, clientId: string): string {
  return join(agentProfilesDir(root), `${normalizeClientId(clientId)}.json`);
}

function isBool(v: unknown): v is boolean {
  return typeof v === 'boolean';
}

/** 只按白名单重建档案：未知字段（含越权字段）一律丢弃，返回值附带 forbidden 列表 */
export function sanitizeProfile(raw: unknown): { profile: AgentCapabilityProfile | null; forbidden: string[] } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { profile: null, forbidden: [] };
  const r = raw as Record<string, unknown>;
  const forbidden = findForbiddenCapabilityKeys(r);
  const aRaw = (r.abilities && typeof r.abilities === 'object' ? r.abilities : {}) as Record<string, unknown>;
  const rRaw = (r.receipts && typeof r.receipts === 'object' ? r.receipts : {}) as Record<string, unknown>;
  const fRaw = (r.failures && typeof r.failures === 'object' ? r.failures : {}) as Record<string, unknown>;
  const abilities: AgentAbilities = {
    markdown: isBool(aRaw.markdown) ? aRaw.markdown : CONSERVATIVE_ABILITIES.markdown,
    fold: isBool(aRaw.fold) ? aRaw.fold : false,
    fold_flat: isBool(aRaw.fold_flat) ? aRaw.fold_flat : false,
    card: isBool(aRaw.card) ? aRaw.card : false,
    buttons: isBool(aRaw.buttons) ? aRaw.buttons : false,
    detail_link: isBool(aRaw.detail_link) ? aRaw.detail_link : true,
    max_detail_tokens: typeof aRaw.max_detail_tokens === 'number' && Number.isFinite(aRaw.max_detail_tokens)
      ? Math.min(3000, Math.max(200, Math.round(aRaw.max_detail_tokens))) : 1200,
  };
  const receipts: AgentReceipts = {
    hook: isBool(rRaw.hook) ? rRaw.hook : false,
    bridge: isBool(rRaw.bridge) ? rRaw.bridge : false,
    detail_page: isBool(rRaw.detail_page) ? rRaw.detail_page : true,
    text: isBool(rRaw.text) ? rRaw.text : true,
  };
  const source = typeof r.source === 'string' ? r.source : 'default';
  const confidence = typeof r.confidence === 'string' ? r.confidence : 'default';
  const profile: AgentCapabilityProfile = {
    schema: ECHO_PROFILE_SCHEMA,
    client_id: normalizeClientId(typeof r.client_id === 'string' ? r.client_id : 'unknown'),
    display_name: typeof r.display_name === 'string' ? r.display_name.slice(0, 80) : '',
    transport: r.transport === 'stdio' || r.transport === 'tcp' ? r.transport : 'http',
    abilities,
    receipts,
    source: (['header', 'initialize', 'onboard', 'seed', 'probe', 'observed', 'default'] as const)
      .includes(source as ProfileSource) ? source as ProfileSource : 'default',
    confidence: (['declared', 'verified', 'observed', 'default'] as const)
      .includes(confidence as ProfileConfidence) ? confidence as ProfileConfidence : 'default',
    verified_at: typeof r.verified_at === 'number' ? r.verified_at : null,
    last_seen_at: typeof r.last_seen_at === 'number' ? r.last_seen_at : 0,
    expires_at: typeof r.expires_at === 'number' ? r.expires_at : 0,
    failures: {
      render: typeof fRaw.render === 'number' && Number.isFinite(fRaw.render) ? fRaw.render : 0,
      receipt: typeof fRaw.receipt === 'number' && Number.isFinite(fRaw.receipt) ? fRaw.receipt : 0,
      last_at: typeof fRaw.last_at === 'number' ? fRaw.last_at : null,
    },
    evidence: Array.isArray(r.evidence) ? r.evidence.filter((x): x is string => typeof x === 'string').slice(0, 50) : [],
  };
  return { profile, forbidden };
}

export interface ReadAgentProfileResult {
  profile: AgentCapabilityProfile | null;
  corrupt: boolean;
  forbidden: string[];
}

/** 读档案：损坏 → corrupt=true（不覆盖原文件，用种子档继续） */
export function readAgentProfile(root: string, clientId: string): ReadAgentProfileResult {
  const file = agentProfilePath(root, clientId);
  if (!existsSync(file)) return { profile: null, corrupt: false, forbidden: [] };
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown;
    const { profile, forbidden } = sanitizeProfile(parsed);
    return { profile, corrupt: profile === null, forbidden };
  } catch {
    return { profile: null, corrupt: true, forbidden: [] };
  }
}

/**
 * 写档案：临时文件 + rename 原子替换，0600；变更前把旧版留成 `.prev.json`（支持按 request_id 回滚）。
 * 返回是否真的写了（内容未变则跳过，避免每次召回都重写盘）。
 */
export function writeAgentProfile(root: string, profile: AgentCapabilityProfile): boolean {
  const dir = agentProfilesDir(root);
  mkdirSync(dir, { recursive: true });
  const file = agentProfilePath(root, profile.client_id);
  const next = JSON.stringify(profile);
  if (existsSync(file)) {
    try {
      const prevText = readFileSync(file, 'utf8');
      if (prevText === next) return false;
      writeFileSync(`${file}.prev.json`, prevText, { encoding: 'utf8', mode: 0o600 });
    } catch {
      /* 旧版备份失败不阻断新写入 */
    }
  }
  const tmp = join(dirname(file), `.${profile.client_id}.${process.pid}.tmp`);
  writeFileSync(tmp, next, { encoding: 'utf8', mode: 0o600 });
  try { chmodSync(tmp, 0o600); } catch { /* Windows 上 chmod 语义有限，忽略 */ }
  renameSync(tmp, file);
  return true;
}
