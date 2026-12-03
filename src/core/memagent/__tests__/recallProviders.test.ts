// 阶段1（2026-12-02）：可插拔 embedding/rerank 接口与默认配置。
// 验收口径：默认 hash 行为与改造前逐字一致；精排默认关闭；维度不一致不产生 NaN。
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_RERANK_CONFIG,
  DEFAULT_VECTOR_DIM,
  HashEmbeddingProvider,
  cosine,
  createEmbeddingProvider,
  embedSync,
} from '../vector.ts';

const SAMPLES = ['bge-m3 粗排 Top 10', '检索召回链路改造', 'mem_01M8VBYF4X8M2752Z08KJ5APRX'];

describe('阶段1 可插拔 provider（默认 hash，行为逐字不变）', () => {
  it('默认 provider 的 id / dim / local 与改造前口径一致', () => {
    const provider = createEmbeddingProvider();
    expect(provider.id).toBe('hash-64');
    expect(provider.dim).toBe(DEFAULT_VECTOR_DIM);
    expect(provider.local).toBe(true);
  });

  it('embed 输出与 embedSync 逐项逐值一致', async () => {
    const provider = new HashEmbeddingProvider();
    expect(await provider.embed(SAMPLES)).toEqual(SAMPLES.map((t) => embedSync(t, DEFAULT_VECTOR_DIM)));
  });

  it('维度可配（阶段2 准备），非法维度明确报错', async () => {
    const provider = new HashEmbeddingProvider(1024);
    const [vec] = await provider.embed(['维度切换']);
    expect(vec).toHaveLength(1024);
    expect(() => new HashEmbeddingProvider(0)).toThrow(/非法向量维度/);
    expect(() => createEmbeddingProvider(-1)).toThrow(/非法向量维度/);
  });

  it('精排默认关闭且降级目标唯一为 hybrid', () => {
    expect(DEFAULT_RERANK_CONFIG.enabled).toBe(false);
    expect(DEFAULT_RERANK_CONFIG.fallback).toBe('hybrid');
    expect(DEFAULT_RERANK_CONFIG.timeout_ms).toBeGreaterThan(0);
  });

  it('维度不一致的旧向量 cosine 返 0 而非 NaN（维度切换风险锁）', () => {
    expect(cosine(embedSync('同一条文本', 64), embedSync('同一条文本', 1024))).toBe(0);
  });
});
