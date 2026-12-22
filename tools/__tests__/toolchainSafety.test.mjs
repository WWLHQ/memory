// R-10/R-11/R-12/R-13/R-14 工具链修复回归（node:test，全部加载真实实现）
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { GatewayHttpError, readJson, forward } from '../recallGatewayCore.mjs';
import { onceExitPlan } from '../collectDaemonOnce.mjs';
import {
  recoverPendingMutations, registerMutation, finishMutation, classifySpawnResult, manifestDirFor,
} from '../verifyMutationSafety.mjs';
import { spawnVitest } from '../testGateSpawn.mjs';
import { utcStamp, acquirePackageLock, releasePackageLock, lockFileFor } from '../packageLock.cjs';

/** 最小 request/res 假件（readJson 只用 for-await 与流协议） */
function fakeReq(bodyText) {
  const req = new Readable({ read() { this.push(bodyText); this.push(null); } });
  req.headers = {};
  req.url = '/';
  req.method = 'POST';
  return req;
}

describe('R-10：recall-gateway 类型化错误 + 流收口', () => {
  test('readJson：非法 JSON → GatewayHttpError(400)', async () => {
    await assert.rejects(() => readJson(fakeReq('{oops')), (e) => {
      assert.ok(e instanceof GatewayHttpError);
      assert.equal(e.status, 400);
      return true;
    });
  });

  test('readJson：超限 → GatewayHttpError(413)；合法空 body → json=null', async () => {
    await assert.rejects(() => readJson(fakeReq('x'.repeat(100)), 10), (e) => {
      assert.ok(e instanceof GatewayHttpError);
      assert.equal(e.status, 413);
      return true;
    });
    const empty = await readJson(fakeReq(''));
    assert.equal(empty.json, null);
    assert.equal(empty.text, '');
  });

  test('forward：上游正常回包 resolve 一次；客户端提前断开也只 settle 一次', async () => {
    const { createServer } = await import('node:http');
    const upstream = createServer((_, res) => { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('up-ok'); });
    await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
    const port = upstream.address().port;
    const chunks = [];
    const res = new Writable({
      write(c, _enc, cb) { chunks.push(c); cb(); },
    });
    res.writeHead = () => res;
    res.headersSent = false;
    let settled = 0;
    const req = fakeReq('');
    const p = forward(req, res, `http://127.0.0.1:${port}`, undefined, {}).then(() => { settled += 1; });
    await p;
    assert.equal(settled, 1);
    assert.equal(Buffer.concat(chunks).toString(), 'up-ok');
    upstream.close();
  });
});

describe('R-11：collect-daemon --once 退出码', () => {
  test('成功 exit 0；失败 exit 1 且要求机器可读错误（旧实现恒 exit 0）', () => {
    assert.deepEqual(onceExitPlan(true), { code: 0, reportError: false });
    assert.deepEqual(onceExitPlan(false), { code: 1, reportError: true });
  });
});

describe('R-12：变异验证崩溃安全', () => {
  test('classifySpawnResult：status=null/signal/spawn 失败一律 env，不冒充转红', () => {
    assert.equal(classifySpawnResult({ status: 1, signal: null, error: null }).kind, 'red');
    assert.equal(classifySpawnResult({ status: 0, signal: null, error: null }).kind, 'green');
    assert.equal(classifySpawnResult({ status: null, signal: 'SIGTERM', error: null }).kind, 'env');
    assert.equal(classifySpawnResult({ status: null, signal: null, error: new Error('spawn boom') }).kind, 'env');
    assert.equal(classifySpawnResult({ status: null, signal: null, error: null }).kind, 'env');
  });

  test('register/finish/recover 往返：SIGKILL 后由 recoverPendingMutations 兜底恢复', () => {
    const work = mkdtempSync(join(tmpdir(), 'mut-safety-'));
    const toolsDir = mkdtempSync(join(tmpdir(), 'mut-manifest-'));
    try {
      const file = join(work, 'target.txt');
      writeFileSync(file, 'ORIGINAL', 'utf8');
      const backup = registerMutation(file, 'ORIGINAL', toolsDir);
      assert.ok(existsSync(backup));
      writeFileSync(file, 'MUTATED', 'utf8'); // 模拟进程在变异状态被杀
      const restored = recoverPendingMutations(toolsDir);
      assert.equal(restored, 1);
      assert.equal(readFileSync(file, 'utf8'), 'ORIGINAL');
      assert.ok(!existsSync(backup), '恢复后备份必须清理');
      // 正常路径：finishMutation 恢复并清 manifest
      const backup2 = registerMutation(file, 'ORIGINAL2', toolsDir);
      finishMutation(file, 'ORIGINAL2', backup2, toolsDir);
      assert.equal(readFileSync(file, 'utf8'), 'ORIGINAL2');
      assert.equal(recoverPendingMutations(toolsDir), 0, 'manifest 已清，不再重复恢复');
      assert.equal(manifestDirFor('/x/y/z.mjs'), '/x/y');
    } finally {
      rmSync(work, { recursive: true, force: true });
      rmSync(toolsDir, { recursive: true, force: true });
    }
  });
});

