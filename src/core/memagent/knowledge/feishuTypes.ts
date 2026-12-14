// P5 · 飞书只读接入契约（KB-MOUNT v1 §6）。
// §6.2 鉴权用 user OAuth（user_access_token 约 2h + refresh_token 约 30 天）。
// 本文件只放常量与数据结构，不含网络与磁盘副作用，便于整层变异验证。

/** 开放平台基址（自建应用；不走 lark 国际版域名，避免两套 token 混用） */
export const FEISHU_API_BASE = 'https://open.feishu.cn/open-apis';

/** §6.2 只读 scope（以实现时开放平台为准；此表用于「申请了什么」的快照与校验） */
export const FEISHU_READONLY_SCOPES = [
  'docx:document:readonly',
  'wiki:wiki:readonly',
  'drive:drive:readonly',
  'sheets:spreadsheet:readonly',
  'bitable:app:readonly',
] as const;

/** 任何含这些片段的 scope 都视为写权限（§6.2 只读）；宁可误拒也不放宽 */
export const FEISHU_WRITE_SCOPE_MARKERS = ['write', 'create', 'update', 'delete', 'manage', 'edit'] as const;

/** user_access_token 到期前 5 分钟刷新（§6.2） */
export const FEISHU_REFRESH_AHEAD_MS = 5 * 60 * 1000;

/** 树深度上限 20（§6.3 防环） */
export const FEISHU_MAX_TREE_DEPTH = 20;

/** §6.5 超长文档截断阈值 2 MiB */
export const FEISHU_MAX_DOC_BYTES = 2 * 1024 * 1024;

/** 分页单页上限（开放平台 wiki nodes 上限 50；取 50 减少往返） */
export const FEISHU_PAGE_SIZE = 50;

/** 令牌信封：只存密文与元数据；两份 token 都加密，明文永不进此结构（§6.2） */
export interface FeishuTokenEnvelope {
  schema: 'feishu-token/v1';
  /** user_access_token 密文（safeStorage base64） */
  access_ciphertext: string;
  /** refresh_token 密文 */
  refresh_ciphertext: string;
  cipher: string;
  access_expires_at: number;
  refresh_expires_at: number | null;
  scopes: string[];
  obtained_at: number;
}

/** 飞书节点类型（§6.3 对象表） */
export type FeishuObjType = 'docx' | 'doc' | 'sheet' | 'bitable' | 'mindnote' | 'slides' | 'file' | 'folder';

/** 树节点投影：宿主经 wiki nodes 接口拉取后投影成的稳定结构 */
export interface FeishuNodeProjection {
  space_id: string;
  node_token: string;
  obj_token: string;
  obj_type: FeishuObjType;
  title: string;
  parent_node_token: string | null;
  /** 节点树路径 `空间/父/子`（§6.4） */
  path: string;
  /** §6.4：obj_edit_time 与 revision_id 两者都取，任一变化即重扫 */
  obj_edit_time: string | null;
  revision_id: number | null;
  /** 正文 Markdown；null 表示本批只拿到元数据（未取正文，保持原状不误判变更） */
  markdown: string | null;
  /** 已进回收站/已删除（§6.6） */
  in_trash: boolean;
  /** 拉正文时被 403 拒绝（D5：单独标状态，不删已有条目、不阻塞整棵树） */
  permission_denied?: boolean;
  /** 树深度（根为 0），用于深度闸 */
  depth: number;
}

/** 增量游标：飞书独立于 Obsidian 的 last_commit_seq 结构（§6.6）；由宿主持久化 */
export interface FeishuCursor {
  last_edit_time: string | null;
  last_node_token: string | null;
  scanned_at: number | null;
}

export interface FeishuScanStats {
  scanned: number;
  created: number;
  updated: number;
  unchanged: number;
  permission_denied: number;
  trashed: number;
  missing: number;
  deleted: number;
  /** 超过深度上限被截断的节点数（不静默吞掉，供 UI 提示） */
  depth_clipped: number;
  /** 检测到的环（node_token 重复）次数 */
  cycles: number;
}

export function emptyFeishuStats(): FeishuScanStats {
  return {
    scanned: 0,
    created: 0,
    updated: 0,
    unchanged: 0,
    permission_denied: 0,
    trashed: 0,
    missing: 0,
    deleted: 0,
    depth_clipped: 0,
    cycles: 0,
  };
}

/** source_id：一个空间一个 source（§6.4） */
export function feishuSourceId(tenantKey: string, spaceId: string): string {
  return `feishu:${tenantKey}:${spaceId}`;
}

/** external_id：`<space_id>:<node_token>`，节点移动不改（§6.4） */
export function feishuExternalId(spaceId: string, nodeToken: string): string {
  return `${spaceId}:${nodeToken}`;
}

/** doc_id 前缀：与 obsidian/notion 的 doc_id 空间隔离，避免跨源撞 id */
export function feishuDocId(spaceId: string, nodeToken: string): string {
  return `feishu:${feishuExternalId(spaceId, nodeToken)}`;
}

/** 只读 scope 判定：出现任一写标记即拒；空列表视为未授权（fail-closed） */
export function isFeishuReadonlyScopes(scopes: readonly string[]): boolean {
  if (scopes.length === 0) return false;
  const lowered = scopes.map((s) => s.toLowerCase());
  return !lowered.some((s) => (FEISHU_WRITE_SCOPE_MARKERS as readonly string[]).some((m) => s.includes(m)));
}

export type FeishuTokenState = 'missing' | 'expired' | 'no_scope' | 'ready';

/** 令牌状态：缺失/access 过期且无 refresh/只读 scope 不足/可用（§6.2 降级口径） */
export function feishuTokenStatus(
  envelope: FeishuTokenEnvelope | null,
  now: number,
): FeishuTokenState {
  if (!envelope) return 'missing';
  if (!isFeishuReadonlyScopes(envelope.scopes)) return 'no_scope';
  const accessAlive = envelope.access_expires_at > now;
  const refreshAlive = envelope.refresh_expires_at === null || envelope.refresh_expires_at > now;
  if (!accessAlive && !refreshAlive) return 'expired';
  return 'ready';
}
