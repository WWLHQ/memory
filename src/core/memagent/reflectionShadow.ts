// S4-4（2026-12-08）：Reflect 后台 shadow 抽样。
//
// 语义：对最近的召回请求按百分比抽样，在后台用只读预算跑一次反思，结果只落 `reflect_shadow` 审计，
// 绝不回给用户、不写 reflect_runs、不触发 stale/写回。抽样失败只记失败审计，绝不影响前台请求。
// 抽样是确定性的（request_id 的 sha256 分桶），同一请求每次都得到同一判定，便于复现。
import { sha256hex } from './sync.ts';
import { resolveReflectFlags, type ReflectFlags } from './reflectionFlags.ts';
import { findParamsSnapshot } from './paramsSnapshot.ts';
import { ReflectError } from './reflectTypes.ts';
import type { AuditRecord, StorageBackend } from './types.ts';

export interface ShadowIdentity {
  user_id?: string;
  team_id?: string;
  enterprise_id?: string;
}

export interface ShadowRunInput {
  query: string;
  project_id: string;
  identity: ShadowIdentity;
  /** 来源召回请求号（写进 shadow 审计，便于与 recall 对账） */
  shadow_recall_id: string;
}

export interface ReflectShadowDeps {
  storage: StorageBackend;
  /** 每次 tick 重读开关；读不到快照时按默认（shadow_sample=0）不跑 */
  flags?: () => Promise<ReflectFlags> | ReflectFlags;
  run(input: ShadowRunInput): Promise<{ ok: boolean }>;
  now?(): number;
  /** 单次 tick 最多跑几条，默认 3（后台任务不抢前台资源） */
  maxPerTick?: number;
  /** 只回看最近的召回请求，默认 10 分钟 */
  lookbackMs?: number;
  log?: (event: string, data: Record<string, unknown>) => void;
}

export interface ReflectShadowTickResult {
  /** 命中的候选召回请求数（已在 lookback 内且带 query） */
  candidates: number;
  /** 被抽样选中的条数 */
  sampled: number;
  ran: number;
  failed: number;
  /** 开关关闭/无候选时的原因；null = 正常执行过 */
  skipped_reason: 'disabled' | 'no_candidates' | 'all_done' | null;
}

/** 确定性抽样：0 恒 false、100 恒 true，其余按 sha256 前 8 位取模 100。 */
export function shadowSampled(samplePercent: number, requestId: string): boolean {
  const percent = Math.min(100, Math.max(0, Math.round(samplePercent)));
  if (percent <= 0) return false;
  if (percent >= 100) return true;
  const bucket = Number.parseInt(sha256hex(requestId).slice(0, 8), 16) % 100;
  return bucket < percent;
}

async function flagsOf(deps: ReflectShadowDeps): Promise<ReflectFlags> {
  if (deps.flags) return deps.flags();
  const rows = await deps.storage.listMemories({});
  return resolveReflectFlags(findParamsSnapshot(rows)?.cfg);
}

/** 跑一轮 shadow；不抛错（所有失败都记审计并计数）。 */
export async function runReflectShadowTick(deps: ReflectShadowDeps): Promise<ReflectShadowTickResult> {
  const now = deps.now ? deps.now() : Date.now();
  const empty: ReflectShadowTickResult = { candidates: 0, sampled: 0, ran: 0, failed: 0, skipped_reason: 'disabled' };
  let flags: ReflectFlags;
  try {
    flags = await flagsOf(deps);
  } catch {
    return empty;
  }
  if (!flags.enabled || flags.ring === 'off' || flags.shadowSample <= 0) return empty;

  const lookbackMs = deps.lookbackMs ?? 10 * 60_000;
  const maxPerTick = deps.maxPerTick ?? 3;
  let recalls: AuditRecord[];
  let done: Set<string>;
  try {
    const rows = await deps.storage.queryAudit({ action: 'recall' });
    recalls = rows.filter((row) => {
      const query = row.detail?.query;
      const client = row.detail?.client;
      // 只抽样真实用户召回：排除 shadow 自己发的召回（否则每轮都会把上一轮 shadow 再抽一次，
      // 形成 40s 一次的自放大循环）；只剩问号的编码损坏探针也不抽样。
      const ink = typeof query === 'string' ? query.replace(/[\s?？\uFFFD]+/g, '') : '';
      return row.ts >= now - lookbackMs && ink.length > 0 && client !== 'reflect_shadow'
        && !/[?？]{2,}/.test(typeof query === 'string' ? query : '')
        && typeof row.project_id === 'string' && row.project_id.length > 0;
    });
    const shadowRows = await deps.storage.queryAudit({ action: 'reflect_shadow' });
    done = new Set(shadowRows
      .map((row) => row.detail?.shadow_recall_id)
      .filter((id): id is string => typeof id === 'string'));
  } catch {
    return { ...empty, skipped_reason: 'no_candidates' };
  }
  if (!recalls.length) return { ...empty, skipped_reason: 'no_candidates', candidates: 0 };

  const pending = recalls.filter((row) => !done.has(row.request_id));
  if (!pending.length) return { ...empty, skipped_reason: 'all_done', candidates: recalls.length };

  let sampled = 0;
  let ran = 0;
  let failed = 0;
  for (const row of pending) {
    if (sampled >= maxPerTick) break;
    if (!shadowSampled(flags.shadowSample, row.request_id)) continue;
    sampled += 1;
    const input: ShadowRunInput = {
      query: String(row.detail?.query ?? ''),
      project_id: row.project_id ?? '',
      identity: {
        ...(row.user_id ? { user_id: row.user_id } : {}),
        ...(row.team_id ? { team_id: row.team_id } : {}),
        ...(row.enterprise_id ? { enterprise_id: row.enterprise_id } : {}),
      },
      shadow_recall_id: row.request_id,
    };
    try {
      const out = await deps.run(input);
      if (out.ok) ran += 1;
      else failed += 1;
    } catch (error) {
      failed += 1;
      // ReflectError = 内核已写过失败审计（action=reflect_shadow），不重复写；
      // 其它异常（装配/端口问题）补一条最小失败记录，保证「跑过但失败」可见。
      if (!(error instanceof ReflectError)) {
        try {
          await deps.storage.appendAudit({
            request_id: `shadow_${row.request_id}`,
            action: 'reflect_shadow',
            form: 'desktop',
            project_id: row.project_id,
            ts: now,
            ...(row.user_id ? { user_id: row.user_id } : {}),
            ...(row.team_id ? { team_id: row.team_id } : {}),
            ...(row.enterprise_id ? { enterprise_id: row.enterprise_id } : {}),
            detail: {
              ok: false, code: 'SHADOW_RUN_FAILED', shadow_recall_id: row.request_id,
              error: String((error as Error)?.message ?? error).slice(0, 200),
            },
          });
        } catch {
          // 审计也写不进去时只计数，后台任务不得把异常抛回主进程
        }
      }
    }
  }
  if (sampled > 0) deps.log?.('reflect:shadow-tick', { sampled, ran, failed, candidates: recalls.length });
  return { candidates: recalls.length, sampled, ran, failed, skipped_reason: null };
}
