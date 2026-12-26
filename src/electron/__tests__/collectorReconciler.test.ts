// 批次166/167：collectorService 的 reconciler 真实链路（成功 / 失败 / 退避 / 自动停重试 / 恢复）。
// 真实内核：FileStorage + InMemoryL0BlobStore + 真实 L0Vault + coreWrite 全链路（质量门 / 加密封存 /
// 精确去重 / L1 落库 / 审计），只替换扫描入口（不读真实宿主日志）与会话表写入口。
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FileStorage } from '../../core/memagent/fileStorage.ts';
import { InMemoryL0BlobStore } from '../../core/memagent/l0Store.ts';
import { JsVectorBackend } from '../../core/memagent/vector.ts';
import { createTestVault } from '../../core/memagent/__tests__/l0Kit.ts';
import type { L0Vault } from '../../core/memagent/l0vault.ts';
import type { Memory } from '../../core/memagent/types.ts';
import { createCollectorService, COLLECTOR_INTERVAL_MS, COLLECTOR_BACKOFF_CAP_MS, type CollectorServiceDeps, type CollectorService } from '../collectorService.ts';

const m = vi.hoisted(() => ({
  scanImpl: vi.fn(),
}));

const TRIPLE = { user_id: 'kernel', team_id: 't1', enterprise_id: 'e1' };

// 真实规则门可通过的文本（含版本号/配置项等硬事实，不依赖模型判定；未接 LLM 时模型层 fail-open）
const FACT_A = 'PostgreSQL 16 的逻辑复制支持并行大事务 apply，先在主库创建 logical replication slot 并记录 LSN 位点';
const FACT_B = 'SQLite 在 WAL 模式下仍只有一个写者，busy_timeout 默认是 0，并发写会立刻抛出 SQLITE_BUSY';

const roots: string[] = [];
const services: CollectorService[] = [];
const storages: FileStorage[] = [];

afterEach(() => {
  while (services.length > 0) {
    try { services.pop()!.reconciler.stop(); } catch { /* ignore */ }
  }
  while (storages.length > 0) {
    try { storages.pop()!.close(); } catch { /* ignore */ }
  }
  while (roots.length > 0) {
    const dir = roots.pop()!;
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});
beforeEach(() => {
  m.scanImpl.mockReset();
});

function scanOf(over: Record<string, unknown> = {}) {
  return {
    collected: 0, deduped: 0, roleSkipped: 0, skipped: [], items: [], turns: [], cursors: {}, ts: 1,
    ...over,
  };
}
function item(seq: number, content: string) {
  return { seq, content, agent: 'claude', hash: `h${seq}`, category: 'context', key: `k${seq}` };
}

async function harness(opts: { vaultSetup?: boolean; onSessionsCollected?: (ids: string[]) => void | Promise<void> } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'mam-colrec-'));
  roots.push(root);
  const actionLogs: Array<{ scope: string; action: string; data?: Record<string, unknown>; level?: string }> = [];
  const mlogs: Array<{ step: string; detail?: unknown }> = [];
  const l0Backup = new InMemoryL0BlobStore();
  const storage = new FileStorage(join(root, 'memories.db.json'), {
    l0: l0Backup,
    auditPath: join(root, 'audit.jsonl'),
  });
  storages.push(storage);
  const auditSpy = vi.spyOn(storage, 'appendAudit');
  const { vault } = await createTestVault({ setup: opts.vaultSetup ?? true });
  const vector = new JsVectorBackend();
  const sessionStore = {
    ensureSessions: vi.fn(() => new Map<string, string>([['k1', 'ses_1']])),
    appendTurns: vi.fn(() => ({
      session_ids: ['ses_1'], sessionsCreated: 1, sessionsUpdated: 0, turnsInserted: 1, turnsSkipped: 0,
    })),
    linkTurnMemories: vi.fn(() => 1),
    recordSourceHealth: vi.fn(() => []),
  };
  const deps: CollectorServiceDeps = {
    userData: root,
    libRoot: root,
    collectorCursorFile: join(root, 'collector-cursor.json'),
    sessionBackfillCursorFile: join(root, 'session-backfill.json'),
    storage: storage as never,
    vector: vector as never,
    sessionStore: sessionStore as never,
    tenantTriple: TRIPLE,
    l0Vault: vault as L0Vault,
    l0BackupStore: l0Backup as never,
    getLlmGateway: () => null,
    getRefineQueueDir: () => null,
    sessionSummaryProxyOptions: async () => ({ priceCap: null, costCap: null, usedToday: 0 }),
    appendSessionAudit: vi.fn(async () => {}),
    gateRuntime: () => ({ gateJudge: {}, gateConfig: {} }) as never,
    actionLog: ((scope: string, action: string, data?: unknown, opts?: { level?: string }) => {
      actionLogs.push({ scope, action, data: data as Record<string, unknown>, level: opts?.level });
      return false;
    }) as unknown as CollectorServiceDeps['actionLog'],
    mlog: (step, detail) => { mlogs.push({ step, detail }); },
    env: {},
    platform: 'linux',
    scanSessionLogs: m.scanImpl as never,
    sleep: async () => {},
    ...(opts.onSessionsCollected ? { onSessionsCollected: opts.onSessionsCollected } : {}),
  };
  const svc = await createCollectorService(deps);
  services.push(svc);
  const auditRecords = () => (auditSpy.mock.calls as unknown[][]).map((c) => c[0] as Record<string, unknown>);
  return { root, svc, storage, l0Backup, vault, sessionStore, actionLogs, mlogs, deps, auditSpy, auditRecords };
}

