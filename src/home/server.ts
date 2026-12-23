// REQ-005 T10：登录后端 HTTP 服务（零依赖，可选镜像，§4.1/§4.3）
// 风格对齐 REQ-003 server.ts：node:http + JSON 持久化 + CORS。
// 端点：POST /api/login（校验账号密码，调 T3 login，返回 TenantContext + 写审计 action=login）
//       POST /api/logout（写审计 action=logout）  GET /api/me（登录态返回 context，未登录 401）
//       POST /api/mirror/audit（REQ-006 端壳 mirror 上抛：G6 全动作审计持久账本）
//       GET  /api/mirror/audit?source=&limit=（上抛回填查询）
// 锁定表持久化：每次登录后把 T3 锁定态快照写入 .data/home-locks.json，启动时 importLockSnapshot 恢复。
// 审计写入统一 audit 表（4.3.1 枚举 login/logout/login_fail/team_assign）。
import { createServer as httpCreateServer, type IncomingMessage, type ServerResponse, type Server } from 'node:http';
import { readFileSync, writeFileSync, mkdirSync, copyFileSync, unlinkSync, appendFileSync, truncateSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { atomicWriteFileSync } from '../core/memagent/atomicFile.ts';
import { appendJsonlLineSync, jsonlLineEntries } from '../shared/jsonl.ts';
import { randomBytes, randomUUID } from 'node:crypto';
import {
  loginAsync as login, hasAccount, exportLockSnapshot, importLockSnapshot, exportAccountSnapshot, importAccountSnapshot, replaceAccountSnapshot,
  registerAccount, resetAuthStore, seedAdminAccount, listAccounts, changePasswordAsync as changePassword, setAccountRole, assignAccountTeam, assignAccountEnterprise,
  readLockState, writeLockState, clearLockState, ADMIN_ACCOUNT, DEFAULT_ADMIN_PASSWORD, isAllowedLoginAccount,
} from '../auth/loginService.ts';
import { hashPasswordAsync as hashPassword } from '../auth/hash.ts';
import { CAPTCHA_PROOF_DIFFICULTY, verifyCaptchaProof } from './captchaProof.ts';
import { syncMembersFromHomeNow, type MemberSyncReport } from '../auth/memberSync.ts';
import type { MemberStorePort } from '../core/memagent/memberStore.ts';
import { createOriginPolicy, rejectUntrustedOrigin, rejectUntrustedHost, applyCorsHeaders } from '../shared/localOrigin.ts';
import { validateAuditRecord } from '../shared/auditShape.ts';
import {
  displayVisibleToSession, findExistingMemoryRow, memoryVisibleToSession, projectVisibleToSession,
} from '../shared/memoryOwnership.ts';
import { authorizeStorageMutation, type StorageMutation } from '../shared/storageMutationAuth.ts';
import {
  DEFAULT_PWD_POLICY, normalizePwdPolicy, validatePasswordAgainstPolicy, type PwdPolicy,
} from '../shared/passwordPolicy.ts';
import type { Form } from '../types/agentOnboard.ts';
import type { TenantContext, LoginAudit, AccountRole } from '../types/home.ts';
import type { StorageBackend } from '../core/memagent/types.ts';
import type { PersonalMemoryStore, PersonalOwnerBinding } from '../core/memagent/personalStore.ts';
import type { AnySyncHub } from '../core/memagent/sync.ts';
import { createPersonalApi } from '../core/memagent/personal.ts';

// 端壳 mirror 上抛条目（G6）类型与链式签名实现统一放在 mirrorLedger.ts（批次48 A8）
import {
  GENESIS_HASH, MIRROR_INTEGRITY_NOTE, chainAnchorAfter, loadOrCreateMirrorKey, resealLegacyEntries, sealMirrorEntry, verifyMirrorChain,
  type MirrorIntegrity,
} from './mirrorLedger.ts';
export type { MirrorAuditEntry } from './mirrorLedger.ts';
import type { MirrorAuditEntry } from './mirrorLedger.ts';

export interface ServerOptions {
  /** 监听端口；测试用 0（随机端口） */
  port?: number;
  /** 审计 JSON 持久化文件路径（.data/）；同目录写入 home-locks.json */
  dataFile: string;
  /** 额外放行的浏览器来源（Electron 静态服务端口、E2E 静态服务端口） */
  allowedOrigins?: string[];
  /** 是否额外放行 Vite dev server 源（仅本地开发入口开启；生产默认 false） */
  allowDevOrigins?: boolean;
  /** 请求体上限（字节），缺省 1 MiB；超限返回 413 */
  maxBodyBytes?: number;
  /** 验证码有效期（毫秒），缺省 5 分钟 */
  captchaTtlMs?: number;
  /** 是否播种内置管理员（缺省 true；测试可关） */
  seedAdmin?: boolean;
  /** 内置管理员初始密码（仅首次播种使用；优先 opts.adminPassword / ADMIN_SEED_PASSWORD，否则生成一次性随机口令写入 home-admin-initial.txt） */
  adminPassword?: string;
  /** 动作日志回调（批次7）：主进程写入 actions.log；缺省静默 */
  onLog?: (scope: string, action: string, detail?: Record<string, unknown>) => void;
  /**
   * 批次45-B2：内核成员库（MemberStorePort）——home 账号域单向同步进内核 Member
   * （注册/角色/团队变更经 persistAccounts 汇聚点触发 + 启动首帧对账）。
   * 缺省未装配 → 内核成员表保持空表（诚实空态），同步不发生。
   */
  memberStore?: MemberStorePort;
  /**
   * 批次28-A：内核数据面 —— 把进程内的记忆账本（StorageBackend）挂到 HTTP 端点，
   * 浏览器页面凭登录会话直读/直写真实账本，而不是进程内空账本。
   * 缺省未接线 → /api/kernel/* 返回 501 kernel_unavailable（诚实报错，不伪造数据）。
   */
  kernelStorage?: StorageBackend;
  /** /api/kernel/info 用的静态描述（只读状态与账本路径）；未提供则不外泄 */
  kernelInfo?: { readonly: boolean; db_path: string };
  /**
   * 第一轮个人记忆本机闭环：独立存储端口（与 kernelStorage 分开）。
   * 缺省 / 或审计账本不可用 → /api/personal/invoke 返回 501 personal_unavailable（诚实报错）。
   */
  personalStore?: PersonalMemoryStore;
  /**
   * 第二轮 owner 口径：内核 account.user_id（召回真源，与桌面登录账号可能不同名）。
   * 缺省 = 会话 user_id（同名口径，旧行为零变化）；不同名时必须由 personalOwnerBindings 显式绑定，
   * 未绑定条目只在本机可见、agent 不召回（fail-closed，绝不静默并号）。
   */
  personalKernelUserId?: string;
  /** 登录账号 → 内核账号显式绑定表（不同名时的唯一合法映射） */
  personalOwnerBindings?: PersonalOwnerBinding[];
  /**
   * 第二轮真实同步通道：个人条目上行复用同一 PgSyncHub（与 sync:* 同一账本/审计）。
   * 缺省未接线 → 上行如实返回 stage=hub_init / code=E_SYNC_HUB_UNAVAILABLE，不写“已同步”。
   */
  personalSyncHub?: AnySyncHub;
  /**
   * P1-5：管理员数据会话统一到的内核租户（tenant.json 真源）。
   * 账号记录里的 local/admin-team 只用于账号域展示；数据面读写必须落内核租户，避免管理员写入“写丢”。
   * 缺省不覆盖（测试/旧调用保持原行为）。
   */
  adminDataTenant?: { enterprise_id: string; team_id: string };
}

/** home server 句柄：在 Server 上附加会话查询（主进程做管理员 IPC 校验用） */
export type HomeServer = Server & {
  /** 按 session id 取登录上下文（过期/不存在返回 null） */
  getSessionContext(sid: string | undefined): TenantContext | null;
  /** L0 密码失败锁定（§4.4.8：home-locks.json 的 l0:<user_id> 项，与登录锁定同文件不同 key） */
  getLockState(key: string): { failCount: number; lockedUntil?: number } | null;
  setLockState(key: string, state: { failCount: number; lockedUntil?: number }): void;
  clearLockState(key: string): void;
};

interface Session {
  context: TenantContext;
  form: Form;
  /** 登录时间（会话 TTL 判定） */
  at: number;
}

/** 会话有效期（12 小时；过期后 /api/me 返回 401，前端重新登录） */
const SESSION_TTL_MS = 12 * 3600 * 1000;
/** P2-3：会话表上限。本机单用户正常只有个位数会话，封顶只为防令牌/接口被用来无限撑内存。 */
const MAX_HOME_SESSIONS = 256;
/** P2-2：账号与口令的长度上限——超长输入不参与限速桶、也不进 scrypt。 */
const MAX_ACCOUNT_CHARS = 128;
const MAX_PASSWORD_CHARS = 512;
const MAX_RATE_BUCKETS = 2048;
const DEFAULT_MAX_BODY_BYTES = 1024 * 1024;
/** P1-12：登录审计/mirror 上抛账本保留上限（超出淘汰最早条目；避免单文件无限增长与全量序列化失控）。 */
const MAX_AUDIT_ENTRIES = 5000;
const MAX_MIRROR_ENTRIES = 5000;
/** 增量日志压缩阈值：到量后写一次全量快照并清空日志。 */
const MAX_AUDIT_LOG_ENTRIES = 256;
const MAX_AUDIT_LOG_BYTES = 1024 * 1024;
/** 小账本仍即时写基准快照（保持旧文件可被现有工具直接读）；长到一定规模后只追加日志。 */
const AUDIT_INLINE_SNAPSHOT_LIMIT = 32;
const MAX_MIRROR_LOG_ENTRIES = 256;
const MAX_MIRROR_LOG_BYTES = 1024 * 1024;
/** 小账本仍即时写基准快照（保持旧文件可被现有工具直接读）；长到一定规模后只追加日志。 */
const MIRROR_INLINE_SNAPSHOT_LIMIT = 32;

/** 原子写 JSON：收敛到内核唯一原子写实现（唯一临时名 + fsync + 失败清理 + 目录 fsync）。 */
function writeJsonAtomic(file: string, value: unknown, mode?: number): void {
  atomicWriteFileSync(file, JSON.stringify(value, null, 2), mode === undefined ? {} : { mode });
}

/** 追加一行 JSONL 并 fsync；返回本次写入字节数（写口收敛到 shared/jsonl.ts）。 */
function appendJsonLine(file: string, value: unknown): number {
  mkdirSync(dirname(file), { recursive: true });
  return appendJsonlLineSync(file, value);
}

/** 读 JSONL；末尾未写完的半行截掉（崩溃残片），完整行损坏则抛错。 */
function readJsonLines<T>(file: string): { rows: T[]; bytes: number } {
  let raw: string;
  try {
    raw = readFileSync(file, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { rows: [], bytes: 0 };
    throw e;
  }
  const rows: T[] = [];
  for (const ent of jsonlLineEntries(raw)) {
    if (!ent.line.trim()) continue;
    try {
      rows.push(JSON.parse(ent.line) as T);
    } catch (e) {
      if (ent.isLast && !ent.hasNewline) {
        // 进程在追加中途被杀：残行未提交，截掉；前面的完整行全部保留
        try { truncateSync(file, ent.start); } catch { /* 截断失败：下次仍会在此报错，不静默 */ }
        return { rows, bytes: ent.start };
      }
      throw new Error(`JSONL 损坏（${file}:${ent.index + 1}）：${String((e as Error)?.message ?? e)}`);
    }
  }
  return { rows, bytes: Buffer.byteLength(raw, 'utf8') };
}

/** 批次28-A：内核数据面白名单（只放存储方法；与 preload 数据面同一套边界；批次46-D6 增补项目注册表三方法） */
const KERNEL_METHODS = [
  'putMemory', 'getMemory', 'listMemories', 'deleteMemory', 'appendAudit', 'queryAudit', 'countAudit',
  'createProject', 'getProject', 'listProjects',
] as const;

/** 审计分页请求的硬上限：页面最大 100/页，留出余量但禁止一次拉全量。 */
const MAX_AUDIT_PAGE_SIZE = 200;

/** 四类写操作统一走 shared/storageMutationAuth.ts；读方法仍按可见性过滤。 */
const STORAGE_MUTATIONS = new Set<StorageMutation>(['putMemory', 'deleteMemory', 'appendAudit', 'createProject']);

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

class BodyTooLargeError extends Error {}

const MIRROR_FIELD_MAX = 64;
const MIRROR_REQUEST_ID_MAX = 128;
const MIRROR_PAYLOAD_MAX_BYTES = 16 * 1024;

/** mirror 字段白名单：只接受短标识符，缺省 → unknown（保留旧兼容），非法/超长 → 拒绝。 */
function mirrorField(v: unknown, fallback: string): string {
  if (v === undefined || v === null || v === '') return fallback;
  if (typeof v !== 'string') throw new Error('mirror 字段必须是字符串');
  const t = v.trim();
  if (t.length > MIRROR_FIELD_MAX || !/^[a-z][a-z0-9_-]*$/i.test(t)) {
    throw new Error(`mirror 字段不合法（只允许字母/数字/_/-，≤${MIRROR_FIELD_MAX} 字符）`);
  }
  return t;
}

/** payload 必须可 JSON 序列化且不超过 16KiB，防止账本被单条巨物撑爆/塞入循环引用。 */
function mirrorPayload(v: unknown): unknown {
  if (v === undefined) return null;
  let text: string | undefined;
  try {
    text = JSON.stringify(v);
  } catch {
    throw new Error('mirror payload 必须可 JSON 序列化');
  }
  if (text === undefined) return null;
  if (Buffer.byteLength(text, 'utf8') > MIRROR_PAYLOAD_MAX_BYTES) {
    throw new Error(`mirror payload 超过 ${MIRROR_PAYLOAD_MAX_BYTES} 字节上限`);
  }
  return v;
}

function readJsonBody(req: IncomingMessage, maxBytes: number): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    // BUG-01：聚合字节后一次性解码，避免多字节 UTF-8 字符在分片边界被割裂成 U+FFFD。
    const chunks: Buffer[] = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (chunk: Buffer | string) => {
      if (tooLarge) return;
      const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
      size += buf.length;
      if (size > maxBytes) {
        tooLarge = true;
        reject(new BodyTooLargeError('payload_too_large'));
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => {
      if (tooLarge) return;
      const data = Buffer.concat(chunks).toString('utf8');
      if (!data) return resolve({});
      try {
        const parsed = asRecord(JSON.parse(data));
        if (!parsed) throw new Error('top-level must be object');
        resolve(parsed);
      } catch {
        reject(new Error('invalid json'));
      }
    });
    req.on('error', reject);
  });
}

