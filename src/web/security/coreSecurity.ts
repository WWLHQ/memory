// 账号与安全页（REQ-006 / P12）接真内核：安全操作真写 storage 审计账本
// （action='security_change'）；成员/密钥实体内核暂无域模型，页面以空列表为真实初始态。
// L0 管理（§4.4）：管理密码/写密钥/申请审批/一次性授权/撤销/迁移全部委托内核 L0AdminPort。
import type {
  L0GrantReq, L0GrantResult, L0GrantView, L0MigrationResult, L0RequestView, L0VaultStatus, MemAgent,
} from '../../core/memagent/types.ts';
import type { StorageBackend } from '../../core/memagent/types.ts';
import { getKernel, getKernelStorage } from '../kernel.ts';
import { signalL0WriteLockChanged } from '../shared/l0WriteLockSignal.ts';

interface SecurityCtx {
  ma: MemAgent;
  storage: StorageBackend;
}

function getCtx(): SecurityCtx {
  return { ma: getKernel(), storage: getKernelStorage() };
}

/** 安全操作真写内核审计账本（策略变更/成员调整/密钥吊销），返回回执 */
export async function coreSecurityAudit(
  action: string, requestId: string, detail: Record<string, unknown> = {},
): Promise<{ request_id: string; total: number }> {
  const { storage } = await getCtx();
  await storage.appendAudit({
    request_id: requestId, action: 'security_change', form: 'web',
    project_id: 'P_SYSTEM', user_id: 'system', ts: Date.now(), detail: { op: action, ...detail },
  });
  const total = (await storage.queryAudit({ action: 'security_change' })).length;
  return { request_id: requestId, total };
}

/** 审计回放（验证/展示用） */
export async function coreLoadSecurityAudit(): Promise<{ request_id: string; op: string; ts: number }[]> {
  const { storage } = await getCtx();
  return (await storage.queryAudit({ action: 'security_change' })).map((a) => ({
    request_id: a.request_id, op: String((a.detail as { op?: string }).op ?? ''), ts: a.ts,
  }));
}

export interface L0AuditRow {
  request_id: string;
  action: string;
  op: string;
  ts: number;
  /** 仅 l0_auth_fail 可能带：当次累计失败数与锁定截止时间（真实审计 detail） */
  fails?: number;
  locked_until?: number;
  reason?: string;
  user_id?: string;
}

/** L0 审计（真实内核账本）：l0_* 动作 + security_change 中 op 以 l0 开头的记录；最多 limit 条 */
export async function coreLoadL0Audit(limit = 30): Promise<L0AuditRow[]> {
  const { storage } = await getCtx();
  const rows = (await storage.queryAudit({})).filter((a) => {
    if (String(a.action).startsWith('l0')) return true;
    return a.action === 'security_change' && String((a.detail as { op?: string })?.op ?? '').startsWith('l0');
  });
  return rows.slice(-limit).reverse().map((a) => {
    const d = (a.detail ?? {}) as {
      op?: string; fails?: number; locked_until?: number; reason?: string; user_id?: string;
    };
    return {
      request_id: a.request_id, action: String(a.action),
      op: String(d.op ?? ''), ts: a.ts,
      fails: typeof d.fails === 'number' ? d.fails : undefined,
      locked_until: typeof d.locked_until === 'number' ? d.locked_until : undefined,
      reason: d.reason, user_id: d.user_id,
    };
  });
}

// ─── L0 密钥环管理（§4.4；主进程 IPC 再做管理员校验，页面只做只读展示与禁用） ───

export async function coreL0Status(): Promise<L0VaultStatus> {
  return getKernel().l0Status();
}

export async function coreL0SetupAdminPassword(password: string): Promise<void> {
  await getKernel().l0SetupAdminPassword(password);
}

export async function coreL0ChangeAdminPassword(oldPassword: string, newPassword: string): Promise<void> {
  await getKernel().l0ChangeAdminPassword(oldPassword, newPassword);
}

export async function coreL0ListRequests(): Promise<L0RequestView[]> {
  return getKernel().l0ListRequests();
}

export async function coreL0ListGrants(): Promise<L0GrantView[]> {
  return getKernel().l0ListGrants();
}

export async function coreL0Grant(req: L0GrantReq): Promise<L0GrantResult> {
  return getKernel().l0GrantAccess(req);
}

export async function coreL0Deny(requestId: string, reason?: string): Promise<void> {
  await getKernel().l0DenyRequest(requestId, reason);
}

export async function coreL0Revoke(grantId: string, reason?: string): Promise<void> {
  await getKernel().l0RevokeGrant(grantId, reason);
}

export async function coreL0UnlockWrite(password: string): Promise<void> {
  await getKernel().l0UnlockWrite(password);
  // 解锁成功后广播信号：首页/状态栏立刻重读真实写锁状态（否则红条常驻不消失）
  signalL0WriteLockChanged();
}

/** §4.4.4-B：成员用自己口令自解锁写密钥（member_id 由调用方传入当前会话账号） */
export async function coreL0UnlockWriteForMember(memberId: string, password: string): Promise<void> {
  await getKernel().l0UnlockWriteForMember({ password, member_id: memberId });
  signalL0WriteLockChanged();
}

/** §4.4.4-B：管理员为成员发放写解锁口令（需先解锁本账号写密钥） */
export async function coreL0AddMemberWriteWrap(memberId: string, passphrase: string): Promise<void> {
  await getKernel().l0AddMemberWriteWrap({ member_id: memberId, passphrase });
}

/** §4.4.4-B：撤销某成员的写解锁口令 */
export async function coreL0RemoveMemberWriteWrap(memberId: string): Promise<void> {
  await getKernel().l0RemoveMemberWriteWrap({ member_id: memberId });
}

/** §4.4.4-B：本账号有没有写解锁口令 + 写密钥是否已解锁（只回两个布尔；不暴露他人与密钥材料） */
export async function coreL0MyWriteWrap(): Promise<{ has_wrap: boolean; write_unlocked: boolean }> {
  return getKernel().l0MyWriteWrap();
}

export async function coreL0LockWrite(): Promise<void> {
  await getKernel().l0LockWrite();
  signalL0WriteLockChanged();
}

export async function coreL0Migrate(oldPassword?: string): Promise<L0MigrationResult> {
  return getKernel().l0Migrate(oldPassword);
}
