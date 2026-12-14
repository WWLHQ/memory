// 知识库旁表存储（KB-MOUNT v1 §1.3 / §2.4）。
// 语义：
// - JSON 文件走同步原子写（atomicWriteFileSync），崩溃只会看到旧/新完整文件；
// - JSONL 追加写 + 读时按 id 折叠（同 id 后者覆盖），相当于「追加即更新」；
// - 旁表可丢弃、可重建；Memory 主表是唯一账本（§2.4 不变量 6）。
// 不写 memories.db.json / memories.l0.json，不新增审计文件（审计复用 audit.jsonl）。
import { appendFileSync, existsSync, mkdirSync, readFileSync, unlinkSync } from 'node:fs';
import { dirname } from 'node:path';
import { atomicWriteFileSync } from '../atomicFile.ts';
import { KB_FILES, knowledgePath, knowledgeRoot } from './paths.ts';
import type {
  KbChunk,
  KbDocument,
  KbItem,
  KbScanState,
  KbSource,
  KbTombstone,
} from './types.ts';

/** 扫描锁有效期：30 分钟（§3.6 第 6 条） */
const LOCK_TTL_MS = 30 * 60 * 1000;

/** 默认空状态 */
export function emptyScanState(): KbScanState {
  return { last_commit_seq: 0, last_scan_at: null, lock: null, last_stats: null };
}

