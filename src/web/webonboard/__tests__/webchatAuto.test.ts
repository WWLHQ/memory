// 采集卡上的「人话」文案是纯函数，这里直接锁口径：
// 2026-11-29 用户反馈「点一键修复后一秒就停、没有进度、不知道是否在修复」——
// 根因之一是界面上没有任何一处能回答「现在在跑什么、跑到第几步、跑了多久」。
import { describe, expect, test } from 'vitest';
import { activityText, fmtDuration, repairRecordText, ACTIVITY_VERB } from '../webchatAuto.ts';

const labelOf = (key: string): string => ({ kimi: 'Kimi', chatglm: '智谱', deepseek: 'DeepSeek' } as Record<string, string>)[key] ?? key;

describe('fmtDuration：不显示 0 秒，不足 1 分钟报秒', () => {
  test('0 毫秒也写 1 秒（跑过就是跑过，不写 0 秒让人以为没跑）', () => {
    expect(fmtDuration(0)).toBe('1 秒');
  });
  test('不足 1 秒向上取整：1200ms → 2 秒', () => {
    expect(fmtDuration(1_200)).toBe('2 秒');
  });
  test('59 秒仍按秒报', () => {
    expect(fmtDuration(59_000)).toBe('59 秒');
  });
  test('整分钟不带零秒', () => {
    expect(fmtDuration(60_000)).toBe('1 分');
  });
  test('分秒混合', () => {
    expect(fmtDuration(65_000)).toBe('1 分 5 秒');
  });
});

describe('activityText：任务名 + 第几站 + 站名 + 已用时', () => {
  test('没有任务 → 空串（不写「空闲」冒充任务行）', () => {
    expect(activityText(null, labelOf, Date.now())).toBe('');
  });
  test('刚开始（done=0）写第 1 站，不写第 0 站', () => {
    const line = activityText({ kind: 'repair', startedAt: 1_000, done: 0, total: 2, site: 'kimi' }, labelOf, 4_000);
    expect(line).toBe('修复异常 · 第 1/2 站 ·Kimi · 已 3 秒');
  });
  test('补齐历史与登录后补采各用自己的动词', () => {
    expect(activityText({ kind: 'sweep', startedAt: 0, done: 1, total: 3, site: 'deepseek' }, labelOf, 1_000))
      .toContain('补齐历史');
    expect(activityText({ kind: 'login', startedAt: 0, done: 0, total: 1, site: 'kimi' }, labelOf, 1_000))
      .toContain('登录后补采');
  });
  test('没有具体站点时不硬编站名', () => {
    const line = activityText({ kind: 'round', startedAt: 0, done: 0, total: 1, site: null }, labelOf, 1_000);
    expect(line).toBe('采集 · 第 1/1 站 · 已 1 秒');
  });
  test('动词表覆盖全部任务种类（少一个就会掉进「处理」兜底，界面上看不出在干嘛）', () => {
    expect(Object.keys(ACTIVITY_VERB).sort()).toEqual(['login', 'repair', 'round', 'sweep']);
  });
});

describe('repairRecordText：修完 1 秒也要能查到做了什么', () => {
  test('列站名、修好数、仍异常数、用时', () => {
    const line = repairRecordText(
      { at: 0, sites: ['kimi', 'chatglm'], fixed: 0, stillFailed: 2, unadapted: 2, durationMs: 1_100 },
      labelOf,
    );
    expect(line).toBe('检查 2 站（Kimi、智谱） · 修好 0 · 仍异常 2 · 用时 2 秒');
  });
  test('没有记录 → 空串（不显示「检查 0 站」这种假读数）', () => {
    expect(repairRecordText(null, labelOf)).toBe('');
  });
  test('没有站点列表时也如实写站数', () => {
    expect(repairRecordText({ at: 0, sites: [], fixed: 0, stillFailed: 0, unadapted: 0, durationMs: 900 }, labelOf))
      .toContain('检查 0 站');
  });
});
