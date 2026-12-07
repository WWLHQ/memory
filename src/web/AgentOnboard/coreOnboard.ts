// AgentOnboard 接入页接真内核：一键接入第 4 段「测通并写审计」走 ma.discover
// （desktop 口径：宿主本机扫描 mcp/proc/hb 全信号，auto_bind 审计内核真写）。
// 宿主真扫（discover 真实化）：Electron 下经 window.api.hostScan.run() 读主进程真实进程表/MCP；
// 纯浏览器无此能力 → 降级内核 discover 并标注「数据来源：内核模拟」（非真实，UI 据此打徽标）。
import type { MemAgent, StorageBackend, AuditRecord, Memory } from '../../core/memagent/types.ts';
import { getKernel, getKernelStorage } from '../kernel.ts';
import { hostCall, hostCapability } from '../../desktop/hostBridge.ts';
import type { HostScanResult } from '../../desktop/hostScan.ts';
import type { Gain } from '../../types/agentOnboard.ts';
import { findParamsSnapshot } from '../../core/memagent/paramsSnapshot.ts';
import { formatCny, normalizeUnitPrice, rollupRecalls } from '../../core/memagent/recallInsight.ts';
import { computeSavedPct, formatSavedPct } from '../shared/savedPct.ts';

interface OnboardCtx {
  ma: MemAgent;
  storage: StorageBackend;
}

function getCtx(): OnboardCtx {
  return { ma: getKernel(), storage: getKernelStorage() };
}

export interface DiscoveredAgentUi {
  name: string;
  signal: string;
  bound: boolean;
  /** 宿主真扫命中时携带真实指纹徽标（内核模拟降级时缺省） */
  badge?: 'p0' | 'p1' | 'p2' | 'p3';
  label?: string;
  /** 数据来源：host=宿主真扫 / kernel=内核模拟降级 */
  source?: 'host' | 'kernel';
}

/** 内核 discover（desktop：mcp/proc/hb 全信号）→ 自动绑定 + auto_bind 审计内核真写 */
export async function coreDiscover(): Promise<{
  agents: DiscoveredAgentUi[];
  skipped: string[];
}> {
  const { ma } = await getCtx();
  const r = await ma.discover({ form: 'desktop', signals: ['mcp', 'proc', 'hb'] });
  return { agents: r.agents, skipped: r.skipped };
}

/**
 * 宿主真扫（discover 真实化）：Electron 下走主进程真实扫描；浏览器降级到内核 discover。
 * 返回的 source 可溯源（真实进程名 / mcp 标识 / 配置文件 / 内核模拟占位），UI 据此打「数据来源」徽标。
 * ok=false 时降级内核模拟；reason 给出真实降级原因（如进程枚举被沙箱拦截 EBUSY），供 UI 诚实展示。
 */
export async function coreHostDiscover(): Promise<{
  agents: DiscoveredAgentUi[];
  /** 数据来源（UI 徽标）：'host'=宿主真扫，'kernel'=内核模拟降级 */
  source: 'host' | 'kernel';
  ok: boolean;
  /** 真实降级原因（宿主扫描不可用时的具体原因） */
  reason?: string;
}> {
  // 能力探测：native=顶层 preload 直连；bridge=概览页 iframe 内经宿主桥；none=浏览器无宿主能力
  const cap = hostCapability();
  if (cap !== 'none') {
    let reason: string | undefined;
    try {
      const res = await hostCall<HostScanResult>('hostScan:run');
      if (res.ok) {
        // 真实命中：found 即真实 agent；无命中（空数组）也如实返回（绝不造假）
        const agents = res.found.map((f) => ({
          name: f.name, badge: f.badge, label: f.label,
          signal: `${f.signal} · ${f.source}`, bound: true, source: 'host' as const,
        }));
        return { agents, source: 'host', ok: true };
      }
      const failed = res.probes
        ? Object.entries(res.probes).filter(([, v]) => v.startsWith('失败')).map(([k, v]) => `${k}=${v}`)
        : [];
      reason = `宿主扫描无数据（${failed.join('; ') || '所有信号源为空'}）`;
    } catch (e) {
      reason = `宿主扫描异常: ${(e as Error)?.message ?? String(e)}`;
    }
    const r = await coreDiscover();
    return {
      agents: r.agents.map((a) => ({ ...a, source: 'kernel' as const })),
      source: 'kernel', ok: false, reason,
    };
  }
  // 降级：内核 discover（占位口径，但审计 auto_bind 真写）
  const r = await coreDiscover();
  return {
    agents: r.agents.map((a) => ({ ...a, source: 'kernel' as const })),
    source: 'kernel', ok: false,
    reason: '非桌面壳环境（浏览器无法读本机进程，请用桌面应用）',
  };
}

