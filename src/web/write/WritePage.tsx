// 写入记忆（按设计稿「写入页_设计稿_按功能重构」重建）：
// 页头 → 写一条 / 最近写入两页签 → 左表单与回执、右查重/规则/来源；全部读真实账本。
// 写入仍是 L0 封存 + 脱敏 L1 落库；四类回执照内核真实返回，被拒不做乐观成功。
import { useCallback, useEffect, useRef, useState } from 'react';
import { WriteForm } from './WriteForm.tsx';
import { DedupCard } from './DedupCard.tsx';
import { WriteReceiptCard, WriteRecentWritesCard, WriteRefusalCard } from './WriteReceiptCard.tsx';
import { WriteL0UnlockCard, type L0UnlockStatus } from './WriteL0UnlockCard.tsx';
import { useToast } from './useToast.tsx';
import { useWriteMirror } from './useWriteMirror.ts';
import { composeReceipt, scoreDedup, validateDraft } from './logic.ts';
import { coreWrite, coreListExisting, coreWriteStatus, coreWriteReceipts, requestIdOfError } from './coreWrite.ts';
import { kernelErrorText, useKernelLoad } from '../shared/kernelLoad.tsx';
import { useHostTheme } from '../shared/hostTheme.ts';
import { useSessionContext } from '../shared/session.ts';
import { onL0WriteLockChanged } from '../shared/l0WriteLockSignal.ts';
import { isL0LockedError } from '../../core/memagent/errors.ts';
import { DEFAULT_PROJECT_ID, listProjectIds } from '../shared/kernelProjects.ts';
import { QUALITY_GATE_VERSION } from '../../core/memagent/qualityGate.ts';
import type {
  ExistingMemory, MemoryDraft, WriteReceipt, WriteReceiptHistoryRow, WriteRefusal,
} from './types.ts';

