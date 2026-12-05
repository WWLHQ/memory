// 大模型配置页（REQ-009 / P13）T4 编排
// auto 择优走内核 routeProxy（19.8 统一路由）；「模拟」是 dry-run，不写账本/不扣额度（Phase C3）；
// 保存 model_config 真落盘并重建内核；manual 的 R7/C11 约束在页面逻辑层。
// 反代理源与向量条数挂载时从真实账本回填。
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { LlmUsage, ProxyAuditEntry, ProxySelectMode, ProxySource, UsageConfig, VectorModelKey } from './types.ts';
import {
  DEFAULT_VECTOR_KEY, USAGE_KEYS, USAGE_LABELS,
} from './catalog.ts';
import { manualPick, validatePriceCap, validateUsage, vectorInfo } from './logic.ts';
import {
  coreAuditTail, coreLoadProxyCaps, coreLoadSources, coreSaveConfig, coreSaveProxyCaps,
  coreSimulateAuto, coreVectorCount, coreVectorProbe,
} from './coreModels.ts';
import type { ProxyCaps } from '../../shared/proxyAccounting.ts';
import { getHostLlmSnapshot, hostLlmAvailable, refreshHostLlmSnapshotOnce } from '../hostLlm.ts';
import { hydrateUsages, readModelConfig } from './modelConfig.ts';
import { VectorCard } from './VectorCard.tsx';
import { LlmEngineCard } from '../params/LlmEngineCard.tsx';
import { LlmUsageTable } from './LlmUsageTable.tsx';
import { ProxyPanel } from './ProxyPanel.tsx';
import { BillingPanel, type ManualPatch } from './BillingPanel.tsx';
import { useToast } from './useToast.tsx';
import { hostCall } from '../../desktop/hostBridge.ts';
import '../shared/afPage.css';
import { getStoredSessionId } from '../Home/crossTabAuth.ts';
import type { BillingEngineView } from '../../shared/billing.ts';
import { useHostTheme } from '../shared/hostTheme.ts';
import './extras.css';
import '../shared/connPage.css';

const BILLING_TTL_DEFAULT = 10 * 60 * 1000;

interface BillingReply {
  ok: boolean;
  ttlMs?: number;
  asOf?: number;
  engines?: BillingEngineView[];
  error?: string;
}