// ---------- 效果证据四卡（真实可算，来自内核账本） ----------

function asRecord(detail: unknown): Record<string, unknown> {
  return (detail && typeof detail === 'object' ? detail : {}) as Record<string, unknown>;
}

/**
 * 效果证据四卡（纯函数）：首页与接入页共用同一口径，全部来自内核审计/记忆账本。
 *  · Token 节省：recall 审计真实省量 ÷（省量 + 注入），与模型成本节省同源；
 *    旧账（无 saved_tokens 字段）无法核算比例 → 如实「未采样」，不拿固定预算硬套。
 *  · 效率提升：跨会话召回次数与累计命中条数（recall.detail.hits）
 *  · 跨 Agent 复用：记忆主表条数 + 共享 project_id 域数（19.4）
 *  · 模型成本节省：召回审计持久化的 saved_tokens × 参数快照单价（与召回回显 money 同口径）。
 *    旧实现读 llm_proxy/llm_fallback 的 detail.cost，但真实账本里没有这类审计 → 永远「未取数」；
 *    真实花费/省量其实都由 recall 审计的 injected_tokens/saved_tokens 累加得出（rollupRecalls）。
 * 账本为空 → 显「未取数 / 未采样」并说明原因，绝不回退示例数字。
 */
/** 召回全量聚合（来自主进程 digest；也是「全部历史」口径的唯一来源） */
export interface RecallAggregate {
  calls: number;
  hitsSum: number;
  savedTokens: number;
  injectedTokens: number;
  sampledCount: number;
  sampledSaved: number;
  sampledInjected: number;
}

