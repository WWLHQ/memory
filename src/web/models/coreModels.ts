// 大模型配置页（REQ-009 / P13）接真内核：
//  · auto 择优走内核 routeProxy（19.8 统一路由）；「模拟」是 dry-run —— 不写账本、不扣额度（Phase C3）。
//  · 保存 model_config 真落盘（localStorage）：向量维度参与内核构造，已入库记忆按新维度重嵌入。
//  · 反代理源的「已用次数 / 当日花费」由账本 llm_proxy 明细实算，不使用任何演示数字。
//  · manual 模式的 R7/C11 选择约束属端壳 UX（内核 routeProxy 无 manual 语义），仍在页面逻辑层。
import type { ModelInfo } from '../../core/memagent/types.ts';
import { routeProxy } from '../../core/memagent/llm.ts';
import type { StorageBackend } from '../../core/memagent/types.ts';
import { embedSync, JsVectorBackend } from '../../core/memagent/vector.ts';
import { getKernelStorage, getTenant, newRequestId, KERNEL_FORM, rebuildKernelFromModelConfig } from '../kernel.ts';
import { getHostLlmSnapshot, isLocalBase } from '../hostLlm.ts';
import { proxyAccountingFromSnapshot, proxyCapsFromSnapshot, saveProxyCapsToLedger } from '../../core/memagent/paramsSnapshot.ts';
import { normalizeProxyCap, proxyCostToday, proxyModelMeta, type ProxyCaps } from '../../shared/proxyAccounting.ts';
import { APPLIED_LLM_USAGES, ARCHIVED_LLM_USAGES, readModelConfig, sanitizeUsages, writeModelConfig } from './modelConfig.ts';
import { vectorInfo } from './logic.ts';
import type { LlmUsage, ModelConfigAuditEntry, ProxyAuditEntry, ProxyCallAuditEntry, ProxySource, UsageConfig, VectorModelKey } from './types.ts';

const DAY = 24 * 3600 * 1000;

interface Ctx {
  models: ModelInfo[];   // 内核路由输入（used 由账本当日 llm_proxy 明细实算）
  sources: ProxySource[]; // 反代理源（真实快照 + 账本实算 used）
  usedToday: number;     // 19.8 cost_cap 口径（账本当日 llm_proxy 花费求和）
  /** 批次48 A24：price_cap / cost_cap 取自参数快照（与内核真实路由同一份取值） */
  caps: ProxyCaps;
  storage: StorageBackend;
}

/** 当日账本中每个 model 的调用次数（llm_proxy 审计 detail.model） */
function usedByModel(audits: { ts: number; action: string; detail: Record<string, unknown> }[]): Record<string, number> {
  const since = Date.now() - DAY;
  const out: Record<string, number> = {};
  for (const a of audits) {
    if (a.action !== 'llm_proxy' || a.ts < since) continue;
    const model = typeof a.detail.model === 'string' ? a.detail.model : '';
    if (!model) continue;
    out[model] = (out[model] ?? 0) + 1;
  }
  return out;
}

async function getCtx(): Promise<Ctx> {
  const storage = getKernelStorage();
  // 批次81：模型用量统计走只读投影（llm_proxy 明细字段都在白名单）；记忆仍全量（要读参数快照/正文）
  const [audits, mems] = await Promise.all([
    storage.queryAuditLite ? storage.queryAuditLite({}) : storage.queryAudit({}),
    storage.listMemories({}),
  ]);
  const used = usedByModel(audits);
  // 反代理源单一真源：主进程网关快照（hostLlm），不再内置虚构目录（批次42 阶段3-B）。
  // 只保留真实引擎（enabled 且可用：本地，或云端已置 Key）；used 由账本当日 llm_proxy 明细实算。
  // 批次48 A16：云端单价/日配额取参数快照（用户填写、真实持久化）；未设置 → price/quota 为 null，
  // 页面如实显示「未设置」，且该源不进入内核路由（不拿 0.01 / 100000 之类占位数字冒充）。
  const acc = proxyAccountingFromSnapshot(mems);
  const snap = getHostLlmSnapshot();
  const engines = (snap?.engines ?? []).filter((e) => e.enabled && e.model && (!e.needsKey || e.keySet));
  const sources: ProxySource[] = engines.map((e) => {
    const local = isLocalBase(e.baseURL);
    const meta = proxyModelMeta(local, acc, used[e.model] ?? 0);
    if (meta) return { agent: e.name, model: e.model, tier: meta.tier, price: meta.price, quota: meta.quota, used: meta.used };
    return { agent: e.name, model: e.model, tier: 'cheap', price: null, quota: null, used: used[e.model] ?? 0 };
  });
  const models: ModelInfo[] = sources
    .filter((s) => s.price !== null && s.quota !== null)
    .map((s) => ({ model: s.model, tier: s.tier, price: s.price!, quota: s.quota!, used: s.used }));
  // 批次48 A24：当日花费与内核 usedToday 共用同一实算口径（滚动 24h、只算真实 llm_proxy）
  return { models, sources, usedToday: proxyCostToday(audits), caps: proxyCapsFromSnapshot(mems), storage };
}

