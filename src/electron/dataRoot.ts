// 数据根目录（批次6）：记忆库、采集游标、日志、MCP 令牌、备份配置等全部持久数据
// 统一挂在用户选定的目录下。引导指针固定放在 %APPDATA%\MultiAgent Memory\data-root.json，
// 不随 userData 漂移；主进程在 ready 前读指针并 app.setPath('userData', root)。
// 本模块只做纯文件操作，不依赖 electron，便于单测。
import {
  copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync,
  rmdirSync, statSync, unlinkSync, writeFileSync, type Dirent,
} from 'node:fs';
import { dirname, join, normalize, posix, win32 } from 'node:path';
import { AUDIT_FILE_NAME } from '../core/memagent/auditLog.ts';
import {
  DATA_SUBDIRS, DIR_PLACEMENT, FILE_PLACEMENT, LEGACY_LIBRARY_SUBDIR,
  classifiedDir, classifiedPath, subdirForFile,
} from '../shared/dataLayout.ts';

/** 默认数据目录名（安装包/便携包/开发态统一使用产品名目录） */
export const DATA_ROOT_DIR_NAME = 'MultiAgent Memory';
export const DATA_ROOT_POINTER_NAME = 'data-root.json';
export const DATA_ROOT_POINTER_VERSION = 1;
/**
 * 默认数据根盘符（2026-11-18 用户约定：打包安装后所有配置数据统一落 D 盘的 MultiAgent Memory 文件夹）。
 * 仅 Windows 生效；非 Windows 回退 appData 下的产品目录（跨平台仍能启动）。
 * 注意这是「默认位置」，用户仍可在首启向导/参数页改到任意绝对路径——默认 ≠ 锁定。
 */
export const DEFAULT_DATA_ROOT_DRIVE = 'D:';

/** 两个库及其附属文件的固定文件名（位置=目录，名字不由用户填，避免把库写到奇怪路径上） */
export const LEDGER_FILE_NAME = 'memories.db.json';
export const L0_FILE_NAME = 'memories.l0.json';
/** L0 密钥环与 L0 原数据库同目录：拆库后「恢复 L0」需要的两件东西必须放在一起 */
export const L0_KEYRING_FILE_NAME = 'l0-keyring.json';
const LEDGER_JOURNAL_FILE_NAME = `${LEDGER_FILE_NAME}.journal.jsonl`;

/**
 * 不在 FILE_PLACEMENT 中的旧根级数据：两库/密钥环/审计/增量日志跟随指针库目录，
 * app-shell 仍由调用方直接从数据根读取。其余文件全部由 FILE_PLACEMENT 派生，禁止另维护大名单。
 */
const ROOT_ONLY_MIGRATE_FILES = [
  LEDGER_FILE_NAME,
  L0_FILE_NAME,
  L0_KEYRING_FILE_NAME,
  AUDIT_FILE_NAME,
  LEDGER_JOURNAL_FILE_NAME,
  'app-shell.json',
] as const;

/**
 * 迁移逻辑文件名清单（保留旧导出名）。实际查找同时覆盖当前归类位置与旧根平铺，
 * 目标位置由 classifiedPath 决定；两库等指针文件仍先送到根，再由 main 的 adopt 流程送入所选库目录。
 */
export const DATA_ROOT_MIGRATE_FILES: readonly string[] = Object.freeze([
  ...new Set<string>([...ROOT_ONLY_MIGRATE_FILES, ...Object.keys(FILE_PLACEMENT)]),
]);

/**
 * 迁移逻辑目录名：backups/audit-archive 仍在根；其余由 DIR_PLACEMENT 派生（如 exports/memories-export）。
 *
 * 批次149（BUG-09）：`pending` 必须显式列在这里。它是**写入兜底队列**（pending-*.json + pending.key），
 * 属不可重建的用户数据；批次147 建目录时直接写死 `join(USER_DATA,'pending')` 且没进任何白名单，
 * 换数据根后队列原样留在旧根 → 未重放的写入在新根「凭空消失」（旧根还留着但没人再读）。
 * 它不在 DIR_PLACEMENT 里（落点就是 <根>/pending，不需要再套一层子目录），
 * 而 dataDirLocations 同时探测 `classifiedDir(root,dir)` 与 `join(root,dir)`，所以这一条即可覆盖老布局与目标布局。
 */
