// 运行状态卡的遥测口径（主进程采样 → 渲染层展示）。
// 只回本软件全部进程（主进程 + 渲染 + GPU / utility）的 CPU / 内存读数；
// 采样失败或浏览器模式一律 ok:false + 原因，绝不拿 0 冒充读数。

export interface SystemUsageOk {
  ok: true;
  /** 采样完成时刻（epoch ms） */
  checkedAt: number;
  /** 本软件全部进程占整机 CPU 的百分比 0–100；本次采样窗口没有有效读数为 null */
  cpuPct: number | null;
  /** 本软件全部进程工作集字节数；本次没有有效进程读数时为 null */
  memUsedBytes: number | null;
  /** 整机物理内存总字节数（只作为占比分母） */
  memTotalBytes: number;
  /** 本软件工作集占整机内存的百分比 0–100；总量读不到时为 null */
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