// T3 验收：AgentCard 组件（对应 AC-003.1/AC-003.3/AC-003.7/AC-003.8）
// ⚠ 断言点全部对齐 design/ui/Agent接入页_原型.html 的 renderCards() 输出结构。
import type React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AgentCard, toolRef } from '../AgentCard.tsx';
import { SEED_AGENTS } from './fixtures.ts';
import type { UiAgentCard } from '../../../types/agentOnboard.ts';

type Over = Partial<React.ComponentProps<typeof AgentCard>>;

function setup(over: Partial<UiAgentCard> = {}, props: Over = {}) {
  const agent = { ...SEED_AGENTS[0], ...over };
  const onToolChange = props.onToolChange ?? (() => {});
  const utils = render(
    <AgentCard
      agent={agent}
      error=""
      testDisabled={agent.circuit === 'OPEN'}
      saveDisabled={false}
      injectVisible={false}
      onToolChange={onToolChange}
      onIsoChange={() => {}}
      onChanChange={() => {}}
      onAct={() => {}}
      onRidClick={() => {}}
      {...props}
    />,
  );
  return { agent, onToolChange, ...utils };
}

test('渲染徽标/指标（设计稿：状态徽标 + 四块真实指标）', () => {
  setup({}, { stats: { tests: 100, passed: 99, avgRtt: 1240, lastTestAt: Date.now(), lastTestOk: true } });
  expect(screen.getAllByText('deepseek harness').length).toBeGreaterThan(0);
  expect(screen.getByText('已安装 · 连通未验证')).toBeInTheDocument();
  expect(document.querySelector('[data-testid="detail-success-deepseek harness"]')?.textContent).toContain('99%');
  expect(document.querySelector('[data-testid="detail-success-deepseek harness"]')?.textContent).toContain('99/100');
  expect(screen.getByText(/ent_001 \/ team_001/)).toBeInTheDocument();
});

test('无 MCP 配置面：显示「仅文案（无 MCP）」，不再报待验证', () => {
  setup({}, { mcpCapable: false });
  expect(screen.getByText('已安装 · 仅文案（无 MCP）')).toBeInTheDocument();
  expect(screen.queryByText('已安装 · 连通未验证')).not.toBeInTheDocument();
  expect(document.body.textContent).toContain('仅文案接入');
});

test('详情栏四动作恒可用：测试接入 / 轮换密钥 / 保存 / 吊销', () => {
  setup({}, { onRevoke: () => {} });
  for (const n of ['测试接入', '轮换密钥', '保存', '吊销']) {
    expect(screen.getByRole('button', { name: n })).toBeInTheDocument();
  }
});

test('tenantOverride：真实租户覆盖种子 tenant 字段', () => {
  setup({}, { tenantOverride: 'ent_999 / team_42' });
  expect(screen.getByText(/ent_999 \/ team_42/)).toBeInTheDocument();
  expect(screen.queryByText(/ent_001 \/ team_001/)).not.toBeInTheDocument();
});

test('tenantOverride 缺省：回退种子 tenant', () => {
  setup();
  expect(screen.getByText(/ent_001 \/ team_001/)).toBeInTheDocument();
});

test('密钥恒脱敏不回显明文（R5）：无逐卡密钥显示统一令牌', () => {
  setup();
  // 夹具里是旧占位串（无真实尾号）→ 如实显示「统一令牌·无逐卡密钥」，不回显占位串/明文
  expect(document.body.textContent).toContain('统一令牌');
  expect(document.body.textContent).toContain('无逐卡密钥');
  expect(document.body.textContent).not.toContain('sk-');
  expect(document.body.textContent).not.toContain('[API_KEY:');
});

test('熔断 OPEN：徽标熔断中 + 降级告警 + 禁测试（R6/5.4）', () => {
  setup({ circuit: 'OPEN', state: 'degraded' });
  expect(screen.getByText('熔断中')).toBeInTheDocument();
  expect(document.querySelector('.af-alert.warn')).toBeTruthy();
  expect(screen.getByRole('button', { name: '测试接入' })).toBeDisabled();
});

test('探测通过率<95% / 平均耗时>5s 告警态', () => {
  setup({}, { stats: { tests: 10, passed: 9, avgRtt: 6000 } });
  expect(document.querySelectorAll('.detail-metrics b.warn').length).toBeGreaterThanOrEqual(2);
});

test('超 90 天未轮换显示告警（真实 lastRotateAt 口径）', () => {
  setup({}, { stats: { tests: 0, passed: 0, lastRotateAt: Date.now() - 92 * 86_400_000 } });
  expect(document.querySelector('.badge.warn')).toBeTruthy();
});

test('工具/隔离/通道开关均带原型 data-* 属性', () => {
  setup();
  expect(document.querySelector('input[data-tool="recall"]')).toBeTruthy();
  expect(document.querySelector('input[data-iso="projShare"]')).toBeTruthy();
  expect(document.querySelector('input[data-chan="webhook"]')).toBeTruthy();
  expect(document.querySelector('[data-act="test"]')).toBeTruthy();
  expect(document.querySelector('[data-mask]')).toBeTruthy();
  expect(document.querySelector('[data-rid]')).toBeTruthy();
});

test('R4 违规：显示 errbox 且禁保存', () => {
  setup({}, { error: 'R4：双通道（Webhook + API 拉取）至少开一，记忆库需可采集（5.1）', saveDisabled: true });
  expect(screen.getByText(/R4：双通道/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '保存' })).toBeDisabled();
});

test('点击开关回调正确工具名（R3 入口）', async () => {
  const calls: string[] = [];
  const { onToolChange } = setup({}, { onToolChange: (t: string) => calls.push(t) });
  await userEvent.click(document.querySelector('input[data-tool="pref"]') as HTMLInputElement);
  expect(onToolChange).toBeDefined();
  expect(calls).toContain('pref');
});

test('toolRef 归一化：布尔 false 提升为对象（真实 BUG 回归）', () => {
  // 原型 Codex 的 tools.pref 就是false；曾因false.on = x 抛
  // "Cannot create property 'on' on boolean 'false'"
  expect(() => { toolRef(false).on = true; }).not.toThrow();
  expect(toolRef(false).on).toBe(false);
  expect(toolRef({ on: true }).on).toBe(true);
});

test('Codex 原样渲染：pref=false 未勾选且不抛错', () => {
  const codex = SEED_AGENTS[2];
  render(
    <AgentCard
      agent={codex}
      error=""
      testDisabled
      saveDisabled={false}
      injectVisible={false}
      onToolChange={() => {}}
      onIsoChange={() => {}}
      onChanChange={() => {}}
      onAct={() => {}}
      onRidClick={() => {}}
    />,
  );
  const pref = document.querySelector('input[data-tool="pref"]') as HTMLInputElement;
  expect(pref.checked).toBe(false);
  expect(screen.getByText('已降级')).toBeInTheDocument();
});