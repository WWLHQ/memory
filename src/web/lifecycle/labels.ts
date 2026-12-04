// 生命周期页中文标签：状态/温度只在一处维护，避免表格、详情、日志各写一套。
import type { DecayClass, MemoryStatus } from './types.ts';

export const STATUS_ORDER: MemoryStatus[] = [
  'active', 'hibernating', 'dormant', 'archived', 'deprecated', 'stale',
];

/** 内核真实可迁移目标；stale/deprecated 没有独立持久字段，不能作为写入目标。 */
export const PERSISTED_STATUS_ORDER: MemoryStatus[] = ['active', 'hibernating', 'dormant', 'archived'];

export const STATUS_LABEL: Record<MemoryStatus, string> = {
  active: '活跃',
  hibernating: '降温',
  archived: '归档',
  deprecated: '已合并',
  stale: '过期',
  dormant: '休眠',
};

export const TEMP_LABEL: Record<DecayClass, string> = {
  hot: '热',
  warm: '温',
  cold: '冷',
  archived: '归档',
  dormant: '休眠',
};

export function statusLabel(status: MemoryStatus): string {
  return STATUS_LABEL[status];
}

export function tempLabel(temp: DecayClass): string {
  return TEMP_LABEL[temp];
}

export function isPersistedStatus(status: MemoryStatus): boolean {
  return PERSISTED_STATUS_ORDER.includes(status);
}
