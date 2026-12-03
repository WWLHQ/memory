import { useCallback, useEffect, useMemo, useState } from 'react';
import type { EchoFact } from '../../core/memagent/echoFacts.ts';
import type { ReflectionFeedbackEvent } from '../../core/memagent/reflectionFeedback.ts';
import type { ReflectBudgetLevel, ReflectResult } from '../../core/memagent/reflectTypes.ts';
import { Icon } from '../shell/Icons.tsx';
import { uiLog } from '../shared/actionLog.ts';
import { useHostTheme } from '../shared/hostTheme.ts';
import { loadReflectHistory, runReflect, sendReflectFeedback, type ReflectHistory, type ReflectPayload } from './reflectApi.ts';

const TABS = [
  ['work', '反思'], ['records', '记录'], ['status', '状态'],
] as const;
type Tab = typeof TABS[number][0];
type Verdict = 'confirm' | 'reject' | 'disputed';

const QUALITY: Record<string, string> = {
  actual: '实际值', provider_reported: '模型上报', derived: '推导值', estimated: '估算值',
  mixed: '混合口径', unavailable: '不可用', stale: '已过期', not_applicable: '不适用',
};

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

function humanError(value: unknown): string {
  const text = String(value ?? '');
  return text
    .replace(/LLM_UNAVAILABLE/g, '模型不可用')
    .replace(/REFLECT_FAILED/g, '反思失败')
    .replace(/stub/g, '模板')
    .replace(/read_only/g, '只读');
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
  const errorCode = humanError(failed?.detail.error_code);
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
            : failed ? <Notice tone="warn" role="alert"><strong>{String(errorCode ?? '反思失败')}</strong><br />{humanError(failed.detail.error)} 记忆反思不会用模板冒充综合。</Notice>
              : <Empty title="当前可见审计无失败记录">这不代表模型一定可用；可用性以实际调用结果为准。</Empty>}
          <dl className="reflect-kv"><dt>记忆库</dt><dd><Tag tone={history ? 'ok' : undefined}>{history ? '可读' : historyError ? '不可读' : '读取中'}</Tag></dd><dt>模型调用</dt><dd><Tag tone={result ? 'ok' : latestFailed ? 'bad' : undefined}>{result ? '已返回' : latestFailed ? '最近失败' : '未调用'}</Tag></dd><dt>失败审计</dt><dd><Tag tone={failed ? 'ok' : undefined}>{failed ? '已记录' : history ? '无记录' : '读取中'}</Tag></dd></dl>
        </div>
      </Panel>
      <Panel title="数据质量图例">
        <div className="reflect-card-body reflect-rows">
          <div><Tag tone="ok">实读</Tag><span>账本 / 状态实际读取</span></div>
          <div><Tag tone="ok">模型上报</Tag><span>上游模型返回的用量</span></div>
          <div><Tag tone="brand">推导</Tag><span>模型综合文本，不是原始事实</span></div>
          <div><Tag tone="warn">估算</Tag><span>本地单价 × 上游 Token</span></div>
          <div><Tag>不可用</Tag><span>没有真实来源，显示「不可用」</span></div>
        </div>
      </Panel>
      <Panel title="角色与开放范围">
        <div className="reflect-table-wrap"><table><thead><tr><th>能力</th><th>成员</th><th>管理员</th></tr></thead><tbody>
          <tr><td>只读反思</td><td><Tag tone="ok">可用</Tag></td><td><Tag tone="ok">可用</Tag></td></tr>
          <tr><td>提交反馈</td><td><Tag tone="ok">可用</Tag></td><td><Tag tone="ok">可用</Tag></td></tr>
          <tr><td>查看提案</td><td><Tag>只读</Tag></td><td><Tag>只读</Tag></td></tr>
          <tr><td>审批 / 执行</td><td><Tag tone="warn">未开放</Tag></td><td><Tag tone="warn">未开放</Tag></td></tr>
          <tr><td>派生待发送队列</td><td><Tag tone="warn">未开放</Tag></td><td><Tag tone="warn">未开放</Tag></td></tr>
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
  if (!result) return <div className="reflect-module"><Empty title="尚无本次综合结果">请先在上方发起只读反思。</Empty></div>;
  const recordedAt = history?.reflect.find((row) => row.request_id === result.request_id)?.ts;
  return <div className="reflect-module" data-testid="reflect-result">
    <div className="reflect-module-title"><div><h2>综合结果</h2><p><code>{result.request_id}</code> · {recordedAt === undefined ? (historyError ? '审计时间不可用' : '等待审计回读') : time(recordedAt)} · {result.project_id} · 只读</p></div><Tag tone="brand">推导</Tag></div>
    {result.conflicts.length > 0 && <Notice tone="warn"><strong>存在 {result.conflicts.length} 个未解决冲突。</strong>结果保留双方证据，不替你裁决。</Notice>}
    <div className="reflect-grid-2">
      <div>
        <article className="reflect-answer"><Tag tone="brand">综合结论</Tag><h3>反思综合回答</h3><p>{result.answer}</p><div className="reflect-meta"><span>审计 {shortId(result.audit_id)}</span><span>只读 · 未写回</span></div></article>
        <Panel title={`证据清单 · ${result.based_on.length} 条`} footer="证据版本与哈希在反思审计中固化；版本变化后旧反馈标记为已过期。">
          <div className="reflect-card-body reflect-evidence-list">
            {result.based_on.map((item, index) => <details key={item.ref} open={index === 0}><summary><span className="reflect-cite">[{index + 1}]</span><Tag tone="ok">实读</Tag><Tag>v{item.version}</Tag><b>{item.mem_id}</b></summary><p>{item.excerpt}</p><dl className="reflect-kv"><dt>内容哈希</dt><dd><code>{item.content_hash}</code></dd><dt>召回请求</dt><dd><code>{shortId(item.recall_request_id)}</code></dd><dt>相关度</dt><dd>{item.score}</dd></dl><div className="reflect-actions"><button type="button" disabled={busy} onClick={() => onFeedback(item.ref, 'confirm')}>证据有用</button><button type="button" disabled={busy} onClick={() => onFeedback(item.ref, 'reject')}>证据不适用</button><button type="button" disabled={busy} onClick={() => onFeedback(item.ref, 'disputed')}>存在争议</button></div></details>)}
          </div>
        </Panel>
      </div>
      <div>
        <Panel title="结论、不确定性与冲突"><div className="reflect-card-body">
          {result.conclusions.map((item, i) => <div className="reflect-conclusion" key={`${item.text}-${i}`}><b>{item.text}</b><p>{item.support.evidence_count} 条证据 · {item.support.contradiction_count} 条矛盾</p><code>{item.evidence_refs.join('、')}</code></div>)}
          <h4>不确定性</h4>{result.uncertainties.length ? <ul>{result.uncertainties.map((x) => <li key={x}>{x}</li>)}</ul> : <p className="reflect-muted">模型未报告额外不确定性。</p>}
          <h4>冲突说明</h4>{result.conflicts.length ? result.conflicts.map((x, i) => <div className="reflect-conflict" key={`${x.topic}-${i}`}><b>{x.topic}</b><p>{x.positions.map((p) => p.text).join(' / ')}</p></div>) : <p className="reflect-muted">模型未报告冲突；这不等于证明所有记忆一致。</p>}
        </div></Panel>
        <Panel title="事实质量与审计"><div className="reflect-card-body"><dl className="reflect-kv"><dt>Token 总量</dt><dd><Fact fact={result.usage.tokens.total} suffix=" tokens" /></dd><dt>估算费用</dt><dd><Fact fact={result.usage.cost.amount_cny} suffix=" 元" /></dd><dt>模型调用</dt><dd>{result.usage.llm_calls} 次</dd><dt>证据使用</dt><dd>{result.usage.evidence_used} 条</dd><dt>写入策略</dt><dd><code>只读</code></dd></dl></div></Panel>
      </div>
    </div>
  </div>;
}

