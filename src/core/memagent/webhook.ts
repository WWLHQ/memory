// Webhook 接收端（§19.3 主通道 / §5.4 SHA-256 幂等保真）
// Agent 经 HTTP POST /ingest 推送会话事件 → L0 加密 → L1–L6 阶梯精炼 → 入记忆库
//
// 设计要点：
//   · 幂等：SHA-256(content + session_id) → hash_index；重复事件自动去重（§5.4）
//   · 双通道：本端为主通道（Webhook）；MCP 为补偿通道（§19.3 5min 对账 + 每日全量补齐）
//   · 审计：每次 ingest 写 'write' 审计 + ingest 来源标记（webhook / mcp）
//
// 端点：
//   POST /ingest          推送会话事件
//   GET  /ingest/status   查询最近 N 条 ingest 状态（5min 对账窗口）
//   GET  /ingest/hash    查询某 hash 是否已收录（幂等查询）
import { createHash } from 'node:crypto';
import type { StorageBackend, Category } from './types.ts';
import { CATEGORIES, isCategory } from './types.ts';
import { DEFAULT_MCP_ACCOUNT, projectInScope, type ScopeAccount } from './mcpAuth.ts';

export interface IngestEvent {
  /** 会话原始内容（Agent 会话片段/完整会话） */
  content: string;
  /** 项目 ID（R2 必填） */
  project_id: string;
  /** 会话 ID（幂等键的一部分，§5.4） */
  session_id?: string;
  /** 来源 Agent（webhook / mcp / claude-code / codex …） */
  source_agent?: string;
  /** 记忆类别，缺省 pitfall */
  category?: Category;
  /** 事件时间戳（ISO8601；缺省取服务器当前时间） */
  ts?: string;
}

export interface IngestResult {
  ok: boolean;
  /** 去重状态：new = 新建；grafted = 已入库但分支嫁接到既有记忆（§6.2）；duplicate = 幂等命中未重写 */
  dedup: 'new' | 'grafted' | 'duplicate' | 'error';
  /** 命中的 hash（SHA-256） */
  hash?: string;
  /** 新建记忆的 mem_id */
  mem_id?: string;
  /** L2 摘要预览（仅真实 LLM 精炼时有值；未精炼为 undefined） */
  l2_preview?: string;
  /** 精炼来源：stub = 未接入 LLM（仅 L1） */
  refined_by?: 'stub' | 'llm' | 'llm_partial';
  error?: string;
  ts: string;
}

/** P2-9：幂等索引的持久化端口（桌面端 = userData/webhook-hash-index.json，原子写）。 */
export interface HashIndexSnapshotStore {
  read(): string | null;
  write(raw: string): void;
}

/** 幂等索引（内存 + 可选持久化；容量封顶，防任意唯一内容撑爆内存/文件） */
export class HashIndex {
  // P2-9 隐私边界：快照只允许这些字段落盘。l2_preview 是摘要正文，
  // 属于 L0/L1 的加密与脱敏范围，绝不能因为「重启后幂等」多留一份明文。
  private static snapshotView(r: IngestResult): IngestResult {
    const out: IngestResult = { ok: r.ok, dedup: r.dedup, ts: typeof r.ts === 'string' ? r.ts : '' };
    if (typeof r.hash === 'string') out.hash = r.hash;
    if (typeof r.mem_id === 'string') out.mem_id = r.mem_id;
    if (r.refined_by === 'stub' || r.refined_by === 'llm' || r.refined_by === 'llm_partial') out.refined_by = r.refined_by;
    if (typeof r.error === 'string') out.error = r.error;
    return out;
  }
  private hashes = new Map<string, IngestResult>();
  private recent: IngestResult[] = [];
  private readonly maxEntries: number;
  private readonly snapshot?: HashIndexSnapshotStore;
  private persistError: string | null = null;

  constructor(opts: { maxEntries?: number; snapshot?: HashIndexSnapshotStore } = {}) {
    this.maxEntries = Math.max(1, Math.floor(opts.maxEntries ?? 2000));
    this.snapshot = opts.snapshot;
    this.restore();
  }