/** 反代理源列表（真实快照 + 账本实算已用量） */
export async function coreLoadSources(): Promise<ProxySource[]> {
  const ctx = await getCtx();
  return ctx.sources;
}

/** 已入库向量条数（账本中带 embedding 的记忆数，真实统计） */
export async function coreVectorCount(): Promise<number> {
  const storage = getKernelStorage();
  const mems = await storage.listMemories({});
  return mems.filter((m) => Array.isArray(m.embedding) && m.embedding.length > 0).length;
}

export interface SimulateOutcome {
  source: ProxySource | null;  // 命中源（null = 回退本地）
  reason: string;
  cost: number;
  /** 恒为 true：模拟不写审计、不扣额度，仅预览路由结果（Phase C3 dry-run） */
  dryRun: true;
}

/**
 * auto 模拟调用（dry-run）：内核统一路由先免费 → 低价 ≤ price_cap → cost_cap → 回退本地。
 * 批次48 A24：不传封顶 → 直接读参数快照（与内核真实路由同一份取值）；未设置按「未设置」处理。
 * 显式传参仅供调用方做对比演练，页面正常路径不传。
 */
export async function coreSimulateAuto(
  priceCap?: number | null,
  costCap?: number | null,
): Promise<SimulateOutcome> {
  const ctx = await getCtx();
  const price = priceCap === undefined ? ctx.caps.price_cap : normalizeProxyCap(priceCap);
  const cost = costCap === undefined ? ctx.caps.cost_cap : normalizeProxyCap(costCap);
  const r = routeProxy(ctx.models, price, cost, ctx.usedToday);
  const source: ProxySource | null = r.model ? (ctx.sources.find((c) => c.model === r.model) ?? null) : null;
  return { source, reason: r.reason, cost: r.cost, dryRun: true };
}

/** 读取参数快照里的封顶（页面挂载时回填输入框；未设置 → null） */
export async function coreLoadProxyCaps(): Promise<ProxyCaps> {
  const mems = await getKernelStorage().listMemories({});
  return proxyCapsFromSnapshot(mems);
}

/**
 * 封顶落参数快照（批次48 A24）。
 * 值未变化 → 不写（避免输入框每次按键都刷一条 param_save）；变化才 delete + put 整条快照。
 */
export async function coreSaveProxyCaps(caps: ProxyCaps): Promise<{ changed: boolean; version: number | null }> {
  const storage = getKernelStorage();
  const prev = proxyCapsFromSnapshot(await storage.listMemories({}));
  const next = {
    price_cap: normalizeProxyCap(caps.price_cap),
    cost_cap: normalizeProxyCap(caps.cost_cap),
  };
  if (prev.price_cap === next.price_cap && prev.cost_cap === next.cost_cap) {
    return { changed: false, version: null };
  }
  const tenant = getTenant();
  const r = await saveProxyCapsToLedger(storage, next, {
    requestId: newRequestId('req'), form: KERNEL_FORM,
    enterpriseId: tenant.enterprise_id, teamId: tenant.team_id,
  });
  return { changed: true, version: r.version };
}

export interface SaveConfigOutcome {
  /** 与账本 param_save 事件同形的真实回执；不是代理调用，无 llm_proxy_source/cost/mode */
  entry: ModelConfigAuditEntry;
  /** 本次按新维度重嵌入的记忆条数（维度未变 → 0） */
  reembedded: number;
  /** 配置是否已持久化落盘（localStorage 不可用/配额满 → false，UI 不得谎报已保存） */
  persisted: boolean;
}

/**
 * 保存 model_config（Phase C3 真落盘）：
 * 写入 localStorage → 维度变化时重嵌入全部已入库记忆 → 重建全局内核 → 记一条 param_save 审计。
 */
