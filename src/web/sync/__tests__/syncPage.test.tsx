// 批次42-C / 批次64：同步页验收 —— runSync 真实报告、P0 诚实性、三页签版式、裁决三选一、
// 对账活行/墓碑拆分、通道状态与「平局入队」语义。组件层 mock coreSyncPage，逻辑层走真内核引擎。
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { SyncHub, sha256hex, stampForSync, syncUp } from '../../../core/memagent/sync.ts';
import {
  hubOverview, listResolvedConflicts, listSyncConflicts, resolveConflict, runSync, syncChannels,
} from '../coreSyncPage.ts';
import type { Memory, SyncReport } from '../../../core/memagent/types.ts';
import type { SyncConflict } from '../../../core/memagent/sync.ts';

const NOW = 1_800_000_000_000;
function mem(o: Partial<Memory> = {}): Memory {
  return {
    mem_id: 'm1', project_id: 'P1', enterprise_id: 'e1', team_id: 't1',
    category: 'fact', layer: 'L2', content: 'same moment edit',
    decay_class: 'hot', pinned: false, locked: false, version: 1, created_at: NOW, updated_at: NOW,
    ...o,
  } as Memory;
}

describe('coreSyncPage（逻辑层）', () => {
  it('runSync：push+pull 两次真跑 → 汇总真实报告（绝不伪造）', async () => {
    const calls: Array<{ direction: string }> = [];
    const agent = {
      async sync(req: { direction: 'push' | 'pull'; project_id: string }): Promise<SyncReport> {
        calls.push({ direction: req.direction });
        if (req.direction === 'push') {
          return { pushed: 2, pulled: 0, conflicts: 1, request_id: 'r1', audit: { request_id: 'r1', action: 'sync' }, dedup: 1, behind: 1, lww: 1, l0_skipped: 3 };
        }
        return { pushed: 0, pulled: 5, conflicts: 0, request_id: 'r2', audit: { request_id: 'r2', action: 'sync' }, cursor: 42 };
      },
    };
    const r = await runSync({ agent, team_id: 't1' });
    expect(calls.map((c) => c.direction)).toEqual(['push', 'pull']);
    expect(r).toMatchObject({ ok: true, pushed: 2, pulled: 5, conflicts: 1, dedup: 1, behind: 1, lww: 1, l0_skipped: 3, cursor: 42, team_id: 't1' });
  });

  it('runSync：上行未返回 → pushed/pulled 必须是 null（不能用 0 冒充），并带真实错误码与阶段', async () => {
    const agent = {
      async sync(): Promise<SyncReport> {
        throw Object.assign(new Error('同步中枢未就绪'), { code: 'E_NOT_IMPLEMENTED' });
      },
    };
    const r = await runSync({ agent, team_id: 't1' });
    expect(r.ok).toBe(false);
    expect(r.code).toBe('E_NOT_IMPLEMENTED');
    expect(r.phase).toBe('push');
    expect(r.pushed).toBeNull();
    expect(r.pulled).toBeNull();
    expect(r.error).toContain('同步中枢未就绪');
  });

  it('runSync：上行成功、下行失败 → pushed 保留真实值，pulled 为 null', async () => {
    let n = 0;
    const agent = {
      async sync(): Promise<SyncReport> {
        n += 1;
        if (n === 1) return { pushed: 4, pulled: 0, conflicts: 0, request_id: 'r1', audit: { request_id: 'r1', action: 'sync' } };
        throw Object.assign(new Error('下行失败'), { code: 'E_SYNC_FAILED' });
      },
    };
    const r = await runSync({ agent, team_id: 't1' });
    expect(r).toMatchObject({ ok: false, pushed: 4, pulled: null, phase: 'pull', code: 'E_SYNC_FAILED' });
  });

  it('syncChannels：直读真实中枢游标/审计；三条真实通道；不再伪造 L0 通道行', async () => {
    const hub = new SyncHub();
    const local = { async listMemories() { return [mem({ mem_id: 'm_ch', content: 'channel row' })]; }, async putMemory() { /* noop */ } };
    await syncUp(local, hub, 'desktop');
    const v = await syncChannels({ hub, team_id: 't1' });
    expect(v.ok).toBe(true);
    expect(v.node.status).toBe('ok');
    expect(v.audit_count).toBe(hub.auditCount());
    expect(v.last_up_count).toBe(1);
    expect(v.channels.map((c) => c.channel)).toEqual(['团队记忆', '同步审计', '冲突裁决']);
    expect(v.channels.some((c) => c.channel.includes('L0'))).toBe(false);
    expect(v.recent.some((r) => r.action === 'sync_up')).toBe(true);
    // 绝不出现演示节点 node-1/node-2
    expect(JSON.stringify(v)).not.toMatch(/node-[12]/);
  });

  it('syncChannels：sync_fail 只表示平局入队，不得渲染成「上行失败」', async () => {
    const hub = new SyncHub();
    const web = { async listMemories() { return [mem({ mem_id: 'm_cf', content: 'web value', vclock: { web: 1 } })]; }, async putMemory() { /* noop */ } };
    await syncUp(web, hub, 'web');
    const desk = { async listMemories() { return [mem({ mem_id: 'm_cf', content: 'desk value', vclock: { desktop: 1 } })]; }, async putMemory() { /* noop */ } };
    await syncUp(desk, hub, 'desktop');
    const v = await syncChannels({ hub, team_id: 't1' });
    expect(v.ok).toBe(true);
    expect(v.pending_conflicts).toBe(1);
    expect(JSON.stringify(v.channels)).not.toContain('上行失败');
    const queue = v.channels.find((c) => c.channel === '冲突裁决');
    expect(queue?.last_action).toBe('平局入队');
    expect(queue?.status).toBe('warn');
    expect(queue?.detail).toContain('1 条待裁决');
  });

  it('syncChannels：中枢不可达 → ok:false + 错误码（浏览器降级如实）', async () => {
    const v = await syncChannels({
      hub: {
        listConflicts: async () => [],
        resolve: async () => ({ conflict_id: 'x', winner: 'local', status: 'not_found', mem_ids: [] }),
        reconcile: async () => ({ items: [], losers: [], missing_local: [] }),
        getCursor: async () => { throw Object.assign(new Error('宿主桥未就绪'), { code: 'E_NOT_IMPLEMENTED' }); },
      },
      team_id: 't1',
    });
    expect(v.ok).toBe(false);
    expect(v.code).toBe('E_NOT_IMPLEMENTED');
    expect(v.node.status).toBe('fail');
    expect(v.channels.every((c) => c.status === 'fail')).toBe(true);
    expect(v.last_up_count).toBeNull();
    expect(v.recent).toEqual([]);
  });

  it('裁决链路：真冲突 → list → resolve local → 队列清空 + 已处理历史可查', async () => {
    const hub = new SyncHub();
    const other = { async listMemories() { return [mem({ mem_id: 'm1', content: 'web version', vclock: { web: 1 } })]; }, async putMemory() { /* noop */ } };
    await syncUp(other, hub, 'web');
    const desk = { async listMemories() { return [mem({ content: 'desktop version', vclock: { desktop: 1 } })]; }, async putMemory() { /* noop */ } };
    await syncUp(desk, hub, 'desktop');
    const ctx = { hub, team_id: 't1' };
    const pending: SyncConflict[] = await listSyncConflicts(ctx);
    expect(pending).toHaveLength(1);
    expect(pending[0].local?.content).toBe('desktop version');
    expect(pending[0].remote?.content).toBe('web version');
    const r = await resolveConflict(pending[0].conflict_id, 'local', ctx);
    expect(r).toMatchObject({ status: 'resolved', winner: 'local', mem_ids: ['m1'] });
    expect(await listSyncConflicts(ctx)).toHaveLength(0);
    expect(hub.audits.some((a) => a.action === 'conflict_resolve')).toBe(true);
    const history = await listResolvedConflicts(ctx);
    expect(history.ok).toBe(true);
    expect(history.items[0]).toMatchObject({ conflict_id: pending[0].conflict_id, winner: 'local' });
  });

  it('resolve 已处理冲突 → 明确报错，不再静默返回成功', async () => {
    const hub = new SyncHub();
    const other = { async listMemories() { return [mem({ mem_id: 'm1', content: 'web version', vclock: { web: 1 } })]; }, async putMemory() { /* noop */ } };
    await syncUp(other, hub, 'web');
    const desk = { async listMemories() { return [mem({ content: 'desktop version', vclock: { desktop: 1 } })]; }, async putMemory() { /* noop */ } };
    await syncUp(desk, hub, 'desktop');
    const ctx = { hub, team_id: 't1' };
    const [c] = await listSyncConflicts(ctx);
    await resolveConflict(c.conflict_id, 'remote', ctx);
    await expect(resolveConflict(c.conflict_id, 'remote', ctx)).rejects.toMatchObject({ code: 'E_SYNC_STATE' });
  });

  it('两边都留：生成两个新 mem_id 并带来源标签，原记录转墓碑', async () => {
    const hub = new SyncHub();
    const other = { async listMemories() { return [mem({ mem_id: 'm1', content: 'web version', vclock: { web: 1 } })]; }, async putMemory() { /* noop */ } };
    await syncUp(other, hub, 'web');
    const desk = { async listMemories() { return [mem({ content: 'desktop version', vclock: { desktop: 1 } })]; }, async putMemory() { /* noop */ } };
    await syncUp(desk, hub, 'desktop');
    const [c] = await listSyncConflicts({ hub, team_id: 't1' });
    const r = await resolveConflict(c.conflict_id, 'both', { hub, team_id: 't1' });
    expect(r.status).toBe('resolved');
    expect(r.mem_ids).toHaveLength(2);
    expect(new Set(r.mem_ids).size).toBe(2);
    const all = hub.reconcile({ team_id: 't1' }).items;
    expect(all.find((m) => m.mem_id === 'm1')?.deleted).toBe(true);
    const a = all.find((m) => m.mem_id === r.mem_ids[0]);
    const b = all.find((m) => m.mem_id === r.mem_ids[1]);
    expect(a?.tags).toContain('sync-src:local');
    expect(b?.tags).toContain('sync-src:remote');
    expect([a?.content, b?.content].sort()).toEqual(['desktop version', 'web version']);
  });

  it('hubOverview：活行/墓碑拆开计数；镜像失败时全部 null，绝不写 0', async () => {
    const hub = new SyncHub();
    const local = { async listMemories() { return [mem({ mem_id: 'm_ok', content: 'fine row' })]; }, async putMemory() { /* noop */ } };
    await syncUp(local, hub, 'desktop');
    const r = await hubOverview({ hub, team_id: 't1' });
    expect(r).toMatchObject({ ok: true, mirror_rows: 1, mirror_live: 1, mirror_tombstones: 0, losers: 0, integrity_issues: [], team_id: 't1' });
    expect(sha256hex('abc')).toBe(sha256hex(stampForSync(mem(), 'desktop') && 'abc'));

    const failed = await hubOverview({
      hub: {
        listConflicts: async () => [],
        resolve: async () => ({ conflict_id: 'x', winner: 'local', status: 'not_found', mem_ids: [] }),
        reconcile: async () => { throw Object.assign(new Error('中枢离线'), { code: 'E_SYNC_HUB_UNREACHABLE' }); },
      },
      team_id: 't1',
    });
    expect(failed.ok).toBe(false);
    expect(failed.mirror_rows).toBeNull();
    expect(failed.mirror_live).toBeNull();
    expect(failed.mirror_tombstones).toBeNull();
    expect(failed.losers).toBeNull();
    expect(failed.integrity_issues).toBeNull();
    expect(failed.code).toBe('E_SYNC_HUB_UNREACHABLE');
  });
});

