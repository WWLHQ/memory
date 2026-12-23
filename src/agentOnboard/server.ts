// Agent 接入真实后端（REQ-003 接真实后端 · T13）
// node:http + node:fs。把 AgentOnboardService 暴露为 HTTP 服务 + JSON 文件持久化。
// 业务内核（校验/状态机/审计）全部复用 AgentOnboardService，不重复实现。
//
// 端点：
//   POST   /agents                     configure
//   POST   /agents/:name/test          testConnect
//   POST   /agents/:name/rotate-key    rotateKey（需管理员会话）
//   POST   /agents/:name/revoke-key    revokeKey（需管理员会话）
//   POST   /discover                   oneClickOnboard
//   DELETE /agents/:name               revokeBind（需管理员会话）
//   GET    /audit                      getAudit（出站脱敏本机路径）
//   GET    /agents                     getCards（初始加载即显示已有卡片）
// 信任边界（批次26-A P0-5）：写端点要求 x-session-id 真实会话（getSession 校验；缺省会话真源=fail-closed 全拒）。
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createHash } from 'node:crypto';
import {
  chmodSync, closeSync, copyFileSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AgentOnboardService, type AgentProbe, type AuditEntry, type DiscoverInput } from './service.ts';
import { createHostAgentProbe } from './probe.ts';
import { createOriginPolicy, rejectUntrustedOrigin, rejectUntrustedHost, applyCorsHeaders } from '../shared/localOrigin.ts';
import type { AgentCard, AgentCardInput, Form } from '../types/agentOnboard.ts';
import type { TenantContext } from '../types/home.ts';

// CJS bundle 下 __dirname 是 Node 全局；ESM 下用 import.meta.url 计算
const _dirname = typeof __dirname !== 'undefined' ? __dirname : dirname(fileURLToPath(import.meta.url));
const DEFAULT_DATA_FILE = join(_dirname, '..', '..', '.data', 'agent-onboard.json');

interface PersistedState {
  cards: Record<string, AgentCard>;
  audit: AuditEntry[];
}

const DEFAULT_MAX_BODY_BYTES = 1024 * 1024;

function sha256Hex(s: string): string {
  return createHash('sha256').update(s, 'utf8').digest('hex');
}

/**
 * BUG-04：URL 路径段的容错解码。畸形百分号序列（如 `%ZZ`）会让 decodeURIComponent 抛 URIError；
 * 在 member 分支（338 行 try 之外）抛出会变成未处理拒绝 + 请求挂起。
 * 解码失败时保留原串：它不会命中任何已有卡片，后续业务层按「卡片不存在」正常返回，不炸进程。
 */
function safeDecode(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/** 同步原子写：写 tmp → fsync → rename → 目录 fsync（平台不支持目录 fsync 时尽力而为）。 */
function writeFileAtomic(file: string, text: string): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  try {
    writeFileSync(tmp, text, { encoding: 'utf8', mode: 0o600 });
    const fd = openSync(tmp, 'r+');
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, file);
    try {
      const dirFd = openSync(dirname(file), 'r');
      try {
        fsyncSync(dirFd);
      } finally {
        closeSync(dirFd);
      }
    } catch {
      // Windows 等平台不支持目录 fsync：文件级 fsync 已生效
    }
  } catch (e) {
    try { unlinkSync(tmp); } catch { /* 临时文件清不掉不覆盖主错误 */ }
    throw e;
  }
}

/**
 * 密钥脱敏：任何出站/落盘卡片都不得携带明文。
 * 兼容旧账本：若发现历史明文，改为保存哈希 + 尾号（并在启动时重写文件，清除磁盘明文）。
 */
