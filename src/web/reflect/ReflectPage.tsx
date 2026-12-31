import { useCallback, useEffect, useMemo, useState } from 'react';
import type { EchoFact } from '../../core/memagent/echoFacts.ts';
import type { ReflectionFeedbackEvent } from '../../core/memagent/reflectionFeedback.ts';
import type { ReflectRunRecord } from '../../core/memagent/reflectionStore.ts';
import type { ReflectBudgetLevel, ReflectResult } from '../../core/memagent/reflectTypes.ts';
import type { AuditRecord } from '../../core/memagent/types.ts';
import { Icon } from '../shell/Icons.tsx';
import { PageNav } from '../shared/PageNav.tsx';
import { DEFAULT_PAGE_SIZE, paginate } from '../shared/paginate.ts';
import { uiLog } from '../shared/actionLog.ts';
import { useHostTheme } from '../shared/hostTheme.ts';
import { clientName, clientTitle } from '../shared/clientName.ts';
import { useSessionContext } from '../shared/session.ts';
import {
  approveReflect, executeReflectWriteback, loadReflectHistory, loadReflectProposals, persistReflectDraft, runReflect,
  searchReflections, sendReflectFeedback,
  loadReflectDirective, saveReflectDirective, loadReflectSlo,
  type ReflectApprovalItem, type ReflectDirectiveHistoryItem, type ReflectHistory, type ReflectPayload,
  type ReflectSearchPayload, type ReflectSloPayload,
} from './reflectApi.ts';
import { formatSloValue as sloValue, type ReflectSloStatus } from '../../core/memagent/reflectionSlo.ts';

const TABS = [
  ['work', '反思'], ['records', '记录'], ['status', '状态'], ['directives', '项目指令'],
] as const;
type Tab = typeof TABS[number][0];
type Verdict = 'confirm' | 'reject' | 'disputed' | 'withdraw';
const VERDICT_LABEL: Record<string, string> = { confirm: '有用', reject: '不适用', disputed: '争议', withdraw: '已撤销' };
type RecordScope = 'runs' | 'feedback' | 'library';
/** 2026-12-31（4B）：默认「审批后写回」档（出候选 → 签发审批 → 执行写回）；自动落库免审批与只读仍可选 */
type WritePolicyUi = 'read_only' | 'suggest_observation' | 'persist_observation';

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

function shortTime(value: number): string {
  return new Date(value).toLocaleTimeString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit' });
}

function humanError(value: unknown): string {
  const text = String(value ?? '');
  return text
    .replace(/LLM_UNAVAILABLE/g, '模型不可用')
    .replace(/REFLECT_FAILED/g, '反思失败')
    .replace(/NO_EVIDENCE/g, '没有可用证据')
    .replace(/BUDGET_EXCEEDED/g, '超出预算')
    .replace(/CITATION_INVALID/g, '引用校验未通过')
    .replace(/TIMEOUT/g, '模型调用超时')
    .replace(/WRITE_NOT_SUPPORTED/g, '不支持写回')
    .replace(/stub/g, '模板')
    .replace(/read_only/g, '只读')
    // 2026-12-13：上游超时原因里带毫秒（如 60000ms），译成人话「60 秒」，不删原始数值。
    .replace(/(\d{4,})ms/g, (_m, n: string) => `${Math.round(Number(n) / 1000)} 秒`);
}

function shortId(value: string): string {
  return value.length > 18 ? `${value.slice(0, 8)}…${value.slice(-4)}` : value;
}

function auditCode(detail: Record<string, unknown>): string {
  const code = detail.code ?? detail.error_code;
  return typeof code === 'string' ? code : '';
}

function auditError(detail: Record<string, unknown>): string {
  return typeof detail.error === 'string' ? detail.error : '';
}

function auditQuery(detail: Record<string, unknown>): string {
  return typeof detail.query === 'string' ? detail.query.trim() : '';
}

const SLO_STATUS_LABEL: Record<ReflectSloStatus, string> = {
  ok: '达标', warn: '观察', alert: '告警', insufficient_data: '样本不足', unavailable: '不可用',
};

function sloTone(status: ReflectSloStatus): 'ok' | 'warn' | 'bad' | undefined {
  if (status === 'ok') return 'ok';
  if (status === 'warn') return 'warn';
  if (status === 'alert') return 'bad';
  return undefined;
}

function confidenceOf(item: ReflectResult['conclusions'][number]): string {
  if (item.support.contradiction_count > 0) return '待人工确认';
  if (item.support.kind === 'multi_source') return '置信高';
  if (item.support.kind === 'single_source') return '置信中';
  return '推导';
}

function sourceLabel(source: ReflectionFeedbackEvent['source']): string {
  if (source === 'recall_card') return '检索回显';
  if (source === 'reflect_card' || source === 'ui') return '反思详情';
  if (source === 'cli') return '命令行';
  if (source === 'stop_hook') return '停止钩子';
  return source;
}

function Tag({ children, tone }: { children: React.ReactNode; tone?: 'ok' | 'warn' | 'bad' | 'brand' }) {
  return <span className={`reflect-tag${tone ? ` ${tone}` : ''}`}>{children}</span>;
}

function Empty({ title, children }: { title: string; children: React.ReactNode }) {
  return <div className="reflect-empty"><strong>{title}</strong><span>{children}</span></div>;
}

