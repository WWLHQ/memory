// 用户/项目画像卡（ECHO-LOOP v2 · E6，specs/tasks/ECHO-LOOP-V2.md §7.4）：
// 从 utility 高分且 category=preference|decision 的记忆里，每周生成一张「派生画像」。
//
// 纪律：
//   · 默认关闭（echo.profile_derive=false）；关闭时本模块一个 I/O 都不做；
//   · 只陈述被真实采用（S3 嫁接）或被纠正（S10）的事实，带 mem_id 证据与时间；
//   · 不推断人格/敏感属性，不覆盖原记忆，不自动注入召回；
//   · 「落表」= 追加一条 `echo_profile_card` 审计（append-only，可回溯、可多版本并存），
//     不另建不可审计的私有文件；读侧只取最新一条。
import type { AuditRecord, Memory, StorageBackend } from './types.ts';
import { collectUtilitySamples, computeUtility } from './echoUtility.ts';

const DAY_MS = 24 * 3600_000;
const HOUR_MS = 3600_000;

/** 画像生成周期：每周一次（睡眠轮每日跑，靠这个闸门收敛） */
export const PROFILE_DERIVE_INTERVAL_MS = 7 * DAY_MS;
/** 效用门槛：低于它不进入画像（小样本已经在 computeUtility 里恒 0） */
export const PROFILE_MIN_UTILITY = 0.6;
/** 单卡最多几条陈述、最多几张卡 */
export const PROFILE_MAX_STATEMENTS = 8;
export const PROFILE_MAX_CARDS = 12;
/** 证据回看窗口 */
export const PROFILE_WINDOW_DAYS = 90;
/** 注入召回的硬上限（只作背景，不参与排序/[n]；`profile_inject` 默认关） */
export const PROFILE_INJECT_MAX_TOKENS = 200;
/** 单次注入最多带几条陈述 */
export const PROFILE_INJECT_MAX_STATEMENTS = 5;

export const PROFILE_CATEGORIES = ['preference', 'decision'] as const;

export interface ProfileStatement {
  text: string;
  mem_id: string;
  category: string;
  utility: number;
  adopted: number;
  corrected: number;
  last_recalled_at: number | null;
}

export interface ProfileCard {
  project_id: string;
  title: string;
  generated_at: number;
  statements: ProfileStatement[];
}

export interface UserProfileSnapshot {
  schema: 'memagent.user-profile.v1';
  generated_at: number;
  window_days: number;
  min_utility: number;
  cards: ProfileCard[];
  /** 证据口径：只统计 S3（嫁接采用）与 S10（纠错），自证信号不进画像 */
  evidence_rule: 'S3_adopt / S10_correct';
}

function excerpt(text: string, max = 160): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

/**
 * 构建画像（纯函数）。入选条件（全部满足才写，不凑数）：
 *  1. category ∈ {preference, decision}，未删除；
 *  2. utility.raw ≥ minUtility 且 independent ≥ 1；
 *  3. 有真实采用（S3）或纠错（S10）证据至少 1 条——没有证据的不进画像。
 */
export function buildUserProfile(input: {
  memories: Memory[];
  audits: AuditRecord[];
  now: number;
  minUtility?: number;
  windowDays?: number;
}): UserProfileSnapshot {
  const minUtility = input.minUtility ?? PROFILE_MIN_UTILITY;
  const windowDays = input.windowDays ?? PROFILE_WINDOW_DAYS;
  const samples = collectUtilitySamples(input.audits);
  const recalledAt = new Map<string, number>();
  for (const a of input.audits) {
    if (a.action !== 'recall' || typeof a.ts !== 'number') continue;
    const mems = Array.isArray(a.detail?.mems) ? (a.detail.mems as unknown[]) : [];
    for (const id of mems) {
      if (typeof id !== 'string') continue;
      const prev = recalledAt.get(id);
      if (prev === undefined || a.ts > prev) recalledAt.set(id, a.ts);
    }
  }
  const byProject = new Map<string, ProfileStatement[]>();
  for (const m of input.memories) {
    if (m.deleted) continue;
    if (!(PROFILE_CATEGORIES as readonly string[]).includes(m.category)) continue;
    if (!m.content || m.content.trim().length < 4) continue;
    const utility = computeUtility(samples.get(m.mem_id) ?? [], input.now);
    if (utility.raw < minUtility || utility.independent < 1) continue;
    const adopted = utility.signals.S3?.count ?? 0;
    const corrected = utility.signals.S10?.count ?? 0;
    if (adopted + corrected < 1) continue;
    const list = byProject.get(m.project_id) ?? [];
    list.push({
      text: excerpt(m.content),
      mem_id: m.mem_id,
      category: m.category,
      utility: utility.raw,
      adopted,
      corrected,
      last_recalled_at: recalledAt.get(m.mem_id) ?? null,
    });
    byProject.set(m.project_id, list);
  }
  const cards: ProfileCard[] = [];
  for (const [projectId, list] of byProject) {
    list.sort((a, b) => (b.adopted * 2 + b.corrected) - (a.adopted * 2 + a.corrected)
      || b.utility - a.utility || (b.last_recalled_at ?? 0) - (a.last_recalled_at ?? 0));
    cards.push({
      project_id: projectId,
      title: `${projectId} · 偏好与决策`,
      generated_at: input.now,
      statements: list.slice(0, PROFILE_MAX_STATEMENTS),
    });
  }
  cards.sort((a, b) => b.statements.length - a.statements.length
    || a.project_id.localeCompare(b.project_id));
  return {
    schema: 'memagent.user-profile.v1',
    generated_at: input.now,
    window_days: windowDays,
    min_utility: minUtility,
    cards: cards.slice(0, PROFILE_MAX_CARDS),
    evidence_rule: 'S3_adopt / S10_correct',
  };
}

