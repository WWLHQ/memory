// 知识库接入页回归锁（KB-MOUNT v1 §8 / 设计稿五页签）。
// B 闸门：五页签与四软件清单逐条断言；零演示数据；宿主桥真调用 scan/ingest/sourcePolicy。
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { KnowledgePage } from '../KnowledgePage.tsx';

const STATUS = {
  dataRoot: 'D:/data',
  sources: [{
    source_id: 'obsidian:test',
    kind: 'obsidian',
    root: 'D:/vault',
    enabled: true,
    policy: { classes: ['spec', 'postmortem', 'manual', 'note'], includeTxt: false, readOnly: true, egress: 'deny' },
    cursor: { last_commit_seq: 1, path: null, scanned_at: 1797000000000 },
    created_at: 1796990000000,
  }],
  docs: { total: 12, active: 11, missing: 1, deleted: 0, purged: 0, other: 0, by_status: { active: 11, missing: 1 } },
  items: { total: 9, written: 7, candidate: 2, validated: 0, rejected: 0, stale: 0 },
  chunks: { jsonl: 40, sqlite: 40 },
  vectors: { model: 'bge-m3-int8', dim: 1024, chunks: 40, ready: 38, pending: 2, fingerprint: 'fp' },
  lastScanAt: 1797000000000,
  lastStats: { changed: 3 },
  lock: null,
  refine: {
    engine_usable: false, queue_pending: 0, queue_enabled: true,
    cap_enabled: true, cap_rows: 500, day_rows: 0,
  },
};

afterEach(() => {
  delete (window as unknown as { __ELECTRON__?: boolean }).__ELECTRON__;
  delete (window as unknown as { api?: unknown }).api;
  vi.restoreAllMocks();
});

function installHost(invoke: (op: string, payload?: unknown) => Promise<unknown>) {
  (window as unknown as { __ELECTRON__: boolean }).__ELECTRON__ = true;
  (window as unknown as { api: unknown }).api = { knowledge: { invoke } };
}

