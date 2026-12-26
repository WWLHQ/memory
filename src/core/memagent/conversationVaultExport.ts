// 记忆库 → 知识库（Obsidian Vault）的单向脱敏 Markdown 导出。
//
// 两个系统的边界（2026-12-25 用户明确）：记忆库是 L0/L1–L6 主账本，知识库是人读/人管/ Git 回滚的
// 可读备份源。本模块只把「已入库的网页对话」清洗脱敏后写成 Markdown，绝不回灌主库、绝不接触 L0 密文、
// 绝不写共享投影目录（exports/agent-memory-share/，会被重投影覆盖）。
//
// 安全口径：
//   · 每条消息正文过清洗脱敏门 redactItem（sanitizeL1 + 密钥/用户绝对路径/提示注入 → 替换为占位符，并复扫兜底），
//     命中不再整篇拒收，保证 100% 入库（用户 2026-12-26 明确要求）；
//   · 落位固定在 <Vault 根>/<归档子路径>/，默认 08_Material_素材/AI对话归档/，子路径可由用户改（禁止越界）；不覆盖已有文件；
//   · frontmatter 记 sha256，同内容换名也不重复落盘；单文件上限 50MB；
//   · 时间一律北京时间（Asia/Shanghai，UTC+08:00）。

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve as resolvePath, sep } from 'node:path';
import { webchatSiteLabel } from '../../shared/webchatSites.ts';
import { VAULT_ARCHIVE_FRONTMATTER_LINE } from '../../shared/vaultArchiveMark.ts';
import { redactItem } from './share/guard.ts';

/** 默认导出根（仅作为默认路径前缀；导出路径本身是独立绝对路径，不依赖 Vault 根） */
export const VAULT_EXPORT_DEFAULT_ROOT = 'D:/Work Folder/Obsidian Vault';
/** 旧配置（vaultRoot + 相对子路径）迁移时用的默认子路径 */
export const VAULT_EXPORT_SUBDIR = join('08_Material_素材', 'AI对话归档');
export const VAULT_EXPORT_DEFAULT_SUBDIR = '08_Material_素材/AI对话归档';
export const AGENT_EXPORT_DEFAULT_SUBDIR = '08_Material_素材/Agent对话归档';
/** 网页 / Agent 对话的默认绝对导出目录（D:\Work Folder\Obsidian Vault\08_Material_素材\ 只是默认位置，缺失时导出会让用户重新指定） */
export const VAULT_EXPORT_DEFAULT_DIR = 'D:/Work Folder/Obsidian Vault/08_Material_素材/AI对话归档';
export const AGENT_EXPORT_DEFAULT_DIR = 'D:/Work Folder/Obsidian Vault/08_Material_素材/Agent对话归档';
/** 单文件体积红线（与 vault_guard.py 的 >50MB 红线一致） */
export const VAULT_EXPORT_MAX_BYTES = 50 * 1024 * 1024;
/** 仅从网页采集的会话导出；agent 名默认取这里的站点中文名 */
export const WEBCHAT_EXPORT_AGENT_PREFIX = 'webchat-export:';

export interface VaultExportConfig {
  /** 开启后每次采集成功自动导出本轮新入库对话；关闭时只保留手动全量导出 */
  enabled: boolean;
  /** 指定 agent 名字；空串 = 自动取采集站点 */
  agentName: string;
  /** 网页对话导出目录（独立绝对路径，默认 08_Material_素材/AI对话归档） */
  archiveDir: string;
  /** Agent 对话导出目录（独立绝对路径，默认 08_Material_素材/Agent对话归档） */
  agentArchiveDir: string;
}

export const DEFAULT_VAULT_EXPORT_CONFIG: VaultExportConfig = {
  enabled: false,
  agentName: '',
  archiveDir: VAULT_EXPORT_DEFAULT_DIR,
  agentArchiveDir: AGENT_EXPORT_DEFAULT_DIR,
};

export interface VaultConversationTurn {
  role: string;
  content: string;
}

