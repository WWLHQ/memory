// FileStorage（§5.3）：桌面/CLI 本地库 = P0 主源（零依赖，纯文件系统，无 node:sqlite）。
// 与 SqliteStorage 接口同构：完整记忆对象以 JSON 落盘（原子写，单文件单进程安全）。
// 设计取舍：
//   · 不引入 node:sqlite（Electron 34 打包后运行时缺该内置模块，双击即崩）→ 纯 fs 实现，安装包零外部依赖。
//   · 单文件 <userData>/memories.db.json + 同步原子写（写 tmp → rename）保证崩溃一致性；
//     桌面壳为单进程主源，无并发写竞争，故不需 WAL/锁。
//   · 与 SqliteStorage 相同的方法签名 + 测试辅助（size/close），可被同一套测试消费（见 __tests__）。
//   · 批次41-A：审计不再落在这个文件里，改由 auditLog.ts 的追加式 JSONL 承载——
//     每追加一条审计不再等于「整库 stringify + fsync + rename」（评审 P1-5 的写放大）。
import { existsSync, readFileSync, writeFileSync, renameSync, mkdirSync, openSync, fsyncSync, closeSync, unlinkSync, statSync, linkSync, copyFileSync, truncateSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { L0Blob, L0BlobStore, L0BlobMeta } from './l0Store.ts';
import { isSealedL0 } from './l0Store.ts';
import type { AuditLogStats } from './auditLog.ts';
import { atomicWriteFileSync } from './atomicFile.ts';
import { AUDIT_FILE_NAME, AuditLogCorruptError, FileAuditLog, auditAgentOf } from './auditLog.ts';
import type { AuditQueryFilter, AuditRecord, CreateProjectInput, Filter, ListProjectsFilter, Memory, ProjectRecord, StorageBackend } from './types.ts';
import { isSafeMemId } from '../../shared/memoryOwnership.ts';

/** P2-11：用无原型对象承载 key→行，避免 mem_id/ project_id 为 __proto__ 时改写原型。 */
function nullMap<T>(): Record<string, T> {
  return Object.create(null) as Record<string, T>;
}

interface FileDoc {
  memories: Record<string, Memory>;
  /** 历史字段（批次41-A 之前审计写在这里）：读到非空即一次性迁进 audit.jsonl，迁移后恒为空数组 */
  audit: AuditRecord[];
  /** 批次46-D6：项目注册表（多用户三池基础）；缺省 {} 向后兼容旧库 */
  projects: Record<string, ProjectRecord>;
}

/** 损坏隔离通知（D3）：首次损坏时落 sidecar，端壳下次启动消费并提示，避免"静默空库" */
export interface CorruptionNotice {
  db_path: string;
  backup_path: string | null;
  error: string;
  ts: string;
}

/** 本地库损坏（D3）：显式抛出，由端壳弹窗提示；原文件已备份为 *.corrupt，绝不静默清空 */
export class StorageCorruptError extends Error {
  readonly code = 'E_STORAGE_CORRUPT';
  constructor(
    readonly dbPath: string,
    readonly backupPath: string | null,
    override readonly cause?: unknown,
  ) {
    super(`本地记忆库损坏，无法读取：${dbPath}${backupPath ? `（原件已备份到 ${backupPath}）` : ''}`);
    this.name = 'StorageCorruptError';
  }
}

/** 批次28-A：只读存储上的写操作显式失败（web 镜像另一个进程的账本时），绝不静默假成功 */
export class StorageLockedError extends Error {
  readonly code = 'E_STORAGE_LOCKED';
  constructor(message: string) {
    super(message);
    this.name = 'StorageLockedError';
  }
}

export interface FileStorageOptions {
  /** 只读模式（批次28-A）：绝不写盘、绝不取写锁；读操作可选跟随 mtime 重载 */
  readonly?: boolean;
  /** 只读模式下每次读前检查账本文件 mtime，变了就重载（镜像持有写锁的进程，近实时） */
  reloadOnMtime?: boolean;
  /**
   * 批次37：L0 原数据库。给了它，本文件就**只存 L1–L6**（审计自批次41-A 起在 audit.jsonl）——
   * putMemory 时把行上的 `content_l0_enc` 搬进 L0 库、行上改记 `has_l0`，
   * deleteMemory / 清掉 L0 的改写会同步把密文从 L0 库删掉。
   * 不给（测试、旧数据未拆库）则完全保持批次36 及以前的行为：信封照旧写在行上。
   */
  l0?: L0BlobStore;
  /**
   * 批次41-A：审计账本文件路径。缺省 = 与记忆库同目录的 `audit.jsonl`
   * （跟着记忆库所在目录走：审计是这本账本的账，不该分开放）。
   */
  auditPath?: string;
  /** 批次41-A：在档文件大小闸门（单测用它触发轮转；生产用默认值） */
  auditMaxBytes?: number;
  /**
   * 批次49 P1-13：增量变更日志（默认关，保持旧文件格式与直接读 db 的测试/工具兼容）。
   * 开启后每次 put/delete/project 只追加一行 JSONL（O(1) 写），不再整个账本 stringify；
   * 达阈值或 close 时压缩为完整快照。只读镜像需同样开启才能看到尚未压缩的增量。
   */
  journal?: boolean;
}

type JournalOp =
  | { t: 'put'; row: Memory }
  | { t: 'del'; id: string }
  | { t: 'project'; rec: ProjectRecord };

export class FileStorage implements StorageBackend {
  private doc: FileDoc;
  private open = true;
  /** 批量模式：true 时 putMemory 只改内存、不逐次同步写盘，审计攒进审计账本缓冲；
   *  由 commitBatch() 一次性落盘（把 N 次全量同步写盘降为 1 次，避免卡死事件循环）。 */
  private batching = false;
  private dirty = false;
  /** 账本提交成功后可安全删除的旧密文；任何落盘失败都保留，避免断链/唯一原文丢失。 */
  private pendingL0Deletes = new Set<string>();
  /** 批次28-A：生效的只读态（构造传入，或写锁被其它活进程持有时自动降级） */
  private readonly mode: boolean;
  private readonly reloadOnMtime: boolean;
  private lastMtimeMs: number | null = null;
  private lockPath: string;
  private ownsLock = false;
  /** 写锁被其它活进程持有 → 自动降级只读；只读构造不取锁恒为 null */
  private lockHolder: { pid: number; at: number } | null = null;
  /** 批次37：L0 原数据库（未配置 = L0 仍写在行上，保持旧行为） */
  private readonly l0?: L0BlobStore;
  /** 批次41-A：追加式审计账本（audit.jsonl）——审计不再进记忆库文件 */
  private readonly auditLog: FileAuditLog;
  /** 批次41-A：审计账本本次启动被隔离过（原件已改名 *.corrupt）：回显用，绝不静默开空账本 */
  private auditCorruption: CorruptionNotice | null = null;
  /** 批次41-A：存量迁移是否发生过（回显给设置页/日志，迁移只在可写进程做一次） */
  private auditMigratedRows = 0;
  /** 批次49 P1-13：增量变更日志（可选）；entries/bytes 用于压缩阈值 */
  private readonly journal: boolean;
  private readonly journalPath: string;
  private journalEntries = 0;
  private journalBytes = 0;
  /**
   * 批次178（BUG-07 残留）：进程内写串行队列。
   * putMemory / compareAndSwapMemory / deleteMemory 在 L0 读写与账本落盘之间有 await，
   * 并发调用会在 await 窗口交错（CAS 判定通过后另一写者已改写 doc/L0 → 覆盖或密文错位）。
   * 跨进程由 .lock 写锁兜底；进程内用 FIFO promise 链把每个写操作的「判定 → L0 → 落盘」整段串行化。
   */
  private writeTail: Promise<void> = Promise.resolve();

  /** 把一次完整写操作排进进程内写队列；前序失败不阻断后续操作，返回值/异常仍原样给调用方 */
  private serializeWrite<T>(op: () => Promise<T>): Promise<T> {
    const run = this.writeTail.then(op, op);
    this.writeTail = run.then(() => undefined, () => undefined);
    return run;
  }

  constructor(private readonly dbPath: string, opts: FileStorageOptions = {}) {
    const dir = dirname(dbPath);
    mkdirSync(dir, { recursive: true });
    this.lockPath = `${dbPath}.lock`;
    this.journal = opts.journal === true;
    this.journalPath = `${dbPath}.journal.jsonl`;
    this.reloadOnMtime = opts.reloadOnMtime === true;
    this.l0 = opts.l0;
    this.mode = opts.readonly === true || !this.acquireLock();
    try {
      this.doc = this.load();
    } catch (e) {
      // 构造失败不会走 close；释放本次取得的锁，避免下次启动被自己的活 PID 挡成只读。
      if (this.ownsLock) {
        // 只释放仍可辨认属于本进程的锁；锁路径若已被其他 holder 替换则绝不删除。
        if (this.readLockHolder()?.pid === process.pid) {
          try { unlinkSync(this.lockPath); } catch { /* 释放失败：交由后续 stale 判定 */ }
        }
        this.ownsLock = false;
      }
      throw e;
    }
    this.lastMtimeMs = this.statMtime();
    const auditPath = opts.auditPath ?? join(dir, AUDIT_FILE_NAME);
    try {
      this.auditLog = new FileAuditLog(auditPath, {
        readonly: this.mode,
        maxBytes: opts.auditMaxBytes,
      });
    } catch (e) {
      // 审计账本读不认：原件已改名隔离，本次按空账本继续，但必须留下可消费的通知（与库损坏同口径）。
      // 不让它掀掉整个存储——记忆库还读得动，用户不该因为审计文件坏了打不开应用。
      const err = e as AuditLogCorruptError;
      this.auditCorruption = {
        db_path: auditPath,
        backup_path: err?.backupPath ?? null,
        error: String(err?.message ?? e),
        ts: new Date().toISOString(),
      };
      // BUG-06：只读镜像下第一次构造不会改名隔离原件，第二次按同样原因必然再抛。
      // 传 emptyOnCorrupt 退化为可用空账本（损坏通知已写入 auditCorruption），兑现「不掀掉整个存储」的承诺。
      this.auditLog = new FileAuditLog(auditPath, {
        readonly: this.mode, maxBytes: opts.auditMaxBytes, emptyOnCorrupt: true,
      });
    }
  }

  /**
   * 批次41-A 一次性存量迁移：老库里 `doc.audit` 的数组整批搬进 audit.jsonl，然后把库里那格清空并落盘。
   * **构造时不自动搬**：搬之前必须有备份（项目不变量「批量改写账本前先备份，备份失败就拒绝改写」），
   * 而备份是端壳的活（`main.ts` 启动时先 `backupBeforeKernelChange` 再调本方法）。
   * 没调本方法不影响任何读与查：历史审计照旧合进 `queryAudit` 的全量视图。
   * 只在可写进程生效（只读镜像不改别人的账本）；重复调用幂等（库里已空即直接返回 0）。
   * 迁移中断留下的重复风险按「宁重复不缺失」处理：审计是账本，多一行远比少一行好，
   * 且发生过一次就写进 stats 里可见，不假装两边一致。返回本次搬走的行数。
   */
  migrateLegacyAudit(): number {
    const legacy = this.doc.audit;
    if (!Array.isArray(legacy) || legacy.length === 0) return 0;
    if (this.mode) return 0; // 只读：历史审计留在库里照旧可查，等持有写锁的进程搬
    const overlap = this.auditLog.count() > 0; // 账本已有内容 + 库里也有历史 = 上次迁移没走完
    this.auditLog.appendMany(legacy);
    this.doc.audit = [];
    this.auditMigratedRows = legacy.length;
    this.persist();
    if (overlap) {
      // 明确记一条审计：不改动任何数据，只把「可能有重复行」这件事写进账本本身
      this.auditLog.append({
        request_id: `req_audit_migrate_${Date.now().toString(36)}`,
        action: 'security_change',
        ts: Date.now(),
        detail: {
          op: 'audit_log_migrate',
          moved: legacy.length,
          overlap_possible: true,
          note: '检测到上一次审计迁移中断的痕迹：历史审计已补齐，可能与已落盘部分重复（宁重复不缺失）',
        },
      });
    }
    return legacy.length;
  }

  /** 批次37：配了就只存 L1–L6，L0 密文在另一个文件里 */
  get l0Store(): L0BlobStore | null {
    return this.l0 ?? null;
  }

  /** 批次41-A：审计账本真实状态（路径/条数/字节/归档/坏行数），设置页与诊断用 */
  get auditStats(): AuditLogStats & {
    migrated_rows: number;
    /** 库里仍未搬走的历史审计行数（只读镜像上属正常状态；端壳备份完成后调 migrateLegacyAudit 才搬） */
    legacy_rows_in_ledger: number;
    corruption: CorruptionNotice | null;
  } {
    const s = this.auditLog.stats();
    return {
      ...s,
      rows: s.rows + this.doc.audit.length, // 只读镜像上库里还没迁走的历史审计同样算进可查总数
      migrated_rows: this.auditMigratedRows,
      legacy_rows_in_ledger: this.doc.audit.length,
      corruption: this.auditCorruption,
    };
  }

  /** 独占写锁：<db>.lock。先写完整临时文件再 link 到锁名（link 原子且目标已存在即 EEXIST），
   *  消除「open(wx) 创建空锁 → 写 PID」之间被另一进程误判陈旧并删除的竞态窗口。
   *  锁被活进程持有 → 自动只读；陈旧锁（持锁进程已死）→ 打开并重取。True = 本进程持锁可写。 */
  private acquireLock(): boolean {
    for (let attempt = 0; attempt < 2; attempt++) {
      const tmp = `${this.lockPath}.claim-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      try {
        // 内容先完整落盘（含 pid），再原子 link；读者永远看不到半截 JSON。
        writeFileSync(tmp, JSON.stringify({ pid: process.pid, at: Date.now() }), { encoding: 'utf8', mode: 0o600 });
        linkSync(tmp, this.lockPath);
        this.ownsLock = true;
        // link 成功后临时名仍指向同一 inode：删掉名字，只保留锁名（否则目录每取一次锁多一个残留）。
        try { unlinkSync(tmp); } catch { /* 临时名删不掉不影响锁语义 */ }
        return true;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') {
          // 某些文件系统不支持硬链接（极少数）：退回 O_EXCL 路径，但仍先写后读的竞态由
          // readLockHolder 的新鲜度保护兜底，绝不把刚创建的空锁当陈旧锁删掉。
          try { unlinkSync(tmp); } catch { /* 临时文件清不掉不影响主流程 */ }
          if (!this.tryExclusiveCreate()) {
            const holder = this.readLockHolder();
            if (holder && this.pidAlive(holder.pid)) {
              this.lockHolder = holder;
              return false;
            }
            if (!holder) {
              const age = this.lockAgeMs();
              if (age !== null && age < 10_000) return false;
            }
            try { unlinkSync(this.lockPath); } catch { /* 陈旧锁删不掉：下一轮再试 */ }
            continue;
          }
          this.ownsLock = true;
          return true;
        }
        try { unlinkSync(tmp); } catch { /* 临时文件清不掉不影响主流程 */ }
        const holder = this.readLockHolder();
        if (holder && this.pidAlive(holder.pid)) {
          this.lockHolder = holder;
          return false; // 其它活进程在写：本实例降级只读，绝不双写损坏账本
        }
        // 读不到 PID 不代表陈旧：可能是另一进程刚 link/O_EXCL 创建、内容尚未可见。
        // 仅在锁文件存在超过宽限期后才判定陈旧并删除。
        if (!holder) {
          const age = this.lockAgeMs();
          if (age !== null && age < 10_000) return false;
        }
        try { unlinkSync(this.lockPath); } catch { /* 陈旧锁删不掉：下一轮再试 */ }
      }
    }
    return false;
  }

  /** 不支持硬链接时的兜底：O_EXCL 创建并同步写入；失败返回 false（已持锁）。 */
  private tryExclusiveCreate(): boolean {
    let fd: number | null = null;
    try {
      fd = openSync(this.lockPath, 'wx', 0o600);
      writeFileSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() }), 'utf8');
      fsyncSync(fd);
      return true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EEXIST') {
        const holder = this.readLockHolder();
        if (holder && this.pidAlive(holder.pid)) this.lockHolder = holder;
        return false;
      }
      throw e;
    } finally {
      if (fd !== null) {
        try { closeSync(fd); } catch { /* 已关闭/不可关闭 */ }
      }
    }
  }

  private lockAgeMs(): number | null {
    try { return Date.now() - statSync(this.lockPath).mtimeMs; } catch { return null; }
  }

  private readLockHolder(): { pid: number; at: number } | null {
    try {
      const raw = JSON.parse(readFileSync(this.lockPath, 'utf8')) as { pid?: unknown; at?: unknown };
      if (typeof raw?.pid === 'number') return { pid: raw.pid, at: typeof raw.at === 'number' ? raw.at : 0 };
    } catch { /* 锁文件损坏视同陈旧 */ }
    return null;
  }

  private pidAlive(pid: number): boolean {
    try { process.kill(pid, 0); return true; } catch { return false; }
  }

  /** 只读写保护：统一报错文案（web 镜像只读 / 写锁被占 / 已关闭），绝不静默假成功 */
  private assertWritable(): void {
    if (this.mode) {
      throw new StorageLockedError(
        this.lockHolder
          ? '记忆库正被其它进程写入（桌面端运行中），当前为只读镜像；写入请用桌面端或 MCP。'
          : '存储处于只读模式，不可写入。',
      );
    }
    if (!this.open) throw new StorageLockedError('存储已关闭，不可写入。');
  }

  /** 只读镜像：账本文件 mtime 变化（桌面端写入）→ 整体重载，近实时反映写方数据 */
  private maybeReload(): void {
    if (!this.mode || !this.reloadOnMtime) return;
    const mtime = this.statMtime();
    if (mtime === null || mtime === this.lastMtimeMs) return;
    this.doc = this.load();
    this.lastMtimeMs = mtime;
  }

  private statMtime(): number | null {
    const base = (() => { try { return statSync(this.dbPath).mtimeMs; } catch { return null; } })();
    if (!this.journal) return base;
    const wal = (() => { try { return statSync(this.journalPath).mtimeMs; } catch { return null; } })();
    if (base === null) return wal;
    if (wal === null) return base;
    return Math.max(base, wal);
  }

  /** 写锁持有者信息（只读降级时非空；设置页/诊断用） */
  get readOnly(): boolean {
    return this.mode;
  }

  get lockedBy(): { pid: number; at: number } | null {
    return this.lockHolder;
  }

  /** 开启批量模式（会话采集等大批量入库场景）。需配合 commitBatch 结束。
   *  不清脏标记：上一次提交若因写盘失败被中止，这里的待落盘批次仍要由下次 commit 完成。 */
  beginBatch(): void {
    this.assertWritable();
    this.batching = true;
    this.l0?.beginBatch(); // 批次37：两个库一起进批量，避免 N 次全量写盘
    this.auditLog.beginBatch(); // 批次41-A：审计同样攒批，commit 时一次追加
  }

  /** 提交批量：一次性同步写盘。写盘失败则原样上抛并保留批次（batching/dirty 不动），
   *  由调用方重试或 close() 兜底——绝不「标已提交、实际没落盘」。
   *  落盘顺序：新 L0 密文先落 → 记忆库提交 → 删除已解除关联的旧密文 → 审计最后落。
   *  旧密文延后删除保证账本写失败时旧原文仍在；崩溃最多留下不可检索孤儿，不造成唯一原文丢失。 */
  commitBatch(): void {
    // close() 在 open=false 之前提交当前批次；关闭后的晚到调用即使无批次也必须拒绝。
    if (!this.open) this.assertWritable();
    if (!this.batching && this.pendingL0Deletes.size === 0) return;
    const wasBatching = this.batching;
    const l0Deletes = [...this.pendingL0Deletes];
    if (wasBatching) this.l0?.commitBatch();
    if (this.dirty) {
      this.persist();
      this.dirty = false;
    }
    // 只有账本已持久化才允许删旧密文。删除失败保留待核对孤儿，不回滚已提交账本。
    let firstDeleteError: unknown;
    for (const id of l0Deletes) {
      try {
        if (this.l0?.deleteNow) {
          this.l0.deleteNow(id);
        } else {
          // 自定义异步端口无法在同步 commit 中等待：保留标记，交给后续非批量 deleteMemory 重试。
          // 不调用 void async 方法，避免未处理拒绝或账本未确认时删除。
          continue;
        }
        this.pendingL0Deletes.delete(id);
      } catch (e) {
        firstDeleteError ??= e;
        try {
          this.auditLog.append({
            request_id: `req_l0_orphan_${Date.now().toString(36)}`,
            action: 'memory_op', ts: Date.now(), project_id: '',
            detail: { op: 'l0_batch_orphan_warning', code: 'E_L0_DELETE_AFTER_LEDGER', mem_id: id, error: String((e as Error)?.message ?? e) },
          });
        } catch { /* 原始删除错误仍向上抛出 */ }
      }
    }
    if (wasBatching) this.auditLog.commitBatch();
    this.batching = false;
    if (firstDeleteError) throw firstDeleteError;
  }

  /** 读盘 → 结构：仅"文件不存在"视为空库；损坏/非法结构 → 备份 .corrupt + 显式抛错（D3） */
  private load(): FileDoc {
    let raw: string;
    try {
      raw = readFileSync(this.dbPath, 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return this.applyJournal({ memories: nullMap<Memory>(), audit: [], projects: nullMap<ProjectRecord>() });
      this.writeCorruptionNotice(null, e);
      throw new StorageCorruptError(this.dbPath, null, e);
    }
    let base: FileDoc;
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('shape: root 非对象');
      const doc = parsed as Partial<FileDoc>;
      if (doc.memories !== undefined && (typeof doc.memories !== 'object' || doc.memories === null || Array.isArray(doc.memories))) {
        throw new Error('shape: memories 非对象');
      }
      if (doc.audit !== undefined && !Array.isArray(doc.audit)) throw new Error('shape: audit 非数组');
      if (doc.projects !== undefined && (typeof doc.projects !== 'object' || doc.projects === null || Array.isArray(doc.projects))) {
        throw new Error('shape: projects 非对象');
      }
      // P2-11/P2-8：历史文件里的原型键不载入（它们不是合法 mem_id），其余照常保留。
      const memories = nullMap<Memory>();
      for (const [id, row] of Object.entries(doc.memories ?? {})) {
        if (isSafeMemId(id)) memories[id] = row as Memory;
      }
      const projects = nullMap<ProjectRecord>();
      for (const [id, row] of Object.entries(doc.projects ?? {})) projects[id] = row as ProjectRecord;
      base = { memories, audit: doc.audit ?? [], projects };
    } catch (e) {
      const backup = this.backupCorrupt();
      this.writeCorruptionNotice(backup, e);
      throw new StorageCorruptError(this.dbPath, backup, e);
    }
    // 日志重放在基准快照解析之外：日志损坏不得被误报成「记忆库损坏」并备份错文件。
    return this.applyJournal(base);
  }

  /** 损坏隔离通知 sidecar：下一次启动（空库）仍能告知用户原件去哪了 */
  private get noticePath(): string {
    return `${this.dbPath}.corrupt-notice.json`;
  }

  private writeCorruptionNotice(backup: string | null, cause: unknown): void {
    // 只读/未取得写锁的实例不得在别人的库旁留下任何修复痕迹。
    if (this.mode) return;
    const notice: CorruptionNotice = {
      db_path: this.dbPath,
      backup_path: backup,
      error: String((cause as Error)?.message ?? cause),
      ts: new Date().toISOString(),
    };
    try {
      writeFileSync(this.noticePath, JSON.stringify(notice), 'utf8');
    } catch {
      // 通知落盘失败不得掩盖原始损坏错误
    }
  }

  /**
   * 消费一次损坏通知（读过即删）：端壳启动时调用并弹窗/记日志。
   * 无通知返回 null；sidecar 损坏时同样清理并返回 null（不阻塞启动）。
   */
  takeCorruptionNotice(): CorruptionNotice | null {
    let raw: string;
    try {
      raw = readFileSync(this.noticePath, 'utf8');
    } catch {
      return null;
    }
    if (!this.mode) {
      try {
        unlinkSync(this.noticePath);
      } catch {
        // 删除失败不阻塞；下次启动会再次提示
      }
    }
    try {
      const n = JSON.parse(raw) as CorruptionNotice;
      return n && typeof n.db_path === 'string' ? n : null;
    } catch {
      return null;
    }
  }

  /** 损坏原件备份为 <db>.corrupt（已存在则加序号）；移动而非删除，原件数据始终可人工恢复 */
  private backupCorrupt(): string | null {
    if (this.mode) return null; // 只读镜像绝不 rename 写方/他人的主库
    try {
      let target = `${this.dbPath}.corrupt`;
      for (let i = 1; existsSync(target); i++) target = `${this.dbPath}.corrupt.${i}`;
      renameSync(this.dbPath, target);
      return target;
    } catch {
      return null;
    }
  }

  /** 同步原子写：写 .tmp → fsync → rename（断电/崩溃后旧文件或新文件至少有一个完整版本） */
  private persist(): void {
    // 2026-12-07：原子写抽到 atomicFile.ts，共享投影复用同一时序；tmp 名仍为 `<db>.tmp`，行为逐行等价
    atomicWriteFileSync(this.dbPath, JSON.stringify(this.doc));
    if (this.journal) {
      // 快照已包含全部增量 → 清空日志。清空失败也不丢数据：旧日志重放同样幂等。
      try {
        writeFileSync(this.journalPath, '', 'utf8');
        this.journalEntries = 0;
        this.journalBytes = 0;
      } catch { /* 保留旧日志，下次启动重放 */ }
    }
  }

  /** 把增量日志重放到基准快照上。完整行损坏 → 备份日志并 fail-closed；仅末尾半行（崩溃时未写完）→ 截断后继续。 */
  private applyJournal(doc: FileDoc): FileDoc {
    if (!this.journal || !existsSync(this.journalPath)) return doc;
    const raw = readFileSync(this.journalPath, 'utf8');
    let offset = 0;
    let validEnd = 0;
    let entries = 0;
    const lines = raw.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const isLast = i === lines.length - 1;
      const nextOffset = offset + Buffer.byteLength(line, 'utf8') + (isLast ? 0 : 1);
      if (!line.trim()) {
        validEnd = nextOffset;
        offset = nextOffset;
        continue;
      }
      let op: JournalOp;
      try {
        op = JSON.parse(line) as JournalOp;
      } catch (e) {
        if (isLast && !raw.endsWith('\n')) {
          // 追加到一半被杀死：最后一条未提交。可写实例截掉残行；只读镜像只忽略，
          // 必须保留写方正在追加的原始字节，绝不能 truncate 别人的 journal。
          if (!this.mode) truncateSync(this.journalPath, validEnd);
          break;
        }
        let backup: string | null = null;
        if (!this.mode) {
          try {
            backup = `${this.journalPath}.corrupt-${Date.now()}`;
            copyFileSync(this.journalPath, backup);
          } catch { /* 备份失败不掩盖原始错误 */ }
        }
        this.writeCorruptionNotice(backup, e);
        throw new StorageCorruptError(this.journalPath, backup, e);
      }
      if (op && op.t === 'put' && op.row && typeof op.row.mem_id === 'string') doc.memories[op.row.mem_id] = op.row;
      else if (op && op.t === 'del' && typeof op.id === 'string') delete doc.memories[op.id];
      else if (op && op.t === 'project' && op.rec && typeof op.rec.project_id === 'string') doc.projects[op.rec.project_id] = op.rec;
      else {
        const e = new Error('shape: 未知的日志操作');
        this.writeCorruptionNotice(null, e);
        throw new StorageCorruptError(this.journalPath, null, e);
      }
      entries += 1;
      offset = nextOffset;
      validEnd = nextOffset;
    }
    this.journalEntries = entries;
    this.journalBytes = validEnd;
    return doc;
  }

  /** 追加一条增量并 fsync。追加本身失败 → 截回旧长度后上抛（调用方撤销内存改动）；
   *  达到阈值后的压缩失败不反向报错——日志已是持久真源，下次启动/关闭继续重放。 */
  private appendJournal(op: JournalOp): void {
    mkdirSync(dirname(this.journalPath), { recursive: true });
    const before = (() => { try { return statSync(this.journalPath).size; } catch { return 0; } })();
    const line = `${JSON.stringify(op)}\n`;
    const fd = openSync(this.journalPath, 'a');
    try {
      writeFileSync(fd, line, 'utf8');
      fsyncSync(fd);
    } catch (e) {
      try { truncateSync(this.journalPath, before); } catch { /* 截回失败：下次启动会作为损坏暴露 */ }
      throw e;
    } finally {
      closeSync(fd);
    }
    this.journalEntries += 1;
    this.journalBytes += Buffer.byteLength(line, 'utf8');
    if (this.journalEntries >= 512 || this.journalBytes >= 4 * 1024 * 1024) {
      try { this.persist(); } catch { /* 保留日志，内存状态不因压缩失败回滚 */ }
    }
  }

  /** 写盘策略：批量模式只标脏；开启增量日志时只追加本次变更（O(1)）；否则整库同步快照。 */
  private touch(op: JournalOp): void {
    // put/delete 在抵达这里前可能 await 过 L0；若期间 close，绝不能继续落盘。
    this.assertWritable();
    if (this.batching) {
      this.dirty = true;
    } else if (this.journal) {
      this.appendJournal(op);
    } else {
      this.persist();
    }
  }

  /** 立即写模式下的失败回滚：写盘抛错则撤销本次内存改动再上抛。
   *  否则内存留新状态、磁盘留旧状态，失败行会被下一次成功写入「顺带」落盘（半态账本不可分诊）。 */
  private touchOrRollback(undo: () => void, op: JournalOp): void {
    try {
      this.touch(op);
    } catch (e) {
      undo();
      throw e;
    }
  }

  /**
   * 批次37：把行上的 L0 密文搬进 L0 原数据库，返回「该写进记忆库的行」+ 失败时的尽力回滚。
   * 规则（只动 L0，不碰 L1–L6 正文）：
   *  · 行带合法信封 → 先写 L0 库，再把行改成 `content_l0_enc: undefined` + `has_l0: true`；
   *  · 行带 `has_l0` 而无信封 → 原样（密文已在 L0 库）；
   *  · 行既无信封也无 `has_l0`，但 L0 库里有本条（删除/清 L0 的改写）→ 同步删掉密文，不留孤儿。
   *  · 信封形状不合法（明文混进来）→ **不搬、不删、不静默**，原样留在行上由上层报错。
   * 顺序保证：L0 库写失败时**根本不碰记忆库**（不会出现「行上说有 L0、库里没有」）。
   * 反向（L0 已写、记忆库写失败）只会留下「库里有密文、行上没有」的孤儿——读不到、不可检索，
   * 由 `scanLedgerForSplit`/完整性核对点名，绝不假装两边一致。
   */
  private async splitL0FromRow(m: Memory, l0Meta?: L0BlobMeta): Promise<Memory> {
    const l0 = this.l0;
    if (!l0) return m;
    const envelope = m.content_l0_enc;
    if (envelope) {
      if (!isSealedL0(envelope)) return m; // 不合法信封：不搬不删，留给上层显式处理
      await l0.put(m.mem_id, { envelope, sealed_at: m.updated_at ?? m.created_at, ...l0Meta });
      this.pendingL0Deletes.delete(m.mem_id);
      return { ...m, content_l0_enc: undefined, has_l0: true };
    }
    if (m.has_l0) {
      this.pendingL0Deletes.delete(m.mem_id);
      return m;
    }
    const stale = await l0.get(m.mem_id);
    if (stale) {
      // 一律等本次账本 put 持久化成功后再删；批量由 commitBatch 统一处理。
      this.pendingL0Deletes.add(m.mem_id);
    }
    return m;
  }

  /** RISK-13（批次157）：put 之前快照旧 L0 密文与待删标记，供账本写盘失败时回滚 L0 副作用。 */
  private async snapshotL0BeforePut(m: Memory): Promise<{
    wroteNew: boolean; prev: L0Blob | null; prevPending: boolean; known: boolean;
  }> {
    const prevPending = this.pendingL0Deletes.has(m.mem_id);
    if (!this.l0 || !m.content_l0_enc || !isSealedL0(m.content_l0_enc)) {
      return { wroteNew: false, prev: null, prevPending, known: true };
    }
    let prev: L0Blob | null = null;
    let known = true;
    try {
      prev = await this.l0.get(m.mem_id);
    } catch {
      known = false; // 旧密文未知：失败时不乱删，宁可留孤儿交完整性核对
    }
    return { wroteNew: true, prev, prevPending, known };
  }

  /** RISK-13：账本写盘失败 → 恢复旧 L0（无旧则删除新写密文），并还原 pendingL0Deletes 原状态 */
  private async rollbackL0AfterFailedPut(
    memId: string,
    snap: { wroteNew: boolean; prev: L0Blob | null; prevPending: boolean; known: boolean },
  ): Promise<void> {
    if (snap.prevPending) this.pendingL0Deletes.add(memId);
    else this.pendingL0Deletes.delete(memId);
    if (!snap.wroteNew || !this.l0) return;
    if (!snap.known) return;
    try {
      if (snap.prev) await this.l0.put(memId, snap.prev);
      else await this.l0.delete(memId);
    } catch {
      // 回滚失败不覆盖原始记账错误；残留交完整性核对点名
    }
  }

  /** 非批量路径：账本已提交后才能删旧密文；失败保留待核对孤儿与重试标记。 */
  private async deleteL0AfterLedger(
    memId: string,
    op: 'l0_orphan_warning' | 'l0_batch_orphan_warning' = 'l0_orphan_warning',
    projectId = '',
  ): Promise<void> {
    if (!this.l0 || !this.pendingL0Deletes.has(memId)) return;
    await this.deleteL0Now(memId, projectId, op);
    this.pendingL0Deletes.delete(memId);
  }

  async putMemory(m: Memory, l0Meta?: L0BlobMeta): Promise<void> {
    return this.serializeWrite(() => this.putMemoryLocked(m, l0Meta));
  }

  private async putMemoryLocked(m: Memory, l0Meta?: L0BlobMeta): Promise<void> {
    this.assertWritable();
    if (!isSafeMemId(m.mem_id)) throw new Error('mem_id 形状非法（只允许字母/数字/._:-，且不得为原型键）');
    const l0Snap = this.l0 ? await this.snapshotL0BeforePut(m) : null;
    const row = this.l0 ? await this.splitL0FromRow(m, l0Meta) : m;
    const cleanupAfterCommit = this.pendingL0Deletes.has(row.mem_id);
    const prev = this.doc.memories[row.mem_id];
    this.doc.memories[row.mem_id] = row;
    try {
      this.touchOrRollback(() => {
        if (prev === undefined) delete this.doc.memories[row.mem_id];
        else this.doc.memories[row.mem_id] = prev;
      }, { t: 'put', row });
    } catch (e) {
      // RISK-13：账本写盘失败 → 回滚 L0 新密文（避免永不清理的孤儿/旧密文被覆盖）
      if (l0Snap) await this.rollbackL0AfterFailedPut(row.mem_id, l0Snap);
      else if (cleanupAfterCommit) this.pendingL0Deletes.delete(row.mem_id);
      throw e;
    }
    if (!this.batching && cleanupAfterCommit) await this.deleteL0AfterLedger(row.mem_id);
  }

  async compareAndSwapMemory(expected: Memory, next: Memory): Promise<boolean> {
    return this.serializeWrite(() => this.compareAndSwapMemoryLocked(expected, next));
  }

  private async compareAndSwapMemoryLocked(expected: Memory, next: Memory): Promise<boolean> {
    this.assertWritable();
    this.maybeReload();
    const current = this.doc.memories[expected.mem_id];
    if (!current || current.deleted || current.version !== expected.version || current.content !== expected.content) return false;
    this.maybeReload();
    const latest = this.doc.memories[expected.mem_id];
    if (!latest || latest.deleted || latest.version !== expected.version || latest.content !== expected.content) return false;
    // BUG-07：两次 CAS 判定都通过后才写 L0。旧实现在第一次判定后、第二次判定前就
    // splitL0FromRow（内部 l0.put 覆盖密文），第二次判定失败 return false 时 L0 已被新正文覆盖，
    // 旧行的 has_l0 指向的密文与 L1 内容错位、旧原文永久丢失。判定失败绝不碰 L0。
    const l0Snap = this.l0 ? await this.snapshotL0BeforePut(next) : null;
    const row = this.l0 ? await this.splitL0FromRow(next) : next;
    const cleanupAfterCommit = this.pendingL0Deletes.has(row.mem_id);
    const prev = this.doc.memories[row.mem_id];
    this.doc.memories[row.mem_id] = row;
    try {
      this.touchOrRollback(() => {
        if (prev === undefined) delete this.doc.memories[row.mem_id];
        else this.doc.memories[row.mem_id] = prev;
      }, { t: 'put', row });
    } catch (e) {
      if (l0Snap) await this.rollbackL0AfterFailedPut(row.mem_id, l0Snap);
      else if (cleanupAfterCommit) this.pendingL0Deletes.delete(row.mem_id);
      throw e;
    }
    if (!this.batching && cleanupAfterCommit) await this.deleteL0AfterLedger(row.mem_id);
    return true;
  }

  async getMemory(mem_id: string): Promise<Memory | null> {
    this.maybeReload();
    if (!isSafeMemId(mem_id)) return null;
    const m = this.doc.memories[mem_id];
    return m && !m.deleted ? m : null; // 墓碑对常规读取不可见
  }

  async listMemories(filter: Filter): Promise<Memory[]> {
    this.maybeReload();
    const out: Memory[] = [];
    for (const m of Object.values(this.doc.memories)) {
      if (m.deleted && !filter.include_deleted) continue; // 墓碑默认隐藏（D2）
      if (filter.project_id && m.project_id !== filter.project_id) continue;
      if (filter.layer && m.layer !== filter.layer) continue;
      if (filter.decay_class && m.decay_class !== filter.decay_class) continue;
      out.push(m);
    }
    return out;
  }

  async deleteMemory(mem_id: string): Promise<void> {
    return this.serializeWrite(() => this.deleteMemoryLocked(mem_id));
  }

  private async deleteMemoryLocked(mem_id: string): Promise<void> {
    this.assertWritable();
    if (!isSafeMemId(mem_id)) throw new Error('mem_id 形状非法（拒绝删除原型键/越界 id）');
    const prev = this.doc.memories[mem_id];
    if (prev === undefined) {
      // 上次可能已提交账本删除但 L0 清理失败；幂等重试不能因行已不存在而跳过孤儿清理。
      if (!this.batching) await this.deleteL0AfterLedger(mem_id);
      return;
    }
    const hadPendingDelete = this.pendingL0Deletes.has(mem_id);
    if (this.l0) this.pendingL0Deletes.add(mem_id);
    delete this.doc.memories[mem_id];
    try {
      this.touchOrRollback(() => {
        this.doc.memories[mem_id] = prev; // 写盘失败 → 撤销删除；此时 L0 尚未删除
      }, { t: 'del', id: mem_id });
    } catch (e) {
      if (!hadPendingDelete) this.pendingL0Deletes.delete(mem_id);
      throw e;
    }
    if (!this.batching) await this.deleteL0AfterLedger(mem_id, 'l0_orphan_warning', prev.project_id);
  }

  private async deleteL0Now(
    memId: string,
    projectId = '',
    op: 'l0_orphan_warning' | 'l0_batch_orphan_warning' = 'l0_orphan_warning',
  ): Promise<void> {
    if (this.l0) {
      try {
        await this.l0.delete(memId);
      } catch (e) {
        // 账本删除已持久化，不能向调用方谎报“记忆未删”。保留孤儿密文并显式告警；
        // 完整性核对可点名，严禁把它当作回滚账本的理由（那会让已确认删除复活）。
        try {
          this.auditLog.append({
            request_id: `req_l0_orphan_${Date.now().toString(36)}`,
            action: 'memory_op', ts: Date.now(), project_id: projectId,
            detail: { op, code: 'E_L0_DELETE_AFTER_LEDGER', mem_id: memId, error: String((e as Error)?.message ?? e) },
          });
        } catch {
          // 审计失败不改变已提交删除；原始清理错误仍通过异常暴露给调用方。
        }
        throw new Error(`记忆账本已提交，但 L0 密文清理失败（已保留为待核对孤儿）：${String((e as Error)?.message ?? e)}`);
      }
    }
  }

  // ── 批次46-D6：项目注册表（多用户三池基础）──
  // 库内持久化于 FileDoc.projects（缺省 {} 向后兼容旧库）；写盘失败按 touchOrRollback 撤销内存改动。
  async createProject(input: CreateProjectInput): Promise<ProjectRecord> {
    this.assertWritable();
    const project_id = input.project_id.trim();
    if (!project_id) throw new Error('createProject.project_id 不能为空');
    if (project_id in this.doc.projects) throw new Error(`项目已存在：${project_id}`);
    const rec: ProjectRecord = {
      project_id,
      kind: input.kind ?? 'general',
      ...(input.enterprise_id ? { enterprise_id: input.enterprise_id } : {}),
      ...(input.team_id ? { team_id: input.team_id } : {}),
      owner_user_id: input.owner_user_id,
      display_name: input.display_name,
      created_at: Date.now(),
      created_by: input.created_by,
    };
    this.doc.projects[project_id] = rec;
    this.touchOrRollback(() => { delete this.doc.projects[project_id]; }, { t: 'project', rec });
    return rec;
  }

  async getProject(project_id: string): Promise<ProjectRecord | null> {
    this.maybeReload(); // 只读镜像跟随写方新增/删除的项目注册项
    return this.doc.projects[project_id] ?? null;
  }

  async listProjects(filter?: ListProjectsFilter): Promise<ProjectRecord[]> {
    this.maybeReload();
    let recs = Object.values(this.doc.projects);
    if (filter?.kind) recs = recs.filter((p) => p.kind === filter.kind);
    if (filter?.enterprise_id) recs = recs.filter((p) => p.enterprise_id === filter.enterprise_id);
    if (filter?.team_id) recs = recs.filter((p) => p.team_id === filter.team_id);
    if (filter?.owner_user_id) recs = recs.filter((p) => p.owner_user_id === filter.owner_user_id);
    return recs;
  }

  /** 批次41-A：审计落追加式 JSONL（一条 = 一次 append+fsync），不再进记忆库文件；失败不留内存半态 */
  async appendAudit(a: AuditRecord): Promise<void> {
    this.assertWritable();
    this.auditLog.append(a); // append-only（4.3）：只追加，本方法从不删任何已有行
  }

  private auditMatches(a: AuditRecord, filter: AuditQueryFilter): boolean {
    if (filter.request_id && a.request_id !== filter.request_id) return false;
    if (filter.action && filter.action !== a.action) return false;
    if (filter.display_action) {
      const shown = (a.detail as Record<string, unknown> | undefined)?.action;
      if ((typeof shown === 'string' && shown ? shown : a.action) !== filter.display_action) return false;
    }
    if (filter.since !== undefined && a.ts < filter.since) return false;
    if (filter.until !== undefined && a.ts > filter.until) return false;
    if (filter.agent && auditAgentOf(a) !== filter.agent) return false;
    return true;
  }

  /** 归档 + 在档 + 迁移前旧数组的同一可查视图；分页字段只作用于最终拼接结果。 */
  private allAudits(filter: AuditQueryFilter): AuditRecord[] {
    this.maybeReload();
    const legacy = this.doc.audit.filter((a) => this.auditMatches(a, filter));
    const inLog = this.auditLog.query(filter);
    // 迁移前（或只读镜像尚未被写方迁移）：库里那格历史审计照样查得到，绝不出现「拆了文件就查不到」
    return legacy.length === 0 ? inLog : [...legacy, ...inLog];
  }

  async queryAudit(filter: AuditQueryFilter): Promise<AuditRecord[]> {
    const rows = this.allAudits(filter);
    if (filter.limit === undefined && filter.offset === undefined) return rows;
    // 分页查询约定「最新在前」；无分页的旧调用保持写入顺序，避免影响既有统计/链路回放。
    rows.sort((a, b) => b.ts - a.ts);
    const offset = Math.max(0, Math.floor(filter.offset ?? 0));
    const limit = filter.limit === undefined ? rows.length : Math.max(0, Math.floor(filter.limit));
    return rows.slice(offset, offset + limit);
  }

  async countAudit(filter: AuditQueryFilter): Promise<number> {
    const stamp: AuditQueryFilter = { ...filter };
    delete stamp.limit;
    delete stamp.offset;
    return this.allAudits(stamp).length;
  }

  /** 批次49 P1-13：把增量日志压缩进基准快照（备份前调用，保证只复制 db 文件也不会漏最近写入）。 */
  flushJournal(): void {
    if (this.mode || !this.journal || this.journalEntries === 0) return;
    this.persist();
  }

  /** 优雅关闭（测试/进程退出前调用）；幂等，重复调用无害。
   *  若批量未提交，关闭前自动 commitBatch，避免丢失未落盘数据。
   *  落盘失败时原样上抛且**不置为已关闭**：调用方可见、记录日志，障碍解除后可再次 close 重试。 */
  close(): void {
    if (!this.open) return;
    if (this.mode) {
      this.open = false;
      this.l0?.close();
      this.auditLog.close();
      return; // 只读实例无待落盘批次，直接关闭
    }
    this.commitBatch();
    // 批次49 P1-13：关闭时压缩一次，避免长期只靠日志重放；失败则保持日志（close 可重试）。
    if (this.journal && this.journalEntries > 0) this.persist();
    this.open = false;
    // 批次37：L0 库与记忆库各自持锁，关闭时一并落盘并释放，否则残留 <l0>.lock 会让下个实例误判只读
    this.l0?.close();
    this.auditLog.close(); // 批次41-A：审计缓冲同样在退出前落盘
    if (this.ownsLock) {
      try { unlinkSync(this.lockPath); } catch { /* 锁文件删不掉：陈旧锁由下个实例按死 pid 判定 */ }
      this.ownsLock = false;
    }
  }

  /** 测试辅助：与 InMemoryStorage.size / SqliteStorage.size 语义一致 */
  get size(): number {
    return Object.keys(this.doc.memories).length;
  }
}

export default FileStorage;
