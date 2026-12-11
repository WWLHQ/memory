// 批次48 A7：putMemory 归属校验（浏览器 HTTP 数据面 + Electron IPC 数据面共用同一判据）。
// 缺口：此前 putMemory 只要求「已登录」，任意成员可提交一条 enterprise_id/team_id/user_id 任意的
// Memory —— 新建可冒名，覆盖可改他人/他租户已有行（含删除墓碑，借覆盖复活）。
//
// 判据（非管理员）：
//   1) 写入行的 enterprise_id/team_id 必须等于会话租户；
//   2) 写入行的 user_id（若给出）必须等于会话用户；P_SYSTEM 共享配置行的保留用户 system 除外
//      （coreParams/coreSecurity 既有约定，不属跨租户）；
//   3) 覆盖已存在行（含墓碑）时，被覆盖行也必须属于本会话租户/用户 —— 防止「租户内 mem_id 撞名」
//      改写别人的行，或把别人的墓碑改成自己的活记忆。
// 管理员（home 最高权限）不受归属限制；调用方负责留痕（本模块不写日志，保持纯函数可单测）。
import type { Memory, StorageBackend } from '../core/memagent/types.ts';

/** 会话租户三元组 + 角色（与 TenantContext 兼容，测试可用同形对象） */
export interface SessionTenant {
  enterprise_id: string;
  team_id: string;
  user_id: string;
  role?: string;
  /** 本机内核账号（tenant.json 的 user_id，如 u1）；用于把内核后台动作识别为「本机共享」而非某个登录用户的私有行。 */
  kernel_user_id?: string;
}

export type OwnershipVerdict = { ok: true } | { ok: false; reason: string };

/** P2-8：mem_id 白名单——只允许常规 ID 字符，且显式排除三个原型键。
 *  这些键一旦进入普通对象索引（memories[mem_id]）会改写原型而非新增数据。 */
const SAFE_MEM_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const PROTO_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

export function isSafeMemId(value: unknown): value is string {
  return typeof value === 'string' && SAFE_MEM_ID_RE.test(value) && !PROTO_KEYS.has(value);
}

/** 读侧可见性：与写侧同一套租户/用户边界（管理员全可见）。
 *  成员可见：同租户的共享行（无 user_id / 内核账号 / 系统共享行）+ 本人行。 */
export function memoryVisibleToSession(row: unknown, session: SessionTenant): boolean {
  const m = asRecord(row);
  if (!m) return false;
  if (session.role === 'admin') return true;
  if (!sameTenant(m, session)) return false;
  return isSharedOrOwnRow(m, session);
}

/**
 * 展示层专用可见性尺（2026-12-11 批次85「展示层共享与功能权限分层」）：
 * 团队/项目级的展示数据（反思记录、召回审计、反馈看板、会话覆盖、生命周期看板）
 * 对成员与管理员是同一份全量——不因 user_id ≠ 当前用户而挡掉，也不因归属他人而脱敏。
 *
 * 三条判据（顺序即短路）：
 *   1) 管理员恒可见；
 *   2) 租户边界：必须有完整 enterprise_id/team_id 且与会话一致，缺字段历史行 fail-closed；
 *   3) 私人池隔离：kind='user' 项目行、visibility='private' 会话行，owner ≠ 本人（含无 owner）一律不可见；
 *   4) 其余（团队/项目/共享/无归属行）放行——这是与 memoryVisibleToSession 的核心差异。
 *
 * 与写权限解耦：本尺只用于展示层读口。`memoryVisibleToSession` / `auditVisibleToSession` /
 * `sanitizeAuditForSession` 原函数与语义保留，供 MCP 数据面、写前归属校验等非展示层继续使用。
 * 返回 true 不代表可写、可读私人会话正文（turns）——那是各自门禁的职责。
 */
export interface DisplaySession {
  user_id: string;
  enterprise_id?: string;
  team_id?: string;
  role?: string;
  is_admin?: boolean;
  kernel_user_id?: string;
}

