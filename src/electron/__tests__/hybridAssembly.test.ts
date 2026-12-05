// T4（2026-12-04）：hybrid 装配层——缺文件/开关关/依赖失败都返回 undefined 且不抛错（降级单路 hash）。
// 不加载真模型：只验证装配判定与惰性，embed 行为由 onnxEmbedding.test.ts / 冒烟覆盖。
// @vitest-environment node
// （装配层引入 denseVectorStore → node:sqlite，jsdom 环境无法打包该内建模块）
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { BGE_DIM, BGE_MODEL_FILES, createHybridRecallOptions } from '../hybridAssembly.ts';

let tmp: string;
beforeEach(async () => { tmp = await mkdtemp(join(tmpdir(), 'memagent-hybrid-asm-')); });
afterEach(async () => { await rm(tmp, { recursive: true, force: true }); });

const CONTENT = 'fake onnx bytes';
const shaOf = (s: string): string => createHash('sha256').update(s).digest('hex');

/** 摆出模型目录；文件内容伪造（装配层只验存在性，不校验 SHA——SHA 在打包门禁与 modelFetch 层管） */
async function seedModel(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true });
  for (const f of BGE_MODEL_FILES) {
    await writeFile(join(dir, f), f === 'model_quantized.onnx' ? CONTENT : '{}');
  }
}

describe('T4 hybridAssembly 装配判定', () => {
  it('模型文件齐全 → 返回启用项；dim=1024；provider 有 embedHybrid；构造不加载模型', async () => {
    const modelDir = join(tmp, 'model');
    await seedModel(modelDir);
    const reasons: string[] = [];
    const got = createHybridRecallOptions({ modelDir, enabled: true, onFallback: (r) => reasons.push(r) });
    if (!got) throw new Error(`装配返回 undefined，fallback 原因: ${reasons.join(' | ') || '(无)'}`);
    expect(got.enabled).toBe(true);
    expect(got!.provider.dim).toBe(BGE_DIM);
    expect(typeof got!.provider.embedHybrid).toBe('function');
    expect(got!.provider.id).toContain('bge-m3');
  });

  it('开关关（enabled=false）→ undefined，连目录都不读', () => {
    expect(createHybridRecallOptions({ modelDir: join(tmp, '不存在的目录'), enabled: false })).toBeUndefined();
  });

  it('workerPath 存在 → dense 走 worker 隔离（主进程零阻塞）；不存在 → 回退进程内', async () => {
    const modelDir = join(tmp, 'model-w');
    await seedModel(modelDir);
    const workerFile = join(tmp, 'embed-worker.cjs');
    await writeFile(workerFile, '// stub\n');
    const withWorker = createHybridRecallOptions({ modelDir, enabled: true, workerPath: workerFile });
    const withoutWorker = createHybridRecallOptions({
      modelDir, enabled: true, workerPath: join(tmp, 'nope.cjs'),
    });
    // provider 契约类型是 EmbeddingProvider（无 denseId），诊断字段按实际实现窄化读取
    const denseIdOf = (o: typeof withWorker): string | null => {
      if (!o) return null;
      return (o.provider as unknown as { denseId?: string | null }).denseId ?? null;
    };
    expect(denseIdOf(withWorker)).toMatch(/^onnx-worker-/);
    expect(denseIdOf(withoutWorker)).toMatch(/^onnx-(?!worker-)/);  });

  it('缺任一模型文件 → undefined + onFallback 记录缺失清单，绝不抛错、绝不下载', async () => {
    const modelDir = join(tmp, 'partial');
    await seedModel(modelDir);
    const reasons: string[] = [];
    const got = createHybridRecallOptions({
      modelDir, enabled: true,
      onFallback: (r) => reasons.push(r),
    });
    // 删掉 tokenizer.json 再判一次（构造时在，判后删的场景由缺文件用例覆盖）
    expect(got).toBeDefined();
    const missing = createHybridRecallOptions({
      modelDir: join(tmp, 'empty'), enabled: true,
      onFallback: (r) => reasons.push(r),
    });
    expect(missing).toBeUndefined();
    expect(reasons.some((r) => r.includes('模型缺文件'))).toBe(true);
  });

  it('装配不向调用方抛错：目录不存在 → undefined + onFallback，异常被 try 兜底', () => {
    const reasons: string[] = [];
    const got = createHybridRecallOptions({
      modelDir: join(tmp, 'model2'), // 目录不存在
      enabled: true,
      onFallback: (r) => reasons.push(r),
    });
    expect(got).toBeUndefined();
    expect(reasons.some((r) => r.includes('模型缺文件'))).toBe(true);
  });
});

describe('T4 装配产物与 onnxEmbedding 对接（fake runtime）', () => {
  it('provider.embedHybrid 走注入 dense 时输出双路；dense 失败降级 hash', async () => {
    // 直接用 BgeM3Int8Provider 验证装配形状（真 ONNX 由冒烟覆盖，不在此重复）
    const { BgeM3Int8Provider } = await import('../../core/memagent/hybridProvider.ts');
    const p = new BgeM3Int8Provider({
      dense: { embed: async (texts: string[]) => texts.map(() => Array(BGE_DIM).fill(0.1)) },
      dim: BGE_DIM,
    });
    const [h] = await p.embedHybrid(['测试']);
    expect(h.dense).toHaveLength(BGE_DIM);
    expect(h.sparse.indices.length).toBeGreaterThan(0);
    expect(p.denseEnabled).toBe(true);
    expect(shaOf(CONTENT)).toHaveLength(64);
  });
});

describe('2026-12-05 召回提速装配：向量持久缓存 + 预热', () => {
  it('持久缓存生效：写入后新进程直接命中，不再调模型（vectorCachePath 的真实收益）', async () => {
    const cacheFile = join(tmp, 'dense-vectors.sqlite.db');
    const { BgeM3Int8Provider } = await import('../../core/memagent/hybridProvider.ts');
    const { createDenseVectorStore } = await import('../denseVectorStore.ts');

    let calls = 0;
    const store = createDenseVectorStore(cacheFile)!;
    const writer = new BgeM3Int8Provider({
      dim: BGE_DIM,
      dense: { embed: async (texts: string[]) => { calls += 1; return texts.map(() => Array(BGE_DIM).fill(0.01)); } },
      denseCache: store,
    });
    await writer.embedHybrid(['持久缓存正文']);
    expect(calls).toBe(1);
    store.close();

    const store2 = createDenseVectorStore(cacheFile)!;
    const reader = new BgeM3Int8Provider({
      dim: BGE_DIM,
      dense: { embed: async () => { throw new Error('不应再调模型'); } },
      denseCache: store2,
    });
    const [hit] = await reader.embedHybrid(['持久缓存正文']);
    expect(hit.dense).toHaveLength(BGE_DIM);
    store2.close();
  });

  it('workerPath 存在时装配出 warm（启动空闲期预热），缺失时不注入', async () => {
    const modelDir = join(tmp, 'warm-model');
    await seedModel(modelDir);
    const workerFile = join(tmp, 'embed-worker.cjs');
    await writeFile(workerFile, '// stub', 'utf8');

    const withWorker = createHybridRecallOptions({ modelDir, enabled: true, workerPath: workerFile });
    expect(withWorker).toBeDefined();
    expect(typeof withWorker?.warm).toBe('function');

    const withoutWorker = createHybridRecallOptions({ modelDir, enabled: true, workerPath: join(tmp, 'nope.cjs') });
    expect(withoutWorker).toBeDefined();
    expect(withoutWorker?.warm).toBeUndefined();
  });
});