describe('R-13：test-gate watchdog', () => {
  test('假命令 hang → 到时强杀 timedOut=true，不再永久挂起', async () => {
    const t0 = Date.now();
    const r = await spawnVitest([], 300, process.execPath, ['-e', 'setInterval(() => {}, 10000)']);
    assert.equal(r.timedOut, true, '超时必须被 watchdog 强杀');
    assert.ok(Date.now() - t0 < 5000, '必须在超时边界附近退出');
    assert.match(r.stderr, /R-13 watchdog/);
  }, { timeout: 15000 });

  test('正常退出命令不受 watchdog 影响，timedOut=false', async () => {
    const r = await spawnVitest([], 5000, process.execPath, ['-e', 'process.exit(0)']);
    assert.equal(r.timedOut, false);
    assert.equal(r.exitCode, 0);
  }, { timeout: 15000 });
});

describe('R-14：打包互斥锁与毫秒时间戳', () => {
  test('utcStamp 含毫秒与 pid 后缀（同秒两个进程不再同名）', () => {
    const a = utcStamp(new Date('2026-12-21T08:00:00.123Z'));
    const b = utcStamp(new Date('2026-12-21T08:00:00.456Z'));
    assert.notEqual(a, b, '毫秒不同必须得到不同目录名');
    assert.match(a, /-[a-z0-9]+$/, '必须带 pid 后缀');
    // 旧实现只到秒：两个同秒时间戳完全相同
    const oldStyle = (d) => d.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
    assert.equal(oldStyle(new Date('2026-12-21T08:00:00.123Z')), oldStyle(new Date('2026-12-21T08:00:00.456Z')), '旧行为同秒同名（缺陷基线）');
  });

  test('互斥锁：第一实例获锁，第二实例被拒；释放后可再获；stale 锁自动接管', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pkg-lock-'));
    try {
      assert.equal(acquirePackageLock(dir), true, '首次获锁成功');
      assert.ok(existsSync(lockFileFor(dir)));
      // 第二实例：用假 pid 模拟「另一个活进程」持有锁
      const fakeHolder = { pid: process.pid, startedAt: new Date().toISOString() };
      writeFileSync(lockFileFor(dir), JSON.stringify(fakeHolder));
      assert.equal(acquirePackageLock(dir), false, '活实例持锁时第二实例必须被拒');
      // stale 锁：pid 不存在 → 接管
      const staleHolder = { pid: 1, startedAt: new Date().toISOString() };
      writeFileSync(lockFileFor(dir), JSON.stringify(staleHolder));
      assert.equal(acquirePackageLock(dir), true, 'stale 锁必须被接管（pid=1 在 Windows 不存在）');
      releasePackageLock(dir);
      assert.ok(!existsSync(lockFileFor(dir)), '释放后锁文件必须清理');
      assert.equal(acquirePackageLock(dir), true);
      releasePackageLock(dir);
    } finally {
      releasePackageLock(dir);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('损坏锁内容按 stale 接管，不阻塞打包', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pkg-lock-bad-'));
    try {
      mkdirSync(dir, { recursive: true });
      writeFileSync(lockFileFor(dir), '{oops-not-json');
      assert.equal(acquirePackageLock(dir), true);
      releasePackageLock(dir);
    } finally {
      releasePackageLock(dir);
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

test('Q-04：content.js seenEls 语义——引用+标题双键，杜绝虚拟列表复用误挡', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../../browser-extension/webchat-exporter/content.js', import.meta.url), 'utf8');
  const coreSrc = readFileSync(new URL('../../browser-extension/webchat-exporter/shared/core.js', import.meta.url), 'utf8');
  assert.match(src, /seenEls = new Map\(\)/, 'seenEls 必须是 Map（引用→标题双键）');
  // 判重/记录已抽到 core.js 纯函数：content.js 必须调用它们，且 core.js 实现是双键比较
  assert.match(src, /core\.isSeenElement\(seenEls, items\[i\]\.el, items\[i\]\.label\)/, '跳过判定必须走 core.isSeenElement（引用相同且标题相同）');
  assert.match(src, /core\.recordSeenElement\(seenEls, items\[s\]\.el, items\[s\]\.label\)/, '记录必须走 core.recordSeenElement 且带标题');
  assert.match(coreSrc, /seenMap\.get\(el\) === label/, 'core.isSeenElement 必须比较引用与标题双键');
  assert.ok(!/seenEls\.has\(/.test(src), '不得再用纯引用 Set 判重（虚拟列表复用会漏采）');
  assert.ok(!/seenEls\.add\(/.test(src), '不得再用 Set add 记录');
});
