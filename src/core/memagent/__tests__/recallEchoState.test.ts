// ECHO-LOOP v2 · E3：六态回显判定 + glance-v2 文案 + classic 逐字不变（V2-4 / V2-12）
import { describe, expect, it } from 'vitest';
import type { Hit, Memory, RecallResult } from '../types.ts';
import {
  ECHO_STALE_IDLE_DAYS, classifyEchoState, echoStateSuffix, withEchoDegradedNote,
} from '../recallEchoState.ts';
import {
  buildRecallEchoSnapshot, buildRecallDetailPage, buildRecallHint, rollupRecalls, type BuildRecallHintOpts,
} from '../recallInsight.ts';
import { runRecallTool } from '../mcpRecall.ts';
import { createMemAgent } from '../agent.ts';
import { FakeLlmProvider } from '../llm.ts';
import { InMemoryStorage } from '../storage.ts';
import { JsVectorBackend } from '../vector.ts';

const DAY = 24 * 60 * 60 * 1000;
const NOW = 1_800_000_000_000;

function hit(mem_id: string, score = 0.9): Hit {
  return {
    mem_id, content: `内容 ${mem_id}`, layer: 'L1', decay_class: 'hot', pinned: false, locked: false,
    score, evidence_ref: `l0:${mem_id}`,
  };
}

function mem(mem_id: string, p: Partial<Memory> = {}): Memory {
  return {
    mem_id, project_id: 'P1', enterprise_id: 'e1', team_id: 't1', category: 'decision', layer: 'L1',
    content: `内容 ${mem_id}`, decay_class: 'hot', pinned: false, locked: false, version: 1,
    created_at: NOW - 10 * DAY, ...p,
  };
}

function recallResult(p: Partial<RecallResult> = {}): RecallResult {
  return {
    hits: [hit('m1'), hit('m2', 0.8)],
    payload_tokens: 100,
    pipeline_llm_tokens: 0,
    budget: { soft: 1500, warn: 2000, hard: 3000, status: 'ok' },
    mode: 'auto',
    hit_keywords: [],
    secondary_mode_hint: null,
    dispatch: null,
    request_id: 'req_state',
    scanned_memories: 20,
    background: { items: [], tokens: 0, candidates: 20 },
    savings: {
      corpus_tokens: 10000, payload_tokens: 100, background_tokens: 0, injected_tokens: 100,
      budget_trimmed_tokens: 0, saved_tokens: 9900,
    },
    ...p,
  };
}

const none = () => rollupRecalls([], NOW);

