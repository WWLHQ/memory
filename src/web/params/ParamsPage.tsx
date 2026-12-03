// 全局参数页（REQ-006 / P5）T4 编排
// ⚠ 内核读不到（批次25 P0-7）：不再静默把默认值当成「已保存参数」——三态加载 + 来源说明 + 重试。
// 阶段5-E / B9：知识库策略表恒为内核 policyFor() 真值的只读镜像，不再是可编辑偏好，
// 因此挂载/重试回填只覆盖 cfg / dev，旧快照里的 kbs（可能是原型期中文分类与旧数值）不再回流 UI。
// 批次63：按真实使用场景重排为「摘要 + 五组卡片」，版式对齐概览页（af-panel / af-g3 / af-stat）；
// 每个分组写明默认值与来源，改动显示「已修改未保存」，保存后持久显示 param_save 审计回执。
import { useEffect, useRef, useState } from 'react';
import { DEFAULT_CONFIG, DEFAULT_DEV, DEFAULT_KB_POLICIES } from './defaults.ts';
import { validateAll } from './logic.ts';
import { useParamsMirror } from './useParamsMirror.ts';
import { coreLoadParams, coreSaveParams } from './coreParams.ts';
import {
  KernelLoadError, kernelErrorRaw, kernelErrorText, useKernelLoad,
} from '../shared/kernelLoad.tsx';
import { getTenant, newRequestId } from '../kernel.ts';
import { NormalConfigCard } from './NormalConfigCard.tsx';
import { KbPolicyTable } from './KbPolicyTable.tsx';
import { KbManagementCard } from './KbManagementCard.tsx';
import { RefineQueueCard } from './RefineQueueCard.tsx';
import { RecallHardCard } from './RecallHardCard.tsx';
import { AppShellCard } from './AppShellCard.tsx';
import { SyncTeamCard } from './SyncTeamCard.tsx';
import { DevPanel } from './DevPanel.tsx';
import { useToast } from './useToast.tsx';
import { useHostTheme } from '../shared/hostTheme.ts';
import { fetchMirrorIntegrity, type MirrorIntegrityView } from '../security/accountsClient.ts';
import type { DevParams, NormalConfig } from './types.ts';
import '../shared/cxPage.css';
import './paramsPage.css';

type ParamsSnapshot = Awaited<ReturnType<typeof coreLoadParams>>;

/** 可编辑参数量：普通配置 7（遗忘/保留/自动整理/重要程度/成本单价/反代理单价/日配额）+ 底层 13（权重 4 + payload 3 + 补查 4 + N/M 2） */
const CFG_FIELD_COUNT = 7;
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

/** 真实错误码：优先异常 code，其次从原始文本里抽 E_XXX；抽不到就如实写「无错误码」 */
function errorCode(e: unknown): string {
  const code = (e as { code?: string } | null)?.code;
  if (code) return code;
  const m = kernelErrorRaw(e).match(/E_[A-Z0-9_]+/);
  return m?.[0] ?? '无错误码';
}

