// 会话交接页（Phase 3）：把「Agent A 的会话」做成一页可筛选、可预览、可复制、可共享的交接台。
// 诚实边界：只展示采集到的脱敏 L1 轮次；原文仅在记忆页走 L0 解锁查看；无来源显示未发现。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { HandoffPack } from '../../core/memagent/sessionHandoff.ts';
import { parseStoredSummary, summaryExcerpt } from '../../core/memagent/sessionSummary.ts';
import type { SessionAgentCoverage, SessionRecord, SessionTurn } from '../../core/memagent/sessionTypes.ts';
import { takeFocusedSession } from '../shared/sessionFocus.ts';
import { requestShellView } from '../shared/shellNavigate.ts';
import {
  exportSessionPack, forgetSession, getCoverage, getHandoff, getSession, getSessionBackfillStatus, hostErrorMessage,
  importSessionPack, listSessions, shareSession, startSessionBackfill, summarizeSession,
  type SessionBackfillStatus, type SessionCoverageResp, type SessionDetailResp,
} from './sessionsApi.ts';

type Tab = 'summary' | 'pack' | 'turns';

const STATUS_TEXT: Record<string, string> = { active: '进行中', idle: '空闲', closed: '已结束', error: '异常' };
const VIS_TEXT: Record<string, string> = { private: '私有', project: '项目共享', team: '团队共享' };
const ROLE_TEXT: Record<string, string> = { user: '用户', assistant: '助手', system: '系统', tool: '工具' };
const SINCE_TEXT: Record<string, string> = { '1': '24 小时', '7': '7 天', '30': '30 天' };

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function fmtTime(ts?: number): string {
  if (!ts || !Number.isFinite(ts)) return '未记录';
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function fmtShortTime(ts?: number): string {
  if (!ts || !Number.isFinite(ts)) return '未取数';
  const d = new Date(ts);
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function fmtBytes(n?: number): string {
  if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) return '未取数';
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = n;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i += 1;
  }
  return `${i === 0 || value >= 10 ? value.toFixed(0) : value.toFixed(1)} ${units[i]}`;
}

function parseQuerySession(): string {
  try {
    return new URLSearchParams(window.location.search).get('session') || takeFocusedSession();
  } catch {
    return takeFocusedSession();
  }
}

/** 标题只取归一后的 title；title 为空才退回摘要首行，避免整段摘要冒充标题。 */
function sessionTitle(s: SessionRecord): string {
  const title = (s.title || '').trim();
  if (title) return title;
  const first = (s.summary_text || '').trim().split('\n')[0] || '';
  return first ? (first.length > 80 ? `${first.slice(0, 79)}…` : first) : '（未命名会话）';
}

function summaryCounts(s: SessionRecord): { decisions: number; actions: number } | null {
  const summary = parseStoredSummary(s.summary_json);
  if (!summary) return null;
  return { decisions: summary.decisions.length, actions: summary.next_actions?.length ?? 0 };
}