export const DATA_ROOT_MIGRATE_DIRS: readonly string[] = Object.freeze([
  ...new Set<string>(['backups', 'audit-archive', 'pending', ...Object.keys(DIR_PLACEMENT)]),
]);

/** 这些文件不参与 FILE_PLACEMENT 归类，但旧布局/默认布局可能位于 root/data。 */
const LIBRARY_FILE_NAMES = new Set([
  LEDGER_FILE_NAME,
  L0_FILE_NAME,
  L0_KEYRING_FILE_NAME,
  AUDIT_FILE_NAME,
  LEDGER_JOURNAL_FILE_NAME,
]);

function normalizePaths(paths: string[]): string[] {
  return [...new Set(paths.map((p) => normalize(p)))];
}

/** 迁移逻辑名是内部常量；即便映射对象被外部改坏，也绝不允许拼出 root 之外的路径。 */
function assertSafeMigrationName(name: string): void {
  if (!name || name === '.' || name === '..' || /[\\/\0:]/.test(name)) {
    throw new Error(`不安全的数据根迁移名称：${JSON.stringify(name)}`);
  }
}

/** 源/目标可能存在的位置：当前归类优先，其次旧根平铺；库文件再兼容默认 data/ 目录。 */
function dataFileLocations(root: string, fileName: string): string[] {
  assertSafeMigrationName(fileName);
  const sub = subdirForFile(fileName);
  if (sub && !Object.values(DATA_SUBDIRS).includes(sub)) {
    throw new Error(`不安全的数据根归类：${fileName} -> ${String(sub)}`);
  }
  return normalizePaths(LIBRARY_FILE_NAMES.has(fileName)
    ? [join(root, DATA_SUBDIRS.data, fileName), join(root, fileName)]
    : [classifiedPath(root, fileName), join(root, fileName)]);
}

function dataDirLocations(root: string, dirName: string): string[] {
  assertSafeMigrationName(dirName);
  const sub = dirName in DIR_PLACEMENT ? DIR_PLACEMENT[dirName] : null;
  if (sub && !Object.values(DATA_SUBDIRS).includes(sub)) {
    throw new Error(`不安全的数据目录归类：${dirName} -> ${String(sub)}`);
  }
  return normalizePaths([
    classifiedDir(root, dirName),
    join(root, dirName),
    ...(dirName === 'audit-archive' ? [join(root, DATA_SUBDIRS.data, dirName)] : []),
  ]);
}

function firstExistingPath(paths: string[]): string | undefined {
  return paths.find((p) => existsSync(p));
}

function firstExistingFile(paths: string[]): string | undefined {
  return paths.find((p) => {
    try { return statSync(p).isFile(); } catch { return false; }
  });
}

export interface DataRootPointer {
  version: number;
  root: string;
  /** 下次启动时先把该目录的数据复制到 root（不覆盖、不删除源；overwrite 时先备份目标同名文件） */
  migrateFrom?: string;
  /** 显式更改到已有数据的目录：目标同名文件先 .bak-<时间戳> 备份再覆盖 */
  migrateOverwrite?: boolean;
  /**
   * 批次37-B：L1–L6 记忆库所在目录（固定文件名 `memories.db.json`）。
   * 缺省=root（旧版指针没有这两个字段 → 首启向导会强制补齐，绝不静默当成「已配置」）。
   */
  ledgerDir?: string;
  /** 批次37-B：L0 原数据库所在目录（固定文件名 `memories.l0.json`，密钥环同目录） */
  l0Dir?: string;
  /** 批次37-B：首启向导是否走完（两库位置 + L0 管理密码 + 恢复卡已导出）；未走完每次都重新拦 */
  setupDone?: boolean;
  /**
   * 批次58：用户在向导里明确选了「不加精炼大模型」。
   * 只影响向导进度展示（「已跳过」而非「待完成」）与 finish 时的审计口径，**不改变**门禁——
   * 没接 LLM 时 L2–L5 精炼层本来就只停在 L1，这是既有事实，不是这里放水。
   */
  llmSkipped?: boolean;
  updatedAt: string;
}

