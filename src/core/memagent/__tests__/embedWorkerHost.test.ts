// 2026-12-05：worker 侧 embedding provider 的契约测试。
// 重点钉住三件事：① 结果按输入顺序原样返回；② 失败必须显式抛错（绝不空数组冒充成功）；
// ③ 超时必须终止 worker 并报错，不能无限挂起把召回卡死。
import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkerEmbeddingProvider } from '../embedWorkerHost.ts';

const dirs: string[] = [];
function makeWorker(body: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'embed-worker-'));
  dirs.push(dir);
  const file = join(dir, 'w.mjs');
  writeFileSync(file, body, 'utf8');
  return file;
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const OK = `
import { parentPort } from 'node:worker_threads';
parentPort.on('message', (m) => {
  if (m?.type === 'warm') { parentPort.postMessage({ type: 'warm-done' }); return; }
  parentPort.postMessage({ type: 'done', id: m.id, vectors: m.texts.map(() => [1, 0]) });
});
`;

const FAIL = `
import { parentPort } from 'node:worker_threads';
parentPort.on('message', (m) => { parentPort.postMessage({ type: 'error', id: m.id, message: '模型缺失' }); });
`;

const SILENT = `
import { parentPort } from 'node:worker_threads';
parentPort.on('message', () => { /* 故意不回包，模拟推理卡住 */ });
`;

describe('WorkerEmbeddingProvider：worker 隔离契约', () => {
  it('embed 往返：条数与顺序与输入逐位对齐', async () => {
    const p = new WorkerEmbeddingProvider({ workerPath: makeWorker(OK), onnx: { dim: 2, modelId: 'x/bge' } });
    try {
      const out = await p.embed(['a', 'b', 'c']);
      expect(out).toEqual([[1, 0], [1, 0], [1, 0]]);
      expect(p.dim).toBe(2);
      expect(p.id).toBe('onnx-worker-bge-2');
      expect(p.local).toBe(true);
    } finally {
      await p.close();
    }
  });

  it('空输入直接返回空数组，不起 worker', async () => {
    const p = new WorkerEmbeddingProvider({ workerPath: makeWorker(OK), onnx: { dim: 2 } });
    try {
      expect(await p.embed([])).toEqual([]);
    } finally {
      await p.close();
    }
  });

  it('worker 返回错误 → 显式抛错，绝不返回空向量冒充成功', async () => {
    const reasons: string[] = [];
    const p = new WorkerEmbeddingProvider({
      workerPath: makeWorker(FAIL), onnx: { dim: 2 }, onError: (r) => reasons.push(r),
    });
    try {
      await expect(p.embed(['a'])).rejects.toThrow('模型缺失');
    } finally {
      await p.close();
    }
  });

  it('超时 → 抛错并终止 worker（不无限挂起）', async () => {
    const reasons: string[] = [];
    const p = new WorkerEmbeddingProvider({
      workerPath: makeWorker(SILENT), onnx: { dim: 2 }, timeoutMs: 120, onError: (r) => reasons.push(r),
    });
    try {
      await expect(p.embed(['a'])).rejects.toThrow(/超时/);
      expect(reasons.some((r) => r.includes('超时'))).toBe(true);
      // 超时后按故障处理：再次调用必须立刻失败，不复活半死 worker
      await expect(p.embed(['a'])).rejects.toThrow(/已终止/);
    } finally {
      await p.close();
    }
  });

  it('非法维度在构造期即拒绝', () => {
    expect(() => new WorkerEmbeddingProvider({ workerPath: makeWorker(OK), onnx: { dim: 0 } })).toThrow(/非法向量维度/);
  });
});