describe('批次166/167：collectorService reconciler 真实链路（真实 coreWrite）', () => {
  it('扫描成功：真实 coreWrite 过质量门→加密封存→落 L1/L0、提交批次、推进游标且无退避', async () => {
    const h = await harness();
    m.scanImpl.mockResolvedValueOnce(scanOf({
      collected: 1,
      items: [item(1, FACT_A)],
      cursors: { claude: { offset: 64 } },
    }));

    const r = await h.svc.runOnce();

    expect(m.scanImpl).toHaveBeenCalledTimes(1);
    expect(r.collected).toBe(1);
    expect(h.svc.getLastApply()).toMatchObject({ written: 1, filtered: 0, duplicated: 0, failed: 0, failed_l0_locked: 0 });
    expect(h.svc.reconciler.consecutiveFails).toBe(0);
    expect(h.actionLogs.filter((x) => x.action === 'backoff')).toHaveLength(0);

    // 内核真的建了行：quality 通过、L1 落盘、L0 密文拆行进 L0 库（行上不留明文密文）
    const rows = await h.storage.listMemories({ project_id: 'P1' }) as Memory[];
    expect(rows).toHaveLength(1);
    expect(rows[0].content).toContain('PostgreSQL 16');
    expect(rows[0].has_l0).toBe(true);
    expect(rows[0].content_l0_enc).toBeUndefined();
    const blobIds = await h.l0Backup.ids();
    expect(blobIds).toEqual([rows[0].mem_id]);
    const blob = await h.l0Backup.get(blobIds[0]);
    expect(blob?.status).toBe('accepted');
    const envelope = JSON.parse(blob!.envelope) as { v?: number; alg?: string; iv?: string; tag?: string; ct?: string };
    expect(envelope).toMatchObject({ v: 2, alg: 'AES-256-GCM' });
    expect(envelope.iv && envelope.tag && envelope.ct).toBeTruthy();
    expect(blob?.envelope).not.toContain('PostgreSQL');
    expect(blob?.owner_user_id).toBe('kernel');

    // 审计是真落盘：write 记录 dedup=new，且 audit.jsonl 有内容
    const writes = h.auditRecords().filter((x) => x.action === 'write' && (x.detail as Record<string, unknown>)?.source === 'collector');
    expect(writes).toHaveLength(1);
    expect((writes[0].detail as Record<string, unknown>).dedup).toBe('new');
    const auditFile = join(h.root, 'audit.jsonl');
    expect(existsSync(auditFile)).toBe(true);
    expect(readFileSync(auditFile, 'utf8')).toContain('"action":"write"');

    const cursorFile = join(h.root, 'collector-cursor.json');
    expect(existsSync(cursorFile)).toBe(true);
    const saved = JSON.parse(readFileSync(cursorFile, 'utf8')) as { cursor: Record<string, unknown> };
    expect(saved.cursor).toEqual({ claude: { offset: 64 } });
    expect(h.mlogs.some((x) => x.step === 'collector:backoff')).toBe(false);
  });

  it('扫描抛错：返回占位跳过项、记退避（fails=1 且间隔落在 2×interval ±20%）、游标不落盘', async () => {
    const h = await harness();
    m.scanImpl.mockRejectedValueOnce(new Error('disk read boom'));

    const r = await h.svc.runOnce();

    expect(r.collected).toBe(0);
    expect(r.skipped[0]).toContain('采集异常: disk read boom');
    expect(h.svc.reconciler.consecutiveFails).toBe(1);
    expect(existsSync(join(h.root, 'collector-cursor.json'))).toBe(false);

    const backoff = h.actionLogs.find((x) => x.action === 'backoff');
    expect(backoff).toBeTruthy();
    expect(backoff!.data).toMatchObject({ fails: 1, reason: '采集异常: disk read boom' });
    const delay = Number(backoff!.data!.delayMs);
    expect(delay).toBeGreaterThanOrEqual(COLLECTOR_INTERVAL_MS * 2 * 0.8);
    expect(delay).toBeLessThanOrEqual(COLLECTOR_INTERVAL_MS * 2 * 1.2);
    expect(h.mlogs.some((x) => x.step === 'collector:backoff')).toBe(true);
  });

  it('写失败（write_failed）：真实 coreWrite 第一条成功、第二条落库报错 → 部分写入不推游标、记 cursor-hold 与错误审计', async () => {
    const h = await harness();
    m.scanImpl.mockResolvedValueOnce(scanOf({
      collected: 2,
      items: [item(1, FACT_A), item(2, FACT_B)],
      cursors: { claude: { offset: 120 } },
    }));
    const origPut = h.storage.putMemory.bind(h.storage);
    let puts = 0;
    const putSpy = vi.spyOn(h.storage, 'putMemory').mockImplementation(async (mem, meta) => {
      puts += 1;
      if (puts === 2) throw new Error('disk full');
      return origPut(mem, meta);
    });

    const r = await h.svc.runOnce();

    expect(putSpy).toHaveBeenCalled();
    expect(r.skipped[0]).toContain('collector:round-not-advanced(write_failed)');
    expect(h.svc.getLastApply()).toMatchObject({ written: 1, filtered: 0, failed: 1, failed_l0_locked: 0 });
    expect(h.svc.reconciler.consecutiveFails).toBe(1);
    expect(existsSync(join(h.root, 'collector-cursor.json'))).toBe(false);
    // 第一条真的落进库；第二条因落库错误未建行
    const rows = await h.storage.listMemories({ project_id: 'P1' }) as Memory[];
    expect(rows).toHaveLength(1);
    expect(rows[0].content).toContain('PostgreSQL 16');

    const hold = h.mlogs.find((x) => x.step === 'collector:cursor-hold');
    expect(hold?.detail).toMatchObject({ failed: 1, failed_l0_locked: 0, reason: 'write_failed' });
    const auditErr = h.auditRecords().find((rec) => (rec.detail as Record<string, unknown> | undefined)?.error === 'disk full');
    expect(auditErr).toBeTruthy();
  });

  it('L0 写密钥未解锁（l0_locked）：真实 coreWrite 抛 E_L0_LOCKED，原因码优先于 write_failed，游标不推进', async () => {
    const h = await harness({ vaultSetup: false });
    m.scanImpl.mockResolvedValueOnce(scanOf({
      collected: 1,
      items: [item(1, FACT_A)],
      cursors: { claude: { offset: 200 } },
    }));

    const r = await h.svc.runOnce();

    expect(r.skipped[0]).toContain('collector:round-not-advanced(l0_locked)');
    expect(h.svc.getLastApply()).toMatchObject({ written: 0, failed: 1, failed_l0_locked: 1 });
    const hold = h.mlogs.find((x) => x.step === 'collector:cursor-hold');
    expect(hold?.detail).toMatchObject({ failed: 1, failed_l0_locked: 1, reason: 'l0_locked' });
    expect(existsSync(join(h.root, 'collector-cursor.json'))).toBe(false);
    expect(h.svc.reconciler.consecutiveFails).toBe(1);
    expect(await h.storage.listMemories({ project_id: 'P1' })).toHaveLength(0);
    expect(await h.l0Backup.ids()).toHaveLength(0);
    const auditErr = h.auditRecords().find((rec) => (rec.detail as Record<string, unknown> | undefined)?.l0_locked === true);
    expect(auditErr).toBeTruthy();
  });

  it('提交失败（commit_failed）：即使已写入也不推进游标，原因如实可辨', async () => {
    const h = await harness();
    const commitSpy = vi.spyOn(h.storage, 'commitBatch').mockImplementationOnce(() => { throw new Error('commit boom'); });
    m.scanImpl.mockResolvedValueOnce(scanOf({ cursors: { claude: { offset: 300 } } }));

    const r = await h.svc.runOnce();

    expect(commitSpy).toHaveBeenCalled();
    expect(r.skipped[0]).toContain('collector:round-not-advanced(commit_failed)');
    expect(h.svc.getLastApply()).not.toBeNull();
    expect(existsSync(join(h.root, 'collector-cursor.json'))).toBe(false);
    expect(h.svc.reconciler.consecutiveFails).toBe(1);
    expect(h.mlogs.some((x) => x.step === 'collector:commit-error')).toBe(true);
  });

  it('会话轮次落库失败：抛 session-ingest-failed，游标不推进并计为失败', async () => {
    const h = await harness();
    m.scanImpl.mockResolvedValueOnce(scanOf({
      collected: 0,
      turns: [{ session_key: 'k1', role: 'user', content: 'hi', ts: 1 }],
      cursors: { claude: { offset: 400 } },
    }));
    h.sessionStore.appendTurns.mockImplementationOnce(() => { throw new Error('sqlite busy'); });

    const r = await h.svc.runOnce();

    expect(r.skipped[0]).toContain('collector:session-ingest-failed(sqlite busy)');
    expect(existsSync(join(h.root, 'collector-cursor.json'))).toBe(false);
    expect(h.svc.reconciler.consecutiveFails).toBe(1);
    const ingestErr = h.actionLogs.find((x) => x.action === 'ingest-failed');
    expect(ingestErr?.data).toMatchObject({ error: 'sqlite busy' });
  });

  it('真实内核质量门拦截：低信号内容记 filtered、不建 L1 行，原文密文进 L0 备份库（bak_）', async () => {
    const h = await harness();
    m.scanImpl.mockResolvedValueOnce(scanOf({
      collected: 1,
      items: [item(1, '好的')],
      cursors: { claude: { offset: 500 } },
    }));

    const r = await h.svc.runOnce();

    expect(r.skipped).toEqual([]);
    expect(h.svc.getLastApply()).toMatchObject({ written: 0, filtered: 1, duplicated: 0, failed: 0 });
    expect(h.svc.reconciler.consecutiveFails).toBe(0);
    expect(await h.storage.listMemories({ project_id: 'P1' })).toHaveLength(0);
    const backupIds = await h.l0Backup.ids();
    expect(backupIds).toHaveLength(1);
    expect(backupIds[0].startsWith('bak_')).toBe(true);
    const blob = await h.l0Backup.get(backupIds[0]);
    expect(blob?.status).toBe('filtered');
    expect(blob?.filter_code).toBe('thin');
    // filtered 不算失败：游标照常推进
    const saved = JSON.parse(readFileSync(join(h.root, 'collector-cursor.json'), 'utf8')) as { cursor: Record<string, unknown> };
    expect(saved.cursor).toEqual({ claude: { offset: 500 } });
  });

  it('真实内核精确去重：第二轮同内容落库返回 duplicated，不新增行且不重复计费写入', async () => {
    const h = await harness();
    m.scanImpl.mockResolvedValueOnce(scanOf({
      collected: 1, items: [item(1, FACT_A)], cursors: { claude: { offset: 600 } },
    }));
    await h.svc.runOnce();
    const first = (await h.storage.listMemories({ project_id: 'P1' }) as Memory[])[0];
    expect(first).toBeTruthy();

    m.scanImpl.mockResolvedValueOnce(scanOf({
      collected: 1, items: [item(2, FACT_A)], cursors: { claude: { offset: 700 } },
    }));
    await h.svc.runOnce();

    expect(h.svc.getLastApply()).toMatchObject({ written: 0, filtered: 0, duplicated: 1, failed: 0 });
    const rows = await h.storage.listMemories({ project_id: 'P1' }) as Memory[];
    expect(rows).toHaveLength(1);
    expect(rows[0].mem_id).toBe(first.mem_id);
    const auditDup = h.auditRecords().find((rec) => (rec.detail as Record<string, unknown> | undefined)?.dedup === 'exact_duplicate');
    expect(auditDup).toBeTruthy();
    const saved = JSON.parse(readFileSync(join(h.root, 'collector-cursor.json'), 'utf8')) as { cursor: Record<string, unknown> };
    expect(saved.cursor).toEqual({ claude: { offset: 700 } });
  });

  it('连续失败 6 次：退避递增并封顶 2h、自动停重试；成功一次即归零恢复并推进游标', async () => {
    const h = await harness();
    m.scanImpl.mockRejectedValue(new Error('down'));

    for (let i = 1; i <= 6; i += 1) {
      await h.svc.runOnce();
      expect(h.svc.reconciler.consecutiveFails).toBe(i);
    }

    const backoffs = h.actionLogs.filter((x) => x.action === 'backoff');
    expect(backoffs.map((x) => x.data?.fails)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(Number(backoffs[4].data?.delayMs)).toBe(COLLECTOR_BACKOFF_CAP_MS);
    expect(Number(backoffs[5].data?.delayMs)).toBe(COLLECTOR_BACKOFF_CAP_MS);
    expect(h.svc.reconciler.autoRetryStopped).toBe(true);
    const stopped = h.actionLogs.find((x) => x.action === 'backoff-auto-stopped');
    expect(stopped?.data).toMatchObject({ fails: 6, reason: '采集异常: down' });

    m.scanImpl.mockResolvedValueOnce(scanOf({ cursors: { claude: { offset: 800 } } }));
    const r = await h.svc.runOnce();

    expect(r.skipped).toEqual([]);
    expect(h.svc.reconciler.consecutiveFails).toBe(0);
    expect(h.svc.reconciler.autoRetryStopped).toBe(false);
    const recovered = h.actionLogs.find((x) => x.action === 'backoff-recovered');
    expect(recovered?.data).toMatchObject({ prevFails: 6 });
    const saved = JSON.parse(readFileSync(join(h.root, 'collector-cursor.json'), 'utf8')) as { cursor: Record<string, unknown> };
    expect(saved.cursor).toEqual({ claude: { offset: 800 } });
  });

  it('采集成功即回调 onSessionsCollected（采集一次触发一次）；回调失败只记日志、不阻断采集与游标', async () => {
    const seen: string[][] = [];
    const h = await harness({ onSessionsCollected: (ids) => { seen.push([...ids]); } });
    m.scanImpl.mockResolvedValueOnce(scanOf({
      collected: 1,
      items: [item(1, FACT_A)],
      turns: [{ session_key: 'k1', role: 'user', content: '用户提问', seq: 1 }],
      cursors: { claude: { offset: 64 } },
    }));
    const r = await h.svc.runOnce();
    expect(r.collected).toBe(1);
    expect(seen).toEqual([['ses_1']]);
    expect(h.mlogs.some((x) => x.step === 'vault-export:auto-fail')).toBe(false);
    // 未采集到会话就不触发（采集一次才导出一次）
    m.scanImpl.mockResolvedValueOnce(scanOf({ cursors: { claude: { offset: 128 } } }));
    await h.svc.runOnce();
    expect(seen).toEqual([['ses_1']]);

    const h2 = await harness({
      onSessionsCollected: async () => { throw new Error('Vault 不可写'); },
    });
    m.scanImpl.mockResolvedValueOnce(scanOf({
      collected: 1,
      items: [item(1, FACT_A)],
      turns: [{ session_key: 'k1', role: 'user', content: '用户提问', seq: 1 }],
      cursors: { claude: { offset: 64 } },
    }));
    const r2 = await h2.svc.runOnce();
    expect(r2.collected).toBe(1);
    expect(h2.svc.reconciler.consecutiveFails).toBe(0);
    expect(h2.mlogs.some((x) => x.step === 'vault-export:auto-fail')).toBe(true);
    const saved2 = JSON.parse(readFileSync(join(h2.root, 'collector-cursor.json'), 'utf8')) as { cursor: Record<string, unknown> };
    expect(saved2.cursor).toEqual({ claude: { offset: 64 } });
  });
});
