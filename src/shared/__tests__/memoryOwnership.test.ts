// P2-8：putMemory 的 mem_id 形状与归属校验（浏览器数据面 + Electron IPC 共用同一判据）。
import { describe, it, expect } from 'vitest';
import {
  auditVisibleToSession, checkMemoryWriteOwnership, displayVisibleToSession, isSafeMemId,
  memoryVisibleToSession, projectVisibleToSession, sanitizeAuditForSession, stampAuditTenant,
  type SessionTenant,
} from '../memoryOwnership.ts';

const SESSION = { enterprise_id: 'e1', team_id: 't1', user_id: 'u1', role: 'member' };

function mem(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    mem_id: 'mem_ok_1',
    enterprise_id: 'e1',
    team_id: 't1',
    user_id: 'u1',
    project_id: 'P1',
    content: 'x',
    ...over,
  };
}

describe('成员/管理员可见性矩阵', () => {
  const member = { enterprise_id: 'e1', team_id: 't1', user_id: 'member1', role: 'member', kernel_user_id: 'u1' };
  const admin = { enterprise_id: 'local', team_id: 'admin-team', user_id: 'admin', role: 'admin' };

  it('审计：成员看同租户共享行 + 本人行；不看他人私有行/他租户行；管理员全量', () => {
    const rows = [
      { request_id: 'shared', action: 'write', enterprise_id: 'e1', team_id: 't1', ts: 1, detail: {} },
      { request_id: 'mine', action: 'memory_op', enterprise_id: 'e1', team_id: 't1', user_id: 'member1', ts: 2, detail: {} },
      { request_id: 'kernel', action: 'recall', enterprise_id: 'e1', team_id: 't1', user_id: 'u1', ts: 3, detail: {} },
      { request_id: 'other-user', action: 'memory_op', enterprise_id: 'e1', team_id: 't1', user_id: 'member2', ts: 4, detail: {} },
      { request_id: 'other-tenant', action: 'write', enterprise_id: 'e2', team_id: 't2', ts: 5, detail: {} },
      // 历史行：无租户字段 → 归属未知，降级为 admin-only（不猜归属）
      { request_id: 'legacy-shared', action: 'write', ts: 6, detail: {} },
      { request_id: 'legacy-other', action: 'write', user_id: 'member2', ts: 7, detail: {} },
    ];
    const visible = (session: SessionTenant) => rows.filter((r) => auditVisibleToSession(r, session)).map((r) => r.request_id);
    expect(visible(member)).toEqual(['shared', 'mine', 'kernel']);
    expect(visible(admin)).toEqual(rows.map((r) => r.request_id));
  });

  it('审计：只带一半租户字段 fail-closed，不因缺 team 就放行', () => {
    const half = { request_id: 'half', action: 'write', enterprise_id: 'e1', ts: 1, detail: {} };
    expect(auditVisibleToSession(half, member)).toBe(false);
  });

  it('P1-2 审计脱敏：成员读他人的召回 query / 过滤预览 → 已脱敏；自己的行保留', () => {
    const other = {
      request_id: 'r_other', action: 'recall', enterprise_id: 'e1', team_id: 't1', user_id: 'member2', ts: 1,
      detail: { query: '机密问题', content_preview: '机密正文', filters: { project_id: 'P1' }, hits: 2 },
    };
    const mine = { ...other, request_id: 'r_mine', user_id: 'member1' };
    const a = sanitizeAuditForSession(other, member) as typeof other;
    expect(a.detail.query).toBe('[已脱敏]');
    expect(a.detail.content_preview).toBe('[已脱敏]');
    expect(a.detail.filters).toBe('[已脱敏]');
    expect(a.detail.hits).toBe(2);
    expect((sanitizeAuditForSession(mine, member) as typeof mine).detail.query).toBe('机密问题');
    expect((sanitizeAuditForSession(other, admin) as typeof other).detail.query).toBe('机密问题');
  });

  it('P1-7 项目租户：成员只看本租户；历史无租户只兼容 shared；user 池仍限 owner', () => {
    const project = (over: Record<string, unknown>) => ({ project_id: 'P1', kind: 'general', ...over });
    expect(projectVisibleToSession(project({ enterprise_id: 'e1', team_id: 't1' }), member)).toBe(true);
    expect(projectVisibleToSession(project({ enterprise_id: 'e2', team_id: 't2' }), member)).toBe(false);
    expect(projectVisibleToSession(project({}), member)).toBe(false);
    expect(projectVisibleToSession(project({ kind: 'shared' }), member)).toBe(true);
    expect(projectVisibleToSession(
      project({ kind: 'user', owner_user_id: 'member2', enterprise_id: 'e1', team_id: 't1' }), member,
    )).toBe(false);
    expect(projectVisibleToSession(project({}), admin)).toBe(true);
  });

  it('记忆：成员看同租户共享/内核行与本人行，不看他人私有行；管理员全量', () => {
    const row = (over: Record<string, unknown>) => ({ mem_id: 'm', enterprise_id: 'e1', team_id: 't1', content: 'x', ...over });
    expect(memoryVisibleToSession(row({}), member)).toBe(true);
    expect(memoryVisibleToSession(row({ user_id: 'member1' }), member)).toBe(true);
    expect(memoryVisibleToSession(row({ user_id: 'u1' }), member)).toBe(true);
    expect(memoryVisibleToSession(row({ user_id: 'member2' }), member)).toBe(false);
    expect(memoryVisibleToSession(row({ user_id: 'member2', enterprise_id: 'e2', team_id: 't2' }), member)).toBe(false);
    expect(memoryVisibleToSession(row({ user_id: 'member2' }), admin)).toBe(true);
  });

  describe('展示层专用尺 displayVisibleToSession（2027-01-01 全员可见）', () => {
    const row = (over: Record<string, unknown>) => ({
      enterprise_id: 'e1', team_id: 't1', user_id: 'u1', project_id: 'P1', ...over,
    });

    it('他人非私人行（反思/召回/反馈/项目数据）成员可见，管理员与成员同集合', () => {
      const rows = [
        row({ request_id: 'kernel-audit', action: 'reflect' }),
        row({ request_id: 'other-audit', user_id: 'member2', action: 'recall' }),
        row({ mem_id: 'mem-other', user_id: 'member2' }),
        row({ mem_id: 'mem-shared', user_id: 'system', project_id: 'P_SYSTEM' }),
      ];
      const shown = (session: SessionTenant) => rows.filter((r) => displayVisibleToSession(r, session));
      expect(shown(member)).toHaveLength(rows.length);
      expect(shown(admin)).toHaveLength(rows.length);
    });

    it('全员可见：缺租户/跨租户/他人私人池行对成员也放行（展示层不再过滤）', () => {
      expect(displayVisibleToSession(row({ kind: 'user', owner_user_id: 'u1' }), member)).toBe(true);
      expect(displayVisibleToSession(row({ visibility: 'private', owner_user_id: 'u1' }), member)).toBe(true);
      expect(displayVisibleToSession(row({ visibility: 'private' }), member)).toBe(true);
      expect(displayVisibleToSession(row({ visibility: 'project', owner_user_id: 'u1' }), member)).toBe(true);
      expect(displayVisibleToSession(row({ enterprise_id: 'e2', team_id: 't2' }), member)).toBe(true);
      expect(displayVisibleToSession(row({ team_id: undefined }), member)).toBe(true);
      expect(displayVisibleToSession(row({ enterprise_id: undefined, team_id: undefined, action: 'echo_action' }), member)).toBe(true);
    });

    it('匿名/空会话仍 fail-closed', () => {
      expect(displayVisibleToSession(row({}), { user_id: '' })).toBe(false);
      expect(displayVisibleToSession(null, member)).toBe(false);
    });

    it('展示读不再触发脱敏：sanitizeAuditForSession 原语义仍保留给非展示层', () => {
      const other = row({ user_id: 'u1', detail: { query: '机密问题' } });
      expect(sanitizeAuditForSession(other, member)).toMatchObject({ detail: { query: '[已脱敏]' } });
      // 展示层换尺后直接读原文，不再调用 sanitize
      expect(displayVisibleToSession(other, member)).toBe(true);
    });
  });

  it('stampAuditTenant：缺省补会话租户；已有值不覆盖', () => {
    expect(stampAuditTenant({ request_id: 'r' }, member)).toMatchObject({ enterprise_id: 'e1', team_id: 't1' });
    expect(stampAuditTenant({ request_id: 'r', enterprise_id: 'e9', team_id: 't9' }, member))
      .toMatchObject({ enterprise_id: 'e9', team_id: 't9' });
  });
});

