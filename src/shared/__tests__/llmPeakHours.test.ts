// 高峰时段口径单测：一律北京时间（UTC+08:00），09:00–12:00 / 18:00–23:00 左闭右开
import { describe, expect, test } from 'vitest';
import { bjtClock, isPeakHours, PEAK_HOURS_LABEL } from '../llmPeakHours.ts';

const bjt = (h: number, m = 0) => Date.UTC(2026, 11, 26, h - 8, m);

describe('llmPeakHours 高峰时段判据', () => {
  test('午间与晚间窗口内为真，边界左闭右开', () => {
    expect(isPeakHours(bjt(9, 0))).toBe(true);
    expect(isPeakHours(bjt(11, 59))).toBe(true);
    expect(isPeakHours(bjt(12, 0))).toBe(false);
    expect(isPeakHours(bjt(18, 0))).toBe(true);
    expect(isPeakHours(bjt(22, 59))).toBe(true);
    expect(isPeakHours(bjt(23, 0))).toBe(false);
  });

  test('非高峰时段为假', () => {
    expect(isPeakHours(bjt(0, 0))).toBe(false);
    expect(isPeakHours(bjt(8, 59))).toBe(false);
    expect(isPeakHours(bjt(12, 1))).toBe(false);
    expect(isPeakHours(bjt(17, 59))).toBe(false);
  });

  test('时钟显示北京时间且与宿主机时区无关', () => {
    expect(bjtClock(bjt(9, 5))).toBe('09:05');
    expect(bjtClock(bjt(23, 30))).toBe('23:30');
    expect(PEAK_HOURS_LABEL).toContain('09:00–12:00');
  });
});
