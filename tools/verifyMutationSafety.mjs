/**
 * 变异验证辅助（R-12 崩溃安全恢复核心逻辑，独立成纯函数供单测与主脚本复用）。
 *
 * 崩溃安全模型：
 * - 写变异前先落 `<file>.mutation-backup`（原文）与 manifest（记录待恢复清单）；
 * - 正常结束在 finally 恢复并删除备份与 manifest；
 * - 若进程被 SIGKILL（finally 无法执行），下次启动先扫描 manifest，把残留变异
 *   从备份恢复——保证工作区不会永久留下变异代码。
 */
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const MANIFEST_NAME = 'verify-webchat-mutations.manifest.json';

/** 启动期崩溃恢复：扫描 manifest，把上次被杀残留的变异恢复为原文。返回恢复的文件数。 */
export function recoverPendingMutations(manifestDir) {
  const manifestPath = join(manifestDir, MANIFEST_NAME);
  if (!existsSync(manifestPath)) return 0;
  let entries;
  try {
    entries = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch {
    rmSync(manifestPath, { force: true });
    return 0;
  }
  if (!Array.isArray(entries)) {
    rmSync(manifestPath, { force: true });
    return 0;
  }
  let restored = 0;
  for (const entry of entries) {
    if (!entry || typeof entry.file !== 'string' || typeof entry.backup !== 'string') continue;
    if (!existsSync(entry.backup)) continue;
    writeFileSync(entry.file, readFileSync(entry.backup, 'utf8'), 'utf8');
    rmSync(entry.backup, { force: true });
    restored += 1;
  }
  rmSync(manifestPath, { force: true });
  return restored;
}

/** 注册一个变异：写备份 + manifest。返回备份路径。 */
export function registerMutation(file, original, manifestDir) {
  const backup = `${file}.mutation-backup`;
  writeFileSync(backup, original, 'utf8');
  writeFileSync(join(manifestDir, MANIFEST_NAME), JSON.stringify([{ file, backup }]), 'utf8');
  return backup;
}

/** 完成清理：恢复原文 + 删备份 + 删 manifest。 */
export function finishMutation(file, original, backup, manifestDir) {
  writeFileSync(file, original, 'utf8');
  rmSync(backup, { force: true });
  rmSync(join(manifestDir, MANIFEST_NAME), { force: true });
}

/**
 * R-12：spawnSync 结果分类——status=null（超时被杀/启动失败）不得当作「测试转红」，
 * 必须单列环境故障。返回 { kind: 'red'|'green'|'env' , detail }。
 */
export function classifySpawnResult(r) {
  if (r.error) return { kind: 'env', detail: `spawn 失败：${String(r.error.message ?? r.error)}` };
  if (r.status === null) {
    const why = r.signal ? `进程被信号终止（${r.signal}，多为超时强杀）` : 'status=null（超时/启动失败）';
    return { kind: 'env', detail: why };
  }
  return r.status === 0
    ? { kind: 'green', detail: `exit=0（测试仍绿，变异未生效）` }
    : { kind: 'red', detail: `exit=${r.status}（测试转红，变异按预期生效）` };
}

/** 供主脚本拼 manifest 目录：放在仓库 tools/ 下，与被测源码同盘可写。 */
export function manifestDirFor(scriptFile) {
  return dirname(scriptFile);
}