describe('classifyEchoState · 六态判据（设计稿 §4.1）', () => {
  it('ok：命中非空、top1 ≥0.72、无证据不足/冲突/降级', () => {
    const s = classifyEchoState(recallResult(), NOW);
    expect(s.state).toBe('ok');
    expect(s.high_confidence_count).toBe(2);
    expect(s.verify_count).toBe(0);
    expect(s.degraded_reasons).toEqual([]);
  });

  it('verify：top1 相关度低于 0.72 → 待核条数按真实低分命中数计', () => {
    const r = recallResult({ hits: [hit('m1', 0.5), hit('m2', 0.9)] });
    const s = classifyEchoState(r, NOW);
    expect(s.state).toBe('verify');
    expect(s.verify_count).toBe(1);
    expect(s.high_confidence_count).toBe(1);
  });

  it('verify：证据不足但命中全高相关度 → 把 top1 标为待核（不新增条目）', () => {
    const s = classifyEchoState(recallResult({ evidence_thin: true }), NOW);
    expect(s.state).toBe('verify');
    expect(s.verify_count).toBe(1);
    expect(s.high_confidence_count).toBe(2);
  });

  it('verify：top1 置信度 <0.4（需记忆元数据）', () => {
    const r = recallResult({ hits: [hit('m1', 0.9)], background: { items: [], tokens: 0, candidates: 20 } });
    const s = classifyEchoState(r, NOW, { memories: [mem('m1', { confidence: 0.2 })] });
    expect(s.state).toBe('verify');
    expect(s.verify_count).toBe(1);
  });

  it('conflict：conflict_notes 的 winner/loser 去重计「涉及几条」', () => {
    const r = recallResult({
      conflict_notes: [
        { a: 'm1', b: 'm2', winner: 'm1', loser: 'm2', rationale: '更新', loser_role: '待核实', text: '以 m1 为准' },
        { a: 'm1', b: 'm3', winner: 'm1', loser: 'm3', rationale: '更新', loser_role: '待核实', text: '以 m1 为准' },
      ],
    });
    const s = classifyEchoState(r, NOW);
    expect(s.state).toBe('conflict');
    expect(s.conflict_count).toBe(3);
    expect(echoStateSuffix(s)).toBe('（冲突 3）');
  });

  it('stale：超半衰期 2 倍且 30 天未引用；缺记忆元数据时恒 0（不猜）', () => {
    const r = recallResult({ hits: [hit('old'), hit('m2')] });
    const old = mem('old', { created_at: NOW - 400 * DAY, last_access_time: NOW - 100 * DAY });
    const s = classifyEchoState(r, NOW, { memories: [old, mem('m2')] });
    expect(s.state).toBe('stale');
    expect(s.stale_count).toBe(1);
    // 拿不到元数据 → 不判、不补 0 冒充「确认不过时」
    expect(classifyEchoState(r, NOW).stale_count).toBe(0);
    // 刚被引用过（<30 天）不算过时
    const fresh = mem('old', { created_at: NOW - 400 * DAY, last_access_time: NOW - 1 * DAY });
    expect(classifyEchoState(r, NOW, { memories: [fresh, mem('m2')] }).stale_count).toBe(0);
    expect(ECHO_STALE_IDLE_DAYS).toBe(30);
  });

  it('empty：零命中（扫描条数如实带出）', () => {
    const s = classifyEchoState(recallResult({ hits: [] }), NOW);
    expect(s.state).toBe('empty');
    expect(s.scanned_memories).toBe(20);
    expect(echoStateSuffix(s)).toBe('');
  });

  it('degraded：超预算熔断 / 深度守卫缺层 / 调用方声明的降级原因', () => {
    const fused = classifyEchoState(
      recallResult({ budget: { soft: 1500, warn: 2000, hard: 3000, status: 'fused' } }), NOW,
    );
    expect(fused.state).toBe('degraded');
    expect(fused.degraded_reasons).toContain('超预算已裁剪');
    expect(withEchoDegradedNote('自动（事实优先）', fused.degraded_reasons))
      .toBe('自动（事实优先 · 降级：超预算已裁剪）');

    const guard = classifyEchoState(recallResult({
      depth_guard: { triggered: true, scene: 'critical', required: ['L3', 'L4'], present: ['L3'], missing: ['L4'], restored: [] },
    }), NOW);
    expect(guard.state).toBe('degraded');
    expect(guard.degraded_reasons[0]).toContain('L4');

    const declared = classifyEchoState(recallResult(), NOW, { degradedReasons: ['L0 未解锁'] });
    expect(declared.state).toBe('degraded');
    expect(declared.degraded_reasons).toEqual(['L0 未解锁']);
    // 无原因 = 不编造
    expect(classifyEchoState(recallResult(), NOW).degraded_reasons).toEqual([]);
  });

  it('优先级固定：degraded > conflict > stale > verify > ok > empty', () => {
    const old = mem('m1', { created_at: NOW - 400 * DAY, last_access_time: NOW - 100 * DAY });
    const notes = [{ a: 'm1', b: 'm2', winner: 'm1', loser: 'm2', rationale: 'r', loser_role: 'x', text: 't' }];
    const all = recallResult({
      hits: [hit('m1', 0.5), hit('m2')],
      evidence_thin: true,
      conflict_notes: notes,
      budget: { soft: 1500, warn: 2000, hard: 3000, status: 'fused' },
    });
    expect(classifyEchoState(all, NOW, { memories: [old, mem('m2')] }).state).toBe('degraded');

    const conflictStale = recallResult({ hits: [hit('m1', 0.5)], evidence_thin: true, conflict_notes: notes });
    expect(classifyEchoState(conflictStale, NOW, { memories: [old] }).state).toBe('conflict');

    const staleVerify = recallResult({ hits: [hit('m1', 0.5)] });
    expect(classifyEchoState(staleVerify, NOW, { memories: [old] }).state).toBe('stale');

    const verify = recallResult({ hits: [hit('m1', 0.5)] });
    expect(classifyEchoState(verify, NOW).state).toBe('verify');
  });
});

