// 会话交接页（Phase 3）：把「Agent A 的会话」做成一页可筛选、可预览、可复制、可共享的交接台。
// 诚实边界：只展示采集到的脱敏 L1 轮次；原文仅在记忆页走 L0 解锁查看；无来源显示未发现。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { HandoffPack } from '../../core/memagent/sessionHandoff.ts';
import { parseStoredSummary, summaryExcerpt } from '../../core/memagent/sessionSummary.ts';
import type { SessionAgentCoverage, SessionRecord, SessionTurn } from '../../core/memagent/sessionTypes.ts';
import { takeFocusedSession } from '../shared/sessionFocus.ts';
import {
  getCoverage, getHandoff, getSession, hostErrorMessage, listSessions, shareSession, summarizeSession,
  type SessionCoverageResp, type SessionDetailResp,
} from './sessionsApi.ts';

type Tab = 'summary' | 'pack' | 'turns';

const STATUS_TEXT: Record<string, string> = { active: '进行中', idle: '空闲', closed: '已结束' };
const VIS_TEXT: Record<string, string> = { private: '私有', project: '项目共享', team: '团队共享' };
const ROLE_TEXT: Record<string, string> = { user: '用户', assistant: '助手', system: '系统', tool: '工具' };

function fmtTime(ts?: number): string {
  if (!ts || !Number.isFinite(ts)) return '未记录';
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function parseQuerySession(): string {
  try {
    return new URLSearchParams(window.location.search).get('session') || takeFocusedSession();
  } catch {
    return takeFocusedSession();
  }
}

function sessionTitle(s: SessionRecord): string {
  const t = (s.summary_text || s.title || '').trim();
  return t || '（未命名会话）';
}

function statusClass(s: SessionRecord): string {
  if (s.status === 'active') return 'is-active';
  if (s.status === 'idle') return 'is-idle';
  return 'is-closed';
}

export function SessionsPage() {
  const [items, setItems] = useState<SessionRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [coverage, setCoverage] = useState<SessionCoverageResp | null>(null);
  const [selectedId, setSelectedId] = useState('');
  const [detail, setDetail] = useState<SessionDetailResp | null>(null);
  const [pack, setPack] = useState<HandoffPack | null>(null);
  const [tab, setTab] = useState<Tab>('summary');
  const [query, setQuery] = useState('');
  const [agent, setAgent] = useState('');
  const [status, setStatus] = useState('');
  const [visibility, setVisibility] = useState('');
  const [budget, setBudget] = useState(2500);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const requested = useRef(parseQuerySession());

  const loadList = useCallback(async (preferId?: string) => {
    setLoading(true);
    setError('');
    try {
      const [list, cov] = await Promise.all([
        listSessions({
          project_id: 'P1',
          limit: 50,
          ...(agent ? { agent } : {}),
          ...(status ? { status: status as SessionRecord['status'] } : {}),
          ...(visibility ? { visibility: visibility as SessionRecord['visibility'] } : {}),
          ...(query.trim() ? { query: query.trim() } : {}),
        }),
        getCoverage(),
      ]);
      if (!list.ok) throw new Error(list.error || '会话列表读取失败');
      const next = list.items ?? [];
      setItems(next);
      setTotal(list.total ?? next.length);
      setCoverage(cov.ok ? cov : { ok: false, error: cov.error });
      const want = preferId || requested.current;
      setSelectedId((cur) => {
        const candidate = want || cur;
        if (candidate && next.some((s) => s.session_id === candidate)) return candidate;
        return next[0]?.session_id ?? '';
      });
    } catch (e) {
      setError(hostErrorMessage(e));
      setItems([]);
      setTotal(0);
    } finally {
      setLoading(false);
    }
  }, [agent, status, visibility, query]);

  useEffect(() => { void loadList(); }, [loadList]);

  const selected = useMemo(
    () => items.find((s) => s.session_id === selectedId) ?? detail?.session ?? null,
    [items, selectedId, detail],
  );

  const loadDetail = useCallback(async (sid: string) => {
    if (!sid) { setDetail(null); setPack(null); return; }
    setBusy((b) => b || 'detail');
    setError('');
    try {
      const [d, p] = await Promise.all([
        getSession(sid, { include_turns: true, turn_limit: 200 }),
        getHandoff({ project_id: 'P1', session_ids: [sid], budget_tokens: budget }),
      ]);
      if (!d.ok) throw new Error(d.error || '会话详情读取失败');
      setDetail(d);
      setPack(p.ok ? (p.pack ?? null) : null);
      if (!p.ok && p.error) setNotice(`交接包暂不可用：${p.error}`);
    } catch (e) {
      setError(hostErrorMessage(e));
      setDetail(null);
      setPack(null);
    } finally {
      setBusy((b) => (b === 'detail' ? '' : b));
    }
  }, [budget]);

  useEffect(() => { void loadDetail(selectedId); }, [selectedId, loadDetail]);

  const agents = useMemo<SessionAgentCoverage[]>(() => coverage?.agents ?? [], [coverage]);
  const filterAgents = useMemo(() => {
    const m = new Map<string, SessionAgentCoverage>();
    for (const a of agents) m.set(a.agent, a);
    for (const s of items) if (!m.has(s.source_agent)) m.set(s.source_agent, { agent: s.source_agent, sessions: 0, turns: 0 });
    return [...m.values()].sort((a, b) => b.sessions - a.sessions);
  }, [agents, items]);

  const copyText = async (text: string, label: string) => {
    if (!text.trim()) { setNotice(`${label}为空，未复制`); return; }
    try {
      await navigator.clipboard.writeText(text);
      setNotice(`${label}已复制（${text.length.toLocaleString('zh-CN')} 字符）`);
    } catch {
      setNotice(`复制失败：浏览器未授权剪贴板，请手动全选${label}`);
    }
  };

  const onShare = async (next: 'private' | 'project' | 'team') => {
    if (!selected) return;
    if (next === selected.visibility) return;
    setBusy('share');
    setNotice('');
    try {
      const r = await shareSession(selected.session_id, { visibility: next });
      if (!r.ok) throw new Error(r.error || '共享设置失败');
      setNotice(next === 'private' ? '已改为私有：后续其他 Agent 不再发现该会话（历史已共享内容不追溯撤回）' : `已改为${VIS_TEXT[next]}：新召回的 Agent 可见脱敏摘要与轮次`);
      await loadList(selected.session_id);
    } catch (e) {
      setError(hostErrorMessage(e));
    } finally {
      setBusy('');
    }
  };

  const onSummarize = async () => {
    if (!selected) return;
    setBusy('summary');
    setNotice('');
    try {
      const r = await summarizeSession(selected.session_id, true);
      if (!r.ok) throw new Error(r.error || '重新总结失败');
      const src = r.result?.source;
      setNotice(src === 'llm'
        ? '已用本机模型重新总结'
        : src === 'heuristic'
          ? '模型不可用，已按规则重新总结（标注 heuristic，不冒充 LLM）'
          : `已重新总结（来源 ${src ?? '未标注'}）`);
      await loadList(selected.session_id);
      await loadDetail(selected.session_id);
    } catch (e) {
      setError(hostErrorMessage(e));
    } finally {
      setBusy('');
    }
  };

  const promptText = useMemo(() => {
    if (!selected) return '';
    const target = pack?.target_agent || '新 Agent';
    return [
      `你在${target}里接手项目 ${selected.project_id} 的后续工作。`,
      `先调用 recall_memory（query 写当前任务关键词）读取项目记忆；需要上一会话细节时调用 handoff_context（session_ids=["${selected.session_id}"]，budget_tokens=${budget}）。`,
      `交接包里的 [S1] 等编号只作证据引用，不要编造未出现的会话或文件。`,
      '若模型不可用或交接包缺字段，按返回的 warnings 如实说明，不要补编。',
    ].join('\n');
  }, [selected, pack?.target_agent, budget]);

  const summary = useMemo(() => (selected ? parseStoredSummary(selected.summary_json) : null), [selected]);
  const excerpt = selected ? summaryExcerpt(selected, 220) : '';

  return (
    <div className="sessions-page" data-testid="sessions-page">
      <header className="sp-head">
        <div>
          <div className="sp-kicker">跨 Agent</div>
          <h1>会话交接</h1>
          <p>把 A 里的会话变成 B 打开就能用的上下文：先看脱敏摘要，再复制交接包或开场提示词。原文不在这里，走记忆页 L0 解锁。</p>
        </div>
        <div className="sp-health">
          <span className={`sp-dot ${coverage?.collector?.running ? 'ok' : 'warn'}`} />
          <b>{coverage?.collector?.running ? '采集器运行中' : coverage?.ok ? '采集器已停止' : '采集器状态未知'}</b>
          <span>{coverage?.health ? `${coverage.health.sessions} 会话 / ${coverage.health.turns} 轮次` : '会话库未初始化'}</span>
          <button className="sp-btn ghost" type="button" disabled={loading} onClick={() => void loadList(selectedId)}>刷新</button>
        </div>
      </header>

      <div className="sp-metrics" data-testid="sessions-coverage">
        <div><span>采集覆盖</span><b>{agents.length}</b><em>个来源 Agent</em></div>
        <div><span>可交接会话</span><b>{total}</b><em>当前筛选</em></div>
        <div><span>最近采集</span><b>{coverage?.collector?.last ? fmtTime(coverage.collector.last.ts) : '未取数'}</b><em>{coverage?.collector?.last ? `写入 ${coverage.collector.last.written}` : '等待首轮'}</em></div>
        <div><span>共享默认</span><b>{items.filter((s) => s.visibility !== 'private').length}</b><em>非私有会话</em></div>
      </div>

      {error ? <div className="sp-alert bad" role="alert">{error}</div> : null}
      {notice ? <div className="sp-alert info" role="status">{notice}</div> : null}

      <div className="sp-toolbar">
        <input
          className="sp-input"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="按标题 / 来源会话 ID 过滤（不是全文检索）"
          aria-label="搜索会话"
        />
        <select className="sp-select" value={agent} onChange={(e) => setAgent(e.target.value)} aria-label="按 Agent 筛选">
          <option value="">全部 Agent</option>
          {filterAgents.map((a) => <option key={a.agent} value={a.agent}>{a.agent}（{a.sessions}）</option>)}
        </select>
        <select className="sp-select" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="按状态筛选">
          <option value="">全部状态</option>
          <option value="active">进行中</option>
          <option value="idle">空闲</option>
          <option value="closed">已结束</option>
        </select>
        <select className="sp-select" value={visibility} onChange={(e) => setVisibility(e.target.value)} aria-label="按共享范围筛选">
          <option value="">全部共享范围</option>
          <option value="private">私有</option>
          <option value="project">项目共享</option>
          <option value="team">团队共享</option>
        </select>
      </div>

      <div className="sp-grid">
        <section className="sp-list" aria-label="会话列表">
          <div className="sp-list-hd"><b>会话</b><span>{loading ? '读取中…' : `${items.length} / ${total}`}</span></div>
          {items.length === 0 && !loading ? (
            <div className="sp-empty">
              <b>未发现可交接会话</b>
              <span>{query || agent || status || visibility ? '当前筛选下没有结果，试试清空筛选。' : '先在接入页确认本机 Agent 会话目录被扫描到；没有来源就显示未发现，不伪造。'}</span>
            </div>
          ) : null}
          <div className="sp-list-body">
            {items.map((s) => (
              <button
                key={s.session_id}
                type="button"
                className={`sp-item ${s.session_id === selectedId ? 'selected' : ''}`}
                onClick={() => setSelectedId(s.session_id)}
                data-testid={`session-item-${s.session_id}`}
              >
                <div className="sp-item-top">
                  <span className={`sp-status ${statusClass(s)}`}>{STATUS_TEXT[s.status] ?? s.status}</span>
                  <span className="sp-agent">{s.source_agent}</span>
                  <span className="sp-when">{fmtTime(s.last_activity_at)}</span>
                </div>
                <div className="sp-item-title">{sessionTitle(s)}</div>
                <div className="sp-item-sub">
                  <span>{s.turn_count} 轮</span>
                  <span>{VIS_TEXT[s.visibility] ?? s.visibility}</span>
                  {s.summary_source === 'heuristic' ? <span className="sp-heuristic">规则摘要</span> : null}
                  {s.pinned ? <span>置顶</span> : null}
                </div>
              </button>
            ))}
          </div>
        </section>

        <section className="sp-detail" data-testid="session-detail">
          {!selected ? (
            <div className="sp-empty tall">
              <b>选择左侧会话</b>
              <span>右侧会显示脱敏摘要、交接包预览和可复制的开场提示词。</span>
            </div>
          ) : (
            <>
              <div className="sp-detail-hd">
                <div>
                  <div className="sp-detail-meta">
                    <span className={`sp-status ${statusClass(selected)}`}>{STATUS_TEXT[selected.status] ?? selected.status}</span>
                    <span>{selected.source_agent}</span>
                    <span>{selected.project_id}</span>
                    <span>{VIS_TEXT[selected.visibility] ?? selected.visibility}</span>
                  </div>
                  <h2>{sessionTitle(selected)}</h2>
                  <div className="sp-detail-sub">
                    <span>{selected.turn_count} 轮（用户 {selected.user_turn_count} / 助手 {selected.assistant_turn_count}）</span>
                    <span>最近活动 {fmtTime(selected.last_activity_at)}</span>
                    <span className="mono">{selected.session_id}</span>
                  </div>
                </div>
                <div className="sp-actions">
                  <button className="sp-btn" type="button" disabled={!!busy} onClick={() => void onSummarize()}>
                    {busy === 'summary' ? '总结中…' : '重新总结'}
                  </button>
                  {selected.visibility !== 'project' ? (
                    <button className="sp-btn" type="button" disabled={!!busy} onClick={() => void onShare('project')}>共享到项目</button>
                  ) : null}
                  {selected.visibility !== 'team' ? (
                    <button className="sp-btn" type="button" disabled={!!busy} onClick={() => void onShare('team')}>共享到团队</button>
                  ) : null}
                  {selected.visibility !== 'private' ? (
                    <button className="sp-btn ghost" type="button" disabled={!!busy} onClick={() => void onShare('private')}>设为私有</button>
                  ) : null}
                  <button className="sp-btn ghost" type="button" disabled={!!busy} onClick={() => void loadDetail(selected.session_id)}>重载</button>
                </div>
              </div>

              <div className="sp-copybar">
                <label>
                  预算
                  <select value={budget} onChange={(e) => setBudget(Number(e.target.value))} aria-label="交接包 token 预算">
                    <option value={1200}>1200</option>
                    <option value={2500}>2500</option>
                    <option value={4000}>4000</option>
                    <option value={6000}>6000</option>
                  </select>
                </label>
                <span className="sp-token">
                  {pack ? `实际约 ${pack.token_estimate.toLocaleString('zh-CN')} tokens` : '交接包未取到'}
                  {pack ? ` · 证据 ${pack.evidence.length} 条 · 省略 ${pack.omitted.length} 项` : ''}
                </span>
                <button className="sp-btn primary" type="button" disabled={!pack} onClick={() => void copyText(pack?.markdown ?? '', '交接包 Markdown')}>复制交接包</button>
                <button className="sp-btn" type="button" disabled={!promptText} onClick={() => void copyText(promptText, '开场提示词')}>复制开场提示词</button>
              </div>

              {pack?.warnings?.length ? (
                <div className="sp-warnings">
                  {pack.warnings.map((w, i) => <span key={`${w.code}-${i}`} className="sp-warn" title={w.session_id ?? ''}>{w.code}：{w.message}</span>)}
                </div>
              ) : null}

              <div className="sp-tabs" role="tablist">
                <button role="tab" aria-selected={tab === 'summary'} className={tab === 'summary' ? 'on' : ''} onClick={() => setTab('summary')}>摘要</button>
                <button role="tab" aria-selected={tab === 'pack'} className={tab === 'pack' ? 'on' : ''} onClick={() => setTab('pack')}>交接包预览</button>
                <button role="tab" aria-selected={tab === 'turns'} className={tab === 'turns' ? 'on' : ''} onClick={() => setTab('turns')}>轮次（脱敏 L1）</button>
              </div>

              <div className="sp-tabbody">
                {tab === 'summary' && (
                  <div className="sp-summary">
                    {excerpt ? <p className="sp-excerpt">{excerpt}</p> : <p className="sp-muted">暂无摘要。可点「重新总结」；没有轮次或模型不可用时会如实标注 heuristic。</p>}
                    <div className="sp-badges">
                      <span>来源：{selected.summary_source === 'none' ? '未总结' : selected.summary_source === 'heuristic' ? '规则（无 LLM）' : '模型'}</span>
                      {selected.summary_model ? <span>模型：{selected.summary_model}</span> : null}
                      {selected.summary_at ? <span>时间：{fmtTime(selected.summary_at)}</span> : null}
                      {typeof selected.summary_confidence === 'number' ? <span>置信：{selected.summary_confidence.toFixed(2)}</span> : null}
                    </div>
                    {summary ? (
                      <div className="sp-summary-grid">
                        <div><h3>决定</h3>{summary.decisions.length ? summary.decisions.map((d, i) => <div key={i} className="sp-line">{d.text}{d.rationale ? <em>{d.rationale}</em> : null}</div>) : <span className="sp-muted">未记录</span>}</div>
                        <div><h3>待办</h3>{summary.next_actions?.length ? summary.next_actions.map((d, i) => <div key={i} className="sp-line">{d.text}{d.owner ? <em>负责人 {d.owner}</em> : null}</div>) : <span className="sp-muted">未记录</span>}</div>
                        <div><h3>待确认</h3>{summary.open_questions?.length ? summary.open_questions.map((q, i) => <div key={i} className="sp-line">{q}</div>) : <span className="sp-muted">未记录</span>}</div>
                        <div><h3>关键文件</h3>{summary.key_files?.length ? summary.key_files.map((f, i) => <div key={i} className="sp-line mono">{f.path}{f.why ? <em>{f.why}</em> : null}</div>) : <span className="sp-muted">未记录</span>}</div>
                        <div><h3>约束 / 踩坑</h3>{(summary.constraints?.length ?? 0) + (summary.pitfalls?.length ?? 0) > 0 ? (
                          <>
                            {summary.constraints?.map((c, i) => <div key={`c${i}`} className="sp-line">{c}</div>)}
                            {summary.pitfalls?.map((p, i) => <div key={`p${i}`} className="sp-line">{p}</div>)}
                          </>
                        ) : <span className="sp-muted">未记录</span>}</div>
                      </div>
                    ) : null}
                  </div>
                )}

                {tab === 'pack' && (
                  <div className="sp-pack">
                    {!pack ? <p className="sp-muted">交接包未取到，见上方错误/提示。</p> : (
                      <>
                        <div className="sp-pack-stats">
                          <span>Pack {pack.pack_id}</span>
                          <span>{pack.sessions.length} 会话</span>
                          <span>{pack.decisions.length} 决定</span>
                          <span>{pack.open_tasks.length} 待办</span>
                          <span>{pack.key_files.length} 文件</span>
                          <span>{pack.token_estimate.toLocaleString('zh-CN')} tokens</span>
                        </div>
                        {pack.omitted.length ? <div className="sp-omitted">已省略：{pack.omitted.map((o) => `${o.kind}/${o.reason}${o.id ? `（${o.id}）` : ''}`).join('、')}</div> : null}
                        <pre className="sp-pre" data-testid="handoff-markdown">{pack.markdown}</pre>
                        <h3>证据</h3>
                        <div className="sp-evidence">
                          {pack.evidence.length === 0 ? <span className="sp-muted">未发现可引用证据</span> : pack.evidence.map((e) => (
                            <div key={e.id} className="sp-ev">
                              <b>[{e.id}]</b>
                              <span>{e.quote}</span>
                              {e.session_id ? <span className="mono">{e.session_id}</span> : null}
                            </div>
                          ))}
                        </div>
                      </>
                    )}
                  </div>
                )}

                {tab === 'turns' && (
                  <div className="sp-turns">
                    {detail?.turns_hidden ? <p className="sp-muted">轮次已隐藏：当前账号看不到该共享范围下的正文。</p> : null}
                    {(detail?.turns?.length ?? 0) === 0 ? <p className="sp-muted">未发现轮次（可能是旧会话只采集了记忆、没有会话轮次）。</p> : null}
                    {detail?.turns?.map((t: SessionTurn) => (
                      <div key={t.turn_id} className="sp-turn">
                        <div className="sp-turn-hd">
                          <b>#{t.seq} {ROLE_TEXT[t.role] ?? t.role}</b>
                          <span>{fmtTime(t.ts)}</span>
                          <span>{t.chars} 字符</span>
                          {t.mem_id ? <span className="mono">mem {t.mem_id.slice(0, 12)}…</span> : null}
                        </div>
                        <div className="sp-turn-content">{t.content}</div>
                      </div>
                    ))}
                    {(detail?.total_turns ?? 0) > (detail?.turns?.length ?? 0) ? (
                      <div className="sp-muted">仅展示前 {detail?.turns?.length} / {detail?.total_turns} 轮；完整轮次不在这里无限展开。</div>
                    ) : null}
                    <p className="sp-muted">这里只有采集时落库的脱敏 L1；原文请到「记忆库」按 L0 解锁流程查看，本页不提供明文。</p>
                  </div>
                )}
              </div>
            </>
          )}
        </section>
      </div>

      <footer className="sp-foot">
        <span>共享范围只改可见性；已有共享记忆不追溯隐藏。</span>
        <span>会话轮次是脱敏 L1（20k 上限，剥离插件注入）；不把 A 的会话文件写进 B 的会话库。</span>
      </footer>
    </div>
  );
}

export default SessionsPage;