export function displayVisibleToSession(row: unknown, session: DisplaySession): boolean {
  const r = asRecord(row);
  if (!r) return false;
  if (session.role === 'admin' || session.is_admin === true) return true;
  // 租户边界：与 auditVisibleToSession 同口径——缺一半字段或跨租户都 fail-closed
  // （内联判定而不复用 auditTenantMatches，因为 DisplaySession 的租户字段是可选的）
  if (!hasAuditTenant(r)) return false;
  if (r.enterprise_id !== session.enterprise_id || r.team_id !== session.team_id) return false;
  const owner = typeof r.owner_user_id === 'string' && r.owner_user_id
    ? r.owner_user_id
    : (typeof r.user_id === 'string' ? r.user_id : '');
  // 私人池：项目注册表的 user 池、会话的 private 可见性——他人（含无归属）不可见
  if (r.kind === 'user' && owner !== session.user_id) return false;
  if (r.visibility === 'private' && owner !== session.user_id) return false;
  return true;
}

/** 项目注册表可见性：成员只能看本租户项目；user 池再加 owner 限制。
 *  历史行没有任何租户字段时只兼容「全局共享池」（kind=shared），其余按未知归属 fail-closed。 */
export function projectVisibleToSession(row: unknown, session: SessionTenant): boolean {
  const p = asRecord(row);
  if (!p) return false;
  if (session.role === 'admin') return true;
  if (!projectTenantMatches(p, session)) return false;
  return p.kind !== 'user' || p.owner_user_id === session.user_id;
}

/** 项目租户判定：有租户字段必须严格一致；完全没有时只认 legacy shared；只有一半 fail-closed。 */
export function projectTenantMatches(row: Record<string, unknown>, session: SessionTenant): boolean {
  const hasEnterprise = typeof row.enterprise_id === 'string' && row.enterprise_id.length > 0;
  const hasTeam = typeof row.team_id === 'string' && row.team_id.length > 0;
  if (!hasEnterprise && !hasTeam) return row.kind === 'shared';
  if (!hasEnterprise || !hasTeam) return false;
  return row.enterprise_id === session.enterprise_id && row.team_id === session.team_id;
}

/**
 * 审计可见性（成员）：
 *   1) 有租户字段 → 必须与会话租户一致（跨租户/跨团队一律不可见）；
 *   2) 无租户字段的历史行 → 归属未知，统一降级为 admin-only（不猜归属）；
 *   3) 共享行 = 无 user_id / system / refine_queue / 本机内核账号；其余必须等于本人。
 *  管理员全量可见（管理台只给聚合，不铺正文；数据页读取由 admin_read 留痕）。
 */
export function auditVisibleToSession(row: unknown, session: SessionTenant): boolean {
  const a = asRecord(row);
  if (!a) return false;
  if (session.role === 'admin') return true;
  if (!hasAuditTenant(a)) return false;
  if (!auditTenantMatches(a, session)) return false;
  return isSharedOrOwnRow(a, session);
}

/** 审计读取脱敏：成员读不到他人的召回 query / 过滤预览等自由文本；自己的行保持原样。 */
export function sanitizeAuditForSession<T>(row: T, session: SessionTenant): T {
  const a = asRecord(row);
  if (!a || session.role === 'admin') return row;
  if (a.user_id === session.user_id) return row;
  const detail = asRecord(a.detail);
  if (!detail) return row;
  return { ...a, detail: redactAuditDetail(detail) } as T;
}

const AUDIT_FREE_TEXT_KEYS = new Set([
  'query', 'content_preview', 'hit_keywords', 'matched_terms', 'source_excerpt',
  'filters', 'preview', 'entry', 'mems_detail', 'notes',
]);
const REDACTED = '[已脱敏]';

function redactAuditDetail(value: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if (AUDIT_FREE_TEXT_KEYS.has(k)) {
      out[k] = REDACTED;
      continue;
    }
    if (v && typeof v === 'object') {
      if (Array.isArray(v)) {
        out[k] = v.map((item) => (item && typeof item === 'object' && !Array.isArray(item)
          ? redactAuditDetail(item as Record<string, unknown>)
          : item));
      } else {
        out[k] = redactAuditDetail(v as Record<string, unknown>);
      }
      continue;
    }
    out[k] = v;
  }
  return out;
}

/** 审计写入时补租户字段：已有值不覆盖（历史/显式归因优先），缺省取会话租户。 */
export function stampAuditTenant<T extends Record<string, unknown>>(record: T, session: SessionTenant): T {
  return {
    ...record,
    enterprise_id: typeof record.enterprise_id === 'string' && record.enterprise_id ? record.enterprise_id : session.enterprise_id,
    team_id: typeof record.team_id === 'string' && record.team_id ? record.team_id : session.team_id,
  };
}