function Panel({ title, count, action, children, footer }: {
  title: string;
  count?: React.ReactNode;
  action?: React.ReactNode;
  children: React.ReactNode;
  footer?: React.ReactNode;
}) {
  return <section className="reflect-card">
    <header className="reflect-card-head"><span>{title}</span>{count !== undefined && <span className="reflect-count">{count}</span>}{action && <span className="reflect-card-action">{action}</span>}</header>
    {children}
    {footer && <footer className="reflect-card-foot">{footer}</footer>}
  </section>;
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

function StatusView({ history, historyError, actionError, result, role, slo, sloError }: {
  history: ReflectHistory | null;
  historyError: string | null;
  actionError: string | null;
  result: ReflectPayload | null;
  role: 'admin' | 'member' | null;
  slo: ReflectSloPayload | null;
  sloError: string | null;
}) {
  const latest = history?.reflect[0];
  const failed = history?.reflect.find((row) => row.detail.ok !== true) ?? null;
  const latestFailed = Boolean(latest && latest.detail.ok !== true);
  const failCode = failed ? humanError(auditCode(failed.detail)) : '';
  const failText = failed ? humanError(auditError(failed.detail)) : '';
  // 2026-12-13：耗时长是「模型慢」还是「程序卡」的第一手判据，有就显示，没有就不写。
  const failLatency = failed && typeof failed.detail.latency_ms === 'number'
    ? `${(Math.round(failed.detail.latency_ms / 100) / 10).toFixed(1)} 秒`
    : '';
  const signedIn = role !== null;
  const isAdmin = role === 'admin';
  // S2-4：角色可见范围——只陈述服务端真实判定口径（越权一律服务端拒绝，页面禁用只是提示）。
  const proposalCell = !signedIn ? <Tag tone="warn">需登录</Tag> : <Tag tone="ok">{isAdmin ? '全部提案' : '本人签发'}</Tag>;
  return <div className="reflect-module" data-testid="reflect-status-view">
    <div className="reflect-module-title"><div><h2>状态、口径与权限</h2><p>把“没数据”“未配置”“未开放”和“失败”明确分开，避免界面制造确定感。</p></div></div>
    <div className="reflect-grid-equal">
      <Panel title="数据质量口径">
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
          <tr><td>查看提案</td><td>{proposalCell}</td><td><Tag tone="ok">全部提案</Tag></td></tr>
          <tr><td>审批 / 执行</td><td>{!signedIn ? <Tag tone="warn">需登录</Tag> : <Tag tone="warn">私有项目 owner</Tag>}</td><td><Tag tone="ok">可用</Tag></td></tr>
          <tr><td>派生记录过期 / 到期巡检</td><td><Tag tone="ok">自动</Tag></td><td><Tag tone="ok">自动</Tag></td></tr>
        </tbody></table></div>
        <div className="note mt10" data-testid="reflect-role-note">
          共享项目审批需管理员；私有项目（本人私有池）需 owner。越权请求由主进程拒绝并落审计，页面禁用只是提示。
          {signedIn ? ` 当前身份：${isAdmin ? '管理员' : '成员'}` : ' 当前未登录，审批与提案均不可用。'}
        </div>
      </Panel>
      <Panel title="运行状态">
        <div className="reflect-card-body">
          {historyError && <Notice tone="warn" role="alert"><strong>真实账本不可读</strong><br />{historyError}</Notice>}
          {actionError && <Notice tone="warn" role="alert"><strong>本次反思失败</strong><br />{actionError}</Notice>}
          {!historyError && failed && <Notice tone="warn"><strong>{failCode || '反思失败'}</strong><br />{failText || '上游只回了失败码，没给原因'}{failLatency ? ` · 耗时 ${failLatency}` : ''} · {time(failed.ts)}</Notice>}
          <dl className="reflect-kv">
            <dt>记忆库</dt><dd><Tag tone={history ? 'ok' : historyError ? 'bad' : undefined}>{history ? '可读' : historyError ? '不可读' : '读取中'}</Tag></dd>
            <dt>模型调用</dt><dd><Tag tone={result ? 'ok' : latestFailed ? 'bad' : undefined}>{result ? '已返回' : latest ? (latest.detail.ok === true ? '最近成功' : '最近失败') : historyError ? '不可用' : history ? '无记录' : '读取中'}</Tag></dd>
            <dt>最近失败</dt><dd>{history ? (failed ? `${time(failed.ts)} · ${failCode || '已记录'}${failLatency ? `（耗时 ${failLatency}）` : ''}` : '无记录') : historyError ? '不可用' : '读取中'}</dd>
            <dt>写策略</dt><dd>默认审批后写回（出候选 → 签发审批 → 执行写回；可选自动落库 / 只读）</dd>
            <dt>审计</dt><dd>{history ? `最近 ${history.reflect.length} 条` : historyError ? '不可用' : '读取中'}</dd>
          </dl>
          <div className="note mt10">失败与空结果分开呈现，不用模板答案冒充综合；最近失败取可见审计中最新的一条失败记录。</div>
        </div>
      </Panel>
      <Panel title="相关页面" footer="避免在本页重复其它页面的完整功能">
        <div className="reflect-card-body reflect-rows reflect-link-list">
          <a className="reflect-link-row" href="../growth.html"><i>↗</i><span><b>净化生长</b> · 去处理去重、演化与提案</span></a>
          <a className="reflect-link-row" href="../lifecycle.html"><i>↗</i><span><b>生命周期</b> · 去查看记忆状态与遗忘</span></a>
          <a className="reflect-link-row" href="../dispute.html"><i>↗</i><span><b>冲突裁决</b> · 去处理未解决的分歧</span></a>
        </div>
      </Panel>
      <Panel title="SLO 观察（7 天窗口）" footer="指标全部真读；样本不足标「样本不足」、未接入标「不可用」，不补 0">
        <div className="reflect-card-body">
          {sloError ? <Notice tone="warn" role="alert"><strong>SLO 不可读</strong><br />{sloError}</Notice>
            : !slo ? <div className="note">正在读取真实审计…</div>
              : <>
                <div className="note" data-testid="reflect-slo-head">
                  判定 {slo.verdict === 'pass' ? '达标' : slo.verdict === 'alert' ? '告警' : '观察中'}
                  {' · '}窗口 {slo.window.days} 天
                  {' · '}尝试 {slo.sample.attempts} / 成功 {slo.sample.successes}
                  {' · '}观察 {slo.observation.days_observed}/{slo.observation.required_days} 天
                </div>
                <div className="reflect-table-wrap"><table data-testid="reflect-slo-table">
                  <thead><tr><th>指标</th><th>实测</th><th>目标</th><th>结论</th></tr></thead>
                  <tbody>{slo.indicators.map((item) => (
                    <tr key={item.key} title={item.basis}>
                      <td>{item.label}</td>
                      <td>{sloValue(item)}</td>
                      <td>{item.target}</td>
                      <td><Tag tone={sloTone(item.status)}>{SLO_STATUS_LABEL[item.status]}</Tag></td>
                    </tr>
                  ))}</tbody>
                </table></div>
                <div className="note mt10" data-testid="reflect-slo-alerts">
                  {slo.alerts.length ? slo.alerts.join('；') : '本窗口未触发告警线；观察窗口不足 7 天前不宣称 SLO 通过。'}
                </div>
              </>}
        </div>
      </Panel>
    </div>
    <Notice><strong>页面交互总原则：</strong>执行前可预览、执行中可取消、执行后可审计；任何写操作都必须显示目标版本、影响面与失败回滚策略。</Notice>
  </div>;
}

function ResultView({ result, history, historyError, onFeedback, busy, role, canApprove, onApproveAndWrite }: {
  result: ReflectPayload | null;
  history: ReflectHistory | null;
  historyError: string | null;
  onFeedback: (ref: string, verdict: Verdict, supersedesEventId?: string) => void;
  busy: boolean;
  role: 'admin' | 'member' | null;
  canApprove: boolean;
  onApproveAndWrite: () => void;
}) {
  const [showAll, setShowAll] = useState(false);
  const requestId = result?.request_id;
  useEffect(() => { setShowAll(false); }, [requestId]);
  if (!result) return null;
  const recordedAt = history?.reflect.find((row) => row.request_id === result.request_id)?.ts;
  const total = result.based_on.length;
  const shown = showAll ? result.based_on : result.based_on.slice(0, 2);
  const wb = result.writeback;
  const policyLabel = wb.status === 'persisted' ? '已写回' : wb.status === 'suggested' ? '建议未写入' : '只读';
  return <div className="reflect-module" data-testid="reflect-result">
    <div className="reflect-module-title"><div><h2>综合结果</h2><p><code>{shortId(result.request_id)}</code> · {recordedAt === undefined ? (historyError ? '审计时间不可用' : '等待审计回读') : time(recordedAt)} · {result.project_id} · {policyLabel}</p></div><Tag tone="brand">推导</Tag></div>
    {result.conflicts.length > 0 && <Notice tone="warn"><strong>存在 {result.conflicts.length} 个未解决冲突。</strong>结果保留双方证据，不替你裁决。<a className="reflect-inline-link" href="../dispute.html">去裁决</a></Notice>}
    <article className="reflect-answer">
      <div className="reflect-tagline"><Tag tone="brand">综合结论</Tag><span className="reflect-muted">基于 {total} 条证据</span></div>
      <h3>反思综合回答</h3>
      <p>{result.answer}</p>
      <div className="reflect-meta"><span>审计 {shortId(result.audit_id)}</span><span>{total} 条证据</span><span>{result.conflicts.length} 个冲突</span><span>{policyLabel}{wb.status === 'persisted' && wb.replayed ? '（重放）' : ''}</span></div>
    </article>
    <Panel title={`结论与分歧 · ${result.conclusions.length} 条`}>
      <div className="reflect-card-body">
        {result.conclusions.map((item, i) => (
          <div className="reflect-conclusion" key={`${item.text}-${i}`}>
            <span className="reflect-conclusion-no">{i + 1}</span>
            <div>
              <b>{item.text}</b>
              <p>{item.support.evidence_count} 条证据 · {item.support.contradiction_count} 条矛盾 · <span title="按证据覆盖推导，不是模型自评">{confidenceOf(item)}</span></p>
              {item.evidence_refs.length > 0 && <code>{item.evidence_refs.join('、')}</code>}
            </div>
          </div>
        ))}
        <h4>不确定性</h4>{result.uncertainties.length ? <ul>{result.uncertainties.map((x) => <li key={x}>{x}</li>)}</ul> : <p className="reflect-muted">模型未报告额外不确定性。</p>}
        <h4>冲突说明</h4>{result.conflicts.length ? result.conflicts.map((x, i) => <div className="reflect-conflict" key={`${x.topic}-${i}`}><b>{x.topic}</b><p>{x.positions.map((p) => p.text).join(' / ')}</p></div>) : <p className="reflect-muted">模型未报告冲突；这不等于证明所有记忆一致。</p>}
      </div>
    </Panel>
    <Panel
      title="证据"
      count={total === 0 ? '未返回' : `${shown.length}/${total} 条`}
      action={total > 2 ? <button type="button" className="btn xs ghost" onClick={() => setShowAll((v) => !v)}>{showAll ? '收起' : `全部 ${total} 条`}</button> : undefined}
      footer="证据版本与哈希在反思审计中固化；版本变化后旧反馈标记为已过期。"
    >
      {total === 0 ? <div className="reflect-card-body"><Empty title="本次未返回证据原文">提交时关闭了「返回证据原文」，或证据不在前端返回范围内。</Empty></div>
        : <div className="reflect-card-body reflect-evidence-list">
          {shown.map((item, index) => {
            // S3-1：该证据当前的有效反馈（投影后 active 的那条；withdraw 占位表示已撤销）
            const active = (history?.feedback ?? []).find((e) => e.reflection_id === result.request_id
              && e.mem_id === item.mem_id && (e.evidence_ref ?? null) === (item.ref || null));
            const withdrawn = active?.verdict === 'withdraw';
            const currentVerdict = active && !withdrawn ? active.verdict : null;
            const otherVerdicts: Verdict[] = (['confirm', 'reject', 'disputed'] as Verdict[])
              .filter((v) => v !== currentVerdict);
            return <details key={item.ref} open={index === 0} className="reflect-evidence">
            <summary><span className="reflect-cite">[{index + 1}]</span><Tag tone="ok">实读</Tag><Tag>v{item.version}</Tag><b>{item.mem_id}</b>{currentVerdict && <Tag tone={currentVerdict === 'confirm' ? 'ok' : currentVerdict === 'reject' ? 'bad' : 'warn'} data-testid={`reflect-feedback-active-${item.ref}`}>已反馈：{VERDICT_LABEL[currentVerdict]}</Tag>}{withdrawn && <Tag tone="brand" data-testid={`reflect-feedback-withdrawn-${item.ref}`}>已撤销</Tag>}</summary>
            <p>{item.excerpt}</p>
            <dl className="reflect-kv"><dt>内容哈希</dt><dd><code>{item.content_hash}</code></dd><dt>召回请求</dt><dd><code>{shortId(item.recall_request_id)}</code></dd><dt>相关度</dt><dd>{item.score}</dd></dl>
            <div className="reflect-actions">
              {otherVerdicts.map((v) => <button key={v} type="button" disabled={busy}
                data-testid={`reflect-feedback-${v}-${item.ref}`}
                onClick={() => onFeedback(item.ref, v, active?.event_id)}>{VERDICT_LABEL[v]}</button>)}
              {currentVerdict && <button type="button" disabled={busy} data-testid={`reflect-feedback-withdraw-${item.ref}`}
                onClick={() => onFeedback(item.ref, 'withdraw', active!.event_id)}>撤销反馈</button>}
            </div>
            {currentVerdict && <p className="reflect-muted">改判或撤销都会新增一条判定并保留原记录，历史在审计里可查（「记录」页可回看）。</p>}
          </details>;
          })}
        </div>}
    </Panel>
    <Panel title="事实质量与审计" footer="写回凭证 15 分钟有效、单次消费；越权签发由主进程拒绝并落审计。">
      <div className="reflect-card-body"><dl className="reflect-kv"><dt>Token 总量</dt><dd><Fact fact={result.usage.tokens.total} suffix=" tokens" /></dd><dt>估算费用</dt><dd><Fact fact={result.usage.cost.amount_cny} suffix=" 元" /></dd><dt>模型调用</dt><dd>{result.usage.llm_calls} 次</dd><dt>证据使用</dt><dd>{result.usage.evidence_used} 条</dd><dt>写入策略</dt><dd><code>{policyLabel}</code></dd></dl></div>
    </Panel>
    {wb.status === 'suggested' && <Panel title={`写回提案 · ${wb.proposal_ids.length} 条`} footer="建议档零写入；只有签发审批并执行后才落派生记录。">
      <div className="reflect-card-body" data-testid="reflect-writeback-suggested">
        <p className="note">已生成写回候选（<code>{wb.proposal_ids.map((id) => shortId(id)).join('、') || '未记录'}</code>），尚未写入任何派生记录。</p>
        <div className="reflect-actions">
          <button type="button" className="btn sm primary" data-testid="reflect-approve" disabled={busy || !canApprove} onClick={onApproveAndWrite}>
            {canApprove ? (busy ? '正在签发…' : '签发审批并执行写回') : '需管理员 / 私有项目 owner'}
          </button>
          <span className="mini">{role === 'admin' ? '管理员可签发' : role === 'member' ? '共享项目需管理员；私有项目需 owner' : '未登录不可签发'}</span>
        </div>
      </div>
    </Panel>}
    {wb.status === 'persisted' && <Panel title="已写回派生记录" footer="派生记录进入检索前会复核证据指纹；源记忆变化后会自动标记为已过期。">
      <div className="reflect-card-body" data-testid="reflect-writeback-persisted">
        <dl className="reflect-kv">
          <dt>派生记录</dt><dd>{wb.reflection_ids.length ? <code>{wb.reflection_ids.map((id) => shortId(id)).join('、')}</code> : (wb.replayed ? '同键重放，零新增' : '未记录')}</dd>
          <dt>审批凭证</dt><dd><code>{wb.approval_id ? shortId(wb.approval_id) : '未记录'}</code></dd>
        </dl>
      </div>
    </Panel>}
  </div>;
}

function FeedbackRow({ event }: { event: ReflectionFeedbackEvent }) {
  const tone = event.verdict === 'confirm' ? 'ok' : event.verdict === 'reject' ? 'bad' : event.verdict === 'withdraw' ? 'brand' : 'warn';
  return <tr><td>{time(event.created_at)}</td><td><Tag tone="brand">{sourceLabel(event.source)}</Tag><small>{event.signal === 'explicit' ? '显式' : '隐式'}</small></td><td><code>{shortId(event.mem_id)}</code><small>{event.evidence_ref ?? '未指定证据'}</small></td><td><Tag tone={tone}>{VERDICT_LABEL[event.verdict] ?? event.verdict}</Tag>{event.supersedes_event_id && <small>替代 {shortId(event.supersedes_event_id)}</small>}</td><td><code>v{event.target_version} · {shortId(event.target_content_hash)}</code></td><td><code>{shortId(event.event_id)}</code></td></tr>;
}

function DetailModal({ row, result, onClose }: { row: AuditRecord; result: ReflectPayload | null; onClose: () => void }) {
  const d = row.detail;
  const answer = result?.request_id === row.request_id ? result.answer : null;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  return <div className="reflect-modal" role="dialog" aria-modal="true" aria-label="反思审计详情" data-testid="reflect-detail" onClick={onClose}>
    <div className="reflect-modal-card" onClick={(e) => e.stopPropagation()}>
      <header><h3>反思审计详情</h3><button type="button" className="btn xs ghost" aria-label="关闭" onClick={onClose}>关闭</button></header>
      <dl className="reflect-kv">
        <dt>请求</dt><dd><code>{row.request_id}</code></dd>
        <dt>时间</dt><dd>{time(row.ts)}</dd>
        <dt>项目</dt><dd>{row.project_id ?? '未记录'}</dd>
        <dt>结果</dt><dd><Tag tone={d.ok === true ? 'ok' : 'bad'}>{d.ok === true ? '完成' : '失败'}</Tag></dd>
        <dt>问题</dt><dd>{auditQuery(d) || '未记录'}</dd>
        <dt>证据 / 冲突</dt><dd>{readout(evidenceValue(d.evidence))} / {readout(numericValue(d.conflicts))}</dd>
        <dt>模型调用</dt><dd>{readout(numericValue(d.llm_calls))}</dd>
        <dt>耗时</dt><dd>{numericValue(d.latency_ms) === null ? '未记录' : `${numericValue(d.latency_ms)} ms`}</dd>
        {(auditCode(d) || auditError(d)) && <><dt>失败原因</dt><dd>{humanError(auditCode(d) || auditError(d))}</dd></>}
      </dl>
      {answer ? <div className="reflect-modal-answer"><h4>本次会话的完整回答</h4><p>{answer}</p></div>
        : <div className="note mt10">审计不持久化完整回答；刷新后只能回看证据、用量与失败原因。</div>}
    </div>
  </div>;
}

function RunsView({ history, historyError, result, role, project }: {
  history: ReflectHistory | null; historyError: string | null; result: ReflectPayload | null;
  role: 'admin' | 'member' | null; project: string;
}) {
  const [detailRow, setDetailRow] = useState<AuditRecord | null>(null);
  const [detailRun, setDetailRun] = useState<ReflectRunRecord | null>(null);
  // 2026-12-31：运行记录分页（默认每页 10 条），与日志/审计/记忆库共用 shared/paginate + PageNav
  const [pager, setPager] = useState({ page: 1, pageSize: DEFAULT_PAGE_SIZE });
  const runs = history?.runs ?? null;
  const paged = useMemo(() => paginate(runs ?? [], pager), [runs, pager]);
  // S1-5：运行记录是回放的真源（完整回答、结论、证据、用量）。后端没这个端口时如实降级到审计流水。
  if (history === null) {
    return <Panel title="运行记录" footer="不展示虚构记录。">
      <Empty title={historyError ? '运行记录不可读' : '正在读取本机运行记录'}>{historyError ?? '只读本机账本。'}</Empty>
    </Panel>;
  }
  if (runs === null) {
    return <Panel title="审计流水" footer="本机后端不支持运行记录，审计保存证据对象、引用、用量事实与冲突数，不持久化完整回答。">
      <div className="note mb10" data-testid="reflect-runs-unsupported">本机内核没有运行记录端口，只能回看审计流水（不含完整回答）。</div>
      <AuditRunsTable rows={history.reflect} onDetail={setDetailRow} />
      {detailRow && <DetailModal row={detailRow} result={result} onClose={() => setDetailRow(null)} />}
    </Panel>;
  }
  // F3（2026-12-08）：运行记录端口存在但还没写入（回放记录 2026-12-07 才上线），
  // 而审计里确有历史运行 → 用审计兜底并写明「不回填」，不让页面看起来像什么都没跑过。
  if (runs.length === 0 && history.reflect.length > 0) {
    return <Panel title="审计流水" footer="审计保存证据对象、引用、用量事实与失败码，不持久化完整回答；更早的运行不会回填成运行记录。">
      <div className="note mb10" data-testid="reflect-runs-audit-fallback">
        本机还没有可回放的运行记录（该能力 2026-12-07 上线）；下面 {history.reflect.length} 条来自审计，只保留证据、用量与失败原因，<b>不会回填</b>成完整回答。
      </div>
      <AuditRunsTable rows={history.reflect} onDetail={setDetailRow} />
      {detailRow && <DetailModal row={detailRow} result={result} onClose={() => setDetailRow(null)} />}
    </Panel>;
  }
  return <Panel title="运行记录" footer="成功反思在本机留一条可回放记录：完整回答、结论、证据与用量；重启后仍可回看。">
    {runs.length === 0
      ? <Empty title="本机还没有运行记录">可能「运行记录」开关未打开，或还没有成功跑过一次反思。</Empty>
      : <>
        <div className="reflect-table-wrap">
        <table data-testid="reflect-runs-table"><thead><tr><th>时间</th><th>问题</th><th>项目</th><th>证据 / 冲突</th><th>模型</th><th>落盘</th><th>结果</th><th>详情</th></tr></thead><tbody>
          {paged.items.map((run) => {
            const conflicts = run.conflicts.length;
            return <tr key={run.request_id}>
              <td>{time(run.created_at)}</td>
              <td className="reflect-query-cell" title={run.query}>{run.query || '未记录'}</td>
              <td>{run.project_id}</td>
              <td>{run.based_on.length} / {conflicts}</td>
              <td>{run.model?.model || '未记录'}</td>
              <td>{run.expires_at ? `保留至 ${time(run.expires_at)}` : '不设过期'}</td>
              <td><Tag tone={run.status === 'ok' ? (conflicts > 0 ? 'warn' : 'ok') : 'bad'}>
                {run.status === 'ok' ? (conflicts > 0 ? '有冲突' : '完成') : run.status === 'partial' ? '部分完成' : '失败'}
              </Tag></td>
              <td><button type="button" className="btn xs ghost" data-testid={`reflect-run-${run.request_id}`} onClick={() => setDetailRun(run)}>查看</button></td>
            </tr>;
          })}
        </tbody></table>
        </div>
        <div className="p0-tblft" data-testid="reflect-runs-foot">
          <span>显示 <b>{paged.total ? (paged.page - 1) * paged.pageSize + 1 : 0}–{Math.min(paged.page * paged.pageSize, paged.total)}</b> / 共 <b>{paged.total}</b> 条</span>
          <PageNav
            paged={paged}
            onPage={(page) => setPager((p) => ({ ...p, page }))}
            onPageSize={(pageSize) => setPager({ page: 1, pageSize })}
            note={`默认每页 ${DEFAULT_PAGE_SIZE} 条`}
          />
        </div>
      </>}
    {detailRun && <RunDetailModal run={detailRun} role={role} project={project} onClose={() => setDetailRun(null)} />}
  </Panel>;
}

/** 运行记录详情：只列本机真存下来的字段，缺值写「未记录」，不补 0、不猜。 */
function RunDetailModal({ run, role, project, onClose }: {
  run: ReflectRunRecord; role: 'admin' | 'member' | null; project: string; onClose: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  // OPT-4：存为反思草稿（只写派生表；门槛/幂等/审计全在服务端，页面只如实展示结果）
  const [kind, setKind] = useState<'insight' | 'decision' | 'pitfall' | 'note'>('insight');
  const [persisting, setPersisting] = useState(false);
  const [draftOk, setDraftOk] = useState<string | null>(null);
  const [draftErr, setDraftErr] = useState<string | null>(null);
  const disabledReason = role !== 'admin' ? '仅管理员可落稿（当前未登录或为成员）'
    : run.status !== 'ok' ? '只允许从成功的运行落稿' : null;
  async function persist() {
    setPersisting(true); setDraftErr(null); setDraftOk(null);
    uiLog('ui', 'reflect:draft-persist', { run_id: run.request_id, kind });
    try {
      const r = await persistReflectDraft({
        run_id: run.request_id, kind,
        ...(project.trim() ? { project_id: project.trim() } : {}),
      });
      setDraftOk(`${r.created ? '已新建草稿' : '已复用同内容草稿'}：${r.reflection_id} · v${r.version} · ${r.evidence_count} 条证据（${r.evidence_strength === 'multi' ? '多源' : '单源'}）`);
      uiLog('ui', 'reflect:draft-persist-ok', { reflection_id: r.reflection_id, created: r.created, evidence: r.evidence_count });
    } catch (e) {
      const message = humanError((e as { message?: string })?.message ?? String(e));
      setDraftErr(message); uiLog('ui', 'reflect:draft-persist-error', { error: message }, { level: 'error' });
    } finally { setPersisting(false); }
  }
  const usage = run.usage;
  return <div className="reflect-modal" role="dialog" aria-modal="true" aria-label="运行记录详情" data-testid="reflect-run-detail" onClick={onClose}>
    <div className="reflect-modal-card" onClick={(e) => e.stopPropagation()}>
      <header><h3>运行记录详情</h3><button type="button" className="btn xs ghost" aria-label="关闭" onClick={onClose}>关闭</button></header>
      <dl className="reflect-kv">
        <dt>请求</dt><dd><code>{run.request_id}</code></dd>
        <dt>时间</dt><dd>{time(run.created_at)}</dd>
        <dt>项目</dt><dd>{run.project_id}</dd>
        <dt>结果</dt><dd><Tag tone={run.status === 'ok' ? 'ok' : 'bad'}>{run.status === 'ok' ? '完成' : run.status === 'partial' ? '部分完成' : '失败'}</Tag>{run.error_code ? ` · ${humanError(run.error_code)}` : ''}</dd>
        <dt>问题</dt><dd>{run.query || '未记录'}</dd>
        <dt>结论 / 冲突</dt><dd>{run.conclusions.length} / {run.conflicts.length}</dd>
        <dt>证据</dt><dd>{run.based_on.length === 0 ? '未记录' : run.based_on.map((e) => `${e.ref}·${e.mem_id}·v${e.version}`).join('，')}</dd>
        <dt>Token</dt><dd>{typeof usage?.tokens?.total?.value === 'number' ? `${usage.tokens.total.value.toLocaleString('zh-CN')}（${usage.tokens.total.quality === 'provider_reported' ? '模型上报' : '估算'}）` : '未记录'}</dd>
        <dt>口径</dt><dd>{run.prompt_version} · {run.policy_version}</dd>
      </dl>
      <div className="reflect-modal-answer"><h4>完整回答</h4><p>{run.answer}</p></div>
      {run.conclusions.length > 0 && <>
        <h4 className="mt10">结论</h4>
        <ul className="note mt10">
          {run.conclusions.map((c, i) => <li key={i}>{c.text}<span className="mini"> 引用 {c.evidence_refs.join('、')}</span></li>)}
        </ul>
      </>}
      {run.uncertainties.length > 0 && <div className="note mt10">不确定：{run.uncertainties.join('；')}</div>}
      {run.derived_used && run.derived_used.length > 0 && (
        <div className="note mt10" data-testid="reflect-run-derived">本次注入观点层：{run.derived_used.map((d) => `${d.ref}·${d.reflection_id}·v${d.version}`).join('，')}</div>
      )}
      <div className="mt10" data-testid="reflect-draft-actions">
        <h4>存为反思草稿</h4>
        <div className="row mt10" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <select className="input" value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}
            aria-label="草稿类型" data-testid="reflect-draft-kind" disabled={disabledReason !== null}>
            <option value="insight">观点 / 洞察</option>
            <option value="decision">决策</option>
            <option value="pitfall">踩坑</option>
            <option value="note">备注</option>
          </select>
          <button type="button" className="btn primary sm" disabled={disabledReason !== null || persisting}
            title={disabledReason ?? '把本次结论写入反思草稿（不动记忆正文）'}
            onClick={() => void persist()} data-testid="reflect-draft-persist">
            {persisting ? '写入中' : '存为草稿'}
          </button>
          <span className="mini" data-testid="reflect-draft-hint">
            {disabledReason ?? '证据门槛：观点 / 决策需 ≥1 条有效引用，踩坑需 ≥2 条；写策略为只读时服务端会拒绝。'}
          </span>
        </div>
        {draftOk && <div className="note mt10" data-testid="reflect-draft-ok">{draftOk}</div>}
        {draftErr && <Notice tone="warn" role="alert">{draftErr}</Notice>}
      </div>
    </div>
  </div>;
}

function AuditRunsTable({ rows, onDetail }: {
  rows: AuditRecord[]; onDetail: (row: AuditRecord) => void;
}) {
  return <div className="reflect-table-wrap">
    {rows.length === 0 ? <Empty title="暂无反思审计">执行只读综合后，这里会显示真实结果。</Empty>
      : <table><thead><tr><th>时间</th><th>问题</th><th>项目</th><th>证据 / 冲突</th><th>模型</th><th>客户端</th><th>结果</th><th>详情</th></tr></thead><tbody>
        {rows.map((row) => {
          const conflicts = numericValue(row.detail.conflicts);
          return <tr key={row.request_id}>
            <td>{time(row.ts)}</td>
            <td className="reflect-query-cell" title={auditQuery(row.detail) || '审计未记录问题'}>{auditQuery(row.detail) || '未记录'}</td>
            <td>{row.project_id ?? '未记录'}</td>
            <td>{readout(evidenceValue(row.detail.evidence))} / {readout(conflicts)}</td>
            <td>{readout(numericValue(row.detail.llm_calls))}</td>
            <td className={row.detail.client ? 'reflect-client-cell trunc' : 'reflect-client-cell trunc is-empty'} title={clientTitle(typeof row.detail.client === 'string' ? row.detail.client : null)} data-testid={`reflect-client-${row.request_id}`}>{clientName(typeof row.detail.client === 'string' ? row.detail.client : null)}</td>
            <td><Tag tone={row.detail.ok === true ? (conflicts !== null && conflicts > 0 ? 'warn' : 'ok') : 'bad'}>{row.detail.ok === true ? (conflicts !== null && conflicts > 0 ? '有冲突' : '完成') : '失败'}</Tag></td>
            <td><button type="button" className="btn xs ghost" onClick={() => onDetail(row)}>查看</button></td>
          </tr>;
        })}
      </tbody></table>}
  </div>;
}

function FeedbackView({ history, historyError }: { history: ReflectHistory | null; historyError: string | null }) {
  return <Panel title="事件流水" footer="显式与隐式标签隔离；隐式信号不冒充人工确认。">
    <div className="reflect-table-wrap">{history === null ? <Empty title={historyError ? '反馈审计不可读' : '正在读取反馈审计'}>{historyError ?? '不展示虚构事件。'}</Empty> : history.feedback.length === 0 ? <Empty title="当前可见反思审计中还没有反馈事件">在结果详情中对具体证据提交反馈。</Empty> : <table><thead><tr><th>时间</th><th>来源 / 信号</th><th>对象</th><th>判定</th><th>归因版本</th><th>事件</th></tr></thead><tbody>{history.feedback.map((event) => <FeedbackRow key={event.event_id} event={event} />)}</tbody></table>}</div>
  </Panel>;
}

function RecordsView({ history, historyError, result, scope, setScope, role, project }: {
  history: ReflectHistory | null; historyError: string | null; result: ReflectPayload | null;
  scope: RecordScope; setScope: (v: RecordScope) => void;
  role: 'admin' | 'member' | null; project: string;
}) {
  const count = history ? history.feedback.length : historyError ? '不可用' : undefined;
  return <div className="reflect-module">
    <div className="reflect-module-title"><div><h2>反思记录</h2><p>同一问题可追溯每次综合的证据集、模型、用量与失败原因。</p></div><Tag>最近 100 条 · 租户/用户可见性过滤</Tag></div>
    <div className="row mb10">
      <div className="seg" role="tablist" aria-label="记录类型">
        <button type="button" role="tab" aria-selected={scope === 'runs'} className={scope === 'runs' ? 'on' : ''} onClick={() => setScope('runs')}>反思记录</button>
        <button type="button" role="tab" aria-selected={scope === 'feedback'} className={scope === 'feedback' ? 'on' : ''} onClick={() => setScope('feedback')}>反馈事件 <b>{count ?? '读取中'}</b></button>
        <button type="button" role="tab" aria-selected={scope === 'library'} className={scope === 'library' ? 'on' : ''} onClick={() => setScope('library')}>反思库</button>
      </div>
      <span className="mini" style={{ marginLeft: 'auto' }}>审计保存事实，不持久化完整回答</span>
    </div>
    {scope === 'runs' ? <RunsView history={history} historyError={historyError} result={result} role={role} project={project} />
      : scope === 'feedback' ? <FeedbackView history={history} historyError={historyError} />
        : <LibraryView project={project} />}
  </div>;
}

/** OPT-4：反思库检索（只读本地词法；默认排除草稿与弱证据，勾选后才包含草稿）。 */
function LibraryView({ project }: { project: string }) {
  const [proj, setProj] = useState(project || 'P1');
  const [q, setQ] = useState('');
  const [includeDrafts, setIncludeDrafts] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [payload, setPayload] = useState<ReflectSearchPayload | null>(null);

  async function run() {
    if (!q.trim()) { setError('请输入检索关键词'); return; }
    setBusy(true); setError(null);
    uiLog('ui', 'reflect:search', { project: proj.trim(), include_drafts: includeDrafts });
    try {
      setPayload(await searchReflections({ project_id: proj.trim(), query: q.trim(), limit: 20, include_drafts: includeDrafts }));
    } catch (e) {
      setPayload(null);
      setError(humanError((e as { message?: string })?.message ?? String(e)));
    } finally { setBusy(false); }
  }

  return <Panel title="反思库检索" footer="本地词法检索，只读派生表；不改记忆正文、层级与置信度。">
    <div className="row mb10" style={{ gap: 8, flexWrap: 'wrap' }}>
      <input className="input" style={{ maxWidth: 160 }} value={proj} onChange={(e) => setProj(e.target.value)}
        aria-label="检索项目" data-testid="reflect-library-project" placeholder="项目 ID" />
      <input className="input" style={{ flex: 1, minWidth: 220 }} value={q} onChange={(e) => setQ(e.target.value)}
        aria-label="检索关键词" data-testid="reflect-library-query" placeholder="输入关键词，例如：召回 权重 冲突" />
      <label className="mini" style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
        <input type="checkbox" checked={includeDrafts} onChange={(e) => setIncludeDrafts(e.target.checked)} data-testid="reflect-library-include-drafts" />
        含草稿
      </label>
      <button type="button" className="btn primary sm" disabled={busy} onClick={() => void run()} data-testid="reflect-library-search">
        {busy ? '检索中' : '检索'}
      </button>
    </div>
    {error && <Notice tone="warn" role="alert">{error}</Notice>}
    {payload === null ? <div className="note" data-testid="reflect-library-empty">还没有检索结果。默认只返回 active 且非弱证据的反思；需要看草稿请勾选「含草稿」。</div>
      : payload.hits.length === 0
        ? <Empty title={`没有匹配「${q.trim()}」的反思`}>扫描 {payload.scanned} 条、词法命中 {payload.matched} 条，均被状态/证据门槛过滤或相关度为 0。</Empty>
        : <div className="reflect-table-wrap">
          <table data-testid="reflect-library-table"><thead><tr><th>相关度</th><th>标题 / 摘要</th><th>类型</th><th>状态</th><th>证据</th><th>命中词</th><th>更新</th></tr></thead><tbody>
            {payload.hits.map((hit) => <tr key={`${hit.reflection_id}:${hit.version}`} data-testid={`reflect-library-hit-${hit.reflection_id}`}>
              <td>{hit.score.toFixed(2)}</td>
              <td className="reflect-query-cell" title={hit.title ?? hit.excerpt}>
                {hit.title ? <strong>{hit.title}</strong> : null}
                <span className="mini"> {hit.excerpt}{hit.truncated ? '…' : ''}</span>
              </td>
              <td>{hit.kind}</td>
              <td>
                <Tag tone={hit.status === 'draft' ? 'warn' : 'ok'}>{hit.status === 'draft' ? '草稿' : hit.status}</Tag>
                {hit.evidence_strength === 'single' && <Tag tone="bad">弱证据</Tag>}
              </td>
              <td><Tag tone={hit.evidence_count >= 2 ? 'ok' : 'warn'}>{hit.evidence_count} 条</Tag>
                <span className="mini" title={hit.evidence_refs.join('、')}>{hit.evidence_refs.slice(0, 2).join('、')}{hit.evidence_refs.length > 2 ? ' …' : ''}</span>
              </td>
              <td className="mini">{hit.match_terms.length === 0 ? '未记录' : hit.match_terms.join('、')}</td>
              <td className="mini">{time(hit.updated_at)}</td>
            </tr>)}
          </tbody></table>
          <div className="mini mt10">扫描 {payload.scanned} 条 · 命中 {payload.matched} 条 · 展示 {payload.hits.length} 条（上限 20）</div>
        </div>}
  </Panel>;
}

/** S2-4：审批凭证只读列表（凭证明细不含签名/载荷；哈希只显示前 12 位，便于人工核对）。 */
function ApprovalsPanel({ approvals, error, role, historyLoading }: {
  approvals: ReflectApprovalItem[]; error: string | null; role: 'admin' | 'member' | null; historyLoading: boolean;
}) {
  return <section className="card" data-testid="reflect-approvals-card">
    <div className="card-hd"><h2>待执行审批</h2><span className="right badge plain">{role === 'admin' ? '全部' : role ? '本人签发' : '需登录'}</span></div>
    <div className="card-bd">
      {error ? <div className="note">{error}</div>
        : historyLoading ? <div className="note">正在读取审批凭证…</div>
          : approvals.length === 0 ? <div className="note">没有未执行的审批凭证。审批只在「建议」结果上签发，15 分钟有效、单次消费。</div>
            : <div className="reflect-rows">
              {approvals.map((row) => (
                <div key={row.approval_id} data-testid={`reflect-approval-${row.approval_id}`}>
                  <Tag tone={row.consumed_at === null ? 'warn' : row.orphan_write === true ? 'bad' : 'ok'}>
                    {row.consumed_at === null ? '待执行' : row.orphan_write === true ? '已消费·未记账' : '已消费'}
                  </Tag>
                  <Tag tone={row.risk === 'high' ? 'bad' : row.risk === 'low' ? 'ok' : undefined}>
                    {row.risk === null ? '风险未知' : row.risk === 'high' ? '风险高' : '风险低'}
                  </Tag>
                  <span>
                    <code>{row.proposal_hash.slice(0, 12)}</code> · {row.project_id}
                    {' · '}{row.evidence_count === null ? '证据未知' : `${row.evidence_count} 条证据`}
                    {row.inference_marked ? ' · 含推断' : ''} · 到期 {shortTime(row.expires_at)}
                  </span>
                </div>
              ))}
            </div>}
    </div>
    <div className="card-ft"><span>凭证只在本机签发与消费；越权签发由主进程拒绝</span></div>
  </section>;
}

function WorkView({ query, setQuery, project, setProject, budget, setBudget, maxTokens, setMaxTokens, includeEvidence, setIncludeEvidence, execute, busy, historyLoading, result, history, historyError, actionError, onFeedback, onGotoRecords, writePolicy, setWritePolicy, role, canApprove, onApproveAndWrite, approvals, approvalsError }: {
  query: string; setQuery: (v: string) => void; project: string; setProject: (v: string) => void;
  budget: ReflectBudgetLevel; setBudget: (v: ReflectBudgetLevel) => void; maxTokens: number; setMaxTokens: (v: number) => void;
  includeEvidence: boolean; setIncludeEvidence: (v: boolean) => void; execute: () => void; busy: boolean;
  historyLoading: boolean;
  result: ReflectPayload | null; history: ReflectHistory | null; historyError: string | null; actionError: string | null;
  onFeedback: (ref: string, verdict: Verdict, supersedesEventId?: string) => void; onGotoRecords: () => void;
  writePolicy: WritePolicyUi; setWritePolicy: (v: WritePolicyUi) => void;
  role: 'admin' | 'member' | null; canApprove: boolean;
  onApproveAndWrite: () => void; approvals: ReflectApprovalItem[]; approvalsError: string | null;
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
    const feedback = history?.feedback ?? [];
    return {
      ok: ok.length,
      tokens: tokenValues.length > 0 && tokenValues.every((v): v is number => typeof v === 'number')
        ? tokenValues.reduce((s, v) => s + v, 0) : null,
      cost: costValues.length > 0 && costValues.every((v): v is number => typeof v === 'number')
        ? costValues.reduce((s, v) => s + v, 0) : null,
      feedback: feedback.length,
      explicit: feedback.filter((e) => e.signal === 'explicit').length,
      implicit: feedback.filter((e) => e.signal === 'implicit').length,
    };
  }, [history]);
  const recent = history?.reflect.slice(0, 5) ?? [];
  const tokenText = stats.tokens === null ? '不可用' : stats.tokens >= 1000 ? (stats.tokens / 1000).toFixed(1) : stats.tokens.toLocaleString('zh-CN');
  const tokenUnit = stats.tokens === null ? '' : stats.tokens >= 1000 ? 'k' : 'tokens';
  return <>
    <div className="kpis">
      <article className="kpi"><div className="k">成功反思 <span className="badge plain">实读</span></div><div className="v"><span>{history ? stats.ok : historyError ? '不可用' : '读取中'}</span>{history && <em>次</em>}</div><div className="d">{history ? `失败 ${history.reflect.length - stats.ok} · 最近 100 条` : historyError ? '真实审计读取失败' : '正在读取真实审计'}</div></article>
      <article className="kpi"><div className="k">反馈事件 <span className="badge plain">实读</span></div><div className="v"><span>{history ? stats.feedback : historyError ? '不可用' : '读取中'}</span>{history && <em>条</em>}</div><div className="d">{history ? `显式 ${stats.explicit} · 隐式 ${stats.implicit}` : historyError ? '真实审计读取失败' : '正在读取真实审计'}</div></article>
      <article className="kpi"><div className="k">Token 用量 <span className="badge plain">模型上报</span></div><div className="v">{history ? tokenText : historyError ? '不可用' : '读取中'}{history && tokenUnit && <em>{tokenUnit}</em>}</div><div className="d">缺失不补零</div></article>
      <article className="kpi"><div className="k">估算费用 <span className="badge plain">估算</span></div><div className="v">{history ? (stats.cost === null ? '不可用' : `¥${stats.cost.toFixed(2)}`) : historyError ? '不可用' : '读取中'}</div><div className="d">本地单价换算 · 非账单</div></article>
    </div>

    <div className="split">
      <div className="stack">
        <section className="card">
          <div className="card-hd"><h2>要反思什么</h2><span className="badge info">只读</span><div className="right mini">执行时才调用模型</div></div>
          <div className="card-bd">
            {/* 2026-12-08：模型没接通要常驻显性提示——不能等用户点完才发现，也不能用模板冒充 */}
            {(() => {
              const latest = history?.reflect?.[0];
              const code = latest && typeof latest.detail?.code === 'string' ? latest.detail.code : '';
              const down = code === 'LLM_UNAVAILABLE' || /模型不可用/.test(actionError ?? '');
              if (!down) return null;
              return (
                <div className="notice bad mb10" role="status" data-testid="reflect-model-down">
                  <span className="ni">!</span>
                  <span>
                    <b>反思模型没有接通。</b>
                    最近一次运行返回「模型不可用」：请到「参数 → 模型引擎」启用一个可用引擎并填好密钥；本页不会用模板或旧结论冒充反思结果。
                    {latest ? <span className="mini"> · 失败记录 {time(latest.ts)}</span> : null}
                  </span>
                </div>
              );
            })()}
            <label className="field" htmlFor="reflect-query">
              <span>希望记忆反思回答什么？</span>
              <textarea id="reflect-query" className="textarea" rows={3} maxLength={8000} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="例如：整理当前部署方案的决策、证据与尚未解决的分歧" />
            </label>
            <div className="reflect-form-grid mt10">
              <label className="field"><span>项目</span><input className="input" value={project} onChange={(e) => setProject(e.target.value)} maxLength={128} placeholder="留空时按单项目解析" /></label>
              <label className="field"><span>证据预算</span><select className="select" value={budget} onChange={(e) => { const next = e.target.value as ReflectBudgetLevel; setBudget(next); setMaxTokens(next === 'low' ? 512 : next === 'high' ? 2400 : 1200); }}><option value="low">低 · 最多 3 条</option><option value="medium">中 · 最多 6 条</option><option value="high">高 · 最多 10 条</option></select></label>
              <label className="field"><span>输出上限</span><input className="input" type="number" min={256} max={budget === 'low' ? 512 : budget === 'high' ? 2400 : 1200} value={maxTokens} onChange={(e) => setMaxTokens(Number(e.target.value))} /></label>
            </div>
            <div className="reflect-form-grid mt10">
              <label className="field"><span>写策略</span>
                <select className="select" value={writePolicy} onChange={(e) => setWritePolicy(e.target.value as WritePolicyUi)} data-testid="reflect-write-policy">
                  <option value="suggest_observation">审批后写回 · 出候选 → 签发审批 → 执行写回（默认）</option>
                  <option value="persist_observation">自动落库 · 免人工审批</option>
                  <option value="read_only">只读 · 不产生派生知识</option>
                </select>
              </label>
              <span className="mini" style={{ marginLeft: 'auto' }}>审批后写回：先出候选，签发审批并执行后才落派生记录</span>
            </div>
            <div className="row mt10">
              <label className="reflect-switch-row"><input type="checkbox" checked={includeEvidence} onChange={(e) => setIncludeEvidence(e.target.checked)} /><span>返回证据原文与版本</span></label>
              <span className="mini" style={{ marginLeft: 'auto' }}>证据至少 2 条独立来源才可建议写回</span>
            </div>
            {actionError && <div className="notice bad mt10" role="alert"><span className="ni">!</span><span><b>本次反思失败。</b>{actionError}</span><button className="btn xs" type="button" onClick={execute} disabled={busy}>重试</button></div>}
            <div className="row mt10">
              <button className="btn primary" type="button" onClick={execute} disabled={busy || !query.trim()} data-testid="reflect-run">{busy ? '正在综合…' : '开始反思'}</button>
              <span className="mini">{writePolicy === 'read_only' ? '只读：不写任何派生知识' : '将召回真实记忆并调用模型，产生 token 成本'}</span>
            </div>
          </div>
        </section>
        {result ? <ResultView result={result} history={history} historyError={historyError} onFeedback={onFeedback} busy={busy} role={role} canApprove={canApprove} onApproveAndWrite={onApproveAndWrite} />
          : <section className="card" data-testid="reflect-empty-result">
            <div className="empty"><div className="ec">◈</div><b>还没有本次综合结果</b><span>先发起一次只读反思；没有结果时不会展示上一次的旧答案。</span><button className="btn sm" type="button" onClick={() => document.getElementById('reflect-query')?.focus()}>发起第一次反思</button></div>
          </section>}
      </div>

      <aside className="rail">
        <section className="card">
          <div className="card-hd"><h2>本次范围</h2><span className="right badge plain">{busy ? '执行中' : historyLoading ? '读取中' : '尚未调用'}</span></div>
          <div className="card-bd">
            <div className="reflect-budget-nums">
              <div className="b"><span>证据上限</span><b>{budget === 'low' ? 3 : budget === 'high' ? 10 : 6}</b></div>
              <div className="b"><span>输出上限</span><b>{maxTokens}</b></div>
              <div className="b"><span>写策略</span><b className="sm">{writePolicy === 'persist_observation' ? '自动落库' : writePolicy === 'suggest_observation' ? '审批后写回' : '只读'}</b></div>
            </div>
            <dl className="kv mt8">
              <dt>项目</dt><dd>{project || '按单项目解析'}</dd>
              <dt>证据原文</dt><dd>{includeEvidence ? '返回' : '不返回'}</dd>
              <dt>加密原文</dt><dd>不注入</dd>
              <dt>锁定记忆</dt><dd>只读</dd>
            </dl>
          </div>
          <div className="card-ft"><span>预览不虚构候选数量或成本</span></div>
        </section>

        <section className="card">
          <div className="card-hd"><h2>能力边界</h2></div>
          <div className="card-bd">
            <div className="rule-list">
              <div className="rr"><i>✓</i><div>真实召回与跨记忆综合</div></div>
              <div className="rr"><i>✓</i><div>严格引用与冲突校验</div></div>
              <div className="rr"><i>✓</i><div>审批后写回 <span className="badge ok">默认</span><span> · 出候选后签发审批并执行写回</span></div></div>
              <div className="rr"><i>·</i><div>自动写回 <span className="badge plain">免人工审批</span><span> · 过证据门槛并写审计</span></div></div>
              <div className="rr"><i>·</i><div>提案审批与执行 <span className="badge warn">{role === 'admin' ? '管理员可用' : role === 'member' ? '仅私有项目 owner' : '需登录'}</span></div></div>
            </div>
          </div>
        </section>

        <ApprovalsPanel approvals={approvals} error={approvalsError} role={role} historyLoading={historyLoading} />

        <section className="card">
          <div className="card-hd"><h2>最近反思</h2><div className="right"><button type="button" className="btn xs ghost" onClick={onGotoRecords}>全部</button></div></div>
          <div className="card-bd">
            {history === null ? <div className="note">{historyError ? '真实审计不可读' : '正在读取真实审计…'}</div>
              : recent.length === 0 ? <div className="note">暂无反思记录，从上方发起第一次只读综合。</div>
                : recent.map((row) => (
                  <div className="recent-row" key={row.request_id}>
                    <span className="dot" style={{ background: row.detail.ok === true ? 'var(--ok)' : 'var(--err)' }} />
                    <b title={auditQuery(row.detail) || '审计未记录问题'}>{auditQuery(row.detail) || (row.detail.ok === true ? '综合完成' : '综合失败')}</b>
                    <span title={time(row.ts)}>{shortTime(row.ts)}</span>
                  </div>
                ))}
          </div>
          <div className="card-ft"><span>只显示真实审计行</span></div>
        </section>
      </aside>
    </div>
  </>;
}

