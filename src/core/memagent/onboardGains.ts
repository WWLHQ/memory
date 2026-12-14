// 效果证据四卡（纯函数，内核侧）：
// 首页与接入页共用同一口径，全部来自内核审计/记忆账本的真实累计。
// 2026-12-12 从 src/web/AgentOnboard/coreOnboard.ts 抽到内核：
// 首页聚合要迁进主进程（buildHomeDigest），而 coreOnboard 顶部还带着 getKernel / hostBridge 等浏览器依赖，
// 主进程不能整份搬 → 把纯函数单独放这里，web 与 electron 两侧同一份实现。
import type { AuditRecord, Memory } from './types.ts';
import type { Gain } from '../../types/agentOnboard.ts';
import { findParamsSnapshot } from './paramsSnapshot.ts';
import { formatCny, normalizeUnitPrice, rollupRecalls } from './recallInsight.ts';
import { computeSavedPct, formatSavedPct } from './savedPct.ts';

function asRecord(detail: unknown): Record<string, unknown> {
  return (detail && typeof detail === 'object' ? detail : {}) as Record<string, unknown>;
}

/**
 * 跨 Agent 复用（纯函数，真实可算）：
 * 每条 recall 审计取 detail.mems 里每个命中 mem_id，查它的 created_by_agent（产生者），
 * 与这条召回的调用方 detail.client（使用者）比较，不同即记一次「被其他 Agent 使用」。
 * 两端缺任一端即跳过——历史缺字段不当成 0，也绝不编造。
 * 名字按 trim + 小写归一，避免同一 Agent 大小写不同被误判成「跨」。
 */
export interface CrossAgentReuseResult {
  /** 产生者 ≠ 使用者的命中次数（本卡 big） */
  count: number;
  /** 两端都有值的命中次数；0 时本卡显「未取数」 */
  sampled: number;
  /** 涉及的产生者 / 使用者 Agent 数（desc 用） */
  producers: number;
  consumers: number;
}

export function computeCrossAgentReuse(
  audits: readonly AuditRecord[],
  memories: readonly Memory[],
): CrossAgentReuseResult {
  const producerOf = new Map<string, string>();
  for (const m of memories) {
    const producer = typeof m.created_by_agent === 'string' ? m.created_by_agent.trim().toLowerCase() : '';
    if (producer && m.mem_id) producerOf.set(m.mem_id, producer);
  }
  let count = 0;
  let sampled = 0;
  const producers = new Set<string>();
  const consumers = new Set<string>();
  for (const a of audits) {
    if (a.action !== 'recall') continue;
    const d = (a.detail ?? {}) as Record<string, unknown>;
    // 使用者：recall 审计的调用方身份（agent.ts 写 detail.client）；兼容顶层 agent / detail.agent
    const rawConsumer = d.client ?? a.agent ?? d.agent;
    const consumer = typeof rawConsumer === 'string' ? rawConsumer.trim().toLowerCase() : '';
    if (!consumer) continue;
    const mems = Array.isArray(d.mems) ? d.mems : [];
    for (const id of mems) {
      if (typeof id !== 'string') continue;
      const producer = producerOf.get(id);
      if (!producer) continue;
      sampled += 1;
      producers.add(producer);
      consumers.add(consumer);
      if (producer !== consumer) count += 1;
    }
  }
  return { count, sampled, producers: producers.size, consumers: consumers.size };
}

/** 召回全量聚合（来自主进程 digest；也是「全部历史」口径的唯一来源） */
export interface RecallAggregate {
  calls: number;
  hitsSum: number;
  savedTokens: number;
  injectedTokens: number;
  sampledCount: number;
  sampledSaved: number;
  sampledInjected: number;
  /** 跨 Agent 复用（主进程全量口径算好；缺省时从传入 audits 现算） */
  crossAgentReuse?: CrossAgentReuseResult | null;
}