describe('KnowledgePage（设计稿五页签）', () => {
  it('浏览器模式如实降级：五个页签 + 四家软件，读数未取数，冲突不显示演示两条', async () => {
    render(<KnowledgePage />);
    await waitFor(() => expect(screen.getByTestId('kb-status-line').textContent).toContain('已建档只读源'));
    for (let i = 0; i < 5; i += 1) expect(screen.getByTestId(`kb-tab-${i}`)).toBeTruthy();
    expect(screen.getAllByTestId(/^kb-software-(obsidian|notion|feishu|ima)$/)).toHaveLength(4);
    expect(screen.getByTestId('kb-software-ima').textContent).toContain('凭据待填');
    expect(screen.getByTestId('kb-status-source-count').textContent).toBe('未取数');
    await userEvent.click(screen.getByTestId('kb-tab-4'));
    expect(screen.getByTestId('kb-conflict-empty').textContent).not.toContain('投影导出时机');
    expect(screen.getByTestId('kb-conflict-empty').textContent).toContain('未连接桌面宿主');
  });

  it('引擎/队列状态按宿主真值渲染：可用时说已接入并报积压，不可用时如实说未接入', async () => {
    const usable = {
      ...STATUS,
      refine: {
        engine_usable: true, queue_pending: 12, queue_enabled: true, cap_enabled: true, cap_rows: 500, day_rows: 34,
        queue_done: 6394, queue_failed: 1446,
        last_error: { reason: '智谱 GLM HTTP 429：访问量过大', at: 1797259500000 },
      },
    };
    installHost(vi.fn(async (op: string) => op === 'status' ? { ok: true, data: usable } : { ok: true }));
    const first = render(<KnowledgePage />);
    await waitFor(() => expect(screen.getByTestId('kb-engine-banner').textContent).toContain('引擎可用'));
    // 引擎可用 ≠ 炼成了：失败计数与最近失败原因都必须落在页面上
    expect(screen.getByTestId('kb-engine-banner').textContent).toContain('待炼 12 · 已成 6394 · 失败 1446');
    expect(screen.getByTestId('kb-refine-last-error').textContent).toContain('HTTP 429');
    await userEvent.click(screen.getByTestId('kb-tab-3'));
    expect(screen.getByTestId('kb-tab-3')).toBeTruthy();
    first.unmount();

    // 引擎不可用：不得沿用「已接入」文案
    installHost(vi.fn(async (op: string) => op === 'status' ? { ok: true, data: STATUS } : { ok: true }));
    render(<KnowledgePage />);
    await waitFor(() => expect(screen.getByTestId('kb-engine-banner').textContent).toContain('引擎未接入'));
  });

  it('提炼回执带向量结果：提示里写出待编码块数（无后端口径不假装已编码）', async () => {
    const invoke = vi.fn(async (op: string) => {
      if (op === 'status') return { ok: true, data: STATUS };
      if (op === 'ingest') {
        return {
          ok: true,
          data: {
            written: 7, duplicates: 2, failed: 0, memIds: 7, scanned: 12, pending: 0,
            refine: null,
            vectors: { reason: 'no_embedder', model: null, dim: null, chunks: 40, ready: 0, pending: 40, embedded: 0, failed: 0, has_more: false },
          },
        };
      }
      return { ok: true };
    });
    installHost(invoke);
    render(<KnowledgePage />);
    await waitFor(() => expect(screen.getByTestId('kb-status-source-count').textContent).toBe('1'));
    await userEvent.click(screen.getByTestId('kb-ingest-btn'));
    await waitFor(() => expect(screen.getByTestId('kb-toast').textContent).toContain('待编码 40 块'));
    expect(screen.getByTestId('kb-toast').textContent).toContain('补炼未入队');
    expect(screen.getByTestId('kb-toast').textContent).not.toContain('向量化 0 块');
  });

  it('页签切换真隐藏面板，清单/概览不会同时出现', async () => {
    render(<KnowledgePage />);
    const panel0 = document.querySelector('[data-panel="0"]') as HTMLElement;
    const panel1 = document.querySelector('[data-panel="1"]') as HTMLElement;
    expect(panel0.hidden).toBe(false);
    expect(panel1.hidden).toBe(true);
    await userEvent.click(screen.getByTestId('kb-tab-1'));
    expect(panel0.hidden).toBe(true);
    expect(panel1.hidden).toBe(false);
  });

  it('宿主模式读真值：源数/文档数/向量就绪来自 kb:invoke(status)', async () => {
    const invoke = vi.fn(async (op: string) => op === 'status' ? { ok: true, data: STATUS } : { ok: true });
    installHost(invoke);
    render(<KnowledgePage />);
    await waitFor(() => expect(screen.getByTestId('kb-status-source-count').textContent).toBe('1'));
    expect(screen.getByTestId('kb-doc-count').textContent).toContain('12');
    expect(invoke).toHaveBeenCalledWith('status', {});
    expect(screen.getByTestId('kb-vault-root')).toHaveProperty('readOnly', true);
  });

  it('试扫与确认提炼走不同 op，且试扫明确写「未写旁表」', async () => {
    const invoke = vi.fn(async (op: string) => {
      if (op === 'status') return { ok: true, data: STATUS };
      if (op === 'scan') return { ok: true, data: { stats: { scanned: 12, added: 1, changed: 3, unchanged: 8, chunks: 40, items_candidate: 9, excluded: {} }, pending: 9, staleItemIds: 1, lockedBy: null } };
      if (op === 'ingest') return { ok: true, data: { written: 7, duplicates: 2, failed: 0, memIds: 7, scanned: 12, pending: 9 } };
      return { ok: true };
    });
    installHost(invoke);
    render(<KnowledgePage />);
    await waitFor(() => expect(screen.getByTestId('kb-status-source-count').textContent).toBe('1'));
    await userEvent.click(screen.getByTestId('kb-scan-btn'));
    await waitFor(() => expect(screen.getByTestId('kb-toast').textContent).toContain('未写旁表'));
    expect(invoke).toHaveBeenCalledWith('scan', { sourceId: 'obsidian:test', dryRun: true });
    await userEvent.click(screen.getByTestId('kb-ingest-btn'));
    await waitFor(() => expect(screen.getByTestId('kb-toast').textContent).toContain('新写 7 条'));
    expect(invoke).toHaveBeenCalledWith('ingest', { sourceId: 'obsidian:test' });
  });

  it('分类开关调用 sourcePolicy 并真的移除手册类，草稿恒锁', async () => {
    const invoke = vi.fn(async (op: string, _payload?: unknown) => {
      if (op === 'status') return { ok: true, data: STATUS };
      return { ok: true };
    });
    installHost(invoke);
    render(<KnowledgePage />);
    await waitFor(() => expect(screen.getByTestId('kb-status-source-count').textContent).toBe('1'));
    await userEvent.click(screen.getByTestId('kb-tab-2'));
    await userEvent.click(screen.getByTestId('kb-class-manual'));
    const call = invoke.mock.calls.find((c) => c[0] === 'sourcePolicy');
    expect(call).toBeDefined();
    // 上一行已断言存在；这里用非空断言而不是可选链，避免「? 短路后仍去取 .patch」的隐患
    const patch = (call![1] as { patch: { classes: string[] } }).patch;
    expect(patch.classes).toEqual(['spec', 'postmortem', 'note']);
    expect(document.querySelector('[data-testid="kb-class-draft"]')).toBeNull();
  });
});