  /** 从快照恢复；损坏时不抛（索引可重建，但保留错误供健康检查）。 */
  private restore(): void {
    if (!this.snapshot) return;
    try {
      const raw = this.snapshot.read();
      if (!raw) return;
      const parsed = JSON.parse(raw) as { v?: unknown; items?: unknown };
      const items = Array.isArray(parsed.items) ? parsed.items : [];
      let containedPreview = false;
      for (const rawItem of items) {
        const r = rawItem as Partial<IngestResult>;
        if (!r || typeof r.hash !== 'string' || !/^[0-9a-f]{64}$/i.test(r.hash)) continue;
        if (r.ok !== true || (r.dedup !== 'new' && r.dedup !== 'grafted' && r.dedup !== 'duplicate')) continue;
        if (Object.prototype.hasOwnProperty.call(r, 'l2_preview')) containedPreview = true;
        // 旧快照可能已写入 l2_preview：读取时剥离，并立即重写磁盘，避免明文长期滞留。
        this.hashes.set(r.hash.toLowerCase(), HashIndex.snapshotView(r as IngestResult));
      }
      this.trim();
      if (containedPreview) this.persist();
    } catch (e) {
      this.persistError = `读取幂等索引失败：${String((e as Error)?.message ?? e)}`;
    }
  }

  private trim(): void {
    while (this.hashes.size > this.maxEntries) {
      const oldest = this.hashes.keys().next().value;
      if (oldest === undefined) break;
      this.hashes.delete(oldest);
    }
  }

  private persist(): void {
    if (!this.snapshot) return;
    try {
      this.snapshot.write(JSON.stringify({ v: 1, items: [...this.hashes.values()].map((r) => HashIndex.snapshotView(r)) }));
      this.persistError = null;
    } catch (e) {
      // 落盘失败不回滚本次去重（否则同内容会重复写入），但必须可查。
      this.persistError = `写入幂等索引失败：${String((e as Error)?.message ?? e)}`;
      console.warn('[webhook] 幂等索引持久化失败（本次仍生效）', this.persistError);
    }
  }

  /** 最近一次持久化/恢复错误（健康检查用；无错误为 null） */
  lastError(): string | null {
    return this.persistError;
  }

  /** SHA-256(content + session_id) */
  static makeHash(content: string, session_id?: string): string {
    const payload = `${content}|${session_id ?? ''}`;
    return createHash('sha256').update(payload, 'utf8').digest('hex');
  }

  /** 检查 hash 是否已收录 */
  has(hash: string): boolean {
    return this.hashes.has(hash);
  }

  /** 记录一次 ingest 结果：只有成功结果进入幂等索引（失败必须可重试，不得被缓存吞掉） */
  record(hash: string, result: IngestResult): void {
    if (result.ok && result.dedup !== 'error') {
      this.hashes.delete(hash);
      this.hashes.set(hash, result);
      this.trim();
      this.persist();
    }
    this.recent.push(result);
    // 保留最近 200 条（5min 对账窗口，§5.1）
    if (this.recent.length > 200) this.recent.shift();
  }

  /** 最近 N 条（对账用） */
  recentN(n: number): IngestResult[] {
    return this.recent.slice(-n);
  }

  /** 某 hash 的结果（幂等查询） */
  get(hash: string): IngestResult | undefined {
    return this.hashes.get(hash);
  }

  /** 测试/销毁：清空内存索引并落一份空快照（不删文件，保留可审计的路径） */
  reset(): void {
    this.hashes.clear();
    this.recent.length = 0;
    this.persist();
  }
}

export interface WebhookOptions {
  storage: StorageBackend;
  /** 阶梯精炼（注入 coreWrite 的 L0→L6 管道）；缺省不精炼（降级） */
  refinePipeline?: (input: {
    content: string;
    category: Category;
    project_id: string;
    source_agent?: string;
  }) => Promise<IngestResult>;
  /** hash 索引（缺省新建） */
  hashIndex?: HashIndex;
  /** P2-10：推送写入的项目作用域账户；缺省 = 本机属主引导账户（admin），三池规则照常生效。 */
  account?: ScopeAccount;
}

export interface WebhookServer {
  /** 处理一条 ingest 事件（主通道入口） */
  ingest(event: IngestEvent): Promise<IngestResult>;
  /** 查询最近 N 条（5min 对账） */
  recentStatus(n?: number): IngestResult[];
  /** 幂等查询：某 hash 是否已收录 */
  lookupByHash(hash: string): IngestResult | undefined;
  /** 销毁 hash 索引（测试用） */
  close(): void;
}

