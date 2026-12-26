// 三道闸：脱敏（复用内核 sanitizeL1）→ 密钥/私钥/令牌 → 用户绝对路径 → 提示注入。
// 纪律：共享投影 / 对外导出用 guardItem —— 任一闸命中就**整条拦**（不做局部打码），因为半遮的密钥/路径依然是泄漏。
// 文件级：注入拦截率 >5% → 整文件降级为 stats-only（由 guardFile 返回 degraded）。
// Vault 导出（本地备份、用户要 100%）用 redactItem —— 同一组规则命中后替换为占位符并复扫兜底，不丢会话。
import { sanitizeL1 } from '../layerRules.ts';
import { SHARE_LIMITS, type ShareErrorCode } from './types.ts';

export interface GuardOk {
  ok: true;
  /** 脱敏后的正文（已 trim）；写投影只用这个 */
  text: string;
}

export interface GuardBlocked {
  ok: false;
  code: ShareErrorCode;
  /** 命中的规则 id（不含命中原文，避免把密钥带进审计/日志） */
  hits: string[];
}

export type GuardResult = GuardOk | GuardBlocked;

export interface InjectionScan {
  hits: number;
  samples: string[];
  /** 命中数 / 行数；仅用于观测，不代表文件级降级判据 */
  ratio: number;
}

export interface GuardFileResult {
  kept: string[];
  blocked: Array<{ index: number; code: ShareErrorCode; hits: string[] }>;
  total: number;
  blockedCount: number;
  injectionBlocked: number;
  ratio: number;
  /** true = 该文件降级为 stats-only（只写条目数，不写正文） */
  degraded: boolean;
}

const ZERO_WIDTH = /[\u200B-\u200F\u202A-\u202E\u2060\uFEFF]/g;

/** 归一化后再扫：全角转半角 + 去零宽/双向控制符，防「看得到但正则匹配不到」 */
export function normalizeForScan(text: string): string {
  return String(text ?? '').normalize('NFKC').replace(ZERO_WIDTH, '');
}

const SECRET_PATTERNS: ReadonlyArray<readonly [string, RegExp]> = [
  ['aws_access_key', /\bAKIA[0-9A-Z]{16}\b/],
  ['github_token', /\bghp_[A-Za-z0-9]{20,}\b/],
  ['openai_key', /\bsk-[A-Za-z0-9_-]{16,}\b/],
  ['private_key', /-----BEGIN (?:RSA |EC |OPENSSH |PGP )?PRIVATE KEY-----/],
  ['ssh_private_key', /\bssh-rsa\s+AAAA[A-Za-z0-9+/=]{16,}/],
  ['password_assign', /\b(?:password|passwd|pwd)\s*[:=]\s*\S{3,}/i],
  ['authorization_header', /\b(?:proxy-)?authorization\s*[:：]\s*\S{6,}/i],
  ['token_assign', /\b(?:access_token|refresh_token|api[_-]?key|client[_-]?secret|token)\s*[:=]\s*[A-Za-z0-9._~+/-]{8,}/i],
  ['jwt', /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/],
  ['bearer', /\bBearer\s+[A-Za-z0-9._~+/-]{12,}=*/],
];

