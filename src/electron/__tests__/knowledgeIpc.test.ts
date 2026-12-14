// @vitest-environment node
// 知识库接入桥回归锁：单一 op 白名单、只读 status 零副作用、写操作会话闸门、dryRun 不落旁表。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { knowledgeInvoke, type KnowledgeIpcDeps } from '../knowledgeIpc.ts';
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
  '## 原因',
  '因为旁表可重建，主表才是唯一账本。',
].join('\n');

let dataRoot = '';
let vault = '';
let pick = vi.fn(async (): Promise<string | null> => '/tmp/picked');
let gate = vi.fn((_sid: unknown, _channel: string) => undefined);

function deps(): KnowledgeIpcDeps {
  return {
    dataRoot,
    storage: new InMemoryStorage() as unknown as StorageBackend,
    requireSession: gate,
    pickDirectory: () => pick(),
    channel: 'kb:invoke',
  };
}

beforeEach(() => {
  dataRoot = mkdtempSync(join(tmpdir(), 'kbipc-data-'));
  vault = mkdtempSync(join(tmpdir(), 'kbipc-vault-'));
  mkdirSync(join(vault, '.obsidian'), { recursive: true });
  writeFileSync(join(vault, '方案.md'), NOTE, 'utf8');
  pick = vi.fn(async (): Promise<string | null> => '/tmp/picked');
  gate = vi.fn((_sid: unknown, _channel: string) => undefined);
});

afterEach(() => {
  rmSync(dataRoot, { recursive: true, force: true });
  rmSync(vault, { recursive: true, force: true });
});