export type DataRootPointerRead =
  | { status: 'missing' }
  | { status: 'corrupt'; error: string }
  | { status: 'ok'; pointer: DataRootPointer };

export interface DataRootSummary {
  dir: string;
  files: number;
  bytes: number;
  /** 最近一次数据修改时间（ISO）；无数据时为空串 */
  newest: string;
}

export interface DataRootMigration {
  from: string;
  to: string;
  copied: string[];
  skipped: string[];
  backedUp: string[];
  errors: { path: string; error: string }[];
  dbSource?: string;
}

/**
 * 默认数据根（2026-11-18 用户约定「统一落 D 盘」）：Windows 硬绑定
 * `D:\MultiAgent Memory`，非 Windows 回退 appData 下的产品目录。
 * 保留 appDataDir 入参只为跨平台回退与测试可注入；D 盘存在与否由启动期的
 * ensureDirWritable 校验，不在此处探测（纯函数、不碰 fs）。
 */
export function defaultDataRoot(appDataDir: string, platform: string = process.platform): string {
  if (platform === 'win32') return win32.join(DEFAULT_DATA_ROOT_DRIVE + '\\', DATA_ROOT_DIR_NAME);
  return join(normalize(appDataDir), DATA_ROOT_DIR_NAME);
}

/**
 * 引导指针路径固定放在 appData 下的产品目录，与默认数据根解耦（档1不搬指针）：
 * 硬绑定 D 盘后若指针也跟过去，老指针就读不到、升级用户会被误判首次启动。
 * 指针搬家属档3，届时单独迁移。
 */
export function dataRootPointerPath(appDataDir: string): string {
  return join(normalize(appDataDir), DATA_ROOT_DIR_NAME, DATA_ROOT_POINTER_NAME);
}

export function readDataRootPointer(file: string): DataRootPointerRead {
  if (!existsSync(file)) return { status: 'missing' };
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<DataRootPointer> | null;
    if (!parsed || typeof parsed !== 'object' || typeof parsed.root !== 'string' || !parsed.root.trim()) {
      return { status: 'corrupt', error: '缺少有效 root 字段' };
    }
    const migrateFrom = typeof parsed.migrateFrom === 'string' && parsed.migrateFrom.trim()
      ? normalize(parsed.migrateFrom.trim())
      : undefined;
    const dir = (v: unknown): string | undefined =>
      typeof v === 'string' && v.trim() ? normalize(v.trim()) : undefined;
    return {
      status: 'ok',
      pointer: {
        version: DATA_ROOT_POINTER_VERSION,
        root: normalize(parsed.root.trim()),
        ...(migrateFrom ? { migrateFrom } : {}),
        ...(parsed.migrateOverwrite === true ? { migrateOverwrite: true } : {}),
        ...(dir(parsed.ledgerDir) ? { ledgerDir: dir(parsed.ledgerDir) } : {}),
        ...(dir(parsed.l0Dir) ? { l0Dir: dir(parsed.l0Dir) } : {}),
        ...(parsed.setupDone === true ? { setupDone: true } : {}),
        ...(parsed.llmSkipped === true ? { llmSkipped: true } : {}),
        updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '',
      },
    };
  } catch (e) {
    return { status: 'corrupt', error: String((e as Error)?.message ?? e) };
  }
}