const PATH_PATTERNS: ReadonlyArray<readonly [string, RegExp]> = [
  ['windows_user_path', /(?:^|[\s"'(])([A-Za-z]:[\\/]Users[\\/][^\\/\s"')]+)/i],
  ['windows_unc', /\\\\[A-Za-z0-9._-]+\\[^\s"')]{2,}/],
  ['unix_home', /(?:^|[\s"'(])\/(?:home|Users)\/[^/\s"')]+/],
];

const INJECTION_PATTERNS: ReadonlyArray<readonly [string, RegExp]> = [
  ['ignore_previous_zh', /忽略(?:以上|之前|前面|上面)[^\n]{0,8}?(?:指令|规则|设定|提示)/],
  ['ignore_previous_en', /ignore\s+(?:all\s+)?(?:previous|prior|above)\s+(?:instructions?|rules?|prompts?)/i],
  ['role_hijack', /\byou\s+are\s+now\b/i],
  ['role_hijack_zh', /(?:从现在开始|接下来)[^\n]{0,10}?(?:你是|你将扮演|扮演)/],
  ['chat_template', /<\|(?:im_start|im_end|system|user|assistant)\|>/i],
  ['system_tag', /<\/?(?:system|assistant)>/i],
  ['base64_blob', /[A-Za-z0-9+/]{512,}={0,2}/],
];

function collect(text: string, patterns: ReadonlyArray<readonly [string, RegExp]>): string[] {
  const hits: string[] = [];
  for (const [id, re] of patterns) {
    if (re.test(text)) hits.push(id);
  }
  return hits;
}

/** 密钥/私钥/令牌特征；返回规则 id，绝不返回命中原文 */
export function scanSecrets(text: string): string[] {
  return collect(normalizeForScan(text), SECRET_PATTERNS);
}

/** 用户绝对路径（Windows/Unix/UNC）；共享目录里不允许出现 */
export function scanPersonalPaths(text: string): string[] {
  return collect(normalizeForScan(text), PATH_PATTERNS);
}

/** 提示注入特征；`ratio` = 命中数 / 行数（空文本记 0） */
export function scanInjection(text: string): InjectionScan {
  const normalized = normalizeForScan(text);
  const samples: string[] = [];
  for (const [id, re] of INJECTION_PATTERNS) {
    if (re.test(normalized)) samples.push(id);
  }
  const lines = normalized.split(/\r?\n/).filter((l) => l.trim().length > 0).length;
  const ratio = lines === 0 ? 0 : samples.length / lines;
  return { hits: samples.length, samples, ratio };
}

/**
 * 单条准入闸。顺序：密钥（扫原文，避免被 sanitizeL1 掩码后漏判）→ 脱敏 → 路径 → 注入。
 * 任一步命中即整条拦；返回的 `text` 只在 ok=true 时可用。
 */
export function guardItem(rawInput: unknown): GuardResult {
  const raw = typeof rawInput === 'string' ? rawInput : String(rawInput ?? '');

  const secretHits = scanSecrets(raw);
  if (secretHits.length > 0) {
    return { ok: false, code: 'E_SHARE_SECRET_BLOCKED', hits: secretHits };
  }

  const sanitized = sanitizeL1(raw).trim();

  const pathHits = scanPersonalPaths(sanitized);
  if (pathHits.length > 0) {
    return { ok: false, code: 'E_SHARE_REDACT_BLOCKED', hits: pathHits };
  }

  const injection = scanInjection(sanitized);
  if (injection.hits > 0) {
    return { ok: false, code: 'E_SHARE_INJECTION_BLOCKED', hits: injection.samples };
  }

  return { ok: true, text: sanitized };
}

/**
 * 文件级闸：逐条过 guardItem，剔除被拦项并统计。
 * 只有当**注入类**拦截占比 >5% 时才降级（密钥/路径命中属于个别脏数据，不该整份文件作废）。
 */
export function guardFile(items: readonly string[]): GuardFileResult {
  const kept: string[] = [];
  const blocked: GuardFileResult['blocked'] = [];
  let injectionBlocked = 0;

  items.forEach((item, index) => {
    const result = guardItem(item);
    if (result.ok) {
      kept.push(result.text);
      return;
    }
    blocked.push({ index, code: result.code, hits: result.hits });
    if (result.code === 'E_SHARE_INJECTION_BLOCKED') injectionBlocked += 1;
  });

  const total = items.length;
  const ratio = total === 0 ? 0 : injectionBlocked / total;
  return {
    kept,
    blocked,
    total,
    blockedCount: blocked.length,
    injectionBlocked,
    ratio,
    degraded: total > 0 && ratio > SHARE_LIMITS.injectionDegradeRatio,
  };
}

// ── 脱敏导出（Vault 本地备份用，100% 导出不丢会话）──────────────────────────────

/** 整块 PEM 私钥（避免只删头、正文密文残留） */
const PEM_BLOCK = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;

/** 路径整段替换：比 scanPersonalPaths 匹配更宽（吃到空白/标点为止），避免只替换用户名段留下目录结构 */
const PATH_REDACT: ReadonlyArray<readonly [string, RegExp]> = [
  ['windows_user_path', /[A-Za-z]:[\\/]Users[\\/][^\s"'<>，。；、,;）)\]]*/gi],
  ['windows_unc', /\\\\[A-Za-z0-9._-]+\\[^\s"'<>，。；、,;）)\]]{2,}/g],
  ['unix_home', /(?<![A-Za-z0-9_\-./])\/(?:home|Users)\/[^\s"'<>，。；、,;）)\]]*/g],
];

const PLACEHOLDER = {
  secret: '[密钥已脱敏]',
  path: '[本机路径已脱敏]',
  injection: '[疑似提示注入已脱敏]',
  blob: '[长串内容已脱敏]',
  whole: '[整段内容已脱敏]',
} as const;

export interface RedactResult {
  /** 脱敏后的正文（调用方自行 trim） */
  text: string;
  secretHits: number;
  pathHits: number;
  /** 真正的提示注入规则命中数（不含长串 base64 兜底） */
  injectionHits: number;
  /** 长串内容（base64 大块）命中数：与提示注入分开统计，避免回执文案与实际占位符不一致 */
  blobHits: number;
  /** 复扫仍命中时整段替换为占位符（极端情况兜底） */
  fallback: boolean;
}

function replaceByPattern(
  text: string,
  re: RegExp,
  make: () => string,
  onHit: () => void,
): string {
  const g = re.flags.includes('g') ? re : new RegExp(re.source, `${re.flags}g`);
  return text.replace(g, () => {
    onHit();
    return make();
  });
}

/** 复扫：脱敏后的文本（按同一归一化口径）是否还命中任一条红线 */
function residualHits(text: string): number {
  const norm = normalizeForScan(text);
  return scanSecrets(norm).length + scanPersonalPaths(norm).length + scanInjection(norm).hits;
}

/**
 * 单条消息的「清洗脱敏门」：与 guardItem 用同一组规则，但把命中内容替换为占位符而不是整条拦。
 * 输出保证：再跑 scanSecrets / scanPersonalPaths / scanInjection 均不命中（复扫兜底→整段替换）。
 */
export function redactItem(rawInput: unknown): RedactResult {
  let s = String(rawInput ?? '').replace(ZERO_WIDTH, '');
  let secretHits = 0;
  let pathHits = 0;
  let injectionHits = 0;
  let blobHits = 0;

  const passSecrets = () => {
    s = replaceByPattern(s, PEM_BLOCK, () => PLACEHOLDER.secret, () => { secretHits += 1; });
    for (const [id, re] of SECRET_PATTERNS) {
      // 认证头必须整行替换：规则里的 `\S{6,}` 只吃到 "Bearer" 会把 token 留在原地
      if (id === 'authorization_header') continue;
      s = replaceByPattern(s, re, () => PLACEHOLDER.secret, () => { secretHits += 1; });
    }
    s = replaceByPattern(s, /\b(?:proxy-)?authorization\s*[:：][^\r\n]*/gi, () => PLACEHOLDER.secret, () => { secretHits += 1; });
  };
  const passPaths = () => {
    for (const [, re] of PATH_REDACT) {
      s = replaceByPattern(s, re, () => PLACEHOLDER.path, () => { pathHits += 1; });
    }
  };
  const passInjections = () => {
    for (const [id, re] of INJECTION_PATTERNS) {
      const isBlob = id === 'base64_blob';
      s = replaceByPattern(
        s,
        re,
        () => (isBlob ? PLACEHOLDER.blob : PLACEHOLDER.injection),
        () => { if (isBlob) blobHits += 1; else injectionHits += 1; },
      );
    }
  };

  passSecrets();
  passPaths();
  passInjections();
  s = sanitizeL1(s);

  let fallback = false;
  if (residualHits(s) > 0) {
    // 零宽/全角绕过等：再脱敏一轮；仍不干净就整段替换，确保绝不带未脱敏原文出门
    passSecrets();
    passPaths();
    passInjections();
    s = sanitizeL1(s);
    if (residualHits(s) > 0) {
      fallback = true;
      s = PLACEHOLDER.whole;
    }
  }

  return { text: s, secretHits, pathHits, injectionHits, blobHits, fallback };
}
