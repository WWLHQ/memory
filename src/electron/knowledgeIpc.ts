// 知识库接入页的主进程桥（KB-MOUNT v1 §8 / P1–P3）。
// 单一通道 + op 白名单：渲染层拿不到 fs / dataRoot 写权限，所有旁表与主表写入都在这里发生。
// 口径：status 只读开放；任何会改盘/改主表的 op 一律先过会话闸门。
import { existsSync } from 'node:fs';
import type { StorageBackend } from '../core/memagent/types.ts';
import { KbStore } from '../core/memagent/knowledge/store.ts';
import {
  createObsidianSource,
  getSource,
  listSources,
  setSourceEnabled,
  updateSourcePolicy,
} from '../core/memagent/knowledge/sourceConfig.ts';
import { scanSource, type PendingItem } from '../core/memagent/knowledge/scanner.ts';
import { ingestPending } from '../core/memagent/knowledge/ingest.ts';
import {
  buildKbVectorFingerprint,
  openKbChunkStore,
  KB_VECTOR_DIM,
  KB_VECTOR_MODEL_ID,
} from '../core/memagent/knowledge/chunkStore.ts';
import { chunkDbPath } from '../core/memagent/knowledge/pipeline.ts';
import { ulid } from '../core/memagent/ulid.ts';
import type { DocumentClass, KbItem, KbSource } from '../core/memagent/knowledge/types.ts';
import { defaultPolicy } from '../core/memagent/knowledge/sourceConfig.ts';
import type { TokenCipher } from '../core/memagent/knowledge/notionAuth.ts';
import { loadEnvelope, tokenStatus, redactedToken } from '../core/memagent/knowledge/notionAuth.ts';
import { NOTION_MCP_URL, emptyNotionStats } from '../core/memagent/knowledge/notionTypes.ts';
import { scanNotionPages } from '../core/memagent/knowledge/notionScan.ts';
import { createNotionMcpClient } from './notionMcpClient.ts';
import { collectNotionPages } from './notionCollect.ts';
import { beginAuthorization, completeAuthorization, startLoopbackServer, type LoopbackServer } from './notionOAuth.ts';
// P5/P7 宿主层（2026-12-14 接线）：飞书 OAuth/传输、IMA 凭据、P6 写回编排
import {
  buildFeishuAuthorizeUrl, exchangeFeishuCode, makeState, refreshFeishuToken,
  startFeishuLoopback, verifyFeishuCallback, FEISHU_OAUTH_TTL_MS, type FeishuLoopbackServer,
} from './feishuOAuth.ts';
import { collectFeishuSpace, createFeishuHttp } from './feishuClient.ts';
import { loadFeishuEnvelope, decideRefresh, feishuTokenFingerprint } from '../core/memagent/knowledge/feishuAuth.ts';
import { feishuSourceId, feishuTokenStatus, isFeishuReadonlyScopes } from '../core/memagent/knowledge/feishuTypes.ts';
import { scanFeishuSpace } from '../core/memagent/knowledge/feishuScan.ts';
import { emptyFeishuStats, type FeishuScanStats } from '../core/memagent/knowledge/feishuTypes.ts';
import { FEISHU_MAX_TREE_DEPTH } from '../core/memagent/knowledge/feishuTypes.ts';
import { openAppSecret, saveAppSecret } from './appSecretStore.ts';
import {
  loadImaEnvelope, openImaCredential, saveImaCredential, imaCredentialFingerprint, IMA_DEFAULT_AUTH_REF,
} from './imaCredentials.ts';
import { collectKnowledgeMeta, collectNotes } from '../core/memagent/knowledge/imaApi.ts';
import { IMA_CAPABILITY, IMA_OPENAPI_BASE, IMA_VERIFIED_AT, type ImaWikiEntry } from '../core/memagent/knowledge/imaTypes.ts';
import { scanImaNotes } from '../core/memagent/knowledge/imaScan.ts';
import { syncKbVectors, type KbDenseProvider, type KbVectorSyncResult } from './knowledgeVector.ts';
import { syncInvoke } from './knowledgeSyncIpc.ts';

export interface KnowledgeIpcDeps {
  dataRoot: string;
  storage: StorageBackend;
  /** 写操作必须过会话闸门；只读 status 不调用 */
  requireSession: (sessionId: unknown, channel: string) => unknown;
  /** 系统目录选择器；取消返回 null */
  pickDirectory: () => Promise<string | null>;
  channel: string;
  /** Electron safeStorage 包装的加解密器；未装配时 Notion 授权 fail-closed */
  cipher?: TokenCipher;
  /** 用系统浏览器打开授权页；缺省则只回 URL 由调用方自行打开 */
  openExternal?: (url: string) => Promise<void>;
  /** 注入时钟，便于测试过期分支 */
  now?: () => number;
  /** 注入 fetch，便于测试 MCP 与换 token */
  fetchImpl?: typeof fetch;
  /**
   * B（批次124）：取当前可用的 dense 编码后端。返回 null = 模型未装配或已降级成 hash，
   * 此时**不写任何向量**（块留 pending），页面显示「待向量化」而不是拿 hash 冒充 bge-m3。
   */
  kbEmbedder?: () => KbDenseProvider | null;
  /** C（批次124）：把刚写入主表的条目并入 L2–L6 补炼队列；缺省 = 不入队（页面如实显示未入队） */
  refineEnqueue?: (memIds: string[]) => Promise<{ queued: number; engineUsable: boolean }>;
  /** C（批次124）：补炼队列真实状态（引擎是否可用 / 队列积压 / 已成败数 / 最近失败原因），供页面按事实渲染 */
  refineStatus?: () => {
    engine_usable: boolean;
    queue_pending: number;
    queue_enabled: boolean;
    cap_enabled: boolean;
    cap_rows: number;
    day_rows: number;
    /** 已成 / 失败 / 跳过 的存量计数（页面据此说「补炼在跑但有失败」，而不是只说「已接入」） */
    queue_done?: number;
    queue_failed?: number;
    queue_skipped?: number;
    /** 最近一次失败的人话原因（已截断，不含正文与密钥）；无失败则 null */
    last_error?: { reason: string; at: number } | null;
  };
}