export function computeOnboardGains(
  audits: AuditRecord[],
  memories: Memory[],
  now: number = Date.now(),
  /**
   * 单价覆盖（2026-11-22）：首页在过滤内部配置行后再算四卡，参数快照行已被过滤掉；
   * 这里由调用方从「未过滤的原始账本」取同一份单价传入，保证与「全局参数」页同源。
   * undefined = 未提供，退回从 memories 里找参数快照（接入页直读原始账本时用）。
   */
  unitPrice?: number | null,
  /**
   * 召回聚合覆盖（2026-12-06 批次81）：首页拿到的是主进程算好的全量摘要，
   * 渲染层手里只有 24 小时窗口明细，不能再拿窗口行冒充「全部历史累计」。
   * 传了就用摘要里的全量口径；不传（接入页直读原始账本）逐个审计行现算，行为逐字不变。
   */
  recallAgg?: RecallAggregate | null,
): Gain[] {
  const recalls = audits.filter((a) => a.action === 'recall');
  const hitsSum = recallAgg
    ? recallAgg.hitsSum
    : recalls.reduce((s, a) => {
        const h = Number(asRecord(a.detail).hits ?? 0);
        return Number.isFinite(h) ? s + h : s;
      }, 0);
  const projects = new Set(memories.map((m) => m.project_id)).size;
  // 模型成本节省：与召回回显 money.all 同源——recall 审计持久化的省量 token × 参数快照单价。
  // 单价未设置 → 只显示真实省量（t），不编造金额；连 recall 审计都没有 → 未取数。
  const rollup = recallAgg
    ? {
        today_calls: 0, today_injected_tokens: 0, today_saved_tokens: 0, today_legacy_calls: 0, today_unknown_usage_calls: 0,
        all_calls: recallAgg.calls, all_injected_tokens: recallAgg.injectedTokens, all_saved_tokens: recallAgg.savedTokens,
        all_legacy_calls: Math.max(0, recallAgg.calls - recallAgg.sampledCount), all_unknown_usage_calls: 0,
      }
    : rollupRecalls(audits, now);
  const price = unitPrice === undefined
    ? normalizeUnitPrice(findParamsSnapshot(memories)?.cfg?.cost_cny_per_mtok)
    : normalizeUnitPrice(unitPrice);
  const savedTokens = Math.round(rollup.all_saved_tokens);
  const savedCny = price === null ? null : (rollup.all_saved_tokens / 1_000_000) * price;
  const groupNum = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

  // Token 节省真实口径（2026-11-21 用户拍板）：省量 ÷（省量 + 注入），与成本节省同一批 recall 审计字段。
  // 只统计同时带 saved_tokens 与 injected_tokens（旧账无 injected 时按 payload 兜底）的采样记录；
  // 旧账（无 saved_tokens）无法核算比例 → 如实「未采样」，绝不拿固定预算 1500 硬套。
  const sampled = recallAgg
    // 聚合口径：采样条数与省/注入累计都由主进程算好，不再逐行重扫（口径完全一致）
    ? { count: recallAgg.sampledCount, saved: recallAgg.sampledSaved, injected: recallAgg.sampledInjected }
    : (() => {
        let count = 0;
        let saved = 0;
        let injected = 0;
        for (const a of recalls) {
          const d = asRecord(a.detail);
          const sv = Number(d.saved_tokens);
          const inj = Number(d.injected_tokens ?? d.payload_tokens);
          if (!Number.isFinite(sv) || sv < 0 || !Number.isFinite(inj) || inj < 0) continue;
          count += 1;
          saved += sv;
          injected += inj;
        }
        return { count, saved, injected };
      })();
  const sampledSaved = sampled.saved;
  const sampledInjected = sampled.injected;
  const sampledCount = sampled.count;
  const savedPct = sampledCount > 0 ? computeSavedPct(sampledSaved, sampledInjected) : null;
  const savedPctText = formatSavedPct(savedPct);

  // 2026-11-16 用户要求：卡片解释区一律说人话，禁止出现参数渲染
  // （版本号 2.4.1 / 口径编号 9.1·19.4·19.8 / 字段名 payload·project_id / 单价算式）。
  // 真实读数照旧保留，只是改用一句能读懂的话讲它的意思。
  const g1: Gain = savedPct !== null
    ? {
        // 0 省额时不再显示「-0%」（负零是计算痕迹，不是人话）；节省率本身是正数，不加负号
        icon: '🪙', title: 'Token 节省', big: savedPct && savedPct > 0 ? `${savedPctText}%` : '0%',
        desc: `全部历史共 <b>${sampledCount} 次召回</b>，实注入 <b>${groupNum(sampledInjected)}t</b>、少注入 <b>${groupNum(sampledSaved)}t</b>；省量占「省量 + 注入」的比例（今日值见右栏）`,
        src: '内核账本 · 全部历史 · 省量占省量加注入',
      }
    : {
        icon: '🪙', title: 'Token 节省', big: '未采样',
        desc: recalls.length > 0
          ? '现有召回账本未记录省量与注入量（旧账）· 发起新一轮召回后自动采样'
          : '暂无召回账本 · 发起召回后自动累计',
        src: '内核账本 · 省量占省量加注入',
      };

  const g2: Gain = recalls.length > 0
    ? {
        icon: '⚡', title: '效率提升', big: `${hitsSum} 次命中`,
        desc: `跨会话召回 <b>${recalls.length} 次</b>，累计命中 <b>${hitsSum} 条</b>记忆；踩过的坑、定过的决策不用重复交代`,
        src: '内核账本 · 每次命中实算',
      }
    : { icon: '⚡', title: '效率提升', big: '未取数', desc: '暂无召回账本 · 发起召回后自动累计', src: '内核账本 · 每次命中实算' };

  const g3: Gain = memories.length > 0
    ? {
        icon: '🔁', title: '跨 Agent 复用', big: `${memories.length} 条 · ${projects} 域`,
        desc: `一次写入，多个 Agent 都能命中；目前 <b>${projects} 个</b>项目共用这批记忆`,
        src: '内核账本 · 按项目统计',
      }
    : { icon: '🔁', title: '跨 Agent 复用', big: '未取数', desc: '暂无记忆账本 · 写入记忆后自动累计', src: '内核账本 · 按项目统计' };

  const g4: Gain = rollup.all_calls > 0
    ? {
        icon: '💸', title: '模型成本节省',
        big: savedCny === null
          ? `${groupNum(savedTokens)}t（未设单价）`
          : formatCny(savedCny),
        desc: savedCny === null
          ? `累计共 <b>${rollup.all_calls} 次召回</b>，累计少注入 <b>${groupNum(savedTokens)}t</b>；还没设置单价，金额就先不估算——到「治理 → 全局参数 → 成本与配额」填一次「成本单价」，这张卡就按同一份单价折算`
          : `累计共 <b>${rollup.all_calls} 次召回</b>，累计少注入 <b>${groupNum(savedTokens)}t</b>；金额按「全局参数」里的单价（¥${price}/百万词元）折算，属估算值`,
        src: '内核账本 · 按「全局参数」单价折算',
      }
    : { icon: '💸', title: '模型成本节省', big: '未取数', desc: '暂无召回账本 · 发起召回后自动累计真实省量', src: '内核账本 · 按「全局参数」单价折算' };

  return [g1, g2, g3, g4];
}

