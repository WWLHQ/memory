// 效用分投影（ECHO-LOOP v2 · E2，specs/tasks/ECHO-LOOP-V2.md §5.2/§5.3）：
// 把「真实行为信号」折成一条与 confidence 正交的 utility，**有界**影响排序与冷热档。
//
// 硬边界：
//  · utility 只来自审计里真实发生过的事件（回执 / 隐式确认 / 明细页 / 嫁接 / 归档合并），不推断、不伪造；
//  · 只影响 `score + 0.03 × ewma` 与 `hot↔warm↔cold`，不改 content / trust / L0 / 生命周期终态；
//  · 自证信号（S1/S2/S9/S11）不构成样本门槛：独立信号 < 3 条时 utility 恒 0（不投影）；
//  · EWMA 单次移动 ≤0.1，7 天累计变化 ≤0.3，超限只写快照并标 guarded；
//  · locked/pinned 只允许加分，永不被自动降档；
//  · 5% 探索流量按 sha256(recall_id) 取模，不加投影且写 explore:true；
//  · 每次投影写 `echo_utility_snapshot`（before/after/raw/samples/moved），可按 request_id 回滚。
import type { AuditRecord, DecayClass, StorageBackend } from './types.ts';
import { ulid } from './ulid.ts';
import { sha256hex } from './sync.ts';
import {
  SELF_EVIDENCE_SIGNALS, decayFactor, scoreSignals,
  type AutoSignalCode, type AutoSignalSample,
} from './autoFeedbackPolicy.ts';

const DAY_MS = 24 * 60 * 60 * 1000;

/** 排序加分上限：0.03 × ewma（ewma ∈ [-1,1] → ±0.03，约相关度 3 个百分点） */
export const UTILITY_BONUS_MAX = 0.03;
/** EWMA 系数：新值只占 10%，单次移动最多 ±0.1（保险丝） */
export const EWMA_ALPHA = 0.1;
export const EWMA_MAX_STEP = 0.1;
/** 降档 / 升温阈值与最小独立样本数（§5.2 表） */
export const UTILITY_DOWNGRADE_THRESHOLD = -0.6;
export const UTILITY_UPGRADE_THRESHOLD = 0.5;
export const UTILITY_MIN_DECAY_SAMPLES = 5;
/** 样本门槛：独立信号少于此数 → utility 视为 0 */
export const UTILITY_MIN_INDEPENDENT = 3;
/** 单条记忆 7 天内 utility 累计变化上限 */
export const UTILITY_7D_CHANGE_CAP = 0.3;
/** 升温后 14 天内不允许年龄口径再把它降回 cold（防「升了又降」抖动） */
export const UTILITY_UPGRADE_GUARD_MS = 14 * DAY_MS;
/** 信号回看窗口：14 天半衰 → 30 天后权重 <6%，更老的不再参与 */
export const UTILITY_LOOKBACK_DAYS = 30;
/** 单轮最多投影多少条记忆（防止一次补齐把审计刷爆） */
export const UTILITY_MAX_PER_RUN = 500;
/** 同一记忆的快照节奏：≥24h 一条（召回链路每 10 分钟跑一轮，不能每轮都落一行） */
export const UTILITY_SNAPSHOT_MIN_GAP_MS = 24 * 60 * 60 * 1000;
/** 投影节流：召回链路很热，最多 10 分钟一次（force 可跳过，供 cron/测试） */
const PROJECTION_MIN_GAP_MS = 10 * 60 * 1000;

export interface UtilityScore {
  /** tanh 后的效用分，[-1, 1]；样本不足恒 0 */
  raw: number;
  /** 总信号条数 */
  samples: number;
  /** 独立信号条数（自证信号不计入） */
  independent: number;
  /** 按信号编码聚合后的半衰权重 */
  signals: Partial<Record<AutoSignalCode, { count: number; weighted: number }>>;
}

export interface UtilityHint {
  ewma: number;
  independent: number;
  /** 14 天内最近一次由 utility 升温的时刻（无则 null），供遗忘环防抖 */
  upgraded_at: number | null;
}

export type UtilityMove = 'up' | 'down' | null;

export interface UtilityRefreshInput {
  mode: 'off' | 'shadow' | 'active';
  now: number;
  /** 跳过 10 分钟节流（cron / 测试） */
  force?: boolean;
}