describe('kb:invoke 单一桥', () => {
  it('status 只读不建旁表、不过会话闸门；未知 op 明确拒绝', async () => {
    const r = await knowledgeInvoke('status', {}, deps());
    expect(r.ok).toBe(true);
    expect((r.data as { docs: { total: number } }).docs.total).toBe(0);
    expect(gate).not.toHaveBeenCalled();
    expect(existsSync(knowledgePath(dataRoot, 'sources.json'))).toBe(false);

    const bad = await knowledgeInvoke('writeVault', {}, deps());
    expect(bad).toMatchObject({ ok: false, code: 'unsupported_op' });
  });

  it('sourceCreate：无 .obsidian/ 需二次确认；确认后 readOnly 恒 true、egress 恒 deny', async () => {
    const plain = mkdtempSync(join(tmpdir(), 'kbipc-plain-'));
    try {
      const no = await knowledgeInvoke('sourceCreate', { root: plain }, deps());
      expect(no).toMatchObject({ ok: false, code: 'need_vault_confirm' });
      expect(gate).toHaveBeenCalled();

      const yes = await knowledgeInvoke('sourceCreate', { root: plain, confirmNonVault: true }, deps());
      expect(yes.ok).toBe(true);
      const source = (yes.data as { source: { policy: { readOnly: boolean; egress: string } } }).source;
      expect(source.policy.readOnly).toBe(true);
      expect(source.policy.egress).toBe('deny');
    } finally {
      rmSync(plain, { recursive: true, force: true });
    }
  });

  it('pickDir 取消不建档；scan(dryRun) 只统计不写 catalog.json', async () => {
    pick = vi.fn(async () => null);
    const canceled = await knowledgeInvoke('pickDir', {}, deps());
    expect(canceled).toMatchObject({ ok: true, data: { canceled: true } });

    const created = await knowledgeInvoke('sourceCreate', { root: vault }, deps());
    expect(created.ok).toBe(true);
    const sourceId = (created.data as { source: { source_id: string } }).source.source_id;

    const dry = await knowledgeInvoke('scan', { sourceId, dryRun: true }, deps());
    expect(dry.ok).toBe(true);
    expect((dry.data as { stats: { scanned: number } }).stats.scanned).toBe(1);
    expect(existsSync(knowledgePath(dataRoot, 'catalog.json'))).toBe(false);
  });

  it('scan 真跑写旁表；ingest 消费本次待写并回执条数，重复执行不再产生待写', async () => {
    const created = await knowledgeInvoke('sourceCreate', { root: vault }, deps());
    const sourceId = (created.data as { source: { source_id: string } }).source.source_id;
    const real = await knowledgeInvoke('scan', { sourceId }, deps());
    expect(real.ok).toBe(true);
    expect(existsSync(knowledgePath(dataRoot, 'catalog.json'))).toBe(true);

    const d = deps();
    const mockStorage = d.storage as unknown as { putMemory: ReturnType<typeof vi.fn> };
    mockStorage.putMemory = vi.fn(async () => undefined);
    const one = await knowledgeInvoke('ingest', { sourceId }, d);
    expect(one.ok).toBe(true);
    const first = (one.data as { written: number }).written;
    expect(first).toBeGreaterThan(0);

    const two = await knowledgeInvoke('ingest', { sourceId }, d);
    expect((two.data as { written: number }).written).toBe(0);
    // 成功后缓存已消费；重跑走快路径，pending 为空而非重复提交。
    expect((two.data as { pending: number }).pending).toBe(0);
  });

  it('未知源与非法目录都给可解释原因，不抛栈', async () => {
    const noSource = await knowledgeInvoke('scan', { sourceId: 'obsidian:nope' }, deps());
    expect(noSource).toMatchObject({ ok: false, code: 'source_not_found' });
    const missing = await knowledgeInvoke('sourceCreate', { root: join(vault, 'missing') }, deps());
    expect(missing).toMatchObject({ ok: false, code: 'root_missing' });
  });

  it('A：真扫回写本源 scanned_at；试扫不回写（源表不再恒显「未运行」）', async () => {
    const created = await knowledgeInvoke('sourceCreate', { root: vault }, deps());
    const sourceId = (created.data as { source: { source_id: string } }).source.source_id;
    const at = async () => {
      const st = await knowledgeInvoke('status', {}, deps());
      const sources = (st.data as { sources: Array<{ cursor: { scanned_at: number | null } }> }).sources;
      return sources[0]!.cursor.scanned_at;
    };
    expect(await at()).toBeNull();

    await knowledgeInvoke('scan', { sourceId, dryRun: true }, deps());
    expect(await at()).toBeNull();

    const real = await knowledgeInvoke('scan', { sourceId }, deps());
    expect(real.ok).toBe(true);
    const stamped = await at();
    expect(typeof stamped).toBe('number');
    expect(stamped).toBeGreaterThan(0);
  });

  it('B：不注入 dense 后端只桥接不写向量；注入后真扫即写出就绪块', async () => {
    const created = await knowledgeInvoke('sourceCreate', { root: vault }, deps());
    const sourceId = (created.data as { source: { source_id: string } }).source.source_id;

    const noModel = await knowledgeInvoke('scan', { sourceId }, deps());
    const v0 = (noModel.data as { vectors: { reason: string; ready: number; pending: number } }).vectors;
    expect(v0.reason).toBe('no_embedder');
    expect(v0.ready).toBe(0);
    expect(v0.pending).toBeGreaterThan(0);

    const embed = vi.fn(async (texts: string[]) => texts.map(() => Array.from({ length: 1024 }, () => 0.02)));
    const withModel = {
      ...deps(),
      kbEmbedder: () => ({ id: 'bge-m3-int8', dim: 1024, embed, denseEnabled: true }),
    };
    const real = await knowledgeInvoke('scan', { sourceId }, withModel);
    const v1 = (real.data as { vectors: { reason: string; ready: number; pending: number; embedded: number } }).vectors;
    expect(v1.reason).toBe('ok');
    expect(v1.embedded).toBeGreaterThan(0);
    expect(v1.ready).toBeGreaterThan(0);
    expect(v1.pending).toBe(0);
    expect(embed).toHaveBeenCalled();

    const st = await knowledgeInvoke('status', {}, withModel);
    const vectors = (st.data as { vectors: { ready: number } | null }).vectors;
    expect(vectors?.ready).toBeGreaterThan(0);
  });

  it('C：提炼后把新条目录入补炼队列；引擎与队列状态来自宿主真值；未注入如实为 null', async () => {
    const created = await knowledgeInvoke('sourceCreate', { root: vault }, deps());
    const sourceId = (created.data as { source: { source_id: string } }).source.source_id;
    await knowledgeInvoke('scan', { sourceId }, deps());

    const refineEnqueue = vi.fn(async (ids: string[]) => ({ queued: ids.length, engineUsable: true }));
    const d = {
      ...deps(),
      refineEnqueue,
      refineStatus: () => ({
        engine_usable: true, queue_pending: 3, queue_enabled: true,
        cap_enabled: true, cap_rows: 500, day_rows: 7,
      }),
    };
    const one = await knowledgeInvoke('ingest', { sourceId }, d);
    expect(one.ok).toBe(true);
    const written = (one.data as { written: number }).written;
    const refine = (one.data as { refine: { queued: number; engineUsable: boolean } | null }).refine;
    expect(refineEnqueue).toHaveBeenCalledTimes(1);
    expect(refine).toEqual({ queued: written, engineUsable: true });

    const st = await knowledgeInvoke('status', {}, d);
    expect((st.data as { refine: unknown }).refine).toEqual({
      engine_usable: true, queue_pending: 3, queue_enabled: true,
      cap_enabled: true, cap_rows: 500, day_rows: 7,
    });

    // 未注入（纯内核/浏览器）：不假装入队，也不编造引擎状态
    const bare = await knowledgeInvoke('status', {}, deps());
    expect((bare.data as { refine: unknown }).refine).toBeNull();
  });
});
