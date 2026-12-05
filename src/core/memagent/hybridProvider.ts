// 阶段B（2026-12-03）：双路输出 embedding provider —— dense（可注入 ONNX）+ sparse（词法降级）。
// 规格真源：specs/检索召回方案-gpahal-bge-m3-int8-2026-12-03.md §五第一步。
// 红线：默认装配仍 hash；本 provider 仅显式启用时调用；不下载模型、不写 Memory.embedding。
// sparse 用 dedup.ts 既有 keywordSet/entitySet 现算（零依赖），token id = FNV hash % sparseDim。
import { createEmbeddingProvider, embedSync } from './vector.ts';
import { entitySet, keywordSet } from './dedup.ts';
import type { DenseVectorCache, EmbeddingProvider, HybridEmbedding, SparseVector } from './types.ts';

export interface BgeM3Int8Options {
  /** dense 输出维度（bge-m3 = 1024）；缺省跟随注入的 dense provider */
  dim?: number;
  /** 注入的 ONNX dense provider（阶段2a OnnxEmbeddingProvider 或 fake）；缺省只有词法 sparse */
  dense?: { embed(texts: string[]): Promise<number[][]> };
  sparseDim?: number;
  /**
   * 缓存上限（条）；超出按插入序淘汰最旧 10%（2026-12-05 改）。
   * 旧实现超限整表清空：记忆库 8000+ 条、每次召回 24 条，清空后下一次召回全部重新编码，
   * 实测热态仍要 12s 且 CPU 4 核打满 —— 与「缓存命中就快」的设计意图相反。
   * 缺省 10000（≈40MB），覆盖常用候选集。
   */
  cacheLimit?: number;
  /** dense 失败永久降级 hash 时的回调（供装配层审计，本模块不伪造审计） */
  onFallback?: (reason: string) => void;
  /**
   * dense 向量持久缓存（2026-12-05 召回提速）。命中即跳过 ONNX 推理：
   * bge-m3-int8 单条正文约 300ms，一次召回 16 条候选 → 命中率决定召回是 0.5s 还是 5s。
   * 缺省不注入（纯进程内缓存，语义与改造前一致）。
   */
  denseCache?: DenseVectorCache;
  /** 每批编码的诊断回调（编码条数 / 进程内命中 / 落盘命中），供装配层写动作日志 */
  onStats?: (s: { total: number; encoded: number; memoryHits: number; persistHits: number }) => void;
}

