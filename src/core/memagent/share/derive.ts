// 派生层：把内核数据整理成 13 类投影的输入。
// 原则：纯函数、确定性、不写库——写回留给既有生命周期。
// 注意：这里**不做**安全判定，准入在 policy.ts，脱敏在 guard.ts；调用顺序必须是
// policy → guard → derive，避免把未脱敏正文带进渲染。
import type { Memory, ProjectRecord } from '../types.ts';
import type {
  ConflictPair,
  EpisodeDay,
  EpisodeEntry,
  FactEntry,
  KbEntry,
  PrefEntry,
  ProjectEntry,
  SharePersonalSource,
  ShareSessionSource,
  ToolEntry,
} from './types.ts';

/** 各层的基础稳定度（天）：层越深代表越经提炼，预期留存越久 */
const LAYER_BASE_DAYS: Record<string, number> = {
  L1: 30,
  L2: 90,
  L3: 180,
  L4: 365,
  L5: 540,
  L6: 720,
};

/**
 * 稳定度（天）。显式 `stability_days` 优先（人工/生命周期可覆盖），
 * 否则按 `层基数 × 衰减系数 + 强化奖励 + pinned 奖励` 计算，结果确定可单测。
 *
 * 注意：不含「年龄」项——一条躺了很久的低层记忆不应仅因为老就自动变成「稳定事实」。
 */
export function stabilityOf(m: Memory, _now?: number): number {
  if (typeof m.stability_days === 'number' && Number.isFinite(m.stability_days)) {
    return Math.max(0, Math.round(m.stability_days));
  }
  const base = LAYER_BASE_DAYS[m.layer] ?? 30;
  const decay = m.decay_class === 'hot' ? 1.2 : m.decay_class === 'warm' ? 1 : 0.6;
  const reinforce = Math.min(180, Math.max(0, m.reinforce_count ?? 0) * 30);
  const pinned = m.pinned ? 180 : 0;
  return Math.max(0, Math.round(base * decay + reinforce + pinned));
}

/** 稳定排序：project_id → created_at → mem_id（同输入必得同字节，便于 golden 快照） */
function byMemoryOrder(a: Memory, b: Memory): number {
  if (a.project_id !== b.project_id) return a.project_id < b.project_id ? -1 : 1;
  if (a.created_at !== b.created_at) return a.created_at - b.created_at;
  return a.mem_id < b.mem_id ? -1 : a.mem_id > b.mem_id ? 1 : 0;
}

function confidenceOf(m: Memory): number {
  const c = typeof m.confidence === 'number' && Number.isFinite(m.confidence) ? m.confidence : 0.5;
  return Math.round(Math.min(1, Math.max(0, c)) * 100) / 100;
}

export function deriveFacts(mems: readonly Memory[], now: number): FactEntry[] {
  const out: FactEntry[] = [];
  for (const m of [...mems].sort(byMemoryOrder)) {
    if (m.category !== 'fact') continue;
    if (typeof m.valid_until === 'number' && m.valid_until < now) continue;
    out.push({
      mem_id: m.mem_id,
      project_id: m.project_id,
      text: m.content,
      observed_at: m.created_at,
      source: m.created_by_agent || 'local',
      confidence: confidenceOf(m),
      ...(typeof m.valid_until === 'number' ? { valid_until: m.valid_until } : {}),
    });
  }
  return out;
}

/** kb 只收决策/踩坑/洞察/上下文；这些内容不要求 180 天稳定度 */
export function deriveKb(mems: readonly Memory[]): Map<string, KbEntry[]> {
  const out = new Map<string, KbEntry[]>();
  for (const m of [...mems].sort(byMemoryOrder)) {
    if (m.category !== 'decision' && m.category !== 'pitfall' && m.category !== 'insight' && m.category !== 'context') {
      continue;
    }
    const list = out.get(m.project_id) ?? [];
    list.push({
      mem_id: m.mem_id,
      project_id: m.project_id,
      category: m.category,
      text: m.content,
      created_at: m.created_at,
    });
    out.set(m.project_id, list);
  }
  return out;
}

/** 工具事实：人工白名单（tags 含 tool）内的 context 条目；不猜、不从正文推断 */
export function deriveTools(mems: readonly Memory[]): ToolEntry[] {
  const out: ToolEntry[] = [];
  for (const m of [...mems].sort(byMemoryOrder)) {
    if (m.category !== 'context') continue;
    if (!Array.isArray(m.tags) || !m.tags.some((t) => String(t).toLowerCase() === 'tool')) continue;
    out.push({
      name: (m.tags.find((t) => String(t).toLowerCase() !== 'tool') ?? m.mem_id),
      text: m.content,
      observed_at: m.created_at,
    });
  }
  return out;
}

