// P5 宿主层 · 飞书 HTTP 传输 + 空间节点采集（KB-MOUNT v1 §6.3 / §6.5）。
// 内核（feishuApi/feishuMap）只管判定与转换；这里负责真网络与树遍历：
//   wiki/v2/spaces            → 空间清单（用户可见的才返回，权限不足由服务端决定）
//   wiki/v2/spaces/:id/nodes  → 逐层节点（串行分页，深度闸 20，环检测）
//   docx/v1/documents/:id      → 文档元信息（revision_id 参与 rev）
//   docx/v1/documents/:id/blocks → 正文 blocks → Markdown
// 403（或无权限码）只标 permission_denied，不删已有条目、不阻塞整棵树。
import { FEISHU_API_BASE, FEISHU_MAX_TREE_DEPTH, type FeishuNodeProjection, type FeishuObjType } from '../core/memagent/knowledge/feishuTypes.ts';
import {
  callFeishu, paginateFeishu, type FeishuHttp, type FeishuHttpResponse, type FeishuRequest, type FeishuResult,
} from '../core/memagent/knowledge/feishuApi.ts';
import { blocksToMarkdown, type FeishuBlock } from '../core/memagent/knowledge/feishuMap.ts';
import { ConcurrencyGate } from '../core/memagent/knowledge/notionMcp.ts';

/** fetch 版传输：只拼 GET 查询串，POST 走 JSON；超时 20s，返回体解析成对象 */
export function createFeishuHttp(args: {
  fetchImpl: typeof fetch;
  baseUrl?: string;
  timeoutMs?: number;
}): FeishuHttp {
  const base = args.baseUrl ?? FEISHU_API_BASE;
  const timeoutMs = args.timeoutMs ?? 20_000;
  return {
    async request(req: FeishuRequest, signal?: { token: string }): Promise<FeishuHttpResponse> {
      const url = new URL(`${base}${req.path.startsWith('/') ? req.path : `/${req.path}`}`);
      for (const [k, v] of Object.entries(req.query ?? {})) {
        if (v !== undefined && v !== null && String(v) !== '') url.searchParams.set(k, String(v));
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await args.fetchImpl(url.toString(), {
          method: req.method,
          headers: {
            authorization: `Bearer ${signal?.token ?? ''}`,
            'content-type': 'application/json; charset=utf-8',
          },
          ...(req.body === undefined ? {} : { body: JSON.stringify(req.body) }),
          signal: controller.signal,
        });
        const headers: Record<string, string> = {};
        res.headers.forEach((value, key) => { headers[key.toLowerCase()] = value; });
        let body: unknown = null;
        try {
          body = await res.json();
        } catch {
          body = null;
        }
        return { status: res.status, headers, body };
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

const OBJ_TYPES: readonly FeishuObjType[] = ['docx', 'doc', 'sheet', 'bitable', 'mindnote', 'slides', 'file', 'folder'];

function asObjType(v: unknown): FeishuObjType {
  return typeof v === 'string' && (OBJ_TYPES as readonly string[]).includes(v) ? (v as FeishuObjType) : 'file';
}

function pickString(obj: Record<string, unknown>, keys: readonly string[]): string | null {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === 'string' && v.length > 0) return v;
  }
  return null;
}

function pickNumber(obj: Record<string, unknown>, keys: readonly string[]): number | null {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === 'number' && Number.isFinite(v)) return v;
  }
  return null;
}

export interface FeishuSpaceRef {
  space_id: string;
  name: string;
}

export interface FeishuCollectStats {
  spaces: number;
  /** 树里见到的节点数（含目录） */
  listed: number;
  /** 成功取到正文的文档数 */
  bodies: number;
  /** 403 / 无权限的节点数 */
  denied: number;
  /** 单节点失败数（网络/解析） */
  failed: number;
  /** 深度被截断的子树节点数 */
  clipped: number;
  /** 触发的分页硬上限（true 表示清单不完整） */
  truncated: boolean;
}

export interface FeishuCollectResult {
  nodes: FeishuNodeProjection[];
  spaces: FeishuSpaceRef[];
  stats: FeishuCollectStats;
  /** 人话说明：截断、无空间、鉴权失败等 */
  note: string | null;
  /** 首个致命判定码（auth_expired / permission_denied …），UI 据此提示重授权 */
  code: string | null;
}

const CALL_OPTS = {
  maxRetries: 3,
  baseMs: 400,
  capMs: 8_000,
  sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
};

