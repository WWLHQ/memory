// 批次 B/C/D：growth_evolve 编排 + 一键采纳 + 场景画像 + 卡片进化行（纯函数与编排契约）
import { describe, expect, it } from 'vitest';
import { DEFAULT_RECALL_WEIGHTS, normalizeGrowthConfig, type EvolutionConfig, type GrowthConfig } from '../../../shared/growthConfig.ts';
import { InMemoryStorage } from '../storage.ts';
import { growthConfigFromLedger, saveGrowthConfigToLedger } from '../paramsSnapshot.ts';
import { adoptSuggestedRecallWeights } from '../evolution/loop.ts';
import { previewRecallWeights } from '../evolution/recallPreview.ts';
import { buildSceneProfile } from '../evolution/sceneProfile.ts';
import { growthCardSummary, runGrowthEvolveTool } from '../mcpGrowthTools.ts';
import { historyMemories } from '../evolution/versioning.ts';
import type { AuditRecord, Memory } from '../types.ts';

const NOW = 1_700_000_000_000;
const DAY = 24 * 3600 * 1000;

function makeCfg(patch: (ev: EvolutionConfig) => void): GrowthConfig {
  const base = normalizeGrowthConfig(null);
  const ev: EvolutionConfig = {
    ...base.evolution,
    window: { ...base.evolution.window },
    min_samples: { ...base.evolution.min_samples },
    rollback: { ...base.evolution.rollback },
    guard: { ...base.evolution.guard },
  };
  patch(ev);
  return { ...base, evolution: ev };
}

async function seedConfig(storage: InMemoryStorage, patch: (ev: EvolutionConfig) => void): Promise<GrowthConfig> {
  const cfg = makeCfg(patch);
  await saveGrowthConfigToLedger(storage, cfg, { requestId: 'seed', form: 'desktop' });
  return cfg;
}

/** LOOSE：最小样本 1、护栏放宽、回诊放宽（与 evolutionLoop.test.ts 同口径） */
const LOOSE = (ev: EvolutionConfig): void => {
  ev.min_samples.recall_count = 1;
  ev.guard.max_step = 0.20;
  ev.guard.max_drift = 0.50;
  ev.rollback.after_days = 7;
  ev.rollback.min_recalls = 0;
  ev.rollback.max_drop = 0.03;
};

/** 一条护栏可过的建议（每维步长 ≤0.05、漂移 ≤0.15，同守默认护栏） */
const SUGGEST_TO = { w_f: 0.38, w_i: 0.30, w_c: 0.13, w_a: 0.19 };

async function seedSuggestion(storage: InMemoryStorage, ts = NOW - 1000, withEval = true): Promise<void> {
  await storage.appendAudit({
    request_id: 'sug_1', action: 'growth_op', ts, project_id: 'P_SYSTEM',
    detail: {
      phase: 'evolution', event: 'suggest_recall_weights', family: 'recall_weights',
      status: 'suggested', applied: false,
      from: DEFAULT_RECALL_WEIGHTS, to: SUGGEST_TO,
      ...(withEval ? { eval: { status: 'suggest', meanTo: 0.62, reason: 'NDCG 提升 0.012' } } : {}),
      reason: 'NDCG 提升 0.012（mode=suggest：只产建议，未写配置）',
    },
  });
}

