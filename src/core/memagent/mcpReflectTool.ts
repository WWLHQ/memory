// MCP reflect_memory 编排：与 recall_memory 共用项目定位、作用域与真实单价快照；不生成召回回显卡。
import { parseReflectInput } from './reflectContract.ts';
import { auditReflectParseFailure, reflectMemory, type ReflectIdentity } from './reflectionService.ts';
import { resolveReflectFlags } from './reflectionFlags.ts';
import { ReflectError, type ReflectInput, type ReflectResult } from './reflectTypes.ts';
import {
  McpToolError, projectInfosFromMemories, resolveProjectId,
} from './mcpRecall.ts';
import { classifyProject, projectInScope, DEFAULT_MCP_ACCOUNT, type McpAccount } from './mcpAuth.ts';
import { findParamsSnapshot } from './paramsSnapshot.ts';
import { normalizeUnitPrice } from './recallInsight.ts';
import type { LlmProvider, MemAgent, StorageBackend } from './types.ts';

export interface ReflectToolOptions {
  provider(): LlmProvider | null | undefined;
  /** 调用方标识：落 reflect 审计，供页面「客户端」列显示；TCP 无身份时为 undefined */
  client?: string;
  /** 本机渲染层会话号；只进审计，不参与检索 */
  session_id?: string;
  timeoutMs?: number;
  /** S2-4：HMAC 审批密钥（persist 档写回验签用）；缺省 = 后端未装配，persist 降级为零写入 */
  approvalKey?(): string;
  /** S2-4：审批主体标识（user:… / agent:…）；与签发时一致才合法 */
  approvalSubject?: string;
  /** S5-H15：完成通知端口（主进程 outbox + webhook）；未注入 = 不通知 */
  notify?: import('./reflectionNotify.ts').ReflectNotifyPort;
}

export interface ReflectToolOutput {
  payload: ReflectResult & { project_id: string; resolved_from: 'explicit' | 'single_project' };
  text: string;
}

export async function runReflectTool(
  ma: MemAgent,
  storage: StorageBackend,
  args: Record<string, unknown>,
  options: ReflectToolOptions,
  account: McpAccount = DEFAULT_MCP_ACCOUNT,
): Promise<ReflectToolOutput> {
  let input: ReflectInput;
  const identity: ReflectIdentity = {
    user_id: account.user_id,
    team_id: account.team_id,
    enterprise_id: account.enterprise_id,
  };
  try {
    input = parseReflectInput(args);
  } catch (error) {
    if (error instanceof ReflectError) {
      const projectId = typeof args.project_id === 'string' ? args.project_id : undefined;
      await auditReflectParseFailure({
        storage,
        ...(options.client ? { client: options.client } : {}),
        identity,
      }, projectId, args.query, error.message);
      throw new McpToolError(error.message);
    }
    throw error;
  }
  const allMems = await storage.listMemories({});
  const project = resolveProjectId(projectInfosFromMemories(allMems), input.project_id);
  // 2026-12-09：与 lifecycle_op plan 同口径——读路径只隔离「他人私有池」，
  // general / shared 池对同租户可见。原先严格按 scope_project_ids 判定，导致本机成员账号
  // （scope 只有 P-shared / P-<自己>）在反思页永远报「作用域不含项目 P1」，根本跑不了。
  if (classifyProject(project.project_id) === 'user' && !projectInScope(account, project.project_id)) {
    throw new McpToolError(`当前 MCP 令牌作用域不含项目 ${project.project_id}（三池可见性校验）`);
  }
  const price = normalizeUnitPrice(findParamsSnapshot(allMems)?.cfg?.cost_cny_per_mtok);
  const flags = resolveReflectFlags(findParamsSnapshot(allMems)?.cfg);
  const result = await reflectMemory({ ...input, project_id: project.project_id }, {
    recall: (req) => ma.recall({ ...req, client: 'reflect_memory' }),
    storage,
    provider: options.provider,
    pricingCnyPerMTok: () => price,
    ...(options.client ? { client: options.client } : {}),
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    identity: {
      ...identity,
      ...((input.session_id ?? options.session_id) ? { session_id: input.session_id ?? options.session_id } : {}),
    },
    flags,
    ...(options.approvalKey ? { approvalKey: options.approvalKey } : {}),
    ...(options.approvalSubject ? { approvalSubject: options.approvalSubject } : {}),
    ...(options.notify ? { notify: options.notify } : {}),
  });
  return {
    payload: { ...result, project_id: project.project_id, resolved_from: project.resolved_from },
    text: `Reflect 完成：${result.conclusions.length} 条结论、${result.conflicts.length} 组冲突、${result.usage.evidence_used} 条证据；审计 ${result.audit_id}。`,
  };
}
