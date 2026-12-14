// P4 · Notion 只读接入契约（KB-MOUNT v1 §5A）。
// 真源：specs/tasks/KB-MOUNT-v1.md §5A。传输=官方 Remote MCP，OAuth 2.0，只开只读工具。
// 原则：本模块只定义契约与纯判定；不持有明文 token、不发起网络、不写日志。

/** Remote MCP 官方端点（§5A，不可配成自托管；自托管官方已弃用） */
export const NOTION_MCP_URL = 'https://mcp.notion.com/mcp';

/** 只读工具白名单（§5A：只启 search/fetch/list 类，禁用 create/update/delete） */
export const NOTION_READONLY_TOOLS = ['search', 'fetch', 'list'] as const;
export type NotionReadonlyTool = (typeof NOTION_READONLY_TOOLS)[number];

/** 明确禁用的写工具（命中即拒绝，且记 permission 类审计，不静默） */
export const NOTION_DENIED_TOOLS = [
  'create', 'update', 'delete', 'archive', 'restore', 'move', 'duplicate',
  'create_page', 'update_page', 'delete_page', 'append_block', 'upload',
] as const;

/** Notion 对象种类（§5A：page/database/block → document/chunk） */
export type NotionObjectType = 'page' | 'database' | 'block';

/** MCP 返回的最小页面投影（只取映射所需字段，不保留整包响应） */
export interface NotionPageProjection {
  /** Notion page_id；作为 external_id（§5A） */
  id: string;
  object: 'page' | 'database';
  /** ISO 8601；作为 rev（§5A） */
  last_edited_time: string;
  archived: boolean;
  /** 标题纯文本 */
  title: string;
  /** 页面层级路径（由父链拼接，统一 `/`），根页面为其标题slug */
  path: string;
  /** 正文块拼接的 Markdown（供 P1 chunker/split 复用） */
  markdown: string;
  /** 权限不可见标记（403 → permission_denied，不删已有条目，§5A） */
  permissionDenied?: boolean;
}

/** 增量游标（§5A：last_edited_time + 本地游标） */
export interface NotionCursor {
  /** 上次成功扫到的 last_edited_time（ISO 8601）；null=首扫 */
  last_edited_time: string | null;
  /** 上次扫到的 page_id（同一时间戳内分页定位） */
  last_page_id: string | null;
  scanned_at: number | null;
}

/** OAuth 配置（§5A：用户级授权；具体 client_id 由宿主注入，内核不含密钥） */
export interface NotionOAuthConfig {
  clientId: string;
  redirectUri: string;
  /** 只申请只读 scope；具体 scope 串由宿主按官方要求注入 */
  scopes: string[];
  /** PKCE code_verifier 由宿主生成并短期持有，内核不落盘 */
  state: string;
}

/** 令牌信封：只存密文与元数据；plaintext 永不进入此结构、不进日志（§5A） */
export interface NotionTokenEnvelope {
  schema: 'notion-token/v1';
  /** 密文（Electron safeStorage 输出 base64）；内核只透传，不解密、不打印 */
  ciphertext: string;
  /** 加密方式标识（safeStorage 版本/后端由宿主填） */
  cipher: string;
  /** 到期时间（epoch ms）；过期即暂停同步不删数据（§5A） */
  expires_at: number | null;
  obtained_at: number;
  /** 授权范围快照（只读校验用，不含 token） */
  scopes: string[];
}

/** 单页扫描结果（供编排层判定新增/变更/删除） */
export type NotionPageAction = 'create' | 'update' | 'skip' | 'permission_denied';

/** 扫描统计（对齐 §5A 验收口径） */
export interface NotionScanStats {
  scanned: number;
  created: number;
  updated: number;
  unchanged: number;
  permissionDenied: number;
  archived: number;
  paged: number;
}

export function emptyNotionStats(): NotionScanStats {
  return { scanned: 0, created: 0, updated: 0, unchanged: 0, permissionDenied: 0, archived: 0, paged: 0 };
}
