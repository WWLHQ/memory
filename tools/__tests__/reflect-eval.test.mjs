// S4-2/S4-3：评测执行器的可重复性与门槛落盘契约。
// 只验证 CLI 行为（退出码/数据集指纹/门槛判定），不复制 core 的门槛逻辑。
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import test from 'node:test';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

function runEval() {
  const out = execFileSync(process.execPath, [join(ROOT, 'tools/reflect-eval.mjs'), '--json'], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
  return JSON.parse(out);
}

test('S4：评测 CLI 可重复、可机器读取，80 条机械门槛通过', () => {
  const first = runEval();
  const second = runEval();
  assert.equal(first.metrics.total, 80);
  assert.equal(first.metrics.mechanical_pass, true);
  assert.equal(first.dataset_sha256, second.dataset_sha256, '同一份数据集两次指纹必须一致');
  assert.deepEqual(
    first.results.map((r) => [r.id, r.passed]),
    second.results.map((r) => [r.id, r.passed]),
    '两次运行的逐条结论必须一致（可 diff）',
  );
  // 人工评分没有真实模型/人工抽检时必须显式不可用，不能伪造通过
  assert.equal(first.metrics.manual_score, null);
  assert.equal(first.metrics.release_gate, 'blocked_manual_pending');
  assert.equal(first.provider_mode, 'scripted');
});