describe('批次 B：growthCardSummary（卡片进化行，纯函数）', () => {
  it('默认配置：模式 auto ｜ 暂无评估记录；growth_op 有建议 → 已产建议待采纳', () => {
    const row = growthCardSummary([], [], NOW);
    expect(row.label).toBe('进化');
    expect(row.value).toContain('模式 auto');
    expect(row.value).toContain('暂无评估记录');

    const audits = [{
      request_id: 'g1', action: 'growth_op' as const, ts: NOW, project_id: 'P_SYSTEM',
      detail: { phase: 'evolution', family: 'recall_weights', event: 'suggest_recall_weights', status: 'suggested' },
    }];
    const row2 = growthCardSummary([], audits, NOW);
    expect(row2.value).toContain('已产建议待采纳');
  });

  it('近 7 天 reject_downgrade → 计入降档数；窗口外不计', () => {
    const mk = (ts: number) => ({
      request_id: `d_${ts}`, action: 'growth_op' as const, ts, project_id: 'P_SYSTEM',
      detail: { entry: { event: 'reject_downgrade', payload: '{"mem_id":"mem_1"}' } },
    });
    const audits = [mk(NOW - DAY), mk(NOW - 8 * DAY)];
    const row = growthCardSummary([], audits, NOW);
    expect(row.value).toContain('近 7 天反馈降档 1 条');
  });

  it('mode=off 如实显示（不伪装成 suggest）', () => {
    const mem: Memory = {
      mem_id: 'growth_off', project_id: 'P_SYSTEM', user_id: 'system', enterprise_id: '', team_id: '',
      category: 'preference', layer: 'L2', content: `growth:v1:${JSON.stringify({
        ...normalizeGrowthConfig(null), evolution: { ...normalizeGrowthConfig(null).evolution, mode: 'off' },
      })}`, decay_class: 'hot', pinned: true, locked: false, version: 1, created_at: NOW, updated_at: NOW,
    };
    const row = growthCardSummary([mem], [], NOW);
    expect(row.value).toContain('模式 off');
  });
});

describe('批次 C1：adoptSuggestedRecallWeights（一键采纳）', () => {
  it('无建议审计 → applied:false 且不写配置；mode=off → 明确拒绝', async () => {
    const s1 = new InMemoryStorage();
    await seedConfig(s1, LOOSE);
    const r1 = await adoptSuggestedRecallWeights(s1, { requestId: 'adopt_1', form: 'desktop', now: NOW });
    expect(r1.applied).toBe(false);
    expect(r1.reason).toContain('没有可采纳的建议');

    const s2 = new InMemoryStorage();
    await seedConfig(s2, (ev) => { ev.mode = 'off'; });
    await seedSuggestion(s2);
    const r2 = await adoptSuggestedRecallWeights(s2, { requestId: 'adopt_2', form: 'desktop', now: NOW });
    expect(r2.applied).toBe(false);
    expect(r2.reason).toContain('off');
  });

  it('建议真实存在 + 护栏过 → applied:true：growth:v1 更新、历史留存、审计 adopted_via=manual、挂回诊计划', async () => {
    const storage = new InMemoryStorage();
    await seedConfig(storage, LOOSE);
    await seedSuggestion(storage);
    const r = await adoptSuggestedRecallWeights(storage, { requestId: 'adopt_ok', form: 'desktop', now: NOW });
    expect(r.applied).toBe(true);
    expect(r.to).toEqual(SUGGEST_TO);
    expect(r.history_saved).toBe(true);

    const cfg = growthConfigFromLedger(await storage.listMemories({}));
    expect(cfg.recall_weights).toEqual(SUGGEST_TO);
    expect(historyMemories(await storage.listMemories({})).length).toBeGreaterThan(0);

    const adopted = (await storage.queryAudit({ action: 'growth_op' }))
      .filter((a) => (a.detail as { event?: unknown }).event === 'adopted');
    expect(adopted).toHaveLength(1);
    const d = adopted[0].detail as { adopted_via?: unknown; rollback_plan?: unknown; reason?: unknown };
    expect(d.adopted_via).toBe('manual');
    expect(d.rollback_plan).toBeTruthy(); // 建议带 eval.meanTo → 挂回诊计划
    expect(String(d.reason)).toContain('一键采纳');
  });

  it('建议审计无 eval 基线 → 采纳成功但不挂回诊计划（诚实标注，不猜 baseline）', async () => {
    const storage = new InMemoryStorage();
    await seedConfig(storage, LOOSE);
    await seedSuggestion(storage, NOW - 1000, false);
    const r = await adoptSuggestedRecallWeights(storage, { requestId: 'adopt_noeval', form: 'desktop', now: NOW });
    expect(r.applied).toBe(true);
    const adopted = (await storage.queryAudit({ action: 'growth_op' }))
      .filter((a) => (a.detail as { event?: unknown }).event === 'adopted');
    expect((adopted[0].detail as { rollback_plan?: unknown }).rollback_plan).toBeUndefined();
    expect(r.reason).toContain('未挂回诊计划');
  });

  it('采纳计入冷却期：采纳后再采纳（即使有新建议）→ 护栏拒绝', async () => {
    const storage = new InMemoryStorage();
    await seedConfig(storage, LOOSE);
    await seedSuggestion(storage);
    const first = await adoptSuggestedRecallWeights(storage, { requestId: 'adopt_a', form: 'desktop', now: NOW });
    expect(first.applied).toBe(true);
    await seedSuggestion(storage, NOW + 1000); // 新建议
    const second = await adoptSuggestedRecallWeights(storage, { requestId: 'adopt_b', form: 'desktop', now: NOW + 2000 });
    expect(second.applied).toBe(false);
    expect(second.reason).toContain('护栏未通过');
  });
});

