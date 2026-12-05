// P2.5（2026-12-05）：dense 全量预热的对外状态契约（主进程维护真值，参数页只读展示）。
//
// 为什么单独成模块：主进程（写状态）与渲染层（读状态）必须共用同一份字段与同一套人话文案，
// 各写一套必然漂移（历史上「已解锁仍报未解锁」就是两套口径打架）。
//
// 铁律：这里只出现计数与状态，**不含正文、不含缓存指纹、不含路径**——
// 参数页要的是「跑到哪了」，不是排查用的原始数据。

export type DenseWarmupState =
  /** 未启用（开关关 / 模型缺 / 依赖失败 / 逃生阀 MAM_DENSE_WARMUP=0） */
  | 'disabled'
  /** 已排期，等待启动延迟结束（30s） */
  | 'pending'
  | 'running'
  /** 本轮跑完（含「本来就全命中」的二次运行） */
  | 'done'
  /** 中途停止或整轮失败（原因见 reason） */
  | 'error';

export interface DenseWarmupStatus {
  state: DenseWarmupState;
  /** 待预热的可召回条目总数（启动时查库得到的真实值；0 = 无法核算） */
  total: number;
  /** 已扫描条目数（含重复正文与空正文） */
  scanned: number;
  /** 去重后的非空正文数（累计） */
  unique: number;
  /** 本轮真正送进模型的条数 */
  encoded: number;
  /** 命中持久缓存而跳过的条数 */
  hits: number;
  /** 编码失败条数（未写缓存，下轮自动重试） */
  failed: number;
  /** 已执行批数 */
  batches: number;
  /** 已运行时长（毫秒） */
  elapsed_ms: number;
  /** 本轮开始时间（epoch 毫秒）；未开始为 null */
  started_at: number | null;
  /** 本轮结束时间（epoch 毫秒）；未结束为 null */
  finished_at: number | null;
  /** 停止/失败原因（人话），正常结束为 null */
  reason: string | null;
}

export const EMPTY_WARMUP_STATUS: DenseWarmupStatus = {
  state: 'disabled',
  total: 0,
  scanned: 0,
  unique: 0,
  encoded: 0,
  hits: 0,
  failed: 0,
  batches: 0,
  elapsed_ms: 0,
  started_at: null,
  finished_at: null,
  reason: null,
};

/** 进度百分比（0–100 整数）。分母不可核算时返回 0，由 UI 显示不确定进度而非伪造 100% */
export function warmupPercent(s: DenseWarmupStatus): number {
  if (!Number.isFinite(s.total) || s.total <= 0) return 0;
  const pct = Math.floor((s.scanned / s.total) * 100);
  return Math.max(0, Math.min(100, pct));
}

/** 是否该在参数页显示进度块：只有「运行中 / 排期中 / 异常停止」需要占位 */
export function shouldShowWarmup(s: DenseWarmupStatus): boolean {
  if (s.state === 'running' || s.state === 'pending') return true;
  // 跑完不打扰；失败或中途停止要留一条可见结果，用户才知道「为什么向量没铺满」
  return s.state === 'error';
}

/** 标题一行（人话，不出现字段名/英文状态码） */
export function warmupHeadline(s: DenseWarmupStatus): string {
  switch (s.state) {
    case 'running':
      return s.total > 0
        ? `正在空闲预热语义向量：${warmupPercent(s)}%（${s.scanned} / ${s.total} 条）`
        : `正在空闲预热语义向量：已处理 ${s.scanned} 条`;
    case 'pending':
      return '语义向量预热已排期，启动 30 秒后开始（不影响正常使用）';
    case 'done':
      return '语义向量预热已完成';
    case 'error':
      return s.reason ? `语义向量预热已停止：${s.reason}` : '语义向量预热已停止';
    default:
      return '语义向量预热未启用';
  }
}

/** 明细一行：只在运行中/停止时给出，避免「已完成」又铺一堆数字 */
export function warmupDetail(s: DenseWarmupStatus): string {
  const parts: string[] = [];
  if (s.unique > 0) parts.push(`唯一正文 ${s.unique} 条`);
  if (s.encoded > 0) parts.push(`本轮新编码 ${s.encoded} 条`);
  if (s.hits > 0) parts.push(`命中缓存 ${s.hits} 条`);
  if (s.failed > 0) parts.push(`失败 ${s.failed} 条（下轮自动重试）`);
  if (s.elapsed_ms > 0) parts.push(`已用 ${formatDuration(s.elapsed_ms)}`);
  return parts.join(' ｜ ');
}

/** 毫秒 → 「1 分 05 秒」/「19 分 05 秒」/「1 小时 02 分」 */
export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = total % 60;
  const pad = (n: number): string => String(n).padStart(2, '0');
  if (h > 0) return `${h} 小时 ${pad(m)} 分`;
  if (m > 0) return `${m} 分 ${pad(sec)} 秒`;
  return `${sec} 秒`;
}
