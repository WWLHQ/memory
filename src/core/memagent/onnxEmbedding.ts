// 阶段2a（2026-12-02）：本地 ONNX embedding provider。懒加载、依赖注入、可降级。
// 说明：本文件不改变默认召回行为；只有装配层显式 preferOnnx 时才尝试模型。
// 模型不可得（本地路径缺失 / 下载失败 / 依赖未装 / 推理失败）→ 包装层降级 hash，不阻塞内核启动。
import { readFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { MemAgentError } from './errors.ts';
import { resolveModelFiles, type ModelFetchOptions } from './modelFetch.ts';
import { createEmbeddingProvider } from './vector.ts';
import type { EmbeddingProvider } from './types.ts';

/**
 * ORT 推理线程：min(8, 逻辑核/2)，最少 2（2026-12-05 第三次调整）。
 * 演进：全部逻辑核（整机打满）→ 核/2=10（仍占 50%）→ 4（护 UI，但单次召回 12–14s）。
 * 现在 worker_threads 已把推理与主进程事件循环隔离（召回期间 /api/health 1–2ms），
 * 线程数的唯一影响变成「同样多的计算用多久算完」：4→8 线程让墙钟时间减半、CPU 峰值翻倍，
 * 总 CPU 时间不变；配合 dense 向量持久缓存（多数候选不再推理），尖峰出现频率也大幅下降。
 */
export function defaultIntraOpThreads(): number {
  try {
    return Math.max(2, Math.min(8, Math.floor(availableParallelism() / 2)));
  } catch {
    return 2;
  }
}

export interface EncodedInput {
  ids: number[];
  attention_mask?: number[];
  type_ids?: number[];
}

/** 最小 tokenizer 契约；真实现由 tokenizers 包提供（encode 可异步），测试可注入 fake */
export interface TokenizerLike {
  encode(text: string): EncodedInput | Promise<EncodedInput>;
}

/** 最小 ONNX session 契约；真实现由 onnxruntime-node 提供，测试可注入 fake */
export interface OnnxSessionLike {
  run(feeds: Record<string, { data: Int32Array | BigInt64Array; dims: number[] }>): Promise<
    Record<string, { data: Float32Array | number[]; dims: number[] }>
  >;
}

interface Runtime {
  tokenizer: TokenizerLike;
  session: OnnxSessionLike;
}

export interface OnnxEmbeddingOptions extends ModelFetchOptions {
  /** 输出维度；multilingual-e5-small 实测 hidden_size=384，须与 config.json 一致 */
  dim: number;
  modelFile?: string;
  tokenizerFile?: string;
  /** e5 系列查询侧固定前缀；文档侧由调用方另传 prefix='passage: ' */
  prefix?: string;
  maxLength?: number;
  tokenizerFactory?: (json: string) => Promise<TokenizerLike>;
  sessionFactory?: (path: string) => Promise<OnnxSessionLike>;
  /** A 方案：ORT intra-op 线程上限；缺省 defaultIntraOpThreads()（逻辑核一半，最少 2） */
  intraOpNumThreads?: number;
  /**
   * 单次 session.run 的最大批量（缺省 8）。批量激活内存 ≈ 层数×batch×seq×hidden×4B，
   * bge-m3 batch=65×512 一次推理曾实测 ~2.5GB 原生内存尖峰——分块后每块 ~0.4GB 且 arena 复用。
   */
  maxBatch?: number;
}

async function defaultTokenizerFactory(json: string): Promise<TokenizerLike> {
  const specifier = 'tokenizers';
  const mod = await import(specifier) as {
    Tokenizer?: {
      fromJSON?(value: string): unknown;
      fromString?(value: string): unknown;
    };
  };
  // tokenizers 0.23 只提供 fromString(json 字符串)，旧版 API 是 fromJSON——两者都试，缺位即如实报错
  const fromJsonOrString = mod.Tokenizer?.fromJSON ?? mod.Tokenizer?.fromString;
  if (!fromJsonOrString) throw new Error('tokenizers 包未提供 Tokenizer.fromJSON/fromString');
  const raw = fromJsonOrString.call(mod.Tokenizer, json) as {
    encode(sentence: string, pair?: unknown, opts?: unknown): Promise<{
      getIds(): number[];
      getAttentionMask(): number[];
      getTypeIds(): number[];
    }>;
    encodeLegacySync?: (text: string) => { ids: number[]; attention_mask?: number[]; type_ids?: number[] };
  };
  // 0.23 API：encode 异步、输出走 getter（getIds/getAttentionMask/getTypeIds）；
  // 旧版 API：encode 同步、输出直接是 { ids, attention_mask, type_ids }。按返回形态统一适配。
  return {
    encode(text: string): EncodedInput | Promise<EncodedInput> {
      const out = (raw.encode as (s: string, p?: unknown, o?: unknown) => unknown)(text);
      if (out instanceof Promise) {
        return out.then((enc) => ({
          ids: enc.getIds(),
          attention_mask: enc.getAttentionMask(),
          type_ids: enc.getTypeIds(),
        }));
      }
      return out as EncodedInput;
    },
  };
}

/** ORT ≥1.31 int64 Tensor 严格要求 BigInt64Array；契约允许注入方给 Int32Array，这里统一转换 */
function toInt64(data: Int32Array | BigInt64Array): BigInt64Array {
  // TypedArray.from 不做 number→BigInt 隐式转换，必须显式 mapfn
  return data instanceof BigInt64Array ? data : BigInt64Array.from(data as Int32Array, (x) => BigInt(x));
}

/**
 * ORT 会话选项（2026-12-05 反转 arena 结论）：
 * - enableCpuMemArena=true / enableMemPattern=true：按上次执行的分配模式复用内存块。
 *   2026-12-04 内存事故时关掉它是保守选择（当时 batch=65×512，arena 把峰值钉在 GB 级且不归还）；
 *   现在候选 16 条 × maxLength 256 × maxBatch 8，arena 峰值可控（实测 RSS +115MB），
 *   换来同批推理 **-28%**（16 条真实正文：3480ms → 2515ms）。仍保留「arena 不归还」的观察口径：
 *   若 RSS 长期只涨不落，先调 maxBatch/maxLength，再考虑关 arena。
 * - executionMode=sequential：避免 intra-op 之外的并行抢核。
 * 抽成纯函数供测试逐字锁定，不依赖运行时是否装了 onnxruntime-node。
 */
export interface OrtSessionOptions {
  intraOpNumThreads: number;
  executionMode: 'sequential' | 'parallel';
  enableCpuMemArena: boolean;
  enableMemPattern: boolean;
}
export function ortSessionOptions(intraOpNumThreads: number = defaultIntraOpThreads()): OrtSessionOptions {
  return {
    intraOpNumThreads,
    executionMode: 'sequential',
    enableCpuMemArena: true,
    enableMemPattern: true,
  };
}

async function defaultSessionFactory(
  path: string,
  intraOpNumThreads: number = defaultIntraOpThreads(),
): Promise<OnnxSessionLike> {
  const specifier = 'onnxruntime-node';
  const ort = await import(specifier) as {
    Tensor: new (type: string, data: Int32Array | BigInt64Array, dims: number[]) => unknown;
    InferenceSession: {
      create(path: string, opts?: OrtSessionOptions): Promise<{ run(feeds: Record<string, unknown>): Promise<unknown> }>;
    };
  };
  const session = await ort.InferenceSession.create(path, ortSessionOptions(intraOpNumThreads));
  return {
    async run(feeds) {
      const wrapped = Object.fromEntries(
        Object.entries(feeds).map(([k, v]) => [k, new ort.Tensor('int64', toInt64(v.data), v.dims)]),
      );
      const out = await session.run(wrapped);
      return out as Record<string, { data: Float32Array | number[]; dims: number[] }>;
    },
  };
}

export { defaultSessionFactory, defaultTokenizerFactory };

/**
 * 本批实际 padding 宽度 = min(上限, 本批最长序列)。
 * 2026-12-05 卡顿修复：原先固定 pad 到 maxLength（512），query 只有十几个 token 也要按 512 算，
 * 整批 65 条一律 512 → 单次召回 3.3 万 token 进模型（实测主进程 4 核打满 35s，/api/health 阻塞 >10s）。
 * 按批内真实长度 padding 后，短句批次的计算量与显存线性下降，语义完全不变（mask 仍按真实长度）。
 */
function padWidth(rows: number[][], maxLength: number): number {
  let w = 1;
  for (const r of rows) if (r.length > w) w = r.length;
  return Math.max(1, Math.min(maxLength, w));
}

function padMatrix(rows: number[][], width: number): { data: Int32Array; dims: number[] } {
  const data = new Int32Array(rows.length * width);
  rows.forEach((row, i) => data.set(row.slice(0, width), i * width));
  return { data, dims: [rows.length, width] };
}

/** mean pooling + L2 归一化；维度不一致直接报错，绝不截断/补零冒充模型输出 */
function poolAndNormalize(
  hidden: { data: Float32Array | number[]; dims: number[] },
  masks: number[][],
  dim: number,
  batch: number,
): number[][] {
  const [, seq, size] = hidden.dims;
  if (size !== dim) {
    throw new MemAgentError('E_VECTOR', `ONNX 输出维度 ${size} 与配置 ${dim} 不一致（勿截断冒充）`);
  }
  const out: number[][] = [];
  for (let b = 0; b < batch; b++) {
    const vec = Array.from({ length: dim }, () => 0);
    let count = 0;
    for (let t = 0; t < seq; t++) {
      if (!masks[b][t]) continue;
      count++;
      const base = (b * seq + t) * dim;
      for (let d = 0; d < dim; d++) vec[d] += Number(hidden.data[base + d] ?? 0);
    }
    if (!count) throw new MemAgentError('E_VECTOR', 'ONNX 注意力掩码全 0，无法 pooling');
    const norm = Math.sqrt(vec.reduce((a, v) => a + v * v, 0)) || 1;
    out.push(vec.map((v) => v / norm));
  }
  return out;
}

export class OnnxEmbeddingProvider implements EmbeddingProvider {
  readonly id: string;
  readonly dim: number;
  readonly local = true as const;
  private readonly opts: OnnxEmbeddingOptions;
  private init?: Promise<Runtime>;

  constructor(opts: OnnxEmbeddingOptions) {
    if (!Number.isInteger(opts.dim) || opts.dim <= 0) {
      throw new MemAgentError('E_VECTOR', `非法向量维度：${opts.dim}`);
    }
    this.opts = opts;
    this.dim = opts.dim;
    this.id = `onnx-${opts.modelId.split('/').pop()}-${opts.dim}`;
  }

  private async runtime(): Promise<Runtime> {
    this.init ??= this.build();
    try { return await this.init; } catch (e) { this.init = undefined; throw e; }
  }

  private async build(): Promise<Runtime> {
    const got = await resolveModelFiles(this.opts);
    const tokenizerJson = await readFile(got.files[this.opts.tokenizerFile ?? 'tokenizer.json'], 'utf8');
    const tokenizer = this.opts.tokenizerFactory
      ? await this.opts.tokenizerFactory(tokenizerJson)
      : await defaultTokenizerFactory(tokenizerJson);
    const session = this.opts.sessionFactory
      ? await this.opts.sessionFactory(got.files[this.opts.modelFile ?? 'onnx/model.onnx'])
      : await defaultSessionFactory(got.files[this.opts.modelFile ?? 'onnx/model.onnx'], this.opts.intraOpNumThreads);
    return { tokenizer, session };
  }

  async embed(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) return [];
    const { tokenizer, session } = await this.runtime();
    const maxLength = this.opts.maxLength ?? 128;
    // '' 是合法值（bge-m3 等模型不需要 query/passage 前缀），只有 undefined 才用缺省
    const prefix = this.opts.prefix !== undefined ? this.opts.prefix : 'query: ';
    const encoded = await Promise.all(texts.map(async (text) => {
      const e = await tokenizer.encode(`${prefix}${text}`);
      const ids = e.ids;
      const mask = e.attention_mask ?? ids.map(() => 1);
      return { ids, mask, type: e.type_ids ?? ids.map(() => 0) };
    }));
    const maxBatch = Math.max(1, this.opts.maxBatch ?? 8);
    // 长度分桶（2026-12-05 召回提速）：按 token 数升序分组，避免「一条长文把整批撑到上限」。
    // 真实记忆正文长度极不均（实测 16 条候选：10–384 token，5 条被截断在上限），
    // 原序分块让短句陪长文一起 pad 到 384 → 白算。分桶后同批宽度≈同批最长，实测 -31%；
    // 语义不变（每条独立推理，mask 仍按真实长度），输出按原下标回填。
    const order = encoded
      .map((_, i) => i)
      .sort((a, b) => encoded[a]!.ids.length - encoded[b]!.ids.length || a - b);
    const out: number[][] = Array.from({ length: encoded.length }, () => []);
    for (let i = 0; i < order.length; i += maxBatch) {
      // 每块推理前让出一次事件循环：Electron 主进程与本机 health 端口同线程，
      // 连续 session.run 会把 /api/health 拖过 3s 触发桌面壳误判离线（2026-12-05 实测 3.8–4.7s）。
      await new Promise<void>((resolve) => setImmediate(resolve));
      const idxs = order.slice(i, i + maxBatch);
      const chunk = idxs.map((k) => encoded[k]!);
      // 三个 feed 必须同宽：宽度按本批最长序列算一次，绝不各自 padding 造成维度不一致
      const width = padWidth(chunk.map((e) => e.ids), maxLength);
      const feeds = {
        input_ids: padMatrix(chunk.map((e) => e.ids), width),
        attention_mask: padMatrix(chunk.map((e) => e.mask), width),
        token_type_ids: padMatrix(chunk.map((e) => e.type), width),
      };
      const hidden = await session.run(feeds);
      const h = hidden.last_hidden_state ?? hidden.output_0 ?? Object.values(hidden)[0];
      if (!h) throw new MemAgentError('E_VECTOR', 'ONNX 未返回 hidden state');
      const vecs = poolAndNormalize(h, chunk.map((e) => e.mask), this.dim, chunk.length);
      vecs.forEach((v, j) => { out[idxs[j]!] = v; });
    }
    return out;
  }
}

