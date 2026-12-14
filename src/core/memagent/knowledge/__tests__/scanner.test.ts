// 扫描端到端回归锁（KB-MOUNT v1 §3.6/§3.7，验收 A3/A4/A5/A6/A8/A10）。
// 变异锚点：
// 1) 删除宽限改成 0 → 「首轮缺失只标 missing、不删条目」红灯；
// 2) private 分支改为继续分块 → 「private 0 chunk」红灯；
// 3) 快路径 rev 比较改成恒等 → 「未变更文件不重复入库」红灯。
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { scanSource } from '../scanner.ts';
import { ingestPending } from '../ingest.ts';
import { createObsidianSource } from '../sourceConfig.ts';
import { KbStore } from '../store.ts';
import { InMemoryStorage } from '../../storage.ts';
import type { KbSource } from '../types.ts';

let dataRoot = '';
let vault = '';
let source: KbSource;

/** 建一个最小的 vault（必须含 .obsidian 才能免二次确认） */
function makeVault(): string {
  const root = mkdtempSync(join(tmpdir(), 'kb-vault-'));
  mkdirSync(join(root, '.obsidian'), { recursive: true });
  return root;
}

/** 写一篇笔记 */
function writeNote(relPath: string, content: string): void {
  const abs = join(vault, ...relPath.split('/'));
  mkdirSync(join(abs, '..'), { recursive: true });
  writeFileSync(abs, content, 'utf8');
}

/** 快照 vault 全部文件的 (路径 → mtime+hash)，用于只读断言 */
function snapshotVault(): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (dir: string, rel: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const relPath = rel === '' ? entry.name : `${rel}/${entry.name}`;
      const abs = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(abs, relPath);
        continue;
      }
      const st = statSync(abs);
      const hash = createHash('sha256').update(readFileSync(abs)).digest('hex');
      out.set(relPath, `${st.mtimeMs}:${st.size}:${hash}`);
    }
  };
  walk(vault, '');
  return out;
}

const DECISION_NOTE = [
  '---',
  'type: decision',
  'project: P1',
  '---',
  '# 索引方案',
  '## 结论',
  '因此我们应当采用本地只读扫描，绝不写入 vault 内任何文件。',
  '## 原因',
  '因为旁表可重建，主表才是唯一账本。',
].join('\n');

beforeEach(async () => {
  dataRoot = mkdtempSync(join(tmpdir(), 'kb-data-'));
  vault = makeVault();
  const created = await createObsidianSource({ dataRoot, root: vault });
  if (!created.ok) throw new Error(`建源失败：${created.reason}`);
  source = created.source;
});

afterEach(() => {
  rmSync(dataRoot, { recursive: true, force: true });
  rmSync(vault, { recursive: true, force: true });
});

describe('A3 只读断言', () => {
  it('扫描前后 vault 内文件 mtime/内容完全一致（0 写入）', async () => {
    writeNote('项目/方案.md', DECISION_NOTE);
    writeNote('项目/手册.md', '# 手册\n## 安装\n必须先安装依赖再启动服务。');
    const before = snapshotVault();

    await scanSource({ dataRoot, source, newId: () => `id_${Math.random().toString(36).slice(2)}` });

    const after = snapshotVault();
    expect([...after.keys()].sort()).toEqual([...before.keys()].sort());
    for (const [path, sig] of before) {
      expect(after.get(path), `文件被改动：${path}`).toBe(sig);
    }
  });
});

describe('首扫与分类', () => {
  it('决策笔记产出条目，chunk 落旁表，条目带引文', async () => {
    writeNote('项目/方案.md', DECISION_NOTE);
    const { stats, pending } = await scanSource({
      dataRoot,
      source,
      newId: (() => {
        let n = 0;
        return () => `id_${(n += 1)}`;
      })(),
    });

    expect(stats.scanned).toBe(1);
    expect(stats.added).toBe(1);
    expect(stats.chunks).toBeGreaterThan(0);
    expect(pending.length).toBeGreaterThan(0);

    const store = new KbStore(dataRoot);
    const chunks = store.loadChunks();
    expect(chunks.length).toBeGreaterThan(0);
    expect(chunks.every((c) => c.vector_status === 'pending')).toBe(true);

    for (const { item } of pending) {
      expect(item.quote).not.toBe('');
      expect(item.gate_status).toBe('validated');
    }
  });

  it('手册只分块、不产条目', async () => {
    writeNote('手册/操作指南.md', '# 操作指南\n## 安装\n必须先安装依赖再启动服务，否则无法运行。');
    const { pending } = await scanSource({ dataRoot, source, newId: () => `id_${Math.random()}` });
    expect(pending).toHaveLength(0);
    expect(new KbStore(dataRoot).loadChunks().length).toBeGreaterThan(0);
  });

  it('kb:false 的文档完全跳过（0 chunk、0 条目）', async () => {
    writeNote('项目/私密.md', ['---', 'kb: false', '---', '# 不入库', '因此必须接入。'].join('\n'));
    const { pending, stats } = await scanSource({ dataRoot, source, newId: () => `id_${Math.random()}` });
    expect(pending).toHaveLength(0);
    expect(stats.excluded.excluded_optout).toBe(1);
    expect(new KbStore(dataRoot).loadChunks()).toHaveLength(0);
  });
});