describe('echoStateSuffix · 只给待核/冲突/过时加后缀', () => {
  it('ok / empty / degraded 不带「命中」段后缀（不得挤掉核心段）', () => {
    const base = { high_confidence_count: 0, verify_count: 0, conflict_count: 0, stale_count: 0, degraded_reasons: [], scanned_memories: 0 };
    expect(echoStateSuffix({ ...base, state: 'ok' })).toBe('');
    expect(echoStateSuffix({ ...base, state: 'empty' })).toBe('');
    expect(echoStateSuffix({ ...base, state: 'degraded', degraded_reasons: ['x'] })).toBe('');
    expect(echoStateSuffix({ ...base, state: 'verify', verify_count: 2 })).toBe('（待核 2）');
    expect(echoStateSuffix({ ...base, state: 'stale', stale_count: 1 })).toBe('（过时 1）');
  });

  it('withEchoDegradedNote：模式段非括号结尾时另起括号，不丢模式名', () => {
    expect(withEchoDegradedNote('会话', ['向量未就绪'])).toBe('会话（降级：向量未就绪）');
    expect(withEchoDegradedNote('自动（事实优先）', [])).toBe('自动（事实优先）');
  });
});

describe('glance-v2 文案（V2-4）与 classic 逐字不变（V2-12）', () => {
  const classic = (opts?: BuildRecallHintOpts) => buildRecallHint(recallResult(), none(), 3, NOW, opts);

  it('classic：行首 ▶、命中段无状态后缀、快照不含 state（哈希与改造前同口径）', () => {
    const h = classic({ echoStyle: 'classic' });
    expect(h.line.startsWith('▶ ')).toBe(true);
    expect(h.line).not.toContain('（待核');
    expect(h.state).toBeUndefined();
    expect('state' in h.echoSnapshot!).toBe(false);
    // 与不传 opts 的旧调用口径逐字一致（含快照哈希）
    const legacy = buildRecallHint(recallResult(), none(), 3, NOW);
    expect(h.line).toBe(legacy.line);
    expect(h.echoSnapshot!.snapshot_hash).toBe(legacy.echoSnapshot!.snapshot_hash);
    expect(buildRecallEchoSnapshot(recallResult(), none(), 3, NOW).snapshot_hash).toBe(h.echoSnapshot!.snapshot_hash);
  });

  it('glance-v2：无 ▶、七段顺序不变、命中段带状态后缀、快照带 state', () => {
    const r = recallResult({ hits: [hit('m1', 0.5), hit('m2', 0.9)] });
    const h = buildRecallHint(r, none(), 3, NOW, { echoStyle: 'glance-v2' });
    expect(h.line.startsWith('▶')).toBe(false);
    expect(h.line.startsWith('⚙ ')).toBe(true);
    expect(h.line).toContain('🎯 命中 2 条（待核 1）');
    expect(h.state?.state).toBe('verify');
    expect(h.echoSnapshot?.state?.state).toBe('verify');
    const segs = h.line.split(' ｜ ');
    expect(segs).toHaveLength(7);
    expect(segs[1]).toBe('🎯 命中 2 条（待核 1）');
    expect(segs[4].startsWith('📅 今日消费 ')).toBe(true);
    expect(segs[5]).toBe('今日 0 次');
    expect(segs[6]).toBe('全部 0 次');
  });

  it('glance-v2 降级：原因并进模式段，不单独占段', () => {
    const r = recallResult({ budget: { soft: 1500, warn: 2000, hard: 3000, status: 'fused' } });
    const h = buildRecallHint(r, none(), 3, NOW, { echoStyle: 'glance-v2' });
    expect(h.line.startsWith('⚙ 会话（降级：超预算已裁剪）')).toBe(true);
    // 七段顺序不变，告警只能内联在行尾（第 8 段起），不挤进核心段
    const segs = h.line.split(' ｜ ');
    expect(segs.slice(0, 7)).toHaveLength(7);
    expect(segs[1]).toBe('🎯 命中 2 条');
    expect(segs[7]?.startsWith('⚠')).toBe(true);
  });

  it('明细页状态条：glance-v2 带「状态」，classic 逐字不变', () => {
    const meta = { project_id: 'P1', query: 'q', issuedAt: NOW, expiresAt: NOW + 30 * 60_000 };
    const classicHtml = buildRecallDetailPage(recallResult(), classic(), 3, meta);
    expect(classicHtml).not.toContain('· 状态 ');
    const glanceHint = buildRecallHint(recallResult(), none(), 3, NOW, { echoStyle: 'glance-v2' });
    const glanceHtml = buildRecallDetailPage(recallResult(), glanceHint, 3, meta);
    expect(glanceHtml).toContain('· 状态 可信');
  });
});

