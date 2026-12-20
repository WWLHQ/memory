// 备份域服务（批次159 QUAL-07：从 main.ts 抽出的「备份 / 数据根迁移 / 备份调度」域）
//
// 为什么用 init(deps) 而不是静态 import 全局路径：这些路径（USER_DATA / DB_PATH / L0_DB_PATH / L0_KEYRING_PATH /
// AUDIT_PATH / BACKUP_CFG_PATH / DATA_ROOT_POINTER）都在 bootstrap 里才赋值，本模块不反向依赖 main.ts（避免循环依赖），
// main.ts 在赋值后调用一次 initBackupService(...) 注入读取器；调用点保持原名不变。
// 不持有任何业务状态，除调度 ticker 外无模块级可变状态（测试可 resetBackupServiceForTests 清理）。
import { existsSync, readFileSync, writeFileSync, renameSync, copyFileSync } from 'node:fs';
import { copyFile, mkdir, readdir, stat, unlink } from 'node:fs/promises';
import { basename, dirname, join, normalize } from 'node:path';
import {
  BACKUP_PREFIX, backupTargetDir, backupTargetDirs, kindOfBackupName, planBackupFiles, selectBackupsToDelete, sortBackupsNewestFirst,
  type BackupKind,
} from './backupFiles.ts';
import { listAuditArchiveSources } from './auditArchiveBackup.ts';
import { clearDataRootMigrateFrom, migrateDataRoot, readDataRootPointer, samePath, type DataRootMigration } from './dataRoot.ts';
import { classifiedDir } from '../shared/dataLayout.ts';

export interface BackupServiceDeps {
  userData: () => string;
  dbPath: () => string;
  l0DbPath: () => string;
  l0KeyringPath: () => string;
  auditPath: () => string;
  configPath: () => string;
  dataRootPointer: () => string | null;
  mlog: (step: string, detail?: unknown) => void | Promise<void>;
  flushJournal: () => void;
  appendAudit: (record: never) => void | Promise<void>;
  relaunch: () => void;
}

let backupDeps: BackupServiceDeps | null = null;

/** bootstrap 在路径常量赋值完成后调用一次；之后所有备份函数才能读路径。 */
export function initBackupService(deps: BackupServiceDeps): void {
  backupDeps = deps;
}

/** 仅供测试：卸载注入并停掉调度 ticker。 */
export function resetBackupServiceForTests(): void {
  if (backupTicker) { clearInterval(backupTicker); backupTicker = null; }
  backupDeps = null;
}

function d(): BackupServiceDeps {
  if (!backupDeps) throw new Error('备份服务尚未初始化（initBackupService 未调用）');
  return backupDeps;
}

// ── §5 备份（记忆库管理页 P8 扩展）──────────────────────────────────────────
// 备份配置持久化于 userData/backup-config.json；
// 调度器每分钟 tick 一次，到用户设定时刻自动把 memories.db.json / memories.l0.json / l0-keyring.json
// 各复制一份到备份目录（前缀 memories- / meml0- / l0key- + 时间戳，各自保留最近 N 份）。批次37-D。
// 日志：backup:start / backup:auto-done / backup-auto-error → mlog（main.log）

export interface BackupConfig {
  enabled: boolean;
  dir: string;            // 备份位置（用户选定目录）；空 = 未设置（自动备份不触发，手动立即备份仍可用，落到 userData 下）
  /**
   * 批次58（首启向导「两个备份路径」）：分组专用目录，空 = 回落到 dir / 默认目录。
   * ledgerDir 收记忆库 + 审计账本，l0Dir 收原数据库 + 密钥环（密钥环必须跟原数据库一处，否则谁也解不开谁）。
   */
  ledgerDir?: string;
  l0Dir?: string;
  hour: number;          // 自动备份时刻 0-23
  minute: number;        // 0-59
  keepCount: number;     // 保留份数（默认 7）
  lastRun?: string;      // ISO 时间
  lastOk?: boolean;
}

/** 批次37-D：一次备份里每个落盘文件的回执（哪个库、叫什么、多大）——回执逐文件如实列出，缺哪个也说明缺哪个 */
export interface BackupFileReceipt {
  kind: BackupKind;
  name: string;
  size: number;
  /** 批次58：这份落到了哪个目录（两个备份路径时逐文件如实回执，不再假装只有一个目录） */
  dir?: string;
}