function FeedbackView({ history, historyError }: { history: ReflectHistory | null; historyError: string | null }) {
  return <div className="reflect-module"><div className="reflect-module-title"><div><h2>反馈事件中心</h2><p>记录谁针对哪个版本、哪条证据、基于什么信号作出判断。</p></div><Tag>{history ? `${history.feedback.length} 条` : historyError ? '不可用' : '读取中'}</Tag></div><Notice>事件不可变。撤销或改判通过新的 supersede 事件完成；卡片反馈不会直接提升信任分、温度或强化计数。</Notice><Panel title="事件流水"><div className="reflect-table-wrap">{history === null ? <Empty title={historyError ? '反馈审计不可读' : '正在读取反馈审计'}>{historyError ?? '不展示虚构事件。'}</Empty> : history.feedback.length === 0 ? <Empty title="当前可见反思审计中还没有反馈事件">在结果详情中对具体证据提交反馈。</Empty> : <table><thead><tr><th>时间</th><th>来源 / 信号</th><th>对象</th><th>判定</th><th>归因版本</th><th>事件</th></tr></thead><tbody>{history.feedback.map((event) => <FeedbackRow key={event.event_id} event={event} />)}</tbody></table>}</div><footer className="reflect-card-foot">显式与隐式标签隔离；隐式信号不冒充人工确认。</footer></Panel></div>;
}