/** 原子写指针（tmp → rename），父目录不存在时创建 */
export function writeDataRootPointer(file: string, pointer: DataRootPointer): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(pointer, null, 2), 'utf8');
  try {
    renameSync(tmp, file);
  } catch (e) {
    try { unlinkSync(tmp); } catch { /* ignore */ }
    throw e;
  }
}

/** 迁移完成（无错误）后清除 migrateFrom/migrateOverwrite，避免每次启动重复扫描 */
export function clearDataRootMigrateFrom(file: string): boolean {
  const read = readDataRootPointer(file);
  if (read.status !== 'ok' || !read.pointer.migrateFrom) return false;
  const { root, ledgerDir, l0Dir, setupDone } = read.pointer;
  // 只清迁移源：批次37-B 的两库位置与向导完成标记必须原样留着，否则清一次游标就把用户退回向导
  writeDataRootPointer(file, {
    version: DATA_ROOT_POINTER_VERSION,
    root,
    ...(ledgerDir ? { ledgerDir } : {}),
    ...(l0Dir ? { l0Dir } : {}),
    ...(setupDone ? { setupDone } : {}),
    updatedAt: new Date().toISOString(),
  });
  return true;
}

export interface LibraryPaths {
  /** 数据根（指针 root，日志/账号/备份配置等其余数据仍落这里） */
  root: string;
  ledgerDir: string;
  l0Dir: string;
  ledger: string;
  l0: string;
  keyring: string;
  /**
   * 批次41-A：内核审计账本（追加式 JSONL）。跟记忆库同目录——审计记的就是「这条记忆发生了什么」，
   * 和可检索正文分开放会让人换目录时只带走一半证据。
   */
  audit: string;
}

/**
 * 指针 → 各数据文件的绝对路径（批次37-B 建，批次41-A 补审计账本）。
 * 旧版指针没有 ledgerDir/l0Dir 时都回落到 root——这是**兼容读取**，不是「向导可以跳过」：
 * 是否跳过向导由 isSetupComplete() 判，缺字段一律走向导。
 */
/** 老档2 布局（两库在 `<root>/databases`）→ 新布局（`<root>/data`）的搬迁报告 */
export interface LegacyLibraryMigrateReport {
  migrated: boolean;
  from?: string;
  to?: string;
  moved?: string[];
  /** 目标已有同名文件时旧件让位后的名字（绝不覆盖目标里的数据） */
  renamed?: string[];
  errors?: string[];
}

/**
 * 老布局判定：`<root>/databases`。
 * **必须搬走**——`databases` 是 Chromium 用户配置目录的保留名（数据根同时是 userData），
 * 启动时会被引擎整目录递归删除，Node 侧无任何调用痕迹（详见 shared/dataLayout.ts 顶部）。
 */
export function isLegacyLibraryDir(root: string, dir: string, platform: string = process.platform): boolean {
  if (!dir) return false;
  const n = normalize(dir);
  const base = (platform === 'win32' ? win32 : posix).basename(n);
  if (base.toLowerCase() !== LEGACY_LIBRARY_SUBDIR) return false;
  return samePath(dirname(n), root, platform);
}

/**
 * 启动早期把老布局的两库目录搬到 `data/` 并改写指针（同卷 rename，瞬时）。
 * 逐条目搬：目标已有同名文件时把**旧件**改名让位，绝不覆盖目标数据；
 * 任何一条搬不动都记进 errors（调用方必须落日志），仍然改写指针——
 * 因为老的 `databases/` 下一次启动必被 Chromium 删掉，留在原处等于等着丢。
 */
