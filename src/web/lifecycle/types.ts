// 生命周期页（REQ-006 / P4）数据模型
// 字段对应规格 §P4（9.10 / 17.4 / 17.5）。
// 诚实口径：数据真相 = 内核账本（桌面 = 主进程 FileStorage 持久库）。
//   内核 Memory 无独立 stale/deprecated 字段 —— 页面只从真实 decay_class 翻译可推的 4 态，
//   stale/deprecated 仅在账本真实记录含对应标记时展示，绝不伪造。

export type MemoryStatus =
  | 'active'
  | 'hibernating'
  | 'archived'
  | 'deprecated'
  | 'stale'
  | 'dormant';

export type DecayClass = 'hot' | 'warm' | 'cold' | 'archived' | 'dormant';

export interface LifecycleFieldPresence {
  /** false = 账本原行没有该字段，界面必须写「未记录」而不是默认 0/0.5 */
  half_life_days: boolean;
  confidence: boolean;
  importance: boolean;
  access_count: boolean;
  reinforce_count: boolean;
}

export interface LifecycleRecord {
  id: string;
  content: string;
  status: MemoryStatus;
  /** 9.7 替代关系：内核真实的 merged_into（合并到摘要） */
  replaced_by?: string;
  replaced_at?: string;
  ageDays: number;
  half_life_days: number;
  confidence: number; // 0–1，下限 0.05；present=false 时仅作调参初值
  importance: number; // 0–1，下限 0.1；present=false 时仅作调参初值
  access_count: number; // 与 reinforce 分家（17.4）
  reinforce_count: number;
  pinned: boolean;
  locked: boolean; // 锁定后调参面板全置灰（G4），仅可解锁
  decay_class: DecayClass;
  /** 账本字段是否存在；缺值由 toLifecycleRecord 标记，页面按「未记录」展示 */
  present?: LifecycleFieldPresence;
}

export type LifeOp =
  | { kind: 'migrate'; target: MemoryStatus }
  | { kind: 'param'; half_life_days?: number; confidence?: number; importance?: number; pinned?: boolean; locked?: boolean }
  | { kind: 'batch_migrate'; ids: string[]; target: MemoryStatus };

export interface OpResult {
  ok: boolean;
  /** 批量操作返回多条；单条操作返回 1 条 */
  affected: LifecycleRecord[];
  audit: string;
  request_id: string;
  message?: string;
}
