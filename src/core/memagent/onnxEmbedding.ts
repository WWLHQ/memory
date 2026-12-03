// 阶段2a（2026-12-02）：本地 ONNX embedding provider。懒加载、依赖注入、可降级。
// 说明：本文件不改变默认召回行为；只有装配层显式 preferOnnx 时才尝试模型。
// 模型不可得（本地路径缺失 / 下载失败 / 依赖未装 / 推理失败）→ 包装层降级 hash，不阻塞内核启动。
import { readFile } from 'node:fs/promises';
import { MemAgentError } from './errors.ts';
import { resolveModelFiles, type ModelFetchOptions } from './modelFetch.ts';
import { createEmbeddingProvider } from './vector.ts';
import type { EmbeddingProvider } from './types.ts';

export interface EncodedInput {
  ids: number[];
  attention_mask?: number[];
  type_ids?: number[];
}

/** 最小 tokenizer 契约；真实现由 tokenizers 包提供，测试可注入 fake */
export interface TokenizerLike {
  encode(text: string): EncodedInput;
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
}

async function defaultTokenizerFactory(json: string): Promise<TokenizerLike> {
  const specifier = 'tokenizers';
  const mod = await import(specifier) as {
    Tokenizer?: { fromJSON(value: string): TokenizerLike };
  };
  if (!mod.Tokenizer) throw new Error('tokenizers 包未提供 Tokenizer.fromJSON');
  return mod.Tokenizer.fromJSON(json);
}

async function defaultSessionFactory(path: string): Promise<OnnxSessionLike> {
  const specifier = 'onnxruntime-node';
  const ort = await import(specifier) as {
    Tensor: new (type: string, data: Int32Array | BigInt64Array, dims: number[]) => unknown;
    InferenceSession: { create(path: string): Promise<{ run(feeds: Record<string, unknown>): Promise<unknown> }> };
  };
  const session = await ort.InferenceSession.create(path);
  return {
    async run(feeds) {
      const wrapped = Object.fromEntries(
        Object.entries(feeds).map(([k, v]) => [k, new ort.Tensor('int64', v.data, v.dims)]),
      );
      const out = await session.run(wrapped);
      return out as Record<string, { data: Float32Array | number[]; dims: number[] }>;
    },
  };
}

function padMatrix(rows: number[][], maxLength: number): { data: Int32Array; dims: number[] } {
  const data = new Int32Array(rows.length * maxLength);
  rows.forEach((row, i) => data.set(row.slice(0, maxLength), i * maxLength));
  return { data, dims: [rows.length, maxLength] };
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
      : await defaultSessionFactory(got.files[this.opts.modelFile ?? 'onnx/model.onnx']);
    return { tokenizer, session };
  }

  async embed(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) return [];
    const { tokenizer, session } = await this.runtime();
    const maxLength = this.opts.maxLength ?? 128;
    const prefix = this.opts.prefix ?? 'query: ';
    const encoded = texts.map((text) => {
      const e = tokenizer.encode(`${prefix}${text}`);
      const ids = e.ids;
      const mask = e.attention_mask ?? ids.map(() => 1);
      return { ids, mask, type: e.type_ids ?? ids.map(() => 0) };
    });
    const feeds = {
      input_ids: padMatrix(encoded.map((e) => e.ids), maxLength),
      attention_mask: padMatrix(encoded.map((e) => e.mask), maxLength),
      token_type_ids: padMatrix(encoded.map((e) => e.type), maxLength),
    };
    const out = await session.run(feeds);
    const hidden = out.last_hidden_state ?? out.output_0 ?? Object.values(out)[0];
    if (!hidden) throw new MemAgentError('E_VECTOR', 'ONNX 未返回 hidden state');
    return poolAndNormalize(hidden, encoded.map((e) => e.mask), this.dim, texts.length);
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
