import { useCallback, useEffect, useMemo, useState } from 'react';
import type { EchoFact } from '../../core/memagent/echoFacts.ts';
import type { ReflectionFeedbackEvent } from '../../core/memagent/reflectionFeedback.ts';
import type { ReflectBudgetLevel, ReflectResult } from '../../core/memagent/reflectTypes.ts';
import { Icon } from '../shell/Icons.tsx';
import { uiLog } from '../shared/actionLog.ts';
import { useHostTheme } from '../shared/hostTheme.ts';
import { loadReflectHistory, runReflect, sendReflectFeedback, type ReflectHistory, type ReflectPayload } from './reflectApi.ts';

const TABS = [
  ['dashboard', '看板', 'chart'], ['query', '查询与预览', 'search'], ['result', '结果详情', 'layers'],
  ['feedback', '反馈事件', 'pen'], ['growth', '净化生长', 'spark'], ['lifecycle', '生命周期', 'clock'],
  ['history', '历史与审计', 'book'], ['status', '状态与权限', 'shield'],
] as const;
type Tab = typeof TABS[number][0];
type Verdict = 'confirm' | 'reject' | 'disputed';

const QUALITY: Record<string, string> = {
  actual: '实际值', provider_reported: '模型上报', derived: '推导值', estimated: '估算值',
  mixed: '混合口径', unavailable: '不可用', stale: '已过期', not_applicable: '不适用',
};
const LIFECYCLE = ['observed', 'candidate', 'planned', 'approved', 'applied', 'verified'];

