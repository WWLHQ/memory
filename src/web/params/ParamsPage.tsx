// 全局参数页（REQ-006 / P5）T4 编排
// ⚠ 内核读不到（批次25 P0-7）：不再静默把默认值当成「已保存参数」——三态加载 + 来源说明 + 重试。
// 阶段5-E / B9：知识库策略表恒为内核 policyFor() 真值的只读镜像，不再是可编辑偏好，
// 因此挂载/重试回填只覆盖 cfg / dev，旧快照里的 kbs（可能是原型期中文分类与旧数值）不再回流 UI。
// 批次63：按真实使用场景重排为「摘要 + 五组卡片」，版式对齐概览页（af-panel / af-g3 / af-stat）；
// 每个分组写明默认值与来源，改动显示「已修改未保存」，保存后持久显示 param_save 审计回执。
import { useEffect, useRef, useState } from 'react';
import { DEFAULT_CONFIG, DEFAULT_DEV, DEFAULT_KB_POLICIES } from './defaults.ts';
import { validateAll, validateWarnings } from './logic.ts';
import { useParamsMirror } from './useParamsMirror.ts';
import { coreLoadParams, coreSaveParams } from './coreParams.ts';
import {
  KernelLoadError, kernelErrorText, useKernelLoad,
} from '../shared/kernelLoad.tsx';
import { getTenant, newRequestId } from '../kernel.ts';
import { NormalConfigCard } from './NormalConfigCard.tsx';
import { WarmupProgress } from './WarmupProgress.tsx';
import { KbPolicyTable } from './KbPolicyTable.tsx';
import { KbManagementCard } from './KbManagementCard.tsx';
import { ShareCard } from './ShareCard.tsx';
import { RefineQueueCard } from './RefineQueueCard.tsx';
import { RecallHardCard } from './RecallHardCard.tsx';
import { ReflectFlagsCard } from './ReflectFlagsCard.tsx';
import { EchoLoopCard } from './EchoLoopCard.tsx';
import { RecallEnhanceCard } from './RecallEnhanceCard.tsx';
import { AppShellCard } from './AppShellCard.tsx';
import { AuditSyncCard } from './AuditSyncCard.tsx';
import { DevPanel } from './DevPanel.tsx';
import { useToast } from './useToast.tsx';
import { flushEchoLoopPending, hasEchoLoopPending } from './echoLoopPendingSave.ts';
import { useHostTheme } from '../shared/hostTheme.ts';
import type { DevParams, NormalConfig } from './types.ts';
import '../shared/cxPage.css';
import './paramsPage.css';

type ParamsSnapshot = Awaited<ReturnType<typeof coreLoadParams>>;

/* * 可编辑参数量：内核读取 13（遗忘/保留/自动整理/重要程度/成本单价/反代理单价/日配额 + hybrid 2 + 反思 4）+ 仅记录 13。 */
const CFG_FIELD_COUNT = 13;
const DEV_FIELD_COUNT = 13;
const EDITABLE_PARAM_COUNT = CFG_FIELD_COUNT + DEV_FIELD_COUNT;

interface SaveReceipt {
  request_id: string;
  version: number;
  savedAt: number;
}

