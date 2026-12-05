// 2026-12-05：worker 侧 embedding provider（主进程代理）。
// 目的：把 tokenizer + ONNX 推理搬到 worker_threads，主进程事件循环零阻塞 ——
// 实测修复前单次召回 /api/health 被拖到 >10s（桌面壳误判离线 + 界面卡假死）。
// 语义：对外与 OnnxEmbeddingProvider 等价（id/dim/local/embed），失败一律显式抛错，
// 绝不返回零向量或空数组冒充成功（上层 BgeM3Int8Provider 据此决定是否降级 hash）。
import { Worker } from 'node:worker_threads';
import type { EmbeddingProvider } from './types.ts';

export interface WorkerEmbeddingOptions {
  /** worker 脚本绝对路径（打包 = <dist-electron>/embed-worker.cjs） */
  workerPath: string;
  /** worker 内 OnnxEmbeddingProvider 的构造参数（仅可序列化字段） */
  onnx: Record<string, unknown>;
  /** 单次 embed 上限（ms）；超时即终止 worker 并抛错，绝不无限挂起 */
  timeoutMs?: number;
  /** 诊断回调（spawn 失败、崩溃、超时），供装配层写审计；本模块不伪造审计 */
  onError?: (reason: string) => void;
}

interface Pending {
  resolve: (vectors: number[][]) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/** 缺省单次上限：bge-m3 冷启动含模型加载，给足 180s（超时视为真故障） */
export const DEFAULT_WORKER_EMBED_TIMEOUT_MS = 180_000;

export class WorkerEmbeddingProvider implements EmbeddingProvider {
  readonly id: string;
  readonly dim: number;
  readonly local = true as const;
  private readonly opts: WorkerEmbeddingOptions;
  private worker?: Worker;
  private seq = 0;
  private readonly pending = new Map<number, Pending>();
  private dead = false;

  constructor(opts: WorkerEmbeddingOptions) {
    this.opts = opts;
    const dim = Number(opts.onnx.dim);
    if (!Number.isInteger(dim) || dim <= 0) throw new Error(`非法向量维度：${String(opts.onnx.dim)}`);
    this.dim = dim;
    const modelId = String(opts.onnx.modelId ?? 'onnx');
    this.id = `onnx-worker-${modelId.split('/').pop()}-${dim}`;
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    if (this.dead) throw new Error('embedding worker 已终止，拒绝复用');
    const w = new Worker(this.opts.workerPath, { workerData: this.opts.onnx });
    w.on('message', (msg: { type?: string; id?: number; vectors?: number[][]; message?: string }) => {
      if (!msg || typeof msg.type !== 'string') return;
      if (msg.type === 'warm-done' || msg.type === 'warm-error') {
        if (msg.type === 'warm-error') this.opts.onError?.(`worker 预热失败：${msg.message ?? ''}`);
        return;
      }
      const id = Number(msg.id);
      const slot = this.pending.get(id);
      if (!slot) return;
      this.pending.delete(id);
      clearTimeout(slot.timer);
      if (msg.type === 'done' && Array.isArray(msg.vectors)) slot.resolve(msg.vectors);
      else slot.reject(new Error(msg.message || 'embedding worker 返回未知错误'));
    });
    w.on('error', (e: Error) => this.failAll(`embedding worker 崩溃：${e?.message ?? e}`));
    w.on('exit', (code) => {
      if (this.pending.size > 0) this.failAll(`embedding worker 提前退出（code=${code}）`);
      this.worker = undefined;
    });
    this.worker = w;
    return w;
  }

  private failAll(reason: string): void {
    this.opts.onError?.(reason);
    for (const [, slot] of this.pending) {
      clearTimeout(slot.timer);
      slot.reject(new Error(reason));
    }
    this.pending.clear();
  }

  async embed(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) return [];
    const worker = this.ensureWorker();
    const id = ++this.seq;
    const timeoutMs = this.opts.timeoutMs ?? DEFAULT_WORKER_EMBED_TIMEOUT_MS;
    return await new Promise<number[][]>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        this.opts.onError?.(`embedding worker 超时（>${timeoutMs}ms）`);
        // 超时按故障处理：终止 worker 让下次重建，避免半死状态继续吃掉后续召回
        this.dead = true;
        void this.worker?.terminate();
        this.worker = undefined;
        reject(new Error(`embedding worker 超时（>${timeoutMs}ms）`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      worker.postMessage({ type: 'embed', id, texts });
    });
  }

  /** 可选预热（装配层在空闲期调用，把模型加载挪出首次召回） */
  warm(): void {
    try {
      this.ensureWorker().postMessage({ type: 'warm' });
    } catch (e) {
      this.opts.onError?.(`worker 预热未启动：${String((e as Error)?.message ?? e)}`);
    }
  }

  async close(): Promise<void> {
    this.dead = true;
    this.failAll('embedding worker 已关闭');
    const w = this.worker;
    this.worker = undefined;
    if (w) await w.terminate();
  }
}