export interface VaultConversation {
  session_id: string;
  /** webchat-export:<site> 中的 site，或空串 */
  site: string;
  title: string;
  source_locator?: string;
  created_at: number;
  turns: readonly VaultConversationTurn[];
}

/** 脱敏统计（会话份数）：sessions=发生过脱敏的会话数；各类为命中该类的会话数（可重叠，不相加） */
export interface VaultRedactionStats {
  sessions: number;
  secret: number;
  path: number;
  injection: number;
  /** 长串内容（base64 大块）命中会话数 */
  blob?: number;
  /** 仅靠复扫兜底整段脱敏的会话数 */
  whole?: number;
}

export function emptyVaultRedactionStats(): VaultRedactionStats {
  return { sessions: 0, secret: 0, path: 0, injection: 0 };
}

export interface VaultExportResult {
  ok: boolean;
  written: number;
  /** skipped = skippedExisting + skippedDuplicate（保持旧口径不变） */
  skipped: number;
  /** 跳过拆分：目录里已存在相同正文的文件（含同名文件已存在） */
  skippedExisting: number;
  /** 跳过拆分：同一批次里先出现的相同正文（同批重复副本） */
  skippedDuplicate: number;
  /** 无正文会话（0 轮次 / 清洗后为空）：无内容可导，不算拒收也不算跳过 */
  empty: number;
  rejected: number;
  /** 脱敏统计：命中密钥/用户绝对路径/提示注入的会话改为占位符后照常导出，不再拒收 */
  redacted: VaultRedactionStats;
  /** 写入的文件相对名（不含绝对路径，避免个人信息进 UI） */
  files: string[];
  /** 人话原因，不含原始 JSON / payload */
  errors: string[];
  dir: string;
  /** 导出目录不存在：导出未执行，前端应引导用户重新指定导出路径 */
  dirMissing?: boolean;
  error?: string;
}

interface VaultFs {
  existsSync: typeof existsSync;
  mkdirSync: typeof mkdirSync;
  readdirSync: typeof readdirSync;
  readFileSync: typeof readFileSync;
  writeFileSync: typeof writeFileSync;
}

const defaultFs: VaultFs = { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync };

