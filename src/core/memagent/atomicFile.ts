// 通用原子写（2026-12-07）。
// 来源：把 FileStorage.persist 里「写 tmp → fsync → rename → 目录 fsync」抽成可复用函数，
// 供记忆库与跨 Agent 共享投影（share/store.ts）共用，避免两套手写时序各自漂移。
// 语义与 persist 原实现逐行等价：tmp 名仍为 `<path>.tmp`，目录 fsync 失败静默忽略。
import { chmodSync, closeSync, fsyncSync, openSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';

export interface AtomicWriteOptions {
  /** 仅显式传入时生效；不传则沿用 writeFileSync 默认权限（与 persist 行为一致） */
  mode?: number;
  /** 临时文件后缀。RISK-04 起默认自动生成唯一后缀（pid+uuid+counter），显式传入则完全覆盖。 */
  tmpSuffix?: string;
}

/** RISK-04（2026-12-17）：进程内自增计数，配合 pid+uuid 保证并发/多进程同名路径写入不共用临时文件。 */
let tmpCounter = 0;
export function defaultTmpSuffix(path: string): string {
  tmpCounter += 1;
  return `.tmp-${process.pid}-${randomUUID()}-${tmpCounter}-${path.length}`;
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
  // RISK-04：默认唯一临时名，避免同路径并发写 / 多进程写时 tmp 互撞导致数据串写或读到半截。
  // 显式 tmpSuffix 仍向后兼容（完全覆盖）。
  const tmp = `${path}${opts.tmpSuffix ?? defaultTmpSuffix(path)}`;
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
