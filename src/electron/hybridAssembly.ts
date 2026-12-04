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
import { BgeM3Int8Provider } from '../core/memagent/hybridProvider.ts';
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
  /** ONNX 推理截断长度；缺省 512（召回文本短句为主，512 够用且省 CPU 内存） */
  maxLength?: number;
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
    const onnx = new OnnxEmbeddingProvider({
      modelId: 'MahradHosseini/bge-m3-onnx-int8',
      files: BGE_MODEL_FILES,
      modelFile: 'model_quantized.onnx',
      localPath: opts.modelDir,
      dim: BGE_DIM,
      // bge-m3 不需要 query/passage 前缀（'' 是合法值，embed 里按 !== undefined 判）
      prefix: '',
      maxLength: opts.maxLength ?? 512,
    });
    const provider = new BgeM3Int8Provider({ dense: onnx, dim: BGE_DIM, onFallback: opts.onFallback });
    return { enabled: true, provider };
  } catch (e) {
    opts.onFallback?.(`hybrid 装配失败：${String((e as Error)?.message ?? e)}`);
    return undefined;
  }
}