export function defaultBackupConfig(): BackupConfig {
  return { enabled: false, dir: '', hour: 3, minute: 0, keepCount: 7 };
}

/** 重启应用让新路径生效：给 IPC 响应留出发送时间 */
export function scheduleRelaunch(): void {
  setTimeout(() => {
    try {
      d().relaunch();
    } catch (e) {
      void d().mlog('backup:relaunch-failed', String((e as Error)?.message ?? e));
    }
  }, 400);
}

/**
 * 启动期执行数据根迁移（此时没有 storage/服务在写）：只复制白名单文件，目标已存在则跳过；
 * 全部成功才清除指针里的 migrateFrom，失败保留以便下次重试（不覆盖、不删除源）。
 */
export function applyDataRootMigration(): DataRootMigration | null {
  const pointerPath = d().dataRootPointer();
  if (!pointerPath) return null;
  const read = readDataRootPointer(pointerPath);
  if (read.status !== 'ok' || !read.pointer.migrateFrom) return null;
  const from = read.pointer.migrateFrom;
  if (samePath(from, d().userData())) {
    clearDataRootMigrateFrom(pointerPath);
    return null;
  }
  const report = migrateDataRoot(from, d().userData(), process.platform, { overwrite: read.pointer.migrateOverwrite === true });
  void d().mlog('data-root:migrate', {
    from: report.from, to: report.to, copied: report.copied, skipped: report.skipped,
    backedUp: report.backedUp, errors: report.errors, dbSource: report.dbSource,
  });
  if (report.errors.length === 0) clearDataRootMigrateFrom(pointerPath);
  else void d().mlog('data-root:migrate-incomplete', { errors: report.errors });
  return report;
}

/**
 * 旧版 P8「记忆库保存位置（dbDir）」已由全局数据根取代：若旧配置把库放在别处且新根尚无库，
 * 一次性导入该库，然后清掉 dbDir/pendingMove（其余备份配置保留）。
 */
export function importLegacyDbDir(): string | null {
  const cfgPath = d().configPath();
  const dbPath = d().dbPath();
  if (!cfgPath || !dbPath) return null;
  let raw: Record<string, unknown> | null = null;
  try {
    const parsed = JSON.parse(readFileSync(cfgPath, 'utf8')) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) raw = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!raw) return null;
  const legacyDbDir = typeof raw.dbDir === 'string' && raw.dbDir.trim() ? normalize(raw.dbDir.trim()) : '';
  const hadLegacy = !!legacyDbDir || raw.pendingMove !== undefined;
  let imported: string | null = null;
  if (legacyDbDir) {
    const src = join(legacyDbDir, 'memories.db.json');
    if (existsSync(src) && !samePath(src, dbPath) && !existsSync(dbPath)) {
      try {
        copyFileSync(src, dbPath);
        imported = src;
      } catch (e) {
        void d().mlog('data-root:legacy-db-dir-import-error', { from: src, error: String((e as Error)?.message ?? e) });
      }
    }
  }
  if (hadLegacy) {
    delete raw.dbDir;
    delete raw.pendingMove;
    try {
      const tmp = `${cfgPath}.tmp`;
      writeFileSync(tmp, JSON.stringify(raw, null, 2), 'utf8');
      renameSync(tmp, cfgPath);
    } catch (e) {
      void d().mlog('data-root:legacy-config-clean-error', String((e as Error)?.message ?? e));
    }
  }
  if (imported) void d().mlog('data-root:legacy-db-dir-imported', { from: imported, to: dbPath });
  return imported;
}

export function loadBackupConfig(): BackupConfig {
  const cfgPath = d().configPath(); // 未初始化属于接线错误：先于 try 抛出，不被「读配置失败回默认」吞掉
  try {
    const raw = existsSync(cfgPath) ? readFileSync(cfgPath, 'utf8') : '';
    if (!raw) return defaultBackupConfig();
    const parsed = JSON.parse(raw) as Partial<BackupConfig>;
    return { ...defaultBackupConfig(), ...parsed };
  } catch {
    return defaultBackupConfig();
  }
}

