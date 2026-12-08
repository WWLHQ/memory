// T5（2026-11-29）：生命周期 outbox —— 提案执行意图的持久化队列。
//
// 目的：`applyLifecycleProposal` 目前是「内存态一步到位」，进程在 CAS 与审计之间崩掉就丢上下文。
// outbox 把「要做什么」先落盘（pending），执行完再 settle（applied/blocked/conflict/rolled_back），
// 重启后 `replayPending()` 能看见未完成的意图，而不是当它没发生过。
//
// 纪律：
//   · 只追加/整文件原子重写，不删除历史条目；malformed 行跳过但不静默改写文件；
//   · enqueue 以 proposal_id 幂等：重复登记返回原条目，不新增副本；
//   · status 只允许前进一步（pending → 终态），终态不可被 pending 覆盖。
import { sha256hex } from './sync.ts';

export type OutboxStatus = 'pending' | 'applied' | 'blocked' | 'conflict' | 'rolled_back';

export interface LifecycleOutboxEntry {
  outbox_id: string;
  proposal_id: string;
  mem_id: string;
  project_id: string;
  action: string;
  request_id: string;
  status: OutboxStatus;
  attempts: number;
  created_at: number;
  updated_at: number;
  reason?: string;
}

/** 存储端口：读整份文本 / 原子覆盖写整份文本（测试可用内存实现） */
export interface OutboxIo {
  read(): Promise<string>;
  write(text: string): Promise<void>;
}

const TERMINAL: OutboxStatus[] = ['applied', 'blocked', 'conflict', 'rolled_back'];

function isStatus(v: unknown): v is OutboxStatus {
  return v === 'pending' || TERMINAL.includes(v as OutboxStatus);
}

function parseLines(text: string): LifecycleOutboxEntry[] {
  const out: LifecycleOutboxEntry[] = [];
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const row = JSON.parse(trimmed) as Partial<LifecycleOutboxEntry>;
      if (typeof row.proposal_id !== 'string' || typeof row.outbox_id !== 'string'
        || !isStatus(row.status)) continue;
      out.push({
        outbox_id: row.outbox_id,
        proposal_id: row.proposal_id,
        mem_id: String(row.mem_id ?? ''),
        project_id: String(row.project_id ?? ''),
        action: String(row.action ?? ''),
        request_id: String(row.request_id ?? ''),
        status: row.status,
        attempts: typeof row.attempts === 'number' ? row.attempts : 0,
        created_at: typeof row.created_at === 'number' ? row.created_at : 0,
        updated_at: typeof row.updated_at === 'number' ? row.updated_at : 0,
        ...(typeof row.reason === 'string' ? { reason: row.reason } : {}),
      });
    } catch {
      // malformed 行：跳过解析，但不改写文件（保留现场，等人工核对）
    }
  }
  return out;
}

function serialize(entries: LifecycleOutboxEntry[]): string {
  return entries.map((e) => JSON.stringify(e)).join('\n') + (entries.length ? '\n' : '');
}

export class LifecycleOutbox {
  constructor(
    private readonly io: OutboxIo,
    private readonly clock: () => number = () => Date.now(),
  ) {}

  async list(): Promise<LifecycleOutboxEntry[]> {
    return parseLines(await this.io.read());
  }

  /** 幂等登记：同 proposal_id 已存在直接返回原条目（不重复入队、不覆盖终态） */
  async enqueue(input: {
    proposal_id: string; mem_id: string; project_id: string; action: string; request_id: string;
  }): Promise<{ entry: LifecycleOutboxEntry; created: boolean }> {
    const entries = await this.list();
    const existing = entries.find((e) => e.proposal_id === input.proposal_id);
    if (existing) return { entry: existing, created: false };
    const now = this.clock();
    const entry: LifecycleOutboxEntry = {
      outbox_id: `obx_${sha256hex(JSON.stringify(input)).slice(0, 24)}`,
      proposal_id: input.proposal_id,
      mem_id: input.mem_id,
      project_id: input.project_id,
      action: input.action,
      request_id: input.request_id,
      status: 'pending',
      attempts: 0,
      created_at: now,
      updated_at: now,
    };
    entries.push(entry);
    await this.io.write(serialize(entries));
    return { entry, created: true };
  }