export interface UtilityRefreshResult {
  mode: 'off' | 'shadow' | 'active';
  evaluated: number;
  written: number;
  moved: number;
  /** 只读提示：遗忘环在 projection=active 时据此决定冷热（off/shadow 不生效） */
  hints: Map<string, UtilityHint>;
}

/** 自证信号判定（S1/S2/S9/S11）：只证明系统自己又用了它，不计入样本门槛 */
export function isSelfEvidenceSignal(code: AutoSignalCode): boolean {
  return SELF_EVIDENCE_SIGNALS.includes(code);
}

interface RecallRow {
  id: string;
  ts: number;
  mems: string[];
  query: string;
  client: string | undefined;
}

/**
 * 从审计收集每条记忆的信号样本。
 *
 * 与 E1 自动裁决（autoFeedback）的采集口径同源但**粒度不同**：E1 逐 (recall, mem) 裁决，
 * 这里按记忆跨召回累计——utility 描述「这条记忆长期有没有用」，不是「这一轮该不该确认」。
 * 只读，不写任何东西；无法归属到具体记忆的信号（如未指明 cited 的 correction）一律丢弃。
 */
export function collectUtilitySamples(audits: AuditRecord[]): Map<string, AutoSignalSample[]> {
  const out = new Map<string, AutoSignalSample[]>();
  const add = (mem: string, code: AutoSignalCode, at: number): void => {
    const list = out.get(mem) ?? [];
    list.push({ code, at });
    out.set(mem, list);
  };
  const recalls: RecallRow[] = [];
  for (const a of audits) {
    if (a.action !== 'recall' || typeof a.ts !== 'number') continue;
    const mems = Array.isArray(a.detail?.mems)
      ? (a.detail.mems as unknown[]).filter((m): m is string => typeof m === 'string')
      : [];
    if (!mems.length) continue;
    recalls.push({
      id: a.request_id, ts: a.ts, mems,
      query: typeof a.detail?.query === 'string' ? a.detail.query : '',
      client: typeof a.detail?.client === 'string' && a.detail.client ? a.detail.client : undefined,
    });
  }
  recalls.sort((a, b) => a.ts - b.ts);
  const recallById = new Map(recalls.map((r) => [r.id, r] as const));
  const memRecalls = new Map<string, RecallRow[]>();
  for (const r of recalls) {
    for (const mem of r.mems) {
      const list = memRecalls.get(mem) ?? [];
      list.push(r);
      memRecalls.set(mem, list);
    }
  }

  // S2：14 天内被再次召回（每条记忆按「前一次召回」计一次，加权后由 scoreSignals 封顶 +2）
  for (const [mem, list] of memRecalls) {
    for (let i = 1; i < list.length; i++) {
      const prev = list[i - 1]!;
      const cur = list[i]!;
      if (cur.ts - prev.ts <= 14 * DAY_MS) add(mem, 'S2', cur.ts);
    }
    // S12：24h 内另一 Agent（不同 client）也召回同一条记忆 = 跨 Agent 复用
    for (let i = 1; i < list.length; i++) {
      const prev = list[i - 1]!;
      const cur = list[i]!;
      if (prev.client && cur.client && prev.client !== cur.client
        && cur.ts - prev.ts <= DAY_MS) add(mem, 'S12', cur.ts);
    }
  }

  for (const a of audits) {
    const d = (a.detail ?? {}) as Record<string, unknown>;
    if (a.action === 'reflection_feedback') {
      const e = d.event as { mem_id?: unknown; signal?: unknown; verdict?: unknown } | undefined;
      if (e && typeof e.mem_id === 'string' && e.signal === 'implicit' && e.verdict === 'confirm') {
        add(e.mem_id, 'S1', a.ts);
      }
    } else if (a.action === 'auto_feedback_signal') {
      if (d.signal === 'S5' && Array.isArray(d.mem_ids)) {
        for (const mem of d.mem_ids) if (typeof mem === 'string') add(mem, 'S5', a.ts);
      }
    } else if (a.action === 'echo_receipt') {
      const kind = typeof d.kind === 'string' ? d.kind : '';
      const code: AutoSignalCode | null =
        kind === 'cited' ? 'S1'
          : kind === 'detail_view' ? 'S5'
            : kind === 'turn_continued' ? 'S9'
              : kind === 'session_end' ? 'S11'
                : kind === 'correction' ? 'S10'
                  : kind === 'downstream_overlap' ? 'S13'
                    : null;
      const recall = recallById.get(a.request_id);
      if (!code || !recall) continue;
      const cited = Array.isArray(d.cited) ? (d.cited as unknown[]).filter((x): x is string => typeof x === 'string') : [];
      const fanout = kind === 'detail_view' || kind === 'turn_continued' || kind === 'session_end';
      const scoped = cited.filter((m) => recall.mems.includes(m));
      const targets = scoped.length ? scoped : (fanout ? recall.mems : []);
      for (const mem of targets) add(mem, code, a.ts);
    } else if (a.action === 'write') {
      if (typeof d.graft_to === 'string') add(d.graft_to, 'S3', a.ts);
    } else if (a.action === 'memory_op') {
      if (typeof d.mem_id === 'string' && typeof d.op === 'string'
        && ['archive', 'forget', 'delete'].includes(d.op)) add(d.mem_id, 'S7', a.ts);
    } else if (a.action === 'merge') {
      for (const id of [d.old_id, d.new_id]) if (typeof id === 'string') add(id, 'S8', a.ts);
    }
  }
  return out;
}

