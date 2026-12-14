// @vitest-environment node
// P6 宿主接线回归锁：plan 只在主进程内存、confirm 才落任务、apply 真写文件并回读校验、
// undo 恢复原文、标记块畸形登记冲突（不静默择一）、白名单由 policy.egress 显式开启。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { knowledgeInvoke, type KnowledgeIpcDeps } from '../knowledgeIpc.ts';
import { resetSyncPlanCache } from '../knowledgeSyncIpc.ts';
import { KbStore } from '../../core/memagent/knowledge/store.ts';
import { knowledgePath } from '../../core/memagent/knowledge/paths.ts';
import { InMemoryStorage } from '../../core/memagent/storage.ts';
import type { StorageBackend } from '../../core/memagent/types.ts';

const NOTE = [
  '---',
  'type: decision',
  'project: P1',
  '---',
  '# 索引方案',
  '## 结论',
  '因此我们应当采用本地只读扫描，绝不写入 vault 内任何文件。',
].join('\n');

let dataRoot = '';
let vault = '';
let clock = 1_800_000_000_000;

function deps(): KnowledgeIpcDeps {
  return {
    dataRoot,
    storage: new InMemoryStorage() as unknown as StorageBackend,
    requireSession: vi.fn(),
    pickDirectory: async () => vault,
    channel: 'kb:invoke',
    now: () => clock,
  };
}

async function seedVault(): Promise<{ sourceId: string; docId: string; file: string }> {
  mkdirSync(join(vault, '.obsidian'), { recursive: true });
  writeFileSync(join(vault, '方案.md'), NOTE, 'utf8');
  const created = await knowledgeInvoke('sourceCreate', { root: vault }, deps());
  expect(created.ok).toBe(true);
  const sourceId = (created.data as { source: { source_id: string } }).source.source_id;
  const scanned = await knowledgeInvoke('scan', { sourceId }, deps());
  expect(scanned.ok).toBe(true);
  const doc = [...new KbStore(dataRoot).loadCatalog().values()].find((d) => d.path === '方案.md');
  expect(doc).toBeTruthy();
  return { sourceId, docId: doc!.doc_id, file: join(vault, '方案.md') };
}

beforeEach(() => {
  dataRoot = mkdtempSync(join(tmpdir(), 'kbsync-data-'));
  vault = mkdtempSync(join(tmpdir(), 'kbsync-vault-'));
  clock = 1_800_000_000_000;
  resetSyncPlanCache();
});

afterEach(() => {
  rmSync(dataRoot, { recursive: true, force: true });
  rmSync(vault, { recursive: true, force: true });
});

