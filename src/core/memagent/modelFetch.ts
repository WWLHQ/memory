// 阶段2a（2026-12-02）：本地模型文件优先；缺失时按镜像列表一次性下载并做 SHA 校验。
// 决策边界（用户 2026-12-02 拍板）：优先 Local Path Override → 内置自动下载（国内镜像 + SHA 校验）
// → 下载失败抛错交给装配层降级 hash；本模块绝不静默接受未校验的文件，也不在启动时阻塞内核。
// 真源：specs/检索召回链路改造-设计方案-2026-12-02.md §四 / §九 阶段2。
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export interface ModelFetchOptions {
  /** 模型仓库 ID，如 Xenova/multilingual-e5-small */
  modelId: string;
  /** 需要就位的相对文件名，如 ['config.json', 'tokenizer.json', 'onnx/model.onnx'] */
  files: readonly string[];
  /** Local Path Override：用户指定目录优先，命中即不下载 */
  localPath?: string;
  /** 缓存目录；缺省 = <数据根>/models/<modelId>，由调用方注入实际路径 */
  cacheDir?: string;
  /** 显式 SHA256（relative file → hex）。未提供时从镜像 LFS 重定向地址提取并校验 */
  expectedSha256?: Readonly<Record<string, string>>;
  /** URL 模板，须含 {modelId} 与 {file}；按顺序尝试 */
  mirrors?: readonly string[];
  /** 注入式 fetch，便于离线测试；缺省用运行时全局 fetch */
  fetchImpl?: typeof fetch;
}

export interface ModelFetchResult {
  dir: string;
  /** relative file → 绝对路径 */
  files: Record<string, string>;
  source: 'local' | 'cache' | 'download';
  /** 通过 SHA 校验的文件列表 */
  verified: string[];
  /** 没有校验依据、按调用方选择放行的文件列表 */
  unverified: string[];
}

/** 国内优先、官方兜底；ModelScope 的 resolve 返回带 LFS oid 的 302 */
export const DEFAULT_MODEL_MIRRORS: readonly string[] = [
  'https://www.modelscope.cn/models/{modelId}/resolve/master/{file}',
  'https://hf-mirror.com/{modelId}/resolve/main/{file}',
  'https://huggingface.co/{modelId}/resolve/main/{file}',
];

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

/** Git LFS 的 oid 就是文件 SHA256，藏在 302 的 /lfs-objects/aa/bb/<rest> 路径里 */
export function sha256FromLfsLocation(location: string | null): string | null {
  if (!location) return null;
  const m = location.match(/\/lfs-objects\/([0-9a-f]{2})\/([0-9a-f]{2})\/([0-9a-f]+)/i);
  if (!m) return null;
  const sha = `${m[1]}${m[2]}${m[3]}`.toLowerCase();
  return /^[0-9a-f]{64}$/.test(sha) ? sha : null;
}

function mirrorUrl(template: string, modelId: string, file: string): string {
  return template.replaceAll('{modelId}', modelId).replaceAll('{file}', file);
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

async function downloadOne(
  opts: ModelFetchOptions,
  file: string,
  dest: string,
  fetchImpl: typeof fetch,
): Promise<string> {
  const mirrors = opts.mirrors?.length ? opts.mirrors : DEFAULT_MODEL_MIRRORS;
  const errors: string[] = [];
  for (const template of mirrors) {
    const url = mirrorUrl(template, opts.modelId, file);
    let expected = opts.expectedSha256?.[file]?.toLowerCase();
    try {
      // 先取 302 的 LFS 地址：它自带 oid（真 SHA），避免硬编码任何校验值。
      const head = await fetchImpl(url, { redirect: 'manual' });
      if (head.status >= 300 && head.status < 400) {
        const location = head.headers.get('location');
        expected ??= sha256FromLfsLocation(location) ?? undefined;
        if (!expected) throw new ModelFetchError(`镜像未提供可校验 SHA：${url}`);
        const res = await fetchImpl(location!, { redirect: 'follow' });
        if (!res.ok) throw new ModelFetchError(`下载失败 HTTP ${res.status}：${url}`);
        await mkdir(join(dest, '..'), { recursive: true });
        const tmp = `${dest}.tmp`;
        await writeFile(tmp, Buffer.from(await res.arrayBuffer()));
        const actual = sha256(await readFile(tmp));
        if (actual !== expected) {
          await unlink(tmp).catch(() => {});
          throw new ModelFetchError(`模型文件 SHA256 不匹配：${file}（期望 ${expected}，实得 ${actual}）`);
        }
        await rename(tmp, dest);
        return expected;
      }
      if (!head.ok) throw new ModelFetchError(`镜像不可用 HTTP ${head.status}：${url}`);
      if (!expected) throw new ModelFetchError(`镜像未提供可校验 SHA：${url}`);
      const buf = Buffer.from(await head.arrayBuffer());
      const actual = sha256(buf);
      if (actual !== expected) throw new ModelFetchError(`模型文件 SHA256 不匹配：${file}`);
      await mkdir(join(dest, '..'), { recursive: true });
      await writeFile(dest, buf);
      return expected;
    } catch (e) {
      errors.push(`${template}: ${String((e as Error)?.message ?? e)}`);
    }
  }
  throw new ModelFetchError(`模型下载失败 ${file}：${errors.join(' | ')}`);
}

/**
 * 解析模型文件目录：localPath → cacheDir → 镜像下载。
 * 只做文件就位与校验，不加载模型、不 import 任何推理依赖——失败由装配层降级 hash，不阻塞启动。
 */
export async function resolveModelFiles(opts: ModelFetchOptions): Promise<ModelFetchResult> {
  if (!opts.modelId || opts.files.length === 0) throw new ModelFetchError('modelId / files 不能为空');
  const fetchImpl = opts.fetchImpl ?? globalThis.fetch;
  if (!fetchImpl) throw new ModelFetchError('运行时没有 fetch，无法下载模型');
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
  // 2) 缓存命中：所有文件都在才复用，部分命中按缺失文件下载，不重下已校验文件。
  let hit = true;
  for (const file of opts.files) {
    const path = join(cacheDir, file);
    if (!(await exists(path))) { hit = false; missing.push(file); continue; }
    await verifyOrTrack(file, path, opts.expectedSha256?.[file]?.toLowerCase(), verified, unverified);
    paths[file] = path;
  }
  if (hit) return { dir: cacheDir, files: paths, source: 'cache', verified, unverified };

  // 3) 镜像下载（一次性；后续命中缓存不再出网）
  await mkdir(cacheDir, { recursive: true });
  for (const file of missing) {
    const dest = join(cacheDir, file);
    const sha = await downloadOne(opts, file, dest, fetchImpl);
    paths[file] = dest;
    verified.push(file);
    const i = unverified.indexOf(file);
    if (i >= 0) unverified.splice(i, 1);
    void sha;
  }
  return { dir: cacheDir, files: paths, source: 'download', verified, unverified };
}