/**
 * 效用分：`tanh(Σ w_i × 0.5^(age/14) / 6)`。
 * 独立信号 < UTILITY_MIN_INDEPENDENT 时恒 0——小样本不投影，避免噪声驱动排序。
 */
export function computeUtility(samples: AutoSignalSample[], now: number): UtilityScore {
  const independent = samples.filter((s) => !isSelfEvidenceSignal(s.code)).length;
  const { signals, score } = scoreSignals(samples, now);
  if (independent < UTILITY_MIN_INDEPENDENT) {
    return { raw: 0, samples: samples.length, independent, signals };
  }
  return {
    raw: Math.round(Math.tanh(score / 6) * 10000) / 10000,
    samples: samples.length,
    independent,
    signals,
  };
}

/** EWMA：`0.9 × prev + 0.1 × now`，单次移动钳制在 ±0.1 内（prev 缺省视为 0） */
export function applyUtilityEwma(prev: number | null | undefined, next: number): number {
  const base = Number.isFinite(prev) ? (prev as number) : 0;
  const target = base * (1 - EWMA_ALPHA) + next * EWMA_ALPHA;
  const step = Math.max(-EWMA_MAX_STEP, Math.min(EWMA_MAX_STEP, target - base));
  return Math.round((base + step) * 10000) / 10000;
}

/** 排序加分：`0.03 × ewma`，绝对值不超过 0.03 */
export function utilityBonus(ewma: number): number {
  if (!Number.isFinite(ewma)) return 0;
  return Math.round(Math.max(-UTILITY_BONUS_MAX, Math.min(UTILITY_BONUS_MAX, UTILITY_BONUS_MAX * ewma)) * 10000) / 10000;
}

export interface UtilityMoveInput {
  decay_class: DecayClass;
  ewma: number;
  independent: number;
  locked?: boolean;
  pinned?: boolean;
}

/**
 * 冷热档迁移裁决（纯函数）：
 *  · 降档仅 `ewma ≤ -0.6` 且独立样本 ≥5，只走 hot→warm→cold，绝不动 archived/dormant；
 *  · 升温仅 `ewma ≥ +0.5` 且独立样本 ≥5，只走 cold→warm；
 *  · locked/pinned 只允许升温，永不自动降档；14 天内升温过的条目不再被年龄口径降回 cold。
 */
export function decideUtilityMove(input: UtilityMoveInput): UtilityMove {
  const protectedMem = input.locked === true || input.pinned === true;
  const enough = input.independent >= UTILITY_MIN_DECAY_SAMPLES;
  if (!protectedMem && enough && input.ewma <= UTILITY_DOWNGRADE_THRESHOLD) {
    if (input.decay_class === 'hot') return 'down';
    if (input.decay_class === 'warm') return 'down';
    return null;
  }
  if (enough && input.ewma >= UTILITY_UPGRADE_THRESHOLD && input.decay_class === 'cold') return 'up';
  return null;
}