describe('P6 写回接线', () => {
  it('syncStatus 只读：不建 sync.json、不过会话闸门', async () => {
    const d = deps();
    const r = await knowledgeInvoke('syncStatus', {}, d);
    expect(r.ok).toBe(true);
    const data = r.data as { writebackTotal: number; jobs: unknown[]; openCount: number };
    expect(data.writebackTotal).toBe(0);
    expect(data.jobs).toEqual([]);
    expect(data.openCount).toBe(0);
    expect(d.requireSession).not.toHaveBeenCalled();
    expect(existsSync(knowledgePath(dataRoot, 'sync.json'))).toBe(false);
  });

  it('未开写回白名单：plan 照出但 gate 拒绝，confirm 不落任务', async () => {
    const { docId } = await seedVault();
    const planned = await knowledgeInvoke('syncPlan', { docId, blockText: '- 结论 A' }, deps());
    expect(planned.ok).toBe(true);
    const plan = planned.data as { planId: string; whitelisted: boolean; gate: { allow: boolean; reason?: string }; changed: boolean };
    expect(plan.whitelisted).toBe(false);
    expect(plan.gate.allow).toBe(false);
    expect(plan.gate.reason).toBe('E_NOT_WHITELISTED');

    const confirmed = await knowledgeInvoke('syncConfirm', { planId: plan.planId }, deps());
    expect(confirmed.ok).toBe(false);
    expect(confirmed.code).toBe('E_NOT_WHITELISTED');
  });

  it('显式开 egress 后可 plan→confirm→apply：文件真写入标记块、回读校验 ok、计数 +1', async () => {
    const { sourceId, docId, file } = await seedVault();
    const policy = await knowledgeInvoke('sourcePolicy', { sourceId, patch: { egress: 'confirm' } }, deps());
    expect(policy.ok).toBe(true);

    const planned = await knowledgeInvoke('syncPlan', { docId, blockText: '- **decision** 结论 A' }, deps());
    expect(planned.ok).toBe(true);
    const plan = planned.data as { planId: string; whitelisted: boolean; changed: boolean; requireHuman: boolean };
    expect(plan.whitelisted).toBe(true);
    expect(plan.changed).toBe(true);
    expect(plan.requireHuman).toBe(true); // 前 10 次

    const confirmed = await knowledgeInvoke('syncConfirm', { planId: plan.planId }, deps());
    expect(confirmed.ok).toBe(true);
    const jobId = (confirmed.data as { job: { job_id: string } }).job.job_id;

    // 节流窗口 10s：推进时钟才算「下一次」
    clock += 11_000;
    const applied = await knowledgeInvoke('syncApply', { jobId, planId: plan.planId }, deps());
    expect(applied.ok).toBe(true);
    expect((applied.data as { verify: string }).verify).toBe('ok');

    const text = readFileSync(file, 'utf8');
    expect(text).toContain('<!-- memagent:begin -->');
    expect(text).toContain('- **decision** 结论 A');
    // 原文正文与 frontmatter 都还在（写回不是替换整篇）
    expect(text).toContain('# 索引方案');
    expect(text.startsWith('---')).toBe(true);

    const status = await knowledgeInvoke('syncStatus', {}, deps());
    const data = status.data as { writebackTotal: number; jobs: Array<{ job_id: string; status: string }> };
    expect(data.writebackTotal).toBe(1);
    expect(data.jobs.find((j) => j.job_id === jobId)?.status).toBe('applied');
  });

  it('undo 从快照恢复原文，写回计数回退', async () => {
    const { sourceId, docId, file } = await seedVault();
    await knowledgeInvoke('sourcePolicy', { sourceId, patch: { egress: 'confirm' } }, deps());
    const planned = await knowledgeInvoke('syncPlan', { docId, blockText: '- X' }, deps());
    const planId = (planned.data as { planId: string }).planId;
    const confirmed = await knowledgeInvoke('syncConfirm', { planId }, deps());
    const jobId = (confirmed.data as { job: { job_id: string } }).job.job_id;
    clock += 11_000;
    const applied = await knowledgeInvoke('syncApply', { jobId, planId }, deps());
    expect(applied.ok).toBe(true);

    const undone = await knowledgeInvoke('syncUndo', { jobId }, deps());
    expect(undone.ok).toBe(true);
    expect((undone.data as { restored: boolean }).restored).toBe(true);
    expect(readFileSync(file, 'utf8')).toBe(NOTE);
    const status = await knowledgeInvoke('syncStatus', {}, deps());
    expect((status.data as { writebackTotal: number }).writebackTotal).toBe(0);
  });

  it('apply 前目标被别人改过：E_TARGET_CHANGED，绝不覆盖', async () => {
    const { sourceId, docId, file } = await seedVault();
    await knowledgeInvoke('sourcePolicy', { sourceId, patch: { egress: 'confirm' } }, deps());
    const planned = await knowledgeInvoke('syncPlan', { docId, blockText: '- Y' }, deps());
    const planId = (planned.data as { planId: string }).planId;
    const confirmed = await knowledgeInvoke('syncConfirm', { planId }, deps());
    const jobId = (confirmed.data as { job: { job_id: string } }).job.job_id;

    writeFileSync(file, `${NOTE}\n别人刚加的一段。\n`, 'utf8');
    clock += 11_000;
    const applied = await knowledgeInvoke('syncApply', { jobId, planId }, deps());
    expect(applied.ok).toBe(false);
    expect(applied.code).toBe('E_TARGET_CHANGED');
    expect(readFileSync(file, 'utf8')).toContain('别人刚加的一段。');
    expect(readFileSync(file, 'utf8')).not.toContain('memagent:begin');
  });

  it('计划失效（重启/缓存清空）后 confirm 明确拒绝，不猜文本', async () => {
    const { sourceId, docId } = await seedVault();
    await knowledgeInvoke('sourcePolicy', { sourceId, patch: { egress: 'confirm' } }, deps());
    const planned = await knowledgeInvoke('syncPlan', { docId, blockText: '- Z' }, deps());
    const planId = (planned.data as { planId: string }).planId;
    resetSyncPlanCache();
    const confirmed = await knowledgeInvoke('syncConfirm', { planId }, deps());
    expect(confirmed.ok).toBe(false);
    expect(confirmed.code).toBe('E_PLAN_NOT_FOUND');
  });

  it('标记块不配对：登记冲突 + 暂停该文档，不写文件', async () => {
    const { sourceId, docId, file } = await seedVault();
    await knowledgeInvoke('sourcePolicy', { sourceId, patch: { egress: 'confirm' } }, deps());
    const broken = `${NOTE}\n<!-- memagent:begin -->\n残留\n`; // 只有 begin
    writeFileSync(file, broken, 'utf8');

    const planned = await knowledgeInvoke('syncPlan', { docId, blockText: '- W' }, deps());
    expect(planned.ok).toBe(false);
    expect(planned.code).toBe('E_CONFLICT_OPENED');
    const conflictId = (planned.data as { conflictId: string }).conflictId;
    expect(readFileSync(file, 'utf8')).toBe(broken);

    const status = await knowledgeInvoke('syncStatus', {}, deps());
    const data = status.data as {
      openCount: number;
      suspended: Array<{ doc_id: string; reason: string }>;
      conflicts: Array<{ conflict_id: string; status: string; sidecar: string | null }>;
    };
    expect(data.openCount).toBe(1);
    expect(data.suspended[0]?.doc_id).toBe(docId);
    expect(data.suspended[0]?.reason).toContain(conflictId);
    // 旁车落在 vault 下：三份原文可人工对比
    const rec = data.conflicts.find((c) => c.conflict_id === conflictId);
    expect(rec?.sidecar).toContain('.memagent-conflicts');
    expect(existsSync(join(rec!.sidecar!, 'external.md'))).toBe(true);

    const resolved = await knowledgeInvoke('conflictResolve', { conflictId, decision: 'resolved_external' }, deps());
    expect(resolved.ok).toBe(true);
    expect((resolved.data as { resumed: boolean }).resumed).toBe(true);
    const after = await knowledgeInvoke('syncStatus', {}, deps());
    expect((after.data as { suspended: unknown[] }).suspended).toEqual([]);
  });

  it('没有已写条目又不给 blockText：明确拒绝，不编造正文', async () => {
    const { sourceId, docId } = await seedVault();
    await knowledgeInvoke('sourcePolicy', { sourceId, patch: { egress: 'confirm' } }, deps());
    const planned = await knowledgeInvoke('syncPlan', { docId }, deps());
    expect(planned.ok).toBe(false);
    expect(planned.code).toBe('no_items');
  });

  it('写操作过会话闸门；不存在的文档明确报错', async () => {
    const d = deps();
    await knowledgeInvoke('syncPlan', { docId: 'obsidian:缺失' }, d);
    expect(d.requireSession).toHaveBeenCalled();
    const missing = await knowledgeInvoke('syncPlan', { docId: 'obsidian:缺失' }, deps());
    expect(missing.ok).toBe(false);
    expect(missing.code).toBe('doc_not_found');
  });
});
