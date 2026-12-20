// L0 原数据库（批次37）：把每条记忆的 L0 密文从「记忆库」里搬出来，单独落一个文件。
//   · 记忆库 memories.db.json = L1–L6 精炼产物（可检索层，L0 正文不在此；审计自批次41-A 起另落 audit.jsonl）。
//   · 原数据库 memories.l0.json = { version, items: { [mem_id]: { envelope, sealed_at } } }，只放 v2/v1 信封密文。
//   · 各库文件各自原子写（写 tmp → fsync → rename）、各自 <path>.lock 建议性写锁（与 FileStorage 同口径）。
//   · 只认密文：写入明文会被拒绝（E_L0_NOT_SEALED）——搬家不等于加密，绝不把明文当 L0 库存。
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { parseL0Envelope, parseL0EnvelopeV2 } from './crypto.ts';
import { isSafeMemId } from '../../shared/memoryOwnership.ts';
import { atomicWriteFileSync } from './atomicFile.ts';

/** L0 元数据（归属/状态）：与信封一起落库；全部可选，旧数据缺省按「仅管理员」处理 */
export interface L0BlobMeta {
  owner_user_id?: string;
  project_id?: string;
  status?: 'accepted' | 'filtered';
  filter_code?: string;
  filter_reason?: string;
  source_agent?: string;
}

/**
 * L0 库里的单条原始数据：信封密文 + 封存时刻 + 可选归属/状态元数据。
 * 元数据全部可选：旧库（批次37 形态，只有 envelope/sealed_at）读回来不带这些字段，
 * 归属未知 → 只按「仅管理员可解」处理（decrypt 端判定），不做猜测式迁移。
 */
export interface L0Blob extends L0BlobMeta {
  envelope: string;
  sealed_at: number;
}

/** 从任意输入归一化 blob：只认已知字段，旧数据缺元数据不报错（向后兼容） */
export function normalizeL0Blob(raw: unknown): L0Blob | null {
  if (!raw || typeof raw !== 'object') return null;
  const b = raw as Partial<L0Blob>;
  if (typeof b.envelope !== 'string' || !b.envelope) return null;
  const out: L0Blob = { envelope: b.envelope, sealed_at: typeof b.sealed_at === 'number' ? b.sealed_at : 0 };
  if (typeof b.owner_user_id === 'string' && b.owner_user_id) out.owner_user_id = b.owner_user_id;
  if (typeof b.project_id === 'string' && b.project_id) out.project_id = b.project_id;
  if (b.status === 'accepted' || b.status === 'filtered') out.status = b.status;
  if (typeof b.filter_code === 'string' && b.filter_code) out.filter_code = b.filter_code;
  if (typeof b.filter_reason === 'string' && b.filter_reason) out.filter_reason = b.filter_reason;
  if (typeof b.source_agent === 'string' && b.source_agent) out.source_agent = b.source_agent;
  return out;
}

/** L0 库读写端口（桌面端 = FileL0BlobStore；测试 = InMemoryL0BlobStore） */
export interface L0BlobStore {
  readonly path: string;
  /** 只读态：本进程没拿到写锁（另一个活进程在写）或构造时显式只读 */
  readonly readOnly: boolean;
  get(mem_id: string): Promise<L0Blob | null>;
  /**
   * 批量回读（批次37-A）：查阅整库 L0 时逐条取会打爆 IPC，一次取完。
   * 返回值只包含**取到**的 id——缺的留给调用方判「断链」（行说有 L0、库里没有），绝不补空信封。
   */
  getAll?(mem_ids: readonly string[]): Promise<Map<string, string>>;
  put(mem_id: string, blob: L0Blob): Promise<void>;
  delete(mem_id: string): Promise<void>;
  /** 可选同步删除：仅供 FileStorage.commitBatch 在账本落盘后调用；实现必须与 delete 同样 fail-closed。 */
  deleteNow?(mem_id: string): void;
  /** 全部条目含元数据（L0 备份卡列表用）；未实现时调用方退化为 ids()+逐条 get */
  listAll?(): Promise<Map<string, L0Blob>>;
  /** 全部持有 L0 的 mem_id（完整性核对/重建扫描用） */
  ids(): Promise<string[]>;
  count(): Promise<number>;
  /** 当前落盘字节数（预览与安全页回显；未落盘时为 0） */
  bytes(): number;
  beginBatch(): void;
  commitBatch(): void;
  close(): void;
}