/** 列用户可见的知识空间 */
export async function listFeishuSpaces(args: {
  http: FeishuHttp;
  token: string;
  maxSpaces?: number;
}): Promise<{ ok: boolean; spaces: FeishuSpaceRef[]; code?: string }> {
  const res = await paginateFeishu<Record<string, unknown>>(
    args.http,
    { method: 'GET', path: '/wiki/v2/spaces' },
    (d) => (Array.isArray(d.items) ? d.items : []),
    { ...CALL_OPTS, token: args.token, maxPages: 20 },
  );
  if (!res.ok || !res.data) return { ok: false, spaces: [], code: res.code ?? 'invalid_response' };
  const spaces: FeishuSpaceRef[] = [];
  for (const raw of res.data.items) {
    const id = pickString(raw, ['space_id', 'spaceId']);
    if (!id) continue;
    spaces.push({ space_id: id, name: pickString(raw, ['name', 'space_name']) ?? id });
    if (spaces.length >= (args.maxSpaces ?? 20)) break;
  }
  return { ok: true, spaces };
}

interface RawNode { node_token: string; obj_token: string; obj_type: FeishuObjType; title: string; parent: string | null; has_child: boolean }

async function listChildNodes(args: {
  http: FeishuHttp;
  token: string;
  spaceId: string;
  parentNodeToken: string | null;
  maxPages?: number;
}): Promise<{ ok: boolean; nodes: RawNode[]; code?: string }> {
  const res = await paginateFeishu<Record<string, unknown>>(
    args.http,
    {
      method: 'GET',
      path: `/wiki/v2/spaces/${encodeURIComponent(args.spaceId)}/nodes`,
      query: args.parentNodeToken === null ? {} : { parent_node_token: args.parentNodeToken },
    },
    (d) => (Array.isArray(d.items) ? d.items : []),
    { ...CALL_OPTS, token: args.token, maxPages: args.maxPages ?? 50 },
  );
  if (!res.ok || !res.data) return { ok: false, nodes: [], code: res.code ?? 'invalid_response' };
  const nodes: RawNode[] = [];
  for (const raw of res.data.items) {
    const nodeToken = pickString(raw, ['node_token', 'nodeToken']);
    if (!nodeToken) continue;
    nodes.push({
      node_token: nodeToken,
      obj_token: pickString(raw, ['obj_token', 'objToken']) ?? nodeToken,
      obj_type: asObjType(raw.obj_type ?? raw.objType),
      title: pickString(raw, ['title']) ?? nodeToken,
      parent: pickString(raw, ['parent_node_token', 'parentNodeToken']),
      has_child: raw.has_child === true,
    });
  }
  return { ok: true, nodes };
}

/** 取 docx 正文：文档元信息（revision_id/title）+ blocks → Markdown */
async function fetchDocxBody(args: {
  http: FeishuHttp;
  token: string;
  objToken: string;
}): Promise<{ ok: boolean; markdown: string | null; revisionId: number | null; title: string | null; code?: string }> {
  const meta = await callFeishu<Record<string, unknown>>(
    args.http,
    { method: 'GET', path: `/docx/v1/documents/${encodeURIComponent(args.objToken)}` },
    { ...CALL_OPTS, token: args.token },
  );
  let revisionId: number | null = null;
  let title: string | null = null;
  if (meta.ok) {
    const doc = ((meta.data ?? {}) as Record<string, unknown>).document;
    const box = (doc && typeof doc === 'object' ? doc : {}) as Record<string, unknown>;
    revisionId = pickNumber(box, ['revision_id', 'revisionId']);
    title = pickString(box, ['title']);
  } else if (meta.code === 'permission_denied' || meta.code === 'auth_expired') {
    return { ok: false, markdown: null, revisionId: null, title: null, code: meta.code };
  }

  const blocks = await paginateFeishu<FeishuBlock>(
    args.http,
    {
      method: 'GET',
      path: `/docx/v1/documents/${encodeURIComponent(args.objToken)}/blocks`,
      query: { document_revision_id: -1 },
    },
    (d) => (Array.isArray(d.items) ? d.items : []),
    { ...CALL_OPTS, token: args.token, maxPages: 40 },
  );
  if (!blocks.ok || !blocks.data) {
    return { ok: false, markdown: null, revisionId, title, code: blocks.code ?? 'invalid_response' };
  }
  const converted = blocksToMarkdown(blocks.data.items);
  return { ok: true, markdown: converted.markdown, revisionId, title, code: undefined };
}

/**
 * 采集一个（或全部）知识空间的节点树 + 正文。
 * 遍历策略：广度优先、显式 depth 上限、node_token 去重（环即停），
 * 超深只计 clipped（**按子树节点数**，不把 998 个节点瞒成 1 个）。
 */
