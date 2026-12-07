// 通用原子写（2026-12-07）。
// 来源：把 FileStorage.persist 里「写 tmp → fsync → rename → 目录 fsync」抽成可复用函数，
// 供记忆库与跨 Agent 共享投影（share/store.ts）共用，避免两套手写时序各自漂移。
// 语义与 persist 原实现逐行等价：tmp 名仍为 `<path>.tmp`，目录 fsync 失败静默忽略。
import { chmodSync, closeSync, fsyncSync, openSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export interface AtomicWriteOptions {
  /** 仅显式传入时生效；不传则沿用 writeFileSync 默认权限（与 persist 行为一致） */
  mode?: number;
  /** 临时文件后缀，默认 '.tmp'；同目录多文件并写时可自定义避免互撞 */
  tmpSuffix?: string;
}

/**
 * 同步原子写：写临时文件 → fsync → rename → 目录 fsync。
 * 崩溃后读者只会看到「旧文件完整」或「新文件完整」，不会读到半截。
 */
export function atomicWriteFileSync(
  path: string,
  data: string | Buffer,
  opts: AtomicWriteOptions = {},
): void {
  const tmp = `${path}${opts.tmpSuffix ?? '.tmp'}`;
  if (typeof data === 'string') writeFileSync(tmp, data, 'utf8');
  else writeFileSync(tmp, data);

  // fsync 数据文件：避免 rename 已返回但页缓存未落盘，断电后得到 0 字节/截断文件
  const fd = openSync(tmp, 'r+');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }

  // 权限在 rename 前设定，避免「文件已可见但权限尚未收紧」的窗口
  if (opts.mode !== undefined) chmodSync(tmp, opts.mode);

  renameSync(tmp, path);

  // 目录 fsync 保证 rename 本身持久化（Windows 不支持打开目录 → 尽力而为）
  try {
    const dirFd = openSync(dirname(path), 'r');
    try {
      fsyncSync(dirFd);
    } finally {
      closeSync(dirFd);
    }
  } catch {
    // 平台不支持目录 fsync：忽略（文件级 fsync 已生效）
  }
}
