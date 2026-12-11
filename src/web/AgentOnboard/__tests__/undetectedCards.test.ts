// 「再次检测不到 → 提示删除」判定纯函数：严格口径，宁可不提示也不误伤。
import { describe, expect, it } from 'vitest';
import { findUndetectedCards } from '../undetectedCards.ts';
import type { InstalledAgent, UiAgentCard } from '../../../types/agentOnboard.ts';

const card = (name: string, installHit: boolean): UiAgentCard => ({
  name, badge: 'p3', label: '', method: '', conn: 0, circuit: 'CLOSED', latency: 0, fail: 0, recover: 0,
  tenant: '', tools: { recall: { on: true, topk: 5, scene: '', mode: '' }, write: { on: true }, pref: { on: true } },
  iso: { projShare: true, prefCross: true }, chan: { webhook: true, api: true, recon: '5min' },
  key: { mask: '', last: '未记录', grace: 24 }, installHit, state: 'onboard',
});

const hit = (agent: string): InstalledAgent => ({
  agent, via: 'config', source: 'x', badge: 'p3', label: '',
});

describe('findUndetectedCards', () => {
  it('历史命中过但本轮真扫找不到 → 判检测不到', () => {
    const out = findUndetectedCards({
      cards: [card('Cursor', true), card('Trae Code CN', true)],
      installed: [hit('Trae Code CN')],
      scanFinished: true,
    });
    expect(out).toEqual(['Cursor']);
  });

  it('从未命中过的卡片（installHit=false）不提示，避免误伤手动新增', () => {
    const out = findUndetectedCards({
      cards: [card('hand-added', false)], installed: [], scanFinished: true,
    });
    expect(out).toEqual([]);
  });

  it('扫描未完成或失败 → 一律不判，空 installed 不代表卸载', () => {
    const cards = [card('Cursor', true)];
    expect(findUndetectedCards({ cards, installed: [], scanFinished: false })).toEqual([]);
  });

  it('归一化名匹配：大小写/空白差异仍视为本轮命中', () => {
    const out = findUndetectedCards({
      cards: [card('Trae Code CN', true)], installed: [hit(' trae   code cn ')], scanFinished: true,
    });
    expect(out).toEqual([]);
  });

  it('本轮全部命中 → 无检测不到', () => {
    const out = findUndetectedCards({
      cards: [card('A', true), card('B', true)], installed: [hit('A'), hit('B')], scanFinished: true,
    });
    expect(out).toEqual([]);
  });
});
