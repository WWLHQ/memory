// @vitest-environment node
// 出站主编排回归锁（KB-MOUNT v1 §5.3–5.6，验收 C3/C4/C5/C6）。
// 变异锚点：
// 1) preview 里调用 readNote → 「mtime 不变」红灯；
// 2) consumeToken 去掉过期校验 → 「过期 token 拒绝」红灯；
// 3) undo 不写回原文 → 「恢复原文」红灯。
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { AuditRecord, StorageBackend } from '../../types.ts';
import {
  defaultEgressConfig, defaultTargetConfig, type EgressCandidate, type EgressConfig,
} from '../egressPolicy.ts';
import { previewEgress, confirmEgress, applyEgress, undoEgress, type EgressOptions } from '../egress.ts';
import { getJob } from '../egressJob.ts';

let dataRoot = '';
let now = 0;
let seq = 0;
let audits: AuditRecord[] = [];
let notes: Record<string, string> = {};
let mtimes: Record<string, number> = {};

const storage = {
  appendAudit: async (a: AuditRecord) => { audits.push(a); },
} as unknown as Pick<StorageBackend, 'appendAudit'>;

function enabledCfg(mode: 'preview' | 'confirm' = 'confirm'): EgressConfig {
  const cfg = defaultEgressConfig();
  cfg.targets.obsidian = { ...defaultTargetConfig(), enabled: true, mode };
  return cfg;
}

function opts(over: Partial<EgressOptions> = {}): EgressOptions {
  return {
    dataRoot,
    target: 'obsidian',
    config: enabledCfg(),
    storage,
    pathOf: (id) => `notes/${id}.md`,
    readNote: (p) => notes[p] ?? '',
    writeNote: (p, t) => { notes[p] = t; },
    now,
    newId: () => `id${(seq += 1)}`,
    skipAudit: false,
    ...over,
  };
}

const GOOD: EgressCandidate[] = [
  { id: 'm1', text: '应当采用本地只读扫描，旁表可重建。', sensitivity: 'team', category: 'decision', origin: 'kb:v1' },
  { id: 'm2', text: '删除源文件不删记忆条目，只标 stale 并降权。', sensitivity: 'team', category: 'pitfall', origin: 'kb:v1' },
];

beforeEach(() => {
  dataRoot = mkdtempSync(join(tmpdir(), 'kb-egress-'));
  now = 1_800_000_000_000;
  seq = 0;
  audits = [];
  notes = { 'notes/m1.md': '# 原文档\n\n正文第一行。\n', 'notes/m2.md': '# 第二篇\n\n原有内容。\n' };
  mtimes = {};
  for (const p of Object.keys(notes)) mtimes[p] = 1; // 固定哨兵，writeNote 不改 mtime
});

afterEach(() => rmSync(dataRoot, { recursive: true, force: true }));

describe('C1 默认 deny', () => {
  it('未开启目标：preview 直接拒绝，不产计划', async () => {
    const r = await previewEgress(opts({ config: defaultEgressConfig() }), GOOD);
    expect(r.ok).toBe(false);
    expect(r.plan).toBeNull();
  });
});

describe('C3 preview 只读', () => {
  it('preview 不写目标文件（read/write 都未被调用）、不产生 diff 之外的副作用', async () => {
    let readCalls = 0;
    let writeCalls = 0;
    const o = opts({
      readNote: (p) => { readCalls += 1; return notes[p] ?? ''; },
      writeNote: () => { writeCalls += 1; },
    });
    const r = await previewEgress(o, GOOD);
    expect(r.ok).toBe(true);
    expect(r.plan!.diffs.length).toBe(2);
    expect(readCalls).toBe(0);
    expect(writeCalls).toBe(0);
    expect(notes['notes/m1.md']).toBe('# 原文档\n\n正文第一行。\n');
  });

  it('预览块含 origin 与 job_id，estimated_bytes 为各块字节和', async () => {
    const r = await previewEgress(opts(), GOOD);
    const d = r.plan!.diffs[0]!;
    expect(d.block).toContain('<!-- memagent:begin -->');
    expect(d.block).toContain('kb:v1');
    expect(d.block).toContain('job_id=');
    expect(r.plan!.estimated_bytes).toBe(r.plan!.diffs.reduce((s, x) => s + x.bytes, 0));
  });
});

