// T3（2026-12-04）：本地路径优先 / SHA 校验 / 零出网（绝不下载）/ ONNX pooling 与降级。
// 全程注入 fake tokenizer / session，不下载真模型、不依赖未安装的包。
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ModelFetchError, resolveModelFiles } from '../modelFetch.ts';
import { createEmbeddingProviderWithFallback, defaultIntraOpThreads, OnnxEmbeddingProvider, ortSessionOptions } from '../onnxEmbedding.ts';
import { embedSync } from '../vector.ts';
import { availableParallelism } from 'node:os';

describe('ORT 推理线程上限（worker 隔离后按墙钟时间定档）', () => {
  it('defaultIntraOpThreads = max(2, min(8, floor(逻辑核/2)))，逐字锁定', () => {
    const cores = availableParallelism();
    expect(defaultIntraOpThreads()).toBe(Math.max(2, Math.min(8, Math.floor(cores / 2))));
  });
  it('线程数有硬上界 8：再高只会拉高 CPU 峰值，不改善墙钟时间', () => {
    expect(defaultIntraOpThreads()).toBeLessThanOrEqual(8);
  });
});

describe('关闭 arena：ORT 两类预分配内存机制必须都关', () => {
  it('enableCpuMemArena 与 enableMemPattern 为 true（2026-12-05 反转：批上限收紧后 arena 收益 > 内存代价）', () => {
    const opts = ortSessionOptions();
    expect(opts.enableCpuMemArena).toBe(true);
    expect(opts.enableMemPattern).toBe(true);
  });

  it('关闭 arena 不影响限线程与顺序执行（A 方案语义保留）', () => {
    const opts = ortSessionOptions(3);
    expect(opts.intraOpNumThreads).toBe(3);
    expect(opts.executionMode).toBe('sequential');
  });
});

const FILES = ['config.json', 'tokenizer.json', 'onnx/model.onnx'];
const CONTENT = 'fake onnx bytes';

let tmp: string;
beforeEach(async () => { tmp = await mkdtemp(join(tmpdir(), 'memagent-onnx-')); });
afterEach(async () => { await rm(tmp, { recursive: true, force: true }); });

async function seed(dir: string): Promise<void> {
  for (const f of FILES) {
    const path = join(dir, f);
    await mkdir(join(path, '..'), { recursive: true });
    await writeFile(path, f === 'onnx/model.onnx' ? CONTENT : '{}');
  }
}

describe('T3 模型获取：localPath/cacheDir 就位 + SHA 校验 + 零出网', () => {
  it('Local Path Override 优先且文件齐全时返回 local', async () => {
    const local = join(tmp, 'local');
    await seed(local);
    const got = await resolveModelFiles({ modelId: 'Xenova/e5', files: FILES, localPath: local });
    expect(got.source).toBe('local');
    expect(got.files['onnx/model.onnx']).toBe(join(local, 'onnx/model.onnx'));
  });

  it('缓存命中：文件齐全时返回 cache，未提供显式 SHA 时如实记 unverified', async () => {
    const cache = join(tmp, 'cache');
    await seed(cache);
    const got = await resolveModelFiles({ modelId: 'Xenova/e5', files: FILES, cacheDir: cache });
    expect(got.source).toBe('cache');
    expect(got.unverified).toEqual(FILES);
  });

  it('零出网红线：缺文件且无 localPath → 明确抛错，绝不下载', async () => {
    await expect(resolveModelFiles({
      modelId: 'Xenova/e5', files: FILES, cacheDir: join(tmp, 'cache'),
    })).rejects.toThrow(/禁止下载模型/);
  });

  it('本地目录缺文件 → 报缺失清单，绝不静默', async () => {
    const local = join(tmp, 'local-partial');
    await mkdir(join(local, 'onnx'), { recursive: true });
    await writeFile(join(local, 'config.json'), '{}');
    await expect(resolveModelFiles({
      modelId: 'Xenova/e5', files: FILES, localPath: local,
    })).rejects.toThrow(/本地模型目录缺文件/);
  });

  it('缓存里文件 SHA 不符 → 拒绝，不把可疑文件当可用', async () => {
    const cache = join(tmp, 'cache');
    await seed(cache);
    await expect(resolveModelFiles({
      modelId: 'Xenova/e5', files: ['config.json'], cacheDir: cache,
      expectedSha256: { 'config.json': 'f'.repeat(64) },
    })).rejects.toThrow(ModelFetchError);
  });

  it('显式 SHA 匹配 → 记 verified，不记 unverified', async () => {
    const cache = join(tmp, 'cache');
    await seed(cache);
    const { createHash } = await import('node:crypto');
    const real = createHash('sha256').update('{}').digest('hex');
    const got = await resolveModelFiles({
      modelId: 'Xenova/e5', files: ['config.json'], cacheDir: cache,
      expectedSha256: { 'config.json': real },
    });
    expect(got.verified).toEqual(['config.json']);
    expect(got.unverified).toHaveLength(0);
  });
});