export function deriveProjects(projects: readonly ProjectRecord[], mems: readonly Memory[]): ProjectEntry[] {
  const stats = new Map<string, { memory: number; decision: number; pinned: number; last: number }>();
  for (const m of mems) {
    const s = stats.get(m.project_id) ?? { memory: 0, decision: 0, pinned: 0, last: 0 };
    s.memory += 1;
    if (m.category === 'decision') s.decision += 1;
    if (m.pinned) s.pinned += 1;
    s.last = Math.max(s.last, m.created_at);
    stats.set(m.project_id, s);
  }
  const seen = new Set<string>();
  const out: ProjectEntry[] = [];
  for (const p of projects) {
    seen.add(p.project_id);
    const s = stats.get(p.project_id);
    if (!s) continue;
    out.push({
      project_id: p.project_id,
      name: p.display_name || p.project_id,
      description: '',
      memory_count: s.memory,
      decision_count: s.decision,
      pinned_count: s.pinned,
      last_activity: s.last,
    });
  }
  // 隐式项目（有记忆但无 ProjectRecord）也要出现，否则 Agent 找不到 kb 文件
  for (const [project_id, s] of stats) {
    if (seen.has(project_id)) continue;
    out.push({
      project_id,
      name: project_id,
      description: '',
      memory_count: s.memory,
      decision_count: s.decision,
      pinned_count: s.pinned,
      last_activity: s.last,
    });
  }
  return out.sort((a, b) => (a.project_id < b.project_id ? -1 : a.project_id > b.project_id ? 1 : 0));
}

export function derivePrefs(items: readonly SharePersonalSource[]): PrefEntry[] {
  const out: PrefEntry[] = [];
  for (const p of items) {
    const confirmed = p.confirmed === true || p.state === 'confirmed';
    if (!confirmed) continue;
    if (p.scope === 'private' || p.sensitivity === 'private') continue;
    const text = String(p.content ?? '').trim();
    if (!text) continue;
    out.push({ id: p.id, topic: p.topic?.trim() || 'general', text });
  }
  return out.sort((a, b) => (a.topic === b.topic ? (a.id < b.id ? -1 : 1) : a.topic < b.topic ? -1 : 1));
}

/** 会话 → 按天蒸馏；只取非 private，缺省按 private 处理（fail-closed） */
export function deriveEpisodes(
  sessions: readonly ShareSessionSource[],
  o: { days: number; now: number; maxPerDay: number },
): EpisodeDay[] {
  const cutoff = o.now - Math.max(1, o.days) * 24 * 60 * 60 * 1000;
  const byDay = new Map<string, EpisodeEntry[]>();
  for (const s of sessions) {
    if (s.visibility === 'private' || !s.summary) continue;
    if (s.last_activity_at < cutoff) continue;
    const date = new Date(s.last_activity_at).toISOString().slice(0, 10);
    const list = byDay.get(date) ?? [];
    list.push({
      session_id: s.session_id,
      ...(s.project_id ? { project_id: s.project_id } : {}),
      title: (s.title || s.summary.goal || s.session_id).slice(0, 120),
      goal: String(s.summary.goal ?? '').slice(0, 120),
      decisions: (s.summary.decisions ?? []).map((d) => String(d.text ?? '').slice(0, 120)).filter(Boolean),
      pitfalls: (s.summary.pitfalls ?? []).map((p) => String(p).slice(0, 120)).filter(Boolean),
      next_actions: (s.summary.next_actions ?? []).map((a) => String(a.text ?? '').slice(0, 120)).filter(Boolean),
      last_activity_at: s.last_activity_at,
    });
    byDay.set(date, list);
  }
  return [...byDay.entries()]
    .sort((a, b) => (a[0] < b[0] ? 1 : -1))
    .map(([date, entries]) => ({
      date,
      entries: entries
        .sort((a, b) => b.last_activity_at - a.last_activity_at)
        .slice(0, Math.max(1, o.maxPerDay))
        .sort((a, b) => a.session_id.localeCompare(b.session_id)),
    }));
}

/** 同 key 不同值 → 冲突对；不猜、不覆盖 */
export function findConflicts(
  entries: ReadonlyArray<{ key: string; valueDigest: string; memId: string }>,
): ConflictPair[] {
  const groups = new Map<string, Array<{ valueDigest: string; memId: string }>>();
  for (const e of entries) {
    const list = groups.get(e.key) ?? [];
    list.push({ valueDigest: e.valueDigest, memId: e.memId });
    groups.set(e.key, list);
  }
  const out: ConflictPair[] = [];
  for (const [key, list] of groups) {
    const first = list[0];
    for (const item of list.slice(1)) {
      if (item.valueDigest === first.valueDigest) continue;
      out.push({ key, local_id: first.memId, incoming_hash: item.valueDigest });
    }
  }
  return out.sort((a, b) => (a.key < b.key ? -1 : 1));
}
