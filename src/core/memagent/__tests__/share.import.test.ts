// 迁移包回归锁（2026-12-07）。
// 变异锚点：去掉 checksums 校验 → 篡改用例红灯；去掉 dry_run 分支 → 零写入用例红灯。
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Memory, StorageBackend } from '../types.ts';
import { defaultShareConfig } from '../share/config.ts';
import { applyImport, planImport, verifyBundle } from '../share/import.ts';
import { sha256 } from '../share/store.ts';
import type { ShareDeps } from '../share/index.ts';

let dir = '';
let bundle = '';
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'share-import-'));
  bundle = join(dir, 'bundle');
  mkdirSync(join(bundle, 'records'), { recursive: true });
});
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

function writeBundle(lines: string[]): void {
  const manifest = { schema: 'memagent.share.bundle.v1', rev: 1, created_at: 1, source: 'test', counts: { records: lines.length, files: 2 } };
  writeFileSync(join(bundle, 'manifest.json'), JSON.stringify(manifest), 'utf8');
  writeFileSync(join(bundle, 'records', 'records.jsonl'), `${lines.join('\n')}\n`, 'utf8');
  const checksums = ['manifest.json', 'records/records.jsonl']
    .map((rel) => `${sha256(readFileSync(join(bundle, rel)))}  ${rel}`)
    .join('\n');
  writeFileSync(join(bundle, 'checksums.sha256'), `${checksums}\n`, 'utf8');
}

const line = (over: Record<string, unknown>): string => JSON.stringify({ content: '默认', project_id: 'P1', category: 'fact', ...over });

function deps(memories: Memory[] = []): { d: ShareDeps; writes: string[] } {
  const writes: string[] = [];
  const storage = {
    listMemories: async () => memories,
    listProjects: async () => [],
    appendAudit: async () => undefined,
  } as unknown as StorageBackend;
  return {
    writes,
    d: {
      root: dir,
      storage,
      config: { ...defaultShareConfig(), import: { enabled: true, require_checksums: true } },
      write: async (input) => { writes.push(input.content); memories.push({ ...({} as Memory), content: input.content, mem_id: `new_${writes.length}` }); return { mem_id: `new_${writes.length}` }; },
    },
  };
}

describe('import', () => {
  it('预演零写入，private / L0 / 密钥 / 未确认全部剔除', async () => {
    writeBundle([
      line({ content: '可迁移结论' }),
      line({ content: '私密', sensitivity: 'private' }),
      line({ content: 'L0', has_l0: true }),
      line({ content: 'api key sk-abcdefghijklmnop' }),
      line({ content: '未确认', confirmed: false }),
    ]);
    const { d, writes } = deps();
    const plan = await planImport(bundle, d);
    expect(plan.ok).toBe(true);
    expect(plan.accepted).toHaveLength(1);
    expect(plan.excluded).toMatchObject({ sensitivity_private: 2, l0: 1, unconfirmed: 1 });
    const r = await applyImport(bundle, d, { dryRun: true });
    expect(r.ok).toBe(true);
    expect(r.accepted).toBe(1);
    expect(writes).toHaveLength(0);
  });

  it('checksum 改一字节 → 拒绝且零写入', async () => {
    writeBundle([line({ content: '好' })]);
    writeFileSync(join(bundle, 'records', 'records.jsonl'), `${line({ content: '被篡改' })}\n`, 'utf8');
    const { d, writes } = deps();
    const v = verifyBundle(bundle, true);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.code).toBe('E_SHARE_CHECKSUM_MISMATCH');
    const r = await applyImport(bundle, d, { dryRun: false });
    expect(r.ok).toBe(false);
    expect(writes).toHaveLength(0);
  });

  it('同 bundle 导入两次：第二次 deduped，条目数不变', async () => {
    writeBundle([line({ content: '幂等结论' })]);
    const { d, writes } = deps();
    const first = await applyImport(bundle, d, { dryRun: false });
    expect(first.ok).toBe(true);
    expect(writes).toHaveLength(1);
    const second = await applyImport(bundle, d, { dryRun: false });
    expect(second.ok).toBe(true);
    expect(second.accepted).toBe(0);
    expect(second.deduped).toBe(1);
    expect(writes).toHaveLength(1);
  });

  it('同 mem_id 不同内容：无 resolve 拒写，keep_local 跳过', async () => {
    writeBundle([line({ mem_id: 'dup', content: '远端版本' })]);
    const local = { mem_id: 'dup', content: '本地版本', project_id: 'P1', category: 'fact' } as unknown as Memory;
    const { d, writes } = deps([local]);
    const plan = await planImport(bundle, d);
    expect(plan.conflicts).toBe(1);
    expect(plan.accepted).toHaveLength(0);
    const blocked = await applyImport(bundle, d, { dryRun: false });
    expect(blocked.ok).toBe(false);
    expect(blocked.error?.code).toBe('E_SHARE_CONFLICT');
    expect(writes).toHaveLength(0);
    const keep = await applyImport(bundle, d, { dryRun: false, resolve: 'keep_local' });
    expect(keep.ok).toBe(true);
    expect(keep.accepted).toBe(0);
    expect(writes).toHaveLength(0);
  });

  it('导入未启用 → 明确拒绝', async () => {
    writeBundle([line({ content: 'x' })]);
    const { d } = deps();
    const r = await applyImport(bundle, { ...d, config: { ...defaultShareConfig(), import: { enabled: false, require_checksums: true } } }, { dryRun: false });
    expect(r.ok).toBe(false);
    expect(r.error?.code).toBe('E_SHARE_IMPORT_DISABLED');
  });

  it('RISK-09：checksums 里的 ../ 越界路径被拒绝（不读包外文件）', () => {
    writeBundle([line({ content: 'x' })]);
    writeFileSync(join(dir, 'outside.txt'), 'secret', 'utf8');
    const rel = '../outside.txt';
    writeFileSync(join(bundle, 'checksums.sha256'), `${sha256(readFileSync(join(dir, 'outside.txt')))}  ${rel}\n`, 'utf8');
    const v = verifyBundle(bundle, true);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.code).toBe('E_SHARE_CHECKSUM_MISMATCH');
  });
});
