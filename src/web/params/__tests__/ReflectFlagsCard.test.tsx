// S1 · 参数页「反思开关」卡片单测：
// 四个开关只改自己那一个字段（不改其它配置）/ 人话标签（不出现英文字段名）/
// 观点层注入关闭时「允许调用携带」禁用且给出说明 / 默认值与服务端口径一致。
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, test, vi } from 'vitest';
import { ReflectFlagsCard } from '../ReflectFlagsCard.tsx';
import { DEFAULT_CONFIG } from '../defaults.ts';
import type { NormalConfig } from '../types.ts';

const cfgWith = (reflect: Partial<NormalConfig['reflect']> = {}, over: Partial<NormalConfig> = {}): NormalConfig => ({
  ...DEFAULT_CONFIG,
  ...over,
  reflect: { ...DEFAULT_CONFIG.reflect, ...reflect },
});

describe('ReflectFlagsCard · 反思开关', () => {
  test('默认值：运行记录开 / 失效复核开 / 观点层注入关 / 允许携带开（与服务端一致）', () => {
    render(<ReflectFlagsCard cfg={cfgWith()} onChange={() => {}} />);
    expect(screen.getByTestId('reflect-persist-runs')).toBeChecked();
    expect(screen.getByTestId('reflect-stale-sweep')).toBeChecked();
    expect(screen.getByTestId('reflect-derived-in-reflect')).not.toBeChecked();
    expect(screen.getByTestId('reflect-include-derived')).toBeChecked();
    expect(screen.getByTestId('reflect-derived-off-note')).toHaveTextContent('只用原始证据');
  });

  test('关掉运行记录：只改 persist_runs，其它字段与其它配置原样', async () => {
    const onChange = vi.fn();
    const cfg = cfgWith();
    render(<ReflectFlagsCard cfg={cfg} onChange={onChange} />);
    await userEvent.click(screen.getByTestId('reflect-persist-runs'));

    expect(onChange).toHaveBeenCalledTimes(1);
    const [next, label] = onChange.mock.calls[0] as [NormalConfig, string];
    expect(next.reflect).toEqual({ ...cfg.reflect, persist_runs: false });
    expect(next.hybrid_enabled).toBe(cfg.hybrid_enabled);
    expect(label).toBe('反思运行记录=关');
  });

  test('打开观点层注入后「允许调用携带」解禁；再关掉它记的是总闸而不是注入开关', async () => {
    const onChange = vi.fn();
    render(<ReflectFlagsCard cfg={cfgWith({ derived_in_reflect: true })} onChange={onChange} />);
    expect(screen.getByTestId('reflect-include-derived')).toBeEnabled();
    await userEvent.click(screen.getByTestId('reflect-include-derived'));

    const [next, label] = onChange.mock.calls[0] as [NormalConfig, string];
    expect(next.reflect.include_derived).toBe(false);
    expect(next.reflect.derived_in_reflect).toBe(true);
    expect(label).toBe('反思允许携带观点层=关');
  });

  test('观点层注入关闭时总闸禁用（避免让人以为它单独能生效）', () => {
    render(<ReflectFlagsCard cfg={cfgWith({ derived_in_reflect: false })} onChange={() => {}} />);
    expect(screen.getByTestId('reflect-include-derived')).toBeDisabled();
  });

  test('UI 铁律：卡片文案是中文人话，不出现 persist_runs / derived_in_reflect 等字段名', () => {
    const { container } = render(<ReflectFlagsCard cfg={cfgWith()} onChange={() => {}} />);
    const text = container.textContent ?? '';
    for (const raw of ['persist_runs', 'stale_sweep', 'derived_in_reflect', 'include_derived']) {
      expect(text).not.toContain(raw);
    }
    expect(text).toContain('不写回记忆');
  });
});