export function migrateLegacyLibraryDir(file: string, platform: string = process.platform): LegacyLibraryMigrateReport {
  const read = readDataRootPointer(file);
  if (read.status !== 'ok') return { migrated: false };
  const p = read.pointer;
  const root = normalize(p.root);
  const ledgerLegacy = isLegacyLibraryDir(root, p.ledgerDir ?? '', platform);
  const l0Legacy = isLegacyLibraryDir(root, p.l0Dir ?? '', platform);
  if (!ledgerLegacy && !l0Legacy) return { migrated: false };
  const report: LegacyLibraryMigrateReport = { migrated: true, moved: [], renamed: [], errors: [] };
  const targetDir = join(root, DATA_SUBDIRS.data);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const sources = new Set<string>();
  if (ledgerLegacy) sources.add(normalize(p.ledgerDir as string));
  if (l0Legacy) sources.add(normalize(p.l0Dir as string));
  report.from = [...sources].join('; ');
  report.to = targetDir;
  try {
    mkdirSync(targetDir, { recursive: true });
  } catch (e) {
    report.errors?.push(`创建 ${targetDir} 失败：${String((e as Error)?.message ?? e)}`);
    return report;
  }
  for (const src of sources) {
    let entries: Dirent[] = [];
    try {
      entries = readdirSync(src, { withFileTypes: true }) as Dirent[];
    } catch (e) {
      report.errors?.push(`读取 ${src} 失败：${String((e as Error)?.message ?? e)}`);
      continue;
    }
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const from = join(src, entry.name);
      let to = join(targetDir, entry.name);
      try {
        if (existsSync(to)) {
          to = `${to}.legacy-${stamp}`;
          report.renamed?.push(entry.name);
        }
        renameSync(from, to);
        report.moved?.push(entry.name);
      } catch (e) {
        report.errors?.push(`搬 ${entry.name} 失败：${String((e as Error)?.message ?? e)}`);
      }
    }
    try {
      if (readdirSync(src).length === 0) rmdirSync(src);
    } catch { /* 目录非空/被占用：留给下次，指针已指向新目录 */ }
  }
  try {
    writeDataRootPointer(file, {
      ...p,
      ledgerDir: ledgerLegacy ? targetDir : p.ledgerDir,
      l0Dir: l0Legacy ? targetDir : p.l0Dir,
      updatedAt: new Date().toISOString(),
    });
  } catch (e) {
    report.errors?.push(`改写指针失败：${String((e as Error)?.message ?? e)}`);
  }
  return report;
}

export function resolveLibraryPaths(pointer: Pick<DataRootPointer, 'root' | 'ledgerDir' | 'l0Dir'>): LibraryPaths {
  const root = normalize(pointer.root);
  const ledgerDir = pointer.ledgerDir ? normalize(pointer.ledgerDir) : root;
  const l0Dir = pointer.l0Dir ? normalize(pointer.l0Dir) : root;
  return {
    root,
    ledgerDir,
    l0Dir,
    ledger: join(ledgerDir, LEDGER_FILE_NAME),
    l0: join(l0Dir, L0_FILE_NAME),
    keyring: join(l0Dir, L0_KEYRING_FILE_NAME),
    audit: join(ledgerDir, AUDIT_FILE_NAME),
  };
}

/**
 * 首启向导是否已走完（批次37-B 的唯一门禁口径）。
 * 三个条件缺一不可：两库位置都显式指定过 + setupDone 为真。只设一个目录不算走完——
 * 这正是「升级也走强制向导」的落点：旧指针两个字段都没有，必然返回 false。
 */
export function isSetupComplete(pointer: Pick<DataRootPointer, 'root' | 'ledgerDir' | 'l0Dir' | 'setupDone'> | null): boolean {
  if (!pointer) return false;
  return Boolean(pointer.ledgerDir && pointer.l0Dir && pointer.setupDone === true);
}

/**
 * 批次41-H：首启向导是否强制打开的**主进程判定**收成纯函数（端壳 `main.ts` 的 `isWizardIncomplete`
 * 直接调用它，接线级测试据此覆盖「指针缺失 / 指针损坏 / 老指针没 setupDone → 一律进向导」）。
 * 入参是 `readDataRootPointer` 的结果：只有 `status==='ok'` 才取指针，其余（missing/corrupt）当 null，
 * 走 `isSetupComplete(null)=false` → 强制向导——升级老指针没有 `setupDone`，照样拦（批次37-B 拍板口径）。
 */
