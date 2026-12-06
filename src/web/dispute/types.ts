// 冲突裁决页（REQ-006 / P7）数据模型
// 字段严格对应规格 §P7（12.1 / 9.7 / 16.2 / 18.2-E / 18.4 约束5）。

/** 冲突类型（9.7） */
export type ConflictType =
  | 'direct_contradiction'
  | 'partial_overlap'
  | 'context_dependent'
  | 'uncertain';

/** 裁决动作（9.7 三模式 + 保留） */
export type Verdict = 'auto_override' | 'user_confirm' | 'merge' | 'hold';

export interface ConflictRecord {
  id: string;
  old_id: string;
  new_id: string;
  old_content: string;
  new_content: string;
  /** 账本未记录 confidence 时为 null；页面显示「未记录」，不补 0.5 */
  old_confidence: number | null;
  new_confidence: number | null;
  /** 内核无 detect_conflicts 检测引擎（§9.7 伪码未实现）→ 如实 null，不猜测类型 */
  conflict_type: ConflictType | null;
  /** >0.7 触发（9.7）；内核无采样 → 如实 null，不硬编码 0.8 */
  conflict_score: number | null;
  /** 队列筛选（12.1 人工审核） */
  dispute_flag: boolean;
  /** 冲突首次记录时间不可证时为 null；同时不得用旧记忆 created_at 推导超期 */
  overdue_days: number | null;
  /** auto_override 后回填（9.7） */
  replaced_by?: string;
  replaced_at?: string;
  /** 冲突首次落账时间；没有真实审计记录时为 null */
  created_at: string | null;
}

/** 成对审计对象（16.2 / 18.4 约束5） */
export interface ConflictAudit {
  action: string;
  old_id: string;
  new_id: string;
  verdict: Verdict;
  request_id: string;
  note?: string;
}
