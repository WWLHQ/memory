// REQ-005 首页与登录卡片：全局租户上下文 + 首页领域类型
// 来源：需求规格书_UI页面设计.md §0.1（全局租户上下文）/ §0.2（首页）/ §0.3（登录卡片）
// 复用：Form / Gain 取自 agentOnboard（端形态自动识别、功劳 4 卡与 REQ-003 同构）

import type { Form, Gain } from './agentOnboard.ts';

/** 视角（§0.1 矩阵，按 3.2 过滤可见范围） */
export type Perspective = 'personal' | 'team' | 'enterprise';

/** 账号角色（批次7）：admin = 系统最高权限（可管理账号/团队/安全策略/数据位置）；member = 普通用户 */
export type AccountRole = 'admin' | 'member';

/**
 * 全局租户上下文（§0.1 / 18.2-A）。
 * 团队 team_id 由管理员在账号页（P12）分配，用户侧只读、不可自选——本类型只消费，不提供 setter。
 * role 由登录后端下发（批次7）；缺省按 member 处理（兼容旧会话/测试夹具）。
 */
export interface TenantContext {
  enterprise_id: string;
  team_id: string;
  user_id: string;
  perspective: Perspective;
  session_id: string;
  role?: AccountRole;
  /** 本机内核账号（tenant.json 的 user_id）；只用于把内核后台审计识别为共享行，不参与登录判定。 */
  kernel_user_id?: string;
}

/** 是否管理员上下文（唯一判定入口，避免 UI 各处重复比较字符串） */
export function isAdminContext(ctx: Pick<TenantContext, 'role'> | null | undefined): boolean {
  return ctx?.role === 'admin';
}

/** 同步角色（19.11：主源 / 镜像 / 离线） */
export type SyncRole = 'primary' | 'mirror' | 'offline';

/** 当前端 & 同步状态（§0.2 顶栏） */
export interface SyncState {
  form: Form;
  role: SyncRole;
  lastReconcileAt: number;
  /** 离线端待回传条数（pending_sync，19.11 §5）；offline 时 >0 */
  pendingSync: number;
  /** 是否已接同步中枢（false = 本版本不提供云端同步，UI 不得显示「已同步」）；缺省按未实现处理 */
  wired?: boolean;
}

/** 登录表单（§0.3：账号/密码/端形态；团队不出现在输入） */
export interface LoginForm {
  account: string;
  password: string;
  form: Form; // 自动识别，只读
}

/** 登录失败原因枚举（§0.3 / 4.2）；backend_unreachable = 登录后端进程不可达（如实失败，不本地放行）
 *  origin_blocked = 后端在线但当前页面来源不在 CORS 白名单（批次22：与「未启动」区分，避免误导） */
export type LoginFailReason = 'empty' | 'no_account' | 'wrong' | 'locked' | 'backend_unreachable' | 'origin_blocked';

/** 登录审计事件（§4.3：登录必记审计 action=login · form:<端>；4.3.1 统一审计枚举 login/logout/login_fail/team_assign；
 *  批次7 追加 admin_seed/password_change/role_change） */
export interface LoginAudit {
  action: 'login' | 'login_fail' | 'logout' | 'team_assign' | 'enterprise_assign' | 'admin_seed' | 'password_change' | 'role_change'
    | 'key_mint' | 'key_revoke'; // 批次45-B3：成员 API 密钥轮换/撤销走管理员 + 审计（不含明文）
  form: Form;
  account: string;
  at: number;
}

/** 登录结果（§0.3：成功注入 context；失败带原因；锁定带 lockedUntil；均带审计描述）
 *  wrong 时可携带 failCount/remaining，供前端提示「还可尝试 N 次」（防用户无感撞锁） */
export type LoginResult =
  | { ok: true; context: TenantContext; audit: LoginAudit }
  | { ok: false; reason: LoginFailReason; lockedUntil?: number; failCount?: number; remaining?: number; audit: LoginAudit };

/** 异常速览项（§0.2：置顶 error；可跳日志页 P15 / 机制页 P10 / 反代理 P13） */
export interface AnomalyItem {
  title: string;
  detail: string;
  level: 'error' | 'warn';
  /** 真实审计 request_id；'' = 账本未提供链路（不得编造，UI 只显示「账本无链路」且不可点） */
  request_id: string;
  jump?: string; // 如 'P15' / 'P10' / 'P13'
}

/** 活跃记忆项（§0.2：近 1h 召回 TopN + decay_class + 命中质量） */
export interface ActiveMemory {
  title: string;
  hits: number;
  decayClass: 'hot' | 'warm' | 'cold';
  /** 真实 recall 审计 request_id；'' = 无链路（不合成） */
  request_id: string;
}

/** 待办项（§0.2：9.7 待裁决数 / 反代理临上限提醒） */
export interface TodoItem {
  label: string;
  detail: string;
  /** 真实冲突审计 request_id；'' = 账本无该链路（不把 mem_id 冒充 request_id） */
  request_id: string;
  kind?: 'dispute' | 'proxy_budget';
}

/** 首页 Dashboard 四区块（§0.2） */
export interface HomeDashboard {
  gains: Gain[]; // 功劳 4 卡（复用 REQ-003 Gains 形状）
  anomalies: AnomalyItem[];
  activeMemories: ActiveMemory[];
  todos: TodoItem[];
}

/** 视角合法值集合（供校验/测试复用） */
export const PERSPECTIVES: readonly Perspective[] = ['personal', 'team', 'enterprise'] as const;
/** 同步角色合法值集合 */
export const SYNC_ROLES: readonly SyncRole[] = ['primary', 'mirror', 'offline'] as const;
/** 登录失败原因合法值集合 */
export const LOGIN_FAIL_REASONS: readonly LoginFailReason[] = ['empty', 'no_account', 'wrong', 'locked'] as const;