describe('阶段2a ONNX provider：pooling / 归一化 / 降级', () => {
  let local: string;
  function provider(overrides: Record<string, unknown> = {}): OnnxEmbeddingProvider {
    return new OnnxEmbeddingProvider({
      modelId: 'Xenova/e5', files: FILES, localPath: local, dim: 2,
      tokenizerFactory: async () => ({ encode: () => ({ ids: [1, 2, 3], attention_mask: [1, 1, 1] }) }),
      sessionFactory: async () => ({
        run: async () => ({
          last_hidden_state: { data: Float32Array.from([1, 0, 0, 1, 1, 1]), dims: [1, 3, 2] },
        }),
      }),
      ...overrides,
    });
  }

  beforeEach(async () => { local = join(tmp, 'local'); await seed(local); });

  it('mean pooling + L2 归一化，输出维度与配置一致', async () => {
    const [vec] = await provider().embed(['测试']);
    expect(vec).toHaveLength(2);
    expect(vec[0]).toBeCloseTo(Math.SQRT1_2, 5);
    expect(vec[1]).toBeCloseTo(Math.SQRT1_2, 5);
  });

  it('maxBatch 分块：20 条按缺省 8 分 3 次 run，输出条数与顺序不变', async () => {
    let runs = 0;
    const dimsSeen: number[] = [];
    const p = provider({
      sessionFactory: async () => ({
        run: async (feeds: { input_ids: { dims: number[] } }) => {
          runs++;
          dimsSeen.push(feeds.input_ids.dims[0]!);
          const [batch] = feeds.input_ids.dims;
          return { last_hidden_state: { data: Float32Array.from({ length: batch! * 3 * 2 }, () => 1), dims: [batch!, 3, 2] } };
        },
      }),
    });
    const texts = Array.from({ length: 20 }, (_, i) => `文本${i}`);
    const out = await p.embed(texts);
    expect(runs).toBe(3); // 8+8+4
    expect(dimsSeen).toEqual([8, 8, 4]);
    expect(out).toHaveLength(20);
    for (const vec of out) {
      expect(vec).toHaveLength(2);
      expect(vec[0]).toBeCloseTo(Math.SQRT1_2, 5);
    }
  });

  it('动态 padding：按本批最长序列定宽，不按 maxLength 铺满（2026-12-05 卡顿修复）', async () => {
    const widths: number[] = [];
    const p = provider({
      maxLength: 512,
      tokenizerFactory: async () => ({
        encode: (t: string) => {
          const n = t === 'q' ? 4 : 12;
          return { ids: Array.from({ length: n }, () => 1), attention_mask: Array.from({ length: n }, () => 1) };
        },
      }),
      sessionFactory: async () => ({
        run: async (feeds: { input_ids: { dims: number[] } }) => {
          widths.push(feeds.input_ids.dims[1]!);
          const [b, s] = feeds.input_ids.dims;
          return { last_hidden_state: { data: Float32Array.from({ length: b! * s! * 2 }, () => 1), dims: [b!, s!, 2] } };
        },
      }),
    });
    await p.embed(['q', 'doc']);
    // 批内最长 12 → 宽度 12，而不是 512（旧实现一律 512，单次召回多算 40 倍）
    expect(widths).toEqual([12]);
  });

  it('长度分桶：按 token 数升序分批，短句不再陪长文 pad 到上限，输出按原下标回填', async () => {
    const batches: number[][] = [];
    const lens: Record<string, number> = { 'a-short': 4, 'b-long': 300, 'c-short': 6, 'd-long': 280 };
    const p = provider({
      maxBatch: 2,
      maxLength: 384,
      prefix: '',
      tokenizerFactory: async () => ({
        encode: (t: string) => {
          const n = lens[t] ?? 8;
          return { ids: Array.from({ length: n }, () => 1), attention_mask: Array.from({ length: n }, () => 1) };
        },
      }),
      sessionFactory: async () => ({
        run: async (feeds: { input_ids: { dims: number[] } }) => {
          batches.push([feeds.input_ids.dims[0]!, feeds.input_ids.dims[1]!]);
          const [b, s] = feeds.input_ids.dims;
          return { last_hidden_state: { data: Float32Array.from({ length: b! * s! * 2 }, () => 1), dims: [b!, s!, 2] } };
        },
      }),
    });
    const out = await p.embed(['a-short', 'b-long', 'c-short', 'd-long']);
    // 两批：短句对（宽 6）+ 长句对（宽 300），而不是原序的 [4,300] 与 [6,280]
    expect(batches).toEqual([[2, 6], [2, 300]]);
    expect(out).toHaveLength(4);
  });

  it('动态 padding 受 maxLength 上限约束：超长序列截断到上限', async () => {
    const widths: number[] = [];
    const p = provider({
      maxLength: 384,
      tokenizerFactory: async () => ({
        encode: () => ({ ids: Array.from({ length: 600 }, () => 1), attention_mask: Array.from({ length: 600 }, () => 1) }),
      }),
      sessionFactory: async () => ({
        run: async (feeds: { input_ids: { dims: number[] } }) => {
          widths.push(feeds.input_ids.dims[1]!);
          const [b, s] = feeds.input_ids.dims;
          return { last_hidden_state: { data: Float32Array.from({ length: b! * s! * 2 }, () => 1), dims: [b!, s!, 2] } };
        },
      }),
    });
    await p.embed(['超长文本']);
    expect(widths).toEqual([384]);
  });

  it('模型输出维度与配置不符时明确报错，不截断冒充', async () => {
    await expect(provider({ dim: 4 }).embed(['测试'])).rejects.toThrow(/维度 2 与配置 4 不一致/);
  });

  it('ONNX 失败时降级 hash，且只降级一次、不阻塞调用', async () => {
    const reasons: string[] = [];
    const p = createEmbeddingProviderWithFallback({
      preferOnnx: true,
      onnx: {
        modelId: 'Xenova/e5', files: FILES, localPath: local, dim: 2,
        tokenizerFactory: async () => ({ encode: () => ({ ids: [1] }) }),
        sessionFactory: async () => { throw new Error('模型加载失败'); },
      },
      onFallback: (r) => reasons.push(r),
    });
    expect(await p.embed(['测试'])).toEqual([embedSync('测试', 64)]);
    expect(await p.embed(['再测'])).toEqual([embedSync('再测', 64)]);
    expect(reasons).toHaveLength(1);
    expect(p.id).toBe('hash-64');
  });

  it('未显式 preferOnnx 时逐字走 hash，不触碰模型', async () => {
    const p = createEmbeddingProviderWithFallback({ onnx: { modelId: 'x', files: FILES, dim: 2 } });
    expect(p.id).toBe('hash-64');
    expect(await p.embed(['测试'])).toEqual([embedSync('测试', 64)]);
  });
});
