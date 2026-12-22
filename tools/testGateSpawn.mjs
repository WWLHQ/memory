/** R-13：test-gate 分片 watchdog（抽为独立模块，无顶层副作用可安全 import 测试）。 */
import { spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export const DEFAULT_ATTEMPT_TIMEOUT_MS = 20 * 60_000;

/**
 * R-13：单次尝试带 watchdog 超时——测试死循环/子进程不退出时强杀，门禁不再永久挂起。
 * cmd/baseArgs 可注入（测试用假命令验证 watchdog，不必真跑 vitest）。
 */
export function spawnVitest(args, timeoutMs = Number(process.env.MAM_TEST_GATE_ATTEMPT_TIMEOUT_MS) || DEFAULT_ATTEMPT_TIMEOUT_MS, cmd = process.execPath, baseArgs = []) {
  return new Promise((resolvePromise) => {
    const startedAt = Date.now();
    const child = spawn(cmd, [...baseArgs, ...args], {
      cwd: ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const watchdog = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL'); // Windows = TerminateProcess；Linux/macOS = SIGKILL
    }, timeoutMs);
    child.stdout?.on('data', (b) => { stdout = (stdout + b.toString()).slice(-8000); });
    child.stderr?.on('data', (b) => { stderr = (stderr + b.toString()).slice(-8000); });
    child.on('error', (e) => {
      clearTimeout(watchdog);
      resolvePromise({ exitCode: -1, stdout, stderr: `${stderr}\n${e.message}`, durationMs: Date.now() - startedAt, timedOut: false });
    });
    child.on('close', (code, signal) => {
      clearTimeout(watchdog);
      resolvePromise({
        exitCode: code === null ? -1 : code,
        signal: signal ?? null,
        stdout,
        stderr: timedOut ? `${stderr}\n[test-gate] 尝试超过 ${(timeoutMs / 60000).toFixed(0)} 分钟，已强杀进程（R-13 watchdog）` : stderr,
        durationMs: Date.now() - startedAt,
        timedOut,
      });
    });
  });
}

export { ROOT };