export function saveBackupConfig(cfg: BackupConfig): void {
  const cfgPath = d().configPath();
  const tmp = `${cfgPath}.tmp`;
  writeFileSync(tmp, JSON.stringify(cfg, null, 2), 'utf8');
  renameSync(tmp, cfgPath);
  void d().mlog('backup:config-saved', { enabled: cfg.enabled, dir: cfg.dir || '(default)', time: `${String(cfg.hour).padStart(2, '0')}:${String(cfg.minute).padStart(2, '0')}`, keep: cfg.keepCount });
}

/**
 * 批次37-D：双库备份的文件配方在 backupFiles.ts（纯函数 + 单测同一真源），这里只做落盘。
 * 批次41-A 起含审计账本：**只备记忆库不再等于备了审计**——审计搬出主库后是唯一一件「搬走了就不在老地方」的数据。
 * 归档目录 `audit-archive/` 不在这份配方里（轮转出的旧行仍在数据目录，从不删除），
 * 需要异地留存时请把数据目录整体纳入备份——这条边界写进 AGENTS §9 与手测报告，不假装备份覆盖了全量历史。
 */
export function backupPaths(): Record<BackupKind, string> {
  return {
    ledger: d().dbPath(),
    journal: `${d().dbPath()}.journal.jsonl`,
    l0: d().l0DbPath(),
    keyring: d().l0KeyringPath(),
    audit: d().auditPath(),
  };
}

/** 审计归档随 ledgerDir；只复制真实文件，不递归跟随符号链接。 */
export function auditArchiveBackupSources(): { src: string; name: string }[] {
  try {
    return listAuditArchiveSources(d().auditPath());
  } catch (e) {
    void d().mlog('backup:audit-archive-list-error', String((e as Error)?.message ?? e));
    return [];
  }
}

/** 按前缀滚动删除超出保留份数的旧备份（删除失败只忽略，不影响本次备份结果） */
export async function rotateBackups(backupDir: string, prefix: string, keepCount: number): Promise<void> {
  const names = await readdir(backupDir);
  for (const n of selectBackupsToDelete(names, prefix, keepCount)) {
    await unlink(join(backupDir, n)).catch(() => { /* ignore */ });
  }
}

/**
 * 执行一次备份（批次37-D 起双库 + 密钥环；批次41-A 起再加审计账本）：各自复制一份、
 * 各自按 keepCount 滚动，回执逐文件记录。缺哪个就如实说缺哪个——绝不只备记忆库就宣称"已备份"。
 * 审计是追加式文件，复制瞬间可能截到半行；读侧按行容错，不影响其余行（不为此加锁，备份不该阻塞写入）。
 */