function statusClass(s: SessionRecord): string {
  if (s.status === 'active') return 'is-active';
  if (s.status === 'idle') return 'is-idle';
  if (s.status === 'error') return 'is-error';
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
  const [project, setProject] = useState('');
  const [status, setStatus] = useState('');
  const [visibility, setVisibility] = useState('');
  const [sinceDays, setSinceDays] = useState('');
  const [budget, setBudget] = useState(2500);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [coverageOpen, setCoverageOpen] = useState(false);
  const [backfill, setBackfill] = useState<SessionBackfillStatus | null>(null);
  const [focusDetail, setFocusDetail] = useState(false);
  const requested = useRef(parseQuerySession());
  const itemsRef = useRef<SessionRecord[]>([]);
  const gridRef = useRef<HTMLDivElement>(null);
  const importRef = useRef<HTMLInputElement>(null);

  const loadList = useCallback(async (preferId?: string) => {
    setLoading(true);
    setFocusDetail(false);
    setError('');
    try {
      const since = sinceDays ? Date.now() - Number(sinceDays) * 86_400_000 : undefined;
      const [list, cov] = await Promise.all([
        listSessions({
          limit: 50,
          ...(project ? { project_id: project } : {}),
          ...(agent ? { agent } : {}),
          ...(status ? { status: status as SessionRecord['status'] } : {}),
          ...(visibility ? { visibility: visibility as SessionRecord['visibility'] } : {}),
          ...(since ? { since } : {}),
          ...(query.trim() ? { query: query.trim() } : {}),
        }),
        getCoverage(),
      ]);
      if (!list.ok) throw new Error(list.error || '会话列表读取失败');
      const next = list.items ?? [];
      itemsRef.current = next;
      setItems(next);
      setTotal(list.total ?? next.length);
      setCoverage(cov.ok ? cov : { ok: false, error: cov.error });
      let want = preferId || requested.current;
      // 记忆页 chip 传的是旧版 `agent:file`：先让服务端按 legacy_key 解析成 canonical，
      // 再选中列表里的真实会话；解析不到才退回第一项，不静默“点了没反应”。
      if (want && !next.some((s) => s.session_id === want)) {
        try {
          const d = await getSession(want, { include_turns: false });
          if (d.ok && d.session) {
            want = d.session.session_id;
            requested.current = want;
            setDetail(d);
          }
        } catch { /* 旧会话未迁移/已删除：保持原 ID，下面如实回落 */ }
      }
      setSelectedId((cur) => {
        const candidate = want || cur;
        if (candidate && next.some((s) => s.session_id === candidate)) return candidate;
        return next[0]?.session_id ?? '';
      });
    } catch (e) {
      setError(hostErrorMessage(e));
      itemsRef.current = [];
      setItems([]);
      setTotal(0);
    } finally {
      setLoading(false);
    }
  }, [agent, project, status, visibility, sinceDays, query]);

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
      const d = await getSession(sid, { include_turns: true, turn_limit: 200 });
      if (!d.ok) throw new Error(d.error || '会话详情读取失败');
      setDetail(d);
      const projectId = d.session?.project_id || itemsRef.current.find((s) => s.session_id === sid)?.project_id || '';
      const p = await getHandoff({
        ...(projectId ? { project_id: projectId } : {}),
        session_ids: [sid],
        budget_tokens: budget,
      });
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

  useEffect(() => {
    if (!focusDetail) return;
    const id = requestAnimationFrame(() => gridRef.current?.scrollTo({ top: 0 }));
    return () => cancelAnimationFrame(id);
  }, [focusDetail]);

  const agents = useMemo<SessionAgentCoverage[]>(() => coverage?.agents ?? [], [coverage]);
  const filterAgents = useMemo(() => {
    const m = new Map<string, SessionAgentCoverage>();
    for (const a of agents) m.set(a.agent, a);
    for (const s of items) if (!m.has(s.source_agent)) m.set(s.source_agent, { agent: s.source_agent, sessions: 0, turns: 0 });
    return [...m.values()].sort((a, b) => b.sessions - a.sessions);
  }, [agents, items]);

  const projectOptions = useMemo(() => {
    const m = new Map<string, number>();
    for (const p of coverage?.projects ?? []) m.set(p.project_id, p.sessions);
    for (const s of items) if (!m.has(s.project_id)) m.set(s.project_id, 0);
    return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [coverage?.projects, items]);

  const linkedMemories = useMemo(() => {
    const ids: string[] = [];
    for (const t of detail?.turns ?? []) {
      if (t.mem_id && !ids.includes(t.mem_id)) ids.push(t.mem_id);
      if (ids.length >= 12) break;
    }
    return ids;
  }, [detail?.turns]);

  const canEdit = detail?.can_edit === true;
  const pending = coverage?.health?.pending_summary;
  const failed = coverage?.health?.failed;
  const storage = coverage?.health?.storage_bytes;
  const nonPrivate = items.filter((s) => s.visibility !== 'private').length;
  const staleSources = (coverage?.source_health ?? []).filter((x) =>
    (x.files_changed > 0 && x.zero_streak_days >= 2)
    || (!!x.reason && /不存在|失败|不支持|不可读/.test(x.reason)),
  );

  const copyText = async (text: string, label: string) => {
    if (!text.trim()) { setNotice(`${label}为空`); return; }
    try {
      await navigator.clipboard.writeText(text);
      setNotice(`${label}已复制（${text.length.toLocaleString('zh-CN')} 字符）`);
    } catch {
      setNotice(`复制失败：浏览器未授权剪贴板，请手动全选${label}`);
    }
  };

  useEffect(() => {
    if (!backfill?.running) return;
    let stopped = false;
    let timer: number | undefined;
    const tick = async () => {
      try {
        const r = await getSessionBackfillStatus();
        if (stopped) return;
        if (r.ok && r.status) {
          setBackfill(r.status);
          if (!r.status.running) {
            setNotice(r.status.error
              ? `会话回填失败：${r.status.error}`
              : `会话回填完成：新增/更新 ${r.status.sessionsCreated} / ${r.status.sessionsUpdated} 个会话，补入 ${r.status.turns} 轮`);
            await loadList(selectedId);
            return;
          }
        }
      } catch {
        // 下次轮询继续；不把瞬时 IPC 失败当成回填失败
      }
      timer = window.setTimeout(() => void tick(), 1000);
    };
    void tick();
    return () => { stopped = true; if (timer) window.clearTimeout(timer); };
  }, [backfill?.running, loadList, selectedId]);

  const onBackfill = async () => {
    if (backfill?.running) return;
    setBusy('backfill');
    setNotice('正在回填历史会话：只补会话轮次，不改记忆库。');
    try {
      const r = await startSessionBackfill();
      if (!r.ok) throw new Error(r.error || '会话回填启动失败');
      setBackfill(r.status ?? { running: true, done: false, rounds: 0, turns: 0, sessionsCreated: 0, sessionsUpdated: 0, skipped: [] });
    } catch (e) {
      setError(hostErrorMessage(e));
    } finally {
      setBusy('');
    }
  };

  const onShare = async (next: 'private' | 'project' | 'team') => {
    if (!selected) return;
    if (!canEdit) { setNotice('只有会话所有者或管理员可以修改共享范围'); return; }
    if (next === selected.visibility) return;
    setBusy('share');
    setNotice('');
    try {
      const r = await shareSession(selected.session_id, { visibility: next });
      if (!r.ok) throw new Error(r.error || '共享设置失败');
      setNotice(next === 'private' ? '已改为私有；历史共享内容不追溯撤回' : `已改为${VIS_TEXT[next]}`);
      await loadList(selected.session_id);
    } catch (e) {
      setError(hostErrorMessage(e));
    } finally {
      setBusy('');
    }
  };

  const onSummarize = async () => {
    if (!selected) return;
    if (!canEdit) { setNotice('只有会话所有者或管理员可以重新总结'); return; }
    setBusy('summary');
    setNotice('');
    try {
      const r = await summarizeSession(selected.session_id, true);
      if (!r.ok) throw new Error(r.error || '重新总结失败');
      const src = r.result?.source;
      setNotice(src === 'llm'
        ? '已用本机模型重新总结'
        : src === 'heuristic'
          ? '模型不可用，已按规则重新总结'
          : `已重新总结（来源 ${src ?? '未标注'}）`);
      await loadList(selected.session_id);
      await loadDetail(selected.session_id);
    } catch (e) {
      setError(hostErrorMessage(e));
    } finally {
      setBusy('');
    }
  };

  const onExportPack = async () => {
    const password = window.prompt('设置会话包口令（至少 8 位；导入时需同一口令）');
    if (!password) return;
    setBusy('export');
    setError('');
    setNotice('');
    try {
      const r = await exportSessionPack({
        project_id: selected?.project_id || project || 'P1',
        ...(selected ? { session_ids: [selected.session_id] } : {}),
        password,
      });
      if (!r.ok || !r.json || !r.filename) throw new Error(r.error || '导出会话包失败');
      const blob = new Blob([r.json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = r.filename;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setNotice(`已导出 ${r.sessions ?? 0} 个会话 / ${r.turns ?? 0} 轮（加密包 ${fmtBytes(r.bytes)}）`);
    } catch (e) {
      setError(hostErrorMessage(e));
    } finally {
      setBusy('');
    }
  };

  const onImportFile = async (file: File | null | undefined) => {
    if (!file) return;
    const password = window.prompt('输入会话包口令');
    if (!password) return;
    setBusy('import');
    setError('');
    setNotice('');
    try {
      const raw = await file.text();
      const r = await importSessionPack(raw, password);
      if (!r.ok) throw new Error(r.error || '导入会话包失败');
      setNotice(`已导入 ${r.imported ?? 0} 个新会话，合并 ${r.merged ?? 0} 个，跳过 ${r.skipped ?? 0} 个；新增 ${r.turns_imported ?? 0} 轮`);
      if (r.warnings?.length) setNotice(`导入完成，告警：${r.warnings.slice(0, 3).join('；')}`);
      await loadList();
    } catch (e) {
      setError(hostErrorMessage(e));
    } finally {
      setBusy('');
      if (importRef.current) importRef.current.value = '';
    }
  };

  const onForget = async () => {
    if (!selected) return;
    if (!canEdit) { setNotice('只有会话所有者或管理员可以遗忘会话'); return; }
    if (!window.confirm('遗忘后该会话的轮次与摘要将被删除且不可恢复；确认继续？')) return;
    setBusy('forget');
    setError('');
    setNotice('');
    try {
      const r = await forgetSession(selected.session_id);
      if (!r.ok) throw new Error(r.error || '遗忘会话失败');
      setNotice(r.already_forgotten
        ? '该会话此前已遗忘，无需重复操作'
        : `已遗忘会话，删除 ${r.turns_deleted ?? 0} 条脱敏轮次`);
      await loadList();
    } catch (e) {
      setError(hostErrorMessage(e));
    } finally {
      setBusy('');
    }
  };

  const openMemory = async (memId?: string) => {
    if (memId) await copyText(memId, '记忆 ID');
    requestShellView('memory');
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

  return (
    <div className="sessions-page" data-testid="sessions-page">
      <header className="sp-head">
        <div>
          <div className="sp-kicker">跨 Agent</div>
          <h1>会话交接</h1>
          <p>查看脱敏摘要与交接包；原文走记忆库 L0 解锁。</p>
        </div>
        <div className="sp-health">
          <span className={`sp-dot ${coverage?.collector?.running ? 'ok' : 'warn'}`} />
          <b>{coverage?.collector?.running ? '采集器运行中' : coverage?.ok ? '采集器已停止' : '采集器状态未知'}</b>
          <span>{coverage?.health ? `${coverage.health.sessions} 会话 / ${coverage.health.turns} 轮次` : '未取数'}</span>
          <button className="sp-btn ghost" type="button" onClick={() => setCoverageOpen(true)}>采集覆盖</button>
          <button className="sp-btn ghost" type="button" disabled={!!busy || backfill?.running} onClick={() => void onBackfill()}>
            {backfill?.running ? '回填中…' : '回填历史'}
          </button>
          <button className="sp-btn ghost" type="button" disabled={!!busy} onClick={() => void onExportPack()}>
            {busy === 'export' ? '导出中…' : '导出会话包'}
          </button>
          <button className="sp-btn ghost" type="button" disabled={!!busy} onClick={() => importRef.current?.click()}>
            {busy === 'import' ? '导入中…' : '导入会话包'}
          </button>
          <input
            ref={importRef}
            type="file"
            accept=".json,.memsession.json,application/json"
            style={{ display: 'none' }}
            data-testid="session-import-file"
            onChange={(e) => void onImportFile(e.target.files?.[0])}
          />
          <button className="sp-btn ghost" type="button" disabled={loading} onClick={() => void loadList(selectedId)}>刷新</button>
        </div>
      </header>

      <div className="sp-metrics" data-testid="sessions-coverage">
        <div>
          <span>采集源</span>
          <b>{loading && !coverage ? '读取中' : coverage?.sources ? `${coverage.sources.enabled} / ${coverage.sources.total}` : '未取数'}</b>
          <em>{coverage?.sources ? '已发现 / 配置' : '等待采集器'}</em>
        </div>
        <div>
          <span>待总结</span>
          <b>{loading && !coverage ? '读取中' : pending ?? '未取数'}</b>
          <em>会话</em>
        </div>
        <div>
          <span>异常会话</span>
          <b>{loading && !coverage ? '读取中' : failed ?? '未取数'}</b>
          <em>会话</em>
        </div>
        <div>
          <span>最近采集</span>
          <b>{coverage?.collector?.last ? fmtShortTime(coverage.collector.last.ts) : loading ? '读取中' : '未取数'}</b>
          <em>{coverage?.collector?.last
            ? `写入 ${coverage.collector.last.written}${coverage.collector.last.failed ? ` · 失败 ${coverage.collector.last.failed}` : ''}`
            : '等待首轮'}</em>
        </div>
        <div>
          <span>存储占用</span>
          <b>{loading && !coverage ? '读取中' : fmtBytes(storage)}</b>
          <em>同库</em>
        </div>
        <div>
          <span>可交接</span>
          <b>{total}</b>
          <em>{`当前筛选${nonPrivate ? ` · 非私有 ${nonPrivate}` : ''}`}</em>
        </div>
      </div>

      {staleSources.length > 0 ? (
        <div className="sp-alert bad" role="status" data-testid="session-source-health-warning">
          采集源健康告警：
          {staleSources.slice(0, 3).map((x) => (
            <span key={x.agent}>
              {x.agent}（{x.files_changed > 0 && x.zero_streak_days >= 2
                ? `连续 ${x.zero_streak_days} 天 0 新增；文件有变化`
                : x.reason}）
            </span>
          )).join('、')}
          {staleSources.length > 3 ? ` 等 ${staleSources.length} 个源` : ''}
        </div>
      ) : null}
      {error ? <div className="sp-alert bad" role="alert">{error}</div> : null}
      {notice ? <div className="sp-alert info" role="status">{notice}</div> : null}

      <div className="sp-toolbar">
        <input
          className="sp-input"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="按标题 / 来源会话 ID 过滤"
          aria-label="搜索会话"
        />
        <select className="sp-select" value={agent} onChange={(e) => setAgent(e.target.value)} aria-label="按 Agent 筛选">
          <option value="">全部 Agent</option>
          {filterAgents.map((a) => <option key={a.agent} value={a.agent}>{a.agent}（{a.sessions}）</option>)}
        </select>
        <select className="sp-select" value={project} onChange={(e) => setProject(e.target.value)} aria-label="按项目筛选">
          <option value="">全部项目</option>
          {projectOptions.map(([id, n]) => <option key={id} value={id}>{id}（{n}）</option>)}
        </select>
        <select className="sp-select" value={sinceDays} onChange={(e) => setSinceDays(e.target.value)} aria-label="按时间筛选">
          <option value="">全部时间</option>
          {Object.entries(SINCE_TEXT).map(([v, label]) => <option key={v} value={v}>{label}</option>)}
        </select>
        <select className="sp-select" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="按状态筛选">
          <option value="">全部状态</option>
          <option value="active">进行中</option>
          <option value="idle">空闲</option>
          <option value="closed">已结束</option>
          <option value="error">异常</option>
        </select>
        <select className="sp-select" value={visibility} onChange={(e) => setVisibility(e.target.value)} aria-label="按共享范围筛选">
          <option value="">全部共享范围</option>
          <option value="private">私有</option>
          <option value="project">项目共享</option>
          <option value="team">团队共享</option>
        </select>
      </div>

      <div ref={gridRef} className={`sp-grid${focusDetail ? ' sp-focus-detail' : ''}`}>
        <section className="sp-list" aria-label="会话列表">
          <div className="sp-list-hd"><b>会话</b><span>{loading ? '读取中…' : `${items.length} / ${total}`}</span></div>
          {items.length === 0 && !loading ? (
            <div className="sp-empty">
              <b>未发现可交接会话</b>
              <span>{query || agent || project || status || visibility || sinceDays ? '当前筛选无结果，清空筛选重试。' : '未扫描到来源；请先到接入页确认。'}</span>
            </div>
          ) : null}
          <div className="sp-list-body">
            {items.map((s) => {
              const counts = summaryCounts(s);
              const excerpt = summaryExcerpt(s, 140);
              const title = sessionTitle(s);
              return (
                <button
                  key={s.session_id}
                  type="button"
                  className={`sp-item ${s.session_id === selectedId ? 'selected' : ''}`}
                  onClick={() => {
                    setSelectedId(s.session_id);
                    if (window.innerWidth <= 700) setFocusDetail(true);
                  }}
                  data-testid={`session-item-${s.session_id}`}
                >
                  <div className="sp-item-top">
                    <span className={`sp-status ${statusClass(s)}`}>{STATUS_TEXT[s.status] ?? s.status}</span>
                    <span className="sp-agent">{s.source_agent}</span>
                    <span className="sp-when">{fmtTime(s.last_activity_at)}</span>
                  </div>
                  <div className="sp-item-title" title={title}>{title}</div>
                  {excerpt && excerpt !== title ? <div className="sp-item-excerpt">{excerpt}</div> : null}
                  <div className="sp-item-sub">
                    <span>{s.turn_count} 轮</span>
                    <span>{VIS_TEXT[s.visibility] ?? s.visibility}</span>
                    {counts ? <span>决定 {counts.decisions} / 待办 {counts.actions}</span> : <span className="sp-warn-text">未总结</span>}
                    {s.summary_source === 'heuristic' ? <span>规则摘要</span> : null}
                    {s.pinned ? <span>置顶</span> : null}
                  </div>
                </button>
              );
            })}
          </div>
        </section>

        <section className="sp-detail" data-testid="session-detail">
          {!selected ? (
            <div className="sp-empty tall">
              <b>选择左侧会话</b>
              <span>查看摘要、交接包与开场提示词。</span>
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
                  <h2 title={sessionTitle(selected)}>{sessionTitle(selected)}</h2>
                  <div className="sp-detail-sub">
                    <span>{selected.turn_count} 轮（用户 {selected.user_turn_count} / 助手 {selected.assistant_turn_count}）</span>
                    <span>最近活动 {fmtTime(selected.last_activity_at)}</span>
                    <span className="mono">{selected.session_id}</span>
                  </div>
                </div>
                <div className="sp-actions">
                  {focusDetail ? (
                    <button
                      className="sp-btn ghost sp-back"
                      type="button"
                      onClick={() => {
                        setFocusDetail(false);
                        requestAnimationFrame(() => gridRef.current?.scrollTo({ top: 0 }));
                      }}
                    >返回列表</button>
                  ) : null}
                  {canEdit ? (
                    <button className="sp-btn" type="button" disabled={!!busy} onClick={() => void onSummarize()}>
                      {busy === 'summary' ? '总结中…' : '重新总结'}
                    </button>
                  ) : null}
                  {canEdit ? (
                    <button className="sp-btn ghost" type="button" disabled={!!busy} onClick={() => void onForget()}>
                      {busy === 'forget' ? '遗忘中…' : '遗忘会话'}
                    </button>
                  ) : null}
                  {canEdit && selected.visibility !== 'project' ? (
                    <button className="sp-btn" type="button" disabled={!!busy} onClick={() => void onShare('project')}>共享到项目</button>
                  ) : null}
                  {canEdit && selected.visibility !== 'team' ? (
                    <button className="sp-btn" type="button" disabled={!!busy} onClick={() => void onShare('team')}>共享到团队</button>
                  ) : null}
                  {canEdit && selected.visibility !== 'private' ? (
                    <button className="sp-btn ghost" type="button" disabled={!!busy} onClick={() => void onShare('private')}>设为私有</button>
                  ) : null}
                  {canEdit ? (
                    <button className="sp-btn ghost" type="button" onClick={() => requestShellView('memory')} title="仅所有者/管理员；到记忆库按 L0 解锁">查看原文</button>
                  ) : (
                    <span className="sp-readonly">只读</span>
                  )}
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
                  {pack ? `约 ${pack.token_estimate.toLocaleString('zh-CN')} tokens · 证据 ${pack.evidence.length} · 省略 ${pack.omitted.length}` : '交接包未取到'}
                </span>
                <button className="sp-btn primary" type="button" disabled={!pack} onClick={() => void copyText(pack?.markdown ?? '', '交接包')}>复制交接包</button>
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
                    {pack?.project_snapshot ? (
                      <div className="sp-evidence-block" data-testid="project-snapshot-card">
                        <h3>项目背景卡 <span className="sp-token">v{pack.project_snapshot.schema_version ?? 1} · {fmtTime(pack.project_snapshot.generated_at)}</span></h3>
                        <p>{pack.project_snapshot.background?.[0]?.content || '未提取到项目背景'}</p>
                        <div className="sp-summary-grid">
                          <div><b>约束</b><span>{pack.project_snapshot.constraints?.length ? pack.project_snapshot.constraints.join('；') : '未记录'}</span></div>
                          <div><b>踩坑</b><span>{pack.project_snapshot.pitfalls?.length ? pack.project_snapshot.pitfalls.join('；') : '未记录'}</span></div>
                          <div><b>待办</b><span>{pack.project_snapshot.open_tasks?.length ? pack.project_snapshot.open_tasks.join('；') : '未记录'}</span></div>
                          <div><b>关键文件</b><span>{pack.project_snapshot.key_files?.length ? pack.project_snapshot.key_files.map((f) => f.path).join('、') : '未记录'}</span></div>
                        </div>
                      </div>
                    ) : null}
                    {summary ? (
                      <>
                        <div className="sp-summary-lead">
                          <div>
                            <h3>目标</h3>
                            <p>{summary.goal || '未记录'}</p>
                          </div>
                          <div>
                            <h3>背景</h3>
                            {summary.background.length ? (
                              summary.background.map((b, i) => <p key={i}>{b}</p>)
                            ) : <p className="sp-muted">未记录</p>}
                          </div>
                        </div>
                        <div className="sp-summary-grid">
                          <div><h3>决定</h3>{summary.decisions.length ? summary.decisions.map((d, i) => <div key={i} className="sp-line">{d.text}{d.rationale ? <em>{d.rationale}</em> : null}</div>) : <span className="sp-muted">未记录</span>}</div>
                          <div><h3>待办</h3>{summary.next_actions?.length ? summary.next_actions.map((d, i) => <div key={i} className="sp-line">{d.text}{d.owner ? <em>负责人 {d.owner}</em> : null}</div>) : <span className="sp-muted">未记录</span>}</div>
                          <div><h3>待确认</h3>{summary.open_questions?.length ? summary.open_questions.map((q, i) => <div key={i} className="sp-line">{q}</div>) : <span className="sp-muted">未记录</span>}</div>
                          <div><h3>关键文件</h3>{summary.key_files?.length ? summary.key_files.map((f, i) => <div key={i} className="sp-line mono">{f.path}{f.why ? <em>{f.why}</em> : null}</div>) : <span className="sp-muted">未记录</span>}</div>
                          <div><h3>约束</h3>{summary.constraints?.length ? summary.constraints.map((c, i) => <div key={i} className="sp-line">{c}</div>) : <span className="sp-muted">未记录</span>}</div>
                          <div><h3>踩坑</h3>{summary.pitfalls?.length ? summary.pitfalls.map((p, i) => <div key={i} className="sp-line">{p}</div>) : <span className="sp-muted">未记录</span>}</div>
                        </div>
                        {pack?.evidence?.length ? (
                          <div className="sp-evidence-block">
                            <h3>证据</h3>
                            <div className="sp-evidence">
                              {pack.evidence.slice(0, 3).map((e) => (
                                <div key={e.id} className="sp-ev">
                                  <b>[{e.id}]</b>
                                  <span>{e.quote}</span>
                                </div>
                              ))}
                            </div>
                          </div>
                        ) : null}
                        <div className="sp-linked">
                          <h3>关联记忆</h3>
                          {linkedMemories.length ? linkedMemories.map((id) => (
                            <button key={id} type="button" className="sp-mem" onClick={() => void openMemory(id)} title="复制 ID 并打开记忆库">
                              {id}
                            </button>
                          )) : <span className="sp-muted">未关联记忆</span>}
                        </div>
                      </>
                    ) : <p className="sp-muted">未总结；可点「重新总结」。</p>}
                    <div className="sp-badges">
                      <span>来源：{selected.summary_source === 'none' ? '未总结' : selected.summary_source === 'heuristic' ? '规则（无 LLM）' : '模型'}</span>
                      {selected.summary_model ? <span>模型：{selected.summary_model}</span> : null}
                      {selected.summary_at ? <span>时间：{fmtTime(selected.summary_at)}</span> : null}
                      {typeof selected.summary_confidence === 'number' ? <span>置信：{selected.summary_confidence.toFixed(2)}</span> : null}
                    </div>
                  </div>
                )}

                {tab === 'pack' && (
                  <div className="sp-pack">
                    {!pack ? <p className="sp-muted">交接包未取到。</p> : (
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
                    {detail?.turns_hidden ? <p className="sp-muted">当前账号看不到该共享范围下的正文。</p> : null}
                    {(detail?.turns?.length ?? 0) === 0 ? <p className="sp-muted">未发现轮次。</p> : null}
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
                      <div className="sp-muted">仅展示前 {detail?.turns?.length} / {detail?.total_turns} 轮。</div>
                    ) : null}
                    <p className="sp-muted">仅脱敏 L1；原文走记忆库 L0。</p>
                  </div>
                )}
              </div>
            </>
          )}
        </section>
      </div>

      <footer className="sp-foot">
        <span>共享只改可见性；轮次为脱敏 L1，原文走记忆库 L0。</span>
        <span>不把来源会话文件复制进本库。</span>
      </footer>

      {coverageOpen ? (
        <div className="sp-drawer-mask" role="presentation" onClick={() => setCoverageOpen(false)}>
          <aside className="sp-drawer" role="dialog" aria-label="Agent 采集覆盖" onClick={(e) => e.stopPropagation()}>
            <div className="sp-drawer-hd">
              <b>Agent 采集覆盖</b>
              <button className="sp-btn ghost" type="button" onClick={() => setCoverageOpen(false)}>关闭</button>
            </div>
            {agents.length === 0 ? <p className="sp-muted">未取数。</p> : agents.map((a) => {
              const usable = !a.state || a.state === 'collecting' || a.state === 'idle';
              const label = a.state === 'unsupported' ? '不可读'
                : a.state === 'no_store' ? '无会话文件'
                  : a.state === 'idle' ? '已适配 · 暂无会话'
                    : a.enabled === false ? '目录缺失' : '已发现';
              return (
                <div key={a.agent} className="sp-agent-row">
                  <div className="sp-agent-name">
                    <b>{a.agent}</b>
                    <span className={usable ? 'sp-muted' : 'sp-bad-text'}>{label}</span>
                  </div>
                  <div className="sp-agent-meta">
                    {usable
                      ? `${a.sessions} 会话 · ${a.turns} 轮次 · 最近 ${fmtTime(a.last_activity_at)}`
                      : a.reason || '未登记原因'}
                  </div>
                  <div className="sp-agent-path mono">{a.source_path || '源路径未取数'}</div>
                </div>
              );
            })}
            <div className="sp-backfill">
              <div className="sp-agent-name"><b>历史会话回填</b><span className={backfill?.error ? 'sp-bad-text' : 'sp-muted'}>
                {backfill?.error ? `失败：${backfill.error}` : backfill?.running
                  ? `运行中 · 第 ${backfill.rounds} 轮 · ${backfill.turns} 轮`
                  : backfill?.done ? `已完成 · ${backfill.sessionsCreated} 新会话 / ${backfill.turns} 轮`
                    : '未运行'}
              </span></div>
              <div className="sp-agent-meta">只补 session_turns，不产记忆、不碰采集游标；L0 锁定时也可运行。</div>
              <button className="sp-btn" type="button" disabled={!!busy || backfill?.running} onClick={() => void onBackfill()}>
                {backfill?.running ? '回填中…' : '开始回填历史会话'}
              </button>
            </div>
            <div className="sp-drawer-foot">
              <span className="sp-muted">启用/停用请到 Agent 接入页。</span>
              <button className="sp-btn" type="button" onClick={() => requestShellView('agent')}>去 Agent 接入</button>
            </div>
          </aside>
        </div>
      ) : null}
    </div>
  );
}

export default SessionsPage;