describe('P2-8 mem_id 白名单', () => {
  it('常规 ID 放行；原型键/空白/超长/非字符串拒绝', () => {
    expect(isSafeMemId('mem_ok-1.a:b')).toBe(true);
    expect(isSafeMemId('__proto__')).toBe(false);
    expect(isSafeMemId('constructor')).toBe(false);
    expect(isSafeMemId('prototype')).toBe(false);
    expect(isSafeMemId(' mem_1')).toBe(false);
    expect(isSafeMemId('mem 1')).toBe(false);
    expect(isSafeMemId('a'.repeat(129))).toBe(false);
    expect(isSafeMemId(123)).toBe(false);
  });

  it('checkMemoryWriteOwnership：原型键 mem_id 一律拒绝（管理员也不放行）', () => {
    for (const id of ['__proto__', 'constructor', 'prototype']) {
      const v = checkMemoryWriteOwnership({
        incoming: mem({ mem_id: id }),
        existing: null,
        session: { ...SESSION, role: 'admin' },
      });
      expect(v.ok).toBe(false);
    }
  });

  it('非管理员跨租户/跨用户写入与覆盖均拒绝；本人同租户放行', () => {
    expect(checkMemoryWriteOwnership({ incoming: mem(), existing: null, session: SESSION }).ok).toBe(true);
    expect(checkMemoryWriteOwnership({ incoming: mem({ team_id: 't2' }), existing: null, session: SESSION }).ok).toBe(false);
    expect(checkMemoryWriteOwnership({ incoming: mem({ user_id: 'u2' }), existing: null, session: SESSION }).ok).toBe(false);
    expect(checkMemoryWriteOwnership({
      incoming: mem({ content: '覆盖' }),
      existing: mem({ user_id: 'u2', content: '别人的' }),
      session: SESSION,
    }).ok).toBe(false);
  });
});
