// 批次62 · 参数页「硬前置召回」卡片：A 宿主钩子 / B 内置 LLM 网关 / C MCP 内核门禁。
// UI 严格对齐 design/ui/硬前置召回开关_原型.html（结构、class、文案、二选一「启用 / 不启用」交互）。
//
// 一块必须说清的事：徽标与状态行显示的是**主进程回执的真值**（宿主配置里是否真有钩子 / 网关端口是否真在跑 /
// 门禁当前求值结果），二选一按钮显示的是**草稿意图**。两者不一致时状态行明说「有未保存改动」，
// 绝不让「点了启用」看起来等于「已经启用」。
import { useCallback, useEffect, useRef, useState } from 'react';
import { useSessionContext } from '../shared/session.ts';
import type { RecallHardConfig } from '../../shared/recallHardConfig.ts';
import {
  recallHardAvailable, recallHardSet, recallHardState, type RecallHardStateView,
} from './recallHard.ts';
import './recallHard.css';

interface Draft {
  a_hook: boolean;
  b_gateway: boolean;
  b_upstream: string;
  c_strict_gate: boolean;
}

const toDraft = (c: RecallHardConfig): Draft => ({
  a_hook: c.a_hook, b_gateway: c.b_gateway, b_upstream: c.b_upstream, c_strict_gate: c.c_strict_gate,
});

const sameDraft = (a: Draft, b: Draft): boolean =>
  a.a_hook === b.a_hook && a.b_gateway === b.b_gateway
  && a.b_upstream.trim() === b.b_upstream.trim() && a.c_strict_gate === b.c_strict_gate;

function LayerPick(props: {
  label: string;
  on: boolean;
  disabled: boolean;
  testId: string;
  onPick: (on: boolean) => void;
}) {
  const { label, on, disabled, testId, onPick } = props;
  return (
    <span className="rh-pick" role="radiogroup" aria-label={label} data-testid={testId}>
      <button
        type="button"
        className={`rh-choice${on ? ' active' : ''}`}
        data-value="on"
        aria-pressed={on}
        disabled={disabled}
        onClick={() => onPick(true)}
      >
        启用
      </button>
      <button
        type="button"
        className={`rh-choice${on ? '' : ' active'}`}
        data-value="off"
        aria-pressed={!on}
        disabled={disabled}
        onClick={() => onPick(false)}
      >
        不启用
      </button>
    </span>
  );
}

const stCls = (on: boolean): string => `rh-st${on ? ' on' : ' idle'}`;
const stTxt = (on: boolean): string => (on ? '已启用' : '未启用');

/** 失败原因枚举 → 人话；UI 铁律：不显示英文枚举/原始 JSON。 */
const FAIL_REASON_ZH: Record<string, string> = {
  empty_input: '没收到提问内容',
  bad_event: '收到的事件格式不对',
  loopback_guard: '服务地址不是本机，出于安全未召回',
  token_missing: '本机令牌缺失',
  rpc_error: '记忆服务没响应（可能未启动）',
  bad_response: '记忆服务返回了无法识别的结果',
  unknown: '原因未知',
};

/** 最近一次钩子执行 → 角标文案 + 样式 + 悬停详情；null=尚无记录（不显示角标）。 */
function lastRunBadge(run: RecallHardStateView['a']['lastRun']): { text: string; cls: string; title: string } | null {
  if (!run) return null;
  const when = new Date(run.at);
  const time = Number.isNaN(when.getTime()) ? run.at : when.toLocaleString('zh-CN', { hour12: false });
  if (run.status === 'ok') {
    return {
      text: `本轮已召回 ${run.hits} 条`,
      cls: 'on',
      title: `最近一次强制召回成功：注入 ${run.hits} 条记忆 · ${time}`,
    };
  }
  if (run.status === 'empty') {
    return {
      text: '本轮零命中',
      cls: 'idle',
      title: `最近一次强制召回成功，但没有命中记忆（新项目属正常）· ${time}`,
    };
  }
  return {
    text: '最近召回失败',
    cls: 'bad',
    title: `最近一次强制召回失败：${FAIL_REASON_ZH[run.reason ?? 'unknown'] ?? FAIL_REASON_ZH.unknown} · ${time}。不影响提问，本轮回答未使用记忆库。`,
  };
}