function HistoryView({ history, historyError }: { history: ReflectHistory | null; historyError: string | null }) {
  return <div className="reflect-module"><div className="reflect-module-title"><div><h2>历史版本与审计</h2><p>同一问题可追溯每次综合的证据集、模型、用量与失败原因。</p></div><Tag>最近 100 条 · 项目可见性过滤</Tag></div><Panel title="审计流水"><div className="reflect-table-wrap">{history === null ? <Empty title={historyError ? '真实审计不可读' : '正在读取真实审计'}>{historyError ?? '不展示虚构审计。'}</Empty> : history.reflect.length === 0 ? <Empty title="暂无反思审计">执行只读综合后，这里会显示真实结果。</Empty> : <table><thead><tr><th>北京时间</th><th>请求</th><th>项目</th><th>证据 / 冲突</th><th>模型调用</th><th>结果</th></tr></thead><tbody>{history.reflect.map((row) => <tr key={row.request_id}><td>{time(row.ts)}</td><td><code>{shortId(row.request_id)}</code></td><td>{row.project_id ?? '未记录'}</td><td>{readout(evidenceValue(row.detail.evidence))} / {readout(numericValue(row.detail.conflicts))}</td><td>{readout(numericValue(row.detail.llm_calls))}</td><td><Tag tone={row.detail.ok === true ? 'ok' : 'bad'}>{row.detail.ok === true ? '完成' : '失败'}</Tag></td></tr>)}</tbody></table>}</div><footer className="reflect-card-foot">审计保存证据对象、引用、用量事实与冲突数，不持久化完整回答。刷新页面后，完整结果仅保留在当前标签页内。</footer></Panel></div>;
}