/** 北京时间 ISO 串（+08:00），不依赖进程时区 */
export function beijingIso(ms: number): string {
  const d = new Date(ms + 8 * 60 * 60_000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}T${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}+08:00`;
}

/** 北京时间日期 YYYY-MM-DD（文件名用） */
export function beijingDate(ms: number): string {
  return beijingIso(ms).slice(0, 10);
}

/** 清洗文件名段：非法字符与空白统一替换成下划线，长度封顶 */
export function safeFileNameSegment(value: string, max = 40): string {
  let out = '';
  for (const ch of String(value ?? '')) {
    const code = ch.charCodeAt(0);
    out += (code < 32 || '<>:"/\\|?*'.includes(ch)) ? '_' : ch;
  }
  return out.replace(/\s+/g, '_').replace(/^_+|_+$/g, '').slice(0, max) || 'unknown';
}

/** 仅允许显式传入的站点名，绝不让会话内容决定 agent 字段 */
export function resolveAgentName(config: VaultExportConfig, site: string): string {
  const custom = String(config.agentName ?? '').trim();
  if (custom) return safeFileNameSegment(custom, 40);
  const key = String(site ?? '').replace(WEBCHAT_EXPORT_AGENT_PREFIX, '').trim();
  if (!key) return 'webchat';
  return safeFileNameSegment(webchatSiteLabel(key), 40);
}

/**
 * 规范化导出目录（独立绝对路径，不相对 Vault 根）：去首尾空白；空串回落默认值。
 * 只接受绝对路径（盘符或根斜杠），含 NUL 一律拒绝；相对路径（含 ..）直接拒绝。
 */
export function normalizeExportDir(
  value: string | undefined | null,
  fallback: string = VAULT_EXPORT_DEFAULT_DIR,
): string {
  const raw = String(value ?? '').trim();
  if (!raw) return fallback;
  if (raw.includes('\0')) throw new Error('导出路径不合法');
  const slashed = raw.replace(/\\/g, '/');
  const absolute = /^[A-Za-z]:\//.test(slashed) || slashed.startsWith('/') || /^[A-Za-z]:$/.test(slashed);
  if (!absolute) throw new Error('请填写完整的绝对路径（例如 D:\\Work Folder\\Obsidian Vault\\08_Material_素材\\AI对话归档）');
  return resolvePath(raw);
}

/** 目标导出目录唯一判据：配置里的绝对路径本身；空/相对/非法直接拒绝 */
export function resolveExportDir(exportDir?: string): string {
  const dir = normalizeExportDir(exportDir, '');
  if (!dir) throw new Error('导出路径为空，请先指定导出目录');
  return dir;
}

/** 旧配置迁移用：把「vaultRoot + 相对子路径」规范成相对子路径（仅用于读旧配置，新配置不再使用） */
function normalizeLegacySubdir(
  value: string | undefined | null,
  fallback: string,
): string {
  const raw = String(value ?? '').trim();
  if (!raw) return fallback;
  if (raw.includes('\0')) throw new Error('归档子路径不合法');
  const slashed = raw.replace(/\\/g, '/');
  if (/^[A-Za-z]:/.test(slashed) || slashed.startsWith('/')) throw new Error('旧归档子路径必须相对 Vault 根');
  const unified = slashed.replace(/^\/+|\/+$/g, '');
  if (!unified) return fallback;
  const parts = unified.split('/').filter((p) => p.length > 0);
  if (parts.length === 0) return fallback;
  if (parts.some((p) => p === '.' || p === '..')) throw new Error('旧归档子路径不能包含 . 或 ..');
  return parts.join('/');
}

/** 兼容旧版配置：由 vaultRoot + 相对子路径拼出绝对导出目录（只读旧配置时用） */
function legacyExportDir(
  legacyRoot: unknown,
  legacySubdir: unknown,
  fallbackSubdir: string,
  fallbackDir: string,
): string {
  try {
    const root = typeof legacyRoot === 'string' && legacyRoot.trim() ? legacyRoot.trim() : VAULT_EXPORT_DEFAULT_ROOT;
    const sub = normalizeLegacySubdir(
      typeof legacySubdir === 'string' ? legacySubdir : undefined,
      fallbackSubdir,
    );
    return resolvePath(root, sub);
  } catch {
    return resolvePath(fallbackDir);
  }
}

/** 一对话一文件：<北京时间日期>_<agent>_<session_id末8位>.md */
export function vaultFileName(conv: VaultConversation, config: VaultExportConfig, nowMs: number): string {
  const short = safeFileNameSegment(conv.session_id, 40).slice(-8) || 'session';
  return `${beijingDate(nowMs)}_${resolveAgentName(config, conv.site)}_${short}.md`;
}

/** YAML 单引号转义（值里的单引号写成两个） */
function yaml(value: string): string {
  return `'${String(value ?? '').replace(/'/g, "''")}'`;
}

/**
 * 正文渲染：每条消息过清洗脱敏门（redactItem，命中即替换占位符并复扫兜底），不再整篇拒收。
 * 仅会话标识缺失 / 无正文 / 超 50MB 上限时返回失败原因。
 */
