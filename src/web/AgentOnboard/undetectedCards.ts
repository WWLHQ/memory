// 「再次检测不到 → 提示删除接入卡片」（用户约定 mem_01M84EQTY5A3WENH515S6K141K）。
// 语义：一张卡片此前确实命中过安装痕迹，但本轮真扫已找不到它 → 视为卸载/检测不到，提示用户确认删除。
// 严格判定，宁可不提示也不误伤：
//  ① 本轮扫描必须完成且成功（未完成/失败时 installed 可能是空快照，不代表已卸载）；
//  ② 卡片必须曾经命中过安装痕迹（installHit=true，说明"再次"而非"从未"）；
//  ③ 本轮 installed 命中名单里按归一化名找不到该卡。
// 只输出名字，删除动作由容器在用户确认后执行（本模块无副作用）。
import type { InstalledAgent, UiAgentCard } from '../../types/agentOnboard.ts';
import { normalizeAgentKey } from './useBackendMirror.ts';
import { isDesktopAppClient } from '../../shared/desktopAppClients.ts';

export interface UndetectedInput {
  cards: readonly UiAgentCard[];
  installed: readonly InstalledAgent[];
  /** 本轮扫描是否成功完成（失败/未完成 → 不判定，避免误伤） */
  scanFinished: boolean;
}

/** 返回本轮"再次检测不到"的卡片名（保持卡片上的原始展示名） */
export function findUndetectedCards(input: UndetectedInput): string[] {
  if (!input.scanFinished) return [];
  const hitKeys = new Set(
    input.installed
      .filter((f) => f && typeof f.agent === 'string' && f.agent.trim())
      .map((f) => normalizeAgentKey(f.agent)),
  );
  const out: string[] = [];
  for (const c of input.cards) {
    if (!c.installHit) continue; // 从未命中过 → 不是"再次检测不到"
    if (hitKeys.has(normalizeAgentKey(c.name))) continue; // 本轮仍命中
    out.push(c.name);
  }
  return out;
}

/** 自动删卡候选（2026-12-12 用户口径「直接自动删除」）：
 *  ① 聊天类桌面端（腾讯 ima/豆包/千问/元宝/Kimi）不是 Agent，无论装没装都删；
 *  ② 卡片声称已接入/已安装，但本机硬证据与软证据都找不到（如已卸载的 Cursor）。
 *  hard/soft 都来自本轮真扫；扫描失败时调用方不得传送空集合（否则会误删）。 */
export function findAutoPruneCards(
  cards: readonly UiAgentCard[],
  live: { hard: ReadonlySet<string>; soft: ReadonlySet<string> },
): string[] {
  const out: string[] = [];
  for (const c of cards) {
    if (isDesktopAppClient(c.name)) { out.push(c.name); continue; }
    if (!(c.installHit || c.state === 'connected')) continue;
    const key = normalizeAgentKey(c.name);
    if (!live.hard.has(key) && !live.soft.has(key)) out.push(c.name);
  }
  return out;
}
