// 文件落盘实现（node-only）：pending 队列持久化到 <dir>/pending-<id>.json。
// 仅桌面主进程 / MCP server 引用，绝不进入浏览器构建图（避免 node:fs 被 web 打包）。
//
// 安全约束（P0-2）：文件里**只允许密文**。没有注入 PendingCodec 时构造即抛错，
// 绝不提供“默认明文”回退；旧版本遗留的明文 pending 文件仍可读取（迁移兼容），
// 但下一次写入一律是密文。
import { mkdir, open, writeFile, readdir, readFile, unlink, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { MemAgentError } from './errors.ts';
import type { PendingCodec, PendingStore, PendingStoreIssue, PendingWrite } from './pendingWrites.ts';

const SEALED_SCHEMA = 'memagent.pending.v1';

/**
 * 批次148（BUG-08）：条目最小形状校验。
 * 旧明文条目只按 `status === 'pending'` 收下，缺 content 的残档会让下游
 * `summarizePendingWrites` 的 `it.content.length` 抛 TypeError，进而让整条只读 IPC 失败、
 * 一条坏数据锁死整个待重放视图。形状不合法一律按「损坏」隔离（原件改名保留）。
 */
function isPendingShapeValid(item: PendingWrite): boolean {
  return typeof item.id === 'string' && item.id !== ''
    && typeof item.content === 'string'
    && typeof item.category === 'string'
    && typeof item.project_id === 'string'
    && typeof item.created_at === 'number';
}

/**
 * 批次149（BUG-10）：给隔离/隔离失败补一条日志出口。
 * 旧实现 `issues()` 全仓只有测试在用，主进程既不 actionLog 也不进审计——
 * 而「把一条合法写入改名移出队列」是改文件系统的写动作，零日志等于静默丢数据。
 * FilePendingStore 属 node-only 层，不直接依赖 main 的 actionLog，改用注入回调（默认不记）。
 */
export type PendingIssueLogger = (issue: PendingStoreIssue) => void;

/**
 * 落盘 pending 队列。
 * 进程重启后仍在（L0 写密钥同时也被清空，条目保持 pending 直到下次解锁再重放）。
 */
export class FilePendingStore implements PendingStore {
  /** P2-19：损坏/无法解密的条目不再无声跳过——隔离到 sidecar 并留下可查询的 issue。 */
  private lastIssues: PendingStoreIssue[] = [];

  constructor(
    private readonly dir: string,
    private readonly codec: PendingCodec,
    /** 批次149（BUG-10）：issue 回调（主进程注入 actionLog，测试可不传） */
    private readonly onIssue: PendingIssueLogger = () => undefined,
  ) {
    if (!codec || typeof codec.seal !== 'function' || typeof codec.open !== 'function') {
      throw new MemAgentError('E_PENDING_NO_CODEC', 'FilePendingStore 必须注入加密器：拒绝把 L0 原文明文落盘');
    }
  }

  private pathOf(id: string): string {
    return join(this.dir, `pending-${id}.json`);
  }

  /**
   * BUG-13：enqueue 与 patch 共用的原子写路径——临时文件 + fsync + rename + 失败清理。
   * 旧实现 patch 只 writeFile→rename、无 fsync，attempts/last_error/retry_not_before 是死信判定的
   * 唯一依据，掉电后可能回退到旧值；enqueue 已有 fsync，两条路径语义不一致。
   */
  private async writeAtomicWithFsync(path: string, text: string): Promise<void> {
    const tmp = `${path}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    await writeFile(tmp, text, { encoding: 'utf8', mode: 0o600 });
    try {
      const fh = await open(tmp, 'r+');
      try {
        await fh.sync();
      } finally {
        await fh.close();
      }
      await rename(tmp, path);
    } catch (e) {
      // 半成品临时文件绝不能留在队列目录里冒充条目。
      await unlink(tmp).catch(() => undefined);
      throw e;
    }
  }

  async enqueue(item: PendingWrite): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    const payload = await this.codec.seal(JSON.stringify(item));
    // 批次148（BUG-01）：入队必须与 patch() 走同一条原子路径（临时文件 + fsync + rename）。
    // 旧实现直接 writeFile 到最终路径 —— 12s 的 l0:pendingWrites 状态轮询可能正好读到半截 JSON，
    // 被 scan(true) 当「损坏」改名隔离，这条写入从此永不重放（静默丢数据）。
    await this.writeAtomicWithFsync(this.pathOf(item.id), `${JSON.stringify({ schema: SEALED_SCHEMA, payload })}\n`);
  }

  /**
   * 扫描队列。quarantine=true（list 路径）会把损坏条目改名隔离并留 issue；
   * quarantine=false（count 路径）纯只读——绝不写文件系统、不覆盖 lastIssues。
   * RISK-03 修复（2026-12-17）：原 count() 直接调 list()，导致「看似只读的统计」会静默
   * rename 损坏文件；多实例并发调用时 rename 还可能竞争。读写职责在此分离。
   */
  private async scan(quarantine: boolean): Promise<PendingWrite[]> {
    let names: string[];
    try {
      names = await readdir(this.dir);
    } catch {
      return [];
    }
    const items: PendingWrite[] = [];
    const issues: PendingStoreIssue[] = [];
    for (const name of names) {
      if (!name.startsWith('pending-') || !name.endsWith('.json')) continue;
      const src = join(this.dir, name);
      let raw: string;
      try {
        raw = await readFile(src, 'utf8');
      } catch (e) {
        // 批次148（BUG-01/BUG-10）：读失败 ≠ 文件损坏。杀软/索引服务瞬时占用（EBUSY/EPERM）、
        // 并发 rename 的窗口（ENOENT）都曾把一条**合法**条目改名隔离 → 写入永久丢失。
        // 读不到一律跳过、下一轮再读，绝不因此改名。
        if (!quarantine) continue;
        const code = (e as NodeJS.ErrnoException)?.code ?? '';
        if (code === 'ENOENT') continue; // 已被 remove()/rename 处理，属正常并发
        issues.push({ file: name, action: 'unreadable', error: String((e as Error)?.message ?? e) });
        continue;
      }
      try {
        const obj = JSON.parse(raw) as { schema?: unknown; payload?: unknown } & Partial<PendingWrite>;
        let item: PendingWrite;
        if (obj.schema === SEALED_SCHEMA) {
          if (typeof obj.payload !== 'string') throw new Error('封印条目缺 payload');
          item = JSON.parse(await this.codec.open(obj.payload)) as PendingWrite;
        } else if (obj && obj.status === 'pending') {
          // 旧版本迁移：只读兼容，成功重放后由 remove() 删除；绝不再写回明文。
          item = obj as PendingWrite;
        } else {
          continue;
        }
        if (item && item.status === 'pending' && !isPendingShapeValid(item)) {
          throw new Error('条目形状不合法（缺 id/content/category/project_id）');
        }
        if (item && item.status === 'pending') items.push(item);
      } catch (e) {
        if (!quarantine) continue; // 只读扫描：跳过损坏条目，不改名、不留 issue
        // 损坏 / 半写 / 解密失败：不阻断其它条目，但必须留痕。
        // 改名隔离（原件字节不动）→ issues() 可查；下次 list 不再重复报同一条。
        const dst = `${src}.corrupt-${Date.now()}`;
        try {
          await rename(src, dst);
          const issue: PendingStoreIssue = { file: name, action: 'quarantine', error: String((e as Error)?.message ?? e) };
          issues.push(issue);
          // 批次149（BUG-10）：隔离是写动作，必须留日志（旧实现零日志 = 静默丢数据）
          this.onIssue(issue);
        } catch (renameErr) {
          const issue: PendingStoreIssue = { file: name, action: 'unreadable', error: `${String((e as Error)?.message ?? e)}；隔离失败：${String((renameErr as Error)?.message ?? renameErr)}` };
          issues.push(issue);
          this.onIssue(issue);
        }
      }
    }
    if (quarantine) {
      this.lastIssues = issues;
      if (issues.length > 0) {
        console.warn('[pending] 发现损坏的待重放条目，已隔离/保留原件', issues);
      }
    }
    items.sort((a, b) => a.created_at - b.created_at);
    return items;
  }

  async list(): Promise<PendingWrite[]> {
    return this.scan(true);
  }

  async remove(id: string): Promise<void> {
    try {
      await unlink(this.pathOf(id));
    } catch (e) {
      // 批次148（RISK-07）：只吞「本来就没有」，其余（EPERM/EBUSY）必须如实上抛——
      // 旧实现吞掉一切错误，flush 会把「删不掉」当成功，条目下一轮被重复重放。
      if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') return;
      throw e;
    }
  }

  /**
   * 批次147（BUG-P3/RISK-P2）：原地更新一条 pending 的可排查字段（attempts/last_error）。
   * 读 → 解密 → 合并 → 再封存 → 同路径原子写回。旧明文条目借此迁移成密文（纪律：绝不写回明文）。
   * 目标不存在时静默返回（与 remove 的幂等口径一致：重放刚成功移除后到达的 patch 不报错）。
   * R-02：同 ID 并发 patch/enqueue/remove 走 promise 链互斥（读改写不再交错丢更新）；
   * 只 ENOENT 静默，其余读取/解密/写回错误如实上抛（吞错范围不再过宽）。
   */
  async patch(id: string, patch: Partial<PendingWrite>): Promise<void> {
    const entry = this.patchQueues.get(id);
    const prev: Promise<void> = entry ? entry.p : Promise.resolve();
    const job = prev.then(() => this.patchLocked(id, patch));
    const tail = job.catch(() => {}); // 队列挂被 catch 的尾巴，防未处理拒绝
    this.patchQueues.set(id, { p: tail });
    // settle 后自删：Map 只保留在途条目，不会随 ID 数无限增长
    void tail.then(() => {
      const cur = this.patchQueues.get(id);
      if (cur && cur.p === tail) this.patchQueues.delete(id);
    });
    return job;
  }

  /** R-02：同 ID 的 patch 串行化队列（value 为该 ID 当前在途链的尾巴） */
  private patchQueues = new Map<string, { p: Promise<void> }>();

  private async patchLocked(id: string, patch: Partial<PendingWrite>): Promise<void> {
    const path = this.pathOf(id);
    let raw: string;
    try {
      raw = await readFile(path, 'utf8');
    } catch (e) {
      // R-02：只吞「本来就没有」；EACCES/EBUSY 等其余错误上抛，调用方可见真失败
      if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') return;
      throw e;
    }
    let obj: { schema?: unknown; payload?: unknown } & Partial<PendingWrite>;
    try {
      obj = JSON.parse(raw) as { schema?: unknown; payload?: unknown } & Partial<PendingWrite>;
    } catch (e) {
      // 损坏 JSON 不再静默吞掉：结构损坏是数据事实，必须让调用方知道 patch 没有生效
      throw new Error(`pending 条目 JSON 解析失败（${id}）：${(e as Error)?.message ?? String(e)}`);
    }
    let item: PendingWrite;
    if (obj.schema === SEALED_SCHEMA) {
      if (typeof obj.payload !== 'string') throw new Error(`pending 条目 payload 类型非法（${id}）`);
      item = JSON.parse(await this.codec.open(obj.payload)) as PendingWrite;
    } else if (obj && obj.status === 'pending') {
      item = obj as PendingWrite; // 旧明文迁移：本次写回即封存
    } else {
      return;
    }
    const merged = { ...item, ...patch };
    const payload = await this.codec.seal(JSON.stringify(merged));
    // BUG-13：与 enqueue 同走 fsync 原子路径；写回失败由 writeAtomicWithFsync 清半成品。
    await this.writeAtomicWithFsync(path, `${JSON.stringify({ schema: SEALED_SCHEMA, payload })}\n`);
  }

  async count(): Promise<number> {
    // RISK-03：只读扫描，不触发损坏条目隔离（副作用收敛到显式 list()）。
    return (await this.scan(false)).length;
  }

  issues(): PendingStoreIssue[] {
    return [...this.lastIssues];
  }
}