describe('A6 私有内容隔离', () => {
  it('sensitivity: private → 0 chunk、0 条目、catalog 记 excluded_private', async () => {
    writeNote(
      '项目/涉密.md',
      ['---', 'sensitivity: private', '---', '# 涉密结论', '因此必须采用内部方案，不得外传。'].join('\n'),
    );
    const { pending, stats } = await scanSource({ dataRoot, source, newId: () => `id_${Math.random()}` });
    expect(pending).toHaveLength(0);
    expect(stats.excluded.excluded_private).toBe(1);
    expect(new KbStore(dataRoot).loadChunks()).toHaveLength(0);

    const docs = [...new KbStore(dataRoot).loadCatalog().values()];
    expect(docs[0].status).toBe('excluded_private');
    expect(docs[0].sensitivity).toBe('private');
  });
});

describe('快路径与增量', () => {
  it('未变更文件第二轮回 unchanged，不重复产条目', async () => {
    writeNote('项目/方案.md', DECISION_NOTE);
    const first = await scanSource({ dataRoot, source, newId: () => `id_${Math.random()}` });
    expect(first.stats.added).toBe(1);

    const second = await scanSource({ dataRoot, source, newId: () => `id_${Math.random()}` });
    expect(second.stats.unchanged).toBe(1);
    expect(second.stats.added).toBe(0);
    expect(second.pending).toHaveLength(0);
  });

  it('内容变更 → changed，chunk 重新生成', async () => {
    writeNote('项目/方案.md', DECISION_NOTE);
    await scanSource({ dataRoot, source, newId: () => `id_${Math.random()}` });
    const before = new KbStore(dataRoot).loadChunks().length;

    writeNote('项目/方案.md', `${DECISION_NOTE}\n## 补充\n因此必须再加一条校验规则。`);
    const second = await scanSource({ dataRoot, source, newId: () => `id_${Math.random()}` });
    expect(second.stats.changed).toBe(1);
    expect(new KbStore(dataRoot).loadChunks().length).toBeGreaterThan(before);
  });
});

describe('A4 重命名', () => {
  it('改文件名 → doc_id 不变，path 更新，计为 renamed', async () => {
    writeNote('项目/旧名.md', DECISION_NOTE);
    await scanSource({ dataRoot, source, newId: (() => {
      let n = 0;
      return () => `doc_${(n += 1)}`;
    })() });
    const store = new KbStore(dataRoot);
    const beforeDoc = [...store.loadCatalog().values()][0];

    // 同内容换路径（模拟重命名）
    unlinkSync(join(vault, '项目', '旧名.md'));
    writeNote('项目/新名.md', DECISION_NOTE);

    const second = await scanSource({ dataRoot, source, newId: () => `doc_new_${Math.random()}` });
    expect(second.stats.renamed).toBe(1);

    const docs = [...new KbStore(dataRoot).loadCatalog().values()];
    // 重命名不应产生第二条文档（同 content_hash 复用 doc_id）
    expect(docs.length).toBe(1);
    expect(docs[0].doc_id).toBe(beforeDoc.doc_id);
    expect(docs[0].path).toBe('项目/新名.md');
  });
});

