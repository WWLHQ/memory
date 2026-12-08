import { hostCall } from '../../desktop/hostBridge.ts';
import type { ReflectionFeedbackEvent } from '../../core/memagent/reflectionFeedback.ts';
import type { ReflectRunRecord } from '../../core/memagent/reflectionStore.ts';
import type { ReflectBudgetLevel, ReflectResult } from '../../core/memagent/reflectTypes.ts';
import type { AuditRecord } from '../../core/memagent/types.ts';

export type ReflectPayload = ReflectResult & { project_id: string; resolved_from: 'explicit' | 'single_project' };

export interface ReflectHistory {
  reflect: AuditRecord[];
  feedback: ReflectionFeedbackEvent[];
  /** S1-5：可回放的运行记录；null = 本机后端不支持该端口（页面降级到审计流水） */
  runs: ReflectRunRecord[] | null;
}

export interface ReflectQuery {
  query: string;
  project_id?: string;
  budget: ReflectBudgetLevel;
  max_tokens: number;
  include_based_on: boolean;
}

export function runReflect(query: ReflectQuery): Promise<ReflectPayload> {
  return hostCall<ReflectPayload>('reflect:run', [{ ...query, write_policy: 'read_only' }]);
}

export function loadReflectHistory(): Promise<ReflectHistory> {
  return hostCall<ReflectHistory>('reflect:history', [{ limit: 100 }]);
}

export function sendReflectFeedback(input: {
  recall_id: string;
  evidence_ref: string;
  mem_id: string;
  verdict: 'confirm' | 'reject' | 'disputed';
  note?: string;
  supersedes_event_id?: string;
}): Promise<{ status: 'accepted' | 'duplicate' | 'stale'; event?: ReflectionFeedbackEvent; reason?: string }> {
  return hostCall('reflect:feedback', [input]);
}
