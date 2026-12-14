// REQ-005 首页（真实可算）：
//  · coreTraceLookup：.rid 点击溯源，真查 home server mirror 账本（/api/mirror/audit）；查询失败由 mirrorClient 记录并可见，不冒充「查无」。
//  · getHomeFeed：优先取主进程整页聚合（storage.queryHomeDigest，2026-12-12）——
//    四卡 / 异常 / 活跃记忆 / 待办 / 图谱 / 层级刻度 / 效果四卡 / 最近召回与最近入库全部在主进程算好，
//    渲染层只合并 mirror 兜底并组装同步态，不再为首页搬运 9,209 行记忆 + 88k 行审计。
//    后端没有该能力时（纯浏览器 HTTP / 老测试替身）回退到「读账本 + 同一份内核纯函数」的旧路径，口径不变。
//  设计不变量：首页任何数字都来自真实账本或可明确溯源；无示例/写死假文案（取代原 SEED 硬编码）。
import { mirrorFetch } from '../mirrorClient.ts';
import { kernelErrorText } from '../shared/kernelLoad.tsx';
import type { StorageBackend } from '../../core/memagent/types.ts';
import type { RawHomeFeed } from '../../home/dashboard.ts';
import type { AnomalyItem, SyncState } from '../../types/home.ts';
import type { Gain } from '../../types/agentOnboard.ts';
import { emptyOnboardGains } from '../../core/memagent/onboardGains.ts';
import { emptyLayerGraph, type LayerGraph } from '../../core/memagent/layerGraph.ts';
import {
  buildHomeDigest, finalizeAnomalies, HOME_AUDIT_DETAIL_WINDOW_MS,
  type HomeDigest, type HomeFacts, type HomeRecallRow, type HomeRecentMemory, type HomeStrataCount,
} from '../../core/memagent/homeDigest.ts';

/** 批次81：首页明细窗口（全量口径由主进程 digest 给，明细只看最近 24 小时） */
export const AUDIT_DETAIL_WINDOW_MS = HOME_AUDIT_DETAIL_WINDOW_MS;

export interface TraceHit {
  source: string;
  action: string;
  request_id: string;
  seq?: number;
}

/** 按 request_id 在 home 账本中溯源（后端不可达/未收录 → 空数组，不编造记录；查询失败由 mirrorClient 记录并可见） */
export async function coreTraceLookup(requestId: string, limit = 200): Promise<TraceHit[]> {
  const { items } = await mirrorFetch(undefined, limit);
  return items
    .map((raw) => raw as { source?: unknown; action?: unknown; request_id?: unknown; seq?: unknown })
    .filter((i) => i.request_id === requestId)
    .map((i) => ({
      source: String(i.source ?? 'unknown'),
      action: String(i.action ?? 'unknown'),
      request_id: String(i.request_id),
      seq: typeof i.seq === 'number' ? i.seq : undefined,
    }));
}

// ---------- 真实聚合（内核账本） ----------

/** mirror 账本单条（home server /api/mirror/audit 回填形状） */
export interface MirrorItem {
  seq?: number;
  source?: string;
  action?: string;
  request_id?: string;
  payload?: unknown;
  ts?: number;
}

export interface GetHomeFeedOpts {
  /** home server 镜像回填条目（真实账本兜底源；无内核 storage 时也能展示真实溯源） */
  mirrorItems?: MirrorItem[];
  /** 近 N 毫秒窗口（召回 Top3 计频窗），默认 1h */
  sinceMs?: number;
}

function asRecord(detail: unknown): Record<string, unknown> {
  return (detail && typeof detail === 'object' ? detail : {}) as Record<string, unknown>;
}

/** 等待主进程聚合结果；内核不可达时把真实原因放进 storageError，绝不冒充空账本 */
export interface HomeFeedResult {
  raw: RawHomeFeed;
  sync: SyncState;
  graph: LayerGraph;
  effectGains: Gain[];
  /** 内核账本读取失败时的真实原因；null = 已读到（可能为空账本） */
  storageError: string | null;
  /** 真实数值快照；storage 读不到时为 null（不拿 0 冒充成功读数） */
  facts: HomeFacts | null;
  /** L0–L6 真实计数；storage 读不到时为 null，调用方必须显示错误而非 0 */
  strata: HomeStrataCount[] | null;
  /** 近 1 小时最近 8 条真实召回；storage 读不到时为空数组 */
  recentRecalls: HomeRecallRow[];
  /** 最近入库的真实记忆（最多 3 条；读不到/无内容时为空） */
  recentMemories: HomeRecentMemory[];
}

/** 异常速览（真实）：从 home server 镜像条目派生（兜底源） */
function deriveMirrorAnomalies(items: MirrorItem[]): AnomalyItem[] {
  const out: AnomalyItem[] = [];
  for (const it of items) {
    if (!it.request_id) continue;
    const p = asRecord(it.payload);
    if (it.action === 'recall' && p.evidence_thin === true) {
      out.push({ level: 'warn', title: '召回证据稀薄', detail: `query=${String(p.query ?? '?')}`, request_id: it.request_id });
    } else if (it.action === 'llm_fallback') {
      out.push({
        level: 'error',
        title: 'LLM 反代理降级',
        detail: `${String(p.source ?? it.source ?? '?')} · ${String(p.reason ?? '?')}`,
        request_id: it.request_id,
      });
    }
  }
  return out;
}