/** 审计窗口 / 签名封存：读真实服务端 integrity（只读，不在本页做封存） */
function MirrorSealHint() {
  const [view, setView] = useState<MirrorIntegrityView | null>(null);
  useEffect(() => {
    let alive = true;
    void fetchMirrorIntegrity().then((v) => { if (alive) setView(v); });
    return () => { alive = false; };
  }, []);
  return (
    <div className="card" data-testid="params-audit-seal">
      <b>审计窗口与签名封存</b>
      <div className="note">
        读服务端 <code>/api/mirror/audit</code> 的链式签名校验真值；封存动作在「账号与安全」。
      </div>
      {view === null ? (
        <div className="note">正在读取签名封存状态…</div>
      ) : view.error ? (
        <div className="note" data-testid="params-audit-seal-state">读取失败：{view.error}</div>
      ) : (
        <div className="note" data-testid="params-audit-seal-state">
          已签名封存 <b>{view.sealed}</b> 条 · 旧版未签名 <b>{view.legacy_unsealed}</b> 条
          {view.algorithm ? ` · 算法 ${view.algorithm}` : ''}
          {view.legacy_unsealed > 0 ? ' · 未签名段可在「账号与安全」一键封存' : ''}
        </div>
      )}
    </div>
  );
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

  const track = (label: string) => {
    touchedRef.current = true;
    setChanged((prev) => [...new Set([...prev, label])]);
  };

  const handleSave = async () => {
    if (errors.length > 0) {
      show(`保存被拦截：${errors[0]}`);
      return;
    }
    const requestId = newRequestId('req');
    try {
      const r = await coreSaveParams(cfg, kbs, dev, requestId); // 内核真写 + param_save 审计
      mirror.save(cfg, kbs, dev, r.request_id);
      setReceipt({ request_id: r.request_id, version: r.version, savedAt: r.savedAt });
      setSaveErr(null);
      show(`已保存全局参数（${r.request_id}）`);
      setChanged([]);
    } catch (e) {
      const code = errorCode(e);
      setSaveErr(`[${code}] ${kernelErrorText(e)}`);
      show(`保存失败：${code}`); // 真实错误码，不写成「暂不可达」猜测
    }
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

  const TABS = ['记忆策略', '召回', '成本与队列', '系统', '高级'] as const;

  return (
    <div className="p0-page params-page" data-testid="params-page">
      <div className="cx-page">
        <header className="cx-head">
          <div className="cx-head-main">
            <div className="cx-title"><h1>全局参数</h1></div>
            <div className="cx-sub">本机内核生效 · {EDITABLE_PARAM_COUNT} 项可编辑 · 保存写 param_save 审计</div>
          </div>
          <div className="cx-actions">
            <span className={`cx-badge ${changed.length ? 'warn' : 'ok'}`} data-testid="params-status">
              <span className="led" />
              <span data-testid={phase === 'ok' ? (saved ? 'params-from-kernel' : 'params-default') : undefined}>
                {changed.length ? `${changed.length} 项未保存` : (saved ? '已保存' : '默认值')}
              </span>
            </span>
            <button type="button" className="cx-btn" data-testid="discard-btn" disabled={changed.length === 0} onClick={discard}>放弃</button>
            <button type="button" className="cx-btn primary" data-testid="save-btn" onClick={handleSave}>保存<span style={{ opacity: .72, fontSize: 10.5 }}>Ctrl S</span></button>
          </div>
        </header>

        {/* 设计稿保留四个真实读数，但压成一行摘要，不再单占一张大卡 */}
        <div className="cx-kpis" data-testid="params-summary">
          <div className="cx-kpi" data-testid="sum-param-count">
            <div className="k">可编辑参数</div>
            <div className="v">{EDITABLE_PARAM_COUNT}<em> 项</em></div>
            <div className="d">普通 {CFG_FIELD_COUNT} · 底层 {DEV_FIELD_COUNT}</div>
          </div>
          <div className="cx-kpi" data-testid="sum-saved-at">
            <div className="k">最近保存{lastVersion ? <span>v{lastVersion}</span> : null}</div>
            <div className="v sm">{fmtShort(lastSavedAt)}</div>
            <div className="d">{lastSavedAt ? '账本 updated_at' : '尚未保存过参数'}</div>
          </div>
          <div className="cx-kpi" data-testid="sum-scope">
            <div className="k">生效范围</div>
            <div className="v sm">本机</div>
            <div className="d">{tenant.enterprise_id} / {tenant.team_id}</div>
          </div>
          <div className="cx-kpi" data-testid="sum-dirty">
            <div className="k">未保存改动</div>
            <div className={`v ${changed.length ? '' : 'sm'}`}>{changed.length}<em> 项</em></div>
            <div className={`d ${changed.length ? 'warn' : 'ok'}`}>{changed.length > 0 ? '已修改未保存' : '与内核快照一致'}</div>
          </div>
        </div>

        {phase === 'loading' && <div className="cx-note" data-testid="params-loading">正在从内核读取已保存参数…</div>}
        {phase === 'error' && <KernelLoadError what="读取内核已保存参数" error={loadError} onRetry={retry} />}
        {(receipt || saved || saveErr) && (
          <div className="cx-note small" data-testid="params-receipt">
            {receipt
              ? `最近保存回执：${receipt.request_id} · v${receipt.version} · ${fmtShort(receipt.savedAt)}（param_save 审计已落账本）`
              : saved
                ? `当前表单回填自内核快照：v${saved.version} · ${fmtShort(saved.savedAt)}；本次会话尚无新保存回执。`
                : '本次保存失败，无回执。'}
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
              <div className="af-ph"><h3>生命周期</h3><span className="hint">growth:v1 · 6h 调度</span></div>
              <div className="af-pb">
                <NormalConfigCard cfg={cfg} section="growth" onChange={(next, label) => { setCfg(next); track(label); }} />
              </div>
            </section>
            <section className="af-panel" data-testid="param-group-taxonomy">
              <div className="af-ph"><h3>分类策略</h3><span className="hint">只读 · 内核真值</span></div>
              <div className="af-pb"><KbPolicyTable /></div>
            </section>
          </div>

          {/* 召回：强制召回 + 底层权重 */}
          <div hidden={tab !== 1} data-testid="params-pane-1">
            <section className="af-panel" data-testid="param-group-recall">
              <div className="af-ph"><h3>召回与注入</h3><span className="hint">A/B/C 三层 · 互不替代 · params:v1</span></div>
              <div className="af-pb"><RecallHardCard /></div>
            </section>
          </div>

          {/* 成本与队列：计价 + 补炼队列 */}
          <div className="cx-grid2" hidden={tab !== 2} data-testid="params-pane-2">
            <section className="af-panel" data-testid="param-group-cost">
              <div className="af-ph"><h3>计价与配额</h3><span className="hint">params:v1 · 模型与成本页同源</span></div>
              <div className="af-pb">
                <NormalConfigCard cfg={cfg} section="cost" onChange={(next, label) => { setCfg(next); track(label); }} />
              </div>
            </section>
            <section className="af-panel" data-testid="param-group-queue">
              <div className="af-ph"><h3>后台补炼</h3><span className="hint">队列 · 每日额度</span></div>
              <div className="af-pb"><RefineQueueCard /></div>
            </section>
          </div>

          {/* 系统：数据位置 / 后台常驻 / 同步 / 审计 */}
          <div hidden={tab !== 3} data-testid="params-pane-3" className="cx-stack">
            <section className="af-panel" data-testid="param-group-audit">
              <div className="af-ph"><h3>数据位置与审计</h3><span className="hint">桌面壳真实落盘 · 签名封存</span></div>
              <div className="af-pb cx-stack"><KbManagementCard /><MirrorSealHint /></div>
            </section>
            <div className="cx-grid2" style={{ alignItems: 'start' }}>
              <section className="af-panel" data-testid="param-group-shell">
                <div className="af-ph"><h3>后台常驻</h3><span className="hint">托盘 · 开机自启</span></div>
                <div className="af-pb"><AppShellCard /></div>
              </section>
              <section className="af-panel" data-testid="param-group-sync">
                <div className="af-ph"><h3>同步与团队</h3><span className="hint">只读 · 非 params:v1</span></div>
                <div className="af-pb"><SyncTeamCard /></div>
              </section>
            </div>
          </div>

          {/* 高级：底层参数 */}
          <div hidden={tab !== 4} data-testid="params-pane-4">
            <section className="af-panel" data-testid="param-group-dev">
              <div className="af-ph"><h3>开发者模式</h3><span className="hint">底层参数 · 仅记录，不折算生效</span></div>
              <div className="af-pb">
                <DevPanel dev={dev} onChange={(next, label) => { setDev(next); track(label); }} />
              </div>
            </section>
          </div>
        </div>

        {(changed.length > 0 || errors.length > 0) && (
        <div className="cx-foot" data-testid="params-save-bar">
          <span className="cx-note">
            {errors.length > 0 && <span data-testid="save-errors" className="cx-note err">{errors.map((e, i) => <span key={i}>{i ? ' · ' : ''}{e}</span>)}</span>}
            {errors.length === 0 && changed.length > 0 && <span data-testid="changed-list">已修改未保存（{changed.length} 项）：{changed.join('、')}</span>}
          </span>
          <span className="cx-note small">param_save · 追加式审计</span>
        </div>
        )}
        {toast}
      </div>
    </div>
  );
}