describe('runRecallTool 接线：echo_style 决定 display.state / 行首', () => {
  const ACCOUNT = { user_id: 'u1', team_id: 't1', enterprise_id: 'e1' };

  async function setup(echoStyle?: 'classic' | 'glance-v2') {
    const storage = new InMemoryStorage();
    const ma = createMemAgent({
      form: 'desktop', account: ACCOUNT, llm: new FakeLlmProvider(), vector: new JsVectorBackend(), storage,
    });
    await ma._seedMemory({ content: '架构选型记录：内核缓存分层', category: 'decision', project_id: 'P1', decay_class: 'hot' });
    if (echoStyle) {
      const now = Date.now();
      await storage.putMemory({
        mem_id: 'growth_test', project_id: 'P_SYSTEM', user_id: 'system', enterprise_id: 'e1', team_id: 't1',
        category: 'preference', layer: 'L1',
        content: `growth:v1:${JSON.stringify({ echo: { echo_style: echoStyle } })}`,
        decay_class: 'hot', pinned: true, locked: false, version: 1, created_at: now, updated_at: now,
      });
    }
    return { ma, storage };
  }

  it('缺省 classic：display.state 为 null，行首仍是 ▶（老客户端不受影响）', async () => {
    const { ma, storage } = await setup();
    const out = await runRecallTool(ma, storage, { project_id: 'P1', query: '架构选型' }, Date.now());
    expect(out.payload.display.state).toBeNull();
    expect(out.payload.display.line.startsWith('▶ ')).toBe(true);
    expect(out.text).toBe(out.payload.display.line);
  });

  it('glance-v2：display.state 非 null 且与 echo.state 同源，摘要行无 ▶', async () => {
    const { ma, storage } = await setup('glance-v2');
    const out = await runRecallTool(ma, storage, { project_id: 'P1', query: '架构选型' }, Date.now());
    const st = out.payload.display.state;
    expect(st).not.toBeNull();
    expect(st!.state).toBe(out.payload.display.echo.state?.state);
    expect(['ok', 'verify', 'conflict', 'stale', 'degraded', 'empty']).toContain(st!.state);
    expect(out.payload.display.line.startsWith('⚙ ')).toBe(true);
    expect(out.payload.display.line).toBe(out.text);
  });
});
