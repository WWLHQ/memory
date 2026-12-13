// 卡片行与右侧详情同口径（2026-12-13）：后端无样本时用 MCP 实测补 1 个真实样本。
import { describe, expect, it } from 'vitest';
import { liveStatsOf } from '../AgentOnboardPage.tsx';
import type { UiAgentCard } from '../../../types/agentOnboard.ts';

function card(mcp?: UiAgentCard['mcp']): UiAgentCard {
  return { name: 'Hermes Agent', badge: 'p3', state: 'connected', key: {}, ...(mcp ? { mcp } : {}) } as UiAgentCard;
}

describe('liveStatsOf（详情与卡片同口径）', () => {
  it('无实测 → undefined（如实未取数，不造样本）', () => {
    expect(liveStatsOf(card())).toBeUndefined();
    expect(liveStatsOf(card({ checked: false, ok: false }))).toBeUndefined();
  });

  it('有实测 → tests=1 + 真实 ok/ms/at', () => {
    expect(liveStatsOf(card({ checked: true, ok: true, ms: 1, at: 1765000000000 })))
      .toMatchObject({ tests: 1, passed: 1, avgRtt: 1, lastRtt: 1, lastTestAt: 1765000000000 });
    expect(liveStatsOf(card({ checked: true, ok: false, at: 1 }))).toMatchObject({ tests: 1, passed: 0 });
  });
});
