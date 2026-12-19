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
import { isL0LockedError } from './errors.ts';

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
  /**
   * 批次147（RISK-P2）：已重放失败次数（仅统计「非仍锁定」的失败；E_L0_LOCKED 属预期状态不计数）。
   * 达到 MAX_PENDING_ATTEMPTS 后 flush 跳过该条（skipped 计数），不再无限重试。
   */
  attempts?: number;
  /** 批次147（BUG-P3）：最近一次重放失败的真实原因（截断到 300 字符），不再吞进空的 catch。 */
  last_error?: string;
  /**
   * 批次148（RISK-03）：下一次允许尝试重放的时间（epoch ms）。
   * 旧实现只有 attempts 计数、没有退避：壳层 12s 状态轮询每轮都会触发一次重放，
   * 一次持续几十秒的临时故障（磁盘暂满 / 网络盘抖动）就能把 5 次额度烧光，
   * 本可自愈的写入被打成永久死信。现在失败按指数退避写入此字段，未到点直接跳过。
   */
  retry_not_before?: number;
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
    // 批次148（BUG-06）：本机内核账户（MCP 8202/8204 的引导账户）入队的条目也算「本机自己的」。
    // 否则桌面端的默认令牌写入（created_by = tenant.json 的 user_id）在成员登录后会从状态栏
    // 彻底消失——队列明明积压着，界面却显示 0，比跨账号可见更糟。
    || (identity.kernel_user_id !== undefined && it.created_by === identity.kernel_user_id)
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
  /**
   * 批次147（BUG-P3/RISK-P2）：原地更新一条 pending 的可排查字段（attempts/last_error 等）。
   * 两种实现都必须真落盘（内存实现改内存、文件实现解密→合并→再封存写回同一路径），
   * 绝不允许「remove + enqueue 重建」——中间崩溃会把整条写入丢掉。
   */
  patch(id: string, patch: Partial<PendingWrite>): Promise<void>;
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
  async patch(id: string, patch: Partial<PendingWrite>): Promise<void> {
    const idx = this.items.findIndex((i) => i.id === id);
    if (idx >= 0) this.items[idx] = { ...this.items[idx], ...patch };
  }
}

/** 单条重放的最大失败次数（不含「仍锁定」的预期失败）。超过后跳过该条，等人工处理。 */
export const MAX_PENDING_ATTEMPTS = 5;

/**
 * 批次148（RISK-03）：失败后的退避基数与上限。
 * 第 n 次失败后要等 base * 2^(n-1) 才能再试，封顶 10 分钟——
 * 这样「一次短暂的磁盘/网络故障」不会因为 12s 轮询而在 1 分钟内把 5 次额度烧光。
 */
export const PENDING_RETRY_BASE_MS = 30_000;
export const PENDING_RETRY_MAX_MS = 600_000;

/** 第 attempts 次失败后应退避的毫秒数（attempts 从 1 起算） */
export function retryDelayMs(attempts: number): number {
  const n = Math.max(1, Math.floor(attempts));
  return Math.min(PENDING_RETRY_BASE_MS * 2 ** (n - 1), PENDING_RETRY_MAX_MS);
}

export interface PendingFlushResult {
  flushed: number;
  failed: number;
  /** 批次147（RISK-P2）：已达重试上限被跳过的条数（条目保留，等人工处理）。 */
  skipped: number;
  /** 批次148（RISK-03）：仍在退避窗口内、本轮没尝试的条数（条目保留，到点自动再试）。 */
  deferred: number;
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
   *
   * 批次147（RISK-P1）：锁从「实例私有」改为「按 store 共享」。多个 PendingWrites 实例
   * 包着同一个 store（8202/8204 MCP 各自 new，主进程重放器再 new 一个）时，实例私有锁
   * 互不感知，enqueue 与 flush 仍会交错。锁真源改为 WeakMap<PendingStore, Promise>：
   * 同一 store 的所有操作全局串行，不同 store 之间互不影响（不引入无谓的跨队列阻塞）。
   */
  private static storeLocks = new WeakMap<PendingStore, Promise<unknown>>();
  private withLock<T>(fn: () => Promise<T>): Promise<T> {
    const prev = PendingWrites.storeLocks.get(this.store) ?? Promise.resolve();
    // 上一级无论 resolve/reject 都要释放锁，否则一次失败会永久卡死后续入队。
    const run = prev.then(fn, fn);
    // 锁只等待 run 结束，且吞掉其错误（错误仍由 run 返回给原调用方），避免 unhandled rejection。
    PendingWrites.storeLocks.set(this.store, run.then(() => undefined, () => undefined));
    return run;
  }