function sanitizeCard(card: AgentCard): AgentCard {
  const copy = cloneJson(card);
  if (typeof copy.apiKeyPlaintext === 'string' && copy.apiKeyPlaintext) {
    if (!copy.keyHash) copy.keyHash = sha256Hex(copy.apiKeyPlaintext);
    if (!copy.keyTail) copy.keyTail = copy.apiKeyPlaintext.slice(-4);
  }
  if (copy.apiKeyPlaintext !== undefined) copy.apiKeyPlaintext = null;
  return copy;
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function cloneCards(cards: ReadonlyMap<string, AgentCard>): Map<string, AgentCard> {
  return new Map([...cards.entries()].map(([key, card]) => [key, cloneJson(card)]));
}

/**
 * 把草稿相对请求前快照的变化合入最新 live 状态。
 * 合入基准使用当前 live，而不是请求开始时的陈旧快照，避免并发请求互相覆盖。
 */
function mergeCardDelta(
  live: ReadonlyMap<string, AgentCard>,
  before: ReadonlyMap<string, AgentCard>,
  draft: ReadonlyMap<string, AgentCard>,
): Map<string, AgentCard> {
  const merged = cloneCards(live);
  for (const key of before.keys()) {
    if (!draft.has(key)) merged.delete(key);
  }
  for (const [key, card] of draft.entries()) {
    const previous = before.get(key);
    if (!previous || JSON.stringify(previous) !== JSON.stringify(card)) {
      merged.set(key, cloneJson(card));
    }
  }
  return merged;
}

/** /audit 出站脱敏（批次26-A P0-5）：本机安装路径不外泄（probe 失败 reason 可能含盘符路径） */
const WIN_PATH_RE = /[A-Za-z]:\\[^\s"',}\]}，；、）]+/g;
const UNIX_PATH_RE = /(^|[^A-Za-z0-9/.~])(\/(?:home|Users|usr\/local|opt|var\/lib)\/[^\s"',}\]}，；、）]+)/g;
function sanitizeText(v: string): string {
  return v.replace(WIN_PATH_RE, '<本机路径>').replace(UNIX_PATH_RE, (_m, pre: string) => `${pre}<本机路径>`);
}
function sanitizeAuditEntries(entries: AuditEntry[]): AuditEntry[] {
  const walk = (v: unknown, depth: number): unknown => {
    if (typeof v === 'string') return sanitizeText(v);
    if (Array.isArray(v) && depth < 4) return v.map((x) => walk(x, depth + 1));
    if (v && typeof v === 'object' && depth < 4) {
      return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, walk(x, depth + 1)]));
    }
    return v;
  };
  return entries.map((e) => walk(e, 0) as AuditEntry);
}

/**
 * B-05：读取持久化状态。仅「文件不存在」是可接受的空状态；
 * 解析失败 / 权限错误 / 结构非法必须 fail-closed——把损坏原件隔离备份后抛错，
 * 绝不能以空状态启动，否则首次写入会静默覆盖掉已有卡片与审计（不可恢复的数据丢失）。
 */
function loadState(dataFile: string, onLog: (scope: string, action: string, detail?: Record<string, unknown>) => void): PersistedState {
  if (!existsSync(dataFile)) return { cards: {}, audit: [] };
  let parsed: Partial<PersistedState>;
  try {
    parsed = JSON.parse(readFileSync(dataFile, 'utf-8')) as Partial<PersistedState>;
  } catch (e) {
    throw quarantineAndFail('read_or_parse', dataFile, e, onLog);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)
    || (parsed.cards !== undefined && (typeof parsed.cards !== 'object' || parsed.cards === null || Array.isArray(parsed.cards)))
    || (parsed.audit !== undefined && !Array.isArray(parsed.audit))) {
    throw quarantineAndFail('invalid_shape', dataFile, new Error('状态结构非法'), onLog);
  }
  return { cards: parsed.cards || {}, audit: parsed.audit || [] };
}

/** 把损坏/不可读的账本隔离为 .corrupt-<ts>.bak，返回可直接抛出的错误。 */
function quarantineAndFail(
  reason: string, dataFile: string, cause: unknown,
  onLog: (scope: string, action: string, detail?: Record<string, unknown>) => void,
): Error {
  const backup = `${dataFile}.corrupt-${Date.now()}.bak`;
  try {
    copyFileSync(dataFile, backup);
    try { chmodSync(backup, 0o600); } catch { /* 平台不支持 chmod 时保留默认权限 */ }
  } catch (e) {
    onLog('onboarding', 'state_quarantine_failed', { backup, error: String((e as Error)?.message ?? e) });
  }
  onLog('onboarding', 'state_load_failed_closed', {
    reason, backup, error: String((cause as Error)?.message ?? cause),
  });
  return new Error(`Agent 接入状态文件损坏或不可读（${reason}），已隔离备份至 ${backup}，拒绝以空状态启动以防覆盖历史数据`);
}

export interface RunningServer {
  server: http.Server;
  service: AgentOnboardService;
  url: string;
  port: number;
  stop: () => Promise<void>;
}

