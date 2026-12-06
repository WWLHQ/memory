// 首页运行状态卡的真实遥测：本软件全部进程的 CPU 与内存，不是整机。
// CPU / 内存取自 Electron app.getAppMetrics()：主进程 + 渲染进程 + GPU / utility 全部进程。
// CPU 百分比按 Electron 的「单核 100%」逐进程累加后除以逻辑核数，换算成占整机 CPU 的 0–100%；
// 内存取各进程 workingSetSize（KB）之和。只做只读观测，不写审计、不改配置；
// 采样失败如实返回 ok:false + 原因，绝不拿 0 冒充读数。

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

interface AppMetricLike {
  cpu?: { percentCPUUsage?: number };
  memory?: { workingSetSize?: number };
}

export interface AppUsageAggregate {
  /** 本软件全部进程占整机 CPU 的百分比；没有有效读数 → null */
  cpuPct: number | null;
  /** 本软件全部进程工作集字节数；没有有效读数 → null */
  workingSetBytes: number | null;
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

/**
 * 把 Electron app.getAppMetrics() 的逐进程读数合成「本软件」总量。
 * CPU：Chromium 的 percentCPUUsage 以单核 100% 计，累加后除以逻辑核数才是占整机比例。
 * 内存：workingSetSize 单位 KB，累加后换成字节。
 * 任一维度没有任何有效进程读数 → 该维度 null，不补 0。
 */
export function aggregateAppMetrics(metrics: AppMetricLike[], cpuCount: number): AppUsageAggregate {
  let cpuSum = 0;
  let cpuSeen = false;
  let memBytes = 0;
  let memSeen = false;
  for (const m of metrics) {
    const c = m.cpu?.percentCPUUsage;
    if (typeof c === 'number' && Number.isFinite(c) && c >= 0) {
      cpuSum += c;
      cpuSeen = true;
    }
    const w = m.memory?.workingSetSize;
    if (typeof w === 'number' && Number.isFinite(w) && w >= 0) {
      memBytes += w * 1024;
      memSeen = true;
    }
  }
  const cores = cpuCount > 0 ? cpuCount : 1;
  return {
    cpuPct: cpuSeen ? Math.round((cpuSum / cores) * 10) / 10 : null,
    workingSetBytes: memSeen ? memBytes : null,
  };
}

function clampPct(n: number): number {
  return Math.min(100, Math.max(0, Math.round(n * 10) / 10));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 采样一次本软件 CPU / 内存。
 * CPU 需要两次 getAppMetrics() 快照（第一次建立基线，默认窗口 200ms）才能算出百分比；
 * 调用方按 5s 轮询即可。
 */
export async function sampleSystemUsage(sampleMs = 200): Promise<SystemUsageSnapshot> {
  const checkedAt = Date.now();
  try {
    const electron = await import('electron');
    const app = (electron as { app?: { getAppMetrics?: () => AppMetricLike[] } }).app;
    if (!app?.getAppMetrics) throw new Error('Electron app.getAppMetrics 不可用');
    // 第一次调用只建立 CPU 基线（Electron 首次返回 0），不拿它当读数。
    app.getAppMetrics();
    await sleep(Math.min(1000, Math.max(50, sampleMs)));
    const metrics = app.getAppMetrics();
    const cpuCount = os.cpus().length;
    const agg = aggregateAppMetrics(metrics, cpuCount);
    const memTotalBytes = os.totalmem();
    const memPct = agg.workingSetBytes != null && memTotalBytes > 0
      ? clampPct((agg.workingSetBytes / memTotalBytes) * 100)
      : null;
    return {
      ok: true,
      checkedAt: Date.now(),
      cpuPct: agg.cpuPct,
      memUsedBytes: agg.workingSetBytes,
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