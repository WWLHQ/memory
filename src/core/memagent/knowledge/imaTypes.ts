// P7 · IMA 接入契约与**证据化能力矩阵**（KB-MOUNT v1 §6 / §13.3「IMA 单列 P7：先验证接口与配额」）。
// 本文档不做「假装已接入」：
// 1) 每条能力都带 `evidence` 与 `verified_at`，未验证的能力写 `unverified`，不得由实现自行升级为可用；
// 2) 已知硬边界：知识库（wiki）正文**读不到** —— 官方返回 220030，属「存取分离」设计（元数据开放、正文仅客户端可见），
//    不是限流也不是配置错误；因此 wiki 只登记标题级索引，**不入 chunk、不入向量**；
// 3) 凭据是 Client ID + API Key（ima.qq.com/agent-interface 生成，Key 只显示一次、会过期）；
//    Key 失效的表现码是 200002（skill auth failed）→ 必须走「重新授权」，不得反复重试。

/** IMA OpenAPI 基址（与调用方约定；路径均为 POST + JSON） */
export const IMA_OPENAPI_BASE = 'https://ima.qq.com';
/** 认证头（官方口径，注意是 ima-openapi-* 而不是 Authorization） */
export const IMA_CLIENT_ID_HEADER = 'ima-openapi-clientid';
export const IMA_API_KEY_HEADER = 'ima-openapi-apikey';

/** 能力状态：可用 / 只读元数据 / 明确拒绝 / 未验证 */
export type ImaCapabilityStatus = 'available' | 'metadata_only' | 'denied' | 'unverified';

export interface ImaCapability {
  status: ImaCapabilityStatus;
  /** 用到的接口路径（POST + JSON） */
  paths: string[];
  /** 判定依据：证据来源 + 日期 + 结论；`unverified` 必须写明缺什么证据 */
  evidence: string;
  /** 拒绝码 / 错误码（denied 时必填） */
  code?: string;
}

/** 本机核验日期（北京时间口径） */
export const IMA_VERIFIED_AT = '2026-12-14';

/**
 * 能力矩阵（人工核实结论，不得在代码里被「顺手」放宽）。
 * 证据等级：社区实测（2026-08-16，多个第三方 skill/教程一致）> 官方文档（本次未取到公开正文）。
 */
export const IMA_CAPABILITY: Readonly<Record<string, ImaCapability>> = {
  note_meta: {
    status: 'available',
    paths: ['openapi/note/v1/list_note_by_folder_id', 'openapi/note/v1/search_note_book'],
    evidence: '社区实测（2026-08-16）列表与搜索可用；本次 2026-12-14 复核多份第三方 skill 口径一致',
  },
  note_write: {
    status: 'available',
    paths: ['openapi/note/v1/import_doc'],
    evidence: '社区实测（2026-08-16）import_doc 可新建笔记；P6 写回未接此路径（需人工勾选后才启用）',
  },
  note_body: {
    status: 'unverified',
    paths: ['openapi/note/v1/list_note_by_folder_id'],
    evidence: '列表是否内联返回正文未取到确证；实现按「有正文就入库、无正文就跳过并计 body_unverified」处理，不推断',
  },
  wiki_meta: {
    status: 'metadata_only',
    paths: ['openapi/wiki/v1/search_knowledge_base', 'openapi/wiki/v1/get_knowledge_list'],
    evidence: '社区实测（2026-08-16）返回标题级元数据（knowledge_list / info_list），文件夹 media_type=99',
  },
  wiki_body: {
    status: 'denied',
    paths: ['openapi/wiki/v1/get_media_info'],
    code: '220030',
    evidence: '社区实测（2026-08-16）220030 无权限；订阅库正文有版权保护，官方标 not planned，属存取分离设计',
  },
} as const;

/** 凭据（只在主进程内存；落盘必须是密文信封，复用 TokenCipher） */
export interface ImaCredential {
  client_id: string;
  api_key: string;
}

/** 归一化错误码（内核只认这些，不把 HTTP 细节漏给上层） */
export type ImaErrorCode =
  | 'auth_failed'
  | 'body_denied'
  | 'rate_limited'
  | 'quota_exceeded'
  | 'network_error'
  | 'server_error'
  | 'bad_response'
  | 'unknown';

/** IMA 错误码 → 内核错误码（200002=Key 失效/未授权，220030=正文无权限） */
export function mapImaError(code: number | string | undefined, httpStatus?: number): ImaErrorCode {
  const c = typeof code === 'string' ? Number(code) : code;
  if (c === 200002) return 'auth_failed';
  if (c === 220030) return 'body_denied';
  if (c === 429) return 'rate_limited';
  if (c === 200003 || c === 200004) return 'quota_exceeded';
  if (typeof c === 'number' && c >= 500) return 'server_error';
  if (httpStatus === 401 || httpStatus === 403) return 'auth_failed';
  if (httpStatus === 429) return 'rate_limited';
  if (httpStatus !== undefined && httpStatus >= 500) return 'server_error';
  if (httpStatus !== undefined && httpStatus >= 200 && httpStatus < 300) return 'bad_response';
  return 'unknown';
}

/** 单条笔记投影（宿主取回后交内核；content_md=null 表示正文不可得） */
export interface ImaNoteProjection {
  note_id: string;
  title: string;
  /** Markdown 正文；null = 当前凭据拿不到正文（不得用标题冒充正文） */
  content_md: string | null;
  /** 版本号：edit_time|content_hash 之类，缺省用 updated_at */
  rev: string;
  updated_at: number;
  folder_id: string | null;
}

/** 知识库只读元数据（只有标题级，正文 denied） */
export interface ImaWikiEntry {
  knowledge_base_id: string;
  title: string;
  media_type: number;
  updated_at: number | null;
}

/** 游标（与 KbSource.cursor 分开存，避免通用结构被 IMA 语义污染） */
export interface ImaCursor {
  folder_id: string | null;
  cursor: string | null;
  scanned_at: number | null;
}

/** 扫描统计（含「因正文不可读而跳过」的真实计数，不允许静默丢弃） */
export interface ImaScanStats {
  notes_seen: number;
  added: number;
  changed: number;
  unchanged: number;
  /** 正文不可读而跳过（body_unverified / body_denied），单列不混进 unchanged */
  skipped_no_body: number;
  /** 知识库条目的标题级索引数（不入 chunk/向量） */
  wiki_meta_registered: number;
  duration_ms: number;
}

export function emptyImaStats(): ImaScanStats {
  return {
    notes_seen: 0, added: 0, changed: 0, unchanged: 0,
    skipped_no_body: 0, wiki_meta_registered: 0, duration_ms: 0,
  };
}

/** 分页与限速（与飞书同口径：并发 2、逐页续取、硬封顶） */
export const IMA_CONCURRENCY = 2;
export const IMA_MAX_PAGES = 50;
export const IMA_PAGE_LIMIT = 50;
/** 批量写回上限沿用 §7.5（20/批） */
export const IMA_BATCH_LIMIT = 20;