/** 明文冒充 L0：显式拒绝，不做「先存明文、以后再说」 */
export class L0NotSealedError extends Error {
  readonly code = 'E_L0_NOT_SEALED';
  constructor(message: string) {
    super(message);
    this.name = 'L0NotSealedError';
  }
}

/** L0 库不可写（本进程只读构造，或写锁被另一个活进程持有）——与记忆库 StorageLockedError 同口径 */
export class L0StoreLockedError extends Error {
  readonly code = 'E_L0_STORE_LOCKED';
  constructor(message: string) {
    super(message);
    this.name = 'L0StoreLockedError';
  }
}

/** L0 库损坏隔离（与记忆库同一口径：原件改名保留，绝不静默当空库） */
export class L0StoreCorruptError extends Error {
  readonly code = 'E_L0_STORE_CORRUPT';
  constructor(
    readonly path: string,
    readonly backupPath: string | null,
    override readonly cause?: unknown,
  ) {
    super(`L0 原数据库无法读取：${path}${backupPath ? `（原件已备份到 ${backupPath}）` : ''}`);
    this.name = 'L0StoreCorruptError';
  }
}

/**
 * P2-02（2026-12-18）：判断构造 FileL0BlobStore 失败后能否安全重试。
 * 只有「结构损坏且原件确已改名隔离（backupPath 非空）」这一类才可重试——此时重试会得到干净空库。
 * load() 还会把 readFileSync 的 EACCES/ENOSPC 等非 ENOENT 错误也包成 L0StoreCorruptError，
 * 但那种情况下 backupCorrupt() 的 rename 多半同样失败 → backupPath=null；重试只会以相同原因再抛。
 * mkdirSync / acquireLock 抛的原始 NodeJS.ErrnoException 更不是损坏类，绝不能重试。
 */
export function shouldRetryL0AfterCorrupt(e: unknown): e is L0StoreCorruptError {
  return e instanceof L0StoreCorruptError && e.backupPath !== null;
}

interface L0Doc {
  version: number;
  items: Record<string, L0Blob>;
}

const L0_DOC_VERSION = 1;
// BUG-08：items 用无原型对象，杜绝 `__proto__`/`constructor`/`prototype` 类 mem_id 改写原型。
const emptyDoc = (): L0Doc => ({ version: L0_DOC_VERSION, items: Object.create(null) as Record<string, L0Blob> });

/** 只接受能解析出内容的 v2（推荐）或 v1（遗留待迁移）信封 */
export function isSealedL0(raw: string): boolean {
  if (typeof raw !== 'string' || !raw.trim()) return false;
  return parseL0EnvelopeV2(raw) !== null || parseL0Envelope(raw) !== null;
}

function assertMemId(mem_id: string): void {
  // BUG-08：与 FileStorage 同口径——拒绝原型键/越界 id，不再只校验非空字符串。
  if (!isSafeMemId(mem_id)) {
    throw new Error('E_L0_BAD_MEM_ID: L0 库 mem_id 非法（只允许字母数字 ._:-，且不得为原型键）');
  }
}

export interface FileL0BlobStoreOptions {
  /** 只读（镜像别的进程的账本）：绝不写盘、绝不取锁 */
  readonly?: boolean;
  /** 文件权限，默认 0600（只有密文，仍按敏感文件处理） */
  mode?: number;
}

/** 落盘版 L0 库：单进程主源，写锁被活进程持有时自动降级只读 */
export class FileL0BlobStore implements L0BlobStore {
  private doc: L0Doc;
  private open = true;
  private batching = false;
  private dirty = false;
  private readonly mode: boolean;
  private readonly lockPath: string;
  private ownsLock = false;
  /** 同 PID 多实例时释放前核对 token，避免误删已被替换的他人锁。 */
  private readonly lockToken = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  private lockHolder: { pid: number; at: number; token?: string } | null = null;
  private readonly fileMode: number;
  /**
   * 批次149（RISK-05）：最近一次 load() 跳过的坏条目 id（空数组 = 全部正常）。
   * 供主进程在启动后如实告知「哪些 L0 条目读不出来」——它们是断链（E_L0_MISSING_BLOB 的来源），
   * 但不再连累其它条目。读取后不清空：它是本实例的加载事实，不是一次性事件。
   */
  lastSkippedBlobs: string[] = [];