export function createServer(opts: ServerOptions): HomeServer {
  const auditFile = opts.dataFile;
  const lockFile = join(dirname(auditFile), 'home-locks.json');
  const accountsFile = join(dirname(auditFile), 'home-accounts.json');
  const maxBodyBytes = opts.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  const captchaTtlMs = opts.captchaTtlMs ?? 5 * 60 * 1000;
  const log = opts.onLog ?? (() => {});
  mkdirSync(dirname(auditFile), { recursive: true });

  // 启动时恢复审计 + 锁定表 + 真实注册账号（确保重启后可登录）
  let audit: LoginAudit[] = [];
  const auditLogFile = `${auditFile}.jsonl`;
  let auditLogEntries = 0;
  let auditLogBytes = 0;
  // B-13：审计基准文件损坏/结构非法不再静默置空后覆盖——隔离原件并标记基准损坏，
  // 禁止 persistAudit 压缩写盘覆盖证据；JSONL 增量仍可读取，审计能力降级但不丢证据。
  let auditBaseBroken = false;
  try {
    const rawAudit = readFileSync(auditFile, 'utf8');
    const parsed = JSON.parse(rawAudit) as unknown;
    if (!Array.isArray(parsed)) throw new Error('审计基准文件不是数组');
    audit = parsed as LoginAudit[];
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
      auditBaseBroken = true;
      try {
        copyFileSync(auditFile, `${auditFile}.corrupt-${Date.now()}`);
      } catch { /* 备份失败：保留现场，绝不覆盖原件 */ }
      log('home', 'audit_base_corrupt', { error: String((e as Error)?.message ?? e) });
    }
    audit = [];
  }
  // P1-12：登录审计改为「基准快照 + JSONL 增量」，追加登录不再整文件重写。
  try {
    const replay = readJsonLines<LoginAudit>(auditLogFile);
    audit.push(...replay.rows);
    auditLogEntries = replay.rows.length;
    auditLogBytes = replay.bytes;
  } catch (e) {
    log('home', 'audit_log_unreadable', { error: String((e as Error)?.message ?? e) });
    // 日志损坏：备份后清空，否则后续追加会一直落在坏行后面，重启永远读不回来。基准快照仍在。
    try {
      copyFileSync(auditLogFile, `${auditLogFile}.corrupt-${Date.now()}`);
      truncateSync(auditLogFile, 0);
      auditLogEntries = 0;
      auditLogBytes = 0;
    } catch { /* 备份/清空失败：保留现场，下一次启动仍会报同一错误 */ }
  }
  if (audit.length > MAX_AUDIT_ENTRIES) audit = audit.slice(-MAX_AUDIT_ENTRIES);
  // B-14：锁定快照损坏/结构非法不再静默当空表——隔离原件并标记，禁止 persistLock 覆盖证据。
  // 空表会削弱暴力破解防护，因此保留现场 + 告警，由运维确认后恢复。
  let lockBroken = false;
  try {
    const rawLock = readFileSync(lockFile, 'utf8');
    const parsedLock = JSON.parse(rawLock) as unknown;
    if (!parsedLock || typeof parsedLock !== 'object' || Array.isArray(parsedLock)) throw new Error('锁快照不是对象');
    importLockSnapshot(parsedLock as Record<string, { failCount: number; lockedUntil?: number }>);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
      lockBroken = true;
      try {
        copyFileSync(lockFile, `${lockFile}.corrupt-${Date.now()}`);
      } catch { /* 备份失败：保留现场 */ }
      log('home', 'lock_snapshot_corrupt', { error: String((e as Error)?.message ?? e) });
    }
  }
  // 批次48 A9：账号文件损坏必须 fail-closed —— 不再把「文件存在但读不了/结构非法」当成首次启动，
  // 否则会播种默认口令管理员（admin + 公开默认口令），等于把损坏当成全新环境静默开箱。
  // 处理：原件原样保留 + 复制一份 .corrupt-<ts> 备份 + 拒绝登录/注册（503 accounts_unreadable），
  // 由运维修复或移走损坏文件后重启恢复；本进程绝不覆盖写该文件。
  let accountsBroken: string | null = null;
  let accountsFileExists = false;
  try {
    const raw = readFileSync(accountsFile, 'utf8');
    accountsFileExists = true;
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) throw new Error('账号文件格式不是数组');
    for (const item of parsed) {
      const a = item as Record<string, unknown> | null;
      if (!a || typeof a !== 'object' || Array.isArray(a)) throw new Error('账号记录不是对象');
      if (typeof a.account !== 'string' || !a.account.trim()) throw new Error('账号记录缺少 account');
      if (typeof a.passwordHash !== 'string' || !a.passwordHash) throw new Error(`账号记录缺少 passwordHash（${String(a.account)}）`);
      if (typeof a.enterprise_id !== 'string' || typeof a.team_id !== 'string') {
        throw new Error(`账号记录缺少 enterprise_id/team_id（${String(a.account)}）`);
      }
    }
    importAccountSnapshot(parsed as Parameters<typeof importAccountSnapshot>[0]);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
      /* 首次启动：无账号文件，等待真实注册/播种 */
    } else {
      accountsBroken = String((e as Error)?.message ?? e);
      let backup: string | null = null;
      try {
        backup = `${accountsFile}.corrupt-${Date.now()}`;
        copyFileSync(accountsFile, backup);
      } catch {
        backup = null;
      }
      log('home', 'accounts_unreadable', { error: accountsBroken, backup });
    }
  }

  // 批次48 A10：密码策略持久化（home-policy.json）。策略是配置不是凭据：文件坏了 → 回落默认并留日志，
  // 不阻塞登录；但保存后对「注册 / 修改密码」都真实生效（不再是前端 useState 假配置）。
  const policyFile = join(dirname(auditFile), 'home-policy.json');
  let pwdPolicy: PwdPolicy = DEFAULT_PWD_POLICY;
  try {
    pwdPolicy = normalizePwdPolicy(JSON.parse(readFileSync(policyFile, 'utf8')));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') log('home', 'policy_unreadable', { error: String((e as Error)?.message ?? e) });
  }
  /** B-17：先原子落盘成功再更新内存；失败抛错，调用方据此返回 500 且不改内存策略。 */
  function persistPolicy(next: PwdPolicy = pwdPolicy): void {
    writeJsonAtomic(policyFile, next);
  }

  // 批次7：内置管理员。P1-6：只在**账号文件尚不存在**的首启播种；文件已存在但没有 admin
  // （被删/被改名）绝不自动重播种，否则等于给任何能删行的人恢复一个可登录管理员。
  // 初始口令不再有公开默认值：ADMIN_SEED_PASSWORD / opts.adminPassword 优先，否则生成一次性随机口令
  // 写入同目录 home-admin-initial.txt（0600，只提示路径，不把口令写日志/审计）。
  const initialAdminFile = join(dirname(accountsFile), 'home-admin-initial.txt');
  let initialAdminPassword: string | null = null;
  try {
    const saved = readFileSync(initialAdminFile, 'utf8').trim();
    if (saved) initialAdminPassword = saved;
  } catch { /* 没有初始口令文件 */ }
  if (opts.seedAdmin !== false && !accountsBroken
    && (!accountsFileExists || hasAccount(ADMIN_ACCOUNT))) {
    let seedPassword = opts.adminPassword?.trim() || DEFAULT_ADMIN_PASSWORD;
    if (!accountsFileExists && seedPassword) initialAdminPassword = seedPassword;
    if (!accountsFileExists && !seedPassword) {
      seedPassword = randomBytes(18).toString('base64url');
      writeFileSync(initialAdminFile, `${seedPassword}\n`, { encoding: 'utf8', mode: 0o600 });
      initialAdminPassword = seedPassword;
      log('home', 'admin_initial_password_written', { file: initialAdminFile });
    }
    if (!seedPassword) seedPassword = '__existing_admin_role_upgrade__';
    const seeded = seedAdminAccount(seedPassword);
    if (seeded.created || seeded.upgraded) {
      persistAccounts();
      appendAudit({ action: 'admin_seed', form: 'desktop', account: seeded.account, at: Date.now() });
      log('home', seeded.created ? 'admin_created' : 'admin_upgraded', { account: seeded.account });
    }
  }
  // 批次45-B2：启动首帧对账——快照导入的存量账号也登记进内核成员库
  //（播种路径经 persistAccounts 已同步，此处幂等兜底；created/updated=0 时零日志零写盘）
  if (opts.memberStore) {
    const r0: MemberSyncReport = syncMembersFromHomeNow(opts.memberStore);
    if (r0.created > 0 || r0.updated > 0) log('home', 'member_sync', { created: r0.created, updated: r0.updated, scanned: r0.scanned });
  }
  // mirror 上抛账本持久化（REQ-006 端壳 G6）
  // 批次48 A8：条目链式签名；读文件失败/密钥不可用 → 标记 fail-closed（拒收新条目，查询如实报告），
  // 不再把「解析失败」静默当成空账本继续覆盖写。
  const mirrorFile = join(dirname(auditFile), 'home-mirror.json');
  const mirrorLogFile = join(dirname(auditFile), 'home-mirror.log.jsonl');
  const mirrorBaseFile = join(dirname(auditFile), 'home-mirror.base.json');
  const mirrorArchiveFile = join(dirname(auditFile), 'home-mirror-archive.jsonl');
  let mirrorAudit: MirrorAuditEntry[] = [];
  let mirrorBaseHash = GENESIS_HASH;
  let mirrorLogEntries = 0;
  let mirrorLogBytes = 0;
  try {
    const base = JSON.parse(readFileSync(mirrorBaseFile, 'utf8')) as { prev_hash?: unknown };
    if (typeof base?.prev_hash === 'string' && /^[0-9a-f]{64}$/i.test(base.prev_hash)) mirrorBaseHash = base.prev_hash;
  } catch { /* 无锚点文件 / 损坏 → 从 GENESIS 开始校验（不猜） */ }
  let mirrorLoadError: string | null = null;
  try {
    const raw = readFileSync(mirrorFile, 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) throw new Error('mirror 账本格式不是数组');
    mirrorAudit = parsed as MirrorAuditEntry[];
    // P1-12：mirror 也改为「基准快照 + JSONL 增量」；按 seq 去重，容忍“写快照后未清日志”的崩溃窗口。
    try {
      const replay = readJsonLines<MirrorAuditEntry>(mirrorLogFile);
      let lastSeq = mirrorAudit.length > 0 ? (mirrorAudit[mirrorAudit.length - 1].seq ?? 0) : 0;
      for (const e of replay.rows) {
        if (e && typeof e.seq === 'number' && e.seq > lastSeq) {
          mirrorAudit.push(e);
          lastSeq = e.seq;
        }
      }
      mirrorLogEntries = replay.rows.length;
      mirrorLogBytes = replay.bytes;
    } catch (e) {
      mirrorLoadError = `mirror 增量日志损坏：${String((e as Error)?.message ?? e)}`;
      log('home', 'mirror_log_unreadable', { error: mirrorLoadError });
    }
    if (mirrorAudit.length > MAX_MIRROR_ENTRIES) {
      trimMirrorToLimit();
      try { persistMirror(); } catch (e) { log('home', 'mirror_compact_failed', { error: String((e as Error)?.message ?? e) }); }
    }
  } catch (e) {
    mirrorAudit = [];
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
      mirrorLoadError = String((e as Error)?.message ?? e);
      log('home', 'mirror_ledger_unreadable', { error: mirrorLoadError });
    }
  }
  let mirrorKey: Buffer | null = null;
  let mirrorKeyError: string | null = null;
  try {
    mirrorKey = loadOrCreateMirrorKey(dirname(auditFile));
  } catch (e) {
    mirrorKeyError = String((e as Error)?.message ?? e);
    log('home', 'mirror_key_unavailable', { error: mirrorKeyError });
  }

  const sessions = new Map<string, Session>();

  // 验证码存储（简单实现，生产环境应存入 Redis/DB）
  const captchaStore = new Map<string, { challenge: string; difficulty: number; expiresAt: number }>();

  // ── 批次26-B P2-14/P2-17：内存滑动窗口限速 ─────────────────────────────────
  // 锁定表落盘（home-locks.json）可被本机进程删除复位，这里的计数只在内存、删文件无效；
  // 同时限制了 scrypt 校验与验证码生成的触发频率。进程重启即清零 —— 只作爆破减速，不是隔离边界。
  const MAX_LOGIN_PER_MIN = 10;      // 每账号每分钟登录尝试（含失败；5 次错误即触发账号锁定，正常使用远达不到 10）
  const MAX_REGISTER_PER_MIN = 10;   // 注册接口全局限速（本机单用户服务）
  const MAX_CAPTCHA_PER_MIN = 30;    // 验证码签发全局限速
  const MAX_PASSWORD_CHANGE_PER_MIN = 5; // RISK-11：改密旧密码校验限速（按账号，防持会话无限试当前口令）
  const MAX_CAPTCHA_ENTRIES = 256;   // 验证码存量上限（防无限增长；超出淘汰最早签发）
  const rateWindows = new Map<string, number[]>();
  /** P2-2：限速表本身也要有上限——先清全空桶，仍超上限就淘汰最久未用的桶。
   *  否则任意唯一账号都能留下一个永久 bucket，登录接口可被用来放大内存。 */
  function pruneRateBuckets(now: number): void {
    for (const [key, arr] of rateWindows) {
      if (arr.length === 0 || now - arr[arr.length - 1] >= 60_000) rateWindows.delete(key);
    }
    while (rateWindows.size > MAX_RATE_BUCKETS) {
      const oldest = rateWindows.keys().next().value;
      if (oldest === undefined) break;
      rateWindows.delete(oldest);
    }
  }
  function rateLimited(bucket: string, max: number, windowMs = 60_000): boolean {
    const now = Date.now();
    pruneRateBuckets(now);
    const key = bucket.slice(0, 256);
    const arr = (rateWindows.get(key) ?? []).filter((t) => now - t < windowMs);
    const limited = arr.length >= max;
    if (!limited) arr.push(now);
    rateWindows.delete(key); // 重新插入到 Map 尾部 = 最近使用
    rateWindows.set(key, arr);
    if (rateWindows.size > MAX_RATE_BUCKETS) pruneRateBuckets(now);
    return limited;
  }

  function persistAudit(): void {
    if (audit.length > MAX_AUDIT_ENTRIES) audit = audit.slice(-MAX_AUDIT_ENTRIES);
    // B-13：基准损坏时绝不覆盖原件（证据保全）；日志增量继续追加，待运维修复后重启恢复。
    if (auditBaseBroken) {
      log('home', 'audit_base_persist_skipped', { reason: 'corrupt_base_preserved' });
      return;
    }
    writeJsonAtomic(auditFile, audit);
    try {
      truncateSync(auditLogFile, 0);
      auditLogEntries = 0;
      auditLogBytes = 0;
    } catch { /* 日志清空失败：基准快照已写入，重放会有重复但不会丢登录记录 */ }
  }
  function persistLock(): void {
    // B-14：损坏快照不覆盖，保全证据与失败计数现场
    if (lockBroken) {
      log('home', 'lock_persist_skipped', { reason: 'corrupt_snapshot_preserved' });
      return;
    }
    writeJsonAtomic(lockFile, exportLockSnapshot());
  }
  /** RISK-02：初始口令明文文件在首次成功登录（管理员用初始口令）或改密后立刻清除。 */
  function clearInitialAdminFile(): void {
    try {
      unlinkSync(initialAdminFile);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
        log('home', 'initial_admin_file_unlink_failed', { error: String((e as Error)?.message ?? e) });
      }
    }
    initialAdminPassword = null;
  }
  /**
   * B-16：账号变更事务提交。beforeSnapshot 为变更前账号快照；写盘失败时全量回滚内存，
   * 保证「运行态与磁盘一致」。写盘成功后才做成员库同步（同步失败不回滚账号，属独立域）。
   */
  function persistAccounts(beforeSnapshot?: ReturnType<typeof exportAccountSnapshot>): void {
    try {
      writeJsonAtomic(accountsFile, exportAccountSnapshot());
    } catch (e) {
      if (beforeSnapshot) {
        replaceAccountSnapshot(beforeSnapshot);
        log('home', 'account_change_rolled_back', { error: String((e as Error)?.message ?? e) });
      }
      throw e;
    }
    // 批次45-B2：账号域任何变更（注册/角色/团队/密码落盘）都汇聚到这里——
    // 顺路把 home 账号单向同步进内核成员库（幂等 upsert；缺 memberStore = 内核域未装配，跳过不报错）
    if (opts.memberStore) {
      try {
        const r = syncMembersFromHomeNow(opts.memberStore);
        if (r.created > 0 || r.updated > 0) log('home', 'member_sync', { created: r.created, updated: r.updated, scanned: r.scanned });
      } catch (e) {
        // 账号文件已经提交，成员同步失败属独立域，不能让上层误报“变更未生效”。
        log('home', 'member_sync_failed', { error: String((e as Error)?.message ?? e) });
      }
    }
  }
  function appendAudit(a: LoginAudit): void {
    // 先追加日志（fsync）再改内存：写失败时内存与磁盘都保持旧状态，不会报“已记录”却没落盘。
    const bytes = appendJsonLine(auditLogFile, a);
    audit.push(a);
    if (audit.length > MAX_AUDIT_ENTRIES) audit.splice(0, audit.length - MAX_AUDIT_ENTRIES);
    auditLogEntries += 1;
    auditLogBytes += bytes;
    if (audit.length <= AUDIT_INLINE_SNAPSHOT_LIMIT) {
      // 小账本：保持基准文件即时可读（本轮之前的测试/运维工具都直接读这个 JSON 数组）。
      try { persistAudit(); } catch (e) {
        log('home', 'audit_compact_failed', { error: String((e as Error)?.message ?? e) });
      }
      return;
    }
    if (auditLogEntries >= MAX_AUDIT_LOG_ENTRIES || auditLogBytes >= MAX_AUDIT_LOG_BYTES) {
      try { persistAudit(); } catch (e) {
        // 压缩失败不回滚：增量日志已是持久真源，下次启动/下次压缩继续重放。
        log('home', 'audit_compact_failed', { error: String((e as Error)?.message ?? e) });
      }
    }
  }
  function persistMirror(): void {
    trimMirrorToLimit();
    writeJsonAtomic(mirrorFile, mirrorAudit);
    try {
      truncateSync(mirrorLogFile, 0);
      mirrorLogEntries = 0;
      mirrorLogBytes = 0;
    } catch { /* 日志清空失败：基准快照已写入，按 seq 去重可避免重启后重复 */ }
  }
  function nextMirrorSeq(): number {
    const last = mirrorAudit.length > 0 ? mirrorAudit[mirrorAudit.length - 1] : undefined;
    return (typeof last?.seq === 'number' ? last.seq : 0) + 1;
  }
  /** P1-12：正常追加只写一行日志；到阈值或超过保留上限时再压缩为完整快照。 */
  function appendMirror(entry: MirrorAuditEntry): void {
    const bytes = appendJsonLine(mirrorLogFile, entry);
    mirrorAudit.push(entry);
    mirrorLogEntries += 1;
    mirrorLogBytes += bytes;
    if (mirrorAudit.length > MAX_MIRROR_ENTRIES) {
      try { persistMirror(); } catch (e) { log('home', 'mirror_compact_failed', { error: String((e as Error)?.message ?? e) }); }
      return;
    }
    if (mirrorAudit.length <= MIRROR_INLINE_SNAPSHOT_LIMIT) {
      try { persistMirror(); } catch (e) { log('home', 'mirror_compact_failed', { error: String((e as Error)?.message ?? e) }); }
      return;
    }
    if (mirrorLogEntries >= MAX_MIRROR_LOG_ENTRIES || mirrorLogBytes >= MAX_MIRROR_LOG_BYTES) {
      try { persistMirror(); } catch (e) { log('home', 'mirror_compact_failed', { error: String((e as Error)?.message ?? e) }); }
    }
  }
  /** P1-12：mirror 只保留最近 N 条。截掉的旧条目先追加到 archive，不静默丢证据；
   *  同时推进链锚点，保证保留段的 prev_hash 仍可验证（否则 cap 会被误报成断链）。 */
  function trimMirrorToLimit(): boolean {
    if (mirrorAudit.length <= MAX_MIRROR_ENTRIES) return true;
    const cut = mirrorAudit.length - MAX_MIRROR_ENTRIES;
    const dropped = mirrorAudit.slice(0, cut);
    try {
      mkdirSync(dirname(mirrorArchiveFile), { recursive: true });
      appendFileSync(mirrorArchiveFile, dropped.map((e) => `${JSON.stringify(e)}\n`).join(''), 'utf8');
    } catch (e) {
      // 归档失败 → 不截断（宁可文件继续增长，也不静默丢证据）
      log('home', 'mirror_archive_failed', { error: String((e as Error)?.message ?? e), dropped: dropped.length });
      return false;
    }
    mirrorBaseHash = chainAnchorAfter(dropped, mirrorBaseHash);
    mirrorAudit = mirrorAudit.slice(cut);
    try { writeJsonAtomic(mirrorBaseFile, { prev_hash: mirrorBaseHash, updated_at: new Date().toISOString() }); } catch { /* 锚点写失败：下次启动按 GENESIS 校验会报断链，已如实暴露 */ }
    return true;
  }
  /** P1-4：管理员普通数据读取留痕。只记方法/条数/目标 id，不复制正文。 */
  async function recordAdminRead(
    session: TenantContext,
    method: string,
    count: number,
    target?: string,
  ): Promise<void> {
    if (session.role !== 'admin' || !opts.kernelStorage) return;
    try {
      await opts.kernelStorage.appendAudit({
        request_id: `req_admin_read_${randomUUID()}`,
        action: 'admin_read',
        form: 'web',
        enterprise_id: session.enterprise_id,
        team_id: session.team_id,
        user_id: session.user_id,
        ts: Date.now(),
        detail: { method, count, ...(target ? { target } : {}) },
      });
    } catch (e) {
      log('home', 'admin_read_audit_failed', { method, error: String((e as Error)?.message ?? e) });
    }
  }

  /** P1-6：团队/企业变更后统计目标账号旧租户下的数据量（只提示，不擅自搬数据）。 */
  async function countTenantRowsForUser(
    account: string,
    enterprise_id: string,
    team_id: string,
  ): Promise<{ memories: number; audits: number; projects: number } | { error: string }> {
    if (!opts.kernelStorage) return { error: '内核存储未装配，无法统计旧租户数据量' };
    try {
      const [mems, audits, projects] = await Promise.all([
        opts.kernelStorage.listMemories({}),
        opts.kernelStorage.queryAudit({}),
        opts.kernelStorage.listProjects({}),
      ]);
      return {
        memories: mems.filter((m) => m.user_id === account
          && m.enterprise_id === enterprise_id && m.team_id === team_id).length,
        audits: audits.filter((a) => a.user_id === account
          && a.enterprise_id === enterprise_id && a.team_id === team_id).length,
        projects: projects.filter((p) => p.owner_user_id === account
          && p.enterprise_id === enterprise_id && p.team_id === team_id).length,
      };
    } catch (e) {
      return { error: String((e as Error)?.message ?? e) };
    }
  }

  function send(res: ServerResponse, code: number, body: unknown): void {
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(body));
  }
  function sessionIdOf(req: IncomingMessage): string | undefined {
    // 前端历史上用过 X-Auth-Session；两者都接受（x-session-id 优先）
    const raw = req.headers['x-session-id'] ?? req.headers['x-auth-session'];
    const h = Array.isArray(raw) ? raw[0] : raw;
    const sid = typeof h === 'string' ? h.trim() : '';
    return sid || undefined;
  }
  /** P2-3：主动回收全部过期会话；登录/每次取会话时调用，长期运行不再积累死会话。 */
  function pruneExpiredSessions(now = Date.now()): number {
    let n = 0;
    for (const [sid, s] of sessions) {
      if (now - s.at > SESSION_TTL_MS) {
        sessions.delete(sid);
        n += 1;
      }
    }
    return n;
  }

  /** 取有效会话；过期即清理并返回 null */
  function getSession(sid: string | undefined): Session | null {
    pruneExpiredSessions();
    if (!sid) return null;
    const s = sessions.get(sid);
    if (!s) return null;
    if (Date.now() - s.at > SESSION_TTL_MS) {
      sessions.delete(sid);
      return null;
    }
    return s;
  }

  /**
   * 批次26-B P1-9：按用户吊销全部会话。
   * 角色/团队/密码变更后旧会话立即失效 —— 会话里快照的 role/team 最长可活 12h，
   * 撤权/改密必须同步清会话，否则旧权限窗口仍在。返回吊销数量（0 = 该用户本无会话）。
   */
  function revokeSessionsOfUser(userId: string): number {
    let n = 0;
    for (const [sid, s] of sessions) {
      if (s.context.user_id === userId) {
        sessions.delete(sid);
        n += 1;
      }
    }
    if (n > 0) log('home', 'sessions_revoked', { user: userId, count: n });
    return n;
  }

  const originPolicy = createOriginPolicy(opts.allowedOrigins, { allowDev: opts.allowDevOrigins });

  const server = httpCreateServer((req, res) => {
    const startedAt = Date.now();
    // 批次7：每个 HTTP 动作留痕（方法/路径/状态/耗时；绝不记录密码或请求体）
    res.on('finish', () => {
      log('home', 'http', {
        method: req.method ?? '?',
        path: (req.url ?? '/').split('?')[0],
        status: res.statusCode,
        ms: Date.now() - startedAt,
      });
    });
    applyCorsHeaders(req, res, originPolicy);
    // 浏览器跨源闸门：非白名单来源（含 Origin: null）一律 403，防任意网页驱动本机服务
    if (rejectUntrustedOrigin(req, res, originPolicy)) {
      // 批次22：记录被拒来源与方法/路径，便于排查「登录后端未启动」实为来源白名单拦截
      log('home', 'origin_rejected', {
        origin: req.headers.origin ?? 'null',
        method: req.method ?? '?',
        path: (req.url ?? '/').split('?')[0],
      });
      return;
    }
    // 批次26-B P2-16：Host 头绑定 —— Host 必须是本机回环地址 + 本服务实际端口（防 DNS rebinding）
    const addr = server.address();
    const hostPort = addr && typeof addr === 'object' ? addr.port : (opts.port ?? 0);
    if (rejectUntrustedHost(req, res, [hostPort])) {
      log('home', 'host_rejected', {
        host: req.headers.host ?? 'none',
        method: req.method ?? '?',
        path: (req.url ?? '/').split('?')[0],
      });
      return;
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type,x-session-id,x-auth-session');

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const url = req.url ?? '/';
    const path = url.split('?')[0];

    Promise.resolve()
      .then(async () => {
        // 批次22：健康探测（前端用 no-cors 探针区分「后端未启动」与「来源被拒」）
        if (req.method === 'GET' && path === '/api/health') {
          // P3-5：公开健康探测只报「后端在线」，不再暴露账号域是否可读——
          // 那等于告诉攻击者「现在可以尝试重建账号」。运维态改到管理员专属端点查询。
          send(res, 200, { ok: true, service: 'home', ts: Date.now() });
          return;
        }

        if (req.method === 'GET' && path === '/api/health/accounts') {
          const s = getSession(sessionIdOf(req));
          if (!s) { send(res, 401, { ok: false, reason: 'no_session' }); return; }
          if (s.context.role !== 'admin') { send(res, 403, { ok: false, reason: 'admin_required' }); return; }
          send(res, 200, { ok: true, service: 'home', ts: Date.now(), accounts: accountsBroken ? 'unreadable' : 'ok' });
          return;
        }

        if (req.method === 'POST' && path === '/api/register') {
          // 批次48 A9：账号文件损坏时拒绝注册（否则把损坏状态当空白环境写新文件，旧账号被静默丢弃）
          if (accountsBroken) { send(res, 503, { ok: false, reason: 'accounts_unreadable' }); return; }
          // 批次26-B P2-17：注册全局限速（防本机脚本批量刷号；正常使用一次注册 2 个请求，远达不到 10/min）
          if (rateLimited('register', MAX_REGISTER_PER_MIN)) {
            log('home', 'register_rate_limited', {});
            send(res, 429, { reason: 'rate_limited', message: '注册过于频繁，请稍后再试' });
            return;
          }
          const body = await readJsonBody(req, maxBodyBytes);
          const account = typeof body.account === 'string' ? body.account : '';
          const password = typeof body.password === 'string' ? body.password : '';
          const confirmPassword = typeof body.confirmPassword === 'string' ? body.confirmPassword : '';
          const captchaCode = typeof body.captchaCode === 'string' ? body.captchaCode : '';
          const captchaId = typeof body.captchaId === 'string' ? body.captchaId : '';

          if (!account || !password || !confirmPassword || !captchaCode) {
            send(res, 400, { reason: 'empty' });
            return;
          }

          // 账号格式校验：手机号或邮箱
          const isPhone = /^1[3-9]\d{9}$/.test(account);
          const isEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(account);
          if (!isPhone && !isEmail) {
            send(res, 400, { reason: 'invalid_account', message: '账号必须是手机号或邮箱' });
            return;
          }

          // 密码长度校验
          if (password.length < 6) {
            send(res, 400, { reason: 'weak_password', message: '密码至少 6 位' });
            return;
          }

          // 确认密码校验
          if (password !== confirmPassword) {
            send(res, 400, { reason: 'password_mismatch', message: '两次密码不一致' });
            return;
          }

          // 验证码校验（一次性 + 过期即失效）
          const storedCaptcha = captchaStore.get(captchaId);
          const expired = !storedCaptcha || storedCaptcha.expiresAt < Date.now();
          // 校验的是 proof nonce，不是服务端下发的秘密码；响应里也不会出现可直用的答案。
          if (expired || !verifyCaptchaProof(storedCaptcha.challenge, captchaCode, storedCaptcha.difficulty)) {
            if (storedCaptcha) captchaStore.delete(captchaId);
            send(res, 400, { reason: 'invalid_captcha', message: '本机防脚本校验失败或已过期' });
            return;
          }
          captchaStore.delete(captchaId); // 一次性使用

          // 只查账号是否存在，绝不用错误密码调用 login()：
          // 旧实现会把已存在账号的 failCount 累加（5 次注册即可锁死账号），
          // 且对锁定账号会落库覆盖 passwordHash（账号接管）。
          if (hasAccount(account)) {
            send(res, 409, { reason: 'exists', message: '账号已存在' });
            return;
          }

          // 批次48 A10：注册密码按已持久化策略校验（与安全页展示同一份策略）。
          // 放在 hasAccount 之后：重复注册仍回 409（防枚举/防接管优先），不对密码强度做额外区分。
          const policyErr = validatePasswordAgainstPolicy(password, pwdPolicy);
          if (policyErr) {
            send(res, 400, { reason: 'weak_password', message: policyErr });
            return;
          }

          // 新用户注册（B-16：变更前快照，写盘失败回滚内存账号）
          const teamId = `personal-${account}`;
          const accountsBefore = exportAccountSnapshot();
          registerAccount(account, await hashPassword(password), { enterprise_id: 'local', team_id: teamId, perspective: 'personal' });
          persistAccounts(accountsBefore);
          // 注册即分配个人团队 = team_assign；不得伪装成 login 审计（会污染登录统计）
          appendAudit({ action: 'team_assign', form: 'desktop', account, at: Date.now() });
          log('home', 'register', { account, team: teamId });
          send(res, 200, { ok: true, team_id: teamId, message: '注册成功' });
          return;
        }

        if (req.method === 'GET' && path === '/api/captcha') {
          // 本地应用没有短信/邮件通道：验证码直出给本机用户（一次性消费，TTL 可配）
          // 批次26-B P2-17：签发限速 + 存量上限（Map 不再无限增长）
          if (rateLimited('captcha', MAX_CAPTCHA_PER_MIN)) {
            log('home', 'captcha_rate_limited', {});
            send(res, 429, { reason: 'rate_limited', message: '验证码请求过于频繁，请稍后再试' });
            return;
          }
          const now = Date.now();
          for (const [k, v] of captchaStore) if (v.expiresAt < now) captchaStore.delete(k);
          while (captchaStore.size >= MAX_CAPTCHA_ENTRIES) {
            const oldest = captchaStore.keys().next().value;
            if (oldest === undefined) break;
            captchaStore.delete(oldest);
          }
          const id = randomUUID();
          const challenge = randomBytes(18).toString('base64url');
          const difficulty = CAPTCHA_PROOF_DIFFICULTY;
          captchaStore.set(id, { challenge, difficulty, expiresAt: now + captchaTtlMs });
          // P2-4：只下发 challenge + 难度，答案 nonce 由调用方自行计算；服务端不回传可直接提交的验证码。
          // 明确标注这不是人类验证，只是与限速并用的防脚本成本。
          send(res, 200, {
            id, challenge, difficulty,
            method: 'proof_of_work',
            human_verification: false,
            note: '本机无短信/邮件通道：完成一次哈希挑战以限制脚本批量注册，不构成人类验证',
          });
          return;
        }

        if (req.method === 'POST' && path === '/api/login') {
          // 批次48 A9：账号文件损坏 → 明示拒绝（不伪装成「密码错」，也不让默认管理员顶替）
          if (accountsBroken) { send(res, 503, { ok: false, reason: 'accounts_unreadable' }); return; }
          const body = await readJsonBody(req, maxBodyBytes);
          const account = typeof body.account === 'string' ? body.account : '';
          const password = typeof body.password === 'string' ? body.password : '';
          const form = (typeof body.form === 'string' ? body.form : 'desktop') as Form;
          // P2-2：长度先于限速/派生校验，超长输入不生成限速桶、也不进 scrypt。
          if (account.length > MAX_ACCOUNT_CHARS || password.length > MAX_PASSWORD_CHARS) {
            log('home', 'login_rejected_oversize', { account_chars: account.length, password_chars: password.length });
            send(res, 400, { ok: false, reason: 'input_too_long' });
            return;
          }
          // P3-6：账号字符集先于限速/scrypt 校验；拒绝控制字符、HTML 片段等非常规输入，
          // 避免原样进入 login_fail 审计。空账号仍走原 empty 分支（登录内核自行返回）。
          if (account && !isAllowedLoginAccount(account)) {
            log('home', 'login_rejected_invalid_account', { account_chars: account.length });
            send(res, 400, { ok: false, reason: 'invalid_account' });
            return;
          }
          // 批次26-B P2-14：内存滑动窗口限速 —— 锁定文件可被删除复位，这里删不掉；
          // 同时约束了 scrypt 校验触发频率（P2-17）。失败尝试也计入。
          // P2-2：key 归一化并限长，避免大小写/空白/超长账号各占一个永久桶。
          if (rateLimited(`login:${account.trim().toLowerCase().slice(0, MAX_ACCOUNT_CHARS)}`, MAX_LOGIN_PER_MIN)) {
            log('home', 'login_rate_limited', { account });
            send(res, 429, { reason: 'rate_limited' });
            return;
          }
          // RISK-01：只有锁定态真的变化才整表写盘；无账号/空账号/锁定期内等无效尝试零落盘。
          const lockSnapshotBefore = JSON.stringify(exportLockSnapshot());
          const result = await login({ account, password, form });
          if (JSON.stringify(exportLockSnapshot()) !== lockSnapshotBefore) persistLock(); // 仅变化时落盘

          if (result.ok) {
            const sid = result.context.session_id;
            // 本机内核账号（tenant.json）随会话下发：成员读审计时据此把内核后台动作视为共享行，
            // 不把 u1 误判成「别人的私有审计」。登录判定仍只看账号角色，不吃这个字段。
            if (opts.personalKernelUserId) result.context.kernel_user_id = opts.personalKernelUserId;
            // P1-5：管理员在数据面使用内核租户，而不是账号记录里的 local/admin-team；
            // 否则管理端写入的 enterprise_id/team_id 与采集器/内核对不上，行会“写丢”。
            if (result.context.role === 'admin' && opts.adminDataTenant) {
              result.context.enterprise_id = opts.adminDataTenant.enterprise_id;
              result.context.team_id = opts.adminDataTenant.team_id;
            }
            // P2-3：先回收过期会话；再封顶（超出淘汰最早登录的会话）。
            pruneExpiredSessions();
            sessions.set(sid, { context: result.context, form, at: Date.now() });
            while (sessions.size > MAX_HOME_SESSIONS) {
              const oldest = sessions.keys().next().value;
              if (oldest === undefined) break;
              sessions.delete(oldest);
            }
            appendAudit(result.audit);
            log('home', 'login_ok', { account, role: result.context.role ?? 'member', form });
            // P1-6：仍在使用首次生成/部署注入的初始口令 → 每次登录告警（不记录口令本身）
            if (result.context.role === 'admin' && initialAdminPassword && password === initialAdminPassword) {
              log('home', 'initial_password_active', { account: result.context.user_id });
              // RISK-02：口令已证明被本人取得，明文文件不再留在磁盘。
              clearInitialAdminFile();
            }
            send(res, 200, { context: result.context, sessionId: sid, audit: result.audit });
            return;
          }
          appendAudit(result.audit);
          log('home', 'login_fail', { account, reason: result.reason, form });
          if (result.reason === 'locked') send(res, 423, { reason: 'locked', lockedUntil: result.lockedUntil });
          else if (result.reason === 'empty') send(res, 400, { reason: 'empty' });
          // 批次26-B P2-17 防用户名枚举：账号不存在与密码错误返回同一响应（真实原因只在服务端日志/审计）
          // wrong 时携带 remaining/failCount 供前端预警剩余次数；no_account 走此分支但不带该字段（不泄露账号存在性）
          else send(res, 401, { reason: 'wrong', remaining: result.remaining, failCount: result.failCount });
          return;
        }

        if (req.method === 'POST' && path === '/api/logout') {
          const sid = sessionIdOf(req);
          const s = getSession(sid);
          if (sid && s) {
            sessions.delete(sid);
            appendAudit({ action: 'logout', form: s.form, account: s.context.user_id, at: Date.now() });
            log('home', 'logout', { account: s.context.user_id });
            send(res, 200, { ok: true });
          } else {
            send(res, 401, { ok: false, reason: 'no_session' });
          }
          return;
        }

        if (req.method === 'GET' && path === '/api/me') {
          const s = getSession(sessionIdOf(req));
          if (s) {
            send(res, 200, { context: s.context });
          } else {
            send(res, 401, { ok: false });
          }
          return;
        }

        // ── 批次28-A：内核数据面（浏览器凭登录会话直连记忆账本）──────────────
        // appendAudit 走与 preload 数据面（批次26-B P1-2）同一形状校验，拒绝伪造/畸形审计行。
        // 每次请求的来源/状态/耗时已由上方 home:http 日志统一留痕，这里不再逐调用刷日志。
        if (req.method === 'GET' && path === '/api/kernel/info') {
          const s = getSession(sessionIdOf(req));
          if (!s) { send(res, 401, { ok: false, reason: 'no_session' }); return; }
          if (!opts.kernelStorage) { send(res, 501, { ok: false, reason: 'kernel_unavailable' }); return; }
          // P2-13：绝对路径只给管理员；成员拿不到本机数据根布局（路径本身也是攻击面信息）。
          const isAdmin = s.context.role === 'admin';
          send(res, 200, {
            ok: true,
            available: true,
            readonly: opts.kernelInfo?.readonly ?? false,
            db_path: isAdmin ? (opts.kernelInfo?.db_path ?? null) : null,
            ...(isAdmin ? {} : { db_path_redacted: true }),
          });
          return;
        }

        if (req.method === 'POST' && path === '/api/kernel/invoke') {
          const s = getSession(sessionIdOf(req));
          if (!s) { send(res, 401, { ok: false, reason: 'no_session' }); return; }
          if (!opts.kernelStorage) { send(res, 501, { ok: false, reason: 'kernel_unavailable' }); return; }
          const body = await readJsonBody(req, maxBodyBytes);
          const method = typeof body.method === 'string' ? body.method : '';
          if (!(KERNEL_METHODS as readonly string[]).includes(method)) {
            send(res, 400, { ok: false, error: `不支持的方法：${method || '(空)'}` });
            return;
          }
          const args = Array.isArray(body.args) ? body.args : [];
          // 统一写权限：HTTP 数据面的四类写操作与 Electron IPC 共用同一判据。
          if (STORAGE_MUTATIONS.has(method as StorageMutation)) {
            try {
              const mutation = method as StorageMutation;
              const existing = mutation === 'putMemory'
                ? await findExistingMemoryRow(opts.kernelStorage, args[0])
                : undefined;
              const incoming = asRecord(args[0]);
              const existingRow = asRecord(existing);
              const projectId = typeof incoming?.project_id === 'string' ? incoming.project_id : null;
              const existingProjectId = typeof existingRow?.project_id === 'string' ? existingRow.project_id : null;
              const [project, existingProject] = await Promise.all([
                projectId ? opts.kernelStorage.getProject(projectId) : Promise.resolve(null),
                existingProjectId ? opts.kernelStorage.getProject(existingProjectId) : Promise.resolve(null),
              ]);
              const verdict = authorizeStorageMutation({
                mutation, incoming: args[0], existing, project, existingProject, session: s.context,
              });
              if (!verdict.ok) {
                // 保留既有 putMemory 观测名；删除/审计仍记 kernel_invoke_forbidden。
                log('home', mutation === 'putMemory' ? 'kernel_put_ownership_denied' : 'kernel_invoke_forbidden', {
                  method, user_id: s.context.user_id, role: s.context.role, reason: verdict.reason,
                });
                send(res, 403, { ok: false, reason: 'forbidden', error: verdict.reason });
                return;
              }
              if (verdict.record) args[0] = verdict.record;
              if (verdict.patch) {
                const base = asRecord(args[0]);
                args[0] = base ? { ...base, ...verdict.patch } : verdict.patch;
              }
              if (method === 'appendAudit') validateAuditRecord(args[0]);
            } catch (e) {
              const msg = e instanceof Error ? e.message : 'invalid storage mutation';
              if (method === 'appendAudit' && !(e instanceof Error && e.message.includes('权限'))) {
                send(res, 400, { ok: false, error: msg });
              } else {
                send(res, 403, { ok: false, reason: 'forbidden', error: msg });
              }
              return;
            }
          }
          try {
            const member = opts.kernelStorage[method as keyof StorageBackend] as ((...a: unknown[]) => Promise<unknown>) | undefined;
            if (typeof member !== 'function') {
              send(res, 400, { ok: false, error: `不支持的方法：${method || '(空)'}` });
              return;
            }
            // .call 以接收者调用（fn(...args) 会丢 this，内存后端字段全挂在实例上）
            // P0-5：读方法也按会话租户/用户收口；管理员保留全量读取。
            let result: unknown;
            if (method === 'getMemory') {
              const row = await opts.kernelStorage.getMemory(args[0] as never);
              if (row && !memoryVisibleToSession(row, s.context)) {
                log('home', 'kernel_read_forbidden', { method, user_id: s.context.user_id, role: s.context.role });
                send(res, 403, { ok: false, reason: 'forbidden', error: '禁止读取其它租户/用户的记忆' });
                return;
              }
              result = row;
            } else if (method === 'listMemories') {
              const rows = await opts.kernelStorage.listMemories((args[0] ?? {}) as never);
              // 批次85：展示层列表共享——成员/管理员同一份团队全量。
              result = rows.filter((m) => displayVisibleToSession(m, s.context));
            } else if (method === 'queryAudit') {
              const raw = asRecord(args[0]) ?? {};
              const { limit: rawLimit, offset: rawOffset, ...base } = raw;
              const rows = await opts.kernelStorage.queryAudit(base as never);
              // 批次85：展示层审计共享——换尺 + 去脱敏；原函数保留给非展示层。
              const visible = rows.filter((a) => displayVisibleToSession(a, s.context));
              if (rawLimit === undefined && rawOffset === undefined) {
                result = visible;
              } else {
                // 分页必须晚于可见性过滤：否则成员看到的页会被别人的行占位/截断。
                visible.sort((a, b) => b.ts - a.ts);
                const limit = Number.isFinite(Number(rawLimit))
                  ? Math.min(MAX_AUDIT_PAGE_SIZE, Math.max(0, Math.floor(Number(rawLimit))))
                  : MAX_AUDIT_PAGE_SIZE;
                const offset = Number.isFinite(Number(rawOffset)) ? Math.max(0, Math.floor(Number(rawOffset))) : 0;
                result = visible.slice(offset, offset + limit);
              }
            } else if (method === 'countAudit') {
              const raw = asRecord(args[0]) ?? {};
              const { limit: _limit, offset: _offset, ...base } = raw;
              const rows = await opts.kernelStorage.queryAudit(base as never);
              result = rows.filter((a) => displayVisibleToSession(a, s.context)).length;
            } else if (method === 'getProject') {
              const row = await opts.kernelStorage.getProject(args[0] as string);
              if (row && !projectVisibleToSession(row, s.context)) {
                log('home', 'kernel_read_forbidden', { method, user_id: s.context.user_id, role: s.context.role });
                send(res, 403, { ok: false, reason: 'forbidden', error: '禁止读取其它用户的私有项目' });
                return;
              }
              result = row;
            } else if (method === 'listProjects') {
              const rows = await opts.kernelStorage.listProjects((args[0] ?? undefined) as never);
              result = rows.filter((p) => projectVisibleToSession(p, s.context));
            } else {
              result = await member.call(opts.kernelStorage, ...args);
            }
            // P1-4：管理员普通数据读取留痕（写路径已有各自审计，不重复记 admin_read）。
            if (['getMemory', 'listMemories', 'queryAudit', 'getProject', 'listProjects'].includes(method)) {
              const count = Array.isArray(result) ? result.length : (result == null ? 0 : 1);
              const target = typeof args[0] === 'string' ? args[0] : undefined;
              await recordAdminRead(s.context, method, count, target);
            }
            // 硬删留审计：HTTP 与 IPC 一致（此前删除成功但账本无任何记录）。
            if (method === 'deleteMemory') {
              try {
                await opts.kernelStorage.appendAudit({
                  request_id: `req_del_${randomUUID()}`,
                  action: 'audit_delete',
                  form: 'web',
                  enterprise_id: s.context.enterprise_id,
                  team_id: s.context.team_id,
                  user_id: s.context.user_id,
                  ts: Date.now(),
                  detail: { op: 'delete_memory', mem_id: String(args[0]) },
                });
              } catch (e) {
                log('home', 'kernel_delete_audit_failed', {
                  mem_id: String(args[0]), error: e instanceof Error ? e.message : String(e),
                });
              }
            }
            send(res, 200, { ok: true, result });
          } catch (e) {
            // 只读镜像的写入拒绝（E_STORAGE_LOCKED 等）原样回传文案，前端如实提示
            send(res, 200, { ok: false, error: e instanceof Error ? e.message : String(e) });
          }
          return;
        }

        // ── 第一轮个人记忆本机闭环：独立存储数据面（与 kernelStorage 分开）──────────────
        // owner 一律取登录会话 user_id，请求体不得自报归属；每个写动作经内核落 personal_memory 审计。
        if (req.method === 'POST' && path === '/api/personal/invoke') {
          const s = getSession(sessionIdOf(req));
          if (!s) { send(res, 401, { ok: false, reason: 'no_session' }); return; }
          if (!opts.personalStore || !opts.kernelStorage) {
            send(res, 501, { ok: false, reason: 'personal_unavailable' });
            return;
          }
          const body = await readJsonBody(req, maxBodyBytes);
          const op = typeof body.op === 'string' ? body.op : '';
          const payload = (body.payload && typeof body.payload === 'object' ? body.payload : {}) as Record<string, unknown>;
          const id = typeof payload.id === 'string' ? payload.id : '';
          const api = createPersonalApi({
            store: opts.personalStore,
            owner: s.context.user_id,
            kernelUserId: opts.personalKernelUserId,
            ownerBindings: opts.personalOwnerBindings,
            form: 'web',
            team_id: s.context.team_id,
            enterprise_id: s.context.enterprise_id,
            // 真实 PgSyncHub：与 sync:* 同一中枢账本；未接线时上行如实失败（不伪造已同步）
            sync: opts.personalSyncHub ? { push: (m, f) => opts.personalSyncHub!.push(m, f) } : undefined,
            appendAudit: (a) => opts.kernelStorage!.appendAudit(a),
          });
          try {
            switch (op) {
              case 'list': send(res, 200, { ok: true, result: await api.list() }); return;
              case 'quick_add': send(res, 200, { ok: true, result: await api.quickAdd(String(payload.content ?? '')) }); return;
              case 'edit': send(res, 200, { ok: true, result: await api.edit(id, String(payload.content ?? '')) }); return;
              case 'import_from_agent': send(res, 200, {
                ok: true,
                result: await api.importFromAgent({
                  content: String(payload.content ?? ''),
                  sourceAgent: String(payload.source_agent ?? ''),
                  sourceRefId: String(payload.source_ref_id ?? ''),
                  originTs: typeof payload.origin_ts === 'number' ? payload.origin_ts : undefined,
                }),
              }); return;
              case 'reject_from_agent': send(res, 200, {
                ok: true,
                result: await api.rejectFromAgent({
                  content: String(payload.content ?? ''),
                  sourceAgent: String(payload.source_agent ?? ''),
                  sourceRefId: String(payload.source_ref_id ?? ''),
                  originTs: typeof payload.origin_ts === 'number' ? payload.origin_ts : undefined,
                }),
              }); return;
              case 'confirm': send(res, 200, { ok: true, result: await api.confirm(id) }); return;
              case 'reject': send(res, 200, { ok: true, result: await api.reject(id) }); return;
              case 'revoke': send(res, 200, { ok: true, result: await api.revoke(id) }); return;
              case 'delete': send(res, 200, { ok: true, result: await api.remove(id, payload.confirm === true) }); return;
              case 'push_team': send(res, 200, {
                ok: true,
                result: await api.pushToTeam(id, {
                  explicit: payload.explicit === true,
                  team_id: typeof payload.team_id === 'string' ? payload.team_id : undefined,
                }),
              }); return;
              case 'retry_sync': send(res, 200, { ok: true, result: await api.retrySync(id) }); return;
              default:
                send(res, 400, { ok: false, error: `不支持的个人记忆动作：${op || '(空)'}` });
                return;
            }
          } catch (e) {
            // 状态机拒绝 / 未注入等如实回传（带错误码），不伪造成功
            const code = (e as { code?: unknown })?.code;
            send(res, 200, {
              ok: false,
              error: e instanceof Error ? e.message : String(e),
              ...(typeof code === 'string' ? { code } : {}),
            });
          }
          return;
        }

        // ── 批次7：管理员账号管理（仅 admin 会话可调用）──────────────────────
        if (req.method === 'GET' && path === '/api/accounts') {
          const s = getSession(sessionIdOf(req));
          if (!s) { send(res, 401, { ok: false, reason: 'no_session' }); return; }
          if (s.context.role !== 'admin') {
            log('home', 'accounts_forbidden', { account: s.context.user_id });
            send(res, 403, { ok: false, reason: 'forbidden' });
            return;
          }
          send(res, 200, { ok: true, items: listAccounts() });
          return;
        }

        if (req.method === 'POST' && path === '/api/accounts/update') {
          const s = getSession(sessionIdOf(req));
          if (!s) { send(res, 401, { ok: false, reason: 'no_session' }); return; }
          if (s.context.role !== 'admin') {
            log('home', 'accounts_update_forbidden', { account: s.context.user_id });
            send(res, 403, { ok: false, reason: 'forbidden' });
            return;
          }
          const body = await readJsonBody(req, maxBodyBytes);
          const target = typeof body.account === 'string' ? body.account.trim() : '';
          if (!target || !hasAccount(target)) { send(res, 404, { ok: false, error: '账号不存在' }); return; }
          // P2-12：先完成全部校验，再统一提交——旧实现先改 role，team 非法时角色已经被改掉一半。
          const wantsRole = body.role === 'admin' || body.role === 'member';
          const wantsTeam = typeof body.team_id === 'string';
          const wantsEnterprise = typeof body.enterprise_id === 'string';
          if (!wantsRole && !wantsTeam && !wantsEnterprise) {
            send(res, 400, { ok: false, error: '未提供 role/team_id/enterprise_id' });
            return;
          }
          if (wantsTeam && !(body.team_id as string).trim()) {
            send(res, 400, { ok: false, error: '团队 ID 不能为空' });
            return;
          }
          if (wantsEnterprise && !(body.enterprise_id as string).trim()) {
            send(res, 400, { ok: false, error: '企业 ID 不能为空' });
            return;
          }
          const prev = listAccounts().find((a) => a.account === target);
          const nextTeam = wantsTeam ? (body.team_id as string).trim() : prev?.team_id;
          const nextEnterprise = wantsEnterprise ? (body.enterprise_id as string).trim() : prev?.enterprise_id;
          const tenantChanged = Boolean(prev) && (nextTeam !== prev!.team_id || nextEnterprise !== prev!.enterprise_id);
          // P1-6：旧租户数据不会自动搬家。变更前统计归属该账号的旧行，成功后在响应里如实提示（不静默丢数据）。
          const migrationCounts = tenantChanged && prev
            ? await countTenantRowsForUser(target, prev.enterprise_id, prev.team_id)
            : null;
          // B-16：变更前快照，写盘失败由 persistAccounts 全量回滚内存账号
          const accountsBefore = exportAccountSnapshot();
          let changed = false;
          if (wantsRole) {
            const r = setAccountRole(target, body.role as AccountRole);
            if (!r.ok) { send(res, 400, { ok: false, error: r.error }); return; }
            changed = true;
          }
          if (wantsTeam) {
            const r = assignAccountTeam(target, body.team_id as string);
            if (!r.ok) {
              // 理论上走到这里只可能是并发/实现变更：回滚已提交的角色，绝不留下半更新。
              if (wantsRole && prev && (prev.role === 'admin' || prev.role === 'member')) {
                setAccountRole(target, prev.role);
              }
              send(res, 400, { ok: false, error: r.error });
              return;
            }
            changed = true;
          }
          if (wantsEnterprise) {
            const r = assignAccountEnterprise(target, body.enterprise_id as string);
            if (!r.ok) {
              if (wantsRole && prev) setAccountRole(target, prev.role);
              if (wantsTeam && prev) assignAccountTeam(target, prev.team_id);
              send(res, 400, { ok: false, error: r.error });
              return;
            }
            changed = true;
          }
          if (!changed) { send(res, 400, { ok: false, error: '未提供 role/team_id/enterprise_id' }); return; }
          // B-16：账号文件提交成功后才产生审计、日志与会话吊销等不可逆副作用。
          try {
            persistAccounts(accountsBefore);
          } catch (e) {
            log('home', 'accounts_persist_failed', {
              operation: 'accounts_update',
              account: target,
              error: String((e as Error)?.message ?? e),
            });
            send(res, 500, { ok: false, reason: 'accounts_persist_failed', error: '账号保存失败，变更未生效' });
            return;
          }
          if (wantsRole) {
            appendAudit({ action: 'role_change', form: 'desktop', account: target, at: Date.now() });
            log('home', 'role_change', { by: s.context.user_id, account: target, role: body.role });
          }
          if (wantsTeam) {
            appendAudit({ action: 'team_assign', form: 'desktop', account: target, at: Date.now() });
            log('home', 'team_assign', { by: s.context.user_id, account: target, team: body.team_id });
          }
          if (wantsEnterprise) {
            appendAudit({ action: 'enterprise_assign', form: 'desktop', account: target, at: Date.now() });
            log('home', 'enterprise_assign', { by: s.context.user_id, account: target, enterprise: body.enterprise_id });
          }
          // P1-9：角色/团队/企业已变，目标账号全部旧会话立即失效（统一在提交后吊销一次）。
          revokeSessionsOfUser(target);
          let tenantMigration: Record<string, unknown> | undefined;
          if (tenantChanged && prev && migrationCounts) {
            if ('error' in migrationCounts) {
              tenantMigration = {
                migrated: false,
                from: { enterprise_id: prev.enterprise_id, team_id: prev.team_id },
                to: { enterprise_id: nextEnterprise, team_id: nextTeam },
                error: migrationCounts.error,
                warning: '无法统计旧租户数据量；旧数据不会自动迁移，请先备份并人工核对。',
              };
            } else {
              const total = migrationCounts.memories + migrationCounts.audits + migrationCounts.projects;
              tenantMigration = {
                migrated: false,
                from: { enterprise_id: prev.enterprise_id, team_id: prev.team_id },
                to: { enterprise_id: nextEnterprise, team_id: nextTeam },
                counts: migrationCounts,
                warning: total > 0
                  ? `该账号在旧租户下仍有 ${migrationCounts.memories} 条记忆 / ${migrationCounts.audits} 条审计 / ${migrationCounts.projects} 个项目；本次只改账号归属，未迁移数据。旧数据仍在旧租户，需管理员备份后人工迁移。`
                  : '该账号在旧租户下没有归属数据，无需迁移。',
              };
            }
          }
          send(res, 200, { ok: true, items: listAccounts(), ...(tenantMigration ? { tenant_migration: tenantMigration } : {}) });
          return;
        }

        // ── 批次45-B3：成员 API 密钥管理（仅 admin 会话；明文只在 mint 响应出现一次）─────────
        if (req.method === 'GET' && path === '/api/keys') {
          const s = getSession(sessionIdOf(req));
          if (!s) { send(res, 401, { ok: false, reason: 'no_session' }); return; }
          if (s.context.role !== 'admin') {
            log('home', 'keys_forbidden', { account: s.context.user_id });
            send(res, 403, { ok: false, reason: 'forbidden' });
            return;
          }
          if (!opts.memberStore) { send(res, 501, { ok: false, error: '内核成员库未装配（memberStore）' }); return; }
          // 视图只含元数据：secret_hash 是 sha256，仍不外泄（无用且无必要）
          const items = opts.memberStore.listApiKeys({ include_revoked: true }).map((k) => ({
            key_id: k.key_id, owner_member_id: k.owner_member_id, scope_project_ids: k.scope_project_ids,
            label: k.label, created_at: k.created_at, created_by: k.created_by,
            revoked_at: k.revoked_at, revoked_by: k.revoked_by,
          }));
          send(res, 200, { ok: true, items });
          return;
        }

        if (req.method === 'POST' && path === '/api/keys/mint') {
          const s = getSession(sessionIdOf(req));
          if (!s) { send(res, 401, { ok: false, reason: 'no_session' }); return; }
          if (s.context.role !== 'admin') {
            log('home', 'keys_mint_forbidden', { account: s.context.user_id });
            send(res, 403, { ok: false, reason: 'forbidden' });
            return;
          }
          if (!opts.memberStore) { send(res, 501, { ok: false, error: '内核成员库未装配（memberStore）' }); return; }
          const body = await readJsonBody(req, maxBodyBytes);
          const owner = typeof body.owner_member_id === 'string' ? body.owner_member_id.trim() : '';
          const scope = Array.isArray(body.scope_project_ids) ? body.scope_project_ids : [];
          const label = typeof body.label === 'string' ? body.label.trim() : undefined;
          if (!owner || scope.length === 0 || scope.some((x) => typeof x !== 'string' || !x.trim())) {
            send(res, 400, { ok: false, error: 'owner_member_id 与 scope_project_ids（非空字符串数组）必填' });
            return;
          }
          try {
            const minted = opts.memberStore.mintApiKey({
              owner_member_id: owner,
              scope_project_ids: scope.map((x) => String(x).trim()),
              ...(label ? { label } : {}),
              created_by: s.context.user_id,
            });
            // 审计不含明文（key_id 是可追溯句柄；明文只在本次响应出现一次）
            appendAudit({ action: 'key_mint', form: 'desktop', account: s.context.user_id, at: Date.now() });
            log('home', 'key_mint', { by: s.context.user_id, owner, key_id: minted.record.key_id, scope: minted.record.scope_project_ids });
            send(res, 200, { ok: true, key: minted.key, record: { ...minted.record, secret_hash: undefined } });
          } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            log('home', 'key_mint_rejected', { by: s.context.user_id, owner, error: msg });
            send(res, 400, { ok: false, error: msg });
          }
          return;
        }

        if (req.method === 'POST' && path === '/api/keys/revoke') {
          const s = getSession(sessionIdOf(req));
          if (!s) { send(res, 401, { ok: false, reason: 'no_session' }); return; }
          if (s.context.role !== 'admin') {
            log('home', 'keys_revoke_forbidden', { account: s.context.user_id });
            send(res, 403, { ok: false, reason: 'forbidden' });
            return;
          }
          if (!opts.memberStore) { send(res, 501, { ok: false, error: '内核成员库未装配（memberStore）' }); return; }
          const body = await readJsonBody(req, maxBodyBytes);
          const keyId = typeof body.key_id === 'string' ? body.key_id.trim() : '';
          if (!keyId) { send(res, 400, { ok: false, error: 'key_id 必填' }); return; }
          const rec = opts.memberStore.revokeApiKey(keyId, s.context.user_id);
          if (!rec) { send(res, 404, { ok: false, error: '密钥不存在' }); return; }
          appendAudit({ action: 'key_revoke', form: 'desktop', account: s.context.user_id, at: Date.now() });
          log('home', 'key_revoke', { by: s.context.user_id, key_id: keyId, owner: rec.owner_member_id });
          send(res, 200, { ok: true, record: { ...rec, secret_hash: undefined } });
          return;
        }

        if (req.method === 'POST' && path === '/api/password') {
          const s = getSession(sessionIdOf(req));
          if (!s) { send(res, 401, { ok: false, reason: 'no_session' }); return; }
          // RISK-11：改密接口按账号限速，持有效会话也不能无限尝试当前口令。
          if (rateLimited(`password:${s.context.user_id}`, MAX_PASSWORD_CHANGE_PER_MIN)) {
            log('home', 'password_change_rate_limited', { account: s.context.user_id });
            send(res, 429, { ok: false, reason: 'rate_limited' });
            return;
          }
          const body = await readJsonBody(req, maxBodyBytes);
          const oldPassword = typeof body.oldPassword === 'string' ? body.oldPassword : '';
          const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';
          // 批次48 A10：改密按已持久化策略校验（先于账号存在性/旧密码，避免策略形同虚设）
          const policyErr = validatePasswordAgainstPolicy(newPassword, pwdPolicy);
          if (policyErr) {
            log('home', 'password_change_fail', { account: s.context.user_id, reason: 'policy' });
            send(res, 400, { ok: false, reason: 'weak', error: policyErr });
            return;
          }
          // B-16：变更前快照，写盘失败回滚内存账号（含 passwordHash）
          const accountsBefore = exportAccountSnapshot();
          const r = await changePassword(s.context.user_id, oldPassword, newPassword);
          if (!r.ok) {
            log('home', 'password_change_fail', { account: s.context.user_id, reason: r.reason });
            const code = r.reason === 'no_account' ? 404 : r.reason === 'wrong' ? 401 : 400;
            send(res, code, { ok: false, reason: r.reason });
            return;
          }
          // B-16：密码哈希落盘失败必须回滚内存，且不得提前写审计、吊销会话或删除初始口令文件。
          try {
            persistAccounts(accountsBefore);
          } catch (e) {
            log('home', 'accounts_persist_failed', {
              operation: 'password_change',
              account: s.context.user_id,
              error: String((e as Error)?.message ?? e),
            });
            send(res, 500, { ok: false, reason: 'accounts_persist_failed', error: '账号保存失败，变更未生效' });
            return;
          }
          appendAudit({ action: 'password_change', form: 'desktop', account: s.context.user_id, at: Date.now() });
          revokeSessionsOfUser(s.context.user_id); // P1-9：改密后该账号全部会话（含当前）失效，须重新登录
          // RISK-02：管理员改密后初始口令文件已失效，立刻清除明文。
          if (s.context.user_id === ADMIN_ACCOUNT) clearInitialAdminFile();
          log('home', 'password_change', { account: s.context.user_id });
          send(res, 200, { ok: true });
          return;
        }

        // 批次48 A10：密码策略读写（GET 任意登录会话；POST 仅 admin，真实落盘 .data/home-policy.json）
        if (req.method === 'GET' && path === '/api/policy') {
          const s = getSession(sessionIdOf(req));
          if (!s) { send(res, 401, { ok: false, reason: 'no_session' }); return; }
          send(res, 200, { ok: true, policy: pwdPolicy });
          return;
        }
        if (req.method === 'POST' && path === '/api/policy') {
          const s = getSession(sessionIdOf(req));
          if (!s) { send(res, 401, { ok: false, reason: 'no_session' }); return; }
          if (s.context.role !== 'admin') {
            log('home', 'policy_update_denied', { account: s.context.user_id });
            send(res, 403, { ok: false, reason: 'forbidden' });
            return;
          }
          const body = await readJsonBody(req, maxBodyBytes);
          const nextPolicy = normalizePwdPolicy(body.policy ?? body);
          // B-17：先原子落盘再改内存；磁盘失败时不采用新策略，返回 500 而非「成功但重启回退」。
          try {
            persistPolicy(nextPolicy);
          } catch (e) {
            log('home', 'policy_persist_failed', { error: String((e as Error)?.message ?? e) });
            send(res, 500, { ok: false, reason: 'policy_persist_failed', message: '策略保存失败，未生效' });
            return;
          }
          pwdPolicy = nextPolicy;
          log('home', 'policy_update', { account: s.context.user_id, policy: pwdPolicy });
          send(res, 200, { ok: true, policy: pwdPolicy });
          return;
        }

        // REQ-006 端壳 mirror 上抛（G6 全动作审计持久账本）
        // 批次47 P0-1：此账本是审计页 G6 的展示数据源，必须绑定登录会话。
        // 此前匿名可写 → 任意本机进程都能伪造"安全操作已审计"的假证据。
        if (req.method === 'POST' && path === '/api/mirror/audit') {
          const s = getSession(sessionIdOf(req));
          if (!s) { send(res, 401, { ok: false, reason: 'no_session' }); return; }
          // 批次48 A8：账本读不了 / 密钥不可用 → 拒收（fail-closed），绝不在未知状态上追加
          if (mirrorLoadError) { send(res, 503, { ok: false, reason: 'mirror_ledger_unreadable' }); return; }
          if (!mirrorKey) { send(res, 503, { ok: false, reason: 'mirror_key_unavailable' }); return; }
          const body = await readJsonBody(req, maxBodyBytes);
          let source: string;
          let action: string;
          let requestId: string | undefined;
          let payload: unknown;
          try {
            source = mirrorField(body.source, 'unknown');
            action = mirrorField(body.action, 'unknown');
            requestId = body.request_id === undefined || body.request_id === null || body.request_id === ''
              ? undefined
              : mirrorField(body.request_id, 'unknown');
            if (requestId && requestId.length > MIRROR_REQUEST_ID_MAX) {
              throw new Error(`request_id 超过 ${MIRROR_REQUEST_ID_MAX} 字符上限`);
            }
            payload = mirrorPayload(body.payload);
          } catch (e) {
            send(res, 400, { ok: false, error: e instanceof Error ? e.message : 'invalid mirror entry' });
            return;
          }
          const prevHash = mirrorAudit.length > 0 && mirrorAudit[mirrorAudit.length - 1].hash
            ? mirrorAudit[mirrorAudit.length - 1].hash!
            : GENESIS_HASH;
          const entry = sealMirrorEntry({
            seq: nextMirrorSeq(),
            source,
            action,
            request_id: requestId,
            // 归属取登录会话，绝不信任请求体自报；查询侧按此过滤。
            user_id: s.context.user_id,
            payload,
            ts: Date.now(),
          }, prevHash, mirrorKey);
          appendMirror(entry);
          send(res, 200, { ok: true, seq: entry.seq, hash: entry.hash });
          return;
        }

        // 批次63：封存链首旧无签名段（仅管理员；断链/密钥不可用一律拒绝，绝不"为了好看"改判）
        // 语义：只补 prev_hash/hash/sig，不改任何内容字段；迁移前强制备份；成功后追加 mirror_reseal 审计。
        if (req.method === 'POST' && path === '/api/mirror/audit/reseal') {
          const s = getSession(sessionIdOf(req));
          if (!s) { send(res, 401, { ok: false, code: 'E_NO_SESSION', reason: 'no_session' }); return; }
          if (s.context.role !== 'admin') {
            send(res, 403, { ok: false, code: 'E_ADMIN_REQUIRED', reason: 'forbidden' });
            return;
          }
          if (mirrorLoadError) {
            send(res, 503, { ok: false, code: 'E_MIRROR_LEDGER_UNREADABLE', reason: 'mirror_ledger_unreadable', error: mirrorLoadError });
            return;
          }
          if (!mirrorKey) {
            send(res, 503, { ok: false, code: 'E_MIRROR_KEY_UNAVAILABLE', reason: 'mirror_key_unavailable', error: mirrorKeyError ?? undefined });
            return;
          }
          const before = verifyMirrorChain(mirrorAudit, mirrorKey, mirrorBaseHash);
          if (!before.ok) {
            // 断链/被改写：封存会把破坏一起"签名合法化"，必须拒绝并点名 broken_at_seq
            send(res, 409, {
              ok: false, code: 'E_MIRROR_CHAIN_BROKEN', reason: before.reason,
              broken_at_seq: before.broken_at_seq, sealed: before.sealed, legacy_unsealed: before.legacy_unsealed,
            });
            return;
          }
          if (before.legacy_unsealed === 0) {
            send(res, 200, {
              ok: true, resealed: 0, backup_path: null,
              integrity: { ...before, algorithm: 'HMAC-SHA256(chain)', note: MIRROR_INTEGRITY_NOTE },
            });
            return;
          }
          // 强制备份：迁移前的原始账本原样落盘（0600），失败即中止
          const backupPath = `${mirrorFile}.bak-${Date.now()}`;
          try {
        writeJsonAtomic(backupPath, mirrorAudit, 0o600);
          } catch (e) {
            send(res, 500, { ok: false, code: 'E_BACKUP_FAILED', error: String((e as Error)?.message ?? e) });
            return;
          }
          const { entries, resealed } = resealLegacyEntries(mirrorAudit, mirrorKey, mirrorBaseHash);
          mirrorAudit = entries;
          const prevHash = mirrorAudit.length > 0 && mirrorAudit[mirrorAudit.length - 1].hash
            ? mirrorAudit[mirrorAudit.length - 1].hash!
            : GENESIS_HASH;
          mirrorAudit.push(sealMirrorEntry({
            seq: nextMirrorSeq(),
            source: 'security',
            action: 'mirror_reseal',
            request_id: `reseal_${Date.now()}`,
            user_id: s.context.user_id,
            payload: { resealed, backup: backupPath },
            ts: Date.now(),
          }, prevHash, mirrorKey));
          persistMirror();
          const after = verifyMirrorChain(mirrorAudit, mirrorKey, mirrorBaseHash);
          log('home', 'mirror_reseal', { by: s.context.user_id, resealed, ok: after.ok });
          send(res, 200, {
            ok: true, resealed, backup_path: backupPath,
            integrity: { ...after, algorithm: 'HMAC-SHA256(chain)', note: MIRROR_INTEGRITY_NOTE },
          });
          return;
        }

        if (req.method === 'GET' && path === '/api/mirror/audit') {
          // 批次47 P0-1：查询侧同样要求真实会话（防止匿名读取全量端动作账本）
          const s = getSession(sessionIdOf(req));
          if (!s) { send(res, 401, { ok: false, reason: 'no_session' }); return; }
          const q = new URL(url, 'http://localhost').searchParams;
          const source = q.get('source');
          const limit = Math.max(1, Math.min(500, Number(q.get('limit') ?? 50) || 50));
          // P0-6：成员只能看到自己归属的条目（管理员全量）；
          // 历史无 user_id 段无法归属，继续对成员可见（保持旧账本可读，不伪造归属）。
          const visible = s.context.role === 'admin'
            ? mirrorAudit
            : mirrorAudit.filter((e) => e.user_id === undefined || e.user_id === s.context.user_id);
          const items = visible.filter((e) => !source || e.source === source).slice(-limit);
          // 批次48 A8：整条链的完整校验结果随查询返回；旧的无签名条目如实计为 legacy_unsealed
          let integrity: MirrorIntegrity & { algorithm: string; note: string; load_error?: string };
          if (mirrorLoadError) {
            integrity = { ok: false, sealed: 0, legacy_unsealed: 0, reason: 'ledger_unreadable', algorithm: 'HMAC-SHA256(chain)', note: MIRROR_INTEGRITY_NOTE, load_error: mirrorLoadError };
          } else if (!mirrorKey) {
            integrity = { ok: false, sealed: 0, legacy_unsealed: 0, reason: 'key_unavailable', algorithm: 'HMAC-SHA256(chain)', note: MIRROR_INTEGRITY_NOTE };
          } else {
            integrity = { ...verifyMirrorChain(mirrorAudit, mirrorKey, mirrorBaseHash), algorithm: 'HMAC-SHA256(chain)', note: MIRROR_INTEGRITY_NOTE };
          }
          send(res, 200, { items, total: visible.length, integrity });
          return;
        }

        send(res, 404, { error: 'not found' });
      })
      .catch((e) => {
        if (res.headersSent) return;
        if (e instanceof BodyTooLargeError) {
          send(res, 413, { ok: false, error: 'payload_too_large' });
          return;
        }
        if (e instanceof Error && e.message === 'invalid json') {
          send(res, 400, { ok: false, error: 'invalid_json' });
          return;
        }
        send(res, 500, { error: 'server error' });
      });
  });

  // P2-14：HTTP 慢速/半开连接上限（Node 默认 headersTimeout 60s、requestTimeout 300s）。
  // 本机页面请求都很小，收紧到 30s/60s；keep-alive 留 5s，避免死连接长期占槽。
  server.headersTimeout = 30_000;
  server.requestTimeout = 60_000;
  server.keepAliveTimeout = 5_000;

  const homeServer = server as HomeServer;
  homeServer.getSessionContext = (sid) => getSession(sid)?.context ?? null;
  homeServer.getLockState = (key) => readLockState(key);
  homeServer.setLockState = (key, state) => { writeLockState(key, state); persistLock(); };
  homeServer.clearLockState = (key) => { clearLockState(key); persistLock(); };
  return homeServer;
}

// 便于测试：暴露重置钩子（仅测试用，不影响服务端逻辑）
export { registerAccount, resetAuthStore };
