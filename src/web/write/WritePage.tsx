// 写入记忆（按设计稿「写入页_设计稿_按功能重构」重建）：
// 页头 → 写一条 / 最近写入两页签 → 左表单与回执、右查重/规则/来源；全部读真实账本。
// 写入仍是 L0 封存 + 脱敏 L1 落库；四类回执照内核真实返回，被拒不做乐观成功。
import { useEffect, useRef, useState } from 'react';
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
import { newRequestId } from '../kernel.ts';
import { QUALITY_GATE_VERSION } from '../../core/memagent/qualityGate.ts';
import type {
  ExistingMemory, MemoryDraft, WriteReceipt, WriteReceiptHistoryRow, WriteRefusal,
} from './types.ts';

export function WritePage({ load = coreListExisting }: { load?: () => Promise<ExistingMemory[]> } = {}) {
  useHostTheme();
  const [sessionId] = useState(() => newRequestId('sess'));
  const [tab, setTab] = useState<'compose' | 'recent'>('compose');
  const [draft, setDraft] = useState<MemoryDraft>({
    content: '', category: 'fact', tags: [], source: 'conversation',
    session_id: sessionId, project_id: DEFAULT_PROJECT_ID,
  });
  const [receipt, setReceipt] = useState<WriteReceipt | null>(null);
  const [refusal, setRefusal] = useState<WriteRefusal | null>(null);
  const [l0Locked, setL0Locked] = useState(false);
  const [unlockedLocal, setUnlockedLocal] = useState(false);
  const [l0Status, setL0Status] = useState<L0UnlockStatus>({ phase: 'loading' });
  const [history, setHistory] = useState<{ phase: 'loading' | 'ready' | 'error'; rows: WriteReceiptHistoryRow[]; error?: string }>({
    phase: 'ready', rows: [],
  });
  const toast = useToast();
  const mirror = useWriteMirror();

  const dedupLedger = useKernelLoad<ExistingMemory[]>('write-dedup', load);
  const { phase, data: existingData, error: dedupError, retry: retryDedup, replace } = dedupLedger;
  const existing = existingData ?? [];

  useEffect(() => {
    void listProjectIds().then((projects) => {
      if (projects.length > 0) {
        setDraft((d) => (projects.includes(d.project_id) ? d : { ...d, project_id: projects[0]! }));
      }
    });
  }, [existingData]);

  const loadL0Status = () => {
    coreWriteStatus()
      .then((s) => setL0Status({ phase: 'ready', unlocked: s.l0_unlocked }))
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

  const { sid, context } = useSessionContext();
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
        void load().then((list) => replace(list)).catch(() => {});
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
    setUnlockedLocal(true);
    loadL0Status();
    if (l0Locked) void doWrite();
  };

  const showUnlockCard = !unlockedLocal
    && (l0Status.phase === 'error' || (l0Status.phase === 'ready' && !l0Status.unlocked));
  const recentRows = history.rows.filter((r) => r.filter_code === null);
  const tenant = context ? `${context.enterprise_id} / ${context.team_id}` : '本机租户';
  const role = context?.role === 'admin' ? '管理员' : '成员';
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
              <span>{phase === 'error' ? '账本读取失败' : '已连接本机账本'}</span>
              <span className="sep" />
              <span>项目 <b>{draft.project_id || '未指定'}</b></span>
              <span className="sep" />
              <span>会话 <b className="mono">{draft.session_id}</b></span>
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

        {l0Status.phase === 'error' && (
          <div className="notice bad" data-testid="l0-status-error">
            <span className="ni">!</span>
            <span>写密钥状态不可读（{l0Status.error}）—— 不猜已解锁，解锁入口不可用。</span>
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
                onClear={() => setDraft({ ...draft, content: '', tags: [] })}
              />

              {showUnlockCard && (
                <WriteL0UnlockCard status={l0Status} triggered={l0Locked} onUnlocked={handleUnlocked} />
              )}

              {receipt && <WriteReceiptCard receipt={receipt} />}
              {refusal && <WriteRefusalCard refusal={refusal} source={draft.source} />}
              {!receipt && !refusal && (
                <section className="card" data-testid="receipt-placeholder">
                  <div className="card-hd"><h2>回执 · 待生成</h2><span className="right mini">只读</span></div>
                  <div className="card-bd">
                    <div className="empty">
                      <div className="ec">0</div>
                      <b>还没有回执</b>
                      <span>本次写入未入库，不出成功回执；质量门拦截不是写入，不计入最近写入。</span>
                    </div>
                  </div>
                  <div className="card-ft"><span>提交后由内核签发</span><span className="right">请求号回填</span></div>
                </section>
              )}
            </div>

            <aside className="rail">
              {phase === 'error' ? (
                <section className="card" data-testid="dedup-card-error">
                  <div className="card-hd"><h2>查重</h2><span className="right mini">候选读取失败</span></div>
                  <div className="card-bd">
                    <div data-testid="kernel-error">
                      <b data-testid="kernel-error-title">读取查重候选失败：内核数据没读到</b>
                      <div className="note mt8" data-testid="kernel-error-reason">原因：{dedupError ?? '未知错误'}</div>
                      <p className="note mt8">这不是「账本为空」——真的没有候选时会明确写「空」。请确认桌面端正在运行，然后重试。</p>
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
                    <div className="rr"><i>1</i><div><b>新建</b> · 没有高相似内容时落为新条目</div></div>
                    <div className="rr"><i>2</i><div><b>嫁接</b> · 相似度达到阈值时生成新版本，旧版本保留</div></div>
                    <div className="rr"><i>3</i><div><b>拦截</b> · 内容过短或信号弱时直接挡下，不入库</div></div>
                  </div>
                </div>
                <div className="card-ft"><span>阈值来自内核</span><span className="right">只读</span></div>
              </section>

              <section className="card">
                <div className="card-hd"><h2>当前来源</h2></div>
                <div className="card-bd">
                  <dl className="kv">
                    <dt>会话</dt><dd className="mono">{draft.session_id}</dd>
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
          <WriteRecentWritesCard rows={recentRows} phase={history.phase} error={history.error} />
        )}
      </div>
      {toast.node}
    </div>
  );
}