export async function coreSaveConfig(
  vectorKey: VectorModelKey,
  vectorLabel: string,
  dims: number,
  usages: Record<LlmUsage, UsageConfig>,
): Promise<SaveConfigOutcome> {
  const ctx = await getCtx();
  const prev = readModelConfig();
  writeModelConfig({
    vectorKey,
    dims,
    usages: sanitizeUsages(usages), // R2：API Key 明文不落盘
    updatedAt: Date.now(),
  });
  const persistedCfg = readModelConfig();
  const persisted = persistedCfg?.vectorKey === vectorKey && persistedCfg?.dims === dims;

  let reembedded = 0;
  if (!prev || prev.dims !== dims) {
    const mems = await ctx.storage.listMemories({});
    for (const m of mems) {
      await ctx.storage.putMemory({ ...m, embedding: embedSync(m.content, dims) });
      reembedded += 1;
    }
  }
  rebuildKernelFromModelConfig();

  const at = Date.now();
  await ctx.storage.appendAudit({
    request_id: newRequestId('req'),
    action: 'param_save',
    form: KERNEL_FORM,
    ts: at,
    detail: {
      kind: 'model_config',
      vector: vectorLabel,
      vector_key: vectorKey,
      dims,
      reembedded,
      persisted,
      api_key_persisted: false,
      usage_applied: [...APPLIED_LLM_USAGES],
      usage_archived: [...ARCHIVED_LLM_USAGES],
      usage_note: 'write/judge 的温度与超时经 IPC 传入网关；本地/网络/端点/Key 仍未按用途路由。rerank/growth 无执行调用点。',
    },
  });
  // 保存配置不是代理调用：回执只带 param_save 里真实写下的字段，不编造 source/cost/mode。
  const entry: ModelConfigAuditEntry = {
    event: 'model_config',
    at,
    vector: vectorLabel,
    dims,
    reembedded,
    persisted,
    api_key_persisted: false,
  };
  return { entry, reembedded, persisted };
}

export interface VectorProbeResult {
  ok: boolean;
  message: string;
}

/**
 * 向量嵌入探测（Phase C3 诚实版；阶段4-F 重标注）：
 *  · 本地档：真实跑一次内置 JsVectorBackend 嵌入，校验维度与输出非全零；
 *    ok=true 仅代表「本地 hash 后端可用」，所选模型权重未加载，**不等于模型连通**。
 *  · 云端档：内核尚未接入云端嵌入通道 → 如实「未验证」，绝不谎报通过。
 */
export async function coreVectorProbe(vectorKey: VectorModelKey, apiKey: string): Promise<VectorProbeResult> {
  const info = vectorInfo(vectorKey);
  if (info.needsKey) {
    return {
      ok: false,
      message: apiKey.trim()
        ? `未验证：${info.label} 云端嵌入通道尚未接入内核（Key 仅内存，R2）；当前嵌入仍由本地 hash 起步实现执行`
        : `未验证：${info.label} 为云端模型且未填 API Key；当前嵌入仍由本地 hash 起步实现执行`,
    };
  }
  try {
    const backend = new JsVectorBackend(info.dims);
    const [vec] = await backend.embed(['本地嵌入探测 vector probe']);
    if (vec.length !== info.dims) {
      return { ok: false, message: `维度不符：期望 ${info.dims}，实际 ${vec.length}` };
    }
    if (!vec.some((v) => v !== 0)) {
      return { ok: false, message: '嵌入输出全零，向量后端不可用' };
    }
    return {
      ok: true,
      message: `本地嵌入通道可用（内核 JsVectorBackend · hash 起步实现 · ${info.dims} 维；${info.label} 权重尚未加载）`,
    };
  } catch (e) {
    return { ok: false, message: `向量后端报错：${e instanceof Error ? e.message : String(e)}` };
  }
}

/**
 * 审计回显 = 内核审计流按**真实事件类型**回放（最新在前，最多 20 条）。
 *  · llm_proxy / llm_fallback → ProxyCallAuditEntry；
 *  · param_save(kind=model_config) → ModelConfigAuditEntry，**不映射成 llm_proxy**，
 *    字段全部读账本 detail；历史记录缺字段记 null，不拿 0 / 空串 / agent:local 冒充。
 */
export async function coreAuditTail(): Promise<ProxyAuditEntry[]> {
  const storage = getKernelStorage();
  const records = await (storage.queryAuditLite ? storage.queryAuditLite({}) : storage.queryAudit({}));
  return records
    .filter((a) =>
      a.action === 'llm_proxy'
      || a.action === 'llm_fallback'
      || (a.action === 'param_save' && a.detail.kind === 'model_config'))
    .map((a): ProxyAuditEntry => {
      if (a.action === 'param_save') {
        const d = a.detail as {
          vector?: string; dims?: number; reembedded?: number;
          persisted?: boolean; api_key_persisted?: boolean;
        };
        return {
          event: 'model_config',
          at: a.ts,
          vector: d.vector ?? null,
          dims: d.dims ?? null,
          reembedded: d.reembedded ?? null,
          persisted: d.persisted ?? null,
          api_key_persisted: d.api_key_persisted ?? null,
        };
      }
      const d = a.detail as {
        llm_proxy_source?: string; source?: string; cost?: unknown; mode?: ProxyCallAuditEntry['mode'];
      };
      return {
        event: 'llm_proxy',
        llm_proxy_source: d.llm_proxy_source ?? d.source ?? 'agent:local',
        // 批次48 A24：cost 缺失/为 null 如实回显 null（历史记录不再拿 0 冒充已计费）
        cost: typeof d.cost === 'number' && Number.isFinite(d.cost) ? d.cost : null,
        mode: d.mode ?? 'local',
        at: a.ts,
      };
    })
    .sort((a, b) => b.at - a.at)
    .slice(0, 20);
}
