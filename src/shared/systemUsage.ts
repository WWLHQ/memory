// 运行状态卡的系统遥测口径（主进程采样 → 渲染层展示）。
// 只回整机 CPU / 内存使用率；采样失败或浏览器模式一律 ok:false + 原因，绝不拿 0 冒充读数。

export interface SystemUsageOk {
  ok: true;
  /** 采样完成时刻（epoch ms） */
  checkedAt: number;
  /** 整机 CPU 使用率 0–100；本次采样窗口没有有效 tick 增量时为 null */
  cpuPct: number | null;
  /** 整机已用物理内存字节数 */
  memUsedBytes: number;
  /** 整机物理内存总字节数 */
  memTotalBytes: number;
  /** 整机内存使用率 0–100；总量读不到时为 null */
  memPct: number | null;
  error: null;
}

export interface SystemUsageFail {
  ok: false;
  checkedAt: number;
  cpuPct: null;
  memUsedBytes: null;
  memTotalBytes: null;
  memPct: null;
  error: string;
}

export type SystemUsageSnapshot = SystemUsageOk | SystemUsageFail;