export interface KnowledgeOpResult<T = unknown> {
  ok: boolean;
  data?: T;
  error?: string;
  code?: string;
}

const CLASSES: readonly DocumentClass[] = ['spec', 'postmortem', 'manual', 'note', 'draft'];

/** 真扫产出的待写条目暂存在主进程：UI 点「确认提炼」时不重扫（快路径会把 pending 清空）。 */
const pendingBySource = new Map<string, PendingItem[]>();

// ---------------------------------------------------------------- B/C 接线（批次124）

/**
 * 向量同步回执：只回页面要显示的数；拿不到就 reason='error' + 人话，绝不补 0 冒充「已就绪」。
 * ready=已 ready 的块（KPI「分块就绪」读它），pending=待向量化（模型没就绪时全部留在这里）。
 */
export interface KbVectorSummary {
  reason: 'ok' | 'no_embedder' | 'error';
  model: string | null;
  dim: number | null;
  chunks: number;
  ready: number;
  pending: number;
  embedded: number;
  failed: number;
  has_more: boolean;
  error?: string;
}

async function runVectorSync(deps: KnowledgeIpcDeps): Promise<KbVectorSummary> {
  const embedder = deps.kbEmbedder?.() ?? null;
  try {
    const r: KbVectorSyncResult = await syncKbVectors({ dataRoot: deps.dataRoot, embedder });
    return {
      reason: r.reason,
      model: r.embedder?.id ?? null,
      dim: r.embedder?.dim ?? null,
      chunks: r.stats.chunks,
      ready: r.stats.vectors,
      pending: r.stats.by_status.pending ?? 0,
      embedded: r.embed?.embedded ?? 0,
      failed: r.embed?.failed ?? 0,
      has_more: r.embed?.has_more ?? false,
    };
  } catch (e) {
    const msg = String((e as Error)?.message ?? e).slice(0, 200);
    return {
      reason: 'error', model: null, dim: null,
      chunks: 0, ready: 0, pending: 0, embedded: 0, failed: 0, has_more: false, error: msg,
    };
  }
}

/**
 * C：把刚写进主表的条目并入 L2–L6 补炼队列。
 * 队列自带「引擎没就绪就不起活、也不判死、不占额度」的闸门，所以这里照实入队即可；
 * 没有注入（纯内核测试/浏览器）时返回 null，页面显示「未入队」，不假装已排队。
 */
