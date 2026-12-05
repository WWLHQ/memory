// P2（2026-12-05）：dense 持久向量「全量预热」——把库里每条可召回正文的 bge-m3 向量提前铺进
// dense-vectors.sqlite.db，让召回只编码 query（候选全命中缓存）。
//
// 为什么需要它：候选正文长期不变，但召回时才现算 → 每次新 query 3–4s（hybrid 阶段 2.7–3.8s）。
// 铺满后新 query 的 hybrid 阶段只省下「16 条候选编码」，理论上回到 0.5–1s 量级。
//
// 三条硬约束（与 P1 同一口径）：
//  1. 幂等：缓存命中即跳过。跑两次的第二次 encoded=0，不做无谓推理。
//  2. 断点续跑：进度只由「缓存里有没有这条向量」体现，中断后再跑自动从缺口继续，
//     不需要额外的游标文件（进程崩在中途也不会留下半套状态）。
//  3. 不卡界面：分页读库 + 批间主动让出（sleepMs），推理本身在 worker 线程；
//     主进程只做 sqlite 读写（每批 8 行，微秒级）。
//
// 失败一律「跳过并记账」，绝不让一条坏正文拖垮整轮预热；连续失败达阈值才整体停止
// （多半是 worker 挂了/模型坏了，继续跑只是空转 40 分钟）。
import type { DenseVectorCache } from '../core/memagent/types.ts';

export interface DenseWarmupPageRow {
  mem_id: string;
  /** 正文；空串由本模块过滤（不编码空文本） */
  content: string;
}

export interface DenseWarmupOptions {
  /**
   * keyset 分页读取待预热正文：`after` 传上一页最后一条 mem_id（首页传空串），
   * 返回空数组即结束。分页由调用方用 `mem_id > after ORDER BY mem_id` 实现，
   * 预热期间新增条目落在游标之后就自然被扫到，落在之前留给下一轮（幂等，不会重复编码）。
   */
  loadPage(after: string, limit: number): Promise<DenseWarmupPageRow[]>;
  /** dense 真模型编码（调用方保证未降级；降级时 shouldStop 会让本模块停下） */
  embed(texts: string[]): Promise<number[][]>;
  /** 持久缓存：命中即跳过，编码结果写回——幂等与断点续跑的唯一依据 */
  cache: Pick<DenseVectorCache, 'get' | 'set'>;
  /** 每页条数，默认 200 */
  pageSize?: number;
  /** 每批送入模型的条数，默认 8（与 ONNX maxBatch 对齐，避免单批过长触发 worker 超时） */
  batchSize?: number;
  /** 批间让出时长（毫秒），默认 200——把 CPU 占用与界面交互错开 */
  sleepMs?: number;
  /** 进度回调最小间隔（毫秒），默认 30000；避免 700+ 批把日志写爆 */
  minProgressIntervalMs?: number;
  /** 连续失败批数达到该值即整体停止，默认 3 */
  maxConsecutiveFailures?: number;
  /** 停止信号（窗口关闭 / dense 已降级）：已完成部分保留，下轮继续 */
  shouldStop?(): boolean;
  /**
   * A 方案（2026-12-05）：每扫到一条可召回正文就回调一次，供装配层建
   * 「mem_id ↔ 正文」的索引映射（`dense_mem`），内存矩阵据此才能在 reload 时按 id 装载向量。
   *
   * 三条口径：
   *  - **同一正文挂多条记忆时每条都要回调**（正文去重只省编码，不省映射），
   *    所以本回调在 `seen` 判断**之前**执行；
   *  - **缓存命中（hits 分支）也要回调**：历史库可能只有 dense_vectors 行、没有 dense_mem 映射，
   *    只在编码时建映射会让这类库永远建不出索引（重启后 encoded 恒 0）；
   *  - 回调里抛错由本模块吞掉并计入 failed（索引是派生数据，不能反过来拖垮预热）。
   */
  onIndex?(row: { mem_id: string; content: string }): void;
  onProgress?(p: DenseWarmupProgress): void;
  /** 注入用（测试把 sleep 变 no-op，避免真等） */
  sleep?(ms: number): Promise<void>;
}

export interface DenseWarmupProgress {
  /** 已扫描条目数（含重复正文与空正文） */
  scanned: number;
  /** 去重后的非空正文数（累计） */
  unique: number;
  /** 本轮真正送入模型的条数 */
  encoded: number;
  /** 命中持久缓存而跳过的条数 */
  hits: number;
  /** 编码失败条数（未写缓存，下一轮自动重试） */
  failed: number;
  /** 已执行批数 */
  batches: number;
  elapsedMs: number;
}

export interface DenseWarmupReport extends DenseWarmupProgress {
  stopped: boolean;
  /** 停止原因（仅 stopped=true 时有值） */
  reason?: string;
}

const DEFAULT_PAGE_SIZE = 200;
const DEFAULT_BATCH_SIZE = 8;
const DEFAULT_SLEEP_MS = 200;
const DEFAULT_PROGRESS_MS = 30_000;
const DEFAULT_MAX_CONSECUTIVE_FAILURES = 3;