export function renderConversationMarkdown(
  conv: VaultConversation,
  config: VaultExportConfig,
  nowMs: number,
): { text: string; sha256: string; agent: string; redactions: { secret: boolean; path: boolean; injection: boolean; blob: boolean; whole: boolean } } | { ok: false; reason: string } {
  if (!conv || !conv.session_id) return { ok: false, reason: '会话标识缺失' };
  const turns = Array.isArray(conv.turns) ? conv.turns : [];
  if (turns.length === 0) return { ok: false, reason: '会话没有可导出的对话正文' };

  const cleaned: Array<{ role: '用户' | '助手'; text: string }> = [];
  const redactions = { secret: false, path: false, injection: false, blob: false, whole: false };
  for (const turn of turns) {
    const role = turn.role === 'user' ? '用户' : turn.role === 'assistant' ? '助手' : null;
    if (!role) continue;
    const redacted = redactItem(turn.content);
    if (redacted.secretHits > 0) redactions.secret = true;
    if (redacted.pathHits > 0) redactions.path = true;
    if (redacted.injectionHits > 0) redactions.injection = true;
    if (redacted.blobHits > 0) redactions.blob = true;
    // 整段兜底只记 whole，不冒充命中密钥/路径/注入三类，避免分类计数与实际占位符对不上
    if (redacted.fallback) redactions.whole = true;
    const text = redacted.text.trim();
    if (text) cleaned.push({ role, text });
  }
  if (cleaned.length === 0) return { ok: false, reason: '脱敏后没有可导出的正文' };

  // 标题与来源定位也过同一扇脱敏门（标题/定位来自网页，可能带路径或密钥）
  const titleRed = redactItem(String(conv.title ?? ''));
  const titleText = titleRed.text.replace(/[\r\n]+/g, ' ').trim() || '未命名对话';
  const locRed = redactItem(String(conv.source_locator ?? ''));
  const locText = locRed.text.replace(/[\r\n]+/g, ' ').trim();
  for (const r of [titleRed, locRed]) {
    if (r.secretHits > 0) redactions.secret = true;
    if (r.pathHits > 0) redactions.path = true;
    if (r.injectionHits > 0) redactions.injection = true;
    if (r.blobHits > 0) redactions.blob = true;
    if (r.fallback) redactions.whole = true;
  }

  const body = cleaned.map((m) => `## ${m.role}\n\n${m.text}`).join('\n\n');
  const sha = createHash('sha256').update(body, 'utf8').digest('hex');
  const agent = resolveAgentName(config, conv.site);
  const lines = [
    '---',
    `agent: ${yaml(agent)}`,
    `site: ${yaml(conv.site || 'webchat')}`,
    `session_id: ${yaml(conv.session_id)}`,
    `title: ${yaml(titleText)}`,
    `sha256: ${yaml(sha)}`,
    `collected_at: ${yaml(beijingIso(nowMs))}`,
    `source_locator: ${yaml(locText)}`,
    VAULT_ARCHIVE_FRONTMATTER_LINE,
    'project_id: P1',
    '---',
    '',
    `# ${titleText}`,
    '',
    body,
    '',
  ];
  const text = lines.join('\n');
  if (Buffer.byteLength(text, 'utf8') > VAULT_EXPORT_MAX_BYTES) {
    return { ok: false, reason: '单篇超过 50MB 上限' };
  }
  return { text, sha256: sha, agent, redactions };
}

/** 扫目标目录已有 frontmatter 的 sha256，实现「同内容换会话名也不重复落盘」 */
function existingHashes(dir: string, fs: VaultFs): Set<string> {
  const out = new Set<string>();
  let names: string[];
  try { names = fs.readdirSync(dir); } catch { return out; }
  for (const name of names) {
    if (!name.endsWith('.md')) continue;
    try {
      const head = fs.readFileSync(join(dir, name), 'utf8').slice(0, 4096);
      const m = /^sha256:\s*'([a-f0-9]{64})'/m.exec(head);
      if (m) out.add(m[1]);
    } catch {
      /* 单个文件读不到不阻塞整批 */
    }
  }
  return out;
}

export interface ExportConversationsOptions {
  config: VaultExportConfig;
  conversations: readonly VaultConversation[];
  /** 只导出这些 session_id（增量采集用）；不传则导出全部 */
  sessionIds?: readonly string[];
  /** 测试注入时钟 */
  now?: () => number;
  /** 测试注入文件系统 */
  fs?: VaultFs;
  /** 落盘后回调（只传文件名与哈希，不传正文） */
  onExported?: (info: { file: string; sha256: string; agent: string }) => void;
}

/**
 * 批量导出：默认关时零写入；只对指定会话/全部会话做「脱敏 + 安检 + 幂等 + 越界校验」。
 * 绝不覆盖、绝不反向删除 Vault 或记忆库。
 */
