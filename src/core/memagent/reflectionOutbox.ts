// S1-4（2026-12-07）：stale outbox —— 写路径登记「源记忆变了」，后台消费后把相关派生记录标失效。
//
// 分工（与读路径兜底互补，不互相替代）：
// - 写路径：`putMemory` / `compareAndSwapMemory` / `deleteMemory` 在**同一事务**里追加一行 outbox，
//   记录「这条记忆当前是什么哈希 / 是否已删」。写不进去就不算写过（不靠事后补扫猜）；
// - 消费侧：每次取一批未处理事件 → 按 mem_id 反查引用它的派生记录 → 引用时哈希与当下不一致的
//   `active` 记录标 `stale_pending`（`from` 守卫）→ 事件落 `processed_at` 与结果 → 写 `reflection_stale` 审计。
//
// 三条纪律：
// 1) 事件处理幂等：同一条事件重复消费不会产生第二次状态迁移（from 守卫 + processed_at 已置）；
// 2) 消费绝不抛错打断写路径或定时器：单条失败只把该条 result 记为 error，后续照跑；
// 3) 复活不在这里做——那是读路径 S1-B3 的职责，outbox 只负责「标失效」。
import type { ReflectionDerivedStore } from './reflectionStore.ts';
import { sha256hex } from './sync.ts';
import type { StorageBackend } from './types.ts';

/** 规格 §6.4 建表语句（字段一一对应；旧库启动即补齐） */
export const REFLECT_STALE_OUTBOX_DDL = `
  CREATE TABLE IF NOT EXISTS reflect_stale_outbox (
    event_id         TEXT PRIMARY KEY,
    mem_id           TEXT NOT NULL,
    new_content_hash TEXT,
    deleted          INTEGER NOT NULL DEFAULT 0,
    enqueued_at      INTEGER NOT NULL,
    processed_at     INTEGER,
    result           TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_reflect_stale_outbox_pending
    ON reflect_stale_outbox (processed_at, enqueued_at);
`;

export interface StaleOutboxEvent {
  event_id: string;
  mem_id: string;
  /** 源记忆现在的内容哈希；deleted=1 时为 null */
  new_content_hash: string | null;
  deleted: boolean;
  enqueued_at: number;
  processed_at: number | null;
  result: string | null;
}

/** outbox 读写端口（由后端实现；未实现 = 该后端只走读路径兜底） */
export interface ReflectOutboxStore {
  /** 追加一行事件（写路径在同一事务里调用；也可供运维补登记） */
  enqueueStaleEvent(event: StaleOutboxEvent): Promise<void>;
  /** 未处理事件，按入队时间升序 */
  listPendingStaleEvents(limit: number): Promise<StaleOutboxEvent[]>;
  /** 标记已处理；重复标记不改变首次处理时间（幂等） */
  markStaleEventProcessed(event_id: string, processed_at: number, result: string): Promise<void>;
}

export type OutboxConsumeReason = 'storage_unsupported' | 'store_failed';

export interface OutboxConsumeResult {
  /** 本次取到的事件数 */
  events: number;
  /** 本次真被标成 stale_pending 的派生记录（去重） */
  stale_marked: string[];
  /** 单条事件处理失败的事件号（如实返回，不假装全成功） */
  failed: string[];
  skipped_reason?: OutboxConsumeReason;
}

/** 单次消费上限：一次定时器最多处理这么多事件，避免积压把主进程卡住 */
export const STALE_OUTBOX_BATCH_MAX = 50;

interface DerivedLookup {
  store: ReflectionDerivedStore;
}

async function markStaleForEvent(
  lookup: DerivedLookup,
  event: StaleOutboxEvent,
  now: number,
): Promise<string[]> {
  const refs = await lookup.store.findReflectionsByEvidence(event.mem_id);
  const marked: string[] = [];
  for (const ref of refs) {
    // 引用时哈希 == 当下哈希 → 这条记录引用的正是现在的正文，不该失效
    if (!event.deleted && ref.content_hash === event.new_content_hash) continue;
    // 源已删：走同一条迁移（deleted 不单独写「另一步」），仍只从 active 推进
    const ok = await lookup.store.setReflectionStatus(ref.reflection_id, 'stale_pending', {
      now,
      from: 'active',
    });
    if (ok) marked.push(ref.reflection_id);
  }
  return marked;
}

