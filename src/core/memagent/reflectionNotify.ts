// S5-H15（2026-12-08）：反思完成通知 —— 事件契约（纯类型 + 构造函数），投递端在 electron。
//
// 边界：
//  - 事件只带元数据与计数，**不带 answer / evidence 正文**，避免把记忆内容推到外部 URL；
//  - `event_id` 由 request_id 派生，重复入队按同一 id 去重（投递端幂等）；
//  - 未配置 webhook_url 时事件只留在本机 outbox（可查），不发起网络请求。
export interface ReflectNotifyEvent {
  event: 'reflect_completed';
  event_id: string;
  request_id: string;
  project_id: string;
  user_id?: string;
  team_id?: string;
  enterprise_id?: string;
  conclusions: number;
  conflicts: number;
  evidence_used: number;
  answer_truncated: boolean;
  created_at: number;
}

/** 反射服务只依赖这个端口；返回 false/抛错都只影响审计，不影响 Reflect 结果。 */
export type ReflectNotifyPort = (event: ReflectNotifyEvent) => Promise<boolean> | boolean;

export function buildReflectNotifyEvent(input: {
  request_id: string;
  project_id: string;
  conclusions: number;
  conflicts: number;
  evidence_used: number;
  answer_truncated: boolean;
  created_at: number;
  user_id?: string;
  team_id?: string;
  enterprise_id?: string;
}): ReflectNotifyEvent {
  return {
    event: 'reflect_completed',
    event_id: `reflect_completed:${input.request_id}`,
    request_id: input.request_id,
    project_id: input.project_id,
    ...(input.user_id ? { user_id: input.user_id } : {}),
    ...(input.team_id ? { team_id: input.team_id } : {}),
    ...(input.enterprise_id ? { enterprise_id: input.enterprise_id } : {}),
    conclusions: input.conclusions,
    conflicts: input.conflicts,
    evidence_used: input.evidence_used,
    answer_truncated: input.answer_truncated,
    created_at: input.created_at,
  };
}