/** 读 JSON 文件；不存在或损坏返回 fallback（损坏不抛，避免一个坏文件阻断整轮扫描） */
function readJson<T>(path: string, fallback: T): T {
  if (!existsSync(path)) return fallback;
  try {
    const raw = readFileSync(path, 'utf8');
    if (raw.trim() === '') return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/** 原子写 JSON（目录不存在则先建） */
function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  atomicWriteFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

/** 读 JSONL，按 id 字段折叠（后出现的覆盖先出现的） */
function readJsonlById<T>(path: string, idOf: (row: T) => string): T[] {
  if (!existsSync(path)) return [];
  const map = new Map<string, T>();
  let raw = '';
  try {
    raw = readFileSync(path, 'utf8');
  } catch {
    return [];
  }
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (trimmed === '') continue;
    try {
      const row = JSON.parse(trimmed) as T;
      map.set(idOf(row), row);
    } catch {
      // 半截行（崩溃残留）：跳过，不阻断读取
    }
  }
  return [...map.values()];
}

/** 追加 JSONL（一行一条） */
function appendJsonl(path: string, rows: unknown[]): void {
  if (rows.length === 0) return;
  mkdirSync(dirname(path), { recursive: true });
  const payload = `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`;
  appendFileSync(path, payload, 'utf8');
}

/** 旁表存储句柄 */
export class KbStore {
  constructor(private readonly dataRoot: string) {}

  /** 旁表根目录 */
  get root(): string {
    return knowledgeRoot(this.dataRoot);
  }

  /** 确保目录存在 */
  ensure(): void {
    mkdirSync(this.root, { recursive: true });
  }

  // ---- sources ----

  loadSources(): KbSource[] {
    return readJson<KbSource[]>(knowledgePath(this.dataRoot, KB_FILES.sources), []);
  }

  saveSources(sources: KbSource[]): void {
    writeJson(knowledgePath(this.dataRoot, KB_FILES.sources), sources);
  }

  /** 新增或替换一个 source（按 source_id） */
  upsertSource(source: KbSource): KbSource[] {
    const sources = this.loadSources();
    const index = sources.findIndex((s) => s.source_id === source.source_id);
    if (index >= 0) sources[index] = source;
    else sources.push(source);
    this.saveSources(sources);
    return sources;
  }

  // ---- catalog ----

  loadCatalog(): Map<string, KbDocument> {
    const rows = readJson<KbDocument[]>(knowledgePath(this.dataRoot, KB_FILES.catalog), []);
    return new Map(rows.map((doc) => [doc.doc_id, doc]));
  }

  saveCatalog(docs: Map<string, KbDocument>): void {
    // 稳定排序：按 path 输出，便于人工比对与 diff
    const rows = [...docs.values()].sort((a, b) => a.path.localeCompare(b.path));
    writeJson(knowledgePath(this.dataRoot, KB_FILES.catalog), rows);
  }

  // ---- state ----

  loadState(): KbScanState {
    return readJson<KbScanState>(knowledgePath(this.dataRoot, KB_FILES.state), emptyScanState());
  }

  saveState(state: KbScanState): void {
    writeJson(knowledgePath(this.dataRoot, KB_FILES.state), state);
  }

  // ---- chunks ----

  appendChunks(chunks: KbChunk[]): void {
    appendJsonl(knowledgePath(this.dataRoot, KB_FILES.chunks), chunks);
  }

  loadChunks(): KbChunk[] {
    return readJsonlById<KbChunk>(knowledgePath(this.dataRoot, KB_FILES.chunks), (row) => row.chunk_id);
  }

  /** 取某文档的全部块（按 ordinal 升序） */
  loadChunksOfDoc(docId: string): KbChunk[] {
    return this.loadChunks()
      .filter((chunk) => chunk.doc_id === docId)
      .sort((a, b) => a.ordinal - b.ordinal);
  }

  // ---- items ----

  appendItems(items: KbItem[]): void {
    appendJsonl(knowledgePath(this.dataRoot, KB_FILES.items), items);
  }

  loadItems(): KbItem[] {
    return readJsonlById<KbItem>(knowledgePath(this.dataRoot, KB_FILES.items), (row) => row.item_id);
  }

  // ---- tombstones ----

  appendTombstones(rows: KbTombstone[]): void {
    appendJsonl(knowledgePath(this.dataRoot, KB_FILES.tombstones), rows);
  }

  loadTombstones(): KbTombstone[] {
    if (!existsSync(knowledgePath(this.dataRoot, KB_FILES.tombstones))) return [];
    try {
      const raw = readFileSync(knowledgePath(this.dataRoot, KB_FILES.tombstones), 'utf8');
      return raw
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line !== '')
        .flatMap((line) => {
          try {
            return [JSON.parse(line) as KbTombstone];
          } catch {
            return [];
          }
        });
    } catch {
      return [];
    }
  }

  // ---- 扫描锁 ----

  /**
   * 尝试获取扫描锁（§3.6 第 6 条）：同一 source 同时只允许 1 个扫描。
   * 锁带 pid + 取得时间，超过 30 分钟自动过期（进程被强杀时不至于永久锁死）。
   */
  tryAcquireLock(pid: number, now = Date.now()): { ok: boolean; heldBy: number | null } {
    const state = this.loadState();
    if (state.lock !== null && now - state.lock.acquired_at <= LOCK_TTL_MS && state.lock.pid !== pid) {
      return { ok: false, heldBy: state.lock.pid };
    }
    state.lock = { pid, acquired_at: now };
    this.saveState(state);
    return { ok: true, heldBy: null };
  }

  /** 释放锁（只有持有者能释放） */
  releaseLock(pid: number): void {
    const state = this.loadState();
    if (state.lock !== null && state.lock.pid === pid) {
      state.lock = null;
      this.saveState(state);
    }
  }

  /** 强制清除过期锁（30 分钟 TTL 已过，供 UI 手动「解锁」） */
  clearStaleLock(now = Date.now()): boolean {
    const state = this.loadState();
    if (state.lock === null) return false;
    if (now - state.lock.acquired_at <= LOCK_TTL_MS) return false;
    state.lock = null;
    this.saveState(state);
    return true;
  }

  // ---- 维护 ----

  /** 旁表体积（UI 展示用；不含向量文件） */
  sizes(): { catalog_bytes: number; chunks_bytes: number; items_bytes: number } {
    const sizeOf = (path: string): number => {
      try {
        return readFileSync(path).length;
      } catch {
        return 0;
      }
    };
    return {
      catalog_bytes: sizeOf(knowledgePath(this.dataRoot, KB_FILES.catalog)),
      chunks_bytes: sizeOf(knowledgePath(this.dataRoot, KB_FILES.chunks)),
      items_bytes: sizeOf(knowledgePath(this.dataRoot, KB_FILES.items)),
    };
  }

  /** 删除单个旁表文件（重建流程用；不触碰 Memory 主表） */
  removeFile(fileName: (typeof KB_FILES)[keyof typeof KB_FILES]): void {
    const path = knowledgePath(this.dataRoot, fileName);
    if (existsSync(path)) unlinkSync(path);
  }
}
