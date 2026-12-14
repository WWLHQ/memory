// @vitest-environment node
// 出站策略与闸门回归锁（KB-MOUNT v1 §5.1 / §5.2，验收 C1 / C2）。
// 变异锚点：
// 1) 默认 enabled 改 true → 「默认全关」红灯；
// 2) guardForEgress 去掉 L0 检测 → 「L0 密文被拦」红灯；
// 3) private 从硬拦移除 → 「private 永不出口」红灯。
import { describe, expect, it } from 'vitest';
import {
  defaultEgressConfig, defaultTargetConfig, normalizeEgressConfig,
  capabilitiesOf, guardForEgress, screenCandidate, withinLimit,
  type EgressCandidate,
} from '../egressPolicy.ts';

function item(over: Partial<EgressCandidate> = {}): EgressCandidate {
  return {
    id: 'mem_1',
    text: '应当采用本地只读扫描，旁表可重建。',
    sensitivity: 'team',
    category: 'decision',
    origin: 'kb:obsidian:v1',
    ...over,
  };
}

describe('C1 默认全关', () => {
  it('新装：四个目标全部 enabled=false、mode=preview、require_confirm=true', () => {
    const cfg = defaultEgressConfig();
    for (const name of ['obsidian', 'feishu', 'notion', 'ima'] as const) {
      expect(cfg.targets[name]!.enabled).toBe(false);
      expect(cfg.targets[name]!.mode).toBe('preview');
    }
    expect(cfg.require_confirm).toBe(true);
    expect(cfg.confirm_ttl_sec).toBe(600);
  });

  it('归一化：外部 auto 强制降级 preview，private 从白名单剔除', () => {
    const cfg = normalizeEgressConfig({
      targets: {
        obsidian: {
          enabled: true, mode: 'auto',
          allow_sensitivity: ['team', 'private' as never],
          allow_categories: ['decision'], max_items: 5,
        },
      },
      require_confirm: false,
    });
    expect(cfg.targets.obsidian!.mode).toBe('preview');
    expect(cfg.targets.obsidian!.allow_sensitivity).not.toContain('private');
    expect(cfg.targets.obsidian!.enabled).toBe(true); // 显式开启保留
    expect(cfg.require_confirm).toBe(true); // 不允许关闭确认
  });

  it('归一化：无输入/垃圾输入回落默认全关', () => {
    expect(normalizeEgressConfig(null).targets.obsidian!.enabled).toBe(false);
    expect(normalizeEgressConfig('x').targets.feishu!.enabled).toBe(false);
  });

  it('默认配置下任何条目都被拦（DISABLED）', () => {
    const r = screenCandidate(defaultEgressConfig(), 'obsidian', item());
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('E_EGRESS_DISABLED');
  });
});

describe('能力矩阵（§5.3 / §5.5）', () => {
  it('obsidian 可写；飞书/Notion/IMA 只有 preview', () => {
    expect(capabilitiesOf('obsidian')).toEqual({ write: true, update: true, delete: false, move: false });
    for (const t of ['feishu', 'notion', 'ima'] as const) {
      expect(capabilitiesOf(t)).toEqual({ write: false, update: false, delete: false, move: false });
    }
  });
});

describe('C2 永不出口', () => {
  function enabled(): ReturnType<typeof defaultEgressConfig> {
    const cfg = defaultEgressConfig();
    cfg.targets.obsidian = { ...defaultTargetConfig(), enabled: true, mode: 'confirm' };
    return cfg;
  }

  it('private 100% 被拦', () => {
    const r = screenCandidate(enabled(), 'obsidian', item({ sensitivity: 'private' }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('E_EGRESS_SENSITIVITY');
  });

  it('L0 密文信封被拦（不泄漏密文）', () => {
    // L0 v2 信封是 {v:2, iv:..., tag:..., ct:...} 的 JSON 串
    const sealed = JSON.stringify({ v: 2, alg: 'AES-256-GCM', iv: 'a'.repeat(24), tag: 'b'.repeat(32), ct: 'c'.repeat(64) });
    const r = guardForEgress(item({ text: sealed }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('E_EGRESS_L0');
  });

  it('令牌 / 密钥被拦，hits 只有规则 id 不含命中原文', () => {
    const secret = 'access_token: abcdefghijklmnop1234';
    const r = guardForEgress(item({ text: `配置 ${secret} 用于同步` }));
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.code).toBe('E_EGRESS_SECRET');
      expect(r.hits.join(' ')).not.toContain('abcdefghijklmnop');
    }
  });

  it('用户绝对路径被拦', () => {
    const r = guardForEgress(item({ text: '文件在 C:\\Users\\LiHai\\notes\\a.md 里' }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('E_EGRESS_PATH');
  });

  it('类别白名单：manual/fact 类不过', () => {
    const r = screenCandidate(enabled(), 'obsidian', item({ category: 'fact' }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('E_EGRESS_CATEGORY');
  });

  it('白名单内 team+decision 放行，返回脱敏后正文', () => {
    const r = screenCandidate(enabled(), 'obsidian', item());
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.text).toContain('旁表可重建');
  });

  it('max_items 上限：超出即拒（不静默截断）', () => {
    const cfg = enabled();
    cfg.targets.obsidian!.max_items = 2;
    expect(withinLimit(cfg, 'obsidian', 2)).toBe(true);
    expect(withinLimit(cfg, 'obsidian', 3)).toBe(false);
  });
});
