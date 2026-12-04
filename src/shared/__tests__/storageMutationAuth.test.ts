// P0-1~P0-4 统一写权限：四类写操作的正向/反向矩阵。
// 这些断言直接锁住 HTTP 与 IPC 共用的判据，防止两套数据面再次分叉。
import { describe, it, expect } from 'vitest';
import { authorizeStorageMutation } from '../storageMutationAuth.ts';
import type { SessionTenant } from '../memoryOwnership.ts';

const MEMBER: SessionTenant = { enterprise_id: 'e1', team_id: 't1', user_id: 'u1', role: 'member' };
const ADMIN: SessionTenant = { enterprise_id: 'local', team_id: 'admin-team', user_id: 'admin', role: 'admin' };

function mem(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    mem_id: 'm_ok', project_id: 'P1', enterprise_id: 'e1', team_id: 't1', user_id: 'u1',
    category: 'fact', layer: 'L1', content: 'x', ...over,
  };
}

function audit(over: Record<string, unknown> = {}): Record<string, unknown> {
  return { request_id: 'req_ok', action: 'memory_op', ts: 1, detail: {}, ...over };
}

describe('authorizeStorageMutation · P0-1 删除', () => {
  it('成员硬删一律拒绝；管理员放行', () => {
    expect(authorizeStorageMutation({ mutation: 'deleteMemory', session: MEMBER }).ok).toBe(false);
    expect(authorizeStorageMutation({ mutation: 'deleteMemory', session: ADMIN }).ok).toBe(true);
  });
});

describe('authorizeStorageMutation · P0-2 系统行', () => {
  it('成员写/覆盖 P_SYSTEM 或 system 行一律拒绝；管理员放行', () => {
    expect(authorizeStorageMutation({
      mutation: 'putMemory', session: MEMBER, incoming: mem({ project_id: 'P_SYSTEM', user_id: 'system' }),
    }).ok).toBe(false);
    expect(authorizeStorageMutation({
      mutation: 'putMemory', session: MEMBER, incoming: mem({ project_id: 'P1', user_id: 'system' }),
    }).ok).toBe(false);
    expect(authorizeStorageMutation({
      mutation: 'putMemory', session: MEMBER, incoming: mem({ project_id: 'P1', user_id: 'u1' }),
      existing: mem({ project_id: 'P_SYSTEM', user_id: 'system' }),
    }).ok).toBe(false);
    expect(authorizeStorageMutation({
      mutation: 'putMemory', session: ADMIN, incoming: mem({ project_id: 'P_SYSTEM', user_id: 'system' }),
    }).ok).toBe(true);
  });
});

describe('authorizeStorageMutation · P0-3 审计写入', () => {
  it('成员普通内核审计放行，但身份强制取会话', () => {
    const v = authorizeStorageMutation({
      mutation: 'appendAudit', session: MEMBER,
      incoming: audit({ enterprise_id: 'e2', team_id: 't2', user_id: 'admin' }),
    });
    expect(v.ok).toBe(true);
    if (v.ok) {
      expect(v.record).toMatchObject({
        enterprise_id: 'e1', team_id: 't1', user_id: 'u1', action: 'memory_op',
      });
    }
  });

  it('成员伪造 security_change / admin_seed 等管理审计一律拒绝；管理员放行', () => {
    for (const action of ['security_change', 'admin_seed', 'login', 'role_change', 'audit_delete', 'param_save']) {
      expect(authorizeStorageMutation({
        mutation: 'appendAudit', session: MEMBER, incoming: audit({ action }),
      }).ok).toBe(false);
    }
    expect(authorizeStorageMutation({
      mutation: 'appendAudit', session: ADMIN, incoming: audit({ action: 'security_change' }),
    }).ok).toBe(true);
  });

  it('成员普通审计不能自报他租户/他人', () => {
    const v = authorizeStorageMutation({
      mutation: 'appendAudit', session: MEMBER,
      incoming: audit({ enterprise_id: 'e9', team_id: 't9', user_id: 'u2' }),
    });
    expect(v.ok).toBe(true);
    if (v.ok) expect(v.record).toMatchObject({ enterprise_id: 'e1', team_id: 't1', user_id: 'u1' });
  });
});

describe('authorizeStorageMutation · P0-4 私有项目', () => {
  it('成员写他人私有项目拒绝；写自己私有项目缺 user_id 时补 owner', () => {
    const other = { project_id: 'P_other', kind: 'user', owner_user_id: 'u2' };
    expect(authorizeStorageMutation({
      mutation: 'putMemory', session: MEMBER, incoming: mem({ project_id: 'P_other', user_id: undefined }), project: other,
    }).ok).toBe(false);

    const own = { project_id: 'P_own', kind: 'user', owner_user_id: 'u1' };
    const v = authorizeStorageMutation({
      mutation: 'putMemory', session: MEMBER, incoming: mem({ project_id: 'P_own', user_id: undefined }), project: own,
    });
    expect(v.ok).toBe(true);
    if (v.ok) expect(v.patch).toEqual({ user_id: 'u1' });
  });

  it('成员覆盖他人私有项目中的已有行拒绝', () => {
    expect(authorizeStorageMutation({
      mutation: 'putMemory', session: MEMBER,
      incoming: mem({ project_id: 'P_other', user_id: undefined }),
      existing: mem({ project_id: 'P_other', user_id: undefined }),
      project: { project_id: 'P_other', kind: 'user', owner_user_id: 'u2' },
      existingProject: { project_id: 'P_other', kind: 'user', owner_user_id: 'u2' },
    }).ok).toBe(false);
  });
});

describe('authorizeStorageMutation · createProject', () => {
  it('成员不能改项目注册表；管理员可以', () => {
    expect(authorizeStorageMutation({ mutation: 'createProject', session: MEMBER }).ok).toBe(false);
    expect(authorizeStorageMutation({ mutation: 'createProject', session: ADMIN }).ok).toBe(true);
  });
});