export function createWebhook(opts: WebhookOptions): WebhookServer {
  const hashIndex = opts.hashIndex ?? new HashIndex();
  const scopeAccount = opts.account ?? DEFAULT_MCP_ACCOUNT;
  const now = () => new Date().toISOString();

  return {
    async ingest(event: IngestEvent): Promise<IngestResult> {
      // BUG-10：event.ts 来自外部 JSON，未校验时 Date.parse('abc')=NaN → 审计 ts:null → 脏行。
      // 非法时间回落服务器时间，不把 NaN 带进审计账本。
      const parsedTs = event.ts ? Date.parse(event.ts) : NaN;
      const ts = Number.isFinite(parsedTs) && event.ts ? event.ts : now();
      const hash = HashIndex.makeHash(event.content, event.session_id);

      // P2-10：写入同样走三池作用域校验（shared 恒可见 / archive 仅 admin / P-<user> 仅 owner / general 按 scope）。
      if (typeof event.project_id !== 'string' || !event.project_id.trim() || event.project_id.length > 128) {
        const r: IngestResult = { ok: false, dedup: 'error', hash, error: 'project_id 非法（须为非空字符串且 ≤128 字符）', ts };
        hashIndex.record(hash, r);
        return r;
      }
      if (!projectInScope(scopeAccount, event.project_id)) {
        const r: IngestResult = { ok: false, dedup: 'error', hash, error: `无权写入项目 ${event.project_id}（令牌 scope/三池门禁拒绝）`, ts };
        hashIndex.record(hash, r);
        return r;
      }

      // 边界校验：外部 JSON 的 category 不可信（coreWrite 前先拒绝，且不占用幂等键）
      if (event.category !== undefined && !isCategory(event.category)) {
        const r: IngestResult = {
          ok: false, dedup: 'error', hash,
          error: `非法 category：${String(event.category)}（允许：${CATEGORIES.join('/')}）`,
          ts,
        };
        hashIndex.record(hash, r); // record 只进 recent，不写幂等索引 → 修正后可重试
        return r;
      }

      // §5.4 幂等：SHA-256 已收录 → 直接返回 duplicate（绝不重写）
      if (hashIndex.has(hash)) {
        const prev = hashIndex.get(hash)!;
        return { ok: true, dedup: 'duplicate', hash, mem_id: prev.mem_id, ts };
      }

      if (!opts.refinePipeline) {
        // 批次27 P2-3：未注入精炼管道 → 诚实拒绝（ok:false）。旧实现返回 ok:true/dedup:'new'
        // 却什么都没写，还把 hash 记进幂等索引 → 同内容永久 duplicate。失败必须可重试。
        const r: IngestResult = {
          ok: false, dedup: 'error', hash,
          error: 'refinePipeline 未注入：拒绝明文落库（未写入任何数据）；注入精炼管道后重试',
          ts,
        };
        hashIndex.record(hash, r); // record 只进 recent，不写幂等索引 → 修正后可重试
        return r;
      }

      try {
        const result = await opts.refinePipeline({
          content: event.content,
          category: event.category ?? 'pitfall',
          project_id: event.project_id,
          source_agent: event.source_agent,
        });

        const merged: IngestResult = { ...result, hash, ts };
        hashIndex.record(hash, merged);

        // 审计：webhook 来源标记（§4.3 全链路可追溯）
        await opts.storage.appendAudit({
          request_id: `req_wh_${hash.slice(0, 12)}`,
          action: 'write',
          ts: Date.parse(ts),
          project_id: event.project_id,
          detail: {
            source: 'webhook',
            session_id: event.session_id,
            source_agent: event.source_agent,
            dedup: merged.dedup,
            mem_id: merged.mem_id,
          },
        });

        return merged;
      } catch (e) {
        const r: IngestResult = {
          ok: false, dedup: 'error', hash,
          error: String((e as Error)?.message ?? e),
          ts,
        };
        hashIndex.record(hash, r);
        return r;
      }
    },

    recentStatus(n = 20): IngestResult[] {
      return hashIndex.recentN(n);
    },

    lookupByHash(hash: string): IngestResult | undefined {
      return hashIndex.get(hash);
    },

    close(): void {
      hashIndex.reset();
    },
  };
}