/** 目标冷热档（纯函数，与 decideUtilityMove 同源；null = 不变） */
export function utilityTargetClass(input: UtilityMoveInput): DecayClass | null {
  const move = decideUtilityMove(input);
  if (move === 'down') return input.decay_class === 'hot' ? 'warm' : 'cold';
  if (move === 'up') return 'warm';
  return null;
}

/** 5% 探索流量：sha256(recall_id) 前 4 字节取模，确定性、可复算 */
export function isExploreRecall(recallId: string, ratio: number): boolean {
  if (!(ratio > 0)) return false;
  if (ratio >= 1) return true;
  const hex = sha256hex(recallId).slice(0, 8);
  const bucket = parseInt(hex, 16) / 0x100000000;
  return bucket < ratio;
}

interface SnapshotRow {
  mem_id: string;
  before: number;
  after: number;
  independent: number;
  ts: number;
  moved: UtilityMove;
  guarded: boolean;
}

function readSnapshots(audits: AuditRecord[]): SnapshotRow[] {
  const rows: SnapshotRow[] = [];
  for (const a of audits) {
    if (a.action !== 'echo_utility_snapshot' || typeof a.ts !== 'number') continue;
    const d = a.detail as Record<string, unknown>;
    if (typeof d.mem_id !== 'string' || typeof d.after !== 'number') continue;
    rows.push({
      mem_id: d.mem_id,
      before: typeof d.before === 'number' ? d.before : 0,
      after: d.after,
      independent: typeof d.independent === 'number' ? d.independent : 0,
      ts: a.ts,
      moved: d.moved === 'up' || d.moved === 'down' ? d.moved : null,
      guarded: d.guarded === true,
    });
  }
  return rows.sort((a, b) => a.ts - b.ts);
}

/** 从快照审计读出每条记忆的最新 utility 与 14 天升温时刻（只读） */
export function readUtilityHints(audits: AuditRecord[], now: number): Map<string, UtilityHint> {
  const out = new Map<string, UtilityHint>();
  for (const row of readSnapshots(audits)) {
    const prev = out.get(row.mem_id);
    const upgraded = row.moved === 'up'
      ? row.ts
      : (prev && prev.upgraded_at !== null && now - prev.upgraded_at <= UTILITY_UPGRADE_GUARD_MS
        ? prev.upgraded_at : null);
    out.set(row.mem_id, {
      ewma: row.after,
      independent: row.independent,
      upgraded_at: upgraded,
    });
  }
  return out;
}

/** 召回排序用：读最近 30 天快照（只含 ewma / 升温时刻；不写任何东西） */
export async function utilityHintsForRecall(
  storage: StorageBackend, now: number,
): Promise<Map<string, UtilityHint>> {
  try {
    const audits = await storage.queryAudit({ action: 'echo_utility_snapshot', since: now - UTILITY_LOOKBACK_DAYS * DAY_MS });
    return readUtilityHints(audits, now);
  } catch {
    // 投影是旁路：读不到就按「无 utility」排序，不影响召回
    return new Map();
  }
}

let lastProjectionAt = 0;

/**
 * 一轮效用投影：读最近 30 天审计 → 按记忆累计信号 → EWMA 增量 → 写快照。
 * shadow 只写快照（projected:false，不改排序/冷热）；active 才标记 projected 并在 migration 侧生效。
 * 只在 utility 真变化或发生迁移时写快照，避免每 10 分钟刷一批无变化的行。
 */
