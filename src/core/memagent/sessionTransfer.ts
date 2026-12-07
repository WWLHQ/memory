// 跨设备会话包（P2）：只导出摘要 + 脱敏 L1 轮次，不导出 L0 密文。
//
// 设计边界：
//   · 文件是 AES-256-GCM 加密的信封，口令只在本机内存中使用；错误口令不得泄露任何明文；
//   · 导入按 session_key 合并：同一来源会话在本机已存在时复用它，不覆盖本地已有轮次；
//   · 只接受 schema 明确、字段类型正确的包；损坏/超大/越权一律拒绝，不“尽量修”；
//   · 导入不写 memories 表，不触发 L0；team 可见性在缺少团队归属时降级为 private。
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { projectInScope, sessionInAccountScope, type ScopeAccount } from './mcpAuth.ts';
import type { SessionStore } from './sessionStore.ts';
import type { SessionRole, SessionTurnInput, SessionVisibility } from './sessionTypes.ts';
import { isSessionVisibility } from './sessionTypes.ts';
import { parseStoredSummary, renderSummaryText } from './sessionSummary.ts';

const PACK_FORMAT = 'mam.session.pack';
const PACK_SCHEMA = 'memagent.session.pack.v1';
const PACK_VERSION = 1;
const MAX_PACK_BYTES = 24 * 1024 * 1024;
const MAX_SESSIONS = 50;
const MAX_TURNS_PER_SESSION = 500;

export interface TransferTurn {
  seq: number;
  role: SessionRole;
  content: string;
  content_sha: string;
  ts?: number;
  mem_id?: string;
}

export interface TransferSession {
  session_key: string;
  session_id: string;
  project_id: string;
  source_agent: string;
  /** 来源定位（相对路径/原生 ID）；只作重扫对齐，不含正文。 */
  source_locator?: string;
  title: string;
  visibility: SessionVisibility;
  status: string;
  started_at?: number;
  ended_at?: number;
  last_activity_at: number;
  summary_json?: string;
  summary_text?: string;
  summary_version?: number;
  summary_source?: string;
  summary_model?: string;
  summary_at?: number;
  summary_confidence?: number;
  turns: TransferTurn[];
}

export interface SessionTransferPlain {
  schema: typeof PACK_SCHEMA;
  exported_at: number;
  project_id: string;
  sessions: TransferSession[];
}

export interface SessionExportResult {
  ok: true;
  filename: string;
  json: string;
  bytes: number;
  sessions: number;
  turns: number;
}

export interface SessionImportResult {
  ok: true;
  imported: number;
  merged: number;
  skipped: number;
  turns_imported: number;
  sessions: Array<{ from: string; to: string }>;
  warnings: string[];
}

