// 全局参数页（REQ-006 / P5）接真内核：参数快照存内核 preference 记忆（params:v1: JSON，
// pinned 防 gc），保存真写 storage 账本 + param_save 审计，加载 getPrefs 口径回填。
import type { MemAgent, Memory } from '../../core/memagent/types.ts';
import type { StorageBackend } from '../../core/memagent/types.ts';
import { getKernel, getKernelStorage, getTenant, newRequestId } from '../kernel.ts';
import { PARAMS_PREF_PREFIX as PREF_PREFIX, parseParamsSnapshot } from '../../core/memagent/paramsSnapshot.ts';
import { normalizeUnitPrice } from '../../core/memagent/recallInsight.ts';
import { normalizeAccountingPrice, normalizeAccountingQuota, normalizeProxyCap } from '../../shared/proxyAccounting.ts';
import { setHostProxyAccounting } from '../hostLlm.ts';
import { normalizeWebhookUrl } from '../../core/memagent/paramsSnapshot.ts';
import { resolveReflectFlags } from '../../core/memagent/reflectionFlags.ts';
import type { DevParams, KbPolicyRow, NormalConfig, ReflectConfig } from './types.ts';

interface ParamsCtx {
  ma: MemAgent;
  storage: StorageBackend;
}

/**
 * S1：reflect 开关归一。真源是服务端 resolveReflectFlags（缺省 / 非法值回默认都只有一套），
 * 页面只做驼峰↔下划线映射，避免两处默认值漂移。
 */
export function normalizeReflectConfig(raw: unknown): ReflectConfig {
  const flags = resolveReflectFlags({ reflect: raw } as Record<string, unknown>);
  return {
    persist_runs: flags.persistRuns,
    stale_sweep: flags.staleSweep,
    derived_in_reflect: flags.derivedInReflect,
    include_derived: flags.includeDerived,
    ring: flags.ring,
    ring_prev: flags.ringPrev,
    shadow_sample: flags.shadowSample,
    // S5：风格 / 指令 / 通知（真源仍是 resolveReflectFlags 与参数快照）
    answer_style: flags.answerStyle,
    directives: flags.directives,
    webhook_url: typeof (raw as { webhook_url?: unknown } | null | undefined)?.webhook_url === 'string'
      ? String((raw as { webhook_url?: string }).webhook_url).trim()
      : '',
  };
}

function getCtx(): ParamsCtx {
  return { ma: getKernel(), storage: getKernelStorage() };
}

function packContent(payload: { cfg: NormalConfig; kbs: KbPolicyRow[]; dev: DevParams }): string {
  return PREF_PREFIX + JSON.stringify(payload);
}

function tryParsePayload(content: string): { cfg: NormalConfig; kbs: KbPolicyRow[]; dev: DevParams } | null {
  return parseParamsSnapshot(content) as { cfg: NormalConfig; kbs: KbPolicyRow[]; dev: DevParams } | null;
}

async function findParamsMemory(storage: StorageBackend): Promise<Memory | null> {
  const mems = await storage.listMemories({});
  return mems.find((m) => m.category === 'preference' && m.user_id === 'system' && m.content.startsWith(PREF_PREFIX)) ?? null;
}

/** 加载：内核 preference 记忆回填；无已保存快照 → null（页面用默认值） */
export async function coreLoadParams(): Promise<{
  cfg: NormalConfig; kbs: KbPolicyRow[]; dev: DevParams;
  /** 快照真实保存时间（账本 updated_at） */
  savedAt: number;
  /** 快照真实版本号（账本 version，每次保存 +1） */
  version: number;
} | null> {
  const { storage } = await getCtx();
  const m = await findParamsMemory(storage);
  const saved = m ? tryParsePayload(m.content) : null;
  if (!saved) return null;
  // 旧快照没有 cost_cny_per_mtok / proxy_* 字段：归一为 null（未设置），避免页面拿到 undefined
  const cfg = {
    ...saved.cfg,
    cost_cny_per_mtok: normalizeUnitPrice(saved.cfg?.cost_cny_per_mtok),
    proxy_price_cny_per_kcall: normalizeAccountingPrice(saved.cfg?.proxy_price_cny_per_kcall),
    proxy_daily_quota: normalizeAccountingQuota(saved.cfg?.proxy_daily_quota),
    // T6：旧快照缺 hybrid 字段时的兼容口径（与主进程 refreshHybridFlags 逐字一致：缺省开 / MMR 缺省关）
    hybrid_enabled: saved.cfg?.hybrid_enabled !== false,
    hybrid_mmr: saved.cfg?.hybrid_mmr === true,
    // S5：旧快照缺字段的兼容口径（与内核 timeIndexEnabled / graphExpandEnabled 逐字一致）
    time_index: saved.cfg?.time_index !== false,
    graph_expand: saved.cfg?.graph_expand === true,
    // S1：旧快照没有 reflect 对象 → 用服务端同一份 resolveReflectFlags 归一（不在这里另写默认表）
    reflect: normalizeReflectConfig(saved.cfg?.reflect),
  };
  setHostProxyAccounting({ price_cny_per_kcall: cfg.proxy_price_cny_per_kcall, daily_quota: cfg.proxy_daily_quota });
  return {
    ...saved,
    cfg,
    savedAt: m?.updated_at ?? m?.created_at ?? 0,
    version: m?.version ?? 0,
  };
}

