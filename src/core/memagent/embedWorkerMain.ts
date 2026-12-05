// 2026-12-05：embedding 推理 worker 入口（worker_threads）。
// 为什么需要它：tokenizer 编码 + ORT session.run + mean pooling 全在同一线程池里跑，
// 与 Electron 主进程共享 libuv 线程池 —— 实测单次召回把 /api/health 拖到 >10s 无响应
// （界面卡假死）。搬到独立 worker 线程后，主进程事件循环零阻塞，HTTP/IPC 照常响应。
// 约束：workerData 只收可序列化字段（函数工厂无法跨线程传，worker 内一律用默认工厂）。
import { parentPort, workerData } from 'node:worker_threads';
import { OnnxEmbeddingProvider } from './onnxEmbedding.ts';
import type { OnnxEmbeddingOptions } from './onnxEmbedding.ts';

interface EmbedRequest { type: 'embed'; id: number; texts: string[] }
interface WarmRequest { type: 'warm' }

const opts = workerData as OnnxEmbeddingOptions;
const provider = new OnnxEmbeddingProvider(opts);

function post(msg: unknown): void {
  parentPort?.postMessage(msg);
}

if (parentPort) {
  parentPort.on('message', (msg: EmbedRequest | WarmRequest) => {
    if (msg?.type === 'warm') {
      // 预热：把模型/ tokenizer 加载摊到空闲期，避免首次召回再付一次冷启动
      void provider.embed(['warmup']).then(
        () => post({ type: 'warm-done' }),
        (e: unknown) => post({ type: 'warm-error', message: String((e as Error)?.message ?? e) }),
      );
      return;
    }
    if (msg?.type !== 'embed') return;
    void provider.embed(msg.texts).then(
      (vectors) => post({ type: 'done', id: msg.id, vectors }),
      (e: unknown) => post({ type: 'error', id: msg.id, message: String((e as Error)?.message ?? e) }),
    );
  });
}