export async function collectFeishuSpace(args: {
  http: FeishuHttp;
  token: string;
  spaceId?: string | null;
  maxDepth?: number;
  /** 节点上限（防大空间把网络打满），默认 2000 */
  maxNodes?: number;
  /** 是否取正文（dryRun 预演时可关） */
  fetchBodies?: boolean;
}): Promise<FeishuCollectResult> {
  const maxDepth = args.maxDepth ?? FEISHU_MAX_TREE_DEPTH;
  const maxNodes = args.maxNodes ?? 2_000;
  const stats: FeishuCollectStats = { spaces: 0, listed: 0, bodies: 0, denied: 0, failed: 0, clipped: 0, truncated: false };
  const gate = new ConcurrencyGate(2);

  const spaceList = args.spaceId
    ? { ok: true, spaces: [{ space_id: args.spaceId, name: args.spaceId }] as FeishuSpaceRef[] }
    : await listFeishuSpaces({ http: args.http, token: args.token });
  if (!spaceList.ok) {
    return { nodes: [], spaces: [], stats, note: '列知识空间失败', code: spaceList.code ?? null };
  }
  stats.spaces = spaceList.spaces.length;
  if (spaceList.spaces.length === 0) {
    return { nodes: [], spaces: [], stats, note: '当前账号没有可见的知识空间（或应用未开通 wiki 只读权限）', code: null };
  }

  const nodes: FeishuNodeProjection[] = [];
  const seenNodeTokens = new Set<string>();
  let code: string | null = null;
  let note: string | null = null;

  for (const space of spaceList.spaces) {
    // BFS：(parentToken, depth, pathPrefix)
    const queue: Array<{ parent: string | null; depth: number; prefix: string }> = [{ parent: null, depth: 0, prefix: space.name }];
    while (queue.length > 0) {
      const cur = queue.shift()!;
      if (cur.depth > maxDepth) {
        // 超深：本层没展开，记一次截断；数量在节点入队时已计入
        stats.clipped += 1;
        continue;
      }
      const listed = await listChildNodes({ http: args.http, token: args.token, spaceId: space.space_id, parentNodeToken: cur.parent });
      if (!listed.ok) {
        code = code ?? listed.code ?? 'invalid_response';
        note = note ?? '列节点失败（可能缺 wiki:wiki:readonly 权限）';
        break;
      }
      for (const raw of listed.nodes) {
        if (seenNodeTokens.has(raw.node_token)) continue;
        seenNodeTokens.add(raw.node_token);
        stats.listed += 1;
        if (stats.listed > maxNodes) {
          stats.truncated = true;
          break;
        }
        const path = `${cur.prefix}/${raw.title}`;
        const base: FeishuNodeProjection = {
          space_id: space.space_id,
          node_token: raw.node_token,
          obj_token: raw.obj_token,
          obj_type: raw.obj_type,
          title: raw.title,
          parent_node_token: raw.parent,
          path,
          obj_edit_time: null,
          revision_id: null,
          markdown: null,
          in_trash: false,
          depth: cur.depth,
        };

        if (raw.obj_type === 'folder') {
          // 目录不入库，只用于继续下钻
          nodes.push(base);
        } else if (raw.obj_type === 'docx' && args.fetchBodies !== false) {
          const release = await gate.acquire();
          try {
            const body = await fetchDocxBody({ http: args.http, token: args.token, objToken: raw.obj_token });
            if (!body.ok) {
              if (body.code === 'permission_denied' || body.code === 'auth_expired') {
                stats.denied += 1;
                nodes.push({ ...base, permission_denied: true });
                code = code ?? body.code;
              } else {
                stats.failed += 1;
                nodes.push(base);
              }
            } else {
              stats.bodies += 1;
              nodes.push({
                ...base,
                title: body.title ?? raw.title,
                revision_id: body.revisionId,
                markdown: body.markdown,
              });
            }
          } finally {
            release();
          }
        } else {
          nodes.push(base);
        }

        if (raw.has_child) queue.push({ parent: raw.node_token, depth: cur.depth + 1, prefix: path });
      }
      if (stats.truncated) break;
    }
    if (stats.truncated) break;
  }

  if (stats.truncated) note = note ?? `节点数超过 ${maxNodes}，本批只取前 ${maxNodes} 个（清单不完整）`;
  return { nodes, spaces: spaceList.spaces, stats, note, code };
}

/** 供测试/调试：单次调用直取（不翻页） */
export async function feishuCallOnce<T>(args: {
  http: FeishuHttp;
  token: string;
  req: FeishuRequest;
}): Promise<FeishuResult<T>> {
  return callFeishu<T>(args.http, args.req, { ...CALL_OPTS, token: args.token });
}
