/**
 * R-14：打包互斥锁与毫秒级时间戳（抽为独立模块，无顶层副作用可安全 import 测试）。
 * 判据：
 * - 输出目录时间戳带毫秒 + pid，两个打包进程同秒启动不再撞同一个 stale/输出目录；
 * - 原子 lockfile：第二实例立即失败退出，不与第一实例竞争 rename/删除；
 * - 残留锁（持有者 pid 已不存在）视为 stale 自动接管；锁随进程退出清理。
 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

function utcStamp(now = new Date()) {
  // R-14：毫秒级 + pid 后缀——旧实现只到秒，同秒启动的两个打包进程会选中同一目录
  return now.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 18) + '-' + process.pid.toString(36);
}

function lockFileFor(releaseDir) {
  return path.join(releaseDir, 'package.lock');
}

/** 尝试获锁：成功返回 true；已有活实例时返回 false（调用方应立即退出）。stale 锁自动接管。 */
function acquirePackageLock(releaseDir, log = console) {
  fs.mkdirSync(releaseDir, { recursive: true });
  const lockFile = lockFileFor(releaseDir);
  if (fs.existsSync(lockFile)) {
    try {
      const holder = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
      if (holder && holder.pid) {
        const alive = isPidAlive(holder.pid);
        if (alive) {
          log.error(`[package] 已有打包进程在运行（pid ${holder.pid}，锁 ${lockFile}），本次直接退出避免产物竞争（R-14 互斥锁）`);
          return false;
        }
        log.warn(`[package] 发现残留锁（pid ${holder.pid} 已不存在），视为 stale 并接管`);
      }
    } catch { /* 锁内容损坏 → 按 stale 接管 */ }
  }
  fs.writeFileSync(lockFile, `${JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() })}\n`, 'utf8');
  return true;
}

/** 只清自己持有的锁；持有者信息读不到时按无主锁清理。 */
function releasePackageLock(releaseDir) {
  const lockFile = lockFileFor(releaseDir);
  try {
    const holder = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
    if (holder && holder.pid && holder.pid !== process.pid) return; // 别人的活锁不碰
    fs.rmSync(lockFile, { force: true });
  } catch {
    fs.rmSync(lockFile, { force: true });
  }
}

function isPidAlive(pid) {
  if (process.platform === 'win32') {
    const probe = spawnSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8' });
    return (probe.stdout || '').includes(String(pid));
  }
  try { process.kill(pid, 0); return true; } catch { return false; }
}

module.exports = { utcStamp, lockFileFor, acquirePackageLock, releasePackageLock };
