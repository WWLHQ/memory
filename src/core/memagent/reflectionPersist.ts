// 2026-12-08：自动落派生知识（免人工审批）。
//
// 用户反馈「人工审批太麻烦」：反思已经通过证据/冲突门槛并留了完整审计，
// 再要求一次人工签名只是重复劳动。这里只把「已过门槛的提案」直接落成派生记录，
// 复用 writeback 同一套 bundle 组装与同一张表，不复制任何判定：
//   · 证据门槛、冲突门槛、正文非空仍由 buildReflectionProposal 决定（这里拿到的就是已通过的 proposal）；
//   · 失败绝不阻断反思结果，只回报 reason，由调用方写审计 persist 字段；
//   · 不写 approvals 表、不消费审批凭证——这是「自动」与「审批写回」的唯一差别。
import type { StorageBackend } from './types.ts';
import type { ReflectionBundle } from './reflectionStore.ts';
import { buildWritebackBundle, deriveReflectionId } from './reflectionWriteback.ts';
import type { ReflectionProposal } from './reflectionProposal.ts';

export interface PersistDerivedInput {
  /** 已通过证据/冲突门槛的提案（buildReflectionProposal 产出） */
  proposal: ReflectionProposal;
  /** 版本行 actor：自动路径固定标注来源，避免冒充人工签名 */
  subject: string;
  now: number;
}

export interface PersistDerivedResult {
  persisted: boolean;
  reflection_id?: string;
  reason?: string;
}

export async function persistDerivedReflection(
  storage: StorageBackend, input: PersistDerivedInput,
): Promise<PersistDerivedResult> {
  const store = storage.reflections;
  if (!store) return { persisted: false, reason: 'reflections_port_missing' };
  const reflectionId = deriveReflectionId(input.proposal);
  const bundle: ReflectionBundle = buildWritebackBundle(input.proposal, reflectionId, input.subject, input.now);
  try {
    await store.saveReflection(bundle);
    return { persisted: true, reflection_id: reflectionId };
  } catch (error) {
    // 失败降级：不抛、不回滚反思；调用方按 reason 写审计
    return { persisted: false, reason: error instanceof Error ? error.message : String(error) };
  }
}