describe('C4 确认令牌', () => {
  it('preview → confirm 发 token；无 token / 错 token apply 一律拒绝', async () => {
    const p = await previewEgress(opts(), GOOD);
    expect(p.ok).toBe(true);
    const planId = p.plan!.plan_id;
    const c = await confirmEgress(opts(), planId);
    expect(c.ok).toBe(true);
    expect(c.token).toContain('egress_tok_');

    const noTok = await applyEgress(opts(), { planId, token: '', diffs: p.plan!.diffs });
    expect(noTok.ok).toBe(false);
    const badTok = await applyEgress(opts(), { planId, token: 'wrong', diffs: p.plan!.diffs });
    expect(badTok.ok).toBe(false);
    expect(notes['notes/m1.md']).toBe('# 原文档\n\n正文第一行。\n');
  });

  it('token 一次性：用后第二次被拒', async () => {
    const p = await previewEgress(opts(), GOOD);
    const c = await confirmEgress(opts(), p.plan!.plan_id);
    const first = await applyEgress(opts(), { planId: p.plan!.plan_id, token: c.token!, diffs: p.plan!.diffs });
    expect(first.ok).toBe(true);
    const second = await applyEgress(opts(), { planId: p.plan!.plan_id, token: c.token!, diffs: p.plan!.diffs });
    expect(second.ok).toBe(false);
  });

  it('token 过期（now 超过 ttl）被拒', async () => {
    const p = await previewEgress(opts(), GOOD);
    const c = await confirmEgress(opts(), p.plan!.plan_id);
    const later = opts({ now: now + 601_000 });
    const r = await applyEgress(later, { planId: p.plan!.plan_id, token: c.token!, diffs: p.plan!.diffs });
    expect(r.ok).toBe(false);
  });

  it('preview 模式（非 confirm）不发 token', async () => {
    const p = await previewEgress(opts({ config: enabledCfg('preview') }), GOOD);
    const c = await confirmEgress(opts({ config: enabledCfg('preview') }), p.plan!.plan_id);
    expect(c.ok).toBe(false);
  });
});

describe('C5 apply + undo', () => {
  it('apply 写标记块（不整篇覆盖），undo 恢复原文', async () => {
    const original = notes['notes/m1.md']!;
    const p = await previewEgress(opts(), GOOD);
    const c = await confirmEgress(opts(), p.plan!.plan_id);
    const applied = await applyEgress(opts(), { planId: p.plan!.plan_id, token: c.token!, diffs: p.plan!.diffs });
    expect(applied.ok).toBe(true);
    expect(applied.results.every((r) => r.ok)).toBe(true);
    expect(notes['notes/m1.md']).toContain('# 原文档'); // 原文保留
    expect(notes['notes/m1.md']).toContain('<!-- memagent:begin -->'); // 标记块追加

    const undone = await undoEgress(opts(), applied.jobId!, ['m1', 'm2']);
    expect(undone.ok).toBe(true);
    expect(notes['notes/m1.md']).toBe(original);
    expect(notes['notes/m2.md']).toBe('# 第二篇\n\n原有内容。\n');
    expect(getJob(dataRoot, applied.jobId!)!.status).toBe('rolled_back');
  });

  it('快照最多 5 版：第 6 次 apply 淘汰最旧', async () => {
    for (let i = 1; i <= 6; i += 1) {
      notes['notes/m1.md'] = `# 版本${i}\n`;
      const p = await previewEgress(opts(), GOOD);
      const c = await confirmEgress(opts(), p.plan!.plan_id);
      await applyEgress(opts({ now: now + i * 1000 }), { planId: p.plan!.plan_id, token: c.token!, diffs: p.plan!.diffs.slice(0, 1) });
    }
    const { readdirSync } = await import('node:fs');
    const revDir = join(dataRoot, 'knowledge', 'revisions', 'm1');
    expect(readdirSync(revDir).filter((f) => f.endsWith('.txt')).length).toBe(5);
  });
});

describe('C6 审计链', () => {
  it('plan / apply / undo 三条动作都进 audit，且 detail 不含出站正文', async () => {
    const p = await previewEgress(opts(), GOOD);
    expect(p.auditId).not.toBeNull();
    const c = await confirmEgress(opts(), p.plan!.plan_id);
    const applied = await applyEgress(opts(), { planId: p.plan!.plan_id, token: c.token!, diffs: p.plan!.diffs });
    await undoEgress(opts(), applied.jobId!, ['m1', 'm2']);

    const actions = audits.map((a) => a.action);
    expect(actions).toContain('kb.egress.plan');
    expect(actions).toContain('kb.egress.apply');
    expect(actions).toContain('kb.egress.undo');
    const allDetail = JSON.stringify(audits.map((a) => a.detail));
    expect(allDetail).not.toContain('旁表可重建');
    expect(allDetail).not.toContain('本地只读扫描');
  });

  it('被拦条目写 blocked 审计（含 private）', async () => {
    const withPrivate: EgressCandidate[] = [...GOOD, { ...GOOD[0]!, id: 'm3', sensitivity: 'private' }];
    const r = await previewEgress(opts(), withPrivate);
    expect(r.ok).toBe(true);
    expect(r.blocked.some((b) => b.id === 'm3')).toBe(true);
    expect(audits.some((a) => a.action === 'kb.egress.blocked')).toBe(true);
  });
});

describe('能力矩阵边界（§5.5）', () => {
  it('飞书/Notion/IMA 只 preview：apply 被能力闸拒绝', async () => {
    const cfg = enabledCfg();
    cfg.targets.feishu = { ...defaultTargetConfig(), enabled: true, mode: 'confirm' };
    const o = opts({ target: 'feishu', config: cfg });
    const p = await previewEgress(o, GOOD);
    expect(p.ok).toBe(true);
    const a = await applyEgress(o, { planId: p.plan!.plan_id, token: 'any', diffs: p.plan!.diffs });
    expect(a.ok).toBe(false);
    expect(notes['notes/m1.md']).not.toContain('memagent:begin');
  });
});