export function exportConversationsToVault(opts: ExportConversationsOptions): VaultExportResult {
  const now = opts.now ?? Date.now;
  const fs = opts.fs ?? defaultFs;
  const config = opts.config;
  let dir: string;
  try {
    dir = resolveExportDir(config.archiveDir);
  } catch (e) {
    return {
      ok: false, written: 0, skipped: 0, skippedExisting: 0, skippedDuplicate: 0, empty: 0, rejected: 0,
      redacted: emptyVaultRedactionStats(), files: [], dir: '',
      errors: [String((e as Error)?.message ?? e)], error: String((e as Error)?.message ?? e),
    };
  }
  if (!config.enabled) {
    return {
      ok: true, written: 0, skipped: 0, skippedExisting: 0, skippedDuplicate: 0, empty: 0, rejected: 0,
      redacted: emptyVaultRedactionStats(), files: [], errors: [], dir, error: '自动导出未开启',
    };
  }
  // 导出目录必须已存在：默认目录（D:\Work Folder\Obsidian Vault\08_Material_素材\...）缺失时
  // 不擅自建目录，直接返回 dirMissing，由界面引导用户重新指定导出路径后再导。
  if (!fs.existsSync(dir)) {
    const error = '导出路径不存在，请先指定导出路径';
    return {
      ok: false, written: 0, skipped: 0, skippedExisting: 0, skippedDuplicate: 0, empty: 0, rejected: 0,
      redacted: emptyVaultRedactionStats(), files: [], dir, dirMissing: true, errors: [error], error,
    };
  }
  const wanted = opts.sessionIds ? new Set(opts.sessionIds) : null;
  const list = wanted
    ? opts.conversations.filter((c) => wanted.has(c.session_id))
    : opts.conversations;
  if (list.length === 0) {
    return {
      ok: true, written: 0, skipped: 0, skippedExisting: 0, skippedDuplicate: 0, empty: 0, rejected: 0,
      redacted: emptyVaultRedactionStats(), files: [], errors: [], dir,
    };
  }
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch (e) {
    const error = `无法创建归档目录：${String((e as Error)?.message ?? e)}`;
    return {
      ok: false, written: 0, skipped: 0, skippedExisting: 0, skippedDuplicate: 0, empty: 0, rejected: 0,
      redacted: emptyVaultRedactionStats(), files: [], errors: [error], dir, error,
    };
  }
  // 两种「跳过」严格分开记账：
  //   dirHashes    = 导出前目录里已有文件的 sha256（上次/以前就归档过）
  //   batchHashes  = 本轮已写入或已判重过的 sha256（同批内重复副本）
  const dirHashes = existingHashes(dir, fs);
  const batchHashes = new Set<string>();
  const result: VaultExportResult = {
    ok: true, written: 0, skipped: 0, skippedExisting: 0, skippedDuplicate: 0, empty: 0, rejected: 0,
    redacted: emptyVaultRedactionStats(), files: [], errors: [], dir,
  };
  const countSkip = (kind: 'existing' | 'duplicate') => {
    result.skipped += 1;
    if (kind === 'existing') result.skippedExisting += 1;
    else result.skippedDuplicate += 1;
  };
  for (const conv of list) {
    const rendered = renderConversationMarkdown(conv, config, now());
    if ('ok' in rendered && rendered.ok === false) {
      // 空会话（没有可导出正文）单独计，不算拒收——否则回执里的「拒收」会被误读成脱敏/安检拦截
      if (rendered.reason === '会话没有可导出的对话正文' || rendered.reason === '脱敏后没有可导出的正文') {
        result.empty += 1;
        continue;
      }
      result.rejected += 1;
      result.errors.push(rendered.reason);
      continue;
    }
    const { text, sha256, agent, redactions } = rendered as {
      text: string; sha256: string; agent: string;
      redactions: { secret: boolean; path: boolean; injection: boolean; blob: boolean; whole: boolean };
    };
    if (dirHashes.has(sha256)) { countSkip('existing'); continue; }
    if (batchHashes.has(sha256)) { countSkip('duplicate'); continue; }
    const name = vaultFileName(conv, config, now());
    const target = join(dir, name);
    // 目录穿越兜底：文件名由纯清洗后的片段拼出，但仍二次校验最终路径在允许目录内
    if (resolvePath(target).startsWith(dir + sep) !== true || basename(target) !== name) {
      result.rejected += 1;
      result.errors.push('文件路径越界，已拒收');
      continue;
    }
    if (fs.existsSync(target)) { countSkip('existing'); batchHashes.add(sha256); continue; }
    try {
      fs.writeFileSync(target, text, { encoding: 'utf8', flag: 'wx' });
      batchHashes.add(sha256);
      result.written += 1;
      if (redactions.secret || redactions.path || redactions.injection || redactions.blob || redactions.whole) {
        result.redacted.sessions += 1;
        if (redactions.secret) result.redacted.secret += 1;
        if (redactions.path) result.redacted.path += 1;
        if (redactions.injection) result.redacted.injection += 1;
        if (redactions.blob) result.redacted.blob = (result.redacted.blob ?? 0) + 1;
        if (redactions.whole) result.redacted.whole = (result.redacted.whole ?? 0) + 1;
      }
      result.files.push(name);
      opts.onExported?.({ file: name, sha256, agent });
    } catch (e) {
      const code = (e as NodeJS.ErrnoException)?.code;
      if (code === 'EEXIST') { countSkip('existing'); batchHashes.add(sha256); continue; }
      result.rejected += 1;
      result.errors.push(`写入失败：${String((e as Error)?.message ?? e)}`);
    }
  }
  return result;
}