export interface ProfileDeriveResult {
  status: 'off' | 'skipped' | 'empty' | 'written';
  reason?: string;
  snapshot: UserProfileSnapshot | null;
}

/**
 * 每周派生一次画像并落审计。`enabled=false` 时零 I/O；未满 7 天且 force=false 时跳过，
 * 不重复追加同一份画像（审计只增不减，但不制造噪声）。
 */
export async function deriveUserProfile(
  storage: StorageBackend,
  input: { now: number; enabled: boolean; force?: boolean; minUtility?: number; windowDays?: number },
): Promise<ProfileDeriveResult> {
  if (!input.enabled) return { status: 'off', reason: 'profile_derive=false', snapshot: null };
  let prior: AuditRecord[] = [];
  try {
    prior = await storage.queryAudit({ action: 'echo_profile_card' });
  } catch {
    prior = [];
  }
  const latest = prior.reduce<AuditRecord | null>(
    (acc, a) => (typeof a.ts === 'number' && (!acc || a.ts > (acc.ts as number)) ? a : acc), null,
  );
  if (!input.force && latest && typeof latest.ts === 'number'
    && input.now - latest.ts < PROFILE_DERIVE_INTERVAL_MS) {
    return {
      status: 'skipped',
      reason: `weekly_not_due（上次 ${new Date(latest.ts).toISOString()}）`,
      snapshot: null,
    };
  }
  const [memories, audits] = await Promise.all([
    storage.listMemories({}),
    storage.queryAudit({}),
  ]);
  const snapshot = buildUserProfile({
    memories: memories as Memory[],
    audits,
    now: input.now,
    ...(input.minUtility !== undefined ? { minUtility: input.minUtility } : {}),
    ...(input.windowDays !== undefined ? { windowDays: input.windowDays } : {}),
  });
  if (snapshot.cards.length === 0) {
    return { status: 'empty', reason: 'no_eligible_evidence（无 S3/S10 证据或效用不足）', snapshot };
  }
  await storage.appendAudit({
    request_id: `prof_${input.now}_${Math.random().toString(36).slice(2, 8)}`,
    action: 'echo_profile_card',
    ts: input.now,
    project_id: 'P_SYSTEM',
    detail: { ...snapshot },
  });
  return { status: 'written', snapshot };
}

/** 读侧：最新一份画像（无则 null）。 */
export async function readLatestUserProfile(storage: StorageBackend): Promise<UserProfileSnapshot | null> {
  const rows = await storage.queryAudit({ action: 'echo_profile_card' });
  const latest = rows.reduce<AuditRecord | null>(
    (acc, a) => (typeof a.ts === 'number' && (!acc || a.ts > (acc.ts as number)) ? a : acc), null,
  );
  if (!latest) return null;
  const d = (latest.detail ?? {}) as Partial<UserProfileSnapshot>;
  if (d.schema !== 'memagent.user-profile.v1' || !Array.isArray(d.cards)) return null;
  return d as UserProfileSnapshot;
}

/** 画像距今多少小时（供 UI 显示「上周生成」）；空值如实 null */
export function profileAgeHours(snapshot: UserProfileSnapshot | null, now: number): number | null {
  if (!snapshot || typeof snapshot.generated_at !== 'number') return null;
  return Math.round(((now - snapshot.generated_at) / HOUR_MS) * 10) / 10;
}
