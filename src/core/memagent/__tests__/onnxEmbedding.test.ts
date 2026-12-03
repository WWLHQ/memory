// 阶段2a（2026-12-02）：本地路径优先 / 镜像 SHA 校验 / ONNX pooling 与降级。
// 全程注入 fake fetch / tokenizer / session，不下载真模型、不依赖未安装的包。
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { ModelFetchError, resolveModelFiles, sha256FromLfsLocation } from '../modelFetch.ts';
import { createEmbeddingProviderWithFallback, OnnxEmbeddingProvider } from '../onnxEmbedding.ts';
import { embedSync } from '../vector.ts';

const FILES = ['config.json', 'tokenizer.json', 'onnx/model.onnx'];
const CONTENT = 'fake onnx bytes';
const sha = (s: string): string => createHash('sha256').update(s).digest('hex');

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

function fakeFetch(opts: { body?: string; location?: string; status?: number; calls?: string[] }): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = String(input);
    opts.calls?.push(url);
    const headers = new Headers();
    if (opts.location) headers.set('location', opts.location);
    return new Response(opts.body ?? '', { status: opts.status ?? 200, headers });
  }) as unknown as typeof fetch;
}

describe('阶段2a 模型获取：本地优先 + SHA 校验', () => {
  it('从 LFS 302 地址提取 64 位 SHA256（不硬编码校验值）', () => {
    const oid = `0b44${'a'.repeat(60)}`;
    expect(sha256FromLfsLocation(`https://cdn/lfs-objects/0b/44/${'a'.repeat(60)}?filename=x`)).toBe(oid);
    expect(sha256FromLfsLocation(null)).toBeNull();
    expect(sha256FromLfsLocation('https://x/no-lfs')).toBeNull();
  });

  it('Local Path Override 优先，绝不触发下载', async () => {
    const local = join(tmp, 'local');
    await seed(local);
    const calls: string[] = [];
    const got = await resolveModelFiles({
      modelId: 'Xenova/e5', files: FILES, localPath: local,
      fetchImpl: fakeFetch({ calls, status: 500 }),
    });
    expect(got.source).toBe('local');
    expect(calls).toHaveLength(0);
    expect(got.files['onnx/model.onnx']).toBe(join(local, 'onnx/model.onnx'));
  });

  it('缓存命中：文件齐全时不发请求，未提供显式 SHA 时如实记 unverified', async () => {
    const cache = join(tmp, 'cache');
    await seed(cache);
    const calls: string[] = [];
    const got = await resolveModelFiles({
      modelId: 'Xenova/e5', files: FILES, cacheDir: cache, fetchImpl: fakeFetch({ calls }),
    });
    expect(got.source).toBe('cache');
    expect(calls).toHaveLength(0);
    expect(got.unverified).toEqual(FILES);
  });

  it('镜像下载：按 LFS oid 校验，成功后下次命中缓存不再出网', async () => {
    const cache = join(tmp, 'cache');
    const bodyOf = (f: string): string => (f === 'onnx/model.onnx' ? CONTENT : '{}');
    const calls: string[] = [];
    const fetchImpl = ((input: string | URL | Request) => {
      const url = String(input);
      calls.push(url);
      if (url.includes('modelscope.cn')) {
        const file = decodeURIComponent(url.split('/master/')[1] ?? '');
        const oid = sha(bodyOf(file));
        return Promise.resolve(new Response('', {
          status: 302,
          headers: { location: `https://cdn/lfs-objects/${oid.slice(0, 2)}/${oid.slice(2, 4)}/${oid.slice(4)}?filename=${encodeURIComponent(file)}` },
        }));
      }
      const file = decodeURIComponent(url.split('filename=')[1] ?? '');
      return Promise.resolve(new Response(bodyOf(file)));
    }) as unknown as typeof fetch;
    const first = await resolveModelFiles({ modelId: 'Xenova/e5', files: FILES, cacheDir: cache, fetchImpl });
    expect(first.source).toBe('download');
    expect(first.verified).toHaveLength(3);
    const callCount = calls.length;
    const second = await resolveModelFiles({ modelId: 'Xenova/e5', files: FILES, cacheDir: cache, fetchImpl });
    expect(second.source).toBe('cache');
    expect(calls).toHaveLength(callCount);
  });

  it('SHA 不符 / 无校验依据都拒绝，不把可疑文件当可用', async () => {
    const cache = join(tmp, 'cache');
    await expect(resolveModelFiles({
      modelId: 'Xenova/e5', files: ['config.json'], cacheDir: cache,
      expectedSha256: { 'config.json': 'f'.repeat(64) },
      fetchImpl: fakeFetch({ body: '{}' }),
    })).rejects.toThrow(ModelFetchError);
    await expect(resolveModelFiles({
      modelId: 'Xenova/e5', files: ['config.json'], cacheDir: join(tmp, 'cache2'),
      fetchImpl: fakeFetch({ body: '{}' }),
    })).rejects.toThrow(/未提供可校验 SHA/);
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
