// 落盘兜底队列（A3 §4.4.4 / 批次44-D4）
//
// 目的：L0 写密钥「锁屏/休眠/退出/重启/手动锁定」期间（writeDek 不在内存），write_memory 原本会
// 直接抛 E_L0_LOCKED 丢失本次内容。本模块让写入不再丢：锁定时先入 pending 队列，待写密钥解锁后由
// flush 原样重放落库。落盘形态对齐 external-source/.../ops/pending/*.json（<stamp>-<rand>.json + status）。
//
// 分层：
//   · 本文件：纯逻辑 + 内存实现 + 接口（不依赖 node:fs，可被浏览器端 agent.ts 安全引用）
//   · pendingStoreFile.ts：node-only 的文件落盘实现（仅桌面/MCP server 引用）
import { ulid } from './ulid.ts';
import type { MemReq } from './types.ts';

/** 内容指纹（纯 JS，浏览器端也可用）：用于 pending 内容级去重，非加密强度。 */
function contentFingerprint(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = (((h << 5) + h) + s.charCodeAt(i)) >>> 0;
  return `fp${h.toString(16)}`;
}

/** write_memory 的扩展打分旋钮（与 memories.ts parseWriteKnobs 的返回形态一致） */
export type WriteKnobs = Pick<
  { importance?: number; confidence?: number; half_life_days?: number; tags?: string[] },
  'importance' | 'confidence' | 'half_life_days' | 'tags'
>;

/** 一条待重放的写入（落盘 JSON 的同形态） */
export interface PendingWrite extends MemReq, WriteKnobs {
  id: string;
  status: 'pending';
  created_at: number;
  /** REQ-013 / C2：内容指纹，enqueue 时用于内容级幂等去重（同 content 不重复入队） */
  content_hash?: string;
  /** 2026-12-05：入队账户三元组。旧记录无此字段时只能由本机引导账户重放，避免跨用户重放。 */
  enterprise_id?: string;
  team_id?: string;
  created_by?: string;
}

/** 待重放队列的存储端口（内存 / 文件 两种实现） */
export interface PendingStoreIssue {
  file: string;
  /** quarantine = 已改名隔离（原件保留）；unreadable = 读取失败且无法隔离 */
  action: 'quarantine' | 'unreadable';
  error: string;
}

export interface PendingIdentity {
  enterprise_id?: string;
  team_id?: string;
  user_id?: string;
  is_admin?: boolean;
  kernel_user_id?: string;
}

function pendingBelongsTo(it: PendingWrite, identity: PendingIdentity): boolean {
  const sameUser = it.created_by === identity.user_id
    || (!it.created_by && (identity.is_admin === true
      || Boolean(identity.kernel_user_id && identity.user_id === identity.kernel_user_id)));
  return sameUser
    && (it.enterprise_id || 'e1') === (identity.enterprise_id || 'e1')
    && (it.team_id || 't1') === (identity.team_id || 't1');
}

export interface PendingStore {
  enqueue(item: PendingWrite): Promise<void>;
  list(): Promise<PendingWrite[]>;
  remove(id: string): Promise<void>;
  count(): Promise<number>;
  /** P2-19：最近一次 list() 遇到并隔离的损坏条目；不静默吞掉。 */
  issues?(): PendingStoreIssue[];
}

/** pending 内容静态加密端口；实现见 pendingCrypto.ts（文件实现必须注入，绝不回退明文） */
export interface PendingCodec {
  seal(plain: string): Promise<string>;
  open(sealed: string): Promise<string>;
}

/** 内存实现（单元测试 / 无持久化要求的场景；默认兜底） */
export class MemoryPendingStore implements PendingStore {
  private items: PendingWrite[] = [];
  async enqueue(item: PendingWrite): Promise<void> {
    this.items.push(item);
  }
  async list(): Promise<PendingWrite[]> {
    return [...this.items];
  }
  async remove(id: string): Promise<void> {
    this.items = this.items.filter((i) => i.id !== id);
  }
  async count(): Promise<number> {
    return this.items.length;
  }
}

/**
 * pending 队列编排：enqueue（锁定时暂存）→ flush（解锁后重放）。
 * flush 按 created_at 升序逐条重放，成功即移除；仍被锁或出错则保留待下次重放。
 */
export class PendingWrites {
  constructor(private readonly store: PendingStore) {}

