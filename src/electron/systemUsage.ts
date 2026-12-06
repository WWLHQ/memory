// 首页运行状态卡的真实系统遥测：整机 CPU 与物理内存。
// CPU 用 os.cpus() 两次 tick 快照相减（短窗口），内存用 os.totalmem()/os.freemem()。
// 只做只读观测，不写审计、不改任何配置；采样失败如实返回 ok:false + 原因。

import os from 'node:os';
import type { SystemUsageSnapshot } from '../shared/systemUsage.ts';

export interface CpuTimesSample {
  idle: number;
  total: number;
}

interface CpuTimesLike {
  times: {
    user: number;
    nice: number;
    sys: number;
    idle: number;
    irq: number;
  };
}

/** 把 os.cpus() 的逐核累计 tick 合成总量（idle 也计入 total，便于算占比）。 */
export function cpuTimesFromCpus(cpus: CpuTimesLike[]): CpuTimesSample {
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    const t = cpu.times;
    idle += t.idle;
    total += t.user + t.nice + t.sys + t.idle + t.irq;
  }
  return { idle, total };
}

/** 两次 CPU tick 快照之间的整机使用率（0–100）；窗口内没有有效增量 → null（不补 0）。 */
export function cpuPctBetween(prev: CpuTimesSample, next: CpuTimesSample): number | null {
  const total = next.total - prev.total;
  const idle = next.idle - prev.idle;
  if (!(total > 0) || idle < 0 || idle > total) return null;
  return Math.round((1 - idle / total) * 1000) / 10;
}

function clampPct(n: number): number {
  return Math.min(100, Math.max(0, Math.round(n * 10) / 10));
}

function readCpuTimes(): CpuTimesSample {
  return cpuTimesFromCpus(os.cpus());
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 采样一次整机 CPU / 内存。
 * CPU 需要一个短窗口（默认 200ms）才能算出有意义的百分比；调用方按 5s 轮询即可。
 */
export async function sampleSystemUsage(sampleMs = 200): Promise<SystemUsageSnapshot> {
  const checkedAt = Date.now();
  try {
    const start = readCpuTimes();
    await sleep(Math.min(1000, Math.max(50, sampleMs)));
    const end = readCpuTimes();
    const cpuPct = cpuPctBetween(start, end);
    const memTotalBytes = os.totalmem();
    const memFreeBytes = os.freemem();
    const memUsedBytes = Math.max(0, memTotalBytes - memFreeBytes);
    const memPct = memTotalBytes > 0 ? clampPct((memUsedBytes / memTotalBytes) * 100) : null;
    return {
      ok: true,
      checkedAt: Date.now(),
      cpuPct,
      memUsedBytes,
      memTotalBytes,
      memPct,
      error: null,
    };
  } catch (e) {
    return {
      ok: false,
      checkedAt,
      cpuPct: null,
      memUsedBytes: null,
      memTotalBytes: null,
      memPct: null,
      error: (e as { message?: string })?.message ?? String(e),
    };
  }
}