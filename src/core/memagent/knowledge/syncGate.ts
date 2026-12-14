// 写回闸门与防环（KB-MOUNT v1 §7.3 写回闸门 / §7.5 防环）。
// 判定顺序即优先级（前一条命中即返回，后续不评估）：
//   白名单 → 冲突暂停 → 自写环 → 节流窗口 → 前 10 次人工确认 → 批量上限。
// 纯函数，零 IO：调用方把旁表状态传进来，判定结果自己落盘。
import {
  SYNC_WRITEBACK_ORIGIN, WB_BATCH_LIMIT, WB_CONFIRM_FIRST_N, WB_QUIET_MS,
  type SyncDocState,
} from './syncTypes.ts';

/** 闸门拒绝原因码（与 UI / 审计共用同一套字符串，禁止各处自造） */
export type SyncGateCode =
  | 'E_NOT_WHITELISTED'
  | 'E_DOC_SUSPENDED'
  | 'E_WRITEBACK_LOOP'
  | 'E_RATE_LIMITED'
  | 'E_CONFIRM_REQUIRED'
  | 'E_BATCH_OVER_LIMIT';

export interface GateDecision {
  allow: boolean;
  reason?: SyncGateCode;
  /** 本条是否必须人工确认（前 10 次为 true） */
  requireHuman: boolean;
}

/** 扫描侧防环：自己写进去的内容不触发反向写回（§7.5） */
export function shouldSkipScan(args: {
  state: SyncDocState | undefined;
  contentHash: string;
  /** 变更来源标记（外部扫描为 'external' / 写回后回扫为 SYNC_WRITEBACK_ORIGIN） */
  origin: string;
}): { skip: boolean; reason?: 'own_write' | 'writeback_origin' } {
  if (args.origin === SYNC_WRITEBACK_ORIGIN) return { skip: true, reason: 'writeback_origin' };
  const last = args.state?.last_write_hash ?? null;
  if (last !== null && last === args.contentHash) return { skip: true, reason: 'own_write' };
  return { skip: false };
}

/** 单文档写回判定（§7.3 第 1/3 条 + §7.5 节流） */
export function checkWritebackGate(args: {
  /** 用户勾选的白名单文档；未勾选一律不写（§7.3 第 1 条） */
  whitelisted: boolean;
  state: SyncDocState | undefined;
  /** 累计写回次数（跨文档，取自 ledger.writeback_total） */
  writebackTotal: number;
  /** 本次是否已由人确认 */
  humanConfirmed: boolean;
  now: number;
}): GateDecision {
  const requireHuman = args.writebackTotal < WB_CONFIRM_FIRST_N;

  if (!args.whitelisted) return { allow: false, reason: 'E_NOT_WHITELISTED', requireHuman };
  if (args.state?.suspended) return { allow: false, reason: 'E_DOC_SUSPENDED', requireHuman };

  const lastAt = args.state?.last_write_at ?? null;
  if (lastAt !== null && args.now - lastAt < WB_QUIET_MS) {
    return { allow: false, reason: 'E_RATE_LIMITED', requireHuman };
  }
  // 前 10 次：没有人确认就不写；第 11 次起同一策略可无人值守
  if (requireHuman && !args.humanConfirmed) {
    return { allow: false, reason: 'E_CONFIRM_REQUIRED', requireHuman: true };
  }
  return { allow: true, requireHuman };
}

/** 批量上限（§7.5：20 条/批，整批拒，不静默截断） */
export function checkBatchLimit(count: number): { ok: boolean; reason?: SyncGateCode } {
  if (count > WB_BATCH_LIMIT) return { ok: false, reason: 'E_BATCH_OVER_LIMIT' };
  return { ok: true };
}

/** 写回成功后更新基线（纯函数返回新状态，避免调用方漏字段） */
export function markWritten(args: {
  state: SyncDocState;
  afterHash: string;
  externalRev: string | null;
  now: number;
}): SyncDocState {
  return {
    ...args.state,
    base_hash: args.afterHash,
    base_rev: args.externalRev,
    last_write_hash: args.afterHash,
    last_write_at: args.now,
    writeback_count: args.state.writeback_count + 1,
  };
}