  constructor(private readonly filePath: string, opts: FileL0BlobStoreOptions = {}) {
    mkdirSync(dirname(filePath), { recursive: true });
    this.lockPath = `${filePath}.lock`;
    this.fileMode = opts.mode ?? 0o600;
    this.mode = opts.readonly === true || !this.acquireLock();
    try {
      this.doc = this.load();
    } catch (e) {
      // load 可能已把损坏原件改名并抛出；构造失败不会走 close，必须在这里释放本实例
      // 刚取得的锁，否则同进程立即重试会被自己的活 PID 锁挡成只读。
      if (this.ownsLock) this.releaseOwnLock();
      throw e;
    }
  }

  get path(): string {
    return this.filePath;
  }

  get readOnly(): boolean {
    return this.mode;
  }

  get lockedBy(): { pid: number; at: number } | null {
    return this.lockHolder;
  }

  private acquireLock(): boolean {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const fd = openSync(this.lockPath, 'wx');
        try {
          // 这里先创建再写 PID；空/半截锁必须靠下面的宽限期保护。
          writeFileSync(fd, JSON.stringify({ pid: process.pid, at: Date.now(), token: this.lockToken }), 'utf8');
        } finally {
          closeSync(fd);
        }
        this.ownsLock = true;
        return true;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
        const holder = this.readLockHolder();
        if (holder && this.pidAlive(holder.pid)) {
          this.lockHolder = holder;
          return false;
        }
        // 读不到 PID 可能是创建者尚未写完，绝不立即删除；仅确认明显陈旧后才回收。
        if (!holder) {
          const age = this.lockAgeMs();
          // 无法确认锁龄（例如 stat 失败）时同样不删， fail-closed 避免误删他人锁。
          if (age === null || age < 10_000) return false;
        }
        try { unlinkSync(this.lockPath); } catch { /* 陈旧锁删不掉：下一轮再试 */ }
      }
    }
    return false;
  }

  private lockAgeMs(): number | null {
    try { return Date.now() - statSync(this.lockPath).mtimeMs; } catch { return null; }
  }

  private readLockHolder(): { pid: number; at: number; token?: string } | null {
    try {
      const raw = JSON.parse(readFileSync(this.lockPath, 'utf8')) as { pid?: unknown; at?: unknown; token?: unknown };
      if (typeof raw?.pid === 'number') {
        return { pid: raw.pid, at: typeof raw.at === 'number' ? raw.at : 0, ...(typeof raw.token === 'string' ? { token: raw.token } : {}) };
      }
    } catch { /* 锁文件损坏视同陈旧 */ }
    return null;
  }

  /** 只删除仍由本实例持有的锁；同 PID 的新实例/替换锁绝不能被旧实例误删。 */
  private releaseOwnLock(): void {
    if (!this.ownsLock) return;
    try {
      const holder = this.readLockHolder();
      // 无法核对归属（空/半截/损坏锁）时保留，宁可留下 stale 锁也不误删他人锁。
      if (!holder) return;
      if (holder.token) {
        if (holder.token !== this.lockToken) return;
      } else if (holder.pid !== process.pid) return; // 兼容无 token 的旧锁
      unlinkSync(this.lockPath);
    } catch { /* 释放失败：交由后续 stale 判定 */ } finally {
      this.ownsLock = false;
    }
  }

  private pidAlive(pid: number): boolean {
    try { process.kill(pid, 0); return true; } catch { return false; }
  }

  private assertWritable(): void {
    if (this.mode) {
      throw new L0StoreLockedError(
        this.lockHolder
          ? 'L0 原数据库正被其它进程写入（桌面端运行中），当前为只读；写入请用桌面端。'
          : 'L0 原数据库处于只读模式，不可写入。',
      );
    }
    if (!this.open) throw new L0StoreLockedError('L0 原数据库已关闭，不可写入。');
  }

  private load(): L0Doc {
    let raw: string;
    try {
      raw = readFileSync(this.filePath, 'utf8');
    } catch (e) {
      // 不存在 = 空库（首次启动/新目录），这是正常态，不报损坏
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return emptyDoc();
      throw new L0StoreCorruptError(this.filePath, null, e);
    }
    // 整文件解析失败才整体隔离（下面 try 内只做 JSON.parse 与根形状校验）
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('shape: root 非对象');
    } catch (e) {
      throw new L0StoreCorruptError(this.filePath, this.backupCorrupt(), e);
    }
    const doc = parsed as Partial<L0Doc>;
    if (doc.items !== undefined && (typeof doc.items !== 'object' || doc.items === null || Array.isArray(doc.items))) {
      throw new L0StoreCorruptError(this.filePath, this.backupCorrupt(), new Error('shape: items 非对象'));
    }
    // 批次149（RISK-05）：逐条目容错，单条坏 blob 不再把**整库**改名隔离。
    // 旧实现遇到一个形状不对的 envelope 就 throw → 整份 memories.l0.json 被改名 .corrupt
    // → shouldRetryL0AfterCorrupt 为真 → 换空库启动 → 所有历史 L0 原文「看不见了」
    // （文件还在 .corrupt 里，但 L1 行的 has_l0 全指向空库）。这与「单条坏了不该拖垮全库」相悖。
    // 现在：坏条目跳过并计数留痕，好条目照常可用；只有整文件不可解析/根形状非法才整体隔离。
    const items: Record<string, L0Blob> = Object.create(null) as Record<string, L0Blob>;
    const skipped: string[] = [];
    for (const [id, blob] of Object.entries(doc.items ?? {})) {
      // BUG-08：加载时过滤非法 mem_id（含原型键），与 FileStorage 同口径。
      if (!isSafeMemId(id)) { skipped.push(id); continue; }
      const b = normalizeL0Blob(blob);
      if (!b) {
        skipped.push(id);
        continue;
      }
      items[id] = b;
    }
    if (skipped.length > 0) {
      // 不静默：坏条目 id 与数量进 lastSkippedBlobs，由主进程写进 main.log / 动作日志。
      this.lastSkippedBlobs = skipped;
    }
    return { version: typeof doc.version === 'number' ? doc.version : L0_DOC_VERSION, items };
  }

  /** 损坏原件改名保留（人工仍可取回），返回备份路径；只读/未取得锁时绝不动他人文件 */
  private backupCorrupt(): string | null {
    if (this.mode) return null;
    try {
      let target = `${this.filePath}.corrupt`;
      for (let i = 1; existsSync(target); i++) target = `${this.filePath}.corrupt.${i}`;
      renameSync(this.filePath, target);
      return target;
    } catch {
      return null;
    }
  }

  private persist(): void {
    // BUG-12：收敛到 atomicFile.ts 的唯一临时名 + 失败清理 + 目录 fsync + rename 前 chmod。
    // 旧实现固定 `${file}.tmp`、失败残留、rename 后 chmod、无目录 fsync，弱于记忆库且残留垃圾。
    atomicWriteFileSync(this.filePath, JSON.stringify(this.doc), { mode: this.fileMode });
  }

  private touch(): void {
    if (this.batching) this.dirty = true;
    else this.persist();
  }

  /** 写盘失败回滚内存：绝不留「内存有密文、磁盘没有」的半态 */
  private touchOrRollback(undo: () => void): void {
    try {
      this.touch();
    } catch (e) {
      undo();
      throw e;
    }
  }

  async get(mem_id: string): Promise<L0Blob | null> {
    // BUG-08：非法 mem_id（含原型键）一律视为不存在，不触碰原型链。
    if (!isSafeMemId(mem_id)) return null;
    const blob = this.doc.items[mem_id];
    return blob ? { ...blob } : null;
  }

  async getAll(mem_ids: readonly string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    for (const id of mem_ids) {
      if (!isSafeMemId(id)) continue; // BUG-08
      const blob = this.doc.items[id];
      if (blob) out.set(id, blob.envelope);
    }
    return out;
  }

  /** 全量条目（含元数据）：L0 备份卡列表用；只回引用快照，不给信封明文通道之外的写口 */
  async listAll(): Promise<Map<string, L0Blob>> {
    const out = new Map<string, L0Blob>();
    for (const [id, blob] of Object.entries(this.doc.items)) out.set(id, { ...blob });
    return out;
  }

  async put(mem_id: string, blob: L0Blob): Promise<void> {
    this.assertWritable();
    assertMemId(mem_id);
    if (!isSealedL0(blob?.envelope ?? '')) {
      throw new L0NotSealedError(`L0 库只收已封存信封：${mem_id} 的正文不是 v2/v1 信封（明文不许进 L0 库）`);
    }
    const prev = this.doc.items[mem_id];
    const next = normalizeL0Blob(blob);
    if (!next) throw new L0NotSealedError(`L0 库写入条目形状非法：${mem_id}`);
    this.doc.items[mem_id] = next;
    this.touchOrRollback(() => {
      if (prev === undefined) delete this.doc.items[mem_id];
      else this.doc.items[mem_id] = prev;
    });
  }

  async delete(mem_id: string): Promise<void> {
    this.deleteNow(mem_id);
  }

  deleteNow(mem_id: string): void {
    this.assertWritable();
    if (!isSafeMemId(mem_id)) return; // BUG-08：非法 id 幂等忽略，不触碰原型链
    const prev = this.doc.items[mem_id];
    if (prev === undefined) return; // 幂等
    delete this.doc.items[mem_id];
    this.touchOrRollback(() => {
      this.doc.items[mem_id] = prev;
    });
  }

  async ids(): Promise<string[]> {
    return Object.keys(this.doc.items);
  }

  async count(): Promise<number> {
    return Object.keys(this.doc.items).length;
  }

  bytes(): number {
    try {
      return statSync(this.filePath).size;
    } catch {
      return 0;
    }
  }

  beginBatch(): void {
    this.assertWritable();
    this.batching = true;
  }

  /** 与 FileStorage.commitBatch 同口径：写盘失败保留批次，绝不「标已提交、实际没落盘」 */
  commitBatch(): void {
    // close() 在 open=false 前提交；关闭后的晚到提交不能因 batching=false 静默成功。
    if (!this.open) this.assertWritable();
    if (!this.batching) return;
    if (!this.dirty) {
      this.batching = false;
      return;
    }
    this.persist();
    this.batching = false;
    this.dirty = false;
  }

  close(): void {
    if (!this.open) return;
    if (this.mode) { this.open = false; return; }
    this.commitBatch();
    this.open = false;
    this.releaseOwnLock();
  }
}