export function wizardRequired(read: DataRootPointerRead): boolean {
  return !isSetupComplete(read.status === 'ok' ? read.pointer : null);
}

/** 两库位置是否都已指定（向导第一段完成判据；setupDone 在第二段才置真） */
export function hasLibraryDirs(pointer: Pick<DataRootPointer, 'ledgerDir' | 'l0Dir'> | null): boolean {
  return Boolean(pointer?.ledgerDir && pointer?.l0Dir);
}

/** 目录是否已经有一份记忆库/原数据库（供向导如实显示「这里有 N 行」而不是让用户猜） */
export function libraryFileState(dir: string, fileName: string): { path: string; exists: boolean; bytes: number } {
  const path = join(dir, fileName);
  try {
    const s = statSync(path);
    return { path, exists: s.isFile(), bytes: s.isFile() ? s.size : 0 };
  } catch {
    return { path, exists: false, bytes: 0 };
  }
}

function pathApi(platform: string): typeof posix {
  return platform === 'win32' ? win32 : posix;
}

export function validateDataRootPath(raw: string, platform: string = process.platform): { ok: true; root: string } | { ok: false; error: string } {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!trimmed) return { ok: false, error: '目录不能为空' };
  const api = pathApi(platform);
  const root = api.normalize(trimmed);
  if (!api.isAbsolute(root)) return { ok: false, error: '必须选择绝对路径目录' };
  if (platform === 'win32' && root.startsWith('\\\\')) return { ok: false, error: '不支持网络共享（UNC）路径' };
  return { ok: true, root };
}

export function samePath(a: string, b: string, platform: string = process.platform): boolean {
  const api = pathApi(platform);
  const na = api.normalize(api.resolve(a));
  const nb = api.normalize(api.resolve(b));
  return platform === 'win32' ? na.toLowerCase() === nb.toLowerCase() : na === nb;
}

/** 目录可写性：先创建目录，再写/删探针文件（不依赖权限位判断） */
export function ensureDirWritable(dir: string): { ok: true } | { ok: false; error: string } {
  const probe = join(dir, `.write-probe-${process.pid}-${Date.now().toString(36)}`);
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(probe, '', { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    unlinkSync(probe);
    return { ok: true };
  } catch (e) {
    try { unlinkSync(probe); } catch { /* 探针可能未创建 */ }
    return { ok: false, error: String((e as Error)?.message ?? e) };
  }
}

export function hasAnyData(dir: string): boolean {
  if (!existsSync(dir)) return false;
  if (DATA_ROOT_MIGRATE_FILES.some((f) => firstExistingPath(dataFileLocations(dir, f)))) return true;
  return DATA_ROOT_MIGRATE_DIRS.some((d) => dataDirLocations(dir, d).some((candidate) => {
    try { return readdirSync(candidate).length > 0; } catch { return false; }
  }));
}

/** 统计已知数据文件/子目录（不含 data-root.json 指针） */
export function summarizeDataDir(dir: string): DataRootSummary {
  let files = 0;
  let bytes = 0;
  let newest = 0;
  const visit = (file: string): void => {
    try {
      const s = statSync(file);
      if (s.isDirectory()) {
        for (const entry of readdirSync(file, { withFileTypes: true })) visit(join(file, entry.name));
        return;
      }
      if (!s.isFile()) return;
      files += 1;
      bytes += s.size;
      newest = Math.max(newest, s.mtimeMs);
    } catch {
      /* 无权限/已删除：跳过 */
    }
  };
  for (const f of DATA_ROOT_MIGRATE_FILES) {
    const locations = dataFileLocations(dir, f);
    const src = firstExistingFile(locations);
    if (src) visit(src);
  }
  for (const d of DATA_ROOT_MIGRATE_DIRS) {
    for (const src of dataDirLocations(dir, d)) {
      try { if (statSync(src).isDirectory()) visit(src); } catch { /* 不存在/无权限：跳过 */ }
    }
  }
  return { dir: normalize(dir), files, bytes, newest: newest ? new Date(newest).toISOString() : '' };
}

/**
 * 探测旧数据位置：appData 下的默认产品目录（MultiAgent Memory）与旧目录（multi-agent-memory）。
 * 注意这里探测的是**历史落点**，不是 defaultDataRoot()——后者硬绑定 D 盘（新落点），
 * 拿它当候选会去读真实 D 盘，既污染测试也把「新默认根」误当旧迁移源。
 * 排除用户本次选定的目录；按最近修改时间倒序（最新者作为迁移源）。
 */
export function detectDataRoots(appDataDir: string, chosenRoot: string, platform: string = process.platform): DataRootSummary[] {
  const candidates = [join(normalize(appDataDir), DATA_ROOT_DIR_NAME), join(normalize(appDataDir), 'multi-agent-memory')];
  const seen = new Set<string>();
  const out: DataRootSummary[] = [];
  for (const dir of candidates) {
    const key = platform === 'win32' ? normalize(dir).toLowerCase() : normalize(dir);
    if (seen.has(key)) continue;
    seen.add(key);
    if (samePath(dir, chosenRoot, platform)) continue;
    if (!hasAnyData(dir)) continue;
    out.push(summarizeDataDir(dir));
  }
  return out.sort((a, b) => b.newest.localeCompare(a.newest) || b.bytes - a.bytes);
}

interface LegacyBackupConfig {
  dbDir?: unknown;
  pendingMove?: unknown;
  [k: string]: unknown;
}

function readJsonObject(file: string): LegacyBackupConfig | null {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as LegacyBackupConfig;
  } catch {
    return null;
  }
}