async function enqueueRefined(
  deps: KnowledgeIpcDeps,
  memIds: string[],
): Promise<{ queued: number; engineUsable: boolean } | null> {
  if (!deps.refineEnqueue) return null;
  try {
    return await deps.refineEnqueue(memIds);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- P4 Notion 授权态

const NOTION_DEFAULT_AUTH_REF = 'notion-user';

interface NotionPendingAuth {
  authRef: string;
  state: string;
  verifier: string;
  redirectUri: string;
  expiresAt: number;
  clientId: string;
  clientSecret: string;
  server: LoopbackServer;
  waiting: Promise<Record<string, string>>;
}

/** 待完成授权只放内存：进程重启即失效（client_secret 绝不落盘） */
const notionPending = new Map<string, NotionPendingAuth>();

const FEISHU_DEFAULT_AUTH_REF = 'feishu-user';
/** 飞书应用级密钥的密文条目名（refresh 必须带 app_secret，故需跨启动保存） */
const FEISHU_APP_REF = 'feishu-app';

interface FeishuPendingAuth {
  state: string;
  redirectUri: string;
  expiresAt: number;
  appId: string;
  appSecret: string;
  server: FeishuLoopbackServer;
  waiting: Promise<Record<string, string>>;
}

const feishuPending = new Map<string, FeishuPendingAuth>();

function closeFeishuPending(authRef: string): void {
  const prev = feishuPending.get(authRef);
  if (prev) {
    prev.server.close();
    feishuPending.delete(authRef);
  }
}

function sumFeishuStats(into: FeishuScanStats, from: FeishuScanStats): void {
  for (const key of Object.keys(into) as Array<keyof FeishuScanStats>) into[key] += from[key];
}

function closeNotionPending(authRef: string): void {
  const prev = notionPending.get(authRef);
  if (prev) {
    prev.server.close();
    notionPending.delete(authRef);
  }
}

/** 云源建档（幂等）：不改既有策略，只保证 catalog 有归属；出站默认 deny（写回须显式开） */
function ensureCloudSource(
  store: KbStore,
  opts: { sourceId: string; kind: KbSource['kind']; root: string; authRef: string | null; now: number },
): KbSource {
  const existing = store.loadSources().find((s) => s.source_id === opts.sourceId);
  if (existing) return existing;
  const source: KbSource = {
    source_id: opts.sourceId,
    kind: opts.kind,
    root: opts.root,
    auth_ref: opts.authRef,
    include: [],
    exclude: [],
    policy: defaultPolicy({}),
    cursor: { last_commit_seq: 0, path: null, scanned_at: null },
    enabled: true,
    created_at: opts.now,
  };
  store.upsertSource(source);
  return source;
}

/** 首次扫描时补一条 notion source（幂等）；不改既有策略，只保证 catalog 有归属 */
function ensureNotionSource(store: KbStore, sourceId: string, authRef: string, now: number): KbSource {
  return ensureCloudSource(store, { sourceId, kind: 'notion', root: NOTION_MCP_URL, authRef, now });
}

function normalizeClasses(value: unknown): DocumentClass[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) return [];
  return value.filter((v): v is DocumentClass => CLASSES.includes(v as DocumentClass));
}

function countBy<T extends string>(rows: T[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const row of rows) out[row] = (out[row] ?? 0) + 1;
  return out;
}

function readStatus(deps: KnowledgeIpcDeps) {
  const { dataRoot } = deps;
  const store = new KbStore(dataRoot);
  const sources = listSources(dataRoot);
  const docs = [...store.loadCatalog().values()];
  const items: KbItem[] = store.loadItems();
  const state = store.loadState();
  const docStatus = countBy(docs.map((d) => d.status));
  const itemStatus = countBy(items.map((i) => i.gate_status));

  // 只读状态不得顺手建库：向量库文件不存在就如实报 0，不创建空库污染旁表。
  let vectors: { model: string; dim: number; chunks: number; ready: number; pending: number; fingerprint: string } | null = null;
  const dbFile = chunkDbPath(dataRoot);
  if (existsSync(dbFile)) {
    const db = openKbChunkStore(dbFile, buildKbVectorFingerprint());
    try {
      const stats = db.stats();
      vectors = {
        model: KB_VECTOR_MODEL_ID,
        dim: KB_VECTOR_DIM,
        chunks: stats.chunks,
        ready: stats.vectors,
        pending: stats.by_status.pending ?? 0,
        fingerprint: db.fingerprint,
      };
    } finally {
      db.close();
    }
  }

  return {
    dataRoot,
    sources,
    docs: {
      total: docs.length,
      active: docStatus.active ?? 0,
      missing: docStatus.missing ?? 0,
      deleted: docStatus.deleted ?? 0,
      purged: docStatus.purged ?? 0,
      other: docs.length - (docStatus.active ?? 0) - (docStatus.missing ?? 0)
        - (docStatus.deleted ?? 0) - (docStatus.purged ?? 0),
      by_status: docStatus,
    },
    items: {
      total: items.length,
      written: itemStatus.written ?? 0,
      candidate: itemStatus.candidate ?? 0,
      validated: itemStatus.validated ?? 0,
      rejected: itemStatus.rejected ?? 0,
      stale: itemStatus.stale ?? 0,
    },
    chunks: { jsonl: store.loadChunks().length, sqlite: vectors?.chunks ?? 0 },
    vectors,
    lastScanAt: state.last_scan_at,
    lastStats: state.last_stats,
    lock: state.lock ? { pid: state.lock.pid, acquiredAt: state.lock.acquired_at } : null,
    // C（批次124）：引擎与补炼队列的真值。页面据此说「引擎可用/未接」和「积压 N 条」，
    // 不再用固定文案断言引擎状态（以前那条 banner 与真实网关状态无关）。
    refine: deps.refineStatus?.() ?? null,
  };
}

/** 单一 op 入口；所有异常收敛为结构化回执，不让渲染层拿到栈或绝对路径以外的内部信息。 */
export async function knowledgeInvoke(
  op: unknown,
  payload: unknown,
  deps: KnowledgeIpcDeps,
): Promise<KnowledgeOpResult> {
  const body = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;
  /** 统一时钟：宿主可注入（测试过期/节流分支用），各 op 不再各自取一次 */
  const now = deps.now?.() ?? Date.now();
  const writeGate = (sessionId: unknown): void => {
    deps.requireSession(sessionId, deps.channel);
  };
  try {
    switch (op) {
      case 'status':
        return { ok: true, data: readStatus(deps) };

      case 'pickDir': {
        writeGate(body.sessionId);
        const path = await deps.pickDirectory();
        return path ? { ok: true, data: { path } } : { ok: true, data: { path: null, canceled: true } };
      }

      case 'sourceCreate': {
        writeGate(body.sessionId);
        const root = typeof body.root === 'string' ? body.root : '';
        const classes = normalizeClasses(body.classes);
        const result = await createObsidianSource({
          dataRoot: deps.dataRoot,
          root,
          classes,
          includeTxt: body.includeTxt === true,
          confirmNonVault: body.confirmNonVault === true,
        });
        return result.ok
          ? { ok: true, data: result }
          : { ok: false, code: result.reason, error: sourceCreateError(result.reason) };
      }

      case 'sourcePolicy': {
        writeGate(body.sessionId);
        const sourceId = typeof body.sourceId === 'string' ? body.sourceId : '';
        const patch = (body.patch && typeof body.patch === 'object' ? body.patch : {}) as Record<string, unknown>;
        let next: KbSource | null = null;
        if (typeof patch.enabled === 'boolean') {
          next = setSourceEnabled(deps.dataRoot, sourceId, patch.enabled);
        } else {
          // egress 是 §5.2 的人工策略闸门：只认这三个显式值，其余一律忽略（不给「随便传个字符串就开写回」的口子）
          const egress = patch.egress === 'preview' || patch.egress === 'confirm'
            || patch.egress === 'auto' || patch.egress === 'deny'
            ? patch.egress
            : undefined;
          next = updateSourcePolicy(deps.dataRoot, sourceId, {
            classes: normalizeClasses(patch.classes),
            includeTxt: typeof patch.includeTxt === 'boolean' ? patch.includeTxt : undefined,
            egress,
          });
        }
        return next
          ? { ok: true, data: { source: next } }
          : { ok: false, code: 'source_not_found', error: '未找到该接入源' };
      }

      case 'scan': {
        writeGate(body.sessionId);
        const sourceId = typeof body.sourceId === 'string' ? body.sourceId : '';
        const source = getSource(deps.dataRoot, sourceId);
        if (!source) return { ok: false, code: 'source_not_found', error: '未找到该接入源' };
        const dryRun = body.dryRun === true;
        const result = await scanSource({
          dataRoot: deps.dataRoot,
          source,
          dryRun,
        });
        if (!dryRun) pendingBySource.set(sourceId, result.pending);
        // B（批次124）：真扫落盘后立刻桥进 sqlite 并向量化；试扫（dryRun）与「锁被别人持有」都不动向量库。
        // 没有 dense 后端时 sync 只做桥接、块留 pending，回执 reason='no_embedder' 由页面如实显示。
        const vectors = dryRun || result.lockedBy !== null ? null : await runVectorSync(deps);
        return {
          ok: true,
          data: {
            stats: result.stats,
            pending: result.pending.length,
            staleItemIds: result.staleItemIds.length,
            lockedBy: result.lockedBy,
            vectors,
          },
        };
      }

      case 'ingest': {
        writeGate(body.sessionId);
        const sourceId = typeof body.sourceId === 'string' ? body.sourceId : '';
        const source = getSource(deps.dataRoot, sourceId);
        if (!source) return { ok: false, code: 'source_not_found', error: '未找到该接入源' };
        const cached = pendingBySource.get(sourceId);
        const scan = cached ? null : await scanSource({ dataRoot: deps.dataRoot, source });
        if (scan && scan.lockedBy !== null) {
          return { ok: false, code: 'scan_locked', error: `扫描锁由进程 ${scan.lockedBy} 持有` };
        }
        const pending = cached ?? scan?.pending ?? [];
        const result = await ingestPending(deps.storage, pending, {
          dataRoot: deps.dataRoot,
          sourceId,
          newId: ulid,
        });
        pendingBySource.delete(sourceId);
        // C（批次124）：新条目并入 L2–L6 补炼队列（队列自己判「引擎没就绪就不起活」）；
        // B（批次124）：入库后再同步一次向量（本次扫描若没手动扫过，这里会补桥接与嵌入）。
        const refine = await enqueueRefined(deps, result.memIds);
        const vectors = await runVectorSync(deps);
        return {
          ok: true,
          data: {
            written: result.written,
            duplicates: result.duplicates,
            failed: result.failed.length,
            memIds: result.memIds.length,
            scanned: scan?.stats.scanned ?? new Set(pending.map((p) => p.doc.doc_id)).size,
            pending: pending.length,
            refine,
            vectors,
          },
        };
      }

      case 'docs': {
        // 只读：给写回面板列「可写回的候选文档」，不建库
        const store = new KbStore(deps.dataRoot);
        const onlyActive = body.includeDeleted !== true;
        const rows = [...store.loadCatalog().values()]
          .filter((d) => (onlyActive ? d.status === 'active' : true))
          .sort((a, b) => b.last_seen_at - a.last_seen_at)
          .slice(0, 300)
          .map((d) => ({
            doc_id: d.doc_id,
            source_id: d.source_id,
            title: d.title,
            path: d.path,
            status: d.status,
            content_hash: d.content_hash,
            size: d.size,
            last_seen_at: d.last_seen_at,
          }));
        return { ok: true, data: { docs: rows, total: rows.length } };
      }

      case 'notionStatus': {
        // 只读：不建库、不发网络；未装配加密器时如实回「不可授权」而不是假装 ready
        const authRef = typeof body.authRef === 'string' && body.authRef ? body.authRef : NOTION_DEFAULT_AUTH_REF;
        const envelope = loadEnvelope(deps.dataRoot, authRef);
        const now = deps.now?.() ?? Date.now();
        return {
          ok: true,
          data: {
            authRef,
            mcpUrl: NOTION_MCP_URL,
            cipherReady: !!deps.cipher,
            authorized: envelope !== null,
            state: tokenStatus(envelope, now),
            expiresAt: envelope?.expires_at ?? null,
            scopes: envelope?.scopes ?? [],
            token: redactedToken(envelope),
          },
        };
      }

      case 'notionAuthBegin': {
        writeGate(body.sessionId);
        if (!deps.cipher) {
          return {
            ok: false,
            code: 'cipher_unavailable',
            error: '系统密钥环不可用：无法安全保存授权令牌，请在有桌面会话的环境重试',
          };
        }
        const clientId = typeof body.clientId === 'string' ? body.clientId.trim() : '';
        const clientSecret = typeof body.clientSecret === 'string' ? body.clientSecret.trim() : '';
        if (!clientId || !clientSecret) {
          return { ok: false, code: 'missing_client', error: '需要 Notion 集成应用的 client_id 与 client_secret' };
        }
        const authRef = typeof body.authRef === 'string' && body.authRef ? body.authRef : NOTION_DEFAULT_AUTH_REF;
        const scopes = Array.isArray(body.scopes) ? body.scopes.filter((s): s is string => typeof s === 'string') : [];

        // 同一 authRef 重复发起：先关掉旧回环，避免两个 server 抢端口/抢回调
        closeNotionPending(authRef);
        const server = await startLoopbackServer({ path: '/oauth/notion/callback' });
        const begin = beginAuthorization({ clientId, redirectUri: server.redirectUri, scopes }, deps.now?.() ?? Date.now());
        notionPending.set(authRef, {
          authRef, state: begin.state, verifier: begin.verifier, redirectUri: server.redirectUri,
          expiresAt: begin.expiresAt, clientId, clientSecret, server, waiting: server.waitForCallback(),
        });
        if (deps.openExternal) await deps.openExternal(begin.authorizeUrl);
        return {
          ok: true,
          data: { authRef, authorizeUrl: begin.authorizeUrl, redirectUri: server.redirectUri, expiresAt: begin.expiresAt },
        };
      }

      case 'notionAuthComplete': {
        writeGate(body.sessionId);
        const authRef = typeof body.authRef === 'string' && body.authRef ? body.authRef : NOTION_DEFAULT_AUTH_REF;
        const pending = notionPending.get(authRef);
        if (!pending) {
          return { ok: false, code: 'no_pending_auth', error: '没有待完成的授权：请先点「开始授权」' };
        }
        if (!deps.cipher) {
          closeNotionPending(authRef);
          return { ok: false, code: 'cipher_unavailable', error: '系统密钥环不可用：拒绝以明文保存令牌' };
        }
        let query: Record<string, string> = {};
        if (typeof body.code === 'string' && body.code) {
          // 手动粘贴 code 的兜底路径（浏览器未回跳时用）
          query = { code: body.code, state: typeof body.state === 'string' ? body.state : pending.state };
        } else {
          query = await pending.waiting;
        }
        if (query.__timeout === '1') {
          closeNotionPending(authRef);
          return { ok: false, code: 'auth_timeout', error: '等待授权回调超时（10 分钟），请重新发起' };
        }
        const result = await completeAuthorization({
          dataRoot: deps.dataRoot,
          authRef,
          cfg: { clientId: pending.clientId, clientSecret: pending.clientSecret, redirectUri: pending.redirectUri },
          pending: { state: pending.state, verifier: pending.verifier, expiresAt: pending.expiresAt },
          query: { state: query.state ?? null, code: query.code ?? null, error: query.error ?? null },
          cipher: deps.cipher,
          fetchImpl: deps.fetchImpl,
          now: deps.now?.() ?? Date.now(),
        });
        closeNotionPending(authRef);
        return result.ok
          ? { ok: true, data: { authRef, authorized: true, scopes: result.envelope?.scopes ?? [], expiresAt: result.envelope?.expires_at ?? null } }
          : { ok: false, code: result.code, error: result.detail ?? '授权失败' };
      }

      case 'notionScan': {
        writeGate(body.sessionId);
        const authRef = typeof body.authRef === 'string' && body.authRef ? body.authRef : NOTION_DEFAULT_AUTH_REF;
        const envelope = loadEnvelope(deps.dataRoot, authRef);
        const now = deps.now?.() ?? Date.now();
        const state = tokenStatus(envelope, now);
        if (state === 'missing') return { ok: false, code: 'not_authorized', error: 'Notion 尚未授权' };
        if (state === 'expired') return { ok: false, code: 'auth_expired', error: '授权已过期，请重新授权' };
        if (state === 'no_scope') return { ok: false, code: 'no_scope', error: '授权范围不含只读权限，请重新授权' };
        if (!deps.cipher || !envelope) {
          return { ok: false, code: 'cipher_unavailable', error: '系统密钥环不可用：无法解密令牌' };
        }
        let plain: string;
        try {
          plain = deps.cipher.decrypt(envelope.ciphertext, envelope.cipher);
        } catch {
          return { ok: false, code: 'undecryptable', error: '令牌无法解密（密钥环变更），请重新授权' };
        }
        const client = createNotionMcpClient({
          url: NOTION_MCP_URL, token: () => plain, hasToken: true, fetchImpl: deps.fetchImpl,
        });
        if (!client) return { ok: false, code: 'not_authorized', error: 'Notion 尚未授权' };

        const store = new KbStore(deps.dataRoot);
        const sourceId = typeof body.sourceId === 'string' && body.sourceId ? body.sourceId : NOTION_DEFAULT_AUTH_REF;
        const source = ensureNotionSource(store, sourceId, authRef, now);
        const knownRev = new Map<string, string>();
        for (const doc of store.loadCatalog().values()) {
          if (doc.source_id === source.source_id) knownRev.set(doc.doc_id, doc.rev);
        }
        const collected = await collectNotionPages(client, { maxPages: typeof body.maxPages === 'number' ? body.maxPages : 200, knownRev });
        const outcome = scanNotionPages({
          dataRoot: deps.dataRoot, source, pages: collected.pages, dryRun: body.dryRun === true, now,
        });
        return {
          ok: true,
          data: {
            stats: collected.pages.length === 0 ? emptyNotionStats() : outcome.stats,
            fetched: collected.fetched,
            failed: collected.failed,
            note: collected.note,
            changed: outcome.changedIds.length,
            stale: outcome.staleDocIds.length,
            dryRun: body.dryRun === true,
          },
        };
      }

      // ------------------------------------------------------------ P6 写回（sync*）
      case 'syncStatus':
        // 只读：不写盘、不建库
        return await syncInvoke(op, body, { dataRoot: deps.dataRoot, storage: deps.storage, now: deps.now });

      case 'syncPlan':
      case 'syncConfirm':
      case 'syncApply':
      case 'syncUndo':
      case 'conflictResolve': {
        writeGate(body.sessionId);
        return await syncInvoke(op, body, { dataRoot: deps.dataRoot, storage: deps.storage, now: deps.now });
      }

      // ------------------------------------------------------------ P5 飞书
      case 'feishuStatus': {
        // 只读：不建库、不发网络；未装配加密器时如实回「不可授权」
        const authRef = typeof body.authRef === 'string' && body.authRef ? body.authRef : FEISHU_DEFAULT_AUTH_REF;
        const envelope = loadFeishuEnvelope(deps.dataRoot, authRef);
        const app = openAppSecret({ dataRoot: deps.dataRoot, ref: FEISHU_APP_REF, cipher: deps.cipher });
        return {
          ok: true,
          data: {
            authRef,
            cipherReady: !!deps.cipher,
            appSaved: app.ok,
            appId: app.ok ? app.appId : null,
            authorized: envelope !== null,
            state: feishuTokenStatus(envelope, now),
            expiresAt: envelope?.access_expires_at ?? null,
            refreshExpiresAt: envelope?.refresh_expires_at ?? null,
            scopes: envelope?.scopes ?? [],
            readonlyScopes: isFeishuReadonlyScopes(envelope?.scopes ?? []),
            fingerprint: feishuTokenFingerprint(envelope),
          },
        };
      }

      case 'feishuAuthBegin': {
        writeGate(body.sessionId);
        if (!deps.cipher) {
          return { ok: false, code: 'cipher_unavailable', error: '系统密钥环不可用：无法安全保存飞书令牌' };
        }
        const appId = typeof body.appId === 'string' ? body.appId.trim() : '';
        const appSecret = typeof body.appSecret === 'string' ? body.appSecret.trim() : '';
        if (!appId || !appSecret) {
          return { ok: false, code: 'missing_app', error: '需要飞书自建应用的 App ID 与 App Secret' };
        }
        const scopes = Array.isArray(body.scopes)
          ? body.scopes.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
          : [];
        const authRef = typeof body.authRef === 'string' && body.authRef ? body.authRef : FEISHU_DEFAULT_AUTH_REF;
        // app_secret 落密文：refresh 必须带它，否则重启后 token 一过期就只能重授权
        saveAppSecret({ dataRoot: deps.dataRoot, ref: FEISHU_APP_REF, appId, secret: appSecret, cipher: deps.cipher, now });
        closeFeishuPending(authRef);
        const server = await startFeishuLoopback({ path: '/oauth/feishu/callback' });
        const state = makeState();
        const authorizeUrl = buildFeishuAuthorizeUrl({ appId, redirectUri: server.redirectUri, state, scope: scopes });
        const expiresAt = now + FEISHU_OAUTH_TTL_MS;
        feishuPending.set(authRef, {
          state, redirectUri: server.redirectUri, expiresAt, appId, appSecret, server, waiting: server.waitForCallback(),
        });
        if (deps.openExternal) await deps.openExternal(authorizeUrl);
        return { ok: true, data: { authRef, authorizeUrl, redirectUri: server.redirectUri, expiresAt } };
      }

      case 'feishuAuthComplete': {
        writeGate(body.sessionId);
        const authRef = typeof body.authRef === 'string' && body.authRef ? body.authRef : FEISHU_DEFAULT_AUTH_REF;
        const pending = feishuPending.get(authRef);
        if (!pending) {
          return { ok: false, code: 'no_pending_auth', error: '没有待完成的授权：请先点「开始授权」' };
        }
        if (!deps.cipher) {
          closeFeishuPending(authRef);
          return { ok: false, code: 'cipher_unavailable', error: '系统密钥环不可用：拒绝以明文保存令牌' };
        }
        let query: Record<string, string> = {};
        if (typeof body.code === 'string' && body.code) {
          query = { code: body.code, state: typeof body.state === 'string' ? body.state : pending.state };
        } else {
          query = await pending.waiting;
        }
        if (query.__timeout === '1') {
          closeFeishuPending(authRef);
          return { ok: false, code: 'auth_timeout', error: '等待授权回调超时（10 分钟），请重新发起' };
        }
        const checked = verifyFeishuCallback({
          pending: { state: pending.state, expiresAt: pending.expiresAt },
          query: { state: query.state ?? null, code: query.code ?? null, error: query.error ?? null },
          now,
        });
        if (!checked.ok) {
          closeFeishuPending(authRef);
          const reasons: Record<string, string> = {
            expired: '授权已过期，请重新发起',
            state_mismatch: '回调 state 不匹配（可能不是本次授权），已拒绝',
            denied: '你在授权页拒绝了本次申请',
            no_code: '回调里没有授权码',
          };
          return { ok: false, code: checked.reason, error: reasons[checked.reason] ?? '授权校验失败' };
        }
        const exchanged = await exchangeFeishuCode({
          dataRoot: deps.dataRoot,
          authRef,
          appId: pending.appId,
          appSecret: pending.appSecret,
          code: checked.code,
          redirectUri: pending.redirectUri,
          cipher: deps.cipher,
          fetchImpl: deps.fetchImpl ?? fetch,
          now,
        });
        closeFeishuPending(authRef);
        return exchanged.ok
          ? {
              ok: true,
              data: {
                authRef,
                authorized: true,
                scopes: exchanged.envelope?.scopes ?? [],
                expiresAt: exchanged.envelope?.access_expires_at ?? null,
                readonlyScopes: isFeishuReadonlyScopes(exchanged.envelope?.scopes ?? []),
              },
            }
          : { ok: false, code: 'exchange_failed', error: exchanged.reason ?? '换 token 失败' };
      }

      case 'feishuScan': {
        writeGate(body.sessionId);
        if (!deps.cipher) {
          return { ok: false, code: 'cipher_unavailable', error: '系统密钥环不可用：无法解密飞书令牌' };
        }
        const authRef = typeof body.authRef === 'string' && body.authRef ? body.authRef : FEISHU_DEFAULT_AUTH_REF;
        const envelope = loadFeishuEnvelope(deps.dataRoot, authRef);
        let active = envelope;
        let accessToken: string | null = null;
        const decision = decideRefresh({ envelope, decryptable: true, now });
        if (decision.action === 'reauth') {
          const reasons: Record<string, string> = {
            no_token: '飞书尚未授权',
            refresh_expired: 'refresh_token 也已过期，请重新授权',
            no_scope: '授权范围不含只读权限，请重新授权',
            undecryptable: '令牌无法解密（密钥环变更），请重新授权',
          };
          return { ok: false, code: 'reauth_required', error: reasons[decision.reason] ?? '需要重新授权' };
        }
        try {
          accessToken = deps.cipher.decrypt(active!.access_ciphertext, active!.cipher);
          if (decision.action === 'refresh') {
            const app = openAppSecret({ dataRoot: deps.dataRoot, ref: FEISHU_APP_REF, cipher: deps.cipher });
            if (!app.ok) {
              return { ok: false, code: 'reauth_required', error: '缺少应用密钥，无法自动刷新：请重新发起授权' };
            }
            const refreshToken = deps.cipher.decrypt(envelope!.refresh_ciphertext, envelope!.cipher);
            const refreshed = await refreshFeishuToken({
              dataRoot: deps.dataRoot,
              authRef,
              appId: app.appId,
              appSecret: app.secret,
              refreshToken,
              cipher: deps.cipher,
              fetchImpl: deps.fetchImpl ?? fetch,
              now,
            });
            if (!refreshed.ok || !refreshed.envelope) {
              return { ok: false, code: 'reauth_required', error: refreshed.reason ?? '刷新令牌失败，请重新授权' };
            }
            active = refreshed.envelope;
            accessToken = deps.cipher.decrypt(active.access_ciphertext, active.cipher);
          }
        } catch {
          return { ok: false, code: 'undecryptable', error: '令牌无法解密（密钥环变更），请重新授权' };
        }
        if (!accessToken) return { ok: false, code: 'reauth_required', error: '没有可用的 access_token' };

        const http = createFeishuHttp({ fetchImpl: deps.fetchImpl ?? fetch });
        const spaceId = typeof body.spaceId === 'string' && body.spaceId ? body.spaceId : null;
        const collected = await collectFeishuSpace({
          http,
          token: accessToken,
          spaceId,
          maxDepth: typeof body.maxDepth === 'number' ? body.maxDepth : FEISHU_MAX_TREE_DEPTH,
          maxNodes: typeof body.maxNodes === 'number' ? body.maxNodes : 2000,
        });
        if (collected.code === 'auth_expired') {
          return { ok: false, code: 'reauth_required', error: '飞书拒绝了当前令牌（401），请重新授权' };
        }
        if (collected.code === 'permission_denied' && collected.nodes.length === 0) {
          return { ok: false, code: 'permission_denied', error: '飞书拒绝了访问（403）：请确认应用已开通 wiki 只读权限并被加入知识空间' };
        }

        const app = openAppSecret({ dataRoot: deps.dataRoot, ref: FEISHU_APP_REF, cipher: deps.cipher });
        const tenantKey = app.ok ? app.appId : 'unknown';
        const store = new KbStore(deps.dataRoot);
        const totals = emptyFeishuStats();
        const changedIds: string[] = [];
        const staleIds: string[] = [];
        const perSpace: Array<{ spaceId: string; nodes: number; changed: number }> = [];
        for (const space of collected.spaces) {
          const nodes = collected.nodes.filter((n) => n.space_id === space.space_id);
          if (nodes.length === 0) continue;
          const source = ensureCloudSource(store, {
            sourceId: feishuSourceId(tenantKey, space.space_id),
            kind: 'feishu',
            root: `feishu://${space.space_id}`,
            authRef,
            now,
          });
          const outcome = scanFeishuSpace({
            dataRoot: deps.dataRoot,
            source,
            nodes,
            dryRun: body.dryRun === true,
            now,
            maxDepth: typeof body.maxDepth === 'number' ? body.maxDepth : FEISHU_MAX_TREE_DEPTH,
            metaFor: (node) => ({
              docClass: 'note',
              projectId: `feishu:${node.space_id}`,
              sensitivity: 'team',
              categoryHint: null,
            }),
          });
          sumFeishuStats(totals, outcome.stats);
          changedIds.push(...outcome.changedIds);
          staleIds.push(...outcome.staleDocIds);
          perSpace.push({ spaceId: space.space_id, nodes: nodes.length, changed: outcome.changedIds.length });
        }
        return {
          ok: true,
          data: {
            spaces: collected.spaces.map((sp) => ({ space_id: sp.space_id, name: sp.name })),
            fetched: collected.stats,
            stats: totals,
            perSpace,
            changed: changedIds.length,
            stale: staleIds.length,
            note: collected.note,
            dryRun: body.dryRun === true,
            refreshed: decision.action === 'refresh',
          },
        };
      }

      // ------------------------------------------------------------ P7 IMA
      case 'imaStatus': {
        const envelope = loadImaEnvelope(deps.dataRoot);
        return {
          ok: true,
          data: {
            cipherReady: !!deps.cipher,
            hasCredential: envelope !== null,
            savedAt: envelope?.saved_at ?? null,
            fingerprint: imaCredentialFingerprint(envelope),
            capability: IMA_CAPABILITY,
            verifiedAt: IMA_VERIFIED_AT,
            baseUrl: IMA_OPENAPI_BASE,
          },
        };
      }

      case 'imaKeySave': {
        writeGate(body.sessionId);
        if (!deps.cipher) {
          return { ok: false, code: 'cipher_unavailable', error: '系统密钥环不可用：拒绝以明文保存 API Key' };
        }
        const clientId = typeof body.clientId === 'string' ? body.clientId.trim() : '';
        const apiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
        if (!clientId || !apiKey) {
          return { ok: false, code: 'missing_credential', error: '需要 Client ID 与 API Key（Key 只在生成时显示一次）' };
        }
        const envelope = saveImaCredential({ dataRoot: deps.dataRoot, clientId, apiKey, cipher: deps.cipher, now });
        return { ok: true, data: { savedAt: envelope.saved_at, fingerprint: imaCredentialFingerprint(envelope) } };
      }

      case 'imaScan': {
        writeGate(body.sessionId);
        const opened = openImaCredential({ dataRoot: deps.dataRoot, cipher: deps.cipher });
        if (!opened.ok) {
          const reasons: Record<string, string> = {
            missing: 'IMA 凭据未保存：先粘贴 Client ID 与 API Key',
            cipher_unavailable: '系统密钥环不可用：无法解密 IMA 凭据',
            undecryptable: 'IMA 凭据无法解密（密钥环变更），请重新粘贴',
          };
          return { ok: false, code: opened.reason, error: reasons[opened.reason] };
        }
        const callOpts = {
          credential: opened.credential,
          fetchImpl: deps.fetchImpl ?? fetch,
        };
        const folderId = typeof body.folderId === 'string' && body.folderId ? body.folderId : null;
        const listed = await collectNotes(callOpts, { folderId });
        if (!listed.ok) {
          const codes: Record<string, string> = {
            auth_failed: 'IMA 凭据无效（200002）：请重新生成 API Key',
            quota_exceeded: 'IMA 配额不足：暂停，避免继续消耗',
            rate_limited: 'IMA 限流：稍后再试',
            network_error: '连不上 IMA 接口（网络/DNS）',
          };
          return { ok: false, code: listed.code ?? 'ima_failed', error: codes[listed.code ?? ''] ?? '列笔记失败' };
        }
        let wiki: ImaWikiEntry[] = [];
        let wikiNote: string | null = null;
        if (typeof body.knowledgeBaseId === 'string' && body.knowledgeBaseId) {
          const meta = await collectKnowledgeMeta(callOpts, { knowledgeBaseId: body.knowledgeBaseId });
          if (meta.ok) wiki = meta.entries;
          else wikiNote = `知识库元数据读取失败（${meta.code ?? 'unknown'}）：正文按官方设计不可读，不冒充已接入`;
        }
        const store = new KbStore(deps.dataRoot);
        const source = ensureCloudSource(store, {
          sourceId: `ima:${opened.credential.client_id}`,
          kind: 'ima',
          root: IMA_OPENAPI_BASE,
          authRef: IMA_DEFAULT_AUTH_REF,
          now,
        });
        const outcome = scanImaNotes({
          dataRoot: deps.dataRoot,
          source,
          notes: listed.notes,
          wiki,
          dryRun: body.dryRun === true,
          now,
        });
        return {
          ok: true,
          data: {
            stats: outcome.stats,
            notes: listed.notes.length,
            pages: listed.pages,
            truncated: listed.truncated,
            noBody: outcome.noBodyIds.length,
            wikiMeta: wiki.length,
            wikiNote,
            changed: outcome.changedIds.length,
            stale: outcome.staleDocIds.length,
            dryRun: body.dryRun === true,
          },
        };
      }

      default:
        return { ok: false, code: 'unsupported_op', error: `不支持的操作: ${String(op)}` };
    }
  } catch (error) {
    // 错误文案不带栈、不带 vault 正文；只回人话原因。
    return { ok: false, code: 'internal_error', error: error instanceof Error ? error.message : String(error) };
  }
}

function sourceCreateError(reason: string): string {
  if (reason === 'root_missing') return '目录不存在';
  if (reason === 'not_a_directory') return '所选路径不是目录';
  if (reason === 'need_vault_confirm') return '目录没有 .obsidian/，需确认后仍按普通 Markdown 目录接入';
  return '建档失败';
}
