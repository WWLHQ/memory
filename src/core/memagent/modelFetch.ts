// T3（2026-12-04）：模型文件解析——只做 localPath / cacheDir 的文件就位与 SHA 校验。
// 决策边界（用户 2026-12-03 拍板 + T3 收紧）：**运行时绝不下载模型（零出网红线）**——
// 「模型随包分发则不破，首次下载即破」（specs/reports/p1-6-7-8-reevaluation-2026-11-23.md）。
// 模型只能经安装包 extraResources（localPath 指向随包目录）或用户显式指定的本地目录提供；
// 找不到一律抛错，由装配层降级 hash，绝不静默出网。
// 真源：specs/检索召回方案-gpahal-bge-m3-int8-2026-12-03.md §五 / §六 modelFetch 行。
import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';

export interface ModelFetchOptions {
  /** 模型仓库 ID，如 MahradHosseini/bge-m3-onnx-int8（仅用于缓存目录命名与日志） */
  modelId: string;
  /** 需要就位的相对文件名，如 ['config.json', 'tokenizer.json', 'model_quantized.onnx'] */
  files: readonly string[];
  /** Local Path Override：用户指定目录优先（生产装配传随包 <resources>/models/<modelId>） */
  localPath?: string;
  /** 缓存目录；缺省 = <数据根>/models/<modelId>，由调用方注入实际路径 */
  cacheDir?: string;
  /** 显式 SHA256（relative file → hex）；镜像来源的 LFS oid 在构建期固化进随包清单 */
  expectedSha256?: Readonly<Record<string, string>>;
}

export interface ModelFetchResult {
  dir: string;
  /** relative file → 绝对路径 */
  files: Record<string, string>;
  source: 'local' | 'cache';
  /** 通过 SHA 校验的文件列表 */
  verified: string[];
  /** 没有校验依据、按调用方选择放行的文件列表 */
  unverified: string[];
}

export class ModelFetchError extends Error {
  readonly code = 'E_MODEL_FETCH';
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'ModelFetchError';
  }
}

function sha256(buf: Uint8Array): string {
  return createHash('sha256').update(buf).digest('hex');
}

async function exists(path: string): Promise<boolean> {
  try { await stat(path); return true; } catch { return false; }
}

async function verifyOrTrack(
  file: string,
  path: string,
  expected: string | undefined,
  verified: string[],
  unverified: string[],
): Promise<void> {
  if (!expected) { unverified.push(file); return; }
  const actual = sha256(await readFile(path));
  if (actual !== expected.toLowerCase()) {
    throw new ModelFetchError(`模型文件 SHA256 不匹配：${file}（期望 ${expected}，实得 ${actual}）`);
  }
  verified.push(file);
}

/**
 * 解析模型文件目录：localPath → cacheDir → 抛错（绝不下载）。
 * 只做文件就位与校验，不加载模型、不 import 任何推理依赖——失败由装配层降级 hash，不阻塞启动。
 */
export async function resolveModelFiles(opts: ModelFetchOptions): Promise<ModelFetchResult> {
  if (!opts.modelId || opts.files.length === 0) throw new ModelFetchError('modelId / files 不能为空');
  const verified: string[] = [];
  const unverified: string[] = [];
  const paths: Record<string, string> = {};
  const missing: string[] = [];

  // 1) Local Path Override：用户指定的本地路径优先，绝不下载、绝不覆盖。
  if (opts.localPath) {
    for (const file of opts.files) {
      const path = join(opts.localPath, file);
      if (!(await exists(path))) { missing.push(file); continue; }
      await verifyOrTrack(file, path, opts.expectedSha256?.[file]?.toLowerCase(), verified, unverified);
      paths[file] = path;
    }
    if (missing.length === 0) return { dir: opts.localPath, files: paths, source: 'local', verified, unverified };
    throw new ModelFetchError(`本地模型目录缺文件：${missing.join(', ')}（目录 ${opts.localPath}）`);
  }

  const cacheDir = opts.cacheDir;
  if (!cacheDir) throw new ModelFetchError('缺少 cacheDir（数据根未注入）');
  // 2) 缓存命中：所有文件都在才复用；任何缺失都不出网，如实抛错。
  let hit = true;
  for (const file of opts.files) {
    const path = join(cacheDir, file);
    if (!(await exists(path))) { hit = false; missing.push(file); continue; }
    await verifyOrTrack(file, path, opts.expectedSha256?.[file]?.toLowerCase(), verified, unverified);
    paths[file] = path;
  }
  if (hit) return { dir: cacheDir, files: paths, source: 'cache', verified, unverified };

  // 3) 零出网红线：缺文件绝不下载。模型必须随包分发或经 localPath 提供。
  throw new ModelFetchError(
    `模型文件缺失：${missing.join(', ')}（目录 ${cacheDir}）。`
    + '运行时禁止下载模型（零出网红线：模型随包分发则不破，首次下载即破）——'
    + '请重装应用或把模型文件放到 localPath 指定目录。',
  );
}