/** 保存：快照写内核（旧快照 delete + 新快照 put，pinned 豁免 gc）+ param_save 审计落账本 */
export async function coreSaveParams(
  cfg: NormalConfig, kbs: KbPolicyRow[], dev: DevParams, requestId: string,
): Promise<{ request_id: string; mem_id: string; version: number; savedAt: number }> {
  const { storage } = await getCtx();
  const tenant = getTenant();
  const old = await findParamsMemory(storage);
  // 批次48 A24：参数页保存不得清掉模型页写入的封顶（整条 delete + put，需显式带回旧快照里的两个字段）
  const prevCfg = old ? parseParamsSnapshot(old.content)?.cfg : undefined;
  // S4-5：ring 变更把上一档写进 ring_prev（页面「一键回退」的目标），并在审计里单列 from/to；
  // 未变更时保留页面带回的 ring_prev，不擅自清空。
  const prevRing = resolveReflectFlags({ reflect: prevCfg?.reflect }).ring;
  const ringChanged = cfg.reflect.ring !== prevRing;
  const cfgWithCaps = {
    ...cfg,
    ...(ringChanged ? { reflect: { ...cfg.reflect, ring_prev: prevRing } } : {}),
    proxy_price_cap: normalizeProxyCap(prevCfg?.proxy_price_cap),
    proxy_cost_cap: normalizeProxyCap(prevCfg?.proxy_cost_cap),
  } as NormalConfig;
  // S5-H15：通知地址显式校验（留空 = 只留本机 outbox）；非法值拒绝保存，不静默丢弃用户输入。
  const webhookUrl = typeof cfg.reflect?.webhook_url === 'string' ? cfg.reflect.webhook_url.trim() : '';
  if (webhookUrl && !normalizeWebhookUrl(webhookUrl)) {
    throw new Error('完成通知地址必须为 http(s) URL（留空 = 不投递，只在本机留通知记录）');
  }
  cfgWithCaps.reflect = { ...cfgWithCaps.reflect, webhook_url: webhookUrl };
  if (old) await storage.deleteMemory(old.mem_id);
  const mem: Memory = {
    mem_id: newRequestId('params'),
    project_id: 'P_SYSTEM', user_id: 'system', enterprise_id: tenant.enterprise_id, team_id: tenant.team_id,
    // 2026-11-22：配置快照不是分层记忆，只落 L1 原文。此前写 L2 却没有 L2 正文，
    // 每次启动都会被 legacyLayers.demoteStubLayers 判为「层标注不实」降回 L1 并记审计，
    // 用户的 L1 列表里因此多出一条 params_…（详见 batch64 根因）。
    // 该行还会在展示侧被 isInternalPrefRow 过滤，不进入记忆/层级列表。
    category: 'preference', layer: 'L1',
    content: packContent({ cfg: cfgWithCaps, kbs, dev }),
    decay_class: 'hot', pinned: true, locked: false,
    version: (old?.version ?? 0) + 1, created_at: Date.now(), updated_at: Date.now(),
  };
  await storage.putMemory(mem);
  await storage.appendAudit({
    request_id: requestId, action: 'param_save', form: 'web', project_id: 'P_SYSTEM', user_id: 'system',
    ts: Date.now(), detail: {
      cfg: cfgWithCaps, kbs, dev, version: mem.version,
      ...(ringChanged ? { ring_change: { from: prevRing, to: cfg.reflect.ring } } : {}),
    },
  });
  // 保存后立即把新的反代理记账值交给渲染层内核（写路径的 routeProxy 用同一份口径）
  setHostProxyAccounting({
    price_cny_per_kcall: normalizeAccountingPrice(cfg.proxy_price_cny_per_kcall),
    daily_quota: normalizeAccountingQuota(cfg.proxy_daily_quota),
  });
  return {
    request_id: requestId, mem_id: mem.mem_id,
    version: mem.version ?? 0, savedAt: mem.updated_at ?? mem.created_at,
  };
}