describe('批次 D：buildSceneProfile（场景画像，纯函数）', () => {
  const recall = (ts: number, scene: string, hitKeywords?: string[]) => ({
    request_id: `r_${ts}_${scene}`, action: 'recall' as const, ts, project_id: 'P1',
    detail: { scene, ...(hitKeywords ? { hit_keywords: hitKeywords } : {}) },
  });

  it('按 scene 聚合：次数/占比/最近时间/Top 词降序；dominant_scene 取次数最多', () => {
    const audits = [
      recall(NOW - 1000, 'default', ['打包', '端口']),
      recall(NOW - 2000, 'default', ['打包', '门禁']),
      recall(NOW - 3000, 'task_start', ['批次']),
      recall(NOW - 8 * DAY, 'critical', ['旧窗口不计']),
    ];
    const p = buildSceneProfile(audits, NOW, 7);
    expect(p.total_recalls).toBe(3);
    expect(p.dominant_scene).toBe('default');
    expect(p.scenes[0]).toMatchObject({ scene: 'default', count: 2, share: 0.667 });
    expect(p.scenes[0].top_terms).toEqual(['打包', '端口', '门禁']); // 并列词按 localeCompare 决胜
    expect(p.scenes.find((s) => s.scene === 'critical')).toBeUndefined(); // 窗口外不计
    expect(p.note).toContain('不落库');
  });

  it('无审计 → 全零诚实（total 0、scenes 空、dominant null、share 0）', () => {
    const p = buildSceneProfile([], NOW, 30);
    expect(p.total_recalls).toBe(0);
    expect(p.scenes).toEqual([]);
    expect(p.dominant_scene).toBeNull();
  });

  it('审计缺 hit_keywords → top_terms 空数组（不编造）；缺 scene 归 default', () => {
    const audits = [
      { request_id: 'r1', action: 'recall' as const, ts: NOW - 500, project_id: 'P1', detail: {} },
      { request_id: 'r2', action: 'recall' as const, ts: NOW - 600, project_id: 'P1', detail: { scene: 'default' } },
    ];
    const p = buildSceneProfile(audits, NOW, 7);
    expect(p.scenes[0].top_terms).toEqual([]);
    expect(p.scenes[0].count).toBe(2);
  });
});