export function RecallHardCard() {
  const { role } = useSessionContext();
  const isAdmin = role === 'admin';
  // 2026-11-16 权限下放：A 宿主钩子 / C 内核门禁 成员也能配；B（网关+上游凭据）仍需管理员。
  // 判定与主进程共用 shared/recallHardConfig 的 MEMBER_EDITABLE_KEYS，避免「界面能点、后端拒绝」。
  const canEditAC = isAdmin || role === 'member';
  const available = recallHardAvailable();
  const [state, setState] = useState<RecallHardStateView | null>(null);
  const [service, setService] = useState<'checking' | 'online' | 'offline'>('checking');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  // 用户在草稿里的编辑：刷新回填不得顶掉正在改的值
  const touched = useRef(false);

  const refresh = useCallback(async () => {
    if (!available) return;
    const r = await recallHardState();
    if (!r.state) { setErr(r.error ?? '读不到硬前置召回状态'); return; }
    setState(r.state);
    setErr(r.ok ? null : (r.error ?? null));
    if (!touched.current) setDraft(toDraft(r.state.config));
  }, [available]);

  useEffect(() => { void refresh(); }, [refresh]);

  // 8204 只做端口可达探测：no-cors + 超时，不读内容、不把 403 当离线。
  useEffect(() => {
    if (!available) return;
    let alive = true;
    const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctl ? setTimeout(() => ctl.abort(), 1500) : null;
    fetch('http://127.0.0.1:8204/mcp', { method: 'GET', mode: 'no-cors', cache: 'no-store', signal: ctl?.signal })
      .then(() => { if (alive) setService('online'); })
      .catch(() => { if (alive) setService('offline'); })
      .finally(() => { if (timer) clearTimeout(timer); });
    return () => { alive = false; if (timer) clearTimeout(timer); ctl?.abort(); };
  }, [available]);

  const saved = state ? toDraft(state.config) : null;
  const dirty = Boolean(draft && saved && !sameDraft(draft, saved));

  const pick = (key: keyof Draft, on: boolean) => {
    if (!draft || busy) return;
    if (key === 'b_gateway' && on && !draft.b_upstream.trim()) {
      setErr(null);
      setMsg('请先填写上游地址再启用 B');
      return;
    }
    touched.current = true;
    setMsg(null);
    setDraft({ ...draft, [key]: on } as Draft);
  };

  const onUpstream = (v: string) => {
    if (!draft) return;
    touched.current = true;
    setMsg(null);
    setDraft({ ...draft, b_upstream: v });
  };

  const save = async () => {
    if (!draft || !saved || busy) return;
    const patch: Partial<RecallHardConfig> = {};
    if (draft.a_hook !== saved.a_hook) patch.a_hook = draft.a_hook;
    if (draft.b_gateway !== saved.b_gateway) patch.b_gateway = draft.b_gateway;
    if (draft.b_upstream.trim() !== saved.b_upstream.trim()) patch.b_upstream = draft.b_upstream.trim();
    if (draft.c_strict_gate !== saved.c_strict_gate) patch.c_strict_gate = draft.c_strict_gate;
    if (Object.keys(patch).length === 0) { setMsg('没有改动'); return; }

    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      const r = await recallHardSet(patch);
      if (r.state) setState(r.state);
      if (!r.ok) { setErr(r.error ?? '保存失败'); return; }
      touched.current = false;
      if (r.state) setDraft(toDraft(r.state.config));
      setMsg(`已保存并生效：A=${r.state?.a.installed ? '启用' : '不启用'} · B=${r.state?.b.running ? '启用' : '不启用'} · C=${r.state?.c.effective ? '启用' : '不启用'}`);
    } finally {
      setBusy(false);
    }
  };

  const copyBaseUrl = async () => {
    const url = state?.b.baseUrl ?? '';
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      setMsg('已复制接入地址');
    } catch {
      setMsg(`接入地址：${url}`);
    }
  };

  if (!available) {
    const layers = [
      ['A 宿主钩子', '写宿主前提钩子；需桌面端'],
      ['B LLM 网关', '起本机回环网关并转发上游；需管理员凭据'],
      ['C MCP 内核门禁', '按项目强制召回；改内核门禁'],
    ];
    return (
      <div className="card rh-card" data-testid="recall-hard-card">
        <div className="rh-h">硬前置召回<span className="rh-ref">A 宿主钩子 / B LLM 网关 / C MCP 内核门禁</span></div>
        {layers.map(([name, desc]) => (
          <div className="rh-layer" key={name}>
            <div className="rh-head"><span className="rh-name">{name}</span><span className="rh-st idle">未接入</span></div>
            <div className="rh-desc">{desc}</div>
          </div>
        ))}
        <div className="rh-line" data-testid="recall-hard-unavailable">
          浏览器模式无桌面主进程，A/B/C 不可改。
        </div>
      </div>
    );
  }

  const d = draft;
  const enabledCount = d ? [d.a_hook, d.b_gateway, d.c_strict_gate].filter(Boolean).length : 0;

  return (
    <div className="card rh-card" data-testid="recall-hard-card">
      <div className="rh-h rh-statusline">
        <span className="rh-ref">A 宿主钩子 / B LLM 网关 / C MCP 门禁 · 独立保存</span>
        <span className={`rh-svc ${service}`}>{service === 'checking' ? '8204 检测中' : service === 'online' ? '8204 在线' : '8204 离线'}</span>
      </div>
      {!state && <div className="note" data-testid="recall-hard-loading">正在读取本机真实状态…</div>}

      {state && d && (
        <>
          {/* A · 宿主钩子 */}
          <div className="rh-layer" data-testid="rh-a">
            <div className="rh-head">
              <span className="rh-name">A · 宿主钩子</span>
              <span className={stCls(state.a.installed)} data-testid="rh-a-st">{stTxt(state.a.installed)}</span>
              {(() => {
                const badge = lastRunBadge(state.a.lastRun);
                return badge ? (
                  <span
                    className={`rh-st rh-lastrun ${badge.cls}`}
                    data-testid="rh-a-lastrun"
                    title={badge.title}
                  >
                    {badge.text}
                  </span>
                ) : null;
              })()}
            </div>
            <div className="rh-desc">每轮注入上下文；需重启宿主。</div>
            <div className="rh-foot">
              <LayerPick label="A 宿主钩子" testId="rh-a-pick" on={d.a_hook} disabled={!canEditAC || busy} onPick={(on) => pick('a_hook', on)} />
              <span className="rh-state" data-testid="rh-a-state" title={state.a.note}>
                {state.a.note.split(' · 路径 ')[0]}
              </span>
            </div>
            {!state.a.scriptExists && (
              <div className="rh-warn" data-testid="rh-a-script-missing">
                钩子脚本不存在，启用会被拒绝：<code>{state.a.hookScript}</code>
              </div>
            )}
            {state.a.overwritten ? (
              <div className="rh-warn" data-testid="rh-a-overwritten">
                宿主又把配置改回去了。请完全退出宿主，保存并生效后再启动宿主确认。
              </div>
            ) : (state.a.installed && state.a.installedPath
              && state.a.installedPath.replace(/\\/g, '/').toLowerCase() !== state.a.hookScript.replace(/\\/g, '/').toLowerCase() && (
              <div className="rh-warn" data-testid="rh-a-path-mismatch">
                路径与宿主脚本不符；保存后会重写为 <code>{state.a.hookScript}</code>，重启宿主生效。
              </div>
            ))}
            {state.a.needsRestart && (
              <div className="rh-warn" data-testid="rh-a-restart">
                已写入；hooks 不热加载，请重启宿主。
              </div>
            )}
          </div>

          {/* B · LLM 网关 */}
          <div className="rh-layer" data-testid="rh-b">
            <div className="rh-head">
              <span className="rh-name">B · LLM 网关</span>
              <span className={stCls(state.b.running)} data-testid="rh-b-st">{stTxt(state.b.running)}</span>
            </div>
            <div className="rh-desc">本机反代；客户端指向下方地址。</div>
            {!isAdmin && (
              <div className="note" data-testid="rh-b-need-admin">
                B 需管理员：本机端口将转发上游。
              </div>
            )}
            <div className="rh-foot">
              <LayerPick label="B LLM 网关" testId="rh-b-pick" on={d.b_gateway} disabled={!isAdmin || busy} onPick={(on) => pick('b_gateway', on)} />
              <span className="rh-state" data-testid="rh-b-state">
                {state.b.running ? `网关运行中 · 监听端口 ${state.b.port}` : `网关未运行 · 监听端口 ${state.b.port}`}
              </span>
            </div>
            <div className={`rh-extra${d.b_gateway ? '' : ' off'}`} data-testid="rh-b-extra">
              <div className="row">
                <label htmlFor="rh-upstream">上游地址</label>
                <input
                  id="rh-upstream"
                  type="text"
                  className="rh-upstream"
                  placeholder="https://api.example.com"
                  value={d.b_upstream}
                  disabled={!isAdmin || busy || !d.b_gateway}
                  onChange={(e) => onUpstream(e.target.value)}
                  data-testid="rh-upstream"
                />
                <span className="dim">必填；密钥透传不落盘</span>
              </div>
              <div className="row">
                <label>接入地址</label>
                <code className="rh-epi" data-testid="rh-baseurl">{state.b.baseUrl}</code>
                <button type="button" className="btn" onClick={() => void copyBaseUrl()} data-testid="rh-copy">复制</button>
                <span className="dim">把客户端 base_url 指向这里</span>
              </div>
            </div>
            {state.b.error && <div className="rh-err" data-testid="rh-b-error">{state.b.error}</div>}
          </div>

          {/* C · MCP 内核门禁 */}
          <div className="rh-layer" data-testid="rh-c">
            <div className="rh-head">
              <span className="rh-name">C · MCP 内核门禁</span>
              <span className={stCls(state.c.effective)} data-testid="rh-c-st">{stTxt(state.c.effective)}</span>
            </div>
            <div className="rh-desc">未先召回即硬拦其它工具。</div>
            <div className="rh-foot">
              <LayerPick label="C MCP 内核门禁" testId="rh-c-pick" on={d.c_strict_gate} disabled={!canEditAC || busy} onPick={(on) => pick('c_strict_gate', on)} />
              <span className="rh-state" data-testid="rh-c-state">
                {state.c.effective ? '严格门禁 · 未召回即拦全部工具' : '旧行为 · 仅拦写入/治理工具'}
              </span>
            </div>
            {state.c.effective !== state.c.enabled && (
              <div className="rh-warn" data-testid="rh-c-lag">
                意图与生效不一致（当前{d.c_strict_gate ? '关闭' : '开启'}）；请保存或刷新。
              </div>
            )}
          </div>

          <div className="row" style={{ justifyContent: 'space-between', marginTop: 10 }}>
            <span className="rh-state" data-testid="rh-summary">
              已启用 {enabledCount} / 3 层{dirty ? ' · 有未保存改动' : ''}
            </span>
            <span className="row" style={{ margin: 0 }}>
              <button type="button" className="btn" onClick={() => void refresh()} disabled={busy} data-testid="rh-refresh">刷新</button>
              <button type="button" className="btn primary" onClick={() => void save()} disabled={!canEditAC || busy || !dirty} data-testid="rh-save">
                保存并生效
              </button>
            </span>
          </div>

          {!canEditAC && (
            <div className="note" data-testid="rh-need-admin">
              需管理员：A/B/C 会改宿主配置与端口。
            </div>
          )}
          {canEditAC && !isAdmin && (
            <div className="note" data-testid="rh-member-scope">
              成员可改 A/C；B 仅管理员。
            </div>
          )}
          {msg && <div className="note" data-testid="rh-msg">{msg}</div>}
          {err && <div className="rh-err" data-testid="rh-error">{err}</div>}
          <div className="rh-strip" data-testid="rh-status-strip">
            <div>
              <span>最近召回</span>
              <b className={state.a.lastRun?.status === 'failed' ? 'bad' : ''}>
                {!state.a.lastRun ? '尚无记录'
                  : state.a.lastRun.status === 'ok' ? `成功 · ${state.a.lastRun.hits} 条`
                    : state.a.lastRun.status === 'empty' ? '成功 · 零命中' : '失败'}
              </b>
            </div>
            <div><span>宿主配置</span><b>{state.a.installed ? '已写入' : '未写入'}</b></div>
          </div>
        </>
      )}
    </div>
  );
}