  /** 入队一条写入；identity 用于后续只重放本账户的条目；返回 pending_id。 */
  async enqueue(req: MemReq & WriteKnobs, identity?: { enterprise_id?: string; team_id?: string; user_id?: string }): Promise<string> {
    return this.withLock(() => this.enqueueLocked(req, identity));
  }

  /**
   * 批次149（BUG-03）：把一条死信条目重置为「可再试」——attempts 归零、清掉失败原因与退避窗口。
   * 旧实现只做到「不无限重试」：达上限后条目永久跳过，`count()` 照样统计它，
   * 状态栏永远显示 N 条待入库，而解锁写密钥根本不会再尝试它——「不丢」被换成了「永远显示不动」。
   * 该操作必须走同一把锁：与 enqueue/flush 交错会读到半更新的条目。
   * 返回 false 表示条目已不存在（可能刚被 flush 成功移除），不是错误。
   */
  async resetForRetry(id: string, identity?: PendingIdentity): Promise<boolean> {
    return this.withLock(async () => {
      const all = await this.store.list();
      const it = all.find((i) => i.id === id);
      if (!it) return false;
      // 越权保护：只允许重置自己看得到的条目（管理员不受限）
      if (identity !== undefined && !pendingBelongsTo(it, identity)) return false;
      await this.store.patch(id, { attempts: 0, last_error: undefined, retry_not_before: undefined });
      return true;
    });
  }

  /**
   * 批次149（BUG-03）：丢弃一条死信条目（用户明确要求放弃这次写入）。
   * 只删 pending 队列里的暂存条目，**绝不碰**已经入库的记忆与 L0 密文；
   * 调用方必须先让用户确认过，界面文案也要说清「这条写入不会入库」。
   */
  async dropOne(id: string, identity?: PendingIdentity): Promise<boolean> {
    return this.withLock(async () => {
      const all = await this.store.list();
      const it = all.find((i) => i.id === id);
      if (!it) return false;
      if (identity !== undefined && !pendingBelongsTo(it, identity)) return false;
      await this.store.remove(id);
      return true;
    });
  }

