// MCP 鉴权：MCP 端口只对持有本机令牌的 Agent 开放。
// 背景：8202/8204 原先无任何鉴权，本机任意进程都能读写整个记忆库；现要求令牌（Bearer / x-mcp-token / TCP params.token）。
import { timingSafeEqual } from 'node:crypto';

export const MCP_TOKEN_HEADER = 'x-mcp-token';

/** MCP 会话租户：工具调用不得越过该身份（客户端传入的 user_id 必须一致） */
export interface McpAccount {
  user_id: string;
  team_id: string;
  enterprise_id: string;
  /** 批次26-B P1-10：令牌项目作用域。'*' = 全账本（本机单用户默认）；否则只能命中显式列出的项目 */
  scope_project_ids: string[];
  /** D6-3：管理员标记。仅显式 true 视为 admin（缺省/undefined/false 均按非 admin）；
   *  admin 可见 P-archive 与任意 P-<user>，且是 D6-5 create_project/mint_token 的唯一门禁身份。 */
  is_admin?: boolean;
  /** 本机引导内核账号；其写入的团队行对成员按共享行兼容。 */
  kernel_user_id?: string;
}

export const DEFAULT_MCP_ACCOUNT: McpAccount = Object.freeze({
  user_id: 'u1',
  team_id: 't1',
  enterprise_id: 'e1',
  scope_project_ids: ['*'],
  // D6-3：默认引导令牌（mcp-token.txt 对应的本机单用户）是管理员——本机单一信任域的属主
  is_admin: true,
});

/** D6-3 管理员门禁骨架（D6-5 create_project/mint_token 使用）：仅显式 true 视为 admin */
export function isAdmin(account: ScopeAccount): boolean {
  return account.is_admin === true;
}

/** 批次45-A3：'*' 全放行只属于**本机属主引导账户**（DEFAULT_MCP_ACCOUNT / main.ts 注入真源三元组的
 *  引导账户，均 is_admin=true）——这是「本机单租户」拍板口径下的唯一合法 '*' 持有者。
 *  非 admin 受限账户持有 '*' 即违规：mint 层拒签（mcpProjectTools/tokenStore）、
 *  resolve 层对存量记录 fail-closed（tokenStore.resolveRecord）。本辅助供三处共用判定，防止口径分家。 */
export function scopeHasWildcard(scope: readonly string[] | undefined): boolean {
  return Array.isArray(scope) && scope.includes('*');
}

/** 三池分类（D6-2）：按 project_id 命名约定判定所属池，无需查注册表即可门禁。
 *  - shared：P-shared（全体可见，恒放行）
 *  - archive：P-archive（仅 admin 可见）
 *  - user：P-<user>（每用户私有，仅 owner 或 admin 可见；owner = 去掉 'P-' 前缀）
 *  - general：其余（按令牌 scope_project_ids 列表判定） */
export type ProjectPool = 'shared' | 'user' | 'archive' | 'general';

export function classifyProject(projectId: string): ProjectPool {
  if (projectId === 'P-shared') return 'shared';
  if (projectId === 'P-archive') return 'archive';
  // P-<user>：以 'P-' 开头且后面还有内容（排除裸 'P-'）
  if (projectId.startsWith('P-') && projectId.length > 2) return 'user';
  return 'general';
}

/** 门禁账户视图：门禁只需 identity + admin 标记 + 令牌项目作用域；McpAccount 结构兼容（is_admin 在 D6-3 才真正置位，此处可选） */
export interface ScopeAccount {
  user_id: string;
  enterprise_id?: string;
  team_id?: string;
  is_admin?: boolean;
  scope_project_ids: string[];
  /** 本机内核账号（引导账户）写入的团队行按共享行处理，与 Home 读侧口径一致。 */
  kernel_user_id?: string;
}

/**
 * MCP 行级可见性（2026-12-05 审核修复）：项目作用域之外再加租户/用户边界。
 * - admin 保留本机管理/全局运维视图；
 * - 非 admin：有完整租户字段的行必须与令牌一致；本人行、无 user_id 的共享/系统行可读；
 * - 历史无租户字段行仅在默认本机域（e1/t1）按同一共享/本人规则兼容；
 * - 只有一半租户字段或属于其它租户一律 fail-closed。
 *
 * 注意：P-shared 的“项目恒可见”只解决项目池，不代表可以跨企业/团队读取。
 */
export function memoryInAccountScope(row: unknown, account: ScopeAccount): boolean {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return false;
  if (account.is_admin === true) return true;
  const m = row as Record<string, unknown>;
  const enterprise = typeof m.enterprise_id === 'string' ? m.enterprise_id : '';
  const team = typeof m.team_id === 'string' ? m.team_id : '';
  const acctEnterprise = account.enterprise_id || 'e1';
  const acctTeam = account.team_id || 't1';
  const hasTenant = Boolean(enterprise || team);
  if (hasTenant && (!enterprise || !team)) return false;
  if (hasTenant && (enterprise !== acctEnterprise || team !== acctTeam)) return false;
  if (!hasTenant && (acctEnterprise !== 'e1' || acctTeam !== 't1')) return false;
  const uid = typeof m.user_id === 'string' ? m.user_id : '';
  if (!uid || uid === account.user_id) return true;
  if (account.kernel_user_id && uid === account.kernel_user_id) return true;
  return uid === 'system' || uid === 'refine_queue';
}