/**
 * 消费 outbox。绝不抛错：端口缺失 / 读库失败都如实返回 skipped_reason。
 * 审计按事件写（request_id = 事件号占位 `stale_<event_id>`），可回查「哪条源变化动了哪些派生记录」。
 */
export async function consumeStaleOutbox(
  storage: StorageBackend,
  opts: { now: number; limit?: number },
): Promise<OutboxConsumeResult> {
  const outbox = storage.reflectOutbox;
  const derived = storage.reflections;
  if (!outbox) return { events: 0, stale_marked: [], failed: [], skipped_reason: 'storage_unsupported' };
  if (!derived) return { events: 0, stale_marked: [], failed: [], skipped_reason: 'storage_unsupported' };
  const limit = Math.max(1, Math.min(opts.limit ?? STALE_OUTBOX_BATCH_MAX, STALE_OUTBOX_BATCH_MAX));

  let pending: StaleOutboxEvent[];
  try {
    pending = await outbox.listPendingStaleEvents(limit);
  } catch {
    return { events: 0, stale_marked: [], failed: [], skipped_reason: 'store_failed' };
  }
  if (pending.length === 0) return { events: 0, stale_marked: [], failed: [] };

  const marked = new Set<string>();
  const failed: string[] = [];

  // 同一批里同一条记忆可能登记了多次（改→再改→改回）：**以最后一次写的哈希为准**。
  // 否则「改了又改回原值」这种瞬时变化会把引用它的记录无辜打成 stale。
  const groups = new Map<string, StaleOutboxEvent[]>();
  for (const event of pending) {
    const list = groups.get(event.mem_id);
    if (list) list.push(event); else groups.set(event.mem_id, [event]);
  }

  for (const events of groups.values()) {
    const effective = events[events.length - 1];
    const ids = events.map((e) => e.event_id);
    try {
      const markedNow = await markStaleForEvent({ store: derived }, effective, opts.now);
      for (const id of markedNow) marked.add(id);
      const resultText = markedNow.length ? `stale_marked:${markedNow.length}` : 'no_change';
      for (const event_id of ids) await outbox.markStaleEventProcessed(event_id, opts.now, resultText);
      await storage.appendAudit({
        request_id: `stale_${effective.event_id}`,
        action: 'reflection_stale',
        ts: opts.now,
        project_id: '*',
        detail: {
          mem_id: effective.mem_id,
          deleted: effective.deleted,
          new_content_hash: effective.new_content_hash,
          stale_marked: markedNow,
          // 同批合并了几条事件：审计可看出「瞬时改回原值」被折叠，而不是没扫到
          events: ids.length,
        },
      });
    } catch {
      for (const event_id of ids) failed.push(event_id);
      // 失败也记 processed_at + result=error：失败可见（审计与返回值都报），但不无限重试；
      // 真要重放就把该行 processed_at 清空（运维动作，不在定时器里自动做）。
      for (const event_id of ids) {
        try {
          await outbox.markStaleEventProcessed(event_id, opts.now, 'error');
        } catch { /* 连标记都写不进去：保持 pending，下一轮还会再试 */ }
      }
    }
  }
  return { events: pending.length, stale_marked: [...marked], failed };
}

/** 写路径用：把一条记忆变化登记成事件（哈希口径与读路径同一份 sha256hex） */
export function buildStaleEvent(input: {
  mem_id: string;
  content: string | null; // null = 已删除
  now: number;
  seq: number;
}): StaleOutboxEvent {
  return {
    // 尾序补零：同一毫秒内同一条记忆多次写入时，按 event_id 排序仍等于写入顺序
    event_id: `${input.mem_id}:${input.now}:${String(input.seq).padStart(6, '0')}`,
    mem_id: input.mem_id,
    new_content_hash: input.content === null ? null : sha256hex(input.content),
    deleted: input.content === null,
    enqueued_at: input.now,
    processed_at: null,
    result: null,
  };
}
