// 统一写权限闸门（P0-1~P0-4）：HTTP /api/kernel/invoke 与 Electron IPC 的
// putMemory / deleteMemory / appendAudit / createProject 必须共用同一判据。
//
// 背景：此前两套数据面各写一套规则——HTTP 把 deleteMemory/appendAudit 定为 admin-only，
// 但 IPC 只校验「已登录」；putMemory 又允许成员自报 P_SYSTEM/system 行。结果成员可在
// 渲染层直接删任意记忆、伪造安全审计、改全局参数。这个模块只做纯判定，不读存储、不写盘。
import { checkMemoryWriteOwnership, isSafeMemId, stampAuditTenant, type SessionTenant } from './memoryOwnership.ts';

export type StorageMutation = 'putMemory' | 'deleteMemory' | 'appendAudit' | 'createProject';

export interface StorageMutationInput {
  mutation: StorageMutation;
  session: SessionTenant;
  /** 本次写入的记录/参数（putMemory 的 Memory、appendAudit 的 AuditRecord） */
  incoming?: unknown;
  /** 同 mem_id 的已有行（含删除墓碑）；putMemory 覆盖判定用 */
  existing?: unknown;
  /** incoming.project_id 对应的项目注册项；不存在传 null */
  project?: unknown;
  /** existing.project_id 对应的项目注册项；不存在传 null */
  existingProject?: unknown;
}

export type StorageMutationVerdict =
  | { ok: true; record?: Record<string, unknown>; patch?: Record<string, unknown> }
  | { ok: false; reason: string };

const SYSTEM_PROJECT = 'P_SYSTEM';
const SYSTEM_USER = 'system';

/** 成员不得伪造的管理/安全审计动作；其余内核动作（write/recall/memory_op 等）允许。 */
const PRIVILEGED_AUDIT_ACTIONS = new Set<string>([
  'security_change',
  'admin_seed',
  'login',
  'login_fail',
  'logout',
  'role_change',
  'password_change',
  'team_assign',
  'enterprise_assign',
  'key_mint',
  'key_revoke',
  'audit_delete',
  'param_save',
]);

function fail(reason: string): StorageMutationVerdict {
  return { ok: false, reason };
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function isAdmin(session: SessionTenant): boolean {
  return session.role === 'admin';
}

function isSystemRow(row: Record<string, unknown> | null): boolean {
  return row !== null && (row.project_id === SYSTEM_PROJECT || row.user_id === SYSTEM_USER);
}

/**
 * 四类写操作的唯一权限判据。
 *
 * - putMemory：成员只能写同租户/本人；禁止 P_SYSTEM/system 行；私有项目必须 owner；
 *   私有项目缺 user_id 时由调用方补会话 user_id（patch），避免把私有行写成共享行。
 * - deleteMemory：硬删除只允许 admin（与 HTTP 原口径一致；成员删除走 memory_op/tombstone 通道）。
 * - appendAudit：成员允许内核普通动作，但拒绝管理/安全动作；租户与 user_id 强制取会话，
 *   不接受客户端自报（修复审计伪造与伪造租户）。admin 保持原行为并补租户。
 * - createProject：项目注册表变更只允许 admin。
 */
export function authorizeStorageMutation(input: StorageMutationInput): StorageMutationVerdict {
  const { mutation, session } = input;

  if (mutation === 'deleteMemory') {
    if (!isAdmin(session)) return fail('删除记忆需管理员账号；成员请使用 memory_op 的删除/归档通道');
    return { ok: true };
  }

  if (mutation === 'createProject') {
    if (!isAdmin(session)) return fail('创建项目需管理员账号');
    return { ok: true };
  }

  if (mutation === 'appendAudit') {
    const a = asRecord(input.incoming);
    if (!a) return fail('审计记录必须是对象');
    if (typeof a.action !== 'string' || a.action.length === 0) return fail('审计记录缺少合法 action');

    if (isAdmin(session)) {
      return { ok: true, record: stampAuditTenant(a, session) };
    }
    if (PRIVILEGED_AUDIT_ACTIONS.has(a.action)) {
      return fail(`成员不得写入管理/安全审计动作：${a.action}`);
    }
    // 成员审计只认会话身份：租户强制覆盖，user_id 强制为本人，防止伪造他人/他租户审计。
    return {
      ok: true,
      record: {
        ...a,
        enterprise_id: session.enterprise_id,
        team_id: session.team_id,
        user_id: session.user_id,
      },
    };
  }

  // putMemory
  const m = asRecord(input.incoming);
  if (!m) return fail('记忆记录必须是对象');
  if (typeof m.mem_id !== 'string' || !m.mem_id.trim()) return fail('记忆记录缺少 mem_id');
  if (!isSafeMemId(m.mem_id)) {
    return fail('mem_id 形状非法（只允许字母/数字/._:-，且不得为原型键）');
  }

  if (!isAdmin(session)) {
    if (isSystemRow(m)) return fail('成员不得写入系统保留行（P_SYSTEM/system）');
    if (isSystemRow(asRecord(input.existing))) return fail('成员不得覆盖系统保留行（P_SYSTEM/system）');

    const targetProject = asRecord(input.project);
    if (targetProject && targetProject.kind === 'user') {
      if (targetProject.owner_user_id !== session.user_id) {
        return fail('禁止写入他人私有项目');
      }
      if (typeof m.user_id === 'string' && m.user_id !== session.user_id) {
        return fail('私有项目写入的 user_id 必须是项目 owner');
      }
    }

    const oldProject = asRecord(input.existingProject);
    if (oldProject && oldProject.kind === 'user' && oldProject.owner_user_id !== session.user_id) {
      return fail('禁止覆盖他人私有项目中的记忆');
    }
  }

  const verdict = checkMemoryWriteOwnership({
    incoming: input.incoming,
    existing: input.existing,
    session,
  });
  if (!verdict.ok) return fail(verdict.reason);

  // 私有项目必须落成 owner 私有行：缺 user_id 时由调用方补会话 user_id，而不是写成共享行。
  const targetProject = asRecord(input.project);
  if (!isAdmin(session) && targetProject && targetProject.kind === 'user' && m.user_id === undefined) {
    return { ok: true, patch: { user_id: session.user_id } };
  }

  return { ok: true };
}
