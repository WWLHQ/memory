// T4（2026-12-04）：hybrid 召回装配层——lazy 构造 bge-m3 int8 ONNX 双路 provider 并注入 MemAgent。
// 真源：specs/检索召回方案-gpahal-bge-m3-int8-2026-12-03.md §五「第一步 编码层」。
// 红线：
//  - 零出网：模型只从 localPath（随包 <resources>/models/bge-m3-int8 或 dev 构建机缓存）就位，
//    缺文件 → 如实返回 undefined（单路 hash 逐字不变），绝不下载。
//  - 不阻塞启动：构造只建对象不加载模型（OnnxEmbeddingProvider 首次 embed 才 build runtime）；
//    本模块自身任何异常都被吞成 undefined + onFallback 审计，内核照常 hash 启动。
//  - 主向量口径不变：BgeM3Int8Provider 只出现在 MemAgentOptions.hybrid，embedding 字段一字不写。
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { OnnxEmbeddingProvider } from '../core/memagent/onnxEmbedding.ts';
import { WorkerEmbeddingProvider } from '../core/memagent/embedWorkerHost.ts';
import { BgeM3Int8Provider } from '../core/memagent/hybridProvider.ts';
import { buildVectorFingerprint, createDenseVectorStore } from './denseVectorStore.ts';
import type { DenseMemIndex } from './denseMemIndex.ts';
import type { HybridRecallOptions } from '../core/memagent/types.ts';

/** 随包模型必需文件（models/bge-m3-int8/ 下，缺任一即视为未装配） */
export const BGE_MODEL_FILES = ['config.json', 'tokenizer.json', 'model_quantized.onnx'] as const;
/** bge-m3 dense 输出维度（config.json hidden_size） */
export const BGE_DIM = 1024;

export interface HybridAssemblyOptions {
  /** 模型目录：打包 = <resources>/models/bge-m3-int8；dev = <root>/models/bge-m3-int8 */
  modelDir: string;
  /** 总开关（T6 用户拍板：默认开）。false = 显式关闭，返回 undefined */
  enabled?: boolean;
  /** 降级/缺失审计回调（供主进程写 actions/audit；本模块不伪造审计内容） */
  onFallback?: (reason: string) => void;
  /**
   * ONNX 推理截断长度上限；缺省 256（2026-12-05 由 384 下调）。
   * 实际 padding 宽度由 onnxEmbedding 按批内最长序列动态计算，256 只是长文上界。
   * 现查（16 条真实正文）：384 → 256 使推理 3929ms → 2834ms（-28%），
   * 代价是超长正文只编码前 256 token（≈500 汉字）——记忆正文的关键信息集中在前段。
   */
  maxLength?: number;
  /**
   * worker 脚本绝对路径（打包 = <dist-electron>/embed-worker.cjs）。
   * 提供且文件存在 → 编码/推理在 worker_threads 内跑，主进程事件循环零阻塞；
   * 缺省或文件不存在（dev 未构建 worker 产物）→ 回退进程内推理，语义逐字不变。
   */
  workerPath?: string;
  /**
   * dense 向量持久缓存文件（2026-12-05 召回提速）。提供即启用：
   * 命中正文向量直接复用，跳过 ONNX 推理；缺省/构造失败 = 不缓存（语义不变，只是慢）。
   */
  vectorCachePath?: string;
  /** 每批编码诊断（编码条数/内存命中/落盘命中），供装配层写动作日志 */
  onStats?: (s: { total: number; encoded: number; memoryHits: number; persistHits: number }) => void;
  /**
   * A 方案（2026-12-05）：把常驻向量索引交出去，供主进程在「预热完成 / 写入变更」后
   * `reload()` 与 `ensure/drop`。内核侧只通过 `denseScan` 同步扫描，不认识这个对象。
   * 未配 vectorCachePath 时不回调（无索引）。
   */
  onIndexReady?: (index: DenseMemIndex) => void;
}

/**
 * 构造 hybrid 注入项；任何不满足条件（开关关 / 模型缺文件 / 依赖加载失败）都返回
 * undefined——调用方照旧单路 hash，行为与改造前逐字一致。
 */
