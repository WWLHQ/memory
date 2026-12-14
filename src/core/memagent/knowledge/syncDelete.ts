// 删除传播（KB-MOUNT v1 §7.4）—— 四条规则逐条落地，**任何分支都不级联硬删**：
// 1) 本地删「条目」：不动源文档，只删本地记录（external=none / local=delete_record）；
// 2) 本地删「文档」：外部移回收站（.trash / in_trash），不硬删；本地记 deleted；
// 3) 外部删「文档」：本地 deleted，Memory 条目标 stale，30 天后清 chunk 与向量；
// 4) 任一方**硬删**：另一方只记墓碑（90 天），不跟着硬删（cascade 恒 false）。
// 纯函数：返回动作计划，落盘/调用外部系统由调用方注入执行。
import {
  KB_PURGE_AFTER_DAYS, KB_TOMBSTONE_DAYS, type KbTombstone,
} from './types.ts';

export type DeleteActor = 'local' | 'external';
export type DeleteEntity = 'entry' | 'document';

export interface DeletePlan {
  who: DeleteActor;
  entity: DeleteEntity;
  hard: boolean;
  /** 外部侧动作：trash=移回收站；tombstone=只标墓碑；none=不动 */
  external: 'trash' | 'tombstone' | 'none';
  /** 本地侧动作：delete_record=删本地记录；deleted=标 deleted；tombstone=标墓碑；none=不动 */
  local: 'delete_record' | 'deleted' | 'tombstone' | 'none';
  /** Memory 条目：stale=标过期（不删记忆本身）；keep=保持 */
  memory: 'stale' | 'keep';
  /** chunk/向量：purge_after_30d=30 天后清；keep=保留 */
  chunks: 'purge_after_30d' | 'keep';
  tombstone: KbTombstone | null;
  /** 恒为 false：本规格不允许级联硬删 */
  cascade: false;
  /** 彻底清除天数（仅 chunks=purge_after_30d 有值） */
  purge_after_days: number | null;
  reason: string;
}

export function decideDeletePropagation(args: {
  who: DeleteActor;
  entity: DeleteEntity;
  hard?: boolean;
  /** 本地删除的实体 id（用于墓碑） */
  id?: string;
  now?: number;
  reason?: string;
}): DeletePlan {
  const hard = args.hard === true;
  const now = args.now ?? Date.now();
  const mkTombstone = (entity: KbTombstone['entity']): KbTombstone => ({
    entity,
    id: args.id ?? '',
    deleted_at: now,
    reason: args.reason ?? (hard ? 'hard_delete' : 'delete'),
    purge_after: now + KB_TOMBSTONE_DAYS * 24 * 60 * 60 * 1000,
  });

  // 规则 4 优先：硬删只换墓碑，不级联
  if (hard) {
    return {
      who: args.who, entity: args.entity, hard: true,
      external: 'tombstone', local: 'tombstone', memory: 'keep', chunks: 'keep',
      tombstone: mkTombstone(args.entity === 'document' ? 'document' : 'item'),
      cascade: false, purge_after_days: null,
      reason: 'E_HARD_DELETE_TOMBSTONE_ONLY',
    };
  }

  // 规则 1：本地删条目 —— 绝不碰源文档
  if (args.who === 'local' && args.entity === 'entry') {
    return {
      who: 'local', entity: 'entry', hard: false,
      external: 'none', local: 'delete_record', memory: 'keep', chunks: 'keep',
      tombstone: mkTombstone('item'), cascade: false, purge_after_days: null,
      reason: 'E_LOCAL_ENTRY_DELETE_RECORD_ONLY',
    };
  }

  // 规则 2：本地删文档 —— 外部进回收站，不硬删
  if (args.who === 'local' && args.entity === 'document') {
    return {
      who: 'local', entity: 'document', hard: false,
      external: 'trash', local: 'deleted', memory: 'keep', chunks: 'keep',
      tombstone: mkTombstone('document'), cascade: false, purge_after_days: null,
      reason: 'E_LOCAL_DOC_TO_EXTERNAL_TRASH',
    };
  }

  // 规则 3：外部删文档 —— 本地 deleted + Memory stale + 30 天后清 chunk/向量
  return {
    who: 'external', entity: 'document', hard: false,
    external: 'none', local: 'deleted', memory: 'stale', chunks: 'purge_after_30d',
    tombstone: mkTombstone('document'), cascade: false, purge_after_days: KB_PURGE_AFTER_DAYS,
    reason: 'E_EXTERNAL_DOC_DELETED_LOCAL_STALE',
  };
}

/** 回收站可用性（§7.4 / E4：30 天内可恢复） */
export function canRestoreWithinDays(deletedAt: number, now: number, days = KB_PURGE_AFTER_DAYS): boolean {
  return now - deletedAt <= days * 24 * 60 * 60 * 1000;
}

/** 墓碑是否已过保留期（90 天） */
export function isTombstoneExpired(tombstone: KbTombstone, now: number): boolean {
  return now >= tombstone.purge_after;
}
