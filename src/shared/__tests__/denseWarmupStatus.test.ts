// P2.5：预热状态契约的纯函数锁——进度百分比、显示时机、人话文案、时长格式。
// 这些一旦漂移，参数页就会出现「进度过 100%」「跑完了还挂着」「停止原因看不懂」。
import { describe, expect, it } from 'vitest';
import {
  EMPTY_WARMUP_STATUS, formatDuration, shouldShowWarmup, warmupDetail, warmupHeadline,
  warmupPercent, type DenseWarmupStatus,
} from '../denseWarmupStatus.ts';

const base = (patch: Partial<DenseWarmupStatus> = {}): DenseWarmupStatus => ({ ...EMPTY_WARMUP_STATUS, ...patch });

describe('warmupPercent', () => {
  it('按 scanned/total 取整', () => {
    expect(warmupPercent(base({ total: 200, scanned: 67 }))).toBe(33);
    expect(warmupPercent(base({ total: 8403, scanned: 8403 }))).toBe(100);
  });

  it('分母不可核算（0）时回 0，不伪造 100%', () => {
    expect(warmupPercent(base({ total: 0, scanned: 500 }))).toBe(0);
  });

  it('扫描数超过分母（预热期间新增条目）也不会超过 100', () => {
    expect(warmupPercent(base({ total: 100, scanned: 130 }))).toBe(100);
  });
});

describe('shouldShowWarmup', () => {
  it('运行中 / 排期中 / 异常停止要显示', () => {
    expect(shouldShowWarmup(base({ state: 'running' }))).toBe(true);
    expect(shouldShowWarmup(base({ state: 'pending' }))).toBe(true);
    expect(shouldShowWarmup(base({ state: 'error' }))).toBe(true);
  });

  it('跑完与未启用都不占位', () => {
    expect(shouldShowWarmup(base({ state: 'done' }))).toBe(false);
    expect(shouldShowWarmup(base({ state: 'disabled' }))).toBe(false);
  });
});

describe('warmupHeadline', () => {
  it('运行中带百分比与「已处理 / 总数」', () => {
    const s = base({ state: 'running', total: 1000, scanned: 250 });
    expect(warmupHeadline(s)).toContain('25%');
    expect(warmupHeadline(s)).toContain('250 / 1000');
  });

  it('分母不可核算时只说已处理条数，不给假百分比', () => {
    const s = base({ state: 'running', total: 0, scanned: 88 });
    expect(warmupHeadline(s)).toContain('已处理 88 条');
    expect(warmupHeadline(s)).not.toContain('%');
  });

  it('停止时把原因写进人话；无原因不空着', () => {
    expect(warmupHeadline(base({ state: 'error', reason: '连续 3 批编码失败' })))
      .toContain('连续 3 批编码失败');
    expect(warmupHeadline(base({ state: 'error' }))).toContain('已停止');
  });

  it('不暴露英文状态码', () => {
    for (const state of ['disabled', 'pending', 'running', 'done', 'error'] as const) {
      const text = warmupHeadline(base({ state, total: 10, scanned: 5 }));
      expect(text).not.toMatch(/\b(disabled|pending|running|done|error)\b/);
    }
  });
});

describe('warmupDetail', () => {
  it('只列出真实非零项', () => {
    const s = base({ unique: 60, encoded: 12, hits: 48, failed: 0, elapsed_ms: 65_000 });
    const text = warmupDetail(s);
    expect(text).toContain('唯一正文 60 条');
    expect(text).toContain('本轮新编码 12 条');
    expect(text).toContain('命中缓存 48 条');
    expect(text).toContain('1 分 05 秒');
    expect(text).not.toContain('失败');
  });

  it('全零时为空串（不渲染空行）', () => {
    expect(warmupDetail(base())).toBe('');
  });
});

describe('formatDuration', () => {
  it('秒 / 分秒 / 时分三档', () => {
    expect(formatDuration(0)).toBe('0 秒');
    expect(formatDuration(9_000)).toBe('9 秒');
    expect(formatDuration(1_145_080)).toBe('19 分 05 秒');
    expect(formatDuration(3_720_000)).toBe('1 小时 02 分');
  });
});
