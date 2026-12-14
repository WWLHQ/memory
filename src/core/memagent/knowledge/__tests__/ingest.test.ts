// 主表写入回归锁（KB-MOUNT v1 §3.3.3，验收 A8/A10）。
// 变异锚点：
// 1) 去掉 item_hash 去重 → 「重放 3 次条数不变」红灯；
// 2) 把 content 改成原文全文 → 「L1 是结论句不是原文」红灯；
// 3) 把 refined_by 写成 'llm' → 「无引擎必须 stub」红灯。
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { evidenceRefOf, ingestPending } from '../ingest.ts';
import { scanSource } from '../scanner.ts';
import { createObsidianSource } from '../sourceConfig.ts';
import { InMemoryStorage } from '../../storage.ts';
import type { KbSource } from '../types.ts';

let dataRoot = '';
let vault = '';
let source: KbSource;

const NOTE = [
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
  dataRoot = mkdtempSync(join(tmpdir(), 'kb-ingest-data-'));
  vault = mkdtempSync(join(tmpdir(), 'kb-ingest-vault-'));
  mkdirSync(join(vault, '.obsidian'), { recursive: true });
  const abs = join(vault, '项目', '方案.md');
  mkdirSync(join(vault, '项目'), { recursive: true });
  writeFileSync(abs, NOTE, 'utf8');

  const created = await createObsidianSource({ dataRoot, root: vault });
  if (!created.ok) throw new Error(`建源失败：${created.reason}`);
  source = created.source;
});

afterEach(() => {
  rmSync(dataRoot, { recursive: true, force: true });
  rmSync(vault, { recursive: true, force: true });
});

/** 计数器式 id，便于断言 */
function counterId(prefix: string): () => string {
  let n = 0;
  return () => `${prefix}${(n += 1)}`;
}

describe('字段映射（§3.3.3）', () => {
  it('写入结论型 L1：content 是结论句，原文只在 chunk/source_excerpt', async () => {
    const { pending } = await scanSource({ dataRoot, source, newId: counterId('doc') });
    const storage = new InMemoryStorage();
    const result = await ingestPending(storage, pending, {
      dataRoot,
      sourceId: source.source_id,
      newId: counterId('mem'),
      skipAudit: true,
    });
    expect(result.written).toBeGreaterThan(0);

    const mems = await storage.listMemories({});
    for (const mem of mems) {
      expect(mem.layer).toBe('L1');
      expect(mem.content).toBe(mem.content_l1);
      // 结论句 ≤120 字，绝不是整篇原文
      expect(mem.content.length).toBeLessThanOrEqual(120);
      expect(mem.content).not.toContain('# 索引方案');
      // 引文单列
      expect(mem.source_excerpt).toBeTruthy();
      expect(mem.source_excerpt!.length).toBeLessThanOrEqual(200);
      // 出处必填
      expect(mem.content_orig).toContain('evidence_ref');
      expect(mem.content_orig).toContain('obsidian://');
      // 标签四件套
      expect(mem.tags).toEqual(
        expect.arrayContaining([expect.stringMatching(/^kb:obsidian$/), expect.stringMatching(/^project:p1$/), expect.stringMatching(/^src:/)]),
      );
      // 降级口径：无 LLM 必须 stub（A10）
      expect(mem.refined_by).toBe('stub');
      // 源删除也不改这两项
      expect(mem.deleted).toBe(false);
      expect(mem.deleted_at).toBeUndefined();
      // 知识库不是会话
      expect(mem.session_id).toBeUndefined();
      // 幂等键
      expect(mem.sha256).toBeTruthy();
      expect(mem.created_by_agent).toBe('kb:obsidian');
      expect(mem.layer_specs?.L1).toBe('kb-split-v1');
      // 项目归属来自 frontmatter
      expect(mem.project_id).toBe('p1');
    }
  });

  it('evidence_ref 格式为 obsidian://<vault_id>/<path>#<heading>', () => {
    expect(evidenceRefOf('obsidian:vault123', '项目/方案.md', '索引方案 > 结论')).toBe(
      'obsidian://vault123/项目/方案.md#索引方案 > 结论',
    );
  });
});

describe('A8 幂等', () => {
  it('同一批待写条目重放 3 次，Memory 条数不变', async () => {
    const storage = new InMemoryStorage();
    const scan = await scanSource({ dataRoot, source, newId: counterId('doc') });
    expect(scan.pending.length).toBeGreaterThan(0);

    const runs = [];
    for (let i = 0; i < 3; i += 1) {
      runs.push(
        await ingestPending(storage, scan.pending, {
          dataRoot,
          sourceId: source.source_id,
          newId: counterId(`mem${i}_`),
          skipAudit: true,
        }),
      );
    }

    // 第一次真写，后两次全部被 item_hash 去重
    expect(runs[0].written).toBeGreaterThan(0);
    expect(runs[1].written).toBe(0);
    expect(runs[1].duplicates).toBeGreaterThan(0);
    expect(runs[2].written).toBe(0);
    expect((await storage.listMemories({})).length).toBe(runs[0].written);
  });

  it('existingHashes 兜底：旁表被清空后重放也不重复写主表', async () => {
    const storage = new InMemoryStorage();
    const scan = await scanSource({ dataRoot, source, newId: counterId('doc') });
    const first = await ingestPending(storage, scan.pending, {
      dataRoot,
      sourceId: source.source_id,
      newId: counterId('mem'),
      skipAudit: true,
    });
    expect(first.written).toBeGreaterThan(0);

    // 模拟旁表被删（可重建）：清空 items.jsonl 后再写同一批
    new KbStoreShim(dataRoot).wipeItems();

    const hashes = new Set(
      (await storage.listMemories({})).map((m) => m.sha256).filter((h): h is string => typeof h === 'string'),
    );
    const second = await ingestPending(storage, scan.pending, {
      dataRoot,
      sourceId: source.source_id,
      newId: counterId('mem2_'),
      existingHashes: hashes,
      skipAudit: true,
    });
    expect(second.written).toBe(0);
    expect(second.duplicates).toBe(scan.pending.length);
    expect((await storage.listMemories({})).length).toBe(first.written);
  });
});

describe('审计', () => {
  it('写入成功时落一条 write 审计，detail 带 doc/path/heading', async () => {
    const { pending } = await scanSource({ dataRoot, source, newId: counterId('doc') });
    const storage = new InMemoryStorage();
    await ingestPending(storage, pending, {
      dataRoot,
      sourceId: source.source_id,
      newId: counterId('mem'),
    });
    const audits = await storage.queryAudit({});
    const writeAudit = audits.filter((a) => a.action === 'write');
    expect(writeAudit.length).toBeGreaterThan(0);
    expect(writeAudit[0].detail).toMatchObject({ source: 'kb:obsidian' });
    expect(writeAudit[0].detail).toHaveProperty('heading_path');
  });
});

/** 测试内直接操作旁表（模拟「旁表被删」） */
class KbStoreShim {
  constructor(private readonly root: string) {}
  wipeItems(): void {
    const path = join(this.root, 'knowledge', 'items.jsonl');
    try {
      writeFileSync(path, '', 'utf8');
    } catch {
      /* 文件不存在即无需清 */
    }
  }
}
