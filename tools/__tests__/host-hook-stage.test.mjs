// 防漂移：hostHookInject.ts 注册的每个钩子，都必须有打包来源。
// 背景（2026-12-06）：Phase 3 新增 session_handoff.mjs 后，只改了注册表，
// 打包脚本仍只复制 4 个旧钩子，导致新端启动时把 handoff 标 degraded 而不注入。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const REGISTRY = join(ROOT, 'src/electron/hostHookInject.ts');
const BUILD = join(ROOT, 'tools/build-electron.cjs');
const HOOKS_DIR = join(ROOT, 'src/electron/host-hooks');

function registryTags() {
  const text = readFileSync(REGISTRY, 'utf8');
  return [...text.matchAll(/tag:\s*'([^']+\.mjs)'/g)].map((m) => m[1]);
}

function stagedNonRecallHooks() {
  const text = readFileSync(BUILD, 'utf8');
  const m = text.match(/const NON_RECALL_HOOKS\s*=\s*\[([\s\S]*?)\];/);
  assert.ok(m, 'build-electron.cjs 缺少 NON_RECALL_HOOKS');
  return [...m[1].matchAll(/'([^']+\.mjs)'/g)].map((x) => x[1]);
}

test('注册表里的每个钩子都有打包来源，且源脚本真实存在', () => {
  const registry = registryTags();
  const nonRecall = stagedNonRecallHooks();
  assert.ok(registry.includes('force_recall.mjs'), 'force_recall 必须仍在注册表');

  const covered = new Set([...nonRecall, 'force_recall.mjs']);
  const missing = registry.filter((tag) => !covered.has(tag));
  assert.deepEqual(missing, [], `打包脚本漏掉注册钩子：${missing.join(', ')}`);

  for (const tag of nonRecall) {
    assert.ok(existsSync(join(HOOKS_DIR, tag)), `缺少钩子源脚本：${tag}`);
  }
});

test('Phase 3 的 session_handoff.mjs 必须被显式打包', () => {
  assert.ok(registryTags().includes('session_handoff.mjs'));
  assert.ok(stagedNonRecallHooks().includes('session_handoff.mjs'));
  assert.ok(existsSync(join(HOOKS_DIR, 'session_handoff.mjs')));
});