export function createHybridRecallOptions(opts: HybridAssemblyOptions): HybridRecallOptions | undefined {
  if (opts.enabled === false) return undefined;
  try {
    const missing = BGE_MODEL_FILES.filter((f) => !existsSync(join(opts.modelDir, f)));
    if (missing.length > 0) {
      opts.onFallback?.(`hybrid 未装配：模型缺文件 ${missing.join(', ')}（目录 ${opts.modelDir}）`);
      return undefined;
    }
    // 只建对象不加载模型：首次 embed 才 resolveModelFiles + import('tokenizers'/'onnxruntime-node')。
    // 动态 import 从本文件编译产物（dist-electron/main.cjs）向上解析 node_modules——
    // 打包态命中 dist-electron/node_modules（build-electron.cjs 复制的子树），dev 命中项目根。
    const onnxOpts = {
      modelId: 'MahradHosseini/bge-m3-onnx-int8',
      files: [...BGE_MODEL_FILES],
      modelFile: 'model_quantized.onnx',
      localPath: opts.modelDir,
      dim: BGE_DIM,
      // bge-m3 不需要 query/passage 前缀（'' 是合法值，embed 里按 !== undefined 判）
      prefix: '',
      maxLength: opts.maxLength ?? 256,
    };
    // 优先 worker 隔离（2026-12-05）：进程内推理会把主进程事件循环拖死，
    // 实测召回期间 /api/health >10s 无响应（桌面壳判离线 + 界面卡假死）。
    const useWorker = Boolean(opts.workerPath && existsSync(opts.workerPath));
    const dense = useWorker
      ? new WorkerEmbeddingProvider({ workerPath: opts.workerPath!, onnx: { ...onnxOpts }, onError: opts.onFallback })
      : new OnnxEmbeddingProvider(onnxOpts);
    // 持久向量缓存：纯派生数据，构造失败返回 null（继续走模型，不降级、不阻塞）。
    // P1（2026-12-05）：key 必须绑「编码口径指纹」（模型 + dim + maxLength + prefix），
    // 换模型/改截断/改前缀 → 指纹变 → 旧向量整表作废，绝不让旧口径向量被当命中。
    const denseCache = opts.vectorCachePath
      ? createDenseVectorStore(
        opts.vectorCachePath,
        undefined,
        buildVectorFingerprint({
          modelId: onnxOpts.modelId,
          dim: onnxOpts.dim,
          maxLength: onnxOpts.maxLength,
          prefix: onnxOpts.prefix,
        }),
      )
      : null;
    const provider = new BgeM3Int8Provider({
      dense,
      dim: BGE_DIM,
      onFallback: opts.onFallback,
      ...(denseCache ? { denseCache } : {}),
      ...(opts.onStats ? { onStats: opts.onStats } : {}),
    });
    // 预热：把模型加载（约 2.4s）挪到启动空闲期，避免首次召回多付一次冷启动。
    const warmable = dense as { warm?: () => void };
    const warm = typeof warmable.warm === 'function' ? () => warmable.warm!() : undefined;
    // P2（2026-12-05）：持久向量预热的低层件。只暴露编码与缓存读写，分页遍历留在主进程
    // （内核不知道 dense-vectors.sqlite.db 在哪；装配层也不知道记忆库怎么翻页）。
    const denseWarmup = denseCache
      ? {
        embed: (texts: string[]) => dense.embed(texts),
        get: (text: string) => denseCache.get(text),
        set: (text: string, vec: number[]) => denseCache.set(text, vec),
        cacheRows: () => denseCache.count,
        // 降级后 provider 自己会切 hash，届时写进缓存的就不是 bge-m3 向量了 → 立即停。
        denseAlive: () => provider.denseEnabled,
      }
      : undefined;
    // A 方案（2026-12-05）：全库语义扫描——把「query 的 bge-m3 向量 vs 全库已编码向量」
    // 交给内核当粗排保底相关度。降级（provider 已切 hash）时返回空 Map 表示「本口径不可用」，
    // 内核据此整段回退 hash 余弦，不会把两种量纲的余弦混着排序。
    const denseScan = denseCache
      ? (queryDense: number[]): Map<string, number> =>
        (provider.denseEnabled ? denseCache.memIndex.scan(queryDense) : new Map<string, number>())
      : undefined;
    if (denseCache) {
      try { opts.onIndexReady?.(denseCache.memIndex); } catch { /* 索引交不出去不影响召回 */ }
    }
    return {
      enabled: true,
      provider,
      ...(warm ? { warm } : {}),
      ...(denseWarmup ? { denseWarmup } : {}),
      ...(denseScan ? { denseScan } : {}),
    };
  } catch (e) {
    opts.onFallback?.(`hybrid 装配失败：${String((e as Error)?.message ?? e)}`);
    return undefined;
  }
}
