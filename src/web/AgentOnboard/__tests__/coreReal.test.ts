// 效果证据五卡真实聚合 + 接入后端审计统计（真实化单元测试）
import { describe, expect, test } from 'vitest';
import { InMemoryStorage } from '../../../core/memagent/storage.ts';
import type { AuditRecord, Memory } from '../../../core/memagent/types.ts';
import { getOnboardGains } from '../coreOnboard.ts';
import { emptyOnboardGains } from '../../../core/memagent/onboardGains.ts';
import { computeAgentStats, normalizeAgentKey, statsForAgent } from '../useBackendMirror.ts';

function mem(p: Partial<Memory> & Pick<Memory, 'mem_id' | 'project_id'>): Memory {
  return {
    enterprise_id: 'e_demo', team_id: 't_demo', layer: 'L2', content: `mem-${p.mem_id}`,
    category: 'fact', decay_class: 'active', pinned: false, locked: false,
    version: 1, created_at: Date.now(), ...p,
  } as Memory;
}

function audit(action: AuditRecord['action'], detail: Record<string, unknown>, ts = Date.now()): AuditRecord {
  return { request_id: `req_${Math.random().toString(36).slice(2, 8)}`, action, ts, detail };
}

describe('getOnboardGains（效果证据五卡真实聚合）', () => {
  test('空账本 → Token 未采样、其余未取数 + 诚实说明，绝不示例数字', async () => {
    const g = await getOnboardGains(new InMemoryStorage());
    expect(g).toHaveLength(5);
    expect(g[0].big).toBe('未采样');
    expect(g[0].desc).toContain('暂无');
    for (const card of g.slice(1)) {
      expect(card.big).toBe('未取数');
      expect(card.desc).toContain('暂无');
    }
  });

  test('emptyOnboardGains 占位与空账本口径一致（Token 未采样，其余未取数）', () => {
    const g = emptyOnboardGains();
    expect(g).toHaveLength(5);
    expect(g[0].big).toBe('未采样');
    expect(g.slice(1).every((x) => x.big === '未取数')).toBe(true);
  });

  test('Token 节省：真实口径 = 省量 ÷（省量 + 注入），不再拿固定预算硬套', async () => {
    const s = new InMemoryStorage();
    await s.appendAudit(audit('recall', {
      query: 'q1', hits: 3, payload_tokens: 300, injected_tokens: 300, saved_tokens: 700, corpus_tokens: 1000,
    }));
    await s.appendAudit(audit('recall', {
      query: 'q2', hits: 1, payload_tokens: 300, injected_tokens: 300, saved_tokens: 300, corpus_tokens: 1000,
    }));
    const g = await getOnboardGains(s);
    // 省量 1000t /（省量 1000t + 注入 600t）= 62.5%（保留真实小数，不再四舍五入成 63%）
    expect(g[0].big).toBe('62.5%');
    expect(g[0].desc).toContain('2 次召回');
    // 2026-11-16：解释区改说人话，不再渲染「750/1500」这种参数算式，只留真实读数
    expect(g[0].desc).toContain('1,000t');
    expect(g[0].desc).toContain('600t');
    expect(g[0].desc).not.toContain('/1500');
  });

  test('Token 节省：旧账无省量字段 → 未采样（不把缺字段算成 0%）', async () => {
    const s = new InMemoryStorage();
    await s.appendAudit(audit('recall', { query: 'q1', hits: 3, payload_tokens: 750, mems: ['m1', 'm2', 'm3'] }));
    const g = await getOnboardGains(s);
    expect(g[0].big).toBe('未采样');
    expect(g[0].desc).toContain('旧账');
    expect(g[1].big).toBe('3 条命中'); // 记忆命中总量仍照常统计
  });

  test('记忆命中总量：跨会话召回次数与累计命中', async () => {
    const s = new InMemoryStorage();
    await s.appendAudit(audit('recall', { query: 'q1', hits: 3, payload_tokens: 100, mems: ['m1', 'm2', 'm3'] }));
    await s.appendAudit(audit('recall', { query: 'q2', hits: 1, payload_tokens: 100, mems: ['m4'] }));
    const g = await getOnboardGains(s);
    expect(g[1].big).toBe('4 条命中');
    expect(g[1].desc).toContain('2 次');
  });

  test('按项目共享：记忆条数 + 共享项目域数', async () => {
    const s = new InMemoryStorage();
    await s.putMemory(mem({ mem_id: 'm1', project_id: 'P1' }));
    await s.putMemory(mem({ mem_id: 'm2', project_id: 'P1' }));
    await s.putMemory(mem({ mem_id: 'm3', project_id: 'p2' }));
    const g = await getOnboardGains(s);
    expect(g[2].big).toBe('3 条 · 2 域');
  });

  test('模型成本节省：recall 省量 × 参数单价，与召回回显 money 同口径', async () => {
    const s = new InMemoryStorage();
    // 参数快照：单价 ¥2 / 百万预算单位 t（与召回回显 normalizeUnitPrice 同源）
    await s.putMemory(mem({
      mem_id: 'params_1', project_id: 'P_SYSTEM', category: 'preference', user_id: 'system',
      content: 'params:v1:' + JSON.stringify({ cfg: { cost_cny_per_mtok: 2 }, kbs: [], dev: {} }),
    }));
    await s.appendAudit(audit('recall', { query: 'q1', hits: 1, payload_tokens: 300, injected_tokens: 300, saved_tokens: 700, corpus_tokens: 1000 }));
    await s.appendAudit(audit('recall', { query: 'q2', hits: 1, payload_tokens: 300, injected_tokens: 300, saved_tokens: 300, corpus_tokens: 1000 }));
    const g = await getOnboardGains(s);
    // 省量 1000t × ¥2/百万t = ¥0.002（formatCny 小额留 6 位、去尾 0）
    expect(g[4].big).toBe('¥0.002');
    expect(g[4].desc).toContain('2 次召回');
    expect(g[4].desc).toContain('1,000t');
    // 来源标注改成「内核账本 · 按单价折算」这类人话，不再写「recall 省量 × 参数单价」算式
    expect(g[4].src).toContain('内核账本');
    expect(g[4].src).toContain('单价');
  });

  test('模型成本节省：未设单价 → 显示真实省量 t，不编造金额', async () => {
    const s = new InMemoryStorage();
    await s.appendAudit(audit('recall', { query: 'q', hits: 1, payload_tokens: 300, injected_tokens: 300, saved_tokens: 700, corpus_tokens: 1000 }));
    const g = await getOnboardGains(s);
    expect(g[4].big).toBe('700t（未设单价）');
    expect(g[4].big).not.toContain('¥');
    expect(g[4].desc).toContain('不估算');
  });

  test('模型成本节省：账本无 recall → 未取数（不再拿不存在的 llm_proxy 冒充）', async () => {
    const s = new InMemoryStorage();
    await s.appendAudit(audit('llm_proxy', { cost: 0.02 }));
    const g = await getOnboardGains(s);
    expect(g[4].big).toBe('未取数');
  });

  test('五卡解释区一律人话：不出现版本号/口径编号/字段名/单价算式（2026-11-16）', async () => {
    // 用户原话：解释部分禁止出现参数渲染，用大白话和人话。
    // 变异靶点：把任意一条 src 改回「内核账本·实时（19.4）」或 desc 写回 payload/参数单价，本用例必红。
    const PARAM_RENDER = /2\.4\.1|9\.[134]|19\.[48]|payload|project_id|参数单价|反代理|proxy_select_mode|口径/;
    const s = new InMemoryStorage();
    await s.putMemory(mem({ mem_id: 'm1', project_id: 'P1' }));
    await s.appendAudit(audit('recall', {
      query: 'q', hits: 2, payload_tokens: 300, injected_tokens: 300, saved_tokens: 700, corpus_tokens: 1000,
    }));
    const filled = await getOnboardGains(s);
    for (const card of [...filled, ...emptyOnboardGains()]) {
      const text = `${card.title} ${card.desc} ${card.src}`;
      expect(text).not.toMatch(PARAM_RENDER);
      // 真实读数照旧留在卡上，只是换了说法
      expect(card.big.length).toBeGreaterThan(0);
      expect(card.src).toContain('内核账本');
    }
  });

  test('Token 节省为 0 时显示 0%，不显示「-0%」', async () => {
    // 负零是计算痕迹：真实省量为 0（有采样、有注入）→ 比例 0% 照实显示，不写成「-0%」
    const s = new InMemoryStorage();
    await s.appendAudit(audit('recall', {
      query: 'q', hits: 1, payload_tokens: 2000, injected_tokens: 2000, saved_tokens: 0, corpus_tokens: 2000,
    }));
    const g = await getOnboardGains(s);
    expect(g[0].big).toBe('0%');
  });

  test('2026-12-13 口径修正：新卡名 + 虚拟基线明示（变异靶点）', async () => {
    // 变异靶点：把 g2/g3 改回旧名「效率提升 / 跨 Agent 复用」，或删掉 g1/g4 的「假设/虚拟」明示，本用例必红。
    const s = new InMemoryStorage();
    await s.putMemory(mem({ mem_id: 'm1', project_id: 'P1' }));
    await s.appendAudit(audit('recall', {
      query: 'q', hits: 2, payload_tokens: 300, injected_tokens: 300, saved_tokens: 700, corpus_tokens: 1000,
    }));
    const g = await getOnboardGains(s);
    // g2：累计计数，改名「记忆命中总量」，量词统一为「条」，不再是「效率提升」幅度
    expect(g[1].title).toBe('记忆命中总量');
    expect(g[1].big).toContain('条命中');
    expect(g[1].title).not.toContain('效率提升');
    // g3：共享单元是项目，跟 Agent 无关，改名「按项目共享」
    expect(g[2].title).toBe('按项目共享');
    expect(g[2].title).not.toContain('跨 Agent 复用');
    // g1/g4：必须明示省量/金额是「假设整库交付」的虚拟值，避免接近 100% / 虚高金额被当成真实节省
    expect(g[0].desc + g[0].src).toMatch(/假设|虚拟/);
    expect(g[4].desc + g[4].src).toMatch(/假设|虚拟/);
    // 新增的跨 Agent 复用卡：没写来源/调用方时如实「未取数」，绝不拿项目数或记忆数冒充
    expect(g[3].title).toBe('跨 Agent 复用');
    expect(g[3].big).toBe('未取数');
    // 空态占位也用新卡名
    const empty = emptyOnboardGains();
    expect(empty[1].title).toBe('记忆命中总量');
    expect(empty[2].title).toBe('按项目共享');
    // 全卡不得再出现误导性旧口径名称：「跨 Agent 复用」现在是一张真卡（按 Agent 归属实算），
    // 所以只禁「把项目共享说成跨 Agent 复用」——即除这张真卡外，别的卡不许提这个说法
    for (const card of [...g, ...empty]) {
      expect(`${card.title} ${card.desc} ${card.src}`).not.toContain('效率提升');
      if (card.title !== '跨 Agent 复用') {
        expect(`${card.title} ${card.desc} ${card.src}`).not.toContain('跨 Agent 复用');
      }
    }
  });
});