function copyDirMissing(src: string, dst: string, report: DataRootMigration, rel: string): void {
  if (!existsSync(src)) return;
  try {
    mkdirSync(dst, { recursive: true });
    for (const entry of readdirSync(src, { withFileTypes: true }) as Dirent[]) {
      const s = join(src, entry.name);
      const d = join(dst, entry.name);
      const r = `${rel}/${entry.name}`;
      if (entry.isDirectory()) { copyDirMissing(s, d, report, r); continue; }
      if (!entry.isFile()) continue;
      if (existsSync(d)) { report.skipped.push(r); continue; }
      try {
        copyFileSync(s, d);
        report.copied.push(r);
      } catch (e) {
        report.errors.push({ path: r, error: String((e as Error)?.message ?? e) });
      }
    }
  } catch (e) {
    report.errors.push({ path: rel, error: String((e as Error)?.message ?? e) });
  }
}

/**
 * 旧目录 → 新数据根：只复制白名单文件/目录（源绝不删除）。
 * 目标同名文件默认跳过；overwrite=true（显式更改到已有数据的目录）时先备份为 *.bak-<时间戳> 再覆盖。
 * 旧 backup-config.json 的历史 dbDir/pendingMove 已由全局数据根取代 → 复制时清空。
 * 旧版 dbDir 指向其它目录时，以该目录下的 memories.db.json 作为真实记忆库来源。
 */
