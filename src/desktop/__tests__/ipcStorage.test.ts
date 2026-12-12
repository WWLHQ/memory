// IpcStorageBackend 验收：6 方法纯转发到注入的 StorageIpc，参数/返回值透传无误（§5.3 桌面桥接）。
import { describe, it, expect, vi } from 'vitest';
import { IpcStorageBackend, type StorageIpc } from '../ipcStorage.ts';
import type { AuditRecord, CreateProjectInput, Memory, ProjectRecord } from '../../core/memagent/types.ts';

function fakeIpc(): StorageIpc {
  const mem: Memory = { mem_id: 'm1', project_id: 'P1' } as Memory;
  const audit: AuditRecord = { request_id: 'r1', action: 'write', ts: 1, detail: {} } as AuditRecord;
  const project: ProjectRecord = { project_id: 'P1', kind: 'general', created_at: 1, created_by: 'u' };
  return {
    putMemory: vi.fn(async () => {}),
    getMemory: vi.fn(async () => mem),
    listMemories: vi.fn(async () => [mem]),
    deleteMemory: vi.fn(async () => {}),
    appendAudit: vi.fn(async () => {}),
    queryAudit: vi.fn(async () => [audit]),
    // ── 批次46-D6：项目注册表转发（createProject 按输入回显，验真正的透传语义） ──
    createProject: vi.fn(async (input: CreateProjectInput) => ({
      project_id: input.project_id,
      kind: input.kind ?? 'general',
      owner_user_id: input.owner_user_id,
      display_name: input.display_name,
      created_at: 1,
      created_by: input.created_by,
    })),
    getProject: vi.fn(async () => null),
    listProjects: vi.fn(async () => [project]),
  };
}

describe('IpcStorageBackend 转发', () => {
  it('putMemory 透传 Memory', async () => {
    const ipc = fakeIpc();
    const b = new IpcStorageBackend(ipc);
    const m = { mem_id: 'x' } as Memory;
    await b.putMemory(m);
    expect(ipc.putMemory).toHaveBeenCalledWith(m);
  });

  it('getMemory 透传 id 并回传结果', async () => {
    const ipc = fakeIpc();
    const b = new IpcStorageBackend(ipc);
    const r = await b.getMemory('m1');
    expect(ipc.getMemory).toHaveBeenCalledWith('m1');
    expect(r?.mem_id).toBe('m1');
  });

  it('listMemories / deleteMemory / appendAudit / queryAudit 均透传', async () => {
    const ipc = fakeIpc();
    const b = new IpcStorageBackend(ipc);
    const f = { project_id: 'P1' };
    await b.listMemories(f);
    expect(ipc.listMemories).toHaveBeenCalledWith(f);
    await b.deleteMemory('m1');
    expect(ipc.deleteMemory).toHaveBeenCalledWith('m1');
    const a = { request_id: 'r1', action: 'write', ts: 1, detail: {} } as AuditRecord;
    await b.appendAudit(a);
    expect(ipc.appendAudit).toHaveBeenCalledWith(a);
    const q = { action: 'write' as const };
    await b.queryAudit(q);
    expect(ipc.queryAudit).toHaveBeenCalledWith(q);
  });

  it('批次46-D6：createProject / getProject / listProjects 均透传', async () => {
    const ipc = fakeIpc();
    const b = new IpcStorageBackend(ipc);
    const input = { project_id: 'P-new', created_by: 'u-admin' } as const;
    const created = await b.createProject(input);
    expect(ipc.createProject).toHaveBeenCalledWith(input);
    expect(created.project_id).toBe('P-new');
    await b.getProject('P-x');
    expect(ipc.getProject).toHaveBeenCalledWith('P-x');
    const filter = { kind: 'shared' as const };
    await b.listProjects(filter);
    expect(ipc.listProjects).toHaveBeenCalledWith(filter);
  });
});

// 2026-12-06 卡顿根修：全量账本跨进程搬 35MB/50MB，多卡片同屏挂载会反复占满主线程。
// 这一组测试钉住三件事：并发合流、短 TTL 复用、写入立刻失效（不许拿旧读冒充新账本）。
describe('IpcStorageBackend 读合并与缓存', () => {
  it('同一 filter 并发 3 次 queryAudit 只发 1 次 IPC，各自拿到独立数组', async () => {
    const ipc = fakeIpc();
    let resolve!: (v: AuditRecord[]) => void;
    const gate = new Promise<AuditRecord[]>((r) => { resolve = r; });
    (ipc.queryAudit as unknown as ReturnType<typeof vi.fn>).mockImplementation(() => gate);
    const b = new IpcStorageBackend(ipc);
    const p1 = b.queryAudit({});
    const p2 = b.queryAudit({});
    const p3 = b.queryAudit({});
    resolve([{ request_id: 'r1', action: 'write', ts: 1, detail: {} } as AuditRecord]);
    const [a1, a2, a3] = await Promise.all([p1, p2, p3]);
    expect(ipc.queryAudit).toHaveBeenCalledTimes(1);
    expect(a1).toHaveLength(1);
    expect(a1).not.toBe(a2); // 浅拷贝：调用方就地 sort 不会污染别人
    expect(a2).not.toBe(a3);
  });

  it('TTL 内重复读复用结果；写入后立刻重新取（绝不回旧账本）', async () => {
    const ipc = fakeIpc();
    const b = new IpcStorageBackend(ipc);
    await b.queryAudit({});
    await b.queryAudit({});
    expect(ipc.queryAudit).toHaveBeenCalledTimes(1);
    await b.appendAudit({ request_id: 'r2', action: 'write', ts: 2, detail: {} } as AuditRecord);
    await b.queryAudit({});
    expect(ipc.queryAudit).toHaveBeenCalledTimes(2);
  });

  it('不同 filter 不互相顶掉；listMemories 同样合流', async () => {
    const ipc = fakeIpc();
    const b = new IpcStorageBackend(ipc);
    await Promise.all([b.listMemories({ project_id: 'P1' }), b.listMemories({ project_id: 'P1' })]);
    expect(ipc.listMemories).toHaveBeenCalledTimes(1);
    await b.listMemories({ project_id: 'P2' });
    expect(ipc.listMemories).toHaveBeenCalledTimes(2);
    await b.queryAudit({ action: 'write' });
    await b.queryAudit({ action: 'recall' });
    expect(ipc.queryAudit).toHaveBeenCalledTimes(2);
  });

  it('2026-12-12：TTL 到期后缓存条目必须被真正删除，不许把全量账本副本常驻在渲染进程', async () => {
    vi.useFakeTimers();
    try {
      const ipc = fakeIpc();
      const b = new IpcStorageBackend(ipc);
      await b.listMemories({});
      const recent = (b as unknown as { cache: { recent: Map<string, unknown> } }).cache.recent;
      expect(recent.size).toBe(1);
      // 即使之后没人再读同一 filter，定时清理也必须把条目释放掉
      await vi.advanceTimersByTimeAsync(1300);
      expect(recent.size).toBe(0);
      // 再读必须重新走 IPC（不能命中已过期条目）
      await b.listMemories({});
      expect(ipc.listMemories).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