describe('computeAgentStats（接入后端审计 → 每家真实统计）', () => {
  test('test 通过率 + 最近 rotate', () => {
    const now = Date.now();
    const stats = computeAgentStats([
      { ts: now - 3000, action: 'test', agent: 'A', status: 'CONNECTED' },
      { ts: now - 2000, action: 'test', agent: 'A', status: 'DEGRADED' },
      { ts: now - 1000, action: 'rotate', agent: 'A' },
      { ts: now - 500, action: 'configure', agent: 'B' },
      { ts: now - 100, action: 'test', agent: '' }, // 无 agent → 忽略
    ]);
    expect(stats['A']).toMatchObject({ tests: 2, passed: 1, lastTestAt: now - 2000, lastRotateAt: now - 1000 });
    expect(stats['B']).toMatchObject({ tests: 0, passed: 0 });
    expect(stats['']).toBeUndefined();
  });

  test('空审计 → 空对象（UI 显「—」）', () => {
    expect(computeAgentStats([])).toEqual({});
  });

  test('auto_bind（登录自动接入）计入连通成功率；durationMs 聚合平均/最近延时', () => {
    const now = Date.now();
    const stats = computeAgentStats([
      { ts: now - 3000, action: 'auto_bind', agent: 'A', status: 'CONNECTED', result: 'pass', durationMs: 100 },
      { ts: now - 2000, action: 'auto_bind', agent: 'B', status: 'DEGRADED', result: 'fail', durationMs: 300 },
      { ts: now - 1000, action: 'test', agent: 'A', status: 'CONNECTED', result: 'pass', durationMs: 300 },
    ]);
    expect(stats['A']).toMatchObject({ tests: 2, passed: 2, lastTestAt: now - 1000, avgRtt: 200, lastRtt: 300 });
    expect(stats['B']).toMatchObject({ tests: 1, passed: 0, lastTestAt: now - 2000, avgRtt: 300, lastRtt: 300 });
  });

  test('旧审计无 durationMs → 成功率照常，延时保持「—」（不伪造耗时）', () => {
    const now = Date.now();
    const stats = computeAgentStats([
      { ts: now - 1000, action: 'test', agent: 'A', status: 'CONNECTED', result: 'pass' },
    ]);
    expect(stats['A']).toMatchObject({ tests: 1, passed: 1, lastTestAt: now - 1000 });
    expect(stats['A'].avgRtt).toBeUndefined();
  });

  test('审计不可读时用 /agents lastTest 兜底：接入后仍有真实成功率/延时', () => {
    const now = Date.now();
    const stats = computeAgentStats([], [
      {
        agent_name: 'Claude Code', priority: 'P1', status: 'CONNECTED', circuit: 'CLOSED',
        lastTest: { ok: true, reason: '命中安装证据（cli）', at: now - 500, durationMs: 1201 },
        keyRotatedAt: now - 9000,
      },
      // 无拨测样本：仍建条目（0 样本），UI 可解释为「暂无连通样本」而不是一直加载
      { agent_name: 'Codex', priority: 'P2', status: 'CONFIGURED', circuit: 'CLOSED' },
    ]);
    expect(stats['Claude Code']).toMatchObject({
      tests: 1, passed: 1, lastTestAt: now - 500, avgRtt: 1201, lastRtt: 1201, lastRotateAt: now - 9000,
    });
    expect(stats['Codex']).toMatchObject({ tests: 0, passed: 0 });
  });

  test('审计有记录时不重复计卡片 lastTest（审计为准）；最近时间取更晚真实拨测', () => {
    const now = Date.now();
    const stats = computeAgentStats(
      [{ ts: now - 1000, action: 'auto_bind', agent: 'A', status: 'CONNECTED', result: 'pass', durationMs: 300 }],
      [{ agent_name: 'A', priority: 'P0', status: 'CONNECTED', circuit: 'CLOSED', lastTest: { ok: true, reason: '', at: now - 200, durationMs: 400 } }],
    );
    expect(stats['A']).toMatchObject({ tests: 1, passed: 1, lastTestAt: now - 200, avgRtt: 300 });
  });

  test('旧版 auto_bind 无 status/result：不计入分母（不把历史绑定算成失败），可用 lastTest 补 1 个样本', () => {
    const now = Date.now();
    const legacyOnly = computeAgentStats([
      { ts: now - 2000, action: 'auto_bind', agent: 'deepseek harness' },
    ]);
    expect(legacyOnly['deepseek harness']).toMatchObject({ tests: 0, passed: 0, lastTestAt: now - 2000 });

    const topped = computeAgentStats(
      [{ ts: now - 2000, action: 'auto_bind', agent: 'deepseek harness' }],
      [{
        agent_name: 'deepseek harness', priority: 'P0', status: 'CONNECTED', circuit: 'CLOSED',
        lastTest: { ok: true, reason: '命中安装证据', at: now - 500, durationMs: 1180 },
      }],
    );
    expect(topped['deepseek harness']).toMatchObject({
      tests: 1, passed: 1, lastTestAt: now - 500, avgRtt: 1180, lastRtt: 1180,
    });
  });

  test('Agent 名归一化：大小写/空白不同也不丢指标，卡片展示名优先', () => {
    const now = Date.now();
    const stats = computeAgentStats(
      [
        { ts: now - 2000, action: 'test', agent: 'deepseek harness', status: 'CONNECTED', result: 'pass', durationMs: 200 },
        { ts: now - 1000, action: 'auto_bind', agent: 'DeepSeek  Harness', status: 'CONNECTED', result: 'pass', durationMs: 400 },
      ],
      [{ agent_name: 'DeepSeek Harness', priority: 'P0', status: 'CONNECTED', circuit: 'CLOSED' }],
    );
    expect(Object.keys(stats)).toEqual(['DeepSeek Harness']);
    expect(stats['DeepSeek Harness']).toMatchObject({
      tests: 2, passed: 2, lastTestAt: now - 1000, avgRtt: 300, lastRtt: 400,
    });
    expect(normalizeAgentKey(' DeepSeek   Harness ')).toBe('deepseek harness');
    expect(statsForAgent(stats, 'deepseek harness')).toEqual(stats['DeepSeek Harness']);
    expect(statsForAgent(stats, 'missing')).toBeUndefined();
  });

  test('审计样本都缺 durationMs：用卡片 lastTest 真实耗时补延时（不增加尝试次数）', () => {
    const now = Date.now();
    const stats = computeAgentStats(
      [{ ts: now - 1000, action: 'test', agent: 'A', status: 'CONNECTED', result: 'pass' }],
      [{ agent_name: 'A', priority: 'P0', status: 'CONNECTED', circuit: 'CLOSED', lastTest: { ok: true, reason: '', at: now - 200, durationMs: 900 } }],
    );
    expect(stats['A']).toMatchObject({
      tests: 1, passed: 1, lastTestAt: now - 200, avgRtt: 900, lastRtt: 900,
    });
  });
});