export function WritePage({ load = coreListExisting }: { load?: (projectId?: string) => Promise<ExistingMemory[]> } = {}) {
  useHostTheme();
  const { sid, context } = useSessionContext();
  const [tab, setTab] = useState<'compose' | 'recent'>('compose');
  const [draft, setDraft] = useState<MemoryDraft>({
    content: '', category: 'fact', tags: [], source: 'conversation',
    session_id: sid ?? '', project_id: DEFAULT_PROJECT_ID,
  });
  const [receipt, setReceipt] = useState<WriteReceipt | null>(null);
  const [refusal, setRefusal] = useState<WriteRefusal | null>(null);
  const [l0Locked, setL0Locked] = useState(false);
  const [unlockOpen, setUnlockOpen] = useState(false);
  const [lockBannerDismissed, setLockBannerDismissed] = useState(false);
  const [l0Status, setL0Status] = useState<L0UnlockStatus>({ phase: 'loading' });
  const [history, setHistory] = useState<{ phase: 'loading' | 'ready' | 'error'; rows: WriteReceiptHistoryRow[]; error?: string }>({
    phase: 'loading', rows: [],
  });
  const toast = useToast();
  const mirror = useWriteMirror();

  const loadExisting = useCallback(() => load(draft.project_id), [load, draft.project_id]);
  const dedupLedger = useKernelLoad<ExistingMemory[]>('write-dedup', loadExisting);
  const { phase, data: existingData, error: dedupError, retry: retryDedup, replace } = dedupLedger;
  const existing = existingData ?? [];

  useEffect(() => {
    void listProjectIds()
      .then((projects) => {
        if (projects.length > 0) {
          setDraft((d) => (projects.includes(d.project_id) ? d : { ...d, project_id: projects[0]! }));
        }
      })
      .catch(() => {
        // 项目列表读不到不阻断写入；内核错误已在查重卡/回执中如实展示。
      });
  }, [existingData]);

  // 会话号只认当前登录会话，不再每次挂载随机造一个；未登录就留空并如实显示“未登录”。
  useEffect(() => {
    setDraft((d) => (d.session_id === (sid ?? '') ? d : { ...d, session_id: sid ?? '' }));
  }, [sid]);

  const loadL0Status = () => {
    coreWriteStatus()
      .then((s) => {
        setL0Status({ phase: 'ready', unlocked: s.l0_unlocked });
        if (s.l0_unlocked) {
          setUnlockOpen(false);
          setLockBannerDismissed(false);
        }
      })
      .catch((e: unknown) => setL0Status({ phase: 'error', error: kernelErrorText(e) }));
  };
  useEffect(loadL0Status, [receipt, refusal]);

  const loadHistory = () => {
    setHistory((h) => ({ ...h, phase: 'loading' }));
    coreWriteReceipts(10)
      .then((rows) => setHistory({ phase: 'ready', rows }))
      .catch((e: unknown) => setHistory({ phase: 'error', rows: [], error: kernelErrorText(e) }));
  };
  useEffect(loadHistory, []);

  const prevSidRef = useRef(sid);
  useEffect(() => {
    if (prevSidRef.current === sid) return;
    prevSidRef.current = sid;
    retryDedup();
    loadL0Status();
    loadHistory();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sid]);

  useEffect(() => onL0WriteLockChanged(() => loadL0Status()), []);

  const result = scoreDedup(draft.content, existing);

  function handleSubmit() {
    const v = validateDraft(draft);
    if (!v.ok) {
      toast.show(v.errors.join('；'));
      return;
    }
    void doWrite();
  }

  function doWrite() {
    return (async () => {
      try {
        const cw = await coreWrite({
          content: draft.content, category: draft.category,
          project_id: draft.project_id, session_id: draft.session_id, source: draft.source,
          tags: draft.tags,
        });
        setL0Locked(false);
        setRefusal(null);
        setReceipt(composeReceipt(draft.content, cw.dedup_action, {
          requestId: cw.request_id,
          memoryId: cw.mem_id,
          createdAt: new Date().toISOString(),
          layers: cw.layers,
          refinedBy: cw.refined_by,
        }));
        void load(draft.project_id).then((list) => replace(list)).catch(() => {});
        loadHistory();
        mirror.audit(`memory_${cw.dedup_action}`);
        toast.show(
          cw.dedup_action === 'create'
            ? '已写入记忆。'
            : cw.dedup_action === 'graft'
              ? `与既有记忆相似（sim=${cw.sim.toFixed(2)}），已新建并分支嫁接。`
              : cw.dedup_action === 'keep'
                ? `与既有记忆完全重复（sim=${cw.sim.toFixed(2)}），保留原记忆。`
                : '内容被质量门拦截，未写入记忆库。',
        );
      } catch (e) {
        const locked = isL0LockedError(e);
        setReceipt(null);
        setRefusal({
          reason: kernelErrorText(e),
          request_id: requestIdOfError(e),
          created_at: new Date().toISOString(),
          l0_locked: locked,
        });
        setL0Locked(locked);
        if (locked) {
          toast.show('未写入：L0 写密钥未解锁（原文没法封成密文）。解锁写密钥后会自动重放这条写入。');
          return;
        }
        toast.show(`写入失败：${kernelErrorText(e)}`);
      }
    })();
  }

  const handleUnlocked = () => {
    setUnlockOpen(false);
    loadL0Status();
    if (l0Locked) void doWrite();
  };

  // 设计稿：锁定时先出横幅；点「就地解锁」才展开解锁表单，被这次写入挡下时也自动展开。
  const showUnlockCard = unlockOpen || l0Locked || l0Status.phase === 'error';
  const showLockBanner = l0Status.phase === 'ready'
    && l0Status.unlocked === false && !l0Locked && !lockBannerDismissed;
  const recentRows = history.rows.filter((r) => r.filter_code === null);
  const tenant = context ? `${context.enterprise_id} / ${context.team_id}` : '本机租户';
  const role = context ? (context.role === 'admin' ? '管理员' : '成员') : '未登录';
  const clearDraft = () => {
    setDraft({ ...draft, content: '', tags: [] });
    setReceipt(null);
    setRefusal(null);
    setL0Locked(false);
    setUnlockOpen(false);
    setLockBannerDismissed(false);
  };
  const refreshAll = () => {
    retryDedup();
    loadHistory();
    loadL0Status();
    toast.show('已刷新查重候选与最近写入');
  };

  return (
    <div className="p5-page" data-testid="write-page">
      <div className="page">
        <div className="page-head" data-testid="write-head">
          <div>
            <h1>写入记忆</h1>
            <div className="page-sub">
              <span className={`live${phase === 'error' ? ' bad' : ''}`} />
              <span>{phase === 'error' ? '账本读取失败' : phase === 'loading' ? '正在读取账本' : '已连接本机账本'}</span>
              <span className="sep" />
              <span>项目 <b>{draft.project_id || '未指定'}</b></span>
              <span className="sep" />
              <span>会话 <b className="mono">{draft.session_id || '未登录'}</b></span>
              <span className="sep" />
              <span>只写当前租户</span>
            </div>
          </div>
          <div className="ph-actions">
            <button type="button" className="btn ghost" onClick={() => toast.show('写入规范：先 L0 封存，再生成脱敏 L1；质量门无旁路。')}>写入规范</button>
            <button type="button" className="btn" onClick={refreshAll}>刷新</button>
          </div>
        </div>

        <div className="tabs" role="tablist" aria-label="写入子页面">
          <button type="button" role="tab" aria-selected={tab === 'compose'} className={`tab${tab === 'compose' ? ' active' : ''}`} data-testid="write-tab-compose" onClick={() => setTab('compose')}>写一条</button>
          <button type="button" role="tab" aria-selected={tab === 'recent'} className={`tab${tab === 'recent' ? ' active' : ''}`} data-testid="write-tab-recent" onClick={() => setTab('recent')}>最近写入 <span className="num">{recentRows.length}</span></button>
        </div>

        {l0Status.phase === 'error' && !showUnlockCard && (
          <div className="notice bad" data-testid="l0-status-error">
            <span className="ni">!</span>
            <span>写密钥状态不可读（{l0Status.error}）；不猜已解锁。</span>
          </div>
        )}

        {showLockBanner && (
          <div className="lock-banner" data-testid="l0-lock-banner">
            <span className="badge warn"><span className="dot" />L0 已锁定</span>
            <span><b>这次写入会先被挡下。</b>解锁后自动重放。</span>
            <div className="right">
              <button
                type="button"
                className="btn xs"
                data-testid="l0-unlock-inline"
                onClick={() => {
                  setUnlockOpen(true);
                  setTimeout(() => {
                    const el = document.querySelector('[data-testid="l0-unlock-card"]');
                    if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'center' });
                  }, 0);
                }}
              >就地解锁</button>
              <button type="button" className="btn xs ghost" onClick={() => setLockBannerDismissed(true)}>稍后</button>
            </div>
          </div>
        )}

        {l0Locked && (
          <div className="lock-banner" data-testid="l0-unlock-alert">
            <span className="badge warn"><span className="dot" />L0 已锁定</span>
            <span><b>写密钥未解锁，本次写入被挡。</b>解锁后自动重放这条，不必重新填写。</span>
          </div>
        )}

        {tab === 'compose' ? (
          <div className="split">
            <div className="stack">
              <WriteForm
                draft={draft}
                onChange={setDraft}
                onSubmit={handleSubmit}
                onClear={clearDraft}
              />

              {showUnlockCard && (
                <WriteL0UnlockCard status={l0Status} triggered={l0Locked} onUnlocked={handleUnlocked} />
              )}

              {receipt && <WriteReceiptCard receipt={receipt} />}
              {refusal && <WriteRefusalCard refusal={refusal} source={draft.source} />}
            </div>

            <aside className="rail">
              {phase === 'error' ? (
                <section className="card" data-testid="dedup-card-error">
                  <div className="card-hd"><h2>查重</h2><span className="right mini">候选读取失败</span></div>
                  <div className="card-bd">
                    <div data-testid="kernel-error">
                      <b data-testid="kernel-error-title">读取查重候选失败：内核数据没读到</b>
                      <div className="note mt8" data-testid="kernel-error-reason">原因：{dedupError ?? '未知错误'}</div>
                      <p className="note mt8">读取失败不等于账本为空。</p>
                      <button type="button" className="btn xs mt8" data-testid="kernel-retry" onClick={retryDedup}>重试</button>
                    </div>
                  </div>
                </section>
              ) : (
                <DedupCard result={result} hasContent={draft.content.trim().length > 0} onRecalc={retryDedup} />
              )}

              <section className="card">
                <div className="card-hd"><h2>写入后会怎样</h2><span className="right badge plain">规则</span></div>
                <div className="card-bd">
                  <div className="rule-list">
                    <div className="rr"><i>1</i><div><b>新建</b> · 无高相似内容</div></div>
                    <div className="rr"><i>2</i><div><b>嫁接</b> · 达阈值生成新版本</div></div>
                    <div className="rr"><i>3</i><div><b>拦截</b> · 过短或信号弱，不入库</div></div>
                  </div>
                </div>
                <div className="card-ft"><span>阈值来自内核</span><span className="right">只读</span></div>
              </section>

              <section className="card">
                <div className="card-hd"><h2>当前来源</h2></div>
                <div className="card-bd">
                  <dl className="kv">
                    <dt>会话</dt><dd className="mono">{draft.session_id || '未登录'}</dd>
                    <dt>项目</dt><dd>{draft.project_id || '未指定'}</dd>
                    <dt>租户</dt><dd>{tenant}</dd>
                    <dt>写入人</dt><dd>{role}</dd>
                  </dl>
                </div>
                <div className="card-ft"><span>质量门 v{QUALITY_GATE_VERSION} 无旁路</span><span className="right">{receipt ? '已有回执' : '待写入'}</span></div>
              </section>
            </aside>
          </div>
        ) : (
          <WriteRecentWritesCard
            rows={recentRows}
            phase={history.phase}
            error={history.error}
            onRefresh={loadHistory}
            onCompose={() => setTab('compose')}
          />
        )}
      </div>
      {toast.node}
    </div>
  );
}