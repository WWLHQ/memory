// 个人记忆独立文件存储（桌面主进程）：<dataRoot>/personal-memory.db.json。
//
// - 与 memories.db.json / 审计账本分开，互不波及；
// - 每次变更整文件原子写（同目录临时文件 + rename），进程内串行化写入；
// - 单写者（主进程），不做跨进程锁；第二轮同步再做幂等与冲突裁决。
import {
  closeSync, copyFileSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { dirname } from 'node:path';
import type { PersonalEntry, PersonalMemoryStore } from './personalStore.ts';
import { normalizePersonalEntry } from './personalStore.ts';

interface FileShape {
  schema: 1;
  entries: PersonalEntry[];
}

function isEntry(v: unknown): v is PersonalEntry {
  if (!v || typeof v !== 'object') return false;
  const e = v as Partial<PersonalEntry>;
  return typeof e.id === 'string' && typeof e.owner === 'string'
    && typeof e.content === 'string' && typeof e.state === 'string'
    && typeof e.version === 'number' && typeof e.deleted === 'boolean';
}

export class FilePersonalStore implements PersonalMemoryStore {
  private readonly file: string;
  private loaded = false;
  /** key = owner\0id */
  private entries = new Map<string, PersonalEntry>();
  /** 写队列：同一进程内的变更串行落盘 */
  private queue: Promise<void> = Promise.resolve();

  constructor(file: string) {
    this.file = file;
  }

  private key(owner: string, id: string): string {
    return `${owner}\u0000${id}`;
  }

  private ensureLoaded(): void {
    if (this.loaded) return;
    try {
      const raw = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<FileShape>;
      if (!raw || typeof raw !== 'object' || !Array.isArray(raw.entries)) {
        throw new Error('形状不符：期望 { schema:1, entries:[] }');
      }
      const next = new Map<string, PersonalEntry>();
      for (const e of raw.entries) {
        if (!isEntry(e)) throw new Error('存在结构非法的条目（缺 id/owner/content/state/version/deleted）');
        // 第一轮条目缺 sha256/vclock/同步字段：只补元数据，不改正文与状态（旧值原样可读）
        next.set(this.key(e.owner, e.id), normalizePersonalEntry(e));
      }
      this.entries = next;
      this.loaded = true;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      // 首次启动 / 文件不存在：空表（不创建文件，等第一次真实写入）
      if (code === 'ENOENT') {
        this.loaded = true;
        return;
      }
      // 批次49 P1-5：损坏绝不当空库继续读/写——那会在下一次 put 时用空表覆盖整个文件。
      // 保留原件 + 复制 .corrupt-<ts> 备份，然后显式报错；由用户移走/修复后重启恢复。
      let backup: string | null = null;
      if (existsSync(this.file)) {
        try {
          backup = `${this.file}.corrupt-${Date.now()}`;
          copyFileSync(this.file, backup);
        } catch {
          backup = null;
        }
      }
      const reason = String((e as Error)?.message ?? e);
      throw new Error(`E_PERSONAL_STORE_CORRUPT 个人记忆库损坏（${this.file}）：${reason}${backup ? `；已备份到 ${backup}` : ''}`);
    }
  }

  /** 同步原子写：写 tmp → fsync → rename；断电后旧文件或新文件至少有一个完整版本。 */
  private save(): void {
    mkdirSync(dirname(this.file), { recursive: true });
    const body: FileShape = { schema: 1, entries: [...this.entries.values()] };
    const tmp = `${this.file}.tmp-${process.pid}-${Date.now()}`;
    try {
      writeFileSync(tmp, JSON.stringify(body), { encoding: 'utf8', mode: 0o600 });
      const fd = openSync(tmp, 'r+');
      try {
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      renameSync(tmp, this.file);
      // 目录 fsync 让 rename 本身也持久化；Windows 不支持打开目录时尽力而为。
      try {
        const dirFd = openSync(dirname(this.file), 'r');
        try {
          fsyncSync(dirFd);
        } finally {
          closeSync(dirFd);
        }
      } catch {
        // 平台不支持目录 fsync：忽略（文件级 fsync 已生效）
      }
    } catch (e) {
      try { unlinkSync(tmp); } catch { /* 临时文件清不掉不覆盖主错误 */ }
      throw e;
    }
  }

  async list(owner: string, opts: { includeDeleted?: boolean } = {}): Promise<PersonalEntry[]> {
    this.ensureLoaded();
    const out: PersonalEntry[] = [];
    for (const e of this.entries.values()) {
      if (e.owner !== owner) continue;
      if (e.deleted && !opts.includeDeleted) continue;
      out.push({ ...e });
    }
    return out.sort((a, b) => (b.delivered_at - a.delivered_at) || b.id.localeCompare(a.id));
  }

  async get(owner: string, id: string): Promise<PersonalEntry | null> {
    this.ensureLoaded();
    const e = this.entries.get(this.key(owner, id));
    if (!e || e.deleted) return null;
    return { ...e };
  }

  async put(entry: PersonalEntry): Promise<void> {
    const run = this.queue.then(() => {
      this.ensureLoaded();
      const key = this.key(entry.owner, entry.id);
      // B-10：先备份旧值，save 失败必须回滚内存——否则后续读取暴露未持久化数据，
      // 重试/重启后状态分叉。原子写 save() 失败时磁盘保证是旧版本，内存也回到旧版本。
      const previous = this.entries.get(key);
      const next = normalizePersonalEntry({ ...entry });
      this.entries.set(key, next);
      try {
        this.save();
      } catch (e) {
        if (previous === undefined) this.entries.delete(key);
        else this.entries.set(key, previous);
        throw e;
      }
    });
    this.queue = run.catch(() => { /* 队列不因单次失败卡死；错误仍抛给本次调用方 */ });
    return run;
  }
}
