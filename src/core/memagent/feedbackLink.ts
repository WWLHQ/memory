// 反馈 → 召回归因（M1-3 / M1-4）
// TCP、HTTP 与反馈页共用同一份解析，避免入口之间口径漂移。
import type { StorageBackend } from './types.ts';

/**
 * 把一次反馈归因到具体召回。
 * - 显式 recallId：必须真实存在且其 `detail.mems` 含该 mem_id 才算 linked；
 * - 未显式给：在同项目、`detail.mems` 含该 mem_id 的召回里取 ts 最新一条；
 * - 关联不到 → `{ linked:false, recall_id:null }`，调用方据此不写 recall_feedback。
 */
export async function resolveRecallLink(
  storage: StorageBackend,
  memId: string,
  explicitRecallId: string | undefined,
  projectId: string | undefined,
): Promise<{ linked: boolean; recall_id: string | null }> {
  const recalls = await storage.queryAudit({ action: 'recall' });
  const hasMem = (a: (typeof recalls)[number]): boolean => {
    const mems = a.detail.mems;
    return Array.isArray(mems) && mems.includes(memId);
  };
  if (explicitRecallId) {
    const hit = recalls.find((a) => a.request_id === explicitRecallId && hasMem(a));
    return hit ? { linked: true, recall_id: explicitRecallId } : { linked: false, recall_id: null };
  }
  const pool = recalls.filter(
    (a) => hasMem(a) && (!projectId || a.project_id === undefined || a.project_id === projectId),
  );
  if (pool.length === 0) return { linked: false, recall_id: null };
  pool.sort((a, b) => b.ts - a.ts);
  return { linked: true, recall_id: pool[0].request_id };
}