export interface FallbackEmbeddingOptions {
  /** 默认仍 hash；显式 true 才尝试 ONNX */
  preferOnnx?: boolean;
  hashDim?: number;
  onnx?: OnnxEmbeddingOptions;
  /** 降级发生时的回调（供装配层写审计；本模块不伪造审计） */
  onFallback?: (reason: string) => void;
}

/**
 * 默认 hash、可选 ONNX 的装配入口。ONNX 首次失败后本进程永久降级 hash，
 * 不再反复下载/重试——避免每次召回都付一次失败代价。
 */
export function createEmbeddingProviderWithFallback(options: FallbackEmbeddingOptions = {}): EmbeddingProvider {
  const hash = createEmbeddingProvider(options.hashDim);
  if (!options.preferOnnx || !options.onnx) return hash;
  let onnx: OnnxEmbeddingProvider | null = new OnnxEmbeddingProvider(options.onnx);
  return {
    get id() { return onnx ? onnx.id : hash.id; },
    get dim() { return onnx ? onnx.dim : hash.dim; },
    local: true,
    async embed(texts: string[]) {
      if (onnx) {
        try { return await onnx.embed(texts); } catch (e) {
          const reason = String((e as Error)?.message ?? e);
          options.onFallback?.(reason);
          onnx = null;
        }
      }
      return hash.embed(texts);
    },
  };
}