/** 从 storage 读账本后计算效果证据四卡（接入页/测试沿用；首页走 getHomeFeed 的同口径纯函数） */
export async function getOnboardGains(storage: StorageBackend): Promise<Gain[]> {
  // 批次81：四卡只用召回/记忆口径，审计走只读投影（不再搬整本账本）；记忆仍全量（要算注入预览/参数快照）
  const [audits, memories] = await Promise.all([
    storage.queryAuditLite ? storage.queryAuditLite({}) : storage.queryAudit({}),
    storage.listMemories({}),
  ]);
  return computeOnboardGains(audits, memories);
}

/** 未加载/账本不可达时的四卡占位（全「—」，真实语义：账本为空） */
export function emptyOnboardGains(): Gain[] {
  return [
    { icon: '🪙', title: 'Token 节省', big: '未采样', desc: '暂无召回账本 · 发起召回后自动累计', src: '内核账本 · 省量占省量加注入' },
    { icon: '⚡', title: '效率提升', big: '未取数', desc: '暂无召回账本 · 发起召回后自动累计', src: '内核账本 · 每次命中实算' },
    { icon: '🔁', title: '跨 Agent 复用', big: '未取数', desc: '暂无记忆账本 · 写入记忆后自动累计', src: '内核账本 · 按项目统计' },
    { icon: '💸', title: '模型成本节省', big: '未取数', desc: '暂无召回账本 · 发起召回后自动累计真实省量', src: '内核账本 · 按单价折算' },
  ];
}

/**
 * 注入预览（真实可算）：按卡片 top_k=5 取内核账本记忆，tokens ≈ 内容字符数/4 估算。
 * 账本为空 → null（UI 显示诚实空态，不再硬编码"5 条 / 780 tokens"演示数字）。
 */
export async function getOnboardInjectPreview(storage: StorageBackend): Promise<{ count: number; tokens: number } | null> {
  const mems = await storage.listMemories({});
  if (mems.length === 0) return null;
  const top = mems.slice(0, 5); // 对齐卡片 recall top_k=5 默认值
  const chars = top.reduce((s, m) => s + m.content.length, 0);
  return { count: top.length, tokens: Math.max(1, Math.round(chars / 4)) };
}
