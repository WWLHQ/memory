// 层级页中文展示标签：只做 UI 文案映射，不改变内核真实枚举。
import type { MemoryRecord, MemoryStatus, MemoryType } from './types.ts';

export const TYPE_LABEL: Record<MemoryType, string> = {
  fact: '事实',
  decision: '决策',
  pitfall: '踩坑',
  preference: '偏好',
  project: '项目',
  feedback: '反馈',
};

export const STATUS_LABEL: Record<MemoryStatus, string> = {
  active: '活跃',
  hibernating: '休眠中',
  archived: '已归档',
  deprecated: '已废弃',
  stale: '陈旧',
  dormant: '休眠',
};

/** 当前内核真实会产出的四态（筛选只列这四项，避免出现永远为空的选项） */
export const STATUS_FILTER_OPTIONS: { value: string; label: string }[] = [
  { value: 'all', label: '全部状态' },
  { value: 'active', label: '活跃' },
  { value: 'dormant', label: '休眠' },
  { value: 'archived', label: '已归档' },
  { value: 'deprecated', label: '已废弃' },
];

/** 当前内核真实会映射出的五类（project 暂无来源，不再列死选项） */
export const TYPE_FILTER_OPTIONS: { value: string; label: string }[] = [
  { value: 'all', label: '全部类型' },
  { value: 'fact', label: '事实' },
  { value: 'decision', label: '决策' },
  { value: 'pitfall', label: '踩坑' },
  { value: 'preference', label: '偏好' },
  { value: 'feedback', label: '反馈' },
];

export function typeLabel(t: MemoryRecord['type']): string {
  return TYPE_LABEL[t] ?? t;
}

export function statusLabel(s: MemoryRecord['status']): string {
  return STATUS_LABEL[s] ?? s;
}

/** 表格来源列：与来源筛选同一口径，不把 collector:... 原始串直接倒给用户。 */
export function sourceLabel(src: string | undefined): string {
  if (!src) return '手动';
  if (src === 'manual') return '手动';
  if (src === 'webhook') return 'Webhook';
  if (src === 'mcp') return 'MCP';
  if (src.startsWith('collector:webchat-export:')) return '网页导出';
  return src;
}
