// 批次47 P0-3 验收：存储数据面四条读写通道必须凭登录会话。
// 用真实 InMemoryStorage（真实 StorageBackend 实现）跑真实调用链，而不是读源码断言。
// 批次48 A7 追加：putMemory 归属校验（跨租户/跨用户被拒，admin 不受限）。
import { describe, it, expect } from 'vitest';
import { createStorageReadWriteHandlers } from '../storageIpc.ts';
import { InMemoryStorage } from '../../core/memagent/storage.ts';
import type { Memory } from '../../core/memagent/types.ts';
import type { SessionTenant } from '../../shared/memoryOwnership.ts';

const MEMBER: SessionTenant = { enterprise_id: 'e1', team_id: 't1', user_id: 'u1', role: 'member' };
const ADMIN: SessionTenant = { enterprise_id: 'local', team_id: 'admin-team', user_id: 'admin', role: 'admin' };

const MEM: Memory = {
  mem_id: 'm1', project_id: 'P1', enterprise_id: 'e1', team_id: 't1', user_id: 'u1',
  category: 'fact', layer: 'L1', content: 'hello', decay_class: 'hot',
  pinned: false, locked: false, version: 1, created_at: 1,
};

/** 与 main.ts requireDataPlaneSession 同语义：缺会话立刻抛（调用方按 reject 处理） */
function gate() {
  return (sessionId: unknown, channel: string): void => {
    const sid = typeof sessionId === 'string' ? sessionId.trim() : '';
    if (!sid) throw new Error(`需要登录后操作（${channel}）`);
  };
}

function make(session: SessionTenant = MEMBER) {
  const storage = new InMemoryStorage();
  const h = createStorageReadWriteHandlers({
    storage,
    requireSession: gate(),
    getSessionContext: (sid) => (typeof sid === 'string' && sid.trim() ? session : null),
  });
  return { storage, h };
}

describe('存储读写通道会话闸门（P0-3）', () => {
  it('无会话：putMemory/getMemory/listMemories/queryAudit 全部拒绝，且拒绝时不落盘', async () => {
    const { storage, h } = make();

    await expect(h.putMemory(MEM)).rejects.toThrow('需要登录');
    await expect(h.getMemory('m1')).rejects.toThrow('需要登录');
    await expect(h.listMemories({})).rejects.toThrow('需要登录');
    await expect(h.queryAudit({})).rejects.toThrow('需要登录');

    // 关键：被拒的 put 不能产生任何写入（不是"先写后校验"）
    expect(await storage.getMemory('m1')).toBeNull();
  });

  it('有效会话：真实读写链路可用（put → get → list）', async () => {
    const { h } = make();

    await h.putMemory(MEM, 's_ok');
    const got = await h.getMemory('m1', 's_ok');
    expect(got?.mem_id).toBe('m1');
    expect(got?.content).toBe('hello');
    const list = await h.listMemories({}, 's_ok');
    expect(list.map((m) => m.mem_id)).toEqual(['m1']);
    expect(await h.queryAudit({}, 's_ok')).toEqual([]);
  });

  it('展示层全员可见：member 的 list/query 含他人与跨租户行；单条 get 仍走归属尺', async () => {
    const { storage, h } = make(MEMBER);
    await storage.putMemory({ ...MEM, mem_id: 'own', user_id: 'u1' });
    await storage.putMemory({ ...MEM, mem_id: 'shared', user_id: undefined });
    await storage.putMemory({ ...MEM, mem_id: 'other_user', user_id: 'u2' });
    await storage.putMemory({ ...MEM, mem_id: 'foreign', enterprise_id: 'e2', team_id: 't2', user_id: 'u1' });
    await storage.putMemory({ ...MEM, mem_id: 'sys', project_id: 'P_SYSTEM', user_id: 'system' });

    // 展示层 list 全员可见：同租户他人行与跨租户 foreign 均可见
    const list = await h.listMemories({}, 's_ok');
    expect(list.map((m) => m.mem_id).sort()).toEqual(['foreign', 'other_user', 'own', 'shared', 'sys']);
    await expect(h.getMemory('foreign', 's_ok')).rejects.toThrow('禁止读取');
    // 单条 get 是数据面（规格 §3.2 未列），仍保留 memoryVisibleToSession 归属尺
    await expect(h.getMemory('other_user', 's_ok')).rejects.toThrow('禁止读取');

    await storage.appendAudit({ request_id: 'r_own', action: 'memory_op', user_id: 'u1', enterprise_id: 'e1', team_id: 't1', ts: 1, detail: {} });
    await storage.appendAudit({ request_id: 'r_other', action: 'memory_op', user_id: 'u2', enterprise_id: 'e1', team_id: 't1', ts: 2, detail: {} });
    // 本机共享动作（无 user_id）对成员可见：否则采集/召回审计会被整批漏掉（本页空数据根因）。
    await storage.appendAudit({ request_id: 'r_system', action: 'memory_op', ts: 3, enterprise_id: 'e1', team_id: 't1', detail: {} });
    await storage.appendAudit({ request_id: 'r_team', action: 'write', enterprise_id: 'e1', team_id: 't1', ts: 4, detail: {} });
    await storage.appendAudit({ request_id: 'r_foreign', action: 'write', enterprise_id: 'e2', team_id: 't2', ts: 5, detail: {} });
    // P1-3：无租户字段的历史行归属未知，成员不可见，管理员仍可见。
    await storage.appendAudit({ request_id: 'r_legacy', action: 'write', ts: 6, detail: {} });
    // 展示层 queryAudit 全员可见：含他人 r_other / 跨租户 r_foreign / 无租户历史行 r_legacy，且不脱敏
    expect((await h.queryAudit({}, 's_ok')).map((a) => a.request_id))
      .toEqual(['r_own', 'r_other', 'r_system', 'r_team', 'r_foreign', 'r_legacy']);

    const admin = createStorageReadWriteHandlers({
      storage,
      requireSession: gate(),
      getSessionContext: (sid) => (typeof sid === 'string' && sid.trim() ? ADMIN : null),
    });
    expect((await admin.listMemories({}, 's_admin')).map((m) => m.mem_id).sort())
      .toEqual(['foreign', 'other_user', 'own', 'shared', 'sys']);
    expect((await admin.queryAudit({}, 's_admin')).map((a) => a.request_id))
      .toEqual(['r_own', 'r_other', 'r_system', 'r_team', 'r_foreign', 'r_legacy']);
  });
});

