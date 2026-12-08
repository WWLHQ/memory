// S5-H15（2026-12-08）：反思完成通知投递端 —— 本机 outbox + 可配 webhook。
//
// 纪律（规格 H15「任务可查、失败可重试、不重复」）：
//   · 入队幂等：event_id（reflect_completed:<request_id>）唯一，重复入队不产生第二行；
//   · 未配置 URL：事件留在 pending（可查），不发起网络请求、不消耗重试次数；
//   · 失败重试：指数退避，最多 5 次；终态 failed 仍可查，不删除历史行；
//   · 只投递元数据与计数，绝不带 answer / evidence 正文（见 reflectionNotify.ts）。
import fs from 'node:fs';
import path from 'node:path';
import type { ReflectNotifyEvent } from '../core/memagent/reflectionNotify.ts';
import { reflectWebhookUrl } from '../core/memagent/paramsSnapshot.ts';
import type { StorageBackend } from '../core/memagent/types.ts';

export type NotifyStatus = 'pending' | 'delivered' | 'failed';

export interface NotifyRow {
  event: ReflectNotifyEvent;
  status: NotifyStatus;
  attempts: number;
  next_at: number;
  last_error?: string;
  delivered_at?: number;
}

export interface ReflectNotifier {
  /** 入队（幂等）；返回 true = 已在队列中（首次或重复），false = 本机写盘失败 */
  enqueue(event: ReflectNotifyEvent): Promise<boolean>;
  /** 尝试投递所有到期 pending；未配置 URL 时原样保留 */
  sweep(): Promise<{ due: number; delivered: number; retried: number; failed: number; not_configured: boolean }>;
  list(): NotifyRow[];
}

const MAX_ATTEMPTS = 5;
const BASE_DELAY_MS = 60_000;

function backoff(attempts: number): number {
  return Math.min(BASE_DELAY_MS * 2 ** Math.max(0, attempts - 1), 3_600_000);
}

function readRows(filePath: string): NotifyRow[] {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const rows: NotifyRow[] = [];
    for (const line of raw.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const row = JSON.parse(trimmed) as Partial<NotifyRow>;
        const event = row.event as Partial<ReflectNotifyEvent> | undefined;
        if (!event || typeof event.event_id !== 'string' || typeof event.request_id !== 'string') continue;
        if (row.status !== 'pending' && row.status !== 'delivered' && row.status !== 'failed') continue;
        rows.push({
          event: event as ReflectNotifyEvent,
          status: row.status,
          attempts: typeof row.attempts === 'number' ? row.attempts : 0,
          next_at: typeof row.next_at === 'number' ? row.next_at : 0,
          ...(typeof row.last_error === 'string' ? { last_error: row.last_error } : {}),
          ...(typeof row.delivered_at === 'number' ? { delivered_at: row.delivered_at } : {}),
        });
      } catch {
        // 坏行跳过但不改写文件（保留现场）
      }
    }
    return rows;
  } catch {
    return [];
  }
}

function writeRows(filePath: string, rows: NotifyRow[]): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp`;
  fs.writeFileSync(tmp, rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : ''), 'utf8');
  fs.renameSync(tmp, filePath);
}

export function createReflectNotifier(opts: {
  filePath: string;
  storage: StorageBackend;
  now?: () => number;
  fetchImpl?: typeof fetch;
  maxAttempts?: number;
  timeoutMs?: number;
}): ReflectNotifier {
  const now = opts.now ?? Date.now;
  const fetchImpl = opts.fetchImpl ?? fetch;
  const maxAttempts = Math.max(1, opts.maxAttempts ?? MAX_ATTEMPTS);

  async function audit(detail: Record<string, unknown>, ok: boolean): Promise<void> {
    try {
      await opts.storage.appendAudit({
        request_id: `notify_${String(detail.event_id ?? '')}`,
        action: 'reflect_notify',
        ts: now(),
        project_id: String(detail.project_id ?? '*'),
        detail: { ok, ...detail },
      });
    } catch {
      // 审计失败不影响投递本身（outbox 行才是投递真值）
    }
  }

  return {
    async enqueue(event: ReflectNotifyEvent): Promise<boolean> {
      try {
        const rows = readRows(opts.filePath);
        if (rows.some((r) => r.event.event_id === event.event_id)) return true;
        rows.push({ event, status: 'pending', attempts: 0, next_at: now() });
        writeRows(opts.filePath, rows);
        await audit({ event_id: event.event_id, request_id: event.request_id, project_id: event.project_id, status: 'pending' }, true);
        return true;
      } catch (e) {
        await audit({
          event_id: event.event_id, request_id: event.request_id, project_id: event.project_id,
          status: 'enqueue_failed', error: String((e as Error)?.message ?? e),
        }, false);
        return false;
      }
    },

    async sweep() {
      const rows = readRows(opts.filePath);
      const dueRows = rows.filter((r) => r.status === 'pending' && r.next_at <= now());
      if (dueRows.length === 0) return { due: 0, delivered: 0, retried: 0, failed: 0, not_configured: false };

      const mems = await opts.storage.listMemories({ project_id: 'P_SYSTEM' });
      const url = reflectWebhookUrl(mems);
      if (!url) {
        // 未配置：保持在 pending（可查），不消耗重试次数、不发请求。
        await audit({ event_id: dueRows[0].event.event_id, status: 'not_configured', pending: dueRows.length }, true);
        return { due: dueRows.length, delivered: 0, retried: 0, failed: 0, not_configured: true };
      }

      let delivered = 0;
      let retried = 0;
      let failed = 0;
      for (const row of dueRows) {
        const attempt = row.attempts + 1;
        try {
          const res = await fetchImpl(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Memagent-Event': row.event.event },
            body: JSON.stringify(row.event),
            signal: AbortSignal.timeout(opts.timeoutMs ?? 8_000),
          });
          if (res.ok) {
            row.status = 'delivered';
            row.attempts = attempt;
            row.delivered_at = now();
            delete row.last_error;
            delivered += 1;
            await audit({ event_id: row.event.event_id, request_id: row.event.request_id, project_id: row.event.project_id, status: 'delivered', attempt, http_status: res.status }, true);
          } else {
            throw new Error(`HTTP ${res.status}`);
          }
        } catch (e) {
          row.attempts = attempt;
          row.last_error = String((e as Error)?.message ?? e);
          if (attempt >= maxAttempts) {
            row.status = 'failed';
            failed += 1;
            await audit({ event_id: row.event.event_id, request_id: row.event.request_id, project_id: row.event.project_id, status: 'failed', attempt, error: row.last_error }, false);
          } else {
            row.next_at = now() + backoff(attempt);
            retried += 1;
            await audit({ event_id: row.event.event_id, request_id: row.event.request_id, project_id: row.event.project_id, status: 'retry', attempt, error: row.last_error, next_at: row.next_at }, false);
          }
        }
      }
      writeRows(opts.filePath, rows);
      return { due: dueRows.length, delivered, retried, failed, not_configured: false };
    },

    list() {
      return readRows(opts.filePath);
    },
  };
}