export async function runBackupOnce(
  trigger: 'manual' | 'auto',
): Promise<{ ok: boolean; file?: string; files?: BackupFileReceipt[]; missing?: BackupKind[]; dirs?: string[]; error?: string }> {
  const cfg = loadBackupConfig();
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const fallbackDir = classifiedDir(d().userData(), 'backups');
  const usedDirs = backupTargetDirs(cfg, fallbackDir).map((dir) => dir.dir);
  const files: BackupFileReceipt[] = [];
  try {
    // P1-13：备份只复制 memories.db.json；先把增量日志压缩进快照，否则最近写入不在备份里。
    d().flushJournal();
    // flush 后若仍有新增写入，journal 会重新出现；配方同时保留主快照与 journal，避免漏掉这部分。
    const plan = planBackupFiles(ts, backupPaths(), (p) => existsSync(p));
    if (plan.files.length === 0) {
      return { ok: false, error: '记忆库、原数据库与审计账本都还不存在（尚未产生记忆）' };
    }
    for (const f of plan.files) {
      // 批次58：逐文件选目录（记忆库组 / 原数据库组各自一处），不再假设「所有备份都进同一个 dir」
      const dir = backupTargetDir(f.kind, cfg, fallbackDir);
      await mkdir(dir, { recursive: true });
      const target = join(dir, f.name);
      await copyFile(f.src, target);
      files.push({ kind: f.kind, name: f.name, size: (await stat(target)).size, dir });
      await rotateBackups(dir, BACKUP_PREFIX[f.kind], cfg.keepCount);
    }
    // 历史审计归档只增不删：按本轮备份时间建立子目录完整复制，不参与常规 keep 滚动。
    for (const a of auditArchiveBackupSources()) {
      const dir = backupTargetDir('audit', cfg, fallbackDir);
      const target = join(dir, `${ts}-audit-archive`, a.name);
      await mkdir(dirname(target), { recursive: true });
      await copyFile(a.src, target);
      files.push({ kind: 'audit', name: basename(target), size: (await stat(target)).size, dir });
    }
    cfg.lastRun = new Date().toISOString();
    cfg.lastOk = true;
    if (trigger === 'auto') saveBackupConfig(cfg); // 手动触发也更新 lastRun 但不重复写 config（幂等无妨）
    await d().appendAudit({
      request_id: `req_bk_${Date.now().toString(36)}`,
      action: 'memory_op',
      ts: Date.now(),
      project_id: 'P1',
      detail: {
        op: 'auto_backup', trigger, dir: usedDirs.join(' | '), dirs: usedDirs,
        files: files.map((f) => `${f.kind}:${f.name}`), missing: plan.missing, keep: cfg.keepCount,
        memories: Object.keys(storageSize()).length,
      },
    } as never);
    void d().mlog(`backup:${trigger}-done`, { files, missing: plan.missing, dirs: usedDirs });
    return { ok: true, file: files[0] ? join(files[0].dir ?? fallbackDir, files[0].name) : undefined, files, missing: plan.missing, dirs: usedDirs };
  } catch (e) {
    cfg.lastOk = false;
    void d().mlog(`backup:${trigger}-error`, String((e as Error)?.message ?? e));
    return { ok: false, error: String((e as Error)?.message ?? e) };
  }
}

/** 内存中记忆条数（备份审计用；轻量读，不走全量拷贝） */
export function storageSize(): Record<string, unknown> {
  try {
    const raw = readFileSync(d().dbPath(), 'utf8');
    const doc = JSON.parse(raw) as { memories?: Record<string, unknown> };
    return doc.memories ?? {};
  } catch {
    return {};
  }
}

/** 备份历史（批次37-D：三类文件合并列表，最近 20 份倒序；kind 说明这份是哪个库；批次58：跨两个目录合并） */
export async function listBackups(): Promise<{
  dir: string;
  dirs: string[];
  items: { name: string; time: string; size: number; kind: BackupKind; dir: string }[];
}> {
  const cfg = loadBackupConfig();
  const fallbackDir = classifiedDir(d().userData(), 'backups');
  const dirs = backupTargetDirs(cfg, fallbackDir).map((dir) => dir.dir);
  const items: { name: string; time: string; size: number; kind: BackupKind; dir: string }[] = [];
  for (const dir of dirs) {
    try {
      if (!existsSync(dir)) continue;
      for (const n of sortBackupsNewestFirst(await readdir(dir))) {
        const s = await stat(join(dir, n));
        items.push({ name: n, time: s.mtime.toISOString(), size: s.size, kind: kindOfBackupName(n) ?? 'ledger' as const, dir });
      }
    } catch {
      // 某个目录读不动（权限/掉盘）：其余目录照常列，不因此把整个历史说成空
      continue;
    }
  }
  items.sort((a, b) => (a.time < b.time ? 1 : a.time > b.time ? -1 : 0));
  return { dir: dirs[0] ?? fallbackDir, dirs, items: items.slice(0, 20) };
}

let backupTicker: NodeJS.Timeout | null = null;

/** 每分钟 tick：cfg.enabled 且当前 HH:mm 到达设定时刻且今日尚未跑过 → 自动备份 */
export function ensureBackupScheduler(): void {
  if (backupTicker) return;
  backupTicker = setInterval(() => {
    const cfg = loadBackupConfig();
    if (!cfg.enabled) return;
    const now = new Date();
    const hh = now.getHours(), mm = now.getMinutes();
    const dueNow = hh === cfg.hour && mm === cfg.minute;
    if (!dueNow) return;
    const today = now.toISOString().slice(0, 10);
    const ranToday = cfg.lastRun?.slice(0, 10) === today;
    if (ranToday) return;
    void d().mlog('backup:auto-due');
    void runBackupOnce('auto');
  }, 60_000);
  backupTicker.unref?.();
}