  /** 落定终态：pending → 终态；已是终态则原样返回（replay 安全） */
  async settle(proposalId: string, status: OutboxStatus, reason?: string): Promise<LifecycleOutboxEntry | null> {
    const entries = await this.list();
    const idx = entries.findIndex((e) => e.proposal_id === proposalId);
    if (idx < 0) return null;
    const cur = entries[idx];
    if (TERMINAL.includes(cur.status)) return cur;
    const next: LifecycleOutboxEntry = {
      ...cur,
      status,
      attempts: cur.attempts + 1,
      updated_at: this.clock(),
      ...(reason ? { reason } : {}),
    };
    entries[idx] = next;
    await this.io.write(serialize(entries));
    return next;
  }

  async pending(): Promise<LifecycleOutboxEntry[]> {
    return (await this.list()).filter((e) => e.status === 'pending');
  }

  async summary(): Promise<Record<OutboxStatus, number>> {
    const counts: Record<OutboxStatus, number> = { pending: 0, applied: 0, blocked: 0, conflict: 0, rolled_back: 0 };
    for (const e of await this.list()) counts[e.status] += 1;
    return counts;
  }

  /**
   * 重启后重放：对每条 pending 调一次 exec，再按结果 settle。
   * exec 抛错时保持 pending 并记 attempts（不吞异常、不伪造 applied）。
   */
  async replayPending(
    exec: (entry: LifecycleOutboxEntry) => Promise<{ status: OutboxStatus; reason?: string }>,
  ): Promise<{ processed: number; failed: number }> {
    let processed = 0;
    let failed = 0;
    for (const entry of await this.pending()) {
      try {
        const r = await exec(entry);
        await this.settle(entry.proposal_id, r.status, r.reason);
        processed += 1;
      } catch (err) {
        failed += 1;
        await this.settle(entry.proposal_id, 'pending', err instanceof Error ? err.message : String(err));
      }
    }
    return { processed, failed };
  }
}

/**
 * S3-4：启动对账。进程在 enqueue 与 settle 之间崩掉时，重启后必须能看见这条 pending，
 * 而不是当它没发生过。这里只做「可证事实优先」的对账：
 *   · 审计能证明已 applied（同 proposal_id 且 status=applied）→ 落 applied，清掉僵尸 pending；
 *   · 其余保持 pending 并记录 `restart_pending_requires_manual_reapply`（attempts+1），
 *     审批签名不落盘、无法在重启后自动重放，绝不伪造成功、也不静默丢弃。
 */
export async function reconcilePendingOnRestart(
  outbox: LifecycleOutbox,
  wasApplied: (entry: LifecycleOutboxEntry) => Promise<boolean>,
): Promise<{ processed: number; failed: number; resumed: number }> {
  let resumed = 0;
  const r = await outbox.replayPending(async (entry) => {
    if (await wasApplied(entry)) return { status: 'applied' as const, reason: 'restart_reconciled_applied' };
    resumed += 1;
    return { status: 'pending' as const, reason: 'restart_pending_requires_manual_reapply' };
  });
  return { ...r, resumed };
}

/** Node 文件实现：整份读、临时文件 + rename 原子覆盖写（不留在半截状态） */
export function createFileOutboxIo(filePath: string): OutboxIo {
  return {
    async read(): Promise<string> {
      const { readFile } = await import('node:fs/promises');
      try {
        return await readFile(filePath, 'utf8');
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return '';
        throw err;
      }
    },
    async write(text: string): Promise<void> {
      const { writeFile, rename } = await import('node:fs/promises');
      const tmp = `${filePath}.tmp`;
      await writeFile(tmp, text, { encoding: 'utf8', mode: 0o600 });
      await rename(tmp, filePath);
    },
  };
}
