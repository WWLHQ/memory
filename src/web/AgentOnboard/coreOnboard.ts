// AgentOnboard 接入页接真内核：一键接入第 4 段「测通并写审计」走 ma.discover
// （desktop 口径：宿主本机扫描 mcp/proc/hb 全信号，auto_bind 审计内核真写）。
// 宿主真扫（discover 真实化）：Electron 下经 window.api.hostScan.run() 读主进程真实进程表/MCP；
// 纯浏览器无此能力 → 降级内核 discover 并标注「数据来源：内核模拟」（非真实，UI 据此打徽标）。
import type { MemAgent, StorageBackend } from '../../core/memagent/types.ts';
import { getKernel, getKernelStorage } from '../kernel.ts';
import { hostCall, hostCapability } from '../../desktop/hostBridge.ts';
import type { HostScanResult } from '../../desktop/hostScan.ts';
import type { Gain } from '../../types/agentOnboard.ts';
import { computeOnboardGains } from '../../core/memagent/onboardGains.ts';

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

// ---------- 效果证据五卡（真实可算，来自内核账本） ----------

export async function getOnboardGains(storage: StorageBackend): Promise<Gain[]> {
  // 批次81：四卡只用召回/记忆口径，审计走只读投影（不再搬整本账本）；记忆仍全量（要算注入预览/参数快照）
  const [audits, memories] = await Promise.all([
    storage.queryAuditLite ? storage.queryAuditLite({}) : storage.queryAudit({}),
    storage.listMemories({}),
  ]);
  return computeOnboardGains(audits, memories);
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