describe('批次 B/C/D：runGrowthEvolveTool（MCP 编排）', () => {
  it('action 非法 / profile 窗口越界 / policy enabled 非布尔 → McpToolError', async () => {
    const storage = new InMemoryStorage();
    await seedConfig(storage, LOOSE);
    for (const bad of [
      { action: 'bogus' },
      { action: 'profile', window_days: 0 },
      { action: 'profile', window_days: 366 },
      { action: 'policy', enabled: 'yes' },
      { action: 'policy', enabled: true, window_days: 0 },
      { action: 'policy', enabled: true, reject_downgrade_threshold: 99 },
    ]) {
      await expect(runGrowthEvolveTool(storage, bad, { form: 'desktop', now: NOW })).rejects.toThrow();
    }
  });

  it('status：返回模式/权重/最近评估/待采纳建议（只读，不写审计）', async () => {
    const storage = new InMemoryStorage();
    await seedConfig(storage, LOOSE);
    await seedSuggestion(storage);
    const before = (await storage.queryAudit({})).length;
    const r = await runGrowthEvolveTool(storage, { action: 'status' }, { form: 'desktop', now: NOW });
    expect(r.action).toBe('status');
    expect(r.mode).toBe('auto');
    expect(r.weights).toEqual({ ...DEFAULT_RECALL_WEIGHTS });
    expect(r.latest_eval?.event).toBe('suggest_recall_weights');
    expect(r.suggestion?.to).toEqual(SUGGEST_TO);
    expect((await storage.queryAudit({})).length).toBe(before); // 只读
  });

  it('adopt：经编排层采纳成功（与 loop 直调同一链路）', async () => {
    const storage = new InMemoryStorage();
    await seedConfig(storage, LOOSE);
    await seedSuggestion(storage);
    const r = await runGrowthEvolveTool(storage, { action: 'adopt' }, { form: 'desktop', now: NOW });
    expect(r.applied).toBe(true);
    expect(r.to).toEqual(SUGGEST_TO);
    const cfg = growthConfigFromLedger(await storage.listMemories({}));
    expect(cfg.recall_weights).toEqual(SUGGEST_TO);
  });

  it('adopt family=mode_dispatch：分流建议落库；status 回放建议与基线来源；family 非法 → McpToolError', async () => {
    const storage = new InMemoryStorage();
    await seedConfig(storage, LOOSE); // 默认 suggest（可采纳，但不自动写）
    await storage.appendAudit({
      request_id: 'sug_dp', action: 'growth_op', ts: NOW - 1000, project_id: 'P_SYSTEM',
      detail: {
        phase: 'evolution', event: 'suggest_mode_dispatch', family: 'mode_dispatch',
        applied: false, status: 'suggested',
        dispatch: {
          family: 'mode_dispatch', target_mode: 'fact_first', action: 'remove_words',
          changed: [{ from: ['报错', '核对', '验证', '是否'], to: ['报错', '验证', '是否'] }],
          reason: 'fact_first 的 2 条负样本中有 2 条由「核对」触发，建议删该词',
          sample_request_ids: ['n1', 'n2'],
        },
        reason: '只产建议，未写配置',
      },
    });

    const st = await runGrowthEvolveTool(storage, { action: 'status' }, { form: 'desktop', now: NOW });
    expect(st.dispatch_suggestion?.dispatch.target_mode).toBe('fact_first');
    expect(st.dispatch_baseline).toBe('kernel'); // 账本尚无快照

    const r = await runGrowthEvolveTool(storage, { action: 'adopt', family: 'mode_dispatch' }, { form: 'desktop', now: NOW });
    expect(r.family).toBe('mode_dispatch');
    expect(r.applied).toBe(true);
    expect(r.baseline_source).toBe('kernel');
    const cfg = growthConfigFromLedger(await storage.listMemories({}));
    expect(cfg.mode_dispatch?.feature_words.fact_first.words).toEqual(['报错', '验证', '是否']);
    // 采纳后 status 的基线来源变账本
    const st2 = await runGrowthEvolveTool(storage, { action: 'status' }, { form: 'desktop', now: NOW });
    expect(st2.dispatch_baseline).toBe('ledger');

    await expect(
      runGrowthEvolveTool(storage, { action: 'adopt', family: 'dedup_weights' }, { form: 'desktop', now: NOW }),
    ).rejects.toThrow();
  });

  it('profile：返回窗口内场景画像（真实审计聚合）', async () => {
    const storage = new InMemoryStorage();
    await storage.appendAudit({
      request_id: 'pr_1', action: 'recall', ts: NOW - 1000, project_id: 'P1',
      detail: { scene: 'default', hit_keywords: ['打包'] },
    });
    const r = await runGrowthEvolveTool(storage, { action: 'profile', window_days: 7 }, { form: 'desktop', now: NOW });
    expect(r.profile?.total_recalls).toBe(1);
    expect(r.profile?.dominant_scene).toBe('default');
    expect(r.profile?.scenes[0].top_terms).toEqual(['打包']);
  });

  it('policy：启用降档 → growth:v1 更新 + growth_op 审计留痕；停用回默认关闭口径', async () => {
    const storage = new InMemoryStorage();
    await seedConfig(storage, LOOSE);
    const on = await runGrowthEvolveTool(storage, { action: 'policy', enabled: true, window_days: 14, reject_downgrade_threshold: 2 }, { form: 'desktop', now: NOW });
    expect(on.applied).toBe(true);
    expect(on.feedback_policy).toEqual({ enabled: true, window_days: 14, reject_downgrade_threshold: 2, auto_mode: 'active' });
    let cfg = growthConfigFromLedger(await storage.listMemories({}));
    expect(cfg.feedback_policy.enabled).toBe(true);

    const off = await runGrowthEvolveTool(storage, { action: 'policy', enabled: false }, { form: 'desktop', now: NOW + 1000 });
    expect(off.feedback_policy?.enabled).toBe(false);
    cfg = growthConfigFromLedger(await storage.listMemories({}));
    expect(cfg.feedback_policy.enabled).toBe(false);
    const saved = (await storage.queryAudit({ action: 'growth_op' }))
      .filter((a) => (a.detail as { event?: unknown }).event === 'policy_saved');
    expect(saved).toHaveLength(2);
  });

  it('rollback：family 必填仅 mode_dispatch；无计划 → none（只读不写审计）', async () => {
    const storage = new InMemoryStorage();
    await seedConfig(storage, LOOSE);
    const before = (await storage.queryAudit({})).length;
    await expect(runGrowthEvolveTool(storage, { action: 'rollback' }, { form: 'desktop', now: NOW }))
      .rejects.toThrow('仅支持 family=mode_dispatch');
    await expect(runGrowthEvolveTool(storage, { action: 'rollback', family: 'recall_weights' }, { form: 'desktop', now: NOW }))
      .rejects.toThrow('仅支持 family=mode_dispatch');
    await expect(runGrowthEvolveTool(storage, { action: 'rollback', family: 'mode_dispatch', force: 'yes' }, { form: 'desktop', now: NOW }))
      .rejects.toThrow('force 须为布尔值');
    const r = await runGrowthEvolveTool(storage, { action: 'rollback', family: 'mode_dispatch', force: true }, { form: 'desktop', now: NOW });
    expect(r.rollback?.status).toBe('none');
    expect((await storage.queryAudit({})).length).toBe(before);
  });
});