function defaultSleep(ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    // 不让预热定时器把进程吊住（主进程本就常驻，这里只是避免测试/退出时多等）
    (t as unknown as { unref?: () => void }).unref?.();
  });
}

/**
 * 执行一轮全量预热。返回统计；`stopped` 表示中途退出（原因见 `reason`）。
 * 本函数不抛错——所有失败都进 `failed` 计数与 `reason`，调用方按报表写日志即可。
 */
export async function runDenseWarmup(opts: DenseWarmupOptions): Promise<DenseWarmupReport> {
  const pageSize = Math.max(1, opts.pageSize ?? DEFAULT_PAGE_SIZE);
  const batchSize = Math.max(1, opts.batchSize ?? DEFAULT_BATCH_SIZE);
  const sleepMs = Math.max(0, opts.sleepMs ?? DEFAULT_SLEEP_MS);
  const progressMs = Math.max(0, opts.minProgressIntervalMs ?? DEFAULT_PROGRESS_MS);
  const maxFailures = Math.max(1, opts.maxConsecutiveFailures ?? DEFAULT_MAX_CONSECUTIVE_FAILURES);
  const sleep = opts.sleep ?? defaultSleep;

  const started = Date.now();
  const seen = new Set<string>();
  const stats = { scanned: 0, unique: 0, encoded: 0, hits: 0, failed: 0, batches: 0 };
  let consecutiveFailures = 0;
  let lastProgressAt = started;
  let stopped = false;
  let reason: string | undefined;

  const snapshot = (): DenseWarmupProgress => ({ ...stats, elapsedMs: Date.now() - started });
  const emit = (force = false): void => {
    const now = Date.now();
    if (!force && now - lastProgressAt < progressMs) return;
    lastProgressAt = now;
    opts.onProgress?.(snapshot());
  };

  let pending: string[] = [];

  /** 编码并落盘一批；失败只记账（不写缓存，下一轮自然重试） */
  const flush = async (): Promise<void> => {
    if (pending.length === 0) return;
    const batch = pending;
    pending = [];
    stats.batches += 1;
    try {
      const vecs = await opts.embed(batch);      // 条数不符 = 输出与输入错位，写进去就是给错误正文配错误向量，必须整批丢弃
      if (vecs.length !== batch.length) {
        throw new Error(`dense 输出条数 ${vecs.length} ≠ 输入 ${batch.length}`);
      }
      for (let i = 0; i < batch.length; i++) {
        const v = vecs[i];
        if (!Array.isArray(v) || v.length === 0) throw new Error(`第 ${i} 条向量为空`);
      }
      for (let i = 0; i < batch.length; i++) {
        opts.cache.set(batch[i]!, vecs[i]!);
        stats.encoded += 1;
      }
      consecutiveFailures = 0;
    } catch (e) {
      stats.failed += batch.length;
      consecutiveFailures += 1;
      if (consecutiveFailures >= maxFailures) {
        stopped = true;
        reason = `连续 ${consecutiveFailures} 批编码失败：${String((e as Error)?.message ?? e)}`;
      }
    }
  };

  let after = '';
  scan: while (true) {
    if (opts.shouldStop?.()) {
      stopped = true;
      reason ??= 'shouldStop';
      break;
    }
    let page: DenseWarmupPageRow[];
    try {
      page = await opts.loadPage(after, pageSize);
    } catch (e) {
      stopped = true;
      reason = `读库失败：${String((e as Error)?.message ?? e)}`;
      break;
    }
    if (page.length === 0) break;
    after = page[page.length - 1]!.mem_id;

    for (const row of page) {
      stats.scanned += 1;
      const text = (row.content ?? '').trim();
      if (text.length === 0) continue;
      // A 方案：映射先建——同一正文可能挂多条记忆，正文去重只省编码，不能省映射。
      // 缓存命中的行也走这里（历史库有向量、无映射，只靠编码分支会永远建不出索引）。
      if (opts.onIndex) {
        try {
          opts.onIndex({ mem_id: row.mem_id, content: text });
        } catch {
          stats.failed += 1; // 索引是派生数据：建映射失败只记账，不拖垮本轮预热
        }
      }
      if (seen.has(text)) continue; // 同一正文只编码一次（实测 8403 条压到 6014 条唯一）
      seen.add(text);
      stats.unique += 1;
      if (opts.cache.get(text) !== null) {
        stats.hits += 1;
        continue;
      }
      pending.push(text);
      if (pending.length < batchSize) continue;

      await flush();
      emit();
      if (stopped) break scan;
      if (sleepMs > 0) await sleep(sleepMs);
      if (opts.shouldStop?.()) {
        stopped = true;
        reason ??= 'shouldStop';
        break scan;
      }
    }

    if (pending.length > 0) {
      await flush();
      emit();
      if (stopped) break;
      if (sleepMs > 0) await sleep(sleepMs);
    }
    emit();
    // 不足一页说明已扫到尾（即使尾页全是空正文/重复，也没有下一页了）
    if (page.length < pageSize) break;
  }

  emit(true);
  const report: DenseWarmupReport = { ...snapshot(), stopped };
  if (reason !== undefined) report.reason = reason;
  return report;
}