describe('云面板与写回面板（接线后）', () => {
  it('Notion：填 client_id/secret 后「开始授权」调 notionAuthBegin，状态读 notionStatus', async () => {
    const invoke = vi.fn(async (op: string) => {
      if (op === 'status') return { ok: true, data: STATUS };
      if (op === 'notionStatus') {
        return { ok: true, data: { cipherReady: true, authorized: false, state: 'missing', scopes: [], token: '未授权', expiresAt: null } };
      }
      if (op === 'notionAuthBegin') return { ok: true, data: { authorizeUrl: 'https://api.notion.com/x' } };
      return { ok: true };
    });
    installHost(invoke);
    render(<KnowledgePage />);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('notionStatus', {}));
    expect((screen.getByTestId('kb-notion-scan') as HTMLButtonElement).disabled).toBe(true);
    await userEvent.type(screen.getByTestId('kb-notion-client-id'), 'cid');
    await userEvent.type(screen.getByTestId('kb-notion-client-secret'), 'secret');
    await userEvent.click(screen.getByTestId('kb-notion-begin'));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('notionAuthBegin', { clientId: 'cid', clientSecret: 'secret' }));
    await waitFor(() => expect(screen.getByTestId('kb-cloud-note').textContent).toContain('浏览器'));
  });

  it('飞书：未授权时扫描按钮禁用；授权态 ready 才可点', async () => {
    const invoke = vi.fn(async (op: string) => {
      if (op === 'status') return { ok: true, data: STATUS };
      if (op === 'feishuStatus') {
        return {
          ok: true,
          data: {
            cipherReady: true, appSaved: true, appId: 'cli_x', authorized: true, state: 'ready',
            scopes: ['wiki:wiki:readonly'], readonlyScopes: true, fingerprint: '密文 ab…', expiresAt: 1797000000000,
          },
        };
      }
      return { ok: true };
    });
    installHost(invoke);
    render(<KnowledgePage />);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('feishuStatus', {}));
    await waitFor(() => expect((screen.getByTestId('kb-feishu-scan') as HTMLButtonElement).disabled).toBe(false));
    expect((screen.getByTestId('kb-feishu-app-id') as HTMLInputElement).value).toBe('cli_x');
  });

  it('IMA：保存凭据调 imaKeySave，输入框清空且回执不含 key', async () => {
    const invoke = vi.fn(async (op: string) => {
      if (op === 'status') return { ok: true, data: STATUS };
      if (op === 'imaStatus') {
        return {
          ok: true,
          data: {
            cipherReady: true, hasCredential: false, fingerprint: '未保存', savedAt: null,
            capability: { wiki_body: { status: 'denied', paths: [], code: '220030', evidence: '存取分离' } },
            verifiedAt: '2026-12-14', baseUrl: 'https://ima.qq.com',
          },
        };
      }
      if (op === 'imaKeySave') return { ok: true, data: { fingerprint: 'client_id …cdef', savedAt: 1 } };
      return { ok: true };
    });
    installHost(invoke);
    render(<KnowledgePage />);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('imaStatus', {}));
    expect(screen.getByTestId('kb-ima-capability').textContent).toContain('220030');
    await userEvent.type(screen.getByTestId('kb-ima-client-id'), 'cid-1');
    await userEvent.type(screen.getByTestId('kb-ima-api-key'), 'k-secret');
    await userEvent.click(screen.getByTestId('kb-ima-save'));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('imaKeySave', { clientId: 'cid-1', apiKey: 'k-secret' }));
    const note = await screen.findByText(/凭据已加密保存/);
    expect(note.textContent).not.toContain('k-secret');
  });

  it('写回面板：选文档 → 生成计划 → 确认 → 执行，逐 op 打通', async () => {
    const invoke = vi.fn(async (op: string) => {
      if (op === 'status') return { ok: true, data: STATUS };
      if (op === 'docs') {
        return { ok: true, data: { docs: [{ doc_id: 'obsidian:a.md', title: '方案', path: 'a.md', source_id: 'obsidian:test' }], total: 1 } };
      }
      if (op === 'syncStatus') {
        return { ok: true, data: { writebackTotal: 0, confirmFirstN: 10, jobs: [], compensation: [], suspended: [], conflicts: [], openCount: 0, pendingPlans: 0 } };
      }
      if (op === 'syncPlan') {
        return {
          ok: true,
          data: {
            planId: 'sync_plan_1', docId: 'obsidian:a.md', changed: true, bytes: 120, requireHuman: true,
            whitelisted: true, blockCreated: true, gate: { allow: true }, preview: '<!-- memagent:begin -->', suggestions: [],
          },
        };
      }
      if (op === 'syncConfirm') {
        return { ok: true, data: { job: { job_id: 'sync_job_1', doc_id: 'obsidian:a.md', status: 'confirmed', verify: null, human_confirmed: true, created_at: 1, applied_at: null } } };
      }
      if (op === 'syncApply') return { ok: true, data: { verify: 'ok', snapshot: 'D:/data/revisions/x/1.md' } };
      return { ok: true };
    });
    installHost(invoke);
    render(<KnowledgePage />);
    await userEvent.click(screen.getByTestId('kb-tab-4'));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('syncStatus', {}));
    await waitFor(() => expect(screen.getByTestId('kb-sync-doc')).toBeTruthy());
    await userEvent.selectOptions(screen.getByTestId('kb-sync-doc'), 'obsidian:a.md');
    await userEvent.type(screen.getByTestId('kb-sync-block'), '- 结论');
    await userEvent.click(screen.getByTestId('kb-sync-plan'));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('syncPlan', { docId: 'obsidian:a.md', blockText: '- 结论' }));
    await waitFor(() => expect(screen.getByTestId('kb-sync-plan-view')).toBeTruthy());
    await userEvent.click(screen.getByTestId('kb-sync-confirm'));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('syncConfirm', { planId: 'sync_plan_1' }));
    await userEvent.click(screen.getByTestId('kb-sync-apply'));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('syncApply', { jobId: 'sync_job_1', planId: 'sync_plan_1' }));
    await waitFor(() => expect(screen.getByTestId('kb-sync-msg').textContent).toContain('回读校验'));
  });
});