describe('OPT-5：建议 TTL + 采纳预估（growth_evolve 编排）', () => {
  const ADMIN = { user_id: 'u1', team_id: 't1', enterprise_id: 'e1', scope_project_ids: ['*'], is_admin: true };
  const MEMBER = { user_id: 'u2', team_id: 't1', enterprise_id: 'e1', scope_project_ids: ['P1'], is_admin: false };
  /** LOOSE + 最小带标签样本 1（preview 预估可用） */
  const LOOSE_T = (ev: EvolutionConfig): void => {
    LOOSE(ev);
    ev.min_samples.recall_tagged = 1;
  };
  /** tuple = [mem_id, rel, f, imp, conf, boost]；与 recallPreview.test.ts 同一 fixture */
  const ROWS: Array<[string, number, number, number, number, number]> = [
    ['m1', 0.62, 0.8, 0.1, 0.0, 0],
    ['m2', 0.58, 0.5, 0.5, 0.0, 0],
    ['m3', 0.60, 0.1, 0.9, 0.6, 0],
  ];

  function recallAudit(requestId: string, ts: number, rows: unknown): AuditRecord {
    return { request_id: requestId, action: 'recall', ts, project_id: 'P1', detail: { mems_detail: rows } } as unknown as AuditRecord;
  }
  function feedbackAudit(recallId: string, memId: string, verdict: 'confirm' | 'reject'): AuditRecord {
    return {
      request_id: `fb_${recallId}_${memId}`, action: 'recall_feedback', ts: NOW, project_id: 'P1',
      detail: { recall_id: recallId, mem_id: memId, verdict },
    } as unknown as AuditRecord;
  }

  it('AC-OPT5-1：建议 15 天前产出（TTL 14）→ status.expired=true；adopt 拒绝 suggestion_expired + adopt_rejected 审计；配置不变', async () => {
    const storage = new InMemoryStorage();
    await seedConfig(storage, LOOSE);
    await seedSuggestion(storage, NOW - 15 * DAY);
    const st = await runGrowthEvolveTool(storage, { action: 'status' }, { form: 'desktop', now: NOW });
    expect(st.suggestion?.expired).toBe(true);
    expect(st.suggestion?.days_left).toBe(0);
    expect(st.suggestion?.ttl_days).toBe(14);

    const cfgBefore = growthConfigFromLedger(await storage.listMemories({}));
    const r = await runGrowthEvolveTool(storage, { action: 'adopt' }, { form: 'desktop', now: NOW });
    expect(r.applied).toBe(false);
    expect(r.reason).toBe('suggestion_expired');
    expect(r.expired).toBe(true);
    expect(r.ttl_days).toBe(14);
    expect(r.from).toEqual({ ...DEFAULT_RECALL_WEIGHTS });
    const rejected = (await storage.queryAudit({ action: 'growth_op' }))
      .filter((a) => (a.detail as { event?: unknown }).event === 'adopt_rejected');
    expect(rejected).toHaveLength(1);
    const d = rejected[0].detail as { forced?: boolean; applied?: boolean; from?: unknown };
    expect(d.forced).toBe(false);
    expect(d.applied).toBe(false);
    expect(d.from).toEqual({ ...DEFAULT_RECALL_WEIGHTS });
    // 配置未变、没有 adopted 审计
    expect(growthConfigFromLedger(await storage.listMemories({})).recall_weights).toEqual(cfgBefore.recall_weights);
    expect((await storage.queryAudit({ action: 'growth_op' }))
      .filter((a) => (a.detail as { event?: unknown }).event === 'adopted')).toHaveLength(0);
  });

  it('AC-OPT5-2：force:true 越过过期门 → 采纳成功且审计 forced:true；护栏不受 force 影响（步长超限照拒）', async () => {
    const storage = new InMemoryStorage();
    await seedConfig(storage, LOOSE);
    await seedSuggestion(storage, NOW - 15 * DAY);
    const r = await runGrowthEvolveTool(storage, { action: 'adopt', force: true }, { form: 'desktop', now: NOW });
    expect(r.applied).toBe(true);
    expect(r.forced).toBe(true);
    expect(growthConfigFromLedger(await storage.listMemories({})).recall_weights).toEqual(SUGGEST_TO);
    const adopted = (await storage.queryAudit({ action: 'growth_op' }))
      .filter((a) => (a.detail as { event?: unknown }).event === 'adopted');
    expect(adopted).toHaveLength(1);
    expect((adopted[0].detail as { forced?: unknown }).forced).toBe(true);

    // force 只越「过期」这一道：护栏（步长 0.5 > 0.20）照样拒绝
    const storage2 = new InMemoryStorage();
    await seedConfig(storage2, LOOSE);
    await storage2.appendAudit({
      request_id: 'sug_big', action: 'growth_op', ts: NOW - 15 * DAY, project_id: 'P_SYSTEM',
      detail: {
        phase: 'evolution', event: 'suggest_recall_weights', family: 'recall_weights', status: 'suggested', applied: false,
        from: DEFAULT_RECALL_WEIGHTS, to: { w_f: 0.9, w_i: 0.05, w_c: 0.03, w_a: 0.02 },
        reason: '步长超限的建议',
      },
    });
    const r2 = await runGrowthEvolveTool(storage2, { action: 'adopt', force: true }, { form: 'desktop', now: NOW });
    expect(r2.applied).toBe(false);
    expect(r2.reason).toContain('护栏');
  });

  it('adopt force 非布尔 → McpToolError；无建议时 force 无意义（走原「没有可采纳的建议」拒绝）', async () => {
    const storage = new InMemoryStorage();
    await seedConfig(storage, LOOSE);
    await expect(runGrowthEvolveTool(storage, { action: 'adopt', force: 'yes' }, { form: 'desktop', now: NOW }))
      .rejects.toThrow('force 须为布尔值');
    const r = await runGrowthEvolveTool(storage, { action: 'adopt', force: true }, { form: 'desktop', now: NOW });
    expect(r.applied).toBe(false);
    expect(r.reason).toContain('没有可采纳的建议');
  });

  it('AC-OPT5-3/4：preview 只读（配置快照深度相等）+ 恰好一条 preview 审计；结果与纯函数直调逐字一致', async () => {
    const storage = new InMemoryStorage();
    await seedConfig(storage, LOOSE_T);
    // current 权重写入账本（preview 从账本读现行权重，建议 to=SUGGEST_TO 作为 proposed）
    const cfg0 = growthConfigFromLedger(await storage.listMemories({}));
    const CURRENT = { w_f: 0.6, w_i: 0.3, w_c: 0.1, w_a: 0.0 };
    await saveGrowthConfigToLedger(storage, { ...cfg0, recall_weights: CURRENT }, { requestId: 'w1', form: 'desktop' });
    await seedSuggestion(storage);
    await storage.appendAudit(recallAudit('rec_1', NOW - DAY, ROWS));
    await storage.appendAudit(feedbackAudit('rec_1', 'm3', 'confirm'));

    const cfgBefore = growthConfigFromLedger(await storage.listMemories({}));
    const beforeAudits = (await storage.queryAudit({})).length;
    const r = await runGrowthEvolveTool(storage, { action: 'preview' }, { form: 'desktop', now: NOW });
    // 只读：配置深度不变；只多一条 preview 审计
    expect(growthConfigFromLedger(await storage.listMemories({}))).toEqual(cfgBefore);
    const growthOps = (await storage.queryAudit({ action: 'growth_op' }))
      .filter((a) => (a.detail as { event?: unknown }).event === 'preview');
    expect((await storage.queryAudit({})).length).toBe(beforeAudits + 1);
    expect(growthOps).toHaveLength(1);
    expect((growthOps[0].detail as { applied?: boolean }).applied).toBe(false);

    // 与纯函数直调同一输入 → 逐字一致（同源，不另算一套）
    const expected = previewRecallWeights({
      recallAudits: [recallAudit('rec_1', NOW - DAY, ROWS)],
      feedbackAudits: [feedbackAudit('rec_1', 'm3', 'confirm')],
      current: CURRENT, proposed: SUGGEST_TO,
      windowDays: 30, now: NOW, minTagged: 1,
    });
    expect(r.preview).toEqual(expected);
    expect(r.preview?.metric).toBe('ndcg10');
    expect(r.preview?.samples).toBe(1);
    expect(r.preview?.labels).toBe(1);
  });

  it('AC-OPT5-5：无强标签 → metric=rank_churn 且 NDCG 三项 null；样本 0 → insufficient', async () => {
    const storage = new InMemoryStorage();
    await seedConfig(storage, LOOSE_T);
    // current 与 proposed 取 recallPreview.test.ts 的同一对手算权重（换权重必换榜，churn=1）
    const cfg0 = growthConfigFromLedger(await storage.listMemories({}));
    await saveGrowthConfigToLedger(storage, { ...cfg0, recall_weights: { w_f: 0.6, w_i: 0.3, w_c: 0.1, w_a: 0.0 } }, { requestId: 'w1', form: 'desktop' });
    await storage.appendAudit({
      request_id: 'sug_flip', action: 'growth_op', ts: NOW - 1000, project_id: 'P_SYSTEM',
      detail: {
        phase: 'evolution', event: 'suggest_recall_weights', family: 'recall_weights', status: 'suggested', applied: false,
        from: { w_f: 0.6, w_i: 0.3, w_c: 0.1, w_a: 0.0 }, to: { w_f: 0.1, w_i: 0.4, w_c: 0.5, w_a: 0.0 },
        reason: '换榜建议',
      },
    });
    await storage.appendAudit(recallAudit('rec_1', NOW - DAY, ROWS));
    const r = await runGrowthEvolveTool(storage, { action: 'preview' }, { form: 'desktop', now: NOW });
    expect(r.preview?.metric).toBe('rank_churn');
    expect(r.preview?.current).toBeNull();
    expect(r.preview?.proposed).toBeNull();
    expect(r.preview?.delta).toBeNull();
    expect(r.preview?.rank_churn).toBe(1);

    const storage2 = new InMemoryStorage();
    await seedConfig(storage2, LOOSE_T);
    await seedSuggestion(storage2);
    const r2 = await runGrowthEvolveTool(storage2, { action: 'preview' }, { form: 'desktop', now: NOW });
    expect(r2.preview?.insufficient).toBe(true);
    expect(r2.preview?.samples).toBe(0);
  });

  it('AC-OPT5-7：非管理员 preview → 明确拒绝且零审计写入', async () => {
    const storage = new InMemoryStorage();
    await seedConfig(storage, LOOSE_T);
    await seedSuggestion(storage);
    await storage.appendAudit(recallAudit('rec_1', NOW - DAY, ROWS));
    const before = (await storage.queryAudit({})).length;
    await expect(runGrowthEvolveTool(storage, { action: 'preview' }, { form: 'desktop', now: NOW, account: MEMBER }))
      .rejects.toThrow('仅管理员');
    expect((await storage.queryAudit({})).length).toBe(before);
    // admin 可用
    const r = await runGrowthEvolveTool(storage, { action: 'preview' }, { form: 'desktop', now: NOW, account: ADMIN });
    expect(r.preview?.samples).toBe(1);
  });

  it('AC-OPT5-6：旧账本 evolution 缺 suggestion_ttl_days → 取 14、其余字段不回退；window_days 越界拒绝', async () => {
    const storage = new InMemoryStorage();
    const base = normalizeGrowthConfig(null);
    const oldEv = { ...base.evolution } as unknown as Record<string, unknown>;
    delete oldEv.suggestion_ttl_days;
    await storage.putMemory({
      mem_id: 'growth_old', project_id: 'P_SYSTEM', user_id: 'system', enterprise_id: '', team_id: '',
      category: 'preference', layer: 'L2',
      content: `growth:v1:${JSON.stringify({ ...base, evolution: oldEv })}`,
      decay_class: 'hot', pinned: true, locked: false, version: 1, created_at: NOW, updated_at: NOW,
    } as Memory);
    await seedSuggestion(storage, NOW - 15 * DAY);
    const r = await runGrowthEvolveTool(storage, { action: 'status' }, { form: 'desktop', now: NOW });
    expect(r.suggestion_ttl_days).toBe(14);
    expect(r.suggestion?.expired).toBe(true); // 用 14 算过期，不用 0/∞ 冒充
    expect(r.mode).toBe('auto'); // M-OPT5-5：新键缺失不把整块打回默认（2026-12-09 默认档已改 auto）

    await expect(runGrowthEvolveTool(storage, { action: 'preview', window_days: 0 }, { form: 'desktop', now: NOW, account: ADMIN }))
      .rejects.toThrow('window_days');
    await expect(runGrowthEvolveTool(storage, { action: 'preview', window_days: 91 }, { form: 'desktop', now: NOW, account: ADMIN }))
      .rejects.toThrow('window_days');
  });
});