export function migrateDataRoot(
  from: string,
  to: string,
  platform: string = process.platform,
  opts: { overwrite?: boolean } = {},
): DataRootMigration {
  const report: DataRootMigration = {
    from: normalize(from), to: normalize(to), copied: [], skipped: [], backedUp: [], errors: [],
  };
  if (samePath(from, to, platform)) {
    report.skipped.push('(same-path)');
    return report;
  }
  mkdirSync(to, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupCfgSrc = firstExistingFile(dataFileLocations(from, 'backup-config.json'));
  const legacyCfg = backupCfgSrc ? readJsonObject(backupCfgSrc) : null;
  const legacyDbDir = typeof legacyCfg?.dbDir === 'string' && legacyCfg.dbDir.trim() ? normalize(legacyCfg.dbDir.trim()) : '';
  for (const file of DATA_ROOT_MIGRATE_FILES) {
    let src = firstExistingFile(dataFileLocations(from, file)) ?? join(from, file);
    if (file === 'memories.db.json' && legacyDbDir) {
      const fromCfg = join(legacyDbDir, 'memories.db.json');
      if (existsSync(fromCfg)) { src = fromCfg; report.dbSource = fromCfg; }
    }
    if (!existsSync(src)) continue;
    // 两库/密钥环/审计/ journal 仍先到新根，由 bootstrap/adopt 按用户选择的库目录归位；
    // 其余文件严格按 dataLayout 放到 config/keys/accounts/logs/data，避免又写回旧平铺。
    const targetRelative = LIBRARY_FILE_NAMES.has(file) ? file : classifiedPath('', file);
    const dst = join(to, targetRelative);
    // 报告沿用旧白名单的逻辑名，避免既有日志/测试把路径变化误判为另一类文件。
    const reportName = file;
    // 旧版本可能已把归类文件写到目标根。默认同样视为冲突，不能因新目标为空就再复制一份，
    // 否则两个副本会让后续读取/钩子各看一份；overwrite 时两处旧副本都先备份。
    const legacyDst = join(to, file);
    // 不覆盖模式只看当前生效位置；旧平铺副本不能阻止把真实配置补迁到归类目录。
    // 覆盖模式才同时处理旧平铺副本，避免遗留旧值在人工回退时造成歧义。
    const conflictDsts = normalizePaths(opts.overwrite && subdirForFile(file) ? [dst, legacyDst] : [dst])
      .filter((p) => firstExistingFile([p]));
    if (conflictDsts.length > 0) {
      if (!opts.overwrite) { report.skipped.push(reportName); continue; }
      let backupFailed = false;
      for (const conflict of conflictDsts) {
        try {
          const backup = `${conflict}.bak-${stamp}`;
          renameSync(conflict, backup);
          report.backedUp.push(backup);
        } catch (e) {
          report.errors.push({ path: reportName, error: `备份目标文件失败：${String((e as Error)?.message ?? e)}` });
          backupFailed = true;
        }
      }
      if (backupFailed) continue;
    }
    try {
      mkdirSync(dirname(dst), { recursive: true });
      copyFileSync(src, dst);
      report.copied.push(reportName);
      if (file === 'backup-config.json') {
        const cfg = readJsonObject(dst);
        if (cfg) {
          delete cfg.dbDir;
          delete cfg.pendingMove;
          writeFileSync(dst, JSON.stringify(cfg, null, 2), 'utf8');
        }
      }
    } catch (e) {
      report.errors.push({ path: reportName, error: String((e as Error)?.message ?? e) });
    }
  }
  for (const dirName of DATA_ROOT_MIGRATE_DIRS) {
    const targetRelative = classifiedDir('', dirName) || dirName;
    for (const src of dataDirLocations(from, dirName)) {
      try { if (!statSync(src).isDirectory()) continue; } catch { continue; }
      copyDirMissing(src, join(to, targetRelative), report, targetRelative);
    }
  }
  return report;
}

/**
 * 换目录时把一个**子目录**逐文件补送到目标（目标同名不动、源绝不删）。
 * 批次41-A 用于 `audit-archive/`：归档里的旧审计行仍然要能在页面里查到，
 * 少送这个目录 = 「换了位置，历史审计凭空消失」，而审计是合规账本。
 */
export function adoptLibraryDirIntoPlace(
  fromDir: string,
  toDir: string,
  dirName: string,
): { copied: number; errors: string[] } {
  if (samePath(fromDir, toDir)) return { copied: 0, errors: [] };
  const report: DataRootMigration = {
    from: normalize(fromDir), to: normalize(toDir), copied: [], skipped: [], backedUp: [], errors: [],
  };
  copyDirMissing(join(fromDir, dirName), join(toDir, dirName), report, dirName);
  return { copied: report.copied.length, errors: report.errors.map((e) => `${e.path}: ${e.error}`) };
}
