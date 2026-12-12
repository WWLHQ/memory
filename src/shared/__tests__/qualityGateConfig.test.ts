// 质量门配置口径（批次91 + 2026-12-12 收口）：默认 block、非法值逐字段回落、
// 且配置**不再携带任何观察期字段**——用户 18:42 拍板「不用 30 天观测、不加界面，直接按正常设计」。
// 这条断言是防复发点：谁把 `review_days` 加回来，本测试必红。
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_QUALITY_GATE_CONFIG,
  QUALITY_GATE_MODE_ZH,
  normalizeQualityGateConfig,
} from '../qualityGateConfig.ts';

describe('质量门配置 normalize', () => {
  it('空值 → 默认档：模型判无意义即拦（block）+ 0.7 门槛', () => {
    const cfg = normalizeQualityGateConfig(null);
    expect(cfg).toEqual(DEFAULT_QUALITY_GATE_CONFIG);
    expect(cfg.model_gate).toBe('block');
    expect(cfg.min_confidence).toBe(0.7);
    expect(cfg.sensitive_scan).toBe(true);
  });

  it('非法模式回落到 block，不是回落到 off（不能因手改坏文件而静默关掉模型判定）', () => {
    expect(normalizeQualityGateConfig({ model_gate: 'nope' }).model_gate).toBe('block');
    expect(normalizeQualityGateConfig({ model_gate: 'observe' }).model_gate).toBe('observe');
    expect(normalizeQualityGateConfig({ model_gate: 'off' }).model_gate).toBe('off');
  });

  it('越界数值按上下限夹紧，空字符串模型名按「用当前引擎」处理', () => {
    const cfg = normalizeQualityGateConfig({
      min_confidence: 9,
      max_chars: 1,
      timeout_ms: 999999,
      model: '   ',
    });
    expect(cfg.min_confidence).toBe(1);
    expect(cfg.max_chars).toBe(200);
    expect(cfg.timeout_ms).toBe(60000);
    expect(cfg.model).toBeNull();
  });

  it('不再接受观察期字段：手写 review_days 被丢弃，不落进归一化结果', () => {
    const cfg = normalizeQualityGateConfig({ model_gate: 'block', review_days: 30 });
    expect('review_days' in cfg).toBe(false);
    expect(Object.keys(cfg).sort()).toEqual([
      'max_chars', 'min_confidence', 'model', 'model_gate', 'sensitive_scan', 'timeout_ms',
    ]);
  });

  it('模式中文名不承诺任何「待人工复判 / 观察期」话术', () => {
    expect(QUALITY_GATE_MODE_ZH.block).toBe('模型判无意义即拦');
    for (const zh of Object.values(QUALITY_GATE_MODE_ZH)) {
      expect(zh).not.toContain('观察期');
      expect(zh).not.toContain('复判');
    }
  });
});