describe('SyncPage（组件层）', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  function channelsDefault() {
    return {
      ok: true,
      node: {
        name: '本机同步中枢（PgSyncHub）', status: 'ok' as const, detail: '进程内 pglite',
        info: {
          backend: 'pglite' as const, endpoint: 'pglite://sync-hub', version: 'PostgreSQL 17.0',
          database: 'postgres', latency_ms: 2.1, connections: { active: 1, max: 100 },
          checked_at: NOW, multi_tenant: false,
        },
      },
      cursor: 0, audit_count: 0, pending_conflicts: 0,
      last_sync_at: null, last_success_at: null, last_success_duration_ms: null,
      last_up_count: null, last_down_count: null, recent: [],
      channels: [
        { channel: '团队记忆', direction: '双向' as const, cursor: 0, lag: null, last_at: null, last_action: null, status: 'idle' as const, detail: '待回传 0 · 下行落后 0' },
        { channel: '同步审计', direction: '上行' as const, cursor: 0, lag: 0, last_at: null, last_action: null, status: 'ok' as const, detail: '随同步事务写入' },
        { channel: '冲突裁决', direction: '人工' as const, cursor: 0, lag: 0, last_at: null, last_action: null, status: 'ok' as const, detail: '无待裁决' },
      ],
    };
  }

  function mockCore(impl: {
    runSync?: typeof runSync;
    runReconcile?: typeof import('../coreSyncPage.ts').runReconcile;
    listSyncConflicts?: typeof listSyncConflicts;
    listResolvedConflicts?: typeof listResolvedConflicts;
    resolveConflict?: typeof resolveConflict;
    hubOverview?: typeof hubOverview;
    syncChannels?: typeof syncChannels;
    rebuildMirror?: typeof import('../coreSyncPage.ts').rebuildMirror;
  }): void {
    vi.doMock('../coreSyncPage.ts', () => ({
      runSync: impl.runSync ?? vi.fn(),
      runReconcile: impl.runReconcile ?? vi.fn(async () => ({ ok: true, backfilled: 0, integrity_issues: [], duration_ms: 12 })),
      listSyncConflicts: impl.listSyncConflicts ?? vi.fn(async () => []),
      listResolvedConflicts: impl.listResolvedConflicts ?? vi.fn(async () => ({ ok: true, items: [] })),
      resolveConflict: impl.resolveConflict ?? vi.fn(),
      rebuildMirror: impl.rebuildMirror ?? vi.fn(async () => ({ ok: true, deleted: { memories: 0, losers: 0, conflicts: 0, seen: 0 } })),
      hubOverview: impl.hubOverview ?? vi.fn(async () => ({
        ok: true, mirror_rows: 0, mirror_live: 0, mirror_tombstones: 0, losers: 0,
        integrity_issues: [], local_memories: 0, local_tombstones: 0, local_pending: 0,
        local_audits: 0, team_id: 't1',
      })),
      syncChannels: impl.syncChannels ?? vi.fn(async () => channelsDefault()),
    }));
  }

  async function mountPage() {
    const { SyncPage } = await import('../SyncPage.tsx');
    return render(<SyncPage />);
  }

  it('立即同步失败：pushed/pulled 显示「未取数」，toast 带错误码，不显示 0 冒充', async () => {
    mockCore({
      runSync: vi.fn(async () => ({
        ok: false, pushed: null, pulled: null, conflicts: null, team_id: 't1',
        phase: 'push' as const, code: 'E_NOT_IMPLEMENTED', error: '中枢未就绪',
      })),
    });
    const { unmount } = await mountPage();
    fireEvent.click(screen.getByTestId('btnSyncNow'));
    await waitFor(() => expect(screen.getByTestId('syncToast')).toHaveTextContent('同步失败'));
    expect(screen.getByTestId('syncToast')).toHaveTextContent('E_NOT_IMPLEMENTED');
    expect(screen.getByTestId('pushed')).toHaveTextContent('未取数');
    expect(screen.getByTestId('pulled')).toHaveTextContent('未取数');
    expect(screen.getByTestId('sync-error')).toBeInTheDocument();
    unmount();
  });

  it('下行失败：上行真实统计与 L0 排除保留，不把整轮写成「上行未完成」', async () => {
    mockCore({
      runSync: vi.fn(async () => ({
        ok: false, pushed: 4, pulled: null, conflicts: 1, dedup: 2, behind: 1, lww: 3, l0_skipped: 2,
        team_id: 't1', phase: 'pull' as const, code: 'E_SYNC_FAILED', error: '下行失败',
      })),
    });
    const { unmount } = await mountPage();
    fireEvent.click(screen.getByTestId('btnSyncNow'));
    const report = () => screen.getByTestId('sync-report');
    await waitFor(() => expect(report()).toHaveTextContent('上行 4 条'));
    expect(screen.getByTestId('pushed')).toHaveTextContent('4');
    expect(screen.getByTestId('pulled')).toHaveTextContent('未取数');
    expect(screen.getByTestId('l0skipped')).toHaveTextContent('2');
    expect(report()).toHaveTextContent('LWW 胜 3');
    expect(report()).not.toHaveTextContent('上行未完成');
    unmount();
  });

  it('对账读取失败：指纹异常写「未取数」，不得用「无」冒充已检查', async () => {
    mockCore({
      hubOverview: vi.fn(async () => ({ ok: false, error: '中枢未就绪', team_id: 't1', mirror_rows: null, mirror_live: null, mirror_tombstones: null, losers: null, integrity_issues: null, local_memories: 0, local_tombstones: 0, local_pending: 0, local_audits: 0 })),
    });
    const { unmount } = await mountPage();
    await waitFor(() => expect(screen.getByTestId('overview-error')).toHaveTextContent('中枢不可用'));
    const row = screen.getByText('指纹异常').closest('tr');
    expect(row).not.toBeNull();
    expect(within(row as HTMLElement).getAllByText('未取数')).toHaveLength(2);
    expect(within(row as HTMLElement).queryByText('无')).toBeNull();
    expect(screen.getByTestId('losers')).toHaveTextContent('未取数');
    unmount();
  });

  it('版式：三页签 + sync-grid 双栏 + 同步/对账/待裁决/节点卡；底部「形态」说明条已删除', async () => {
    mockCore({});
    const { unmount } = await mountPage();
    expect(screen.getByTestId('sync-tab-0')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('sync-tab-1')).toHaveAttribute('aria-selected', 'false');
    expect(screen.getByTestId('sync-tab-2')).toHaveAttribute('aria-selected', 'false');
    expect(screen.getByText('镜像对账')).toBeInTheDocument();
    expect(screen.getByText('同步范围')).toBeInTheDocument();
    expect(screen.getByText('最近同步')).toBeInTheDocument();
    expect(screen.queryByText('形态')).toBeNull();
    expect(screen.getByTestId('pushed')).toHaveTextContent('未取数');
    expect(screen.getByTestId('pulled')).toHaveTextContent('未取数');
    unmount();
  });

  it('「仅对账」走真实 runReconcile 并在 toast 报补缺条数', async () => {
    const runReconcile = vi.fn(async () => ({ ok: true, backfilled: 3, integrity_issues: [], duration_ms: 30 }));
    mockCore({ runReconcile });
    const { unmount } = await mountPage();
    fireEvent.click(screen.getByTestId('btnReconcile'));
    await waitFor(() => expect(runReconcile).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByTestId('syncToast')).toHaveTextContent('补缺 3 行'));
    unmount();
  });

  it('冲突卡：行内二次确认后调用 resolve；成功后队列清空并显示诚实空态', async () => {
    const conflict = {
      conflict_id: 'cf_x', mem_id: 'm1', team_id: 't1', project_id: 'P1',
      local: mem({ content: 'local text' }), remote: mem({ content: 'remote text' }),
      local_form: 'desktop' as const, remote_form: 'web' as const, status: 'pending' as const,
    };
    let pending: SyncConflict[] = [conflict];
    const resolveConflictMock = vi.fn(async (id: string) => {
      pending = pending.filter((c) => c.conflict_id !== id);
      return { conflict_id: id, winner: 'local' as const, status: 'resolved' as const, mem_ids: ['m1'] };
    });
    mockCore({
      listSyncConflicts: vi.fn(async () => pending),
      resolveConflict: resolveConflictMock,
    });
    const { unmount } = await mountPage();
    await waitFor(() => expect(screen.getByTestId('conflict-cf_x')).toBeInTheDocument());
    expect(screen.getByText('local text')).toBeInTheDocument();
    expect(screen.getByText('remote text')).toBeInTheDocument();
    fireEvent.click(screen.getByText('保留本端'));
    expect(screen.getByText(/确认保留本端/)).toBeInTheDocument();
    fireEvent.click(screen.getByText('确认'));
    await waitFor(() => expect(resolveConflictMock).toHaveBeenCalledWith('cf_x', 'local'));
    await waitFor(() => expect(screen.getByTestId('noConflicts')).toBeInTheDocument());
    unmount();
  });

  it('两边都留：确认文案与成功 toast 明确两条新记忆', async () => {
    const conflict = {
      conflict_id: 'cf_b', mem_id: 'm2', team_id: 't1', project_id: 'P1',
      local: mem({ mem_id: 'm2', content: 'a' }), remote: mem({ mem_id: 'm2', content: 'b' }),
      local_form: 'desktop' as const, remote_form: 'web' as const, status: 'pending' as const,
    };
    const resolveConflictMock = vi.fn(async (id: string) => ({
      conflict_id: id, winner: 'both' as const, status: 'resolved' as const, mem_ids: ['n1', 'n2'],
    }));
    mockCore({
      listSyncConflicts: vi.fn(async () => [conflict]),
      resolveConflict: resolveConflictMock,
    });
    const { unmount } = await mountPage();
    await waitFor(() => expect(screen.getByTestId('conflict-cf_b')).toBeInTheDocument());
    fireEvent.click(within(screen.getByTestId('conflict-cf_b')).getByText('两边都留'));
    expect(screen.getByText(/生成两条带来源的新记忆/)).toBeInTheDocument();
    fireEvent.click(screen.getByText('确认'));
    await waitFor(() => expect(resolveConflictMock).toHaveBeenCalledWith('cf_b', 'both'));
    await waitFor(() => expect(screen.getByTestId('syncToast')).toHaveTextContent('生成 2 条新记忆'));
    unmount();
  });

  it('裁决失败（如权限 403）：错误如实展示，不假装成功', async () => {
    mockCore({
      listSyncConflicts: vi.fn(async () => [{
        conflict_id: 'cf_y', mem_id: 'm1', team_id: 't1', project_id: 'P1',
        local: mem(), remote: mem(), local_form: 'desktop' as const, remote_form: 'web' as const, status: 'pending' as const,
      }]),
      resolveConflict: vi.fn(async () => { throw new Error('需要管理员权限（403）'); }),
    });
    const { unmount } = await mountPage();
    await waitFor(() => expect(screen.getByTestId('conflict-cf_y')).toBeInTheDocument());
    fireEvent.click(screen.getByText('保留镜像'));
    fireEvent.click(screen.getByText('确认'));
    await waitFor(() => expect(screen.getByTestId('syncToast')).toHaveTextContent('裁决失败'));
    expect(screen.getByTestId('syncToast')).toHaveTextContent('403');
    unmount();
  });

  it('通道页：三条真实通道按设计表头渲染；节点/重建卡可见', async () => {
    mockCore({});
    const { unmount } = await mountPage();
    fireEvent.click(screen.getByTestId('sync-tab-2'));
    await waitFor(() => expect(screen.getByTestId('channel-table')).toBeInTheDocument());
    expect(screen.getByText('团队记忆')).toBeInTheDocument();
    expect(screen.getByText('同步审计')).toBeInTheDocument();
    expect(screen.getByText('冲突裁决')).toBeInTheDocument();
    expect(screen.getByText('滞后')).toBeInTheDocument();
    expect(screen.getAllByText('重建镜像').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByTestId('rebuild-open')).toBeInTheDocument();
    unmount();
  });

  it('跟随壳层深色主题：挂载即设置 html[data-theme="dark"]', async () => {
    localStorage.setItem('memdesk.shell.theme.v1', 'dark');
    try {
      mockCore({});
      const { unmount } = await mountPage();
      expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
      unmount();
    } finally {
      localStorage.setItem('memdesk.shell.theme.v1', 'light');
      document.documentElement.removeAttribute('data-theme');
    }
  });
});