/** 配置文件读写（只存路径与开关，不含正文/密钥） */
export function readVaultExportConfig(
  file: string,
  fs: Pick<VaultFs, 'existsSync' | 'readFileSync'> = defaultFs,
): VaultExportConfig {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<VaultExportConfig> & {
      vaultRoot?: unknown; archiveSubdir?: unknown; agentArchiveSubdir?: unknown;
    };
    const pickDir = (value: unknown, legacyRoot: unknown, legacySub: unknown, fallbackSub: string, fallbackDir: string): string => {
      if (typeof value === 'string' && value.trim()) {
        try { return normalizeExportDir(value, fallbackDir); } catch { return resolvePath(fallbackDir); }
      }
      // 旧配置（vaultRoot + 相对子路径）自动迁移成绝对导出路径
      if (raw.vaultRoot !== undefined || legacySub !== undefined) {
        return legacyExportDir(legacyRoot, legacySub, fallbackSub, fallbackDir);
      }
      return resolvePath(fallbackDir);
    };
    return {
      enabled: raw.enabled === true,
      agentName: typeof raw.agentName === 'string' ? raw.agentName : '',
      archiveDir: pickDir(raw.archiveDir, raw.vaultRoot, raw.archiveSubdir, VAULT_EXPORT_DEFAULT_SUBDIR, VAULT_EXPORT_DEFAULT_DIR),
      agentArchiveDir: pickDir(raw.agentArchiveDir, raw.vaultRoot, raw.agentArchiveSubdir, AGENT_EXPORT_DEFAULT_SUBDIR, AGENT_EXPORT_DEFAULT_DIR),
    };
  } catch {
    return {
      ...DEFAULT_VAULT_EXPORT_CONFIG,
      archiveDir: resolvePath(VAULT_EXPORT_DEFAULT_DIR),
      agentArchiveDir: resolvePath(AGENT_EXPORT_DEFAULT_DIR),
    };
  }
}

export function writeVaultExportConfig(
  file: string,
  config: VaultExportConfig,
  fs: Pick<VaultFs, 'mkdirSync' | 'writeFileSync'> = defaultFs,
): VaultExportConfig {
  const safe: VaultExportConfig = {
    enabled: config.enabled === true,
    agentName: String(config.agentName ?? '').trim(),
    archiveDir: normalizeExportDir(config.archiveDir, VAULT_EXPORT_DEFAULT_DIR),
    agentArchiveDir: normalizeExportDir(config.agentArchiveDir, AGENT_EXPORT_DEFAULT_DIR),
  };
  fs.mkdirSync(resolvePath(file, '..'), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(safe, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  return safe;
}