  /**
   * RISK-01 修复（2026-12-17）：enqueue 的「查重→入队」与 flush 的「列出→重放→移除」都是
   * 跨 await 的读-改-写序列。并发时两个 enqueue 可同时查重为空后各自入队（内容幂等失效）；
   * 更隐蔽的是 flush 已取 list 快照后、remove 前若同内容 enqueue，会命中尚未移除的 dup 直接
   * 返回旧 id，随后该 dup 被 flush 删除 → 本次写入凭空丢失。用 promise 链把两者串行化，
   * 一次堵住两个窗口。count() 只读，不入锁。
   */
  private lock: Promise<unknown> = Promise.resolve();
  private withLock<T>(fn: () => Promise<T>): Promise<T> {
    // 上一级无论 resolve/reject 都要释放锁，否则一次失败会永久卡死后续入队。
    const run = this.lock.then(fn, fn);
    // 锁只等待 run 结束，且吞掉其错误（错误仍由 run 返回给原调用方），避免 unhandled rejection。
    this.lock = run.then(() => undefined, () => undefined);
    return run;
  }

  /** 入队一条写入；identity 用于后续只重放本账户的条目；返回 pending_id。 */
  async enqueue(req: MemReq & WriteKnobs, identity?: { enterprise_id?: string; team_id?: string; user_id?: string }): Promise<string> {
    return this.withLock(() => this.enqueueLocked(req, identity));
  }

  private async enqueueLocked(req: MemReq & WriteKnobs, identity?: { enterprise_id?: string; team_id?: string; user_id?: string }): Promise<string> {
    const contentHash = contentFingerprint(req.content ?? '');
    // REQ-013 / C2：内容级幂等——同 content 已 pending 则不重复入队（断点续传 / 重发不重复落库）。
    // 不破坏「pending ≠ 成功」语义：去重只是不入队，写入仍须经 flush 解锁重放才算成功。
    const existing = await this.store.list();
    const dup = existing.find((i) => i.status === 'pending' && i.content_hash === contentHash
      && i.created_by === identity?.user_id
      && (i.enterprise_id || 'e1') === (identity?.enterprise_id || 'e1')
      && (i.team_id || 't1') === (identity?.team_id || 't1'));
    if (dup) return dup.id;
    const item: PendingWrite = {
      ...req,
      id: `pend_${ulid()}`,
      status: 'pending',
      created_at: Date.now(),
      content_hash: contentHash,
      ...(identity?.enterprise_id ? { enterprise_id: identity.enterprise_id } : {}),
      ...(identity?.team_id ? { team_id: identity.team_id } : {}),
      ...(identity?.user_id ? { created_by: identity.user_id } : {}),
    };
    await this.store.enqueue(item);
    return item.id;
  }

  async count(identity?: PendingIdentity): Promise<number> {
    if (!identity) return this.store.count();
    const items = await this.store.list();
    return items.filter((it) => it.status === 'pending' && pendingBelongsTo(it, identity)).length;
  }

  /**
   * 重放所有 pending：解锁后调用，writeFn 即内核 write。
   * 仍锁定（E_L0_LOCKED）或任何错误 → 该条保留、failed 计数，不影响其它条目。
   * 队列为空 → 直接短路返回，零开销。
   */
  async flush(
    writeFn: (req: MemReq & WriteKnobs) => Promise<unknown>,
    identity?: PendingIdentity,
  ): Promise<{ flushed: number; failed: number }> {
    return this.withLock(() => this.flushLocked(writeFn, identity));
  }

  private async flushLocked(
    writeFn: (req: MemReq & WriteKnobs) => Promise<unknown>,
    identity?: PendingIdentity,
  ): Promise<{ flushed: number; failed: number }> {
    const all = await this.store.list();
    if (all.length === 0) return { flushed: 0, failed: 0 };
    // 未传 identity 的旧调用保持原行为（仅测试/本机后台）；MCP 必须传。
    const items = identity === undefined ? all : all.filter((it) => pendingBelongsTo(it, identity));
    let flushed = 0;
    let failed = 0;
    for (const it of items) {
      try {
        await writeFn(it);
        await this.store.remove(it.id);
        flushed += 1;
      } catch {
        failed += 1;
      }
    }
    return { flushed, failed };
  }
}