function WorkView({ query, setQuery, project, setProject, budget, setBudget, maxTokens, setMaxTokens, includeEvidence, setIncludeEvidence, execute, busy, result, history, historyError, actionError, onFeedback, onReload }: {
  query: string; setQuery: (v: string) => void; project: string; setProject: (v: string) => void;
  budget: ReflectBudgetLevel; setBudget: (v: ReflectBudgetLevel) => void; maxTokens: number; setMaxTokens: (v: number) => void;
  includeEvidence: boolean; setIncludeEvidence: (v: boolean) => void; execute: () => void; busy: boolean;
  result: ReflectPayload | null; history: ReflectHistory | null; historyError: string | null; actionError: string | null;
  onFeedback: (ref: string, verdict: Verdict) => void; onReload: () => void;
}) {
  const stats = useMemo(() => {
    const rows = history?.reflect ?? [];
    const ok = rows.filter((r) => r.detail.ok === true);
    const tokenValues = ok.map((r) => {
      const usage = r.detail.usage;
      return usage && typeof usage === 'object' && 'tokens' in usage
        ? (usage as ReflectResult['usage']).tokens?.total?.value : undefined;
    });
    const costValues = ok.map((r) => {
      const usage = r.detail.usage;
      return usage && typeof usage === 'object' && 'cost' in usage
        ? (usage as ReflectResult['usage']).cost?.amount_cny?.value : undefined;
    });
    return {
      ok: ok.length,
      tokens: tokenValues.length > 0 && tokenValues.every((v): v is number => typeof v === 'number')
        ? tokenValues.reduce((s, v) => s + v, 0) : null,
      cost: costValues.length > 0 && costValues.every((v): v is number => typeof v === 'number')
        ? costValues.reduce((s, v) => s + v, 0) : null,
      feedback: history?.feedback.length ?? 0,
    };
  }, [history]);
  const recent = history?.reflect.slice(0, 5) ?? [];
  return <>
    <div className="kpis">
      <article className="kpi"><div className="k">成功反思 <span className="mini">实读</span></div><div className="v"><span>{history ? stats.ok : historyError ? '不可用' : '读取中'}</span><em>次</em></div><div className="d">{history ? `失败 ${history.reflect.length - stats.ok} · 最近 100 条` : historyError ? '真实审计读取失败' : '正在读取真实审计'}</div></article>
      <article className="kpi"><div className="k">反馈事件 <span className="mini">实读</span></div><div className="v"><span>{history ? stats.feedback : historyError ? '不可用' : '读取中'}</span><em>条</em></div><div className="d">显式与隐式分开记录</div></article>
      <article className="kpi"><div className="k">Token 用量 <span className="mini">模型上报</span></div><div className="v">{history ? (stats.tokens === null ? '不可用' : stats.tokens.toLocaleString('zh-CN')) : historyError ? '不可用' : '读取中'}</div><div className="d">缺失不补零</div></article>
      <article className="kpi"><div className="k">估算费用 <span className="mini">估算</span></div><div className="v">{history ? (stats.cost === null ? '不可用' : `¥${stats.cost.toFixed(2)}`) : historyError ? '不可用' : '读取中'}</div><div className="d">本地单价换算 · 非账单</div></article>
    </div>

    <div className="split">
      <div className="stack">
        <section className="card">
          <div className="card-hd"><h2>要反思什么</h2><span className="badge info">只读</span><div className="right mini">执行时才调用模型</div></div>
          <div className="card-bd">
            <label className="field" htmlFor="reflect-query">
              <span>希望记忆反思回答什么？</span>
              <textarea id="reflect-query" className="textarea" rows={5} maxLength={8000} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="例如：整理当前部署方案的决策、证据与尚未解决的分歧" />
            </label>
            <div className="grid-2 mt8">
              <label className="field">项目 ID<input className="input" value={project} onChange={(e) => setProject(e.target.value)} maxLength={128} placeholder="留空时按单项目解析" /></label>
              <label className="field">证据预算<select className="select" value={budget} onChange={(e) => { const next = e.target.value as ReflectBudgetLevel; setBudget(next); setMaxTokens(next === 'low' ? 512 : next === 'high' ? 2400 : 1200); }}><option value="low">低 · 最多 3 条证据</option><option value="medium">中 · 最多 6 条证据</option><option value="high">高 · 最多 10 条证据</option></select></label>
              <label className="field">输出上限<input className="input" type="number" min={256} max={budget === 'low' ? 512 : budget === 'high' ? 2400 : 1200} value={maxTokens} onChange={(e) => setMaxTokens(Number(e.target.value))} /></label>
              <label className="field">写策略<input className="input" value="只读，不写回" readOnly /></label>
            </div>
            <label className="row mt8" style={{ gap: 6, fontSize: 11.5 }}><input type="checkbox" checked={includeEvidence} onChange={(e) => setIncludeEvidence(e.target.checked)} />返回证据原文、版本与哈希</label>
            <div className="notice mt8"><span className="ni">i</span><span>执行时才调用真实模型并产生 Token 成本；缺少上报时显示「不可用」，不按字符数冒充用量。</span></div>
            {actionError && <div className="notice bad mt8" role="alert"><span className="ni">!</span><span>{actionError}</span></div>}
            <div className="row mt10">
              <button className="btn primary" type="button" onClick={execute} disabled={busy || !query.trim()}>{busy ? '正在综合…' : '开始只读反思'}</button>
              <button className="btn ghost" type="button" onClick={() => setQuery('')} disabled={busy || !query}>清空</button>
              <span className="mini" style={{ marginLeft: 'auto' }}>返回真实记忆证据，不生成演示结论</span>
            </div>
          </div>
        </section>
        {result && <ResultView result={result} history={history} historyError={historyError} onFeedback={onFeedback} busy={busy} />}
      </div>

      <aside className="rail">
        <section className="card">
          <div className="card-hd"><h2>本次范围</h2><span className="right mini">{busy ? '执行中' : '尚未调用'}</span></div>
          <div className="card-bd">
            <div className="mini-stats">
              <div className="ms"><span>证据上限</span><b>{budget === 'low' ? 3 : budget === 'high' ? 10 : 6}</b></div>
              <div className="ms"><span>输出上限</span><b>{maxTokens}</b></div>
              <div className="ms"><span>写策略</span><b>只读</b></div>
            </div>
            <dl className="kv mt8">
              <dt>项目</dt><dd>{project || '按单项目解析'}</dd>
              <dt>证据原文</dt><dd>{includeEvidence ? '返回' : '不返回'}</dd>
              <dt>L0 原文</dt><dd>不注入</dd>
              <dt>锁定记忆</dt><dd>只读</dd>
            </dl>
          </div>
          <div className="card-ft"><span>写策略由主进程强制</span></div>
        </section>

        <section className="card">
          <div className="card-hd"><h2>能力边界</h2></div>
          <div className="card-bd">
            <div className="rule-list">
              <div className="rr"><i>✓</i><div>真实召回与跨记忆综合</div></div>
              <div className="rr"><i>✓</i><div>严格引用与冲突校验</div></div>
              <div className="rr"><i>·</i><div>自动写回 <span className="badge warn">未开放</span></div></div>
              <div className="rr"><i>·</i><div>提案审批与执行 <span className="badge warn">未开放</span></div></div>
            </div>
          </div>
          <div className="card-ft"><span>写回、审批与执行保持只读边界</span></div>
        </section>

        <section className="card">
          <div className="card-hd"><h2>最近反思</h2><div className="right"><button type="button" className="btn xs ghost" onClick={onReload}>刷新</button></div></div>
          <div className="card-bd">
            {history === null ? <div className="note">{historyError ? '真实审计不可读' : '正在读取真实审计…'}</div>
              : recent.length === 0 ? <div className="note">暂无反思记录，从上方发起第一次只读综合。</div>
                : recent.map((row) => (
                  <div className="recent-row" key={row.request_id}>
                    <span className="dot" style={{ background: row.detail.ok === true ? 'var(--ok)' : 'var(--err)' }} />
                    <b>{row.detail.ok === true ? '综合完成' : '综合失败'}</b>
                    <span>{row.project_id ?? '未记录项目'} · {time(row.ts)} · 证据 {readout(evidenceValue(row.detail.evidence))} · 冲突 {readout(numericValue(row.detail.conflicts))}</span>
                  </div>
                ))}
          </div>
          <div className="card-ft"><span>只显示真实审计行</span></div>
        </section>
      </aside>
    </div>
  </>;
}