/** 测试用内存 L0 库（与 InMemoryStorage 配套，保持同一套断言写法） */
export class InMemoryL0BlobStore implements L0BlobStore {
  private readonly items = new Map<string, L0Blob>();
  readonly path = '<memory>';
  readonly readOnly = false;

  async get(mem_id: string): Promise<L0Blob | null> {
    return this.items.get(mem_id) ?? null;
  }

  async getAll(mem_ids: readonly string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    for (const id of mem_ids) {
      const blob = this.items.get(id);
      if (blob) out.set(id, blob.envelope);
    }
    return out;
  }

  async put(mem_id: string, blob: L0Blob): Promise<void> {
    assertMemId(mem_id);
    if (!isSealedL0(blob?.envelope ?? '')) {
      throw new L0NotSealedError(`L0 库只收已封存信封：${mem_id}`);
    }
    this.items.set(mem_id, { ...blob });
  }

  async delete(mem_id: string): Promise<void> {
    this.deleteNow(mem_id);
  }

  deleteNow(mem_id: string): void {
    this.items.delete(mem_id);
  }

  async ids(): Promise<string[]> {
    return [...this.items.keys()];
  }

  async count(): Promise<number> {
    return this.items.size;
  }

  async listAll(): Promise<Map<string, L0Blob>> {
    const out = new Map<string, L0Blob>();
    for (const [id, blob] of this.items) out.set(id, { ...blob });
    return out;
  }

  bytes(): number {
    let n = 0;
    for (const b of this.items.values()) n += b.envelope.length;
    return n;
  }

  beginBatch(): void { /* 内存实现无需批量 */ }
  commitBatch(): void { /* 内存实现无需批量 */ }
  close(): void { /* 内存实现无需关闭 */ }
}

export default FileL0BlobStore;