/** P_SYSTEM 共享配置行（参数/安全页）的保留用户名，见 src/web/params/coreParams.ts */
const SYSTEM_USER = 'system';
const SYSTEM_PROJECT = 'P_SYSTEM';

function sameTenant(row: Record<string, unknown>, session: SessionTenant): boolean {
  return row.enterprise_id === session.enterprise_id && row.team_id === session.team_id;
}

function hasAuditTenant(row: Record<string, unknown>): boolean {
  const hasEnterprise = typeof row.enterprise_id === 'string' && row.enterprise_id.length > 0;
  const hasTeam = typeof row.team_id === 'string' && row.team_id.length > 0;
  return hasEnterprise && hasTeam;
}

/** 审计行有租户字段时必须严格一致；只有一半也 fail-closed。 */
function auditTenantMatches(row: Record<string, unknown>, session: SessionTenant): boolean {
  if (!hasAuditTenant(row)) return false;
  return row.enterprise_id === session.enterprise_id && row.team_id === session.team_id;
}

function isSystemRow(row: Record<string, unknown>): boolean {
  return row.project_id === SYSTEM_PROJECT && row.user_id === SYSTEM_USER;
}

/** 共享行（本机后台/系统）或本人行；内核账号写的团队记忆属于共享，不是某个登录用户的私产。 */
function isSharedOrOwnRow(row: Record<string, unknown>, session: SessionTenant): boolean {
  const uid = row.user_id;
  if (typeof uid !== 'string' || uid.length === 0) return true;
  if (uid === session.user_id) return true;
  if (isSystemRow(row)) return true;
  if (uid === SYSTEM_USER || uid === 'refine_queue') return true;
  if (session.kernel_user_id && uid === session.kernel_user_id) return true;
  return false;
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/**
 * 判断一次 putMemory 是否允许（纯函数，不读存储）。
 * existing = 同 mem_id 的已存行（**含删除墓碑**；无则 null）。
 */
export function checkMemoryWriteOwnership(input: {
  incoming: unknown;
  existing: unknown;
  session: SessionTenant;
}): OwnershipVerdict {
  const { incoming, existing, session } = input;
  const m = asRecord(incoming);
  if (!m) return { ok: false, reason: '记忆记录必须是对象' };
  if (typeof m.mem_id !== 'string' || !m.mem_id.trim()) {
    return { ok: false, reason: '记忆记录缺少 mem_id' };
  }
  if (!isSafeMemId(m.mem_id)) {
    return { ok: false, reason: 'mem_id 形状非法（只允许字母/数字/._:-，且不得为原型键）' };
  }
  if (session.role === 'admin') return { ok: true };

  if (!sameTenant(m, session)) {
    return { ok: false, reason: '禁止跨租户写入：记忆的 enterprise_id/team_id 与会话租户不一致' };
  }
  if (typeof m.user_id === 'string' && m.user_id !== session.user_id && !isSystemRow(m)) {
    return { ok: false, reason: `禁止跨用户写入：记忆 user_id（${m.user_id}）与会话用户不一致` };
  }

  const e = asRecord(existing);
  if (e) {
    if (!sameTenant(e, session)) {
      return { ok: false, reason: '禁止跨租户覆盖：同 mem_id 的已有记忆属于其它租户' };
    }
    if (typeof e.user_id === 'string' && e.user_id !== session.user_id && !isSystemRow(e)) {
      return { ok: false, reason: `禁止覆盖他人记忆：同 mem_id 的已有记忆属于用户 ${e.user_id}` };
    }
  }
  return { ok: true };
}

/**
 * 取同 mem_id 的已存行（含删除墓碑；无则 null）。
 * 必须全量扫描而不是按调用方自报的 project_id 过滤 —— 否则伪造 project_id 就能绕过 existing 校验。
 */
export async function findExistingMemoryRow(
  storage: Pick<StorageBackend, 'listMemories'>,
  incoming: unknown,
): Promise<Memory | null> {
  const m = asRecord(incoming);
  const rawId = m?.mem_id;
  const memId = isSafeMemId(rawId) ? rawId : '';
  if (!memId) return null;
  const rows = await storage.listMemories({ include_deleted: true });
  return rows.find((r) => r.mem_id === memId) ?? null;
}