function tokenId(tok: string, dim: number): number {
  let h = 2166136261;
  for (let i = 0; i < tok.length; i++) {
    h ^= tok.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % dim;
}

/**
 * 词法 sparse：entity（错误码/配置键/单位/域名/引号标识）权重 3，keyword 权重 1。
 * 同一 token id 多次命中累加权重；indices 升序、values 同序，L2 归一化。
 */
export function lexicalSparse(text: string, dim: number): SparseVector {
  if (!Number.isInteger(dim) || dim <= 0) throw new Error(`非法 sparse 维度：${dim}`);
  const weights = new Map<number, number>();
  for (const t of entitySet(text)) {
    const id = tokenId(t, dim);
    weights.set(id, (weights.get(id) ?? 0) + 3);
  }
  for (const t of keywordSet(text)) {
    const id = tokenId(t, dim);
    weights.set(id, (weights.get(id) ?? 0) + 1);
  }
  const entries = [...weights.entries()].sort((a, b) => a[0] - b[0]);
  const norm = Math.sqrt(entries.reduce((a, [, w]) => a + w * w, 0)) || 1;
  return {
    indices: entries.map(([id]) => id),
    values: entries.map(([, w]) => w / norm),
  };
}

/** dense 向量 L2 归一化（防注入的 fake provider 未归一化） */
function normalizeDense(v: number[]): number[] {
  const norm = Math.sqrt(v.reduce((a, x) => a + x * x, 0)) || 1;
  return v.map((x) => x / norm);
}

export class BgeM3Int8Provider implements EmbeddingProvider {
  readonly id = 'bge-m3-int8-hybrid';
  readonly dim: number;
  readonly local = true as const;
  private readonly opts: BgeM3Int8Options;
  private readonly hash = createEmbeddingProvider();
  private readonly sparseDim: number;
  private readonly cacheLimit: number;
  private cache = new Map<string, HybridEmbedding>();
  private denseAlive: boolean;

  constructor(opts: BgeM3Int8Options = {}) {
    this.opts = opts;
    this.sparseDim = opts.sparseDim ?? 30000;
    this.cacheLimit = opts.cacheLimit ?? 10000;
    this.dim = opts.dim ?? 1024;
    this.denseAlive = Boolean(opts.dense);
  }

  /** 单路入口：dense 存活时走模型，否则 hash（与阶段2a 降级语义一致） */
  async embed(texts: string[]): Promise<number[][]> {
    if (this.denseAlive && this.opts.dense) {
      try {
        const got = await this.opts.dense.embed(texts);
        if (got.length === texts.length) return got.map(normalizeDense);
        throw new Error(`dense 输出条数 ${got.length} ≠ 输入 ${texts.length}`);
      } catch (e) {
        this.denseAlive = false;
        this.opts.onFallback?.(String((e as Error)?.message ?? e));
      }
    }
    return this.hash.embed(texts);
  }

  /**
   * 双路入口：dense 经 embed()（含降级），sparse 恒走本地词法（不依赖模型/tokenizer）。
   * B 方案（2026-12-04）：缓存命中的直接取，未命中的合并成**一次** dense.embed 批量调用——
   * 取代旧实现的逐条 batch=1（粗排 top-64 曾是 64 次 session.run，冷启动 CPU 高位 20-30s）。
   * 输出顺序与输入 texts 逐位对齐。
   */
  async embedHybrid(texts: string[]): Promise<HybridEmbedding[]> {
    const out: (HybridEmbedding | undefined)[] = Array.from({ length: texts.length });
    const miss: number[] = [];
    let memoryHits = 0;
    let persistHits = 0;
    for (let i = 0; i < texts.length; i++) {
      const text = texts[i]!;
      const cached = this.cache.get(text);
      if (cached) { out[i] = cached; memoryHits++; continue; }
      // 持久缓存（2026-12-05）：重启后仍然有效；sparse 恒定本机词法现算，不进缓存。
      const persisted = this.opts.denseCache?.get(text) ?? null;
      if (persisted && persisted.length === this.dim) {
        const vec: HybridEmbedding = {
          dense: normalizeDense(persisted),
          sparse: lexicalSparse(text, this.sparseDim),
        };
        this.remember(text, vec);
        out[i] = vec;
        persistHits++;
        continue;
      }
      miss.push(i);
    }
    if (miss.length > 0) {
      const denseVecs = await this.embed(miss.map((i) => texts[i]!));
      for (let k = 0; k < miss.length; k++) {
        const text = texts[miss[k]!]!;
        const vec: HybridEmbedding = {
          dense: denseVecs[k] ?? embedSync(text, this.hash.dim),
          sparse: lexicalSparse(text, this.sparseDim),
        };
        this.remember(text, vec);
        this.opts.denseCache?.set(text, vec.dense);
        out[miss[k]!] = vec;
      }
    }
    this.opts.onStats?.({ total: texts.length, encoded: miss.length, memoryHits, persistHits });
    return out as HybridEmbedding[];
  }

  /** 进程内缓存写入（含容量淘汰）；只影响性能，不影响结果 */
  private remember(text: string, vec: HybridEmbedding): void {
    this.evictIfNeeded();
    this.cache.set(text, vec);
  }

  /**
   * 缓存淘汰（2026-12-05）：超上限时按插入序淘汰最旧 10%，不再整表清空。
   * 整表清空会让下一次召回把 24 条 doc 全部重新编码（实测热态仍 12s、CPU 4 核满）。
   */
  private evictIfNeeded(): void {
    if (this.cache.size < this.cacheLimit) return;
    const drop = Math.max(1, Math.floor(this.cacheLimit * 0.1));
    let n = 0;
    for (const key of this.cache.keys()) {
      this.cache.delete(key);
      if (++n >= drop) break;
    }
  }

  /** 仅供测试/诊断：当前 dense 是否存活 */
  get denseEnabled(): boolean { return this.denseAlive; }

  /**
   * 仅供测试/诊断：当前 dense 通道的身份（null = 未注入，纯词法）。
   * 用于区分「进程内推理（onnx-…）」与「worker 隔离（onnx-worker-…）」，
   * 装配层与测试据此确认 2026-12-05 的 worker 隔离真的生效。
   */
  get denseId(): string | null {
    const dense = this.opts.dense as { id?: string } | undefined;
    return dense?.id ?? null;
  }
}