  private async enqueueLocked(req: MemReq & WriteKnobs, identity?: { enterprise_id?: string; team_id?: string; user_id?: string }): Promise<string> {
    const contentHash = contentFingerprint(req.content ?? '');
    // REQ-013 / C2：内容级幂等——同 content 已 pending 则不重复入队（断点续传 / 重发不重复落库）。
    // 不破坏「pending ≠ 成功」语义：去重只是不入队，写入仍须经 flush 解锁重放才算成功。
    //
    // 批次148（BUG-02）：去重键必须与「落库归属」同宽——旧实现只比 created_by + 租户，
    // 于是「相同正文写进另一个项目/另一个 category」会被判成重复：调用方拿到别人的 pending_id，
    // 解锁重放后只有原项目拿到这条记忆，新项目的内容凭空消失且无任何报错。
    // BUG-16：指纹是 32 位 djb2（非加密强度），命中后必须再比一次正文，否则一次碰撞即静默丢写。
    const existing = await this.store.list();
    const dup = existing.find((i) => i.status === 'pending' && i.content_hash === contentHash
      && i.content === req.content
      && i.project_id === req.project_id
      && i.category === req.category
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
    return (await this.snapshot(identity)).length;
  }

  /**
   * 重放所有 pending：解锁后调用，writeFn 即内核 write。
   * 仍锁定（E_L0_LOCKED）→ 该条保留且不计失败次数（属预期状态，等解锁后自然重放）；
   * 其它错误 → 该条保留、attempts+1、last_error 留痕（批次147 BUG-P3：不再吞进空 catch）；
   * attempts 达 MAX_PENDING_ATTEMPTS → 跳过不再重放（批次147 RISK-P2：不无限重试），skipped 计数。
   * 队列为空 → 直接短路返回，零开销。
   */
  async flush(
    writeFn: (req: PendingWrite) => Promise<unknown>,
    identity?: PendingIdentity,
  ): Promise<PendingFlushResult> {
    return this.withLock(() => this.flushLocked(writeFn, identity));
  }

  /**
   * 批次148（BUG-01）：带同一把锁的只读快照。
   * 状态轮询（l0:pendingWrites 每 12s）此前直接调 store.list()，绕过了 enqueue/flush 的串行化，
   * 会读到正在写入的条目并把它当损坏隔离。只读侧也入同一把锁后，读与写不再交错。
   * （enqueue 已改为原子写，作为第二道防线。）
   */
  async snapshot(identity?: PendingIdentity): Promise<PendingWrite[]> {
    return this.withLock(async () => {
      const all = await this.store.list();
      return identity === undefined ? all : all.filter((it) => it.status === 'pending' && pendingBelongsTo(it, identity));
    });
  }

  private async flushLocked(
    writeFn: (req: PendingWrite) => Promise<unknown>,
    identity?: PendingIdentity,
  ): Promise<PendingFlushResult> {
    const all = await this.store.list();
    if (all.length === 0) return { flushed: 0, failed: 0, skipped: 0, deferred: 0 };
    // 未传 identity 的旧调用保持原行为（仅测试/本机后台）；MCP 必须传。
    const items = identity === undefined ? all : all.filter((it) => pendingBelongsTo(it, identity));
    let flushed = 0;
    let failed = 0;
    let skipped = 0;
    let deferred = 0;
    const now = Date.now();
    for (const it of items) {
      // 批次147（RISK-P2）：连续失败达上限的条目不再重放——写入本身有问题（如质量门必拒、
      // 正文损坏），无限重试只会每次 flush 都烧一遍失败。条目保留，原因可查。
      if ((it.attempts ?? 0) >= MAX_PENDING_ATTEMPTS) {
        skipped += 1;
        continue;
      }
      // 批次148（RISK-03）：还在退避窗口内 → 本轮不试。旧实现没有退避，壳层 12s 轮询
      // 每轮都会打一次，几十秒的临时故障就能烧光全部重试额度打成永久死信。
      if (typeof it.retry_not_before === 'number' && it.retry_not_before > now) {
        deferred += 1;
        continue;
      }
      try {
        await writeFn(it);
      } catch (e) {
        if (isL0LockedError(e)) {
          // 仍锁定：预期状态，不计次、不留痕（解锁后本条会自然重放），只计 failed。
          failed += 1;
          continue;
        }
        // 批次147（BUG-P3）：真实失败原因落盘可查，不再只剩一个 silently++ 的 failed。
        const reason = String((e as Error)?.message ?? e).slice(0, 300);
        const nextAttempts = (it.attempts ?? 0) + 1;
        try {
          await this.store.patch(it.id, {
            attempts: nextAttempts,
            last_error: reason,
            retry_not_before: now + retryDelayMs(nextAttempts),
          });
        } catch (patchErr) {
          console.warn('[pending] 记录重放失败原因时出错（条目保留）', it.id, String((patchErr as Error)?.message ?? patchErr));
        }
        console.warn('[pending] 重放失败（已留痕，保留待下次）', { id: it.id, attempts: nextAttempts, error: reason });
        failed += 1;
        continue;
      }
      // 批次148（RISK-07）：写入已成功——删除失败（EPERM/EBUSY）不能再算一次「重放失败」，
      // 否则会 attempts+1 并把已入库的写入反复重放。这里只留痕，计 flushed；
      // 残留条目下次重放会被内核相似度去重挡住（dedup），不会重复入库。
      try {
        await this.store.remove(it.id);
        flushed += 1;
      } catch (removeErr) {
        console.warn('[pending] 写入成功但删除条目失败（条目残留，下次重放将被去重）', it.id, String((removeErr as Error)?.message ?? removeErr));
        flushed += 1;
      }
    }
    return { flushed, failed, skipped, deferred };
  }
}
