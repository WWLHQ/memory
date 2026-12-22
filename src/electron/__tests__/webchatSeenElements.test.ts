/**
 * Q-04 回归：虚拟列表元素去重必须按「引用 + 标题」双键判定。
 * 地面真相：侧栏是虚拟列表，DOM 节点被回收复用——同一引用换去渲染另一条会话时，
 * 纯引用（Set）去重会把新会话误判为「已处理」→ 整条漏采。
 * 本测即 B 闸门：若把实现退回 Set（只比引用），第二条用例必红灯。
 */
import { describe, it, expect } from 'vitest';
// @ts-ignore - 浏览器扩展的纯 JS 逻辑，无 TS 声明
import '../../../browser-extension/webchat-exporter/shared/core.js';

const core = (globalThis as unknown as {
  WebchatExporterCore: {
    isSeenElement: (m: Map<unknown, string>, el: unknown, label: string) => boolean;
    recordSeenElement: (m: Map<unknown, string>, el: unknown, label: string) => void;
  };
}).WebchatExporterCore;

describe('Q-04：虚拟列表元素去重（引用 → 标题）', () => {
  it('同一引用 + 同一标题 = 重复（同一会话重复渲染）', () => {
    const seen = new Map<unknown, string>();
    const el = { id: 1 };
    core.recordSeenElement(seen, el, '会话A');
    expect(core.isSeenElement(seen, el, '会话A')).toBe(true);
  });

  it('同一引用 + 不同标题 = 新条目放行（节点回收复用，纯 Set 会在此漏采）', () => {
    const seen = new Map<unknown, string>();
    const el = { id: 1 };
    core.recordSeenElement(seen, el, '会话A');
    expect(core.isSeenElement(seen, el, '会话B')).toBe(false);
  });

  it('记录后同引用可更新为新标题，之后按新标题判重', () => {
    const seen = new Map<unknown, string>();
    const el = { id: 1 };
    core.recordSeenElement(seen, el, '会话A');
    core.recordSeenElement(seen, el, '会话B');
    expect(core.isSeenElement(seen, el, '会话A')).toBe(false);
    expect(core.isSeenElement(seen, el, '会话B')).toBe(true);
  });

  it('未记录过的引用一律不算重复', () => {
    const seen = new Map<unknown, string>();
    expect(core.isSeenElement(seen, { id: 9 }, '任意')).toBe(false);
  });
});