/** 审计行使用同一租户规则；非 admin 只能读本人或共享/内核行。 */
export function auditInAccountScope(
  row: unknown, account: ScopeAccount, opts: { requireUser?: boolean } = {},
): boolean {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return false;
  if (account.is_admin === true) return true;
  const a = row as Record<string, unknown>;
  if (!memoryInAccountScope(a, account)) return false;
  const uid = typeof a.user_id === 'string' ? a.user_id : '';
  // S0-1：反思审计必须可归因到具体用户；缺 user_id 的历史行不再按“共享”放行。
  if (opts.requireUser && !uid) return false;
  return !uid || uid === account.user_id || uid === 'system' || uid === 'refine_queue';
}

/** 工具层统一断言；避免各处复制错误文案。 */
export function assertMemoryInAccountScope(row: unknown, account: ScopeAccount, message = '当前 MCP 令牌无权访问该记忆（租户/用户边界）'): void {
  if (row && !memoryInAccountScope(row, account)) throw new Error(message);
}

/**
 * 会话可见性（Phase 2）：在项目三池之上再加会话 visibility 与租户边界。
 * - private：仅 owner 或 admin；没有 owner 的 private 默认拒绝，不猜“大概是自己”。
 * - project：项目在令牌作用域内，且租户字段一致；
 * - team：同企业/同团队且项目在作用域内；跨团队一律拒绝；
 * - admin：保留本机运维视图。
 */
export function sessionInAccountScope(row: unknown, account: ScopeAccount): boolean {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return false;
  if (account.is_admin === true) return true;
  const s = row as Record<string, unknown>;
  const enterprise = typeof s.enterprise_id === 'string' ? s.enterprise_id : '';
  const team = typeof s.team_id === 'string' ? s.team_id : '';
  const acctEnterprise = account.enterprise_id || 'e1';
  const acctTeam = account.team_id || 't1';
  if (Boolean(enterprise || team) && (!enterprise || !team)) return false;
  if (enterprise && enterprise !== acctEnterprise) return false;
  if (team && team !== acctTeam) return false;
  if (!enterprise && !team && (acctEnterprise !== 'e1' || acctTeam !== 't1')) return false;
  const projectId = typeof s.project_id === 'string' ? s.project_id : '';
  if (!projectId || !projectInScope(account, projectId)) return false;
  const visibility = s.visibility;
  const owner = typeof s.owner_user_id === 'string' ? s.owner_user_id : '';
  if (visibility === 'private') {
    return Boolean(owner) && (owner === account.user_id || owner === account.kernel_user_id);
  }
  if (visibility === 'team') {
    return Boolean(team) && team === acctTeam;
  }
  // R-09：白名单判定——只有显式 'project' 按项目共享放行；空值/未知枚举/损坏数据一律
  // fail-closed 拒绝（写入路径已兜底 isSessionVisibility→'private'，能走到这里的未知值
  // 就是脏数据，按共享放行等于黑名单漏报泄露同租户项目会话）。
  return visibility === 'project';
}

/**
 * 可见性矩阵里的“脱敏轮次”权限：
 * - private/project：可见范围内可读；
 * - team：仅 owner 或 admin 可读，其他同团队身份只给摘要。
 */
export function sessionTurnsReadable(row: unknown, account: ScopeAccount): boolean {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return false;
  if (account.is_admin === true) return true;
  const s = row as Record<string, unknown>;
  if (s.visibility !== 'team') return true;
  const owner = typeof s.owner_user_id === 'string' ? s.owner_user_id : '';
  return Boolean(owner) && (owner === account.user_id || owner === account.kernel_user_id);
}

/** 项目可见性/作用域校验（D6-2 三池模型）：
 *  shared → 全体恒可见；archive → 仅 admin；user → 仅 owner 或 admin；general → 按 scope 列表（'*' 全放行）。
 *  统一口径下沉到 recall/list/get/write/manage/gc 各门禁点（批次26-B P1-10 的 scope 列表仅作用于 general 池）。 */
export function projectInScope(account: ScopeAccount, projectId: string): boolean {
  const pool = classifyProject(projectId);
  const isAdmin = account.is_admin === true;
  switch (pool) {
    case 'shared':
      return true;
    case 'archive':
      return isAdmin;
    case 'user': {
      const owner = projectId.slice(2);
      return account.user_id === owner || isAdmin;
    }
    case 'general': {
      // P2-5：空 scope 不是「未配置 = 全放行」，而是「没有任何 general 项目授权」——
      // 历史记录/成员密钥出现空数组时必须 fail-closed；'*' 只可能是显式写入的值。
      const list = Array.isArray(account.scope_project_ids) ? account.scope_project_ids : [];
      if (list.length === 0) return false;
      if (list.includes('*')) return true;
      return list.includes(projectId);
    }
  }
}

/** 常数时间比较；长度不同直接不匹配（不泄露逐字节信息） */
export function tokenEquals(candidate: string | null | undefined, expected: string): boolean {
  if (!candidate) return false;
  const a = Buffer.from(candidate, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/** 从 HTTP 头提取令牌：Authorization: Bearer <t> 优先，其次 x-mcp-token */
export function tokenFromHeaders(headers: Record<string, string | string[] | undefined>): string | undefined {
  const auth = headers['authorization'];
  const authVal = Array.isArray(auth) ? auth[0] : auth;
  if (authVal && /^Bearer\s+/i.test(authVal)) return authVal.replace(/^Bearer\s+/i, '').trim() || undefined;
  const raw = headers[MCP_TOKEN_HEADER];
  const v = Array.isArray(raw) ? raw[0] : raw;
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

/** 启动前校验令牌强度：未配置或过短（<32 字符）拒绝启动，避免空令牌变相无鉴权 */
export function assertMcpToken(token: string | undefined): string {
  if (!token || token.trim().length < 32) {
    throw new Error('MCP token 未配置或过短（至少 32 字符）');
  }
  return token.trim();
}