function fail(message: string): never {
  throw new Error(message);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function finite(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

function encryptionKey(password: string, salt: Buffer): Buffer {
  return scryptSync(password, salt, 32, { N: 16384, r: 8, p: 1 });
}

function encryptJson(plain: SessionTransferPlain, password: string): string {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(password, salt), iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return JSON.stringify({
    format: PACK_FORMAT,
    version: PACK_VERSION,
    kdf: 'scrypt',
    cipher: 'aes-256-gcm',
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    data: data.toString('base64'),
  });
}

function decryptJson(raw: string, password: string): SessionTransferPlain {
  let env: Record<string, unknown>;
  try {
    env = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    fail('会话包不是合法 JSON');
  }
  if (env.format !== PACK_FORMAT || env.version !== PACK_VERSION || env.kdf !== 'scrypt'
    || env.cipher !== 'aes-256-gcm') {
    fail('会话包格式或版本不受支持');
  }
  const salt = Buffer.from(String(env.salt ?? ''), 'base64');
  const iv = Buffer.from(String(env.iv ?? ''), 'base64');
  const tag = Buffer.from(String(env.tag ?? ''), 'base64');
  const data = Buffer.from(String(env.data ?? ''), 'base64');
  if (salt.length !== 16 || iv.length !== 12 || tag.length !== 16 || data.length === 0) {
    fail('会话包密文字段不完整');
  }
  try {
    const decipher = createDecipheriv('aes-256-gcm', encryptionKey(password, salt), iv);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
    const parsed = JSON.parse(plain) as unknown;
    if (!isRecord(parsed) || parsed.schema !== PACK_SCHEMA || !Array.isArray(parsed.sessions)) {
      fail('会话包内容 schema 不匹配');
    }
    return parsed as unknown as SessionTransferPlain;
  } catch (e) {
    if (e instanceof Error && e.message.startsWith('会话包内容')) throw e;
    fail('口令错误或会话包已损坏');
  }
}

function assertPassword(password: unknown): string {
  const p = typeof password === 'string' ? password : '';
  if (p.length < 8) fail('导出/导入口令至少 8 个字符');
  if (p.length > 256) fail('口令过长（最多 256 字符）');
  return p;
}

function visibleSessions(
  store: SessionStore,
  account: ScopeAccount,
  projectId: string | undefined,
  sessionIds: readonly string[] | undefined,
): ReturnType<SessionStore['getSession']>[] {
  const out: ReturnType<SessionStore['getSession']>[] = [];
  if (sessionIds && sessionIds.length > 0) {
    for (const id of sessionIds.slice(0, MAX_SESSIONS)) {
      const row = store.getSession(id, { includeTurns: true, turnLimit: MAX_TURNS_PER_SESSION });
      if (row && sessionInAccountScope(row.session, account)) out.push(row);
    }
    return out;
  }
  const page = store.listSessions({
    ...(projectId ? { project_id: projectId } : {}),
    limit: MAX_SESSIONS,
    offset: 0,
    account,
  });
  for (const item of page.items) {
    if (!sessionInAccountScope(item, account)) continue;
    const row = store.getSession(item.session_id, { includeTurns: true, turnLimit: MAX_TURNS_PER_SESSION });
    if (row) out.push(row);
  }
  return out;
}

/** 导出会话包：默认导出指定项目最近 50 个可见会话；只含脱敏轮次与摘要。 */
export function exportSessionPack(
  store: SessionStore,
  account: ScopeAccount,
  opts: { project_id?: string; session_ids?: string[]; password: string; now?: number },
): SessionExportResult {
  const password = assertPassword(opts.password);
  const projectId = typeof opts.project_id === 'string' && opts.project_id.trim() ? opts.project_id.trim() : 'P1';
  if (!projectInScope(account, projectId)) fail(`当前账号作用域不含项目 ${projectId}`);
  const rows = visibleSessions(store, account, projectId, opts.session_ids);
  if (rows.length === 0) fail('没有可导出的可见会话');
  const sessions: TransferSession[] = [];
  for (const row of rows) {
    if (!row) continue;
    const s = row.session;
    if (s.deleted_at !== undefined) continue;
    sessions.push({
      session_key: s.session_key,
      session_id: s.session_id,
      project_id: s.project_id,
      source_agent: s.source_agent,
      ...(s.source_locator ? { source_locator: s.source_locator } : {}),
      title: s.title,
      visibility: s.visibility,
      status: s.status,
      ...(s.started_at !== undefined ? { started_at: s.started_at } : {}),
      ...(s.ended_at !== undefined ? { ended_at: s.ended_at } : {}),
      last_activity_at: s.last_activity_at,
      ...(s.summary_json ? { summary_json: s.summary_json } : {}),
      ...(s.summary_text ? { summary_text: s.summary_text } : {}),
      ...(s.summary_version !== undefined ? { summary_version: s.summary_version } : {}),
      ...(s.summary_source ? { summary_source: s.summary_source } : {}),
      ...(s.summary_model ? { summary_model: s.summary_model } : {}),
      ...(s.summary_at !== undefined ? { summary_at: s.summary_at } : {}),
      ...(s.summary_confidence !== undefined ? { summary_confidence: s.summary_confidence } : {}),
      turns: row.turns.map((t) => ({
        seq: t.seq,
        role: t.role,
        content: t.content,
        content_sha: t.content_sha,
        ...(t.ts !== undefined ? { ts: t.ts } : {}),
        ...(t.mem_id ? { mem_id: t.mem_id } : {}),
      })),
    });
  }
  const plain: SessionTransferPlain = {
    schema: PACK_SCHEMA,
    exported_at: opts.now ?? Date.now(),
    project_id: projectId,
    sessions,
  };
  const json = encryptJson(plain, password);
  if (Buffer.byteLength(json, 'utf8') > MAX_PACK_BYTES) fail('会话包超过 24MB 上限，请减少会话数');
  const stamp = new Date(plain.exported_at);
  const pad = (n: number): string => String(n).padStart(2, '0');
  return {
    ok: true,
    filename: `sessions-${stamp.getFullYear()}${pad(stamp.getMonth() + 1)}${pad(stamp.getDate())}-${pad(stamp.getHours())}${pad(stamp.getMinutes())}.memsession.json`,
    json,
    bytes: Buffer.byteLength(json, 'utf8'),
    sessions: sessions.length,
    turns: sessions.reduce((n, s) => n + s.turns.length, 0),
  };
}

function validTurn(v: unknown): v is TransferTurn {
  if (!isRecord(v)) return false;
  if (typeof v.seq !== 'number' || !Number.isFinite(v.seq)) return false;
  if (v.role !== 'user' && v.role !== 'assistant') return false;
  if (typeof v.content !== 'string' || v.content.trim() === '') return false;
  if (typeof v.content_sha !== 'string' || v.content_sha.length === 0) return false;
  return true;
}

/** 导入会话包：按 session_key 合并；不覆盖本地已有轮次，只补缺失 seq。 */
export function importSessionPack(
  store: SessionStore,
  account: ScopeAccount,
  raw: string,
  password: string,
): SessionImportResult {
  const pwd = assertPassword(password);
  if (typeof raw !== 'string' || raw.length === 0) fail('会话包为空');
  if (Buffer.byteLength(raw, 'utf8') > MAX_PACK_BYTES) fail('会话包超过 24MB 上限');
  const plain = decryptJson(raw, pwd);
  if (!projectInScope(account, plain.project_id)) fail(`当前账号作用域不含项目 ${plain.project_id}`);
  if (plain.sessions.length > MAX_SESSIONS) fail(`会话包会话数超过 ${MAX_SESSIONS} 上限`);
  const warnings: string[] = [];
  const mapping: Array<{ from: string; to: string }> = [];
  let imported = 0;
  let merged = 0;
  let skipped = 0;
  let turnsImported = 0;
  for (const item of plain.sessions) {
    if (!isRecord(item)) { skipped++; continue; }
    if (typeof item.session_key !== 'string' || item.session_key.trim() === ''
      || typeof item.project_id !== 'string' || item.project_id.trim() === ''
      || typeof item.source_agent !== 'string' || item.source_agent.trim() === ''
      || typeof item.title !== 'string' || !Array.isArray(item.turns)) {
      skipped++;
      warnings.push('会话字段不完整，已跳过');
      continue;
    }
    if (!projectInScope(account, item.project_id)) { skipped++; warnings.push(`项目 ${item.project_id} 越权，已跳过`); continue; }
    const turns = item.turns.filter(validTurn).slice(0, MAX_TURNS_PER_SESSION);
    if (turns.length !== item.turns.length) warnings.push(`会话 ${item.session_id} 有无效/超量轮次，已截断`);
    if (turns.length === 0) { skipped++; continue; }
    const visibility: SessionVisibility = isSessionVisibility(item.visibility)
      ? (item.visibility === 'team' && !account.team_id ? 'private' : item.visibility)
      : 'private';
    if (item.visibility === 'team' && !account.team_id) warnings.push('导入包含 team 会话，但当前账号无团队归属，已降级 private');
    const existing = store.getSessionByKey(item.session_key);
    if (existing?.deleted_at !== undefined) { skipped++; warnings.push('该会话已在本地遗忘，拒绝复活'); continue; }
    const input: SessionTurnInput[] = turns.map((t) => ({
      session_key: item.session_key,
      project_id: item.project_id,
      source_agent: String(item.source_agent),
      source_locator: item.source_locator ?? item.session_id ?? item.session_key,
      title: typeof item.title === 'string' ? item.title : undefined,
      visibility,
      owner_user_id: account.user_id,
      ...(account.team_id ? { team_id: account.team_id } : {}),
      ...(account.enterprise_id ? { enterprise_id: account.enterprise_id } : {}),
      seq: Math.trunc(t.seq),
      role: t.role,
      content: t.content,
      ...(finite(t.ts) !== undefined ? { ts: finite(t.ts) } : {}),
      ...(typeof t.mem_id === 'string' && t.mem_id ? { mem_id: t.mem_id } : {}),
    }));
    const before = store.getSessionByKey(item.session_key);
    const result = store.appendTurns(input);
    turnsImported += result.turnsInserted;
    const after = store.getSessionByKey(item.session_key);
    if (!after) { skipped++; continue; }
    if (before) merged++; else imported++;
    mapping.push({ from: String(item.session_id ?? ''), to: after.session_id });
    if (typeof item.summary_json === 'string' && item.summary_json.trim() !== '') {
      const summary = parseStoredSummary(item.summary_json);
      if (!summary) {
        warnings.push(`会话 ${item.session_id} 的摘要 schema 无效，未导入摘要`);
      } else if (!after.summary_at || after.summary_at < (finite(item.summary_at) ?? 0)) {
        store.setSummary(after.session_id, {
          summary_json: JSON.stringify(summary),
          summary_text: typeof item.summary_text === 'string' && item.summary_text.trim()
            ? item.summary_text
            : renderSummaryText(summary),
          summary_version: Math.max(1, Math.trunc(finite(item.summary_version) ?? 1)),
          summary_source: item.summary_source === 'llm' || item.summary_source === 'mixed' || item.summary_source === 'heuristic'
            ? item.summary_source
            : 'heuristic',
          ...(typeof item.summary_model === 'string' && item.summary_model ? { summary_model: item.summary_model } : {}),
          ...(finite(item.summary_confidence) !== undefined ? { summary_confidence: finite(item.summary_confidence) } : {}),
        });
      }
    }
  }
  if (mapping.length === 0) fail('没有可导入的会话（字段不完整或全部越权）');
  return { ok: true, imported, merged, skipped, turns_imported: turnsImported, sessions: mapping, warnings };
}

export const SESSION_TRANSFER_LIMITS = {
  maxBytes: MAX_PACK_BYTES,
  maxSessions: MAX_SESSIONS,
  maxTurnsPerSession: MAX_TURNS_PER_SESSION,
} as const;