export async function refreshUtilityProjection(
  storage: StorageBackend, input: UtilityRefreshInput,
): Promise<UtilityRefreshResult> {
  const out: UtilityRefreshResult = { mode: input.mode, evaluated: 0, written: 0, moved: 0, hints: new Map() };
  if (input.mode === 'off') return out;
  if (!input.force && input.now - lastProjectionAt < PROJECTION_MIN_GAP_MS) return out;
  lastProjectionAt = input.now;
  try {
    const since = input.now - UTILITY_LOOKBACK_DAYS * DAY_MS;
    const audits = (await storage.queryAudit({ since })).filter((a) => typeof a.ts === 'number' && a.ts <= input.now);
    const samples = collectUtilitySamples(audits);
    if (samples.size === 0) return out;
    const snapshots = readSnapshots(audits);
    const latest = new Map<string, SnapshotRow>();
    /** 7 天内累计 |after - before|（变化上限护栏） */
    const change7d = new Map<string, number>();
    /** 7 天内已写过 guarded 行：同一窗口只写一次，避免每 10 分钟刷一批无变化告警 */
    const guardedRecent = new Set<string>();
    for (const row of snapshots) {
      latest.set(row.mem_id, row);
      if (row.ts >= input.now - 7 * DAY_MS) {
        change7d.set(row.mem_id, (change7d.get(row.mem_id) ?? 0) + Math.abs(row.after - row.before));
        if (row.guarded) guardedRecent.add(row.mem_id);
      }
    }
    const mems = input.mode === 'active' ? await storage.listMemories({}) : [];
    const memById = new Map(mems.map((m) => [m.mem_id, m] as const));
    /** 14 天内最近一次由 utility 升温的时刻（供遗忘环防抖；只取窗口内） */
    const upgradedAt = new Map<string, number>();
    for (const row of snapshots) {
      if (row.moved === 'up' && row.ts >= input.now - UTILITY_UPGRADE_GUARD_MS) upgradedAt.set(row.mem_id, row.ts);
    }
    const requestId = `req_util_${ulid(input.now)}`;
    let evaluated = 0;
    for (const [memId, list] of samples) {
      if (evaluated >= UTILITY_MAX_PER_RUN) break;
      const util = computeUtility(list, input.now);
      const prev = latest.get(memId)?.after ?? null;
      const target0 = applyUtilityEwma(prev, util.raw);
      const tentativeDelta = target0 - (prev ?? 0);
      const guarded = (change7d.get(memId) ?? 0) + Math.abs(tentativeDelta) > UTILITY_7D_CHANGE_CAP + 1e-9;
      // 超上限：本轮不移动，after 保持原值；同一 7 天窗口只写一条 guarded 快照（不刷行）。
      const after = guarded ? (prev ?? 0) : target0;
      const delta = after - (prev ?? 0);
      const changed = Math.abs(delta) > 1e-6;
      const projected = input.mode === 'active' && !guarded;
      const m = memById.get(memId);
      const target = projected && m
        ? utilityTargetClass({
          decay_class: m.decay_class,
          ewma: after,
          independent: util.independent,
          locked: m.locked,
          pinned: m.pinned,
        })
        : null;
      if (guarded) {
        if (guardedRecent.has(memId)) continue;
        guardedRecent.add(memId);
      } else if (!changed && target === null) {
        continue;
      } else if (target === null && latest.get(memId) !== undefined
        && input.now - latest.get(memId)!.ts < UTILITY_SNAPSHOT_MIN_GAP_MS) {
        // 同一记忆 24h 内只落一条快照：召回链路 10 分钟一轮，逐轮写会把审计刷成噪声。
        // 迁移/guarded 不受此限（事件本身必须留痕）。
        continue;
      }
      evaluated += 1;
      const moved: UtilityMove = target === null
        ? null
        : (target === 'warm' && m?.decay_class === 'cold' ? 'up' : 'down');
      if (moved === 'up') upgradedAt.set(memId, input.now);
      out.hints.set(memId, {
        ewma: after,
        independent: util.independent,
        upgraded_at: upgradedAt.get(memId) ?? null,
      });
      await storage.appendAudit({
        request_id: requestId,
        action: 'echo_utility_snapshot',
        ts: input.now,
        project_id: m?.project_id ?? 'P_SYSTEM',
        detail: {
          mem_id: memId,
          before: prev ?? 0,
          after,
          raw: util.raw,
          samples: util.samples,
          independent: util.independent,
          projected,
          guarded,
          moved,
          mode: input.mode,
        },
      });
      out.written += 1;
      if (target !== null && m && !m.locked && !m.pinned) {
        await storage.putMemory({ ...m, decay_class: target, version: m.version + 1 });
        out.moved += 1;
      }
    }
    out.evaluated = evaluated;
  } catch {
    lastProjectionAt = 0;
  }
  return out;
}

/** 供测试重置进程内节流（不在生产路径调用） */
export function resetUtilityProjectionThrottle(): void {
  lastProjectionAt = 0;
}

/** 半衰因子再导出：调用方（看板/测试）复算 utility 曲线时用同一口径 */
export { decayFactor as utilityDecayFactor };