/**
 * 创建 Agent 接入后端服务。
 * @param opts.port 监听端口（0 = 随机）
 * @param opts.dataFile JSON 持久化文件路径
 * @param opts.allowedOrigins 额外放行的浏览器来源（Electron 静态服务端口、E2E 静态服务端口）
 * @param opts.allowDevOrigins 是否放行 Vite dev server 源（仅本地开发入口开启）
 * @param opts.maxBodyBytes 请求体上限（字节），缺省 1 MiB
 * @param opts.probe 真实拨测（缺省 = 本机安装痕迹探测；测试可注入 fake）
 */
export function createServer({
  port = 0,
  dataFile = DEFAULT_DATA_FILE,
  allowedOrigins = [],
  allowDevOrigins = false,
  maxBodyBytes = DEFAULT_MAX_BODY_BYTES,
  probe,
  onLog,
  getSession,
}: {
  port?: number;
  dataFile?: string;
  allowedOrigins?: string[];
  allowDevOrigins?: boolean;
  maxBodyBytes?: number;
  probe?: AgentProbe;
  /** 动作日志回调（批次7）：主进程写入 actions.log；缺省静默。绝不记录请求体（含密钥） */
  onLog?: (scope: string, action: string, detail?: Record<string, unknown>) => void;
  /** 会话真源（批次26-A P0-5）：写端点以 x-session-id 校验；缺省=无法校验 → 写端点一律拒绝（fail-closed） */
  getSession?: (sid: string | undefined) => TenantContext | null;
} = {}): Promise<RunningServer> {
  const log = onLog ?? (() => {});
  const service = new AgentOnboardService(null, { probe: probe ?? createHostAgentProbe(), keyHasher: sha256Hex });
  const saved = loadState(dataFile, log);
  let legacyPlaintext = false;
  for (const [k, raw] of Object.entries(saved.cards)) {
    if (typeof raw.apiKeyPlaintext === 'string' && raw.apiKeyPlaintext) legacyPlaintext = true;
    service.cards.set(k, sanitizeCard(raw));
  }
  service.audit = saved.audit;

  const persistState = (cards: ReadonlyMap<string, AgentCard>, audit: AuditEntry[]): void => {
    writeFileAtomic(dataFile, JSON.stringify(
      {
        cards: Object.fromEntries([...cards.entries()].map(([k, c]) => [k, sanitizeCard(c)])),
        audit,
      },
      null, 2,
    ));
  };
  const persist = (): void => persistState(service.cards, service.audit);
  // 旧账本含明文 → 先备份原件，再原子重写；成功后删除迁移备份，避免长期多留一份明文。
  // 若原子写失败，备份保留供人工恢复，且启动函数直接失败（不带着「已迁移」错觉继续提供服务）。
  const migrationBackup = `${dataFile}.plaintext-migrate.bak`;
  if (!legacyPlaintext) {
    // 上次迁移写完但删备份失败时，正常启动顺手清掉，避免明文备份永久残留。
    try { unlinkSync(migrationBackup); } catch { /* 不存在即正常 */ }
  }
  if (legacyPlaintext) {
    let backupMade = false;
    try {
      copyFileSync(dataFile, migrationBackup);
      try { chmodSync(migrationBackup, 0o600); } catch { /* 平台不支持 chmod 时保留默认权限 */ }
      backupMade = true;
    } catch (e) {
      log('onboarding', 'legacy_plaintext_backup_failed', { error: String((e as Error)?.message ?? e) });
    }
    persist();
    if (backupMade) {
      try { unlinkSync(migrationBackup); } catch { /* 删不掉时下次启动会覆盖，不阻塞服务 */ }
    }
  }

  const originPolicy = createOriginPolicy(allowedOrigins, { allowDev: allowDevOrigins });
  const server = http.createServer(async (req, res) => {
    const startedAt = Date.now();
    res.on('finish', () => {
      log('onboarding', 'http', {
        method: req.method ?? '?',
        path: (req.url ?? '/').split('?')[0],
        status: res.statusCode,
        ms: Date.now() - startedAt,
      });
    });
    // CORS：仅回显白名单来源；带 Origin 的非白名单请求 403（防任意网页撤销密钥/改卡）
    applyCorsHeaders(req, res, originPolicy);
    if (rejectUntrustedOrigin(req, res, originPolicy)) {
      // 批次22：记录被拒来源，排查「指标不刷新」实为来源白名单拦截
      log('onboarding', 'origin_rejected', {
        origin: req.headers.origin ?? 'null',
        method: req.method ?? '?',
        path: (req.url ?? '/').split('?')[0],
      });
      return;
    }
    // 批次26-B P2-16：Host 头绑定 —— Host 必须是本机回环地址 + 本服务实际端口（防 DNS rebinding）
    const addr = server.address();
    const hostPort = addr && typeof addr === 'object' ? addr.port : port;
    if (rejectUntrustedHost(req, res, [hostPort])) {
      log('onboarding', 'host_rejected', {
        host: req.headers.host ?? 'none',
        method: req.method ?? '?',
        path: (req.url ?? '/').split('?')[0],
      });
      return;
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,DELETE,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-session-id');
    res.setHeader('Content-Type', 'application/json');
    if (req.method === 'OPTIONS') {
      res.statusCode = 204;
      res.end();
      return;
    }
    // R-01：会话/权限闸门先于请求体读取——匿名或过期会话的大请求体不再被读取/缓存（防内存与 I/O 放大）。
    const url = new URL(req.url ?? '/', 'http://localhost');
    const parts = url.pathname.split('/').filter(Boolean); // ['agents', ':name', 'test']

    // 批次26-A P0-5：写端点会话闸门（x-session-id 经 home server 会话真源校验；不信任渲染层自报角色）。
    // 未接会话真源（getSession 缺省）= 无法校验 → 写端点一律拒绝（fail-closed，绝不退回匿名可写）。
    let requestCtx: TenantContext | null = null;
    if (req.method === 'POST' || req.method === 'DELETE') {
      const sidHeader = req.headers['x-session-id'];
      const sid = Array.isArray(sidHeader) ? sidHeader[0] : sidHeader;
      const ctx = getSession ? getSession(sid) : null;
      requestCtx = ctx;
      const destructive = req.method === 'DELETE'
        || (req.method === 'POST' && parts[0] === 'agents' && (parts[2] === 'rotate-key' || parts[2] === 'revoke-key'));
      if (!ctx) {
        log('onboarding', 'auth_rejected', { path: url.pathname, method: req.method, reason: 'no_session' });
        res.statusCode = 401;
        res.end(JSON.stringify({ ok: false, error: '需要登录后操作（会话缺失或已过期）' }));
        // 拒绝后立即断开，防止客户端继续推流占用连接
        req.resume();
        return;
      }
      if (destructive && ctx.role !== 'admin') {
        log('onboarding', 'auth_rejected', { path: url.pathname, method: req.method, reason: 'admin_required', user_id: ctx.user_id });
        res.statusCode = 403;
        res.end(JSON.stringify({ ok: false, error: '轮换/撤销密钥与删除卡片需管理员账号' }));
        req.resume();
        return;
      }
    } else if (req.method === 'GET' && (parts[0] === 'audit' || parts[0] === 'agents') && getSession) {
      // 批次49 P1-10：读取端点同样需要真实会话（卡片含密钥哈希尾号，审计含接入历史）。
      // 未接会话真源（独立/测试模式）= 保持旧行为；桌面装配已注入 getSession，按 fail-closed 拒绝匿名读。
      const sidHeader = req.headers['x-session-id'];
      const sid = Array.isArray(sidHeader) ? sidHeader[0] : sidHeader;
      const ctx = getSession(sid);
      requestCtx = ctx;
      if (!ctx) {
        log('onboarding', 'auth_rejected', { path: url.pathname, method: req.method, reason: 'no_session' });
        res.statusCode = 401;
        res.end(JSON.stringify({ ok: false, error: '需要登录后查看（会话缺失或已过期）' }));
        req.resume();
        return;
      }
    }

    // 会话闸门通过后才读正文（P2-18：GET 是纯读——不得因读取触发 persist() 写盘）。
    const readOnlyRequest = req.method === 'GET';
    let body: Record<string, unknown> = {};
    if (req.method === 'POST' || req.method === 'DELETE') {
      try {
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const c of req) {
          const buf = c as Buffer;
          size += buf.length;
          if (size > maxBodyBytes) {
            res.statusCode = 413;
            res.end(JSON.stringify({ ok: false, error: 'payload_too_large' }));
            return;
          }
          chunks.push(buf);
        }
        const text = Buffer.concat(chunks).toString('utf-8');
        if (text) body = JSON.parse(text);
      } catch {
        res.statusCode = 400;
        res.end(JSON.stringify({ ok: false, error: 'invalid_json' }));
        return;
      }
    }

    // 2026-12-05 审核修复：member 只能配置/探测本租户已有卡片。卡片名是 Qoder 等公共名，
    // 不能因全局 findCard 就改写或抢走其他租户同名卡片；admin 的全局运维视图保持不变。
    // B-01：授权判定与业务操作必须共用「归一化解析」——原实现授权用 cards.get（精确键），
    // 业务用 findCard（归一化键），大小写/空白变体可绕过授权后改写他租户卡片。
    if (requestCtx && requestCtx.role !== 'admin') {
      const ownsExistingCard = (name: string): boolean => {
        // 与 service.findCard 同一归一化口径，避免「授权看不到、业务看得到」的越权窗口
        const existing = service.findCard(name);
        if (!existing) return true;
        return existing.enterprise_id === requestCtx.enterprise_id
          && existing.team_id === requestCtx.team_id;
      };
      const targetName = parts[0] === 'agents' && parts.length >= 2
        ? safeDecode(parts[1])
        : (typeof body.agent_name === 'string' ? body.agent_name : '');
      // B-01：DiscoverInput 真实字段是 name（service.ts DiscoverInput）；agent_name 是卡片配置字段。
      // 原实现读 agent_name → 探测名恒为空 → 授权被绕过且业务按 name 操作他租户卡片。
      const requestedNames = parts[0] === 'discover' && Array.isArray(body.agents)
        ? body.agents.map((a) => (a && typeof a === 'object' && typeof (a as Record<string, unknown>).name === 'string'
          ? (a as Record<string, string>).name : '')).filter(Boolean)
        : (targetName ? [targetName] : []);
      if (requestedNames.some((name) => !ownsExistingCard(name))) {
        log('onboarding', 'auth_rejected', {
          path: url.pathname, method: req.method, reason: 'tenant_mismatch', user_id: requestCtx.user_id,
        });
        res.statusCode = 403;
        res.end(JSON.stringify({ ok: false, error: '无权操作其他租户的 Agent 卡片' }));
        return;
      }
    }

    // B-02：租户作为请求级不可变快照逐层传给 service，不再写共享 service.tenant。
    // 原 setTenant 在异步探测期间可被并发请求覆盖 → 卡片/审计写入错误租户。
    const requestTenant = requestCtx
      ? { enterprise_id: requestCtx.enterprise_id, team_id: requestCtx.team_id }
      : undefined;
    // A29 并发版本校验：body.expectedRev 或 ?rev= 显式传入才校验（旧调用方不受影响）
    const revRaw = body.expectedRev ?? url.searchParams.get('rev');
    const revNum = revRaw === undefined || revRaw === null || revRaw === '' ? NaN : Number(revRaw);
    const revArg = Number.isFinite(revNum) ? revNum : undefined;

    // B-04：写请求在隔离草稿上执行；先原子写盘成功，再提交到 live 内存。
    // 持久化失败时丢弃草稿，GET 内存视图、审计与磁盘都保持请求前状态。
    const beforeCards = readOnlyRequest ? null : cloneCards(service.cards);
    const beforeAuditLength = readOnlyRequest ? 0 : service.audit.length;
    const draft = readOnlyRequest ? null : new AgentOnboardService(null, {
      probe: service.probe,
      keyHasher: service.keyHasher,
    });
    if (draft && beforeCards) {
      draft.cards = cloneCards(beforeCards);
      draft.audit = cloneJson(service.audit);
    }
    const target = draft ?? service;

    let out: any;
    try {
      if (req.method === 'POST' && parts[0] === 'agents' && parts.length === 1) {
        out = target.configure({
          ...(body as unknown as AgentCardInput),
          ...(revArg !== undefined ? { expectedRev: revArg } : {}),
        }, requestTenant);
      } else if (req.method === 'POST' && parts[0] === 'agents' && parts[2] === 'test') {
        out = await target.testConnect(safeDecode(parts[1]), revArg, requestTenant);
      } else if (req.method === 'POST' && parts[0] === 'agents' && parts[2] === 'rotate-key') {
        out = target.rotateKey(safeDecode(parts[1]), revArg, requestTenant);
      } else if (req.method === 'POST' && parts[0] === 'agents' && parts[2] === 'revoke-key') {
        out = target.revokeKey(safeDecode(parts[1]), revArg, requestTenant);
      } else if (req.method === 'POST' && parts[0] === 'discover') {
        out = await target.oneClickOnboard((body.agents ?? []) as DiscoverInput[], body.form as Form, requestTenant);
      } else if (req.method === 'DELETE' && parts[0] === 'agents' && parts.length === 2) {
        out = target.revokeBind(safeDecode(parts[1]), revArg, requestTenant);
      } else if (req.method === 'GET' && parts[0] === 'audit') {
        // 批次26-A P0-5：出站前脱敏（probe 失败 reason 可能含本机安装路径）
        // 批次49 P1-10：非管理员只能看到本租户/团队的审计行（历史无租户字段的行仅管理员可见）
        const auditRows = service.getAudit();
        const allAudit = !requestCtx || requestCtx.role === 'admin';
        const rows = auditRows.filter((e) => allAudit
          || (e.enterprise_id === requestCtx?.enterprise_id && e.team_id === requestCtx?.team_id));
        out = { ok: true, audit: sanitizeAuditEntries(rows) };
      } else if (req.method === 'GET' && parts[0] === 'agents' && parts.length === 1) {
        const allCards = !requestCtx || requestCtx.role === 'admin';
        const cards = [...service.cards.values()].filter((c) => allCards
          || (c.enterprise_id === requestCtx?.enterprise_id && c.team_id === requestCtx?.team_id));
        out = { ok: true, cards: cards.map(sanitizeCard) };
      } else {
        res.statusCode = 404;
        res.end(JSON.stringify({ ok: false, error: 'not_found' }));
        return;
      }
    } catch (e) {
      res.statusCode = 400;
      res.end(JSON.stringify({ ok: false, error: String((e as Error)?.message ?? e) }));
      return;
    }

    if (out && !out.ok && out.reason === 'version_conflict') res.statusCode = 409;
    else if (out && !out.ok && (out.violations || out.reason)) res.statusCode = 422;
    // B-04：仅成功的变更请求落盘；校验失败/版本冲突/no-card 等失败请求不得写盘，
    // 但保留既有业务副作用（如测试失败状态、冲突审计）并合入 live 视图。
    const shouldPersist = !readOnlyRequest && !!out && out.ok === true;
    if (draft && beforeCards) {
      const auditDelta = draft.audit.slice(beforeAuditLength).map((entry) => cloneJson(entry));
      if (shouldPersist) {
        const candidateCards = mergeCardDelta(service.cards, beforeCards, draft.cards);
        const candidateAudit = [...service.audit, ...auditDelta];
        try {
          persistState(candidateCards, candidateAudit);
          service.cards = candidateCards;
          service.audit = candidateAudit;
        } catch (e) {
          log('onboarding', 'persist_failed', {
            path: url.pathname, method: req.method, error: String((e as Error)?.message ?? e),
          });
          res.statusCode = 500;
          res.end(JSON.stringify({ ok: false, error: '持久化失败，变更未保存' }));
          return;
        }
      } else {
        service.cards = mergeCardDelta(service.cards, beforeCards, draft.cards);
        service.audit = [...service.audit, ...auditDelta];
      }
    } else if (shouldPersist) {
      try {
        persist();
      } catch (e) {
        log('onboarding', 'persist_failed', {
          path: url.pathname, method: req.method, error: String((e as Error)?.message ?? e),
        });
        res.statusCode = 500;
        res.end(JSON.stringify({ ok: false, error: '持久化失败，变更未保存' }));
        return;
      }
    }
    res.end(JSON.stringify(out));
  });

  // P2-14：本机 JSON 接口的小请求超时上限，防慢速/半开连接长期占槽。
  server.headersTimeout = 30_000;
  server.requestTimeout = 60_000;
  server.keepAliveTimeout = 5_000;

  return new Promise((resolve, reject) => {
    server.on('error', (err: NodeJS.ErrnoException) => {
      // EADDRINUSE：端口被占 → 不静默挂起（旧 bug：promise 永不 settle，bootstrap 卡死），
      // 上抛给 bootstrap 的 catch 走诊断日志。
      reject(new Error(`agentOnboard server port ${port}: ${err.message} (${err.code})`));
    });
    server.listen(port, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      resolve({
        server,
        service,
        port: addr.port,
        url: `http://localhost:${addr.port}`,
        stop: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}