describe('A5 删除宽限与恢复', () => {
  it('首轮缺失只标 missing，不删条目；连续两次才 deleted 且已入库条目转 stale', async () => {
    writeNote('项目/方案.md', DECISION_NOTE);
    const first = await scanSource({ dataRoot, source, newId: () => `id_${Math.random()}` });
    expect(first.pending.length).toBeGreaterThan(0);

    // 先真正写入主表，才有「已写入条目」可标 stale
    const storage = new InMemoryStorage();
    const ingested = await ingestPending(storage, first.pending, {
      dataRoot,
      sourceId: source.source_id,
      newId: () => `mem_${Math.random().toString(36).slice(2)}`,
      skipAudit: true,
    });
    expect(ingested.written).toBeGreaterThan(0);

    unlinkSync(join(vault, '项目', '方案.md'));

    const second = await scanSource({ dataRoot, source, newId: () => `id_${Math.random()}` });
    expect(second.stats.missing).toBe(1);
    expect(second.stats.deleted).toBe(0);
    let doc = [...new KbStore(dataRoot).loadCatalog().values()][0];
    expect(doc.status).toBe('missing');
    expect(doc.missing_count).toBe(1);

    const third = await scanSource({ dataRoot, source, newId: () => `id_${Math.random()}` });
    expect(third.stats.deleted).toBe(1);
    expect(third.staleItemIds.length).toBeGreaterThan(0);

    doc = [...new KbStore(dataRoot).loadCatalog().values()][0];
    expect(doc.status).toBe('deleted');
    expect(doc.purge_after).not.toBeNull();
    // chunk 仍在（30 天后才清）
    expect(new KbStore(dataRoot).loadChunks().length).toBeGreaterThan(0);
    // Memory 主表一条不删（§2.4 不变量 2）
    expect(await storage.listMemories({})).toHaveLength(ingested.written);
  });

  it('文件恢复后同 doc_id 复活，missing_count 归零', async () => {
    writeNote('项目/方案.md', DECISION_NOTE);
    await scanSource({ dataRoot, source, newId: () => `id_${Math.random()}` });
    const docId = [...new KbStore(dataRoot).loadCatalog().values()][0].doc_id;

    unlinkSync(join(vault, '项目', '方案.md'));
    await scanSource({ dataRoot, source, newId: () => `id_${Math.random()}` });

    writeNote('项目/方案.md', DECISION_NOTE);
    await scanSource({ dataRoot, source, newId: () => `id_${Math.random()}` });

    const doc = [...new KbStore(dataRoot).loadCatalog().values()][0];
    expect(doc.doc_id).toBe(docId);
    expect(doc.status).toBe('active');
    expect(doc.missing_count).toBe(0);
  });
});

describe('失败隔离与锁', () => {
  it('oversize 文件不进 chunk，但记状态且不影响其他文件', async () => {
    writeNote('项目/大文件.md', `# 大\n${'内容。'.repeat(800000)}`);
    writeNote('项目/方案.md', DECISION_NOTE);
    const { stats, pending } = await scanSource({ dataRoot, source, newId: () => `id_${Math.random()}` });
    expect(stats.excluded.oversize).toBe(1);
    expect(stats.added).toBe(1);
    expect(pending.length).toBeGreaterThan(0);
  });

  it('同一 source 并发扫描时第二个拿不到锁', async () => {
    writeNote('项目/方案.md', DECISION_NOTE);
    // 先占锁（pid 用当前测试进程外的假 pid）
    const store = new KbStore(dataRoot);
    store.tryAcquireLock(999999, Date.now());
    const result = await scanSource({ dataRoot, source, pid: process.pid, newId: () => `id_${Math.random()}` });
    expect(result.lockedBy).toBe(999999);
    expect(result.pending).toHaveLength(0);
  });

  it('过期锁（>30 分钟）可被新扫描接管', async () => {
    writeNote('项目/方案.md', DECISION_NOTE);
    const store = new KbStore(dataRoot);
    store.tryAcquireLock(999999, Date.now() - 31 * 60 * 1000);
    const result = await scanSource({ dataRoot, source, newId: () => `id_${Math.random()}` });
    expect(result.lockedBy).toBeNull();
    expect(result.pending.length).toBeGreaterThan(0);
  });
});

describe('试扫 dryRun', () => {
  it('只回统计，不写任何旁表文件、不产条目', async () => {
    writeNote('项目/方案.md', DECISION_NOTE);
    const { stats, pending } = await scanSource({
      dataRoot,
      source,
      dryRun: true,
      newId: () => `id_${Math.random()}`,
    });
    expect(stats.scanned).toBe(1);
    expect(stats.added).toBe(1);
    expect(pending).toHaveLength(0);
    expect(new KbStore(dataRoot).loadChunks()).toHaveLength(0);
    expect(new KbStore(dataRoot).loadCatalog().size).toBe(0);
  });
});