export function ReflectPage() {
  useHostTheme();
  const session = useSessionContext();
  const role = session.role;
  const [tab, setTab] = useState<Tab>('work');
  const [recordScope, setRecordScope] = useState<RecordScope>('runs');
  const [history, setHistory] = useState<ReflectHistory | null>(null);
  const [result, setResult] = useState<ReflectPayload | null>(null);
  const [query, setQuery] = useState('');
  const [project, setProject] = useState('');
  const [budget, setBudget] = useState<ReflectBudgetLevel>('medium');
  const [maxTokens, setMaxTokens] = useState(1200);
  const [includeEvidence, setIncludeEvidence] = useState(true);
  const [writePolicy, setWritePolicy] = useState<WritePolicyUi>('suggest_observation');
  const [approvals, setApprovals] = useState<ReflectApprovalItem[]>([]);
  const [approvalsError, setApprovalsError] = useState<string | null>(null);
  const [slo, setSlo] = useState<ReflectSloPayload | null>(null);
  const [sloError, setSloError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const reload = useCallback(async () => {
    setHistoryLoading(true);
    try { setHistory(await loadReflectHistory()); setHistoryError(null); }
    catch (e) { setHistoryError((e as { message?: string })?.message ?? String(e)); }
    finally { setHistoryLoading(false); }
    // S2-4：审批列表与审计历史分开读——一边失败不冒充另一边为空
    try {
      const p = await loadReflectProposals({ limit: 20 });
      setApprovals(p.approvals);
      setApprovalsError(p.ok ? null : p.reason === 'store_missing' ? '本机后端未装配审批库' : '审批列表不可用');
    } catch (e) {
      setApprovals([]);
      setApprovalsError((e as { message?: string })?.message ?? String(e));
    }
    // S6：SLO 面板单独读——失败只标「不可读」，不冒充 0 条失败
    try { setSlo(await loadReflectSlo()); setSloError(null); }
    catch (e) { setSlo(null); setSloError((e as { message?: string })?.message ?? String(e)); }
  }, []);

  useEffect(() => { void reload(); uiLog('ui', 'reflect:page-open', { tab: 'work' }); }, [reload]);

  async function execute() {
    if (!query.trim()) { setActionError('请输入需要综合的问题'); return; }
    setBusy(true); setActionError(null); setNotice(null);
    uiLog('ui', 'reflect:run', { budget, project: project.trim() || undefined, write_policy: writePolicy });
    try {
      const next = await runReflect({
        query: query.trim(), budget, max_tokens: maxTokens, include_based_on: includeEvidence,
        ...(project.trim() ? { project_id: project.trim() } : {}),
        write_policy: writePolicy,
      });
      setResult(next); setTab('work');
      uiLog('ui', 'reflect:run-ok', { request_id: next.request_id, evidence: next.based_on.length, writeback: next.writeback.status });
      await reload();
    } catch (e) {
      const message = humanError((e as { message?: string })?.message ?? String(e));
      setActionError(message); uiLog('ui', 'reflect:run-error', { error: message }, { level: 'error' });
      await reload();
    } finally {
      setBusy(false);
    }
  }

  /** S2-4：签发审批 → 立即用凭证执行写回（不重跑模型，避免改载荷）。越权由主进程拒绝。 */
  async function approveAndWrite() {
    if (!result) return;
    const runId = result.request_id;
    setBusy(true); setActionError(null); setNotice(null);
    try {
      const issued = await approveReflect({ run_id: runId });
      uiLog('ui', 'reflect:approve', {
        run_id: runId, approval_id: issued.approval_id, risk: issued.risk, evidence: issued.evidence_count,
      });
      const written = await executeReflectWriteback({ approval_id: issued.approval_id });
      setNotice(
        written.replayed
          ? `该审批已执行过；同键重放零新增（派生记录 ${shortId(written.reflection_id)}）。`
          : `已写回派生记录 ${shortId(written.reflection_id)}；审批 ${shortId(written.approval_id)} 已单次消费。`,
      );
      uiLog('ui', 'reflect:writeback', { approval_id: written.approval_id, reflection_id: written.reflection_id, replayed: written.replayed });
      await reload();
    } catch (e) {
      const message = humanError((e as { message?: string })?.message ?? String(e));
      setActionError(message); uiLog('ui', 'reflect:approve-error', { error: message }, { level: 'error' });
      await reload();
    } finally {
      setBusy(false);
    }
  }

  /** S3-1：提交/改判/撤销反馈。改判与撤销必须携带被 supersede 的原事件号（服务端强校验）。 */
  async function feedback(ref: string, verdict: Verdict, supersedesEventId?: string) {
    if (!result) return;
    const evidence = result.based_on.find((item) => item.ref === ref);
    if (!evidence) return;
    setBusy(true); setActionError(null); setNotice(null);
    try {
      const out = await sendReflectFeedback({
        recall_id: result.request_id, evidence_ref: ref, mem_id: evidence.mem_id, verdict,
        ...(supersedesEventId ? { supersedes_event_id: supersedesEventId } : {}),
      });
      if (out.status === 'stale') throw new Error(`反馈未记录：${out.reason ?? '证据版本已变化'}`);
      setNotice(out.status === 'duplicate' ? '该反馈已存在，未重复写入。'
        : verdict === 'withdraw' ? '已撤销原反馈；历史事件保留在审计中。'
        : supersedesEventId ? '已改判：原反馈被新判定替代，历史保留。'
        : '反馈事件已写入不可变审计。');
      uiLog('ui', 'reflect:feedback', { request_id: result.request_id, verdict, status: out.status, supersedes: supersedesEventId ?? null });
      await reload();
    } catch (e) { setActionError((e as { message?: string })?.message ?? String(e)); }
    finally { setBusy(false); }
  }

  function switchTab(next: Tab) { setTab(next); uiLog('ui', 'reflect:tab', { tab: next }); }

  const visibleError = actionError ?? historyError;
  // 统一按展示时区计算“今日”，避免本地时区与页面时间不一致。
  const dayKey = (ts: number) => new Date(ts).toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai' });
  const todayCount = history ? history.reflect.filter((r) => dayKey(r.ts) === dayKey(Date.now())).length : null;
  // S2-4：页面只是提示（禁用按钮），真实判定在主进程：共享项目需 admin、私有项目需 owner。
  const privateProjectId = role === 'member' && session.context?.user_id ? `P-${session.context.user_id}` : null;
  const targetProjectId = result?.project_id ?? project.trim();
  const canApprove = role === 'admin' || (privateProjectId !== null && targetProjectId === privateProjectId);
  return <div className="p5-page reflect-page" data-testid="reflect-page">
    <div className="page">
      <div className="page-head" data-testid="reflect-head">
        <div>
          <h1>记忆反思</h1>
          <div className="page-sub">
            <span className={`live${visibleError ? ' bad' : ''}`} />
            <span>只读综合 · 不直接改写记忆</span>
            <span className="sep" />
            <span>今日 <b>{todayCount === null ? (historyError ? '不可用' : '读取中') : todayCount}</b>{todayCount === null ? '' : ' 次'}</span>
            <span className="sep" />
            <span>反馈 <b>{history ? history.feedback.length : historyError ? '不可用' : '读取中'}</b>{history ? ' 条' : ''}</span>
          </div>
        </div>
        <div className="ph-actions">
          <button type="button" className="btn ghost" onClick={() => void reload()} disabled={busy || historyLoading}>刷新</button>
          <button className="btn primary" type="button" onClick={() => switchTab('work')}><Icon name="spark" size={13} />发起反思</button>
        </div>
      </div>
      <nav className="tabs" aria-label="反思子页面">{TABS.map(([id, label]) => <button key={id} type="button" className={`tab${tab === id ? ' active' : ''}`} aria-current={tab === id ? 'page' : undefined} onClick={() => switchTab(id)}>{label}{id === 'records' && history && history.reflect.length > 0 ? <span className="num">{history.reflect.length}</span> : null}</button>)}</nav>
      <main className="reflect-scroll">
        {tab !== 'status' && (actionError ? tab !== 'work' : !!historyError) && <div className="reflect-alert" role="alert">{visibleError}</div>}
        {notice && <div className="reflect-success" role="status">{notice}</div>}
        {tab === 'work' && <WorkView query={query} setQuery={setQuery} project={project} setProject={setProject} budget={budget} setBudget={setBudget} maxTokens={maxTokens} setMaxTokens={setMaxTokens} includeEvidence={includeEvidence} setIncludeEvidence={setIncludeEvidence} execute={() => void execute()} busy={busy} historyLoading={historyLoading} result={result} history={history} historyError={historyError} actionError={actionError} onFeedback={(ref, verdict, supersedesEventId) => void feedback(ref, verdict, supersedesEventId)} onGotoRecords={() => switchTab('records')} writePolicy={writePolicy} setWritePolicy={setWritePolicy} role={role} canApprove={canApprove} onApproveAndWrite={() => void approveAndWrite()} approvals={approvals} approvalsError={approvalsError} />}
        {tab === 'records' && <RecordsView history={history} historyError={historyError} result={result} scope={recordScope} setScope={setRecordScope} role={role} project={project} />}
        {tab === 'status' && <StatusView history={history} historyError={historyError} actionError={actionError} result={result} role={role} slo={slo} sloError={sloError} />}
        {tab === 'directives' && <DirectivesView project={targetProjectId} canEdit={canApprove} />}
      </main>
    </div>
  </div>;
}

/** S5-H14：项目级反思指令 —— 只作约束、绝不作证据；保存写 param_save 审计，历史只增。 */
function DirectivesView({ project, canEdit }: { project: string; canEdit: boolean }) {
  const [text, setText] = useState('');
  const [version, setVersion] = useState<number | null>(null);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [history, setHistory] = useState<ReflectDirectiveHistoryItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    if (!project) {
      setError('先在「反思」页填写项目 ID，再来编辑该项目的指令。');
      setText('');
      setVersion(null);
      setHistory([]);
      return;
    }
    setLoading(true);
    setError('');
    try {
      const payload = await loadReflectDirective(project);
      setText(payload.directive?.text ?? '');
      setVersion(payload.directive?.version ?? null);
      setUpdatedAt(payload.directive?.updated_at ?? null);
      setHistory(payload.history);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [project]);

  useEffect(() => { void load(); }, [load]);

  const save = async () => {
    if (!project) return;
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const saved = await saveReflectDirective({ project_id: project, text });
      setNotice(saved.cleared
        ? `已清空 ${project} 的指令（旧版已进历史，v${saved.version}）`
        : `已保存 ${project} 的指令（v${saved.version}，${saved.text_len} 字）`);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  return <div className="reflect-directives">
    <div className="reflect-card">
      <div className="reflect-card-head">
        <div>
          <h3>项目指令（Directives）</h3>
          <div className="reflect-note">
            指令只约束表达与取舍，<b>不会当成证据</b>，也不会出现在引用里；与证据冲突时以证据为准。
          </div>
        </div>
        <div className="reflect-note">项目 <b>{project || '（未填写）'}</b>
          {version !== null ? <> · 当前 v{version}</> : null}
          {updatedAt !== null ? <> · {new Date(updatedAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}</> : null}
        </div>
      </div>
      <textarea
        aria-label="项目指令正文"
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={6}
        maxLength={2000}
        placeholder="例如：回答时优先给结论，再给依据；不要建议我周末加班。"
        disabled={loading || saving}
      />
      <div className="reflect-note">最多 2000 字，当前 {text.length} 字。清空后当前指令失效，旧版仍可在下方历史里回看。</div>
      {!canEdit && <div className="reflect-alert" role="alert">只有管理员或该私有项目所有者可以保存；当前为只读。</div>}
      {error && <div className="reflect-alert" role="alert">{error}</div>}
      {notice && <div className="reflect-success" role="status">{notice}</div>}
      <div className="reflect-actions">
        <button type="button" className="btn ghost" onClick={() => void load()} disabled={loading || saving}>刷新</button>
        <button type="button" className="btn primary" onClick={() => void save()} disabled={!canEdit || !project || loading || saving}>
          {saving ? '保存中…' : '保存指令'}
        </button>
      </div>
    </div>
    <div className="reflect-card">
      <div className="reflect-card-head"><h3>版本历史</h3><div className="reflect-note">只增不改；{history.length} 条</div></div>
      {history.length === 0
        ? <div className="reflect-note">暂无历史版本。</div>
        : <ul className="reflect-directive-history">
          {history.map((item) => <li key={String(item.version) + String(item.updated_at)}>
            <div className="reflect-note">v{item.version} · {new Date(item.updated_at).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })} · {item.updated_by}</div>
            <pre>{item.text}</pre>
          </li>)}
        </ul>}
    </div>
  </div>;
}