function FeedbackRow({ event }: { event: ReflectionFeedbackEvent }) {
  return <tr><td>{time(event.created_at)}</td><td><Tag tone="brand">{event.source === 'ui' ? '反思详情' : '反思'}</Tag><small>{event.signal}</small></td><td><code>{shortId(event.mem_id)}</code><small>{event.evidence_ref ?? '未指定证据'}</small></td><td><Tag tone={event.verdict === 'confirm' ? 'ok' : event.verdict === 'reject' ? 'bad' : 'warn'}>{event.verdict === 'confirm' ? '有用' : event.verdict === 'reject' ? '不适用' : '争议'}</Tag></td><td><code>v{event.target_version} · {shortId(event.target_content_hash)}</code></td><td><code>{shortId(event.event_id)}</code></td></tr>;
}

export function ReflectPage() {
  useHostTheme();
  const [tab, setTab] = useState<Tab>('work');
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

  useEffect(() => { void reload(); uiLog('ui', 'reflect:page-open', { tab: 'work' }); }, [reload]);

  async function execute() {
    if (!query.trim()) { setActionError('请输入需要综合的问题'); return; }
    setBusy(true); setActionError(null); setNotice(null);
    uiLog('ui', 'reflect:run', { budget, project: project.trim() || undefined });
    try {
      const next = await runReflect({ query: query.trim(), budget, max_tokens: maxTokens, include_based_on: includeEvidence, ...(project.trim() ? { project_id: project.trim() } : {}) });
      setResult(next); setTab('work');
      uiLog('ui', 'reflect:run-ok', { request_id: next.request_id, evidence: next.based_on.length });
      await reload();
    } catch (e) {
      const message = humanError((e as { message?: string })?.message ?? String(e));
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
  return <div className="p5-page reflect-page" data-testid="reflect-page">
    <div className="page">
    <div className="page-head" data-testid="reflect-head">
      <div>
        <h1>记忆反思</h1>
        <div className="page-sub">
          <span className={`live${visibleError ? ' bad' : ''}`} />
          <span>只读综合 · 不直接改写记忆</span>
          <span className="sep" />
          <span>今日 <b>{history ? history.reflect.filter((r) => new Date(r.ts).toDateString() === new Date().toDateString()).length : 0} 次</b></span>
          <span className="sep" />
          <span>反馈 {history ? history.feedback.length : 0} 条</span>
        </div>
      </div>
      <div className="ph-actions">
        <button type="button" className="btn ghost" disabled title="结果导出尚未开放">导出结果</button>
        <button className="btn primary" type="button" onClick={() => switchTab('work')}><Icon name="spark" size={13} />发起反思</button>
      </div>
    </div>
    <nav className="tabs" aria-label="反思子页面">{TABS.map(([id, label]) => <button key={id} type="button" className={`tab${tab === id ? ' active' : ''}`} aria-current={tab === id ? 'page' : undefined} onClick={() => switchTab(id)}>{label}{id === 'records' && history && history.reflect.length > 0 ? <span className="num">{history.reflect.length}</span> : null}</button>)}</nav>
    <main className="reflect-scroll">
      {tab !== 'status' && (actionError ? tab !== 'work' : !!historyError) && <div className="reflect-alert" role="alert">{visibleError}</div>}
      {notice && <div className="reflect-success" role="status">{notice}</div>}
      {tab === 'work' && <WorkView query={query} setQuery={setQuery} project={project} setProject={setProject} budget={budget} setBudget={setBudget} maxTokens={maxTokens} setMaxTokens={setMaxTokens} includeEvidence={includeEvidence} setIncludeEvidence={setIncludeEvidence} execute={() => void execute()} busy={busy} result={result} history={history} historyError={historyError} actionError={actionError} onFeedback={(ref, verdict) => void feedback(ref, verdict)} onReload={() => void reload()} />}
      {tab === 'records' && <div className="stack"><HistoryView history={history} historyError={historyError} /><FeedbackView history={history} historyError={historyError} /></div>}
      {tab === 'status' && <StatusView history={history} historyError={historyError} actionError={actionError} result={result} />}
    </main>
    </div>
  </div>;
}