export function ModelsPage() {
  useHostTheme();
  // 挂载即回填已落盘配置（Phase C3：刷新/重开页面后选择仍生效；API Key 不落盘）
  const [vectorKey, setVectorKey] = useState<VectorModelKey>(() => readModelConfig()?.vectorKey ?? DEFAULT_VECTOR_KEY);
  const [usages, setUsages] = useState<Record<LlmUsage, UsageConfig>>(() => hydrateUsages(readModelConfig()?.usages));
  const [sources, setSources] = useState<ProxySource[]>([]); // 真实源由挂载时 coreLoadSources 从快照回填；无网关 → 空态（3-C 补三态）
  const [gatewayState, setGatewayState] = useState<'configured' | 'unconfigured' | 'degraded'>('unconfigured');
  const [vectorCount, setVectorCount] = useState(0);
  const [selected, setSelected] = useState<string[]>([]); // 真实源挂载后由用户勾选；初始无伪造默认勾选
  const [selectMode, setSelectMode] = useState<ProxySelectMode>('auto');
  // 批次48 A24：封顶默认「未设置」（null），挂载时从参数快照回填；不回落写死的 0.01 / 2
  const [priceCap, setPriceCap] = useState<number | null>(null);
  const [costCap, setCostCap] = useState<number | null>(null);
  const [auditLog, setAuditLog] = useState<ProxyAuditEntry[]>([]);
  const [saving, setSaving] = useState(false);
  // 结构照定稿：3 个页签（引擎 / 计费 / 反向代理），只渲染当前页签
  const [tab, setTab] = useState(0);
  const { node: toast, show } = useToast();
  // 批次48 A31-c/A31-d：余额视图（逐字段 provenance）+ 手工兜底（配额/单价/余额）
  const [billingViews, setBillingViews] = useState<BillingEngineView[]>([]);
  const [billingTtl, setBillingTtl] = useState(BILLING_TTL_DEFAULT);
  const [billingAt, setBillingAt] = useState<number | null>(null);
  const [billingError, setBillingError] = useState<string | null>(null);
  const [billingLoading, setBillingLoading] = useState(false);

  const applyBillingReply = useCallback((r: BillingReply) => {
    if (!r.ok) {
      setBillingError(r.error ?? '余额查询失败');
      return;
    }
    setBillingError(null);
    setBillingViews(Array.isArray(r.engines) ? r.engines : []);
    if (typeof r.ttlMs === 'number') setBillingTtl(r.ttlMs);
    if (typeof r.asOf === 'number') setBillingAt(r.asOf);
  }, []);

  /** 余额视图：force=true 绕过 10 分钟 TTL（页面手动刷新）；浏览器模式不做伪 hostCall */
  const loadBilling = useCallback(async (force: boolean) => {
    if (!hostLlmAvailable()) return;
    setBillingLoading(true);
    try {
      const r = await hostCall<BillingReply>('llm:billing', [{ force }, getStoredSessionId()]);
      applyBillingReply(r);
    } catch (e) {
      setBillingError(`余额查询失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBillingLoading(false);
    }
  }, [applyBillingReply]);

  // 挂载：快照刷新（桌面壳）→ 三态判定 + 审计回显 + 真实用量 + 向量条数
  useEffect(() => {
    let alive = true;
    (async () => {
      if (hostLlmAvailable()) await refreshHostLlmSnapshotOnce(); // 桌面壳才刷新；浏览器静态环境跳过，避免伪 hostCall
      const snap = getHostLlmSnapshot();
      const [tail, srcs, count, caps] = await Promise.all([
        coreAuditTail(), coreLoadSources(), coreVectorCount(), coreLoadProxyCaps(),
      ]);
      if (!alive) return;
      setGatewayState(snap ? (snap.usable ? 'configured' : 'degraded') : 'unconfigured');
      if (tail.length > 0) setAuditLog(tail);
      setSources(srcs);
      setVectorCount(count);
      // 封顶回填：快照未设置 → 仍是 null，输入框显示「未设置」
      setPriceCap(caps.price_cap);
      setCostCap(caps.cost_cap);
      // A31-d：余额视图随页面挂载拉取（TTL 内复用缓存，不重复打厂商）
      void loadBilling(false);
    })().catch(() => { /* 账本/网关不可用：保持初始空用量与空审计（不伪造） */ });
    return () => { alive = false; };
  }, [loadBilling]);

  const vector = vectorInfo(vectorKey);

  // 深链：?tab=0..2（引擎 / 计费 / 反向代理），无参数 = 引擎
  useEffect(() => {
    const t = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('tab') : null;
    const n = t === null ? NaN : Number(t);
    if (Number.isInteger(n) && n >= 0 && n <= 2) setTab(n);
  }, []);

  /** 场景卡动作：切页签并滚到真实面板 */
  const jumpTo = (i: number, testid: string) => {
    setTab(i);
    setTimeout(() => {
      document.querySelector(`[data-testid="${testid}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 60);
  };

  /** 真实刷新：宿主快照 + 源 + 向量条数 + 余额视图（force 绕过 TTL） */
  async function reloadAll() {
    try {
      if (hostLlmAvailable()) await refreshHostLlmSnapshotOnce();
      const snap = getHostLlmSnapshot();
      const [srcs, count] = await Promise.all([coreLoadSources(), coreVectorCount()]);
      setGatewayState(snap ? (snap.usable ? 'configured' : 'degraded') : 'unconfigured');
      setSources(srcs);
      setVectorCount(count);
      await loadBilling(true);
      show(`已重新读取：源 ${srcs.length} 个 / 向量 ${count} 条 / 余额视图已刷新`);
    } catch (e) {
      show(`刷新失败：${e instanceof Error ? e.message : String(e)}`);
    }
  }

  const usageErrors = useMemo(
    () => USAGE_KEYS.flatMap((u) => validateUsage(u, usages[u]).errors.map((e) => `${USAGE_LABELS[u]}: ${e}`)),
    [usages],
  );
  const capCheck = validatePriceCap(priceCap);

  const pushAudit = (e: ProxyAuditEntry) => setAuditLog((l) => [e, ...l].slice(0, 20));

  function patchUsage(u: LlmUsage, patch: Partial<UsageConfig>) {
    setUsages((m) => ({ ...m, [u]: { ...m[u], ...patch } }));
  }

  async function handleSave() {
    const errs = [...usageErrors, ...(capCheck.ok ? [] : [capCheck.msg])];
    if (errs.length > 0) {
      show(`保存被拒绝：${errs[0]}`);
      return;
    }
    setSaving(true);
    try {
      const out = await coreSaveConfig(vectorKey, vector.label, vector.dims, usages);
      pushAudit(out.entry);
      const durable = out.persisted ? '已持久化' : '仅本次运行生效（localStorage 不可用/配额满）';
      show(`已保存模型配置：向量=${vector.label}（${vector.dims} 维）· ${durable} · 重嵌入 ${out.reembedded} 条 · write/judge 温度与超时将在下次调用生效；本地/网络/端点/Key 未按用途路由，rerank/growth 仅保存档案`);
    } catch (e) {
      show(`保存失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setSaving(false);
    }
  }

  /** 封顶变更即落参数快照（值未变不写）；真实路由与模拟随后都读同一份快照 */
  async function persistCaps(next: ProxyCaps) {
    try {
      await coreSaveProxyCaps(next);
    } catch (e) {
      show(`封顶保存失败：${e instanceof Error ? e.message : String(e)}`);
    }
  }

  function handlePriceCap(v: number | null) {
    setPriceCap(v);
    void persistCaps({ price_cap: v, cost_cap: costCap });
  }

  function handleCostCap(v: number | null) {
    setCostCap(v);
    void persistCaps({ price_cap: priceCap, cost_cap: v });
  }

  async function handleSimulate() {
    if (selectMode === 'auto') {
      // 内核统一路由（19.8）预览：先免费 → 低价 ≤ cap → cost_cap → 回退本地
      // 批次48 A24：不传页面状态，直接读参数快照 —— 与内核真实路由同一份取值
      const out = await coreSimulateAuto();
      show(out.source
        ? `试算（未写账本）：自动路由将命中 ${out.source.agent}/${out.source.model} · 预估 ¥${out.cost.toFixed(4)} —— ${out.reason}`
        : `试算（未写账本）：将回退本地 —— ${out.reason}`);
      return;
    }
    // manual：R7/C11 约束在页面逻辑层；同样只预览，不写账本、不扣额度
    const pool = sources.filter((s) => selected.includes(s.agent));
    const r = manualPick(pool, priceCap, Date.now());
    const cost = r.source && r.source.price !== null ? r.source.price / 1000 : 0;
    show(r.source
      ? `试算（未写账本）：手动路由将命中 ${r.source.agent}/${r.source.model} · 预估 ¥${cost.toFixed(4)} —— ${r.reason}`
      : `试算（未写账本）：将回退本地 —— ${r.reason}`);
  }

  /** A31-c：手工兜底（余额/日配额/单价）写 llm-config.json，仅管理员；写完刷新快照与视图（TTL 内不重复打厂商） */
  async function saveManualBilling(id: string, patch: ManualPatch) {
    try {
      const r = await hostCall<{ ok: boolean; error?: string }>('llm:configSet', [
        { engines: [{ id, billing: patch }] }, getStoredSessionId(),
      ]);
      if (!r.ok) { show(`手工配置保存失败：${r.error ?? '未知错误'}`); return; }
      await refreshHostLlmSnapshotOnce();
      await loadBilling(false);
    } catch (e) {
      show(`手工配置保存失败：${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /** A31-b：独立 billing 凭据（仅管理员；openrouter 的 management key 必须放这里）；明文不回显 */
  async function setBillingKey(id: string, value: string) {
    try {
      const r = await hostCall<BillingReply>('llm:billingKey', [{ id, value }, getStoredSessionId()]);
      applyBillingReply(r);
      if (!r.ok) { show(`凭据保存失败：${r.error ?? '未知错误'}`); return; }
      show(value ? '凭据已保存，已重新查询余额' : '凭据已清除');
      await refreshHostLlmSnapshotOnce();
    } catch (e) {
      show(`凭据保存失败：${e instanceof Error ? e.message : String(e)}`);
    }
  }

const engine = sources[0];
  const primaryModel = engine?.model ?? '未配置';
  const gatewayText = gatewayState === 'configured' ? '可用' : gatewayState === 'degraded' ? '已降级' : '未配置';
  const billingKnown = !billingError && (billingAt !== null || billingViews.length > 0);

  return (
    <div className="cn-page" data-testid="models-page">
      <div className="page">
        <div className="page-head" data-testid="models-head">
          <div>
            <h1>大模型配置</h1>
            <div className="page-sub">
              <span className={`live${gatewayState === 'degraded' ? ' wait' : gatewayState === 'unconfigured' ? ' bad' : ''}`} />
              网关{gatewayText}
              <span className="sep" />
              <b>{sources.length}</b> 个可用引擎
              <span className="sep" />
              向量 <b>{vector.dims}</b> 维 · <b>{vectorCount}</b> 条
              <span className="sep" />
              余额视图 <b>{billingError ? '未取数' : billingKnown ? `${billingViews.length} 个引擎` : '未查询'}</b>
            </div>
            <div className="lead">引擎、向量、费用一处配置；来源可追溯。</div>
          </div>
          <div className="ph-actions">
            <button className="btn" type="button" data-testid="models-reload" onClick={() => void reloadAll()}>重新读取</button>
            <button className="btn primary" type="button" data-testid="save-config" disabled={saving} onClick={() => void handleSave()}>
              {saving ? '保存中…' : '保存配置'}
            </button>
          </div>
        </div>

        <div className="kpis" data-testid="models-summary" data-readout="models-readout">
          <div className="kpi">
            <div className="k">网关</div>
            <div className={`v${gatewayState === 'degraded' ? ' bad' : ''}`}>{gatewayText}</div>
            <div className="d">宿主 llm 快照 · 可用源 {sources.length} 个</div>
          </div>
          <div className="kpi">
            <div className="k">主引擎</div>
            <div className="v" style={{ fontSize: 18 }}>{primaryModel}</div>
            <div className="d">{engine ? `${engine.agent} · ${engine.tier} · 首个可用源` : '浏览器静态环境无宿主网关'}</div>
          </div>
          <div className="kpi">
            <div className="k">向量</div>
            <div className="v">{vector.dims}<em>维</em></div>
            <div className="d">{vector.label} · 声明 {vector.dims} 维 · 已建 {vectorCount} 条</div>
          </div>
          <div className="kpi">
            <div className="k">余额视图</div>
            <div className={`v${billingError ? ' bad' : ''}`}>{billingError ? '未取数' : billingKnown ? billingViews.length : '未查询'}{billingKnown && <em>个</em>}</div>
            <div className="d">{billingError ? `查询失败：${billingError}` : billingAt ? `最近查询 ${new Date(billingAt).toLocaleTimeString('zh-CN', { hour12: false })}` : '尚未查询'}</div>
          </div>
        </div>

        <div className="notice err" hidden={usageErrors.length === 0} data-testid="usage-errors">
          <span className="ni">!</span>
          <div><b>配置校验未通过。</b>{usageErrors.length > 0 ? usageErrors.join('；') : ''}</div>
        </div>
        <div className="notice warn" hidden={gatewayState !== 'degraded'} data-testid="models-degraded">
          <span className="ni">!</span>
          <div><b>网关已降级。</b>宿主快照存在但不可用，路由将回退本地。</div>
          <div className="right"><span className="badge warn">已降级</span></div>
        </div>

        <div className="tabs" role="tablist" data-testid="models-tabs">
          {['引擎与向量', '计费与余额', '反向代理'].map((label, i) => (
            <button
              key={label} type="button" role="tab" aria-selected={tab === i}
              className={`tab${tab === i ? ' active' : ''}`}
              data-testid={`mtab-${i}`} data-tab={i}
              onClick={() => setTab(i)}
            >{label}</button>
          ))}
        </div>

        {tab === 0 && (
          <div className="model-grid" data-testid="models-sec-engine">
            <div className="stack">
              <VectorCard
                value={vectorKey}
                onChange={setVectorKey}
                count={vectorCount}
                onToast={show}
                onProbe={(apiKey) => coreVectorProbe(vectorKey, apiKey)}
                saving={saving}
              />
              <LlmEngineCard />
            </div>
            <aside className="model-rail">
              <section className="card">
                <div className="card-hd"><h2>网关状态</h2><span className={`badge ${gatewayState === 'configured' ? 'ok' : gatewayState === 'degraded' ? 'warn' : ''}`}>{gatewayText}</span></div>
                <div className="card-bd" data-testid="engine-summary">
                  <dl className="kv">
                    <dt>路由策略</dt><dd>{selectMode === 'auto' ? '自动择优' : '手动指定'}</dd>
                    <dt>当前主路由</dt><dd data-testid="engine-gateway-state">{engine ? `${engine.agent} / ${engine.model}` : '未配置引擎'}</dd>
                    <dt>可用引擎</dt><dd><b data-testid="engine-count">{sources.length}</b> 个</dd>
                    <dt>成本上限</dt><dd>{costCap === null ? '未设置' : `¥${costCap}`}</dd>
                    <dt>价格上限</dt><dd>{priceCap === null ? '未设置' : `¥${priceCap} / 千次`}</dd>
                  </dl>
                  <div className="row" style={{ marginTop: 8 }}>
                    <button className="btn sm" type="button" data-testid="models-dry-run" onClick={() => void handleSimulate()}>模拟一次路由</button>
                    <button className="btn sm" type="button" data-testid="models-jump-proxy" onClick={() => jumpTo(2, 'models-sec-proxy')}>查看反代</button>
                  </div>
                  <div className="note" style={{ marginTop: 7 }}>试算与真实路由使用同一份快照；不写账本、不扣额度。</div>
                </div>
              </section>
              <section className="card">
                <div className="card-hd"><h2>配置状态</h2><span className={`badge ${usageErrors.length ? 'warn' : 'ok'}`}>{usageErrors.length ? `${usageErrors.length} 项待修` : '校验通过'}</span></div>
                <div className="card-bd">
                  <div className="mini-stats" style={{ gridTemplateColumns: 'repeat(2,minmax(0,1fr))' }}>
                    <div className="mini-stat"><span>本地用途</span><b>{USAGE_KEYS.filter((u) => usages[u].local).length}</b></div>
                    <div className="mini-stat"><span>网络用途</span><b>{USAGE_KEYS.filter((u) => usages[u].net).length}</b></div>
                  </div>
                  <div className="config-row"><span>保存位置</span><span className="right"><b>本地配置</b></span></div>
                  <div className="config-row"><span>四用途 Key</span><span className="right"><span className="badge">仅内存</span></span></div>
                  <div className="config-row"><span>引擎 Key</span><span className="right"><span className="badge">llm-keys.json（0600）</span></span></div>
                  <div className="row" style={{ marginTop: 8 }}>
                    <button className="btn sm" type="button" data-testid="models-test-conn" onClick={() => void reloadAll()}>测试连接</button>
                    <a className="btn sm" data-testid="models-jump-audit" href="../audit.html">查看路由审计</a>
                  </div>
                </div>
              </section>
            </aside>
          </div>
        )}

        {tab === 1 && (
          <div className="model-grid" data-testid="models-sec-billing">
            <div className="stack">
              <LlmUsageTable usages={usages} onChange={patchUsage} />
              <BillingPanel
                views={billingViews}
                ttlMs={billingTtl}
                fetchedAt={billingAt}
                loading={billingLoading}
                error={billingError}
                hostAvailable={hostLlmAvailable()}
                onRefresh={() => { void loadBilling(true); }}
                onSaveManual={(id, patch) => { void saveManualBilling(id, patch); }}
                onSetKey={(id, value) => { void setBillingKey(id, value); }}
              />
              <section className="card models-audit" data-testid="audit-echo">
                <div className="card-hd"><h2>审计回显</h2><span className="badge">本会话</span><span className="right mini">试算不写账本</span></div>
                <div className="card-bd">
                  {auditLog.length === 0 && <div className="note" style={{ padding: '6px 0' }}>暂无本会话审计条目</div>}
                  {auditLog.map((e, i) => (
                    <div className="aentry" key={`${e.at}-${i}`} data-testid={`audit-entry-${i}`}>
                      {e.event === 'model_config' ? (
                        <>
                          <span className="aev">模型配置</span>
                          <span className="adim">vector={e.vector ?? '未记录'}{e.dims === null ? '' : `（${e.dims} 维）`}</span>
                          <span className="adim">重嵌入 {e.reembedded ?? '未记录'} 条</span>
                          <span className="adim">{e.persisted === null ? '持久化：未记录' : e.persisted ? '已持久化' : '仅本次运行'}</span>
                        </>
                      ) : (
                        <>
                          <span className="aev">{e.llm_proxy_source === 'agent:local' ? 'local 回退' : 'llm_proxy'}</span>
                          <span className="adim">llm_proxy_source={e.llm_proxy_source}</span>
                          <span className="adim">cost={e.cost === null ? '未记录（usage/单价未设置）' : `¥${e.cost.toFixed(4)}（usage × 单价推算，非厂商账单）`}</span>
                          <span className="adim">mode={e.mode}</span>
                        </>
                      )}
                    </div>
                  ))}
                </div>
              </section>
              <section className="card">
                <div className="card-hd"><h2>保存</h2><span className="badge">模型配置</span><span className="right mini">写参数审计</span></div>
                <div className="card-bd">
                  <div className="note">保存后会写参数审计；价格上限校验不过会拒绝保存。</div>
                  <div className="row" style={{ marginTop: 8 }}>
                    <button className="btn primary" data-testid="save-config-billing" disabled={saving} onClick={() => void handleSave()}>
                      {saving ? '保存中…' : '保存模型配置'}
                    </button>
                    <span className="mini">价格上限校验：{priceCap === null ? '未设置' : capCheck.ok ? '通过' : capCheck.msg}</span>
                  </div>
                </div>
              </section>
            </div>
            <aside className="model-rail">
              <section className="card">
                <div className="card-hd"><h2>计费口径</h2></div>
                <div className="card-bd">
                  <dl className="kv">
                    <dt>余额</dt><dd>成功时实时；失败转手工</dd>
                    <dt>配额 / 单价</dt><dd>厂商不提供，手工值</dd>
                    <dt>成本</dt><dd>本地用量 × 手工单价（推算）</dd>
                  </dl>
                </div>
              </section>
              <section className="card">
                <div className="card-hd"><h2>余额查询</h2><span className={`badge ${billingError ? 'bad' : 'ok'}`}>{billingError ? '失败' : billingAt ? '成功' : '未查询'}</span></div>
                <div className="card-bd">
                  <div className="config-row"><span>缓存 TTL</span><span className="right"><b>{Math.round(billingTtl / 60000)} 分钟</b></span></div>
                  <div className="config-row"><span>最近查询</span><span className="right"><b>{billingAt ? new Date(billingAt).toLocaleTimeString('zh-CN', { hour12: false }) : '未查询'}</b></span></div>
                  {billingError && <div className="note" style={{ color: 'var(--err)' }}>{billingError}</div>}
                  <div className="row" style={{ marginTop: 8 }}>
                    <button className="btn sm" type="button" data-testid="models-refresh-billing" disabled={billingLoading} onClick={() => void loadBilling(true)}>
                      {billingLoading ? '查询中…' : '刷新余额'}
                    </button>
                  </div>
                </div>
              </section>
              <section className="card" data-testid="models-budget">
                <div className="card-hd"><h2>预算</h2><span className="badge warn">未接入</span></div>
                <div className="card-bd">
                  <div className="note">未接预算账本；当前只有价格上限与单次上限。目标预算与已用不可用。</div>
                </div>
              </section>
            </aside>
          </div>
        )}

        {tab === 2 && (
          <div className="model-grid" data-testid="models-sec-proxy">
            <div className="stack">
              <ProxyPanel
                state={gatewayState}
                sources={sources}
                selected={selected}
                selectMode={selectMode}
                priceCap={priceCap}
                costCap={costCap}
                onToggleSource={(a) => setSelected((s) => (s.includes(a) ? s.filter((x) => x !== a) : [...s, a]))}
                onSelectMode={setSelectMode}
                onPriceCap={handlePriceCap}
                onCostCap={handleCostCap}
                onSimulate={handleSimulate}
              />
            </div>
            <aside className="model-rail">
              <section className="card">
                <div className="card-hd"><h2>路由口径</h2><span className="badge">统一路由</span></div>
                <div className="card-bd">
                  <dl className="kv">
                    <dt>模式</dt><dd>{selectMode === 'auto' ? '自动择优' : '手动指定'}</dd>
                    <dt>价格上限</dt><dd>{priceCap === null ? '未设置' : `¥${priceCap} / 千次`}</dd>
                    <dt>单次上限</dt><dd>{costCap === null ? '未设置' : `¥${costCap}`}</dd>
                    <dt>回退</dt><dd>本地 · 恒开</dd>
                  </dl>
                  <div className="note" style={{ marginTop: 7 }}>超上限直接拒绝，不静默换更贵来源；试算不写账本。</div>
                </div>
              </section>
            </aside>
          </div>
        )}
      </div>
      {toast}
    </div>
  );
}