function fmtShort(ts: number | undefined): string {
  if (!ts) return '尚无保存记录';
  const d = new Date(ts);
  if (!Number.isFinite(d.getTime())) return '时间戳无效（内核未给可解析时间）';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function ParamsPage({ load = coreLoadParams }: { load?: () => Promise<ParamsSnapshot> } = {}) {
  useHostTheme();
  const tenant = getTenant();
  const [cfg, setCfg] = useState<NormalConfig>(DEFAULT_CONFIG);
  const [dev, setDev] = useState<DevParams>(DEFAULT_DEV);
  // 知识库策略不是页面状态：它恒等于内核当下真实策略，不随用户编辑或旧快照变化。
  const kbs = DEFAULT_KB_POLICIES;
  const [changed, setChanged] = useState<string[]>([]);
  const [tab, setTab] = useState(0);
  const [receipt, setReceipt] = useState<SaveReceipt | null>(null);
  const [saveErr, setSaveErr] = useState<string | null>(null);
  const { node: toast, show } = useToast();
  const mirror = useParamsMirror();
  const snapshot = useKernelLoad<ParamsSnapshot>('params', load);
  const { phase, data: saved, error: loadError, retry } = snapshot;
  const touchedRef = useRef(false);

  // 挂载/重试回填：只有真读到内核快照才覆盖默认值（null = 内核里没有快照，保持默认并如实标注）；
  // 用户一旦改过任意字段就不再回填，避免异步快照迟到后覆盖用户已输入的编辑。
  useEffect(() => {
    if (phase !== 'ok' || !saved || touchedRef.current) return;
    setCfg(saved.cfg);
    setDev(saved.dev);
  }, [phase, saved]);

  const errors = validateAll(cfg, kbs, dev);
  const warnings = validateWarnings(cfg);

  const track = (label: string) => {
    touchedRef.current = true;
    setChanged((prev) => [...new Set([...prev, label])]);
  };

  const handleSave = async (override?: NormalConfig) => {
    const target = override ?? cfg;
    // override 只来自「灰度一键回退」：按目标配置重新校验，不拿界面上尚未生效的旧值冒充通过
    const blocked = override ? validateAll(target, kbs, dev) : errors;
    if (blocked.length > 0) {
      show(`保存被拦截：${blocked[0]}`);
      return;
    }
    const requestId = newRequestId('req');
    try {
      const r = await coreSaveParams(target, kbs, dev, requestId); // 内核真写 + param_save 审计
      if (override) setCfg(target);
      mirror.save(target, kbs, dev, r.request_id);
      setReceipt({ request_id: r.request_id, version: r.version, savedAt: r.savedAt });
      setSaveErr(null);
      // 2027-01-01：全局保存收尾冲刷回显闭环卡的未保存改动（T1 等开关在 growth 账本，
      // 不在快照载荷里——此前全局保存显示「已保存」但不落 T1，用户被误导）。
      const echoHadPending = hasEchoLoopPending();
      const fl = await flushEchoLoopPending();
      if (fl.ok) {
        show(echoHadPending ? '已保存全局参数（含回显闭环开关）' : '已保存全局参数');
      } else {
        show(`全局参数已保存，但回显闭环开关保存失败：${fl.error ?? '未知原因'}`);
      }
      setChanged([]);
    } catch (e) {
      // 页面只说人话；真实错误码与原始异常留在动作日志里（humanErrorText 已剥离 IPC 包装与 E_XXX）
      const text = kernelErrorText(e);
      setSaveErr(text);
      show(`保存失败：${text}`);
    }
  };

  /** S4-5：一键回退——直接以上一档 ring 保存，不等用户再点保存；保存失败保留原状并显示真实错误码。 */
  const rollbackRing = () => {
    const prev = cfg.reflect.ring_prev;
    if (!prev || prev === cfg.reflect.ring) return;
    touchedRef.current = true;
    void handleSave({ ...cfg, reflect: { ...cfg.reflect, ring: prev } });
  };

  const lastSavedAt = receipt?.savedAt ?? saved?.savedAt;
  const lastVersion = receipt?.version ?? saved?.version;

  /** 放弃本次未保存改动：回到内核快照；内核无快照时回到默认值（与首次渲染同口径）。 */
  const discard = () => {
    touchedRef.current = false;
    if (saved) { setCfg(saved.cfg); setDev(saved.dev); }
    else { setCfg(DEFAULT_CONFIG); setDev(DEFAULT_DEV); }
    setChanged([]);
    setSaveErr(null);
  };

  // 设计稿快捷键：Ctrl/⌘ + S 保存（与页头按钮同一路径，不绕过校验）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void handleSave();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // 2026-12-10 用户要求：反思独立成页签，不再塞在「召回」里
  const TABS = ['记忆策略', '召回', '反思', '成本与队列', '系统', '高级'] as const;
  const savedAtText = lastSavedAt ? fmtShort(lastSavedAt) : '时间未记录';
  const statusLabel = changed.length
    ? `${changed.length} 项未保存`
    : phase === 'loading' ? '读取中'
      : phase === 'error' ? '读取失败'
        : saved ? `已保存${lastVersion ? ` · 第 ${lastVersion} 版` : ''}${lastSavedAt ? ` · ${savedAtText}` : ''}` : '默认值';
  const statusClass = changed.length ? 'warn' : phase === 'error' ? 'err' : (phase === 'ok' && saved ? 'ok' : '');
  const savedLabel = phase === 'loading' ? '读取中' : phase === 'error' ? '不可用' : saved ? `${lastVersion ? `第 ${lastVersion} 版 · ` : ''}${savedAtText}` : '尚无保存记录';
  const dirtyLabel = phase === 'loading' ? '读取中' : phase === 'error' ? '不可用（读取失败）' : changed.length ? `${changed.length} 项已修改未保存` : '与已保存设置一致';

  return (
    <div className="p0-page params-page" data-testid="params-page">
      <div className="cx-page">
        <header className="cx-head">
          <div className="cx-head-main">
            <div className="cx-title"><h1>全局参数</h1></div>
            <div className="cx-sub">{CFG_FIELD_COUNT} 项常用设置会真正生效 · 开发者 {DEV_FIELD_COUNT} 项仅作记录</div>
            <div className="cx-meta" data-testid="params-summary">
              <span data-testid="sum-param-count"><b>{EDITABLE_PARAM_COUNT}</b> 项可编辑</span>
              <span className="sep" />
              <span data-testid="sum-saved-at">最近保存 <b>{savedLabel}</b></span>
              <span className="sep" />
              <span data-testid="sum-scope">企业 / 团队 <b>{tenant.enterprise_id || '未登录'} / {tenant.team_id || '未登录'}</b></span>
              <span className="sep" />
              <span className={changed.length ? 'warn' : undefined} data-testid="sum-dirty">{dirtyLabel}</span>
            </div>
          </div>
          <div className="cx-actions">
            <span className={`cx-badge ${statusClass}`} data-testid="params-status">
              <span className="led" />
              <span data-testid={phase === 'ok' ? (saved ? 'params-from-kernel' : 'params-default') : undefined}>
                {statusLabel}
              </span>
            </span>
            <button type="button" className="cx-btn" data-testid="discard-btn" disabled={changed.length === 0} onClick={discard}>放弃</button>
            <button type="button" className="cx-btn primary" data-testid="save-btn" onClick={() => { void handleSave(); }}>保存<span style={{ opacity: .72, fontSize: 10.5 }}>Ctrl S</span></button>
          </div>
        </header>

        {phase === 'loading' && <div className="cx-note" data-testid="params-loading">正在读取已保存的设置…</div>}
        {phase === 'error' && <KernelLoadError what="读取已保存的设置" error={loadError} onRetry={retry} />}
        {(receipt || saveErr) && (
          <div className="cx-note small" data-testid="params-receipt">
            {receipt
              ? `已保存 · 第 ${receipt.version} 版 · ${fmtShort(receipt.savedAt)}`
              : '保存失败'}
          </div>
        )}
        {saveErr && <div className="cx-note err" data-testid="params-save-error">保存失败：{saveErr}</div>}

        <nav className="cx-tabs" role="tablist" aria-label="全局参数分组">
          {TABS.map((label, i) => (
            <button
              key={label} type="button" role="tab" aria-selected={tab === i}
              className={`cx-tab${tab === i ? ' active' : ''}`} data-testid={`params-tab-${i}`}
              onClick={() => setTab(i)}
            >{label}</button>
          ))}
        </nav>

        <div className="cx-body">
          {/* 记忆策略：生命周期 + 分类策略（内核只读真值） */}
          <div className="cx-grid2" hidden={tab !== 0} data-testid="params-pane-0" style={{ alignItems: 'start' }}>
            <section className="af-panel" data-testid="param-group-growth">
              <div className="af-ph"><h3>生命周期</h3><span className="hint">每 6 小时自动整理</span></div>
              <div className="af-pb">
                <NormalConfigCard cfg={cfg} section="growth" onChange={(next, label) => { setCfg(next); track(label); }} />
                {/* P2.5：语义向量全量预热的进度（只在真跑/排期/异常停止时出现） */}
                <WarmupProgress />
              </div>
            </section>
            <section className="af-panel" data-testid="param-group-taxonomy">
              <div className="af-ph"><h3>分类策略</h3><span className="hint">只读 · 系统当前生效</span></div>
              <div className="af-pb"><KbPolicyTable /></div>
            </section>
          </div>

          {/* ECHO-LOOP v2 上线开关（E6 收尾）：此前只在 growth:v1 账本里的 echo 段，现在可见可审计 */}
          <section className="af-panel" hidden={tab !== 0} data-testid="param-group-echo-loop" style={{ marginTop: 14 }}>
            <div className="af-ph"><h3>回显与闭环（回声 / 生命周期自动）</h3><span className="hint">六态文风 · 影子档 · 自动整理 · 画像；本卡改动可点卡内「保存开关」，也可直接点页头「保存」（一并写入）</span></div>
            <div className="af-pb"><EchoLoopCard /></div>
          </section>

          {/* 召回：强制召回 + 底层权重 + 反思开关 */}
          <div hidden={tab !== 1} data-testid="params-pane-1">
            <section className="af-panel" data-testid="param-group-recall">
              <div className="af-ph"><h3>强制召回</h3><span className="hint">A/B/C 独立保存 · 宿主配置</span></div>
              <div className="af-pb"><RecallHardCard /></div>
            </section>
            <section className="af-panel" data-testid="param-group-recall-enhance" style={{ marginTop: 14 }}>
              <div className="af-ph"><h3>召回增强</h3><span className="hint">保存后生效</span></div>
              <div className="af-pb">
                <RecallEnhanceCard cfg={cfg} onChange={(next, label) => { setCfg(next); track(label); }} />
              </div>
            </section>
          </div>

          {/* 反思：反思参数卡单独成页签（2026-12-10 用户要求） */}
          <div hidden={tab !== 2} data-testid="params-pane-2">
            <section className="af-panel" data-testid="param-group-reflect">
              <div className="af-ph"><h3>记忆反思</h3><span className="hint">保存后下一次反思生效</span></div>
              <div className="af-pb">
                <ReflectFlagsCard
                  cfg={cfg}
                  onChange={(next, label) => { setCfg(next); track(label); }}
                  onRollback={rollbackRing}
                />
              </div>
            </section>
          </div>

          {/* 成本与队列：计价 + 补炼队列 */}
          <div className="cx-grid2" hidden={tab !== 3} data-testid="params-pane-3">
            <section className="af-panel" data-testid="param-group-cost">
              <div className="af-ph"><h3>计价与配额</h3><span className="hint">与成本页共用同一份设置</span></div>
              <div className="af-pb">
                <NormalConfigCard cfg={cfg} section="cost" onChange={(next, label) => { setCfg(next); track(label); }} />
              </div>
            </section>
            <section className="af-panel" data-testid="param-group-queue">
              <div className="af-ph"><h3>后台补炼</h3><span className="hint">队列 · 每日额度</span></div>
              <div className="af-pb"><RefineQueueCard /></div>
            </section>
          </div>

          {/* 系统：数据位置 / 自动备份 / 后台常驻 / 审计与同步 */}
          <div hidden={tab !== 4} data-testid="params-pane-4">
            <div className="cx-grid2 params-system">
              <section className="af-panel" data-testid="param-group-data">
                <div className="af-ph"><h3>数据位置</h3><span className="hint">桌面壳真实落盘</span></div>
                <div className="af-pb"><KbManagementCard section="data" /></div>
              </section>
              <section className="af-panel" data-testid="param-group-backup">
                <div className="af-ph"><h3>自动备份</h3><span className="hint">每天一次</span></div>
                <div className="af-pb"><KbManagementCard section="backup" /></div>
              </section>
              <section className="af-panel" data-testid="param-group-shell">
                <div className="af-ph"><h3>后台常驻</h3><span className="hint">托盘 · 开机自启</span></div>
                <div className="af-pb"><AppShellCard /></div>
              </section>
              <section className="af-panel" data-testid="param-group-audit">
                <div className="af-ph"><h3>审计与同步</h3><span className="hint">只读</span></div>
                <div className="af-pb"><AuditSyncCard /></div>
              </section>
              <section className="af-panel" data-testid="param-group-share" style={{ gridColumn: '1 / -1' }}>
                <div className="af-ph"><h3>跨 Agent 共享</h3><span className="hint">只读共享 · 写回在共享页处理</span></div>
                <div className="af-pb"><ShareCard /></div>
              </section>
            </div>
          </div>

          {/* 高级：底层参数 */}
          <div hidden={tab !== 5} data-testid="params-pane-5">
            <section className="af-panel" data-testid="param-group-dev">
              <div className="af-ph"><h3>开发者模式</h3><span className="hint">{DEV_FIELD_COUNT} 项 · 仅记录，不生效</span></div>
              <div className="af-pb">
                <DevPanel dev={dev} onChange={(next, label) => { setDev(next); track(label); }} />
              </div>
            </section>
          </div>
        </div>

        {(changed.length > 0 || errors.length > 0 || warnings.length > 0) && (
        <div className="cx-foot" data-testid="params-save-bar">
          <span className="cx-note">
            {errors.length > 0 && <span data-testid="save-errors" className="cx-note err">{errors.map((e, i) => <span key={i}>{i ? ' · ' : ''}{e}</span>)}</span>}
            {errors.length === 0 && changed.length > 0 && <span data-testid="changed-list">已修改未保存（{changed.length} 项）：{changed.join('、')}</span>}
            {warnings.length > 0 && <span data-testid="save-warnings" className="cx-note warn">{warnings.join(' · ')}</span>}
          </span>
          <span className="cx-note small">保存后自动记入操作记录</span>
        </div>
        )}
        {toast}
      </div>
    </div>
  );
}