describe('putMemory 归属校验（A7）', () => {
  it('member 跨租户新建 / 覆盖他人记忆 / 覆盖他租户墓碑 全部拒绝，原文不变', async () => {
    const { storage, h } = make(MEMBER);

    // 1) 新建到别的租户
    await expect(h.putMemory({ ...MEM, mem_id: 'm_foreign', enterprise_id: 'e2', team_id: 't2' }, 's_ok'))
      .rejects.toThrow('禁止跨租户写入');
    expect(await storage.getMemory('m_foreign')).toBeNull();

    // 2) 同租户内覆盖他人行
    await storage.putMemory({ ...MEM, mem_id: 'm_other', user_id: 'u2' });
    await expect(h.putMemory({ ...MEM, mem_id: 'm_other', content: '被篡改' }, 's_ok'))
      .rejects.toThrow('禁止覆盖他人记忆');
    expect((await storage.getMemory('m_other'))?.content).toBe('hello');

    // 3) 覆盖他租户已有行（写入行伪装成本会话租户）
    await storage.putMemory({ ...MEM, mem_id: 'm_x', enterprise_id: 'e2', team_id: 't2', user_id: 'u2' });
    await expect(h.putMemory({ ...MEM, mem_id: 'm_x', content: '被篡改' }, 's_ok'))
      .rejects.toThrow('禁止跨租户覆盖');

    // 4) 覆盖他租户的删除墓碑
    await storage.putMemory({ ...MEM, mem_id: 'm_tomb', deleted: true, enterprise_id: 'e2', team_id: 't2', user_id: 'u2' });
    await expect(h.putMemory({ ...MEM, mem_id: 'm_tomb' }, 's_ok'))
      .rejects.toThrow('禁止跨租户覆盖');

    // 5) 自己的行仍可写
    await expect(h.putMemory(MEM, 's_ok')).resolves.toBeUndefined();
  });

  it('缺租户字段的记录被拒（宁可诚实失败，不写无归属行）', async () => {
    const { storage, h } = make(MEMBER);
    const noTenant = { ...MEM, mem_id: 'm_bare', enterprise_id: undefined, team_id: undefined } as unknown as Memory;
    await expect(h.putMemory(noTenant, 's_ok')).rejects.toThrow('禁止跨租户写入');
    expect(await storage.getMemory('m_bare')).toBeNull();
  });

  it('admin 不受归属限制（跨租户维护能力保留）', async () => {
    const { storage, h } = make(ADMIN);
    await h.putMemory({ ...MEM, mem_id: 'm_admin_put', enterprise_id: 'e2', team_id: 't2', user_id: 'u2' }, 's_admin');
    expect((await storage.getMemory('m_admin_put'))?.enterprise_id).toBe('e2');
  });

  it('P0-2：member 不能写 P_SYSTEM/system 行，admin 可以', async () => {
    const { storage, h } = make(MEMBER);
    await expect(h.putMemory({ ...MEM, mem_id: 'm_sys', project_id: 'P_SYSTEM', user_id: 'system' }, 's_ok'))
      .rejects.toThrow('系统保留行');
    expect(await storage.getMemory('m_sys')).toBeNull();

    const admin = make(ADMIN);
    await expect(admin.h.putMemory({ ...MEM, mem_id: 'm_sys_admin', project_id: 'P_SYSTEM', user_id: 'system' }, 's_admin'))
      .resolves.toBeUndefined();
  });

  it('批次81：列表投影/聚合三通道同样要会话，且投影口径与全量可对齐', async () => {
    const { storage, h } = make(MEMBER);

    // 无会话一律拒绝（投影不是「免鉴权的旁路」）
    await expect(h.queryAuditLite({})).rejects.toThrow('需要登录');
    await expect(h.auditDigest({})).rejects.toThrow('需要登录');
    await expect(h.listMemoriesLean({})).rejects.toThrow('需要登录');

    const tenant = { enterprise_id: 'e1', team_id: 't1', user_id: 'u1' };
    await storage.appendAudit({
      request_id: 'r_big', action: 'recall', ts: 500, ...tenant,
      detail: {
        hits: 2, ok: true, latency_ms: 37, mems: ['m1', 'm2'],
        query: 'q'.repeat(400),
        dedup_eval: { checked: 900 }, layer_decisions: [{ layer: 'L1' }],
        saved_tokens: 900, injected_tokens: 100,
      },
    });
    await storage.appendAudit({ request_id: 'r_w', action: 'write', ts: 600, ...tenant, detail: { ok: true } });
    // 他租户行：投影与聚合都必须看不见
    await storage.appendAudit({
      request_id: 'r_foreign', action: 'recall', ts: 700, enterprise_id: 'e2', team_id: 't2', user_id: 'u1',
      detail: { hits: 99, saved_tokens: 1_000_000, injected_tokens: 1 },
    });

    const full = await h.queryAudit({}, 's_ok');
    const lite = await h.queryAuditLite({}, 's_ok');
    // 行集合与顺序一致：投影只裁字段，不裁行、不改可见性
    expect(lite.map((a) => a.request_id)).toEqual(full.map((a) => a.request_id));
    // 全员可见：跨租户 r_foreign 也进投影
    expect(lite.map((a) => a.request_id).sort()).toEqual(['r_big', 'r_foreign', 'r_w']);

    const big = lite.find((a) => a.request_id === 'r_big')!;
    expect(big.detail.ok).toBe(true);
    expect(big.detail.latency_ms).toBe(37);
    expect(big.detail).not.toHaveProperty('dedup_eval');
    expect(big.detail).not.toHaveProperty('layer_decisions');
    // 超长 query 截断且带标注——不许静默改字
    expect(String(big.detail.query).endsWith('…（已截断）')).toBe(true);
    // 全量通道仍是原文（明细抽屉靠它重取）
    const fullBig = full.find((a) => a.request_id === 'r_big')!;
    expect(String(fullBig.detail.query)).toHaveLength(400);
    expect(fullBig.detail).toHaveProperty('dedup_eval');

    // 聚合：全员可见（含 r_foreign），口径与逐行手算一致
    const digest = await h.auditDigest({ since: 0, dayStart: 0, topN: 3 }, 's_ok');
    expect(digest.total).toBe(3);
    expect(digest.byAction).toEqual({ recall: 2, write: 1 });
    expect(digest.recall.count).toBe(2);
    expect(digest.recall.hitsSum).toBe(101);
    expect(digest.recall.savedTokens).toBe(1_000_900);
    expect(digest.recall.sampledCount).toBe(2);
    expect(digest.recallTop.map((t) => t.mem_id).sort()).toEqual(['m1', 'm2']);

    // 记忆精简投影：大字段不下发；批次85 展示层共享——同租户他人行也进列表
    await storage.putMemory({ ...MEM, mem_id: 'm_lean', content: 'c'.repeat(500), embedding: [0.1], content_l2: 'x' } as Memory);
    await storage.putMemory({ ...MEM, mem_id: 'm_other_user', user_id: 'u2' });
    const lean = await h.listMemoriesLean({}, undefined, 's_ok');
    expect(lean.map((m) => m.mem_id)).toEqual(['m_lean', 'm_other_user']);
    const row = lean[0] as unknown as Record<string, unknown>;
    expect(row).not.toHaveProperty('embedding');
    expect(row).not.toHaveProperty('content_l2');
    expect(String(row.content).endsWith('…（已截断）')).toBe(true);

    // 冲突投影（2026-12-13）：正文全文保留（检测要算极性/Jaccard），仍丢向量与深层原文
    const conflictRows = await h.listMemoriesLean({}, 'conflict', 's_ok');
    const crow = conflictRows.find((m) => m.mem_id === 'm_lean') as unknown as Record<string, unknown>;
    expect(String(crow.content)).toHaveLength(500);
    expect(crow).not.toHaveProperty('embedding');
    expect(crow).not.toHaveProperty('content_l2');
  });

  it('P0-4：member 不能写他人私有项目；自己私有项目缺 user_id 时自动补 owner', async () => {
    const { storage, h } = make(MEMBER);
    await storage.createProject({
      project_id: 'P_other', kind: 'user', owner_user_id: 'u2', enterprise_id: 'e1', team_id: 't1', created_by: 'admin',
    });
    await expect(h.putMemory({ ...MEM, mem_id: 'm_priv_other', project_id: 'P_other', user_id: undefined }, 's_ok'))
      .rejects.toThrow('他人私有项目');
    expect(await storage.getMemory('m_priv_other')).toBeNull();

    await storage.createProject({
      project_id: 'P_mine', kind: 'user', owner_user_id: 'u1', enterprise_id: 'e1', team_id: 't1', created_by: 'admin',
    });
    await h.putMemory({ ...MEM, mem_id: 'm_priv_mine', project_id: 'P_mine', user_id: undefined }, 's_ok');
    expect((await storage.getMemory('m_priv_mine'))?.user_id).toBe('u1');
  });

  // 2026-12-12：首页整页聚合——主进程一次读全量，但只把会话可见行算进数字
  it('homeDigest：只统计会话可见的记忆与审计，无会话一律拒绝', async () => {
    const { storage, h } = make(MEMBER);
    await storage.putMemory({ ...MEM, mem_id: 'own', user_id: 'u1' });
    await storage.putMemory({ ...MEM, mem_id: 'foreign', enterprise_id: 'e2', team_id: 't2', user_id: 'u9' });
    await storage.appendAudit({ request_id: 'r_own', action: 'write', user_id: 'u1', enterprise_id: 'e1', team_id: 't1', ts: Date.now(), detail: {} });
    await storage.appendAudit({ request_id: 'r_foreign', action: 'write', user_id: 'u9', enterprise_id: 'e2', team_id: 't2', ts: Date.now(), detail: {} });

    await expect(h.homeDigest({}, undefined)).rejects.toThrow('需要登录');
    const d = await h.homeDigest({ now: Date.now() }, 's_ok');
    // 2027-01-01 展示层全员可见：他租户记忆与审计也计入
    expect(d.facts.memories).toBe(2);
    expect(d.facts.audits).toBe(2);
    expect(d.raw.gains.find((g) => g.title === '累计记忆')?.big).toBe('2');
    expect(d.raw.gains.find((g) => g.title === '累计动作')?.big).toBe('2');
    expect(d.graph.nodes.map((n) => n.memId).sort()).toEqual(['foreign', 'own']);
    expect(d.strata.find((s) => s.layer === 'L1')?.count).toBe(2);
    expect(d.pendingSync).toBe(0);
    expect(d.lastReconcileAt).toBe(0);
  });
});