/** 后端没有 queryHomeDigest 时（纯浏览器 HTTP / 老测试替身）：读账本后走同一份内核纯函数，口径不变 */
async function loadHomeDigestInRenderer(storage: StorageBackend, now: number, sinceMs: number): Promise<HomeDigest> {
  const [memories, audits] = await Promise.all([
    storage.listMemoriesLean ? storage.listMemoriesLean({}) : storage.listMemories({}),
    storage.queryAudit({}),
  ]);
  return buildHomeDigest({ memories, audits, now, sinceMs, topN: 3 });
}

/**
 * 聚合首页真实 feed（内核账本，无示例/假数据）。
 *  · gains：累计记忆 / 累计动作 / 近 1h 调用 / 冲突标记
 *  · anomalies：内核审计派生 ∪ mirror 镜像派生（真实）
 *  · activeMemories：recall 审计 mem_id 计频 Top3（真实）
 *  · todos：冲突记忆（真实）
 *  · graph：L1–L6 关系图谱（真实层内容/合并/冲突推导，冷记忆 G3 遮罩）
 *  · effectGains：效果证据五卡（Token 节省/记忆命中总量/按项目共享/跨 Agent 复用/模型成本，内核账本真实聚合）
 *  · sync：顶栏同步态真实计算（lastReconcileAt = 最近一条真实同步审计 ts；同步引擎已实现但未接入内核 API → wired=false）
 * storage 不可达时（如纯浏览器无内核）安全降级为空，并把真实原因放进 storageError 由 UI 明示
 * （批次25 P0-7：绝不把「内核读不到」渲染成「账本为空」）。
 */
export async function getHomeFeed(storage: StorageBackend, opts: GetHomeFeedOpts = {}): Promise<HomeFeedResult> {
  const sinceMs = opts.sinceMs ?? 3_600_000;
  const now = Date.now();
  let anomalies: AnomalyItem[] = [];
  let digest: HomeDigest | null = null;
  let storageOk = false;
  let storageError: string | null = null;

  try {
    // 2026-12-12：首页数据装载迁到主进程聚合——一次全量读在主力进程内完成，
    // 渲染层只收数字 + 最多 120 个图谱节点；旧组合读口保留为回退（语义逐字不变）。
    digest = storage.queryHomeDigest
      ? await storage.queryHomeDigest({ sinceMs, now, topN: 3 })
      : await loadHomeDigestInRenderer(storage, now, sinceMs);
    storageOk = true;
    anomalies = digest.raw.anomalies;
  } catch (e) {
    /* storage 不可达 → 仅用 mirror 兜底（浏览器无内核）；原因上抛给 UI 明示，绝不冒充空账本 */
    storageError = kernelErrorText(e);
  }

  if (opts.mirrorItems?.length) {
    anomalies = anomalies.concat(deriveMirrorAnomalies(opts.mirrorItems));
  }
  // error 置顶、去重取近 8 条（内核摘要已按同一规则去过重，这里只负责合并 mirror 后重新收口）
  const sorted = finalizeAnomalies(anomalies, 8);

  // 顶栏同步态（真实）：内核 API 尚未装配同步中枢，绝不把任意审计冒充对账时间。
  // 同步引擎（SyncHub / PgSyncHub + syncUp / syncDown）已实现并有集成测试，但未接入 agent.sync 与桌面主进程，
  // agent.sync 因此抛 E_NOT_IMPLEMENTED，故 wired=false 固定诚实标注「同步未实现」。
  // 阶段5-E / B11：lastReconcileAt 只记录账本里真实出现过的同步类审计时间，供 wired=true 时展示；
  // wired=false 时 TopBar 完全不读取它，绝不把本地/历史审计时间渲染成「已同步」。
  // SyncHub 的集成测试与进程内中枢不构成云端同步已接通的证据，不拿来翻 wired。
  // 最近一条真实同步类审计的 ts 与待回传条数由主进程摘要给（窗口外的历史同步也不会被漏掉）。
  const lastReconcileAt = storageOk ? (digest?.lastReconcileAt ?? 0) : 0;
  const pendingSync = digest?.pendingSync ?? 0;
  const sync: SyncState = {
    form: 'desktop',
    role: storageOk ? 'primary' : 'offline',
    lastReconcileAt,
    pendingSync,
    wired: false,
  };

  return {
    raw: {
      gains: digest?.raw.gains ?? [],
      anomalies: sorted,
      activeMemories: digest?.raw.activeMemories ?? [],
      todos: digest?.raw.todos ?? [],
    },
    sync,
    graph: digest?.graph ?? emptyLayerGraph(),
    effectGains: digest?.effectGains ?? emptyOnboardGains(),
    storageError,
    facts: storageOk && digest ? digest.facts : null,
    strata: storageOk && digest ? digest.strata : null,
    recentRecalls: digest?.recentRecalls ?? [],
    recentMemories: digest?.recentMemories ?? [],
  };
}

/** 未加载/内核不可达时的同步态占位（offline · 从未对账 · 同步中枢未接入内核 API） */
export function emptySync(): SyncState {
  return { form: 'desktop', role: 'offline', lastReconcileAt: 0, pendingSync: 0, wired: false };
}

/** 拉取 home server 镜像账本（真实兜底源；失败返回空） */
export async function fetchMirrorItems(limit = 200): Promise<MirrorItem[]> {
  const { items } = await mirrorFetch(undefined, limit);
  return items as MirrorItem[];
}