/**
 * 效果证据四卡（纯函数）：首页与接入页共用同一口径，全部来自内核审计/记忆账本。
 *  · Token 节省：recall 审计真实省量 ÷（省量 + 注入），与模型成本节省同源；
 *    旧账（无 saved_tokens 字段）无法核算比例 → 如实「未采样」，不拿固定预算硬套。
  *  · 记忆命中总量：累计命中条数（recall.detail.hits）+ 召回次数（本卡是计数，不是相对提升幅度）
  *  · 按项目共享：记忆主表条数 + 共享 project_id 域数（共享单元是项目，不是 Agent）
  *  · 跨 Agent 复用：命中记忆的 created_by_agent（产生者）≠ 本次召回 detail.client（使用者）的次数；缺任一跳过
  *  · 模型成本节省：召回审计持久化的 saved_tokens × 参数快照单价（与召回回显 money 同口径）。
 *    旧实现读 llm_proxy/llm_fallback 的 detail.cost，但真实账本里没有这类审计 → 永远「未取数」；
 *    真实花费/省量其实都由 recall 审计的 injected_tokens/saved_tokens 累加得出（rollupRecalls）。
 * 【2026-12-13 口径修正】省量/金额的对照基线是「每次召回都把全量记忆塞给模型」（corpus−injected），
 *    真实系统从不这么做，数值天然接近 100%、金额虚高；故 Token 节省与模型成本两卡必须在卡面
 *    明示这是假设基线下的虚拟节省，不伪造一个真实基线。原名「效率提升 / 跨 Agent 复用」
  *    名实不符（一个只是累计计数、一个跟 Agent 无关），改为「记忆命中总量 / 按项目共享」。
 * 【2026-12-14 新增第五卡】跨 Agent 复用（真实口径，见 computeCrossAgentReuse）；模型成本来源标注简化为「按单价折算的虚拟省额」。
 * 账本为空 → 显「未取数 / 未采样」并说明原因，绝不回退示例数字。
 */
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
  // 跨 Agent 复用：全量口径由主进程算好传进来；接入页/直调则从传入 audits 现算
  const reuse = recallAgg?.crossAgentReuse ?? computeCrossAgentReuse(audits, memories);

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
        desc: `全部历史共 <b>${sampledCount} 次召回</b>，实注入 <b>${groupNum(sampledInjected)}t</b>、少注入 <b>${groupNum(sampledSaved)}t</b>；「少注入」是假设每次都把整库交给模型、实际只取少量记忆的差额，并非真实发生的节省（今日值见右栏）`,
        src: '内核账本 · 假设整库交付下的虚拟省量',
      }
    : {
        icon: '🪙', title: 'Token 节省', big: '未采样',
        desc: recalls.length > 0
          ? '现有召回账本未记录省量与注入量（旧账）· 发起新一轮召回后自动采样'
          : '暂无召回账本 · 发起召回后自动累计',
        src: '内核账本 · 假设整库交付下的虚拟省量',
      };

  const g2: Gain = recalls.length > 0
    ? {
        icon: '⚡', title: '记忆命中总量', big: `${hitsSum} 条命中`,
        desc: `累计召回 <b>${recalls.length} 次</b>、命中 <b>${hitsSum} 条</b>记忆（这是累计计数，不是相对提升幅度）；踩过的坑、定过的决策不用重复交代`,
        src: '内核账本 · 每次命中实算',
      }
    : { icon: '⚡', title: '记忆命中总量', big: '未取数', desc: '暂无召回账本 · 发起召回后自动累计', src: '内核账本 · 每次命中实算' };

  const g3: Gain = memories.length > 0
    ? {
        icon: '🔁', title: '按项目共享', big: `${memories.length} 条 · ${projects} 域`,
        desc: `一次写入，同项目内的 Agent 都能命中；目前这批记忆分布在 <b>${projects} 个</b>项目域（共享单元是项目，不代表真的发生过跨 Agent 调用）`,
        src: '内核账本 · 按项目统计',
      }
    : { icon: '🔁', title: '按项目共享', big: '未取数', desc: '暂无记忆账本 · 写入记忆后自动累计', src: '内核账本 · 按项目统计' };

  const gCross: Gain = reuse.sampled > 0
    ? {
        icon: '🔀', title: '跨 Agent 复用', big: `${reuse.count} 次`,
        desc: `其他 Agent 命中本 Agent 写入的记忆共 <b>${reuse.count} 次</b>；涉及 ${reuse.producers} 个来源 Agent、${reuse.consumers} 个使用 Agent；缺来源或使用方记录的命中不计入`,
        src: '内核账本 · 按 Agent 归属实算',
      }
    : {
        icon: '🔀', title: '跨 Agent 复用', big: '未取数',
        desc: '暂无可归属的跨 Agent 命中 · 写入记忆标记来源、召回标记调用方后自动累计',
        src: '内核账本 · 按 Agent 归属实算',
      };

  const g4: Gain = rollup.all_calls > 0
    ? {
        icon: '💸', title: '模型成本节省',
        big: savedCny === null
          ? `${groupNum(savedTokens)}t（未设单价）`
          : formatCny(savedCny),
        desc: savedCny === null
          ? `累计共 <b>${rollup.all_calls} 次召回</b>，累计少注入 <b>${groupNum(savedTokens)}t</b>；这是假设每次都把整库交给模型才产生的虚拟节省，实际并未发生。还没设置单价，金额先不估算——到「治理 → 全局参数 → 成本与配额」填一次「成本单价」，这张卡就按同一份单价折算`
          : `累计共 <b>${rollup.all_calls} 次召回</b>，累计少注入 <b>${groupNum(savedTokens)}t</b>；这是假设每次都把整库交给模型才产生的虚拟节省，实际并未发生，别当成真省下的钱。金额按「全局参数」里的单价（¥${price}/百万词元）折算，属估算值`,
        src: '内核账本 · 按单价折算的虚拟省额',
      }
    : { icon: '💸', title: '模型成本节省', big: '未取数', desc: '暂无召回账本 · 发起召回后自动累计真实省量', src: '内核账本 · 按单价折算的虚拟省额' };

  return [g1, g2, g3, gCross, g4];
}

/** 未加载/账本不可达时的四卡占位（全「—」，真实语义：账本为空） */
export function emptyOnboardGains(): Gain[] {
  return [
    { icon: '🪙', title: 'Token 节省', big: '未采样', desc: '暂无召回账本 · 发起召回后自动累计', src: '内核账本 · 假设整库交付下的虚拟省量' },
    { icon: '⚡', title: '记忆命中总量', big: '未取数', desc: '暂无召回账本 · 发起召回后自动累计', src: '内核账本 · 每次命中实算' },
    { icon: '🔁', title: '按项目共享', big: '未取数', desc: '暂无记忆账本 · 写入记忆后自动累计', src: '内核账本 · 按项目统计' },
    { icon: '🔀', title: '跨 Agent 复用', big: '未取数', desc: '暂无可归属的跨 Agent 命中 · 写入记忆标记来源、召回标记调用方后自动累计', src: '内核账本 · 按 Agent 归属实算' },
    { icon: '💸', title: '模型成本节省', big: '未取数', desc: '暂无召回账本 · 发起召回后自动累计真实省量', src: '内核账本 · 按单价折算的虚拟省额' },
  ];
}