function numericValue(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function evidenceValue(value: unknown): number | null {
  return Array.isArray(value) ? value.length : numericValue(value);
}

function readout(value: number | null): string {
  return value === null ? '未记录' : value.toLocaleString('zh-CN');
}

function time(value: number): string {
  return new Date(value).toLocaleString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' });
}

function shortId(value: string): string {
  return value.length > 18 ? `${value.slice(0, 8)}…${value.slice(-4)}` : value;
}

function Tag({ children, tone }: { children: React.ReactNode; tone?: 'ok' | 'warn' | 'bad' | 'brand' }) {
  return <span className={`reflect-tag${tone ? ` ${tone}` : ''}`}>{children}</span>;
}

function Empty({ title, children }: { title: string; children: React.ReactNode }) {
  return <div className="reflect-empty"><strong>{title}</strong><span>{children}</span></div>;
}

function Panel({ title, count, children, footer }: {
  title: string;
  count?: React.ReactNode;
  children: React.ReactNode;
  footer?: React.ReactNode;
}) {
  return <section className="reflect-card"><header className="reflect-card-head"><span>{title}</span>{count !== undefined && <span className="reflect-count">{count}</span>}</header>{children}{footer && <footer className="reflect-card-foot">{footer}</footer>}</section>;
}

function Fact({ fact, suffix = '' }: { fact: EchoFact<number>; suffix?: string }) {
  return <span className="reflect-fact" title={`${QUALITY[fact.quality]} · ${fact.source}`}>
    {fact.value === null ? '不可用' : `${fact.value.toLocaleString('zh-CN')}${suffix}`}
    <small>{QUALITY[fact.quality]}</small>
  </span>;
}

function Notice({ tone, children, role }: { tone?: 'warn'; children: React.ReactNode; role?: 'status' | 'alert' }) {
  return <div className={`reflect-notice${tone ? ` ${tone}` : ''}`} role={role}><Icon name="info" size={14} /><span>{children}</span></div>;
}

function StatusView({ history, historyError, actionError, result }: { history: ReflectHistory | null; historyError: string | null; actionError: string | null; result: ReflectPayload | null }) {
  const latest = history?.reflect[0];
  const failed = history?.reflect.find((row) => row.detail.ok !== true) ?? null;
  const latestFailed = latest && latest.detail.ok !== true;
  const errorCode = failed?.detail.error_code;
  return <div className="reflect-module" data-testid="reflect-status-view">
    <div className="reflect-module-title"><div><h2>状态、口径与权限</h2><p>把“没数据”“未配置”“未开放”和“失败”明确分开，避免界面制造确定感。</p></div></div>
    <div className="reflect-grid-equal">
      <Panel title="加载与空状态">
        <div className="reflect-card-body">
          {history === null && !historyError && <Notice role="status"><strong>正在读取反思审计…</strong><br />不展示上一次成功结果作为占位，避免跨会话误读。</Notice>}
          {historyError && <Notice tone="warn" role="alert"><strong>真实账本不可读</strong><br />{historyError}</Notice>}
          {history && <Empty title={history.reflect.length ? `已读取 ${history.reflect.length} 条反思审计` : '暂无反思记录'}>从“查询与预览”发起第一次只读综合。</Empty>}
        </div>
      </Panel>
      <Panel title="错误与不可用">
        <div className="reflect-card-body">
          {actionError ? <Notice tone="warn" role="alert"><strong>本次反思失败</strong><br />{actionError}</Notice>
            : failed ? <Notice tone="warn" role="alert"><strong>{String(errorCode ?? 'REFLECT_FAILED')}</strong><br />{String(failed.detail.error ?? '本次综合失败，请查看历史审计。')} 记忆反思不会用模板或 stub 冒充综合。</Notice>
              : <Empty title="当前可见审计无失败记录">这不代表模型一定可用；可用性以实际调用结果为准。</Empty>}
          <dl className="reflect-kv"><dt>记忆库</dt><dd><Tag tone={history ? 'ok' : undefined}>{history ? '可读' : historyError ? '不可读' : '读取中'}</Tag></dd><dt>模型调用</dt><dd><Tag tone={result ? 'ok' : latestFailed ? 'bad' : undefined}>{result ? '已返回' : latestFailed ? '最近失败' : '未调用'}</Tag></dd><dt>失败审计</dt><dd><Tag tone={failed ? 'ok' : undefined}>{failed ? '已记录' : history ? '无记录' : '读取中'}</Tag></dd></dl>
        </div>
      </Panel>
      <Panel title="数据质量图例">
        <div className="reflect-card-body reflect-rows">
          <div><Tag tone="ok">actual</Tag><span>账本 / 状态实读</span></div>
          <div><Tag tone="ok">provider_reported</Tag><span>上游模型返回的 usage</span></div>
          <div><Tag tone="brand">derived</Tag><span>模型综合文本，不是原始事实</span></div>
          <div><Tag tone="warn">estimated</Tag><span>本地单价 × 上游 Token</span></div>
          <div><Tag>unavailable</Tag><span>没有真实来源，显示“不可用”</span></div>
        </div>
      </Panel>
      <Panel title="角色与开放范围">
        <div className="reflect-table-wrap"><table><thead><tr><th>能力</th><th>member</th><th>admin</th></tr></thead><tbody>
          <tr><td>只读反思</td><td><Tag tone="ok">可用</Tag></td><td><Tag tone="ok">可用</Tag></td></tr>
          <tr><td>提交反馈</td><td><Tag tone="ok">可用</Tag></td><td><Tag tone="ok">可用</Tag></td></tr>
          <tr><td>查看提案</td><td><Tag>只读</Tag></td><td><Tag>只读</Tag></td></tr>
          <tr><td>审批 / 执行</td><td><Tag tone="warn">未开放</Tag></td><td><Tag tone="warn">未开放</Tag></td></tr>
          <tr><td>派生 outbox</td><td><Tag tone="warn">未开放</Tag></td><td><Tag tone="warn">未开放</Tag></td></tr>
        </tbody></table></div>
      </Panel>
    </div>
    <Notice><strong>页面交互总原则：</strong>执行前可预览、执行中可取消、执行后可审计；任何写操作都必须显示目标版本、影响面与失败回滚策略。</Notice>
  </div>;
}

function ResultView({ result, history, historyError, onFeedback, busy }: {
  result: ReflectPayload | null;
  history: ReflectHistory | null;
  historyError: string | null;
  onFeedback: (ref: string, verdict: Verdict) => void;
  busy: boolean;
}) {
  if (!result) return <div className="reflect-module"><Empty title="尚无本次综合结果">请先在“查询与预览”发起只读反思。</Empty></div>;
  const recordedAt = history?.reflect.find((row) => row.request_id === result.request_id)?.ts;
  return <div className="reflect-module" data-testid="reflect-result">
    <div className="reflect-module-title"><div><h2>综合结果</h2><p><code>{result.request_id}</code> · {recordedAt === undefined ? (historyError ? '审计时间不可用' : '等待审计回读') : time(recordedAt)} · {result.project_id} · 只读</p></div><Tag tone="brand">derived</Tag></div>
    {result.conflicts.length > 0 && <Notice tone="warn"><strong>存在 {result.conflicts.length} 个未解决冲突。</strong>结果保留双方证据，不替你裁决。</Notice>}
    <div className="reflect-grid-2">
      <div>
        <article className="reflect-answer"><Tag tone="brand">综合结论</Tag><h3>反思综合回答</h3><p>{result.answer}</p><div className="reflect-meta"><span>审计 {shortId(result.audit_id)}</span><span>read_only · 未写回</span></div></article>
        <Panel title={`证据清单 · ${result.based_on.length} 条`} footer="证据版本与哈希在反思审计中固化；版本变化后旧反馈标记为 stale。">
          <div className="reflect-card-body reflect-evidence-list">
            {result.based_on.map((item, index) => <details key={item.ref} open={index === 0}><summary><span className="reflect-cite">[{index + 1}]</span><Tag tone="ok">actual</Tag><Tag>v{item.version}</Tag><b>{item.mem_id}</b></summary><p>{item.excerpt}</p><dl className="reflect-kv"><dt>内容哈希</dt><dd><code>{item.content_hash}</code></dd><dt>召回请求</dt><dd><code>{shortId(item.recall_request_id)}</code></dd><dt>相关度</dt><dd>{item.score}</dd></dl><div className="reflect-actions"><button type="button" disabled={busy} onClick={() => onFeedback(item.ref, 'confirm')}>证据有用</button><button type="button" disabled={busy} onClick={() => onFeedback(item.ref, 'reject')}>证据不适用</button><button type="button" disabled={busy} onClick={() => onFeedback(item.ref, 'disputed')}>存在争议</button></div></details>)}
          </div>
        </Panel>
      </div>
      <div>
        <Panel title="结论、不确定性与冲突"><div className="reflect-card-body">
          {result.conclusions.map((item, i) => <div className="reflect-conclusion" key={`${item.text}-${i}`}><b>{item.text}</b><p>{item.support.evidence_count} 条证据 · {item.support.contradiction_count} 条矛盾</p><code>{item.evidence_refs.join('、')}</code></div>)}
          <h4>不确定性</h4>{result.uncertainties.length ? <ul>{result.uncertainties.map((x) => <li key={x}>{x}</li>)}</ul> : <p className="reflect-muted">模型未报告额外不确定性。</p>}
          <h4>冲突说明</h4>{result.conflicts.length ? result.conflicts.map((x, i) => <div className="reflect-conflict" key={`${x.topic}-${i}`}><b>{x.topic}</b><p>{x.positions.map((p) => p.text).join(' / ')}</p></div>) : <p className="reflect-muted">模型未报告冲突；这不等于证明所有记忆一致。</p>}
        </div></Panel>
        <Panel title="事实质量与审计"><div className="reflect-card-body"><dl className="reflect-kv"><dt>Token 总量</dt><dd><Fact fact={result.usage.tokens.total} suffix=" tokens" /></dd><dt>估算费用</dt><dd><Fact fact={result.usage.cost.amount_cny} suffix=" 元" /></dd><dt>模型调用</dt><dd>{result.usage.llm_calls} 次</dd><dt>证据使用</dt><dd>{result.usage.evidence_used} 条</dd><dt>写入策略</dt><dd><code>read_only</code></dd></dl></div></Panel>
      </div>
    </div>
  </div>;
}

function Dashboard({ history, historyError, onQuery }: { history: ReflectHistory | null; historyError: string | null; onQuery: () => void }) {
  const stats = useMemo(() => {
    const rows = history?.reflect ?? [];
    const successful = rows.filter((row) => row.detail.ok === true);
    const tokenValues = successful.map((row) => {
      const usage = row.detail.usage;
      return usage && typeof usage === 'object' && 'tokens' in usage
        ? (usage as ReflectResult['usage']).tokens?.total?.value : undefined;
    });
    const costValues = successful.map((row) => {
      const usage = row.detail.usage;
      return usage && typeof usage === 'object' && 'cost' in usage
        ? (usage as ReflectResult['usage']).cost?.amount_cny?.value : undefined;
    });
    return {
      success: successful.length,
      failed: rows.length - successful.length,
      feedback: history?.feedback.length ?? 0,
      tokens: tokenValues.length > 0 && tokenValues.every((value): value is number => typeof value === 'number')
        ? tokenValues.reduce((sum, value) => sum + value, 0) : null,
      cost: costValues.length > 0 && costValues.every((value): value is number => typeof value === 'number')
        ? costValues.reduce((sum, value) => sum + value, 0) : null,
    };
  }, [history]);
  const days = useMemo(() => {
    const buckets = Array.from({ length: 7 }, (_, i) => {
      const date = new Date(); date.setHours(0, 0, 0, 0); date.setDate(date.getDate() - (6 - i));
      return { label: date.toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric', timeZone: 'Asia/Shanghai' }), start: date.getTime(), count: 0 };
    });
    for (const row of history?.reflect ?? []) {
      const bucket = buckets.find((x) => row.ts >= x.start && row.ts < x.start + 86_400_000);
      if (bucket && row.detail.ok === true) bucket.count += 1;
    }
    return buckets;
  }, [history]);
  const max = Math.max(1, ...days.map((x) => x.count));
  return <div className="reflect-module">
    <div className="reflect-module-title"><div><h2>运行看板</h2><p>当前可见项目 · 数据来自反思审计与反馈事件</p></div><Tag>最近 100 条</Tag></div>
    <div className="reflect-metrics">
      <article><span>反思成功</span><b>{history ? stats.success : historyError ? '不可用' : '读取中'}</b><small>{history ? `失败 ${stats.failed} · 真实审计` : historyError ? '真实审计读取失败' : '正在读取真实审计'}</small></article>
      <article><span>Token 用量</span><b>{history ? stats.tokens === null ? '不可用' : stats.tokens.toLocaleString('zh-CN') : historyError ? '不可用' : '读取中'}</b><small>provider_reported · 缺失不补零</small></article>
      <article><span>估算费用</span><b>{history ? stats.cost === null ? '不可用' : `¥${stats.cost.toFixed(4)}` : historyError ? '不可用' : '读取中'}</b><small>estimated · 非厂商账单</small></article>
      <article><span>反馈事件</span><b>{history ? stats.feedback : historyError ? '不可用' : '读取中'}</b><small>显式 / 隐式 · 不可变事件</small></article>
    </div>
    <div className="reflect-grid-2">
      <Panel title="综合调用趋势" count="最近 7 天"><div className="reflect-card-body">{history === null ? <Empty title={historyError ? '真实审计不可读' : '正在读取真实审计'}>{historyError ?? '不展示虚构趋势或零值。'}</Empty> : <><div className="reflect-chart" role="img" aria-label={days.map((x) => `${x.label} ${x.count} 次`).join('，')}>{days.map((x) => <div key={x.label} className="reflect-bar" style={{ height: `${Math.max(4, x.count / max * 100)}%` }} title={`${x.label}：${x.count} 次`}><span>{x.label}</span></div>)}</div><p className="reflect-muted">仅统计当前返回审计中的成功反思；零值不代表服务故障。</p></>}</div></Panel>
      <Panel title="运行边界"><div className="reflect-card-body reflect-rows"><div><i className="reflect-dot ok" /><span>真实 Recall 与模型综合</span><Tag tone="ok">已开放</Tag></div><div><i className="reflect-dot ok" /><span>不可变反馈与审计</span><Tag tone="ok">已开放</Tag></div><div><i className="reflect-dot warn" /><span>审批凭证</span><Tag tone="warn">未开放</Tag></div><div><i className="reflect-dot warn" /><span>派生记录 outbox</span><Tag tone="warn">未开放</Tag></div></div></Panel>
    </div>
    <div className="reflect-grid-equal reflect-spaced">
      <Panel title="最近反思" count={<button type="button" className="reflect-link" onClick={onQuery}>发起新查询</button>}><div className="reflect-rows">{history === null ? <Empty title={historyError ? '真实审计不可读' : '正在读取真实审计'}>{historyError ?? '不展示上一次结果作为占位。'}</Empty> : history.reflect.length === 0 ? <Empty title="暂无反思记录">从“查询与预览”发起第一次只读综合。</Empty> : history.reflect.slice(0, 5).map((row) => <div className="reflect-row" key={row.request_id}><i className={`reflect-dot ${row.detail.ok === true ? 'ok' : 'bad'}`} /><div><b>{row.detail.ok === true ? '综合完成' : '综合失败'}</b><small>{row.project_id ?? '未记录项目'} · {time(row.ts)} · 证据 {readout(evidenceValue(row.detail.evidence))} · 冲突 {readout(numericValue(row.detail.conflicts))}</small></div><Tag tone={row.detail.ok === true ? 'ok' : 'bad'}>{row.detail.ok === true ? '完成' : '失败'}</Tag></div>)}</div><footer className="reflect-card-foot">反馈只生成事件，不会直接改变信任分或记忆版本。</footer></Panel>
      <Panel title="治理队列"><div className="reflect-card-body"><Empty title="没有可展示的派生提案">R6 派生记录持久化与 outbox 尚未实现，因此这里不展示虚构候选或自动生长结果。</Empty></div><footer className="reflect-card-foot">写回、审批与执行保持只读边界。</footer></Panel>
    </div>
  </div>;
}

function QueryView({ query, setQuery, project, setProject, budget, setBudget, maxTokens, setMaxTokens, includeEvidence, setIncludeEvidence, execute, busy }: {
  query: string; setQuery: (v: string) => void; project: string; setProject: (v: string) => void;
  budget: ReflectBudgetLevel; setBudget: (v: ReflectBudgetLevel) => void; maxTokens: number; setMaxTokens: (v: number) => void;
  includeEvidence: boolean; setIncludeEvidence: (v: boolean) => void; execute: () => void; busy: boolean;
}) {
  return <div className="reflect-module">
    <div className="reflect-module-title"><div><h2>查询与执行预览</h2><p>先看检索范围与成本口径，再决定是否发起真实反思。</p></div><span className="reflect-policy"><Icon name="lock" size={12} />只读检索 · 不写记忆</span></div>
    <div className="reflect-grid-2">
      <Panel title="综合问题"><div className="reflect-card-body">
        <label className="reflect-field">希望记忆反思回答什么？<textarea value={query} onChange={(e) => setQuery(e.target.value)} rows={6} maxLength={8000} placeholder="例如：整理当前部署方案的决策、证据与尚未解决的分歧" /></label>
        <div className="reflect-filter-row"><label className="reflect-field">项目 ID<input value={project} onChange={(e) => setProject(e.target.value)} maxLength={128} placeholder="留空时按单项目解析" /></label><label className="reflect-field">证据预算<select value={budget} onChange={(e) => { const next = e.target.value as ReflectBudgetLevel; setBudget(next); setMaxTokens(next === 'low' ? 512 : next === 'high' ? 2400 : 1200); }}><option value="low">低 · 最多 3 条证据</option><option value="medium">中 · 最多 6 条证据</option><option value="high">高 · 最多 10 条证据</option></select></label><label className="reflect-field">输出 token<input type="number" min={256} max={budget === 'low' ? 512 : budget === 'high' ? 2400 : 1200} value={maxTokens} onChange={(e) => setMaxTokens(Number(e.target.value))} /></label></div>
        <label className="reflect-check"><input type="checkbox" checked={includeEvidence} onChange={(e) => setIncludeEvidence(e.target.checked)} />返回证据原文、版本与哈希</label>
        <Notice>执行时才调用真实模型并产生 token 成本；缺少 provider usage 时显示“不可用”，不按字符数冒充真实 Token。密钥留在主进程。</Notice>
        <button className="reflect-btn primary" type="button" onClick={execute} disabled={busy || !query.trim()}>{busy ? '正在综合…' : '开始只读反思'}</button>
      </div></Panel>
      <div><Panel title="执行预览" count="尚未调用模型"><div className="reflect-card-body"><div className="reflect-preview"><div><b>{budget === 'low' ? 3 : budget === 'high' ? 10 : 6}</b><span>证据上限 · 实际以 Recall 为准</span></div><div><b>≤ {maxTokens.toLocaleString('zh-CN')}</b><span>输出 token 上限</span></div><div><b>read_only</b><span>主进程强制写策略</span></div></div><div className="reflect-filter-row"><Tag>L0 原文不默认注入</Tag><Tag>锁定记忆只读</Tag><Tag>严格引用校验</Tag></div><p className="reflect-muted">预览仅展示本次参数与能力边界，不虚构候选数量或成本。</p></div></Panel>
        <Panel title="能力边界"><div className="reflect-card-body reflect-rows"><div><i className="reflect-dot ok" /><span>Recall 检索与跨记忆综合</span></div><div><i className="reflect-dot ok" /><span>严格证据引用与冲突校验</span></div><div><i className="reflect-dot warn" /><span>自动写回 / Mental Models 持久化</span><Tag tone="warn">未开放</Tag></div></div></Panel>
      </div>
    </div>
  </div>;
}

function GrowthView() {
  return <div className="reflect-module"><div className="reflect-module-title"><div><h2>净化与生长提案</h2><p>先给差异与影响面，再进入审批；当前仅规划，不自动写回。</p></div><Tag tone="warn">未开放</Tag></div><div className="reflect-grid-2"><Panel title="提案列表"><Empty title="暂无真实提案">R6 派生记录持久化与 outbox 尚未实现，因此这里不展示虚构候选或自动生长结果。</Empty></Panel><Panel title="生长护栏"><div className="reflect-card-body reflect-rows"><div><i className="reflect-dot ok" /><span>来源可追溯 · 证据与版本</span></div><div><i className="reflect-dot ok" /><span>提案 / 执行分离</span></div><div><i className="reflect-dot ok" /><span>CAS 版本校验</span></div><div><i className="reflect-dot warn" /><span>审批凭证</span><Tag tone="warn">未开放</Tag></div></div></Panel></div><Panel title="提案差异与影响面"><div className="reflect-card-body"><Empty title="没有可预览的变更目标">生成提案不等于修改记忆；审批凭证与提案签名验证完成前，执行入口必须保持禁用。</Empty><div className="reflect-actions"><button type="button" disabled title="写回与 outbox 未开放">生成净化提案</button><button type="button" disabled title="审批凭证未开放">提交审批</button></div></div></Panel></div>;
}

function LifecycleView() {
  return <div className="reflect-module"><div className="reflect-module-title"><div><h2>生命周期治理</h2><p>从观察到验证的每一步都有审计；审批、执行与回滚彼此分离。</p></div><Tag tone="warn">对外审批未开放</Tag></div><div className="reflect-grid-2"><Panel title="状态协议"><div className="reflect-card-body"><div className="reflect-timeline">{LIFECYCLE.map((state, i) => <div className={i === 0 ? 'current' : ''} key={state}><strong>{state}</strong><p>{['真实来源发生变化', '保留来源版本与内容哈希', '提案完整，等待审批', '验证管理员身份、提案哈希与审批签名', '受信内核原子 CAS 执行', '核对派生状态；审计失败必须回滚'][i]}</p></div>)}</div></div><footer className="reflect-card-foot">状态由真实账本驱动，不由按钮点击模拟推进。</footer></Panel><div><Panel title="执行前检查"><div className="reflect-card-body reflect-rows"><div><span>目标版本匹配</span><Tag>无目标</Tag></div><div><span>CAS 原子写</span><Tag>内核支持</Tag></div><div><span>locked / pinned</span><Tag>执行拒绝</Tag></div><div><span>审批凭证</span><Tag tone="warn">缺失</Tag></div></div><div className="reflect-card-body reflect-actions"><button type="button" disabled title="审批凭证未开放">审批并执行</button><button type="button" disabled title="没有可回滚记录">回滚</button></div></Panel><Panel title="派生记录状态"><div className="reflect-card-body"><Empty title="没有真实派生记录">持久化 / outbox 尚未开放，stale_pending 传播未接真实存储。</Empty></div></Panel></div></div></div>;
}

function FeedbackView({ history, historyError }: { history: ReflectHistory | null; historyError: string | null }) {
  return <div className="reflect-module"><div className="reflect-module-title"><div><h2>反馈事件中心</h2><p>记录谁针对哪个版本、哪条证据、基于什么信号作出判断。</p></div><Tag>{history ? `${history.feedback.length} 条` : historyError ? '不可用' : '读取中'}</Tag></div><Notice>事件不可变。撤销或改判通过新的 supersede 事件完成；卡片反馈不会直接提升信任分、温度或强化计数。</Notice><Panel title="事件流水"><div className="reflect-table-wrap">{history === null ? <Empty title={historyError ? '反馈审计不可读' : '正在读取反馈审计'}>{historyError ?? '不展示虚构事件。'}</Empty> : history.feedback.length === 0 ? <Empty title="当前可见反思审计中还没有反馈事件">在结果详情中对具体证据提交反馈。</Empty> : <table><thead><tr><th>时间</th><th>来源 / 信号</th><th>对象</th><th>判定</th><th>归因版本</th><th>事件</th></tr></thead><tbody>{history.feedback.map((event) => <FeedbackRow key={event.event_id} event={event} />)}</tbody></table>}</div><footer className="reflect-card-foot">显式与隐式标签隔离；隐式信号不冒充人工确认。</footer></Panel></div>;
}

function HistoryView({ history, historyError }: { history: ReflectHistory | null; historyError: string | null }) {
  return <div className="reflect-module"><div className="reflect-module-title"><div><h2>历史版本与审计</h2><p>同一问题可追溯每次综合的证据集、模型、用量与失败原因。</p></div><Tag>最近 100 条 · 项目可见性过滤</Tag></div><Panel title="审计流水"><div className="reflect-table-wrap">{history === null ? <Empty title={historyError ? '真实审计不可读' : '正在读取真实审计'}>{historyError ?? '不展示虚构审计。'}</Empty> : history.reflect.length === 0 ? <Empty title="暂无反思审计">执行只读综合后，这里会显示真实结果。</Empty> : <table><thead><tr><th>北京时间</th><th>请求</th><th>项目</th><th>证据 / 冲突</th><th>模型调用</th><th>结果</th></tr></thead><tbody>{history.reflect.map((row) => <tr key={row.request_id}><td>{time(row.ts)}</td><td><code>{shortId(row.request_id)}</code></td><td>{row.project_id ?? '未记录'}</td><td>{readout(evidenceValue(row.detail.evidence))} / {readout(numericValue(row.detail.conflicts))}</td><td>{readout(numericValue(row.detail.llm_calls))}</td><td><Tag tone={row.detail.ok === true ? 'ok' : 'bad'}>{row.detail.ok === true ? '完成' : '失败'}</Tag></td></tr>)}</tbody></table>}</div><footer className="reflect-card-foot">审计保存证据对象、引用、用量事实与冲突数，不持久化完整回答。刷新页面后，完整结果仅保留在当前标签页内。</footer></Panel></div>;
}

function FeedbackRow({ event }: { event: ReflectionFeedbackEvent }) {
  return <tr><td>{time(event.created_at)}</td><td><Tag tone="brand">{event.source === 'ui' ? '反思详情' : '反思'}</Tag><small>{event.signal}</small></td><td><code>{shortId(event.mem_id)}</code><small>{event.evidence_ref ?? '未指定证据'}</small></td><td><Tag tone={event.verdict === 'confirm' ? 'ok' : event.verdict === 'reject' ? 'bad' : 'warn'}>{event.verdict === 'confirm' ? '有用' : event.verdict === 'reject' ? '不适用' : '争议'}</Tag></td><td><code>v{event.target_version} · {shortId(event.target_content_hash)}</code></td><td><code>{shortId(event.event_id)}</code></td></tr>;
}

export function ReflectPage() {
  useHostTheme();
  const [tab, setTab] = useState<Tab>('dashboard');
  const [history, setHistory] = useState<ReflectHistory | null>(null);
  const [result, setResult] = useState<ReflectPayload | null>(null);
  const [query, setQuery] = useState('');
  const [project, setProject] = useState('');
  const [budget, setBudget] = useState<ReflectBudgetLevel>('medium');
  const [maxTokens, setMaxTokens] = useState(1200);
  const [includeEvidence, setIncludeEvidence] = useState(true);
  const [busy, setBusy] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const reload = useCallback(async () => {
    setBusy(true);
    try { setHistory(await loadReflectHistory()); setHistoryError(null); }
    catch (e) { setHistoryError((e as { message?: string })?.message ?? String(e)); }
    finally { setBusy(false); }
  }, []);

  useEffect(() => { void reload(); uiLog('ui', 'reflect:page-open', { tab: 'dashboard' }); }, [reload]);

  async function execute() {
    if (!query.trim()) { setActionError('请输入需要综合的问题'); return; }
    setBusy(true); setActionError(null); setNotice(null);
    uiLog('ui', 'reflect:run', { budget, project: project.trim() || undefined });
    try {
      const next = await runReflect({ query: query.trim(), budget, max_tokens: maxTokens, include_based_on: includeEvidence, ...(project.trim() ? { project_id: project.trim() } : {}) });
      setResult(next); setTab('result');
      uiLog('ui', 'reflect:run-ok', { request_id: next.request_id, evidence: next.based_on.length });
      await reload();
    } catch (e) {
      const message = (e as { message?: string })?.message ?? String(e);
      setActionError(message); uiLog('ui', 'reflect:run-error', { error: message }, { level: 'error' });
      await reload();
    } finally { setBusy(false); }
  }

  async function feedback(ref: string, verdict: Verdict) {
    if (!result) return;
    const evidence = result.based_on.find((item) => item.ref === ref);
    if (!evidence) return;
    setBusy(true); setActionError(null); setNotice(null);
    try {
      const out = await sendReflectFeedback({ recall_id: result.request_id, evidence_ref: ref, mem_id: evidence.mem_id, verdict });
      if (out.status === 'stale') throw new Error(`反馈未记录：${out.reason ?? '证据版本已变化'}`);
      setNotice(out.status === 'duplicate' ? '该反馈已存在，未重复写入。' : '反馈事件已写入不可变审计。');
      uiLog('ui', 'reflect:feedback', { request_id: result.request_id, verdict, status: out.status });
      await reload();
    } catch (e) { setActionError((e as { message?: string })?.message ?? String(e)); }
    finally { setBusy(false); }
  }

  function switchTab(next: Tab) { setTab(next); uiLog('ui', 'reflect:tab', { tab: next }); }

  const visibleError = actionError ?? historyError;
  return <div className="reflect-page" data-testid="reflect-page">
    <header className="reflect-page-head"><div><div className="reflect-eyebrow">MEMORY INTELLIGENCE</div><h1>记忆反思</h1><p>从多条记忆中形成有证据、有冲突说明的综合视图，不直接改写记忆。</p></div><div className="reflect-head-actions"><span className="reflect-policy"><Icon name="lock" size={12} />read_only</span><button type="button" disabled title="结果导出尚未开放">导出结果</button><button className="reflect-btn primary" type="button" onClick={() => switchTab('query')}><Icon name="spark" size={13} />新建反思</button></div></header>
    <nav className="reflect-tabs" aria-label="反思子页面">{TABS.map(([id, label, icon]) => <button key={id} type="button" className={tab === id ? 'active' : ''} aria-current={tab === id ? 'page' : undefined} onClick={() => switchTab(id)}><Icon name={icon} size={13} />{label}</button>)}</nav>
    <main className="reflect-scroll">
      {visibleError && tab !== 'status' && <div className="reflect-alert" role="alert">{visibleError}</div>}
      {notice && <div className="reflect-success" role="status">{notice}</div>}
      {tab === 'dashboard' && <Dashboard history={history} historyError={historyError} onQuery={() => switchTab('query')} />}
      {tab === 'query' && <QueryView query={query} setQuery={setQuery} project={project} setProject={setProject} budget={budget} setBudget={setBudget} maxTokens={maxTokens} setMaxTokens={setMaxTokens} includeEvidence={includeEvidence} setIncludeEvidence={setIncludeEvidence} execute={() => void execute()} busy={busy} />}
      {tab === 'result' && <ResultView result={result} history={history} historyError={historyError} onFeedback={(ref, verdict) => void feedback(ref, verdict)} busy={busy} />}
      {tab === 'feedback' && <FeedbackView history={history} historyError={historyError} />}
      {tab === 'growth' && <GrowthView />}
      {tab === 'lifecycle' && <LifecycleView />}
      {tab === 'history' && <HistoryView history={history} historyError={historyError} />}
      {tab === 'status' && <StatusView history={history} historyError={historyError} actionError={actionError} result={result} />}
    </main>
  </div>;
}
