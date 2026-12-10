// 接入页的「采集覆盖」：只报真实会话库读数（来源 Agent / 会话数 / 轮次数 / 最近采集）。
// 没有来源就写未发现，不按 Agent 清单伪造 0 以外的数字；浏览器直开显示桌面端未连接。
import { useCallback, useEffect, useState } from 'react';
import { hostCall } from '../../desktop/hostBridge.ts';
import { requestShellView } from '../shared/shellNavigate.ts';
import type { SessionAgentCoverage } from '../../core/memagent/sessionTypes.ts';

interface CoverageResp {
  ok: boolean;
  health?: { sessions: number; turns: number };
  agents?: SessionAgentCoverage[];
  collector?: { running: boolean; last?: { ts: number; written: number } };
  error?: string;
}

function fmtTs(ts?: number): string {
  if (!ts) return '未记录';
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function SessionCoverageCard() {
  const [data, setData] = useState<CoverageResp | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const r = await hostCall<CoverageResp>('session:coverage', []);
      if (!r.ok) throw new Error(r.error || '会话覆盖读取失败');
      setData(r);
    } catch (e) {
      setError(String((e as Error)?.message ?? e));
      setData(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const agents = data?.agents ?? [];
  const total = data?.health?.sessions ?? 0;
  const turns = data?.health?.turns ?? 0;
  // 旧宿主没有 state 时按“已采集”解释；新宿主会逐卡返回 collecting/idle/unsupported/no_store。
  const stateOf = (a: SessionAgentCoverage): string => a.state ?? 'collecting';
  const adapted = agents.filter((a) => stateOf(a) === 'collecting' || stateOf(a) === 'idle').length;
  const blocked = agents.filter((a) => stateOf(a) === 'unsupported' || stateOf(a) === 'no_store').length;

  return (
    <section className="card" data-testid="session-coverage-card">
      <div className="card-hd">
        <h2>采集覆盖</h2>
        <span className={`badge ${error ? 'bad' : agents.length === 0 ? 'warn' : adapted === agents.length ? 'ok' : 'warn'}`}>
          {loading
            ? '读取中'
            : error
              ? '未连接'
              : agents.length === 0
                ? '未发现'
                : `已适配 ${adapted}/${agents.length}`}
        </span>
        <span className="right mini">
          {data?.collector ? (data.collector.running ? '采集器运行中' : '采集器已停止') : '采集状态未取到'}
        </span>
      </div>
      <div className="card-bd">
        {error ? (
          <div className="note">读不到会话库：{/宿主|Host|ECONNREFUSED/i.test(error) ? '桌面端未连接，请从记忆助手客户端打开本页。' : error}</div>
        ) : (
          <>
            <div className="agent-rule-strip" style={{ marginBottom: 10 }}>
              <div className="r"><b>会话总数</b>{total} 会话 / {turns} 轮次</div>
              <div className="r"><b>最近采集</b>{data?.collector?.last ? `${fmtTs(data.collector.last.ts)} · 写入 ${data.collector.last.written}` : '等待首轮'}</div>
              <div className="r"><b>适配范围</b>接入页每张卡逐条核对（已适配 {adapted} · 暂不支持/未发现会话 {blocked}）</div>
              <div className="r"><b>共享默认</b>接入页「项目共享」开关决定新会话 visibility；已有会话不追溯</div>
            </div>
            {agents.length === 0 ? (
              <div className="note">未发现任何已采集会话。先确认本机 Agent 日志目录存在并完成扫描；没有来源就显示未发现，不伪造条数。</div>
            ) : (
              <div className="coverage-list">
                {agents.map((a) => {
                  const state = stateOf(a);
                  const usable = state === 'collecting' || state === 'idle';
                  const badgeClass = state === 'collecting' ? 'ok' : state === 'idle' ? 'warn' : 'bad';
                  const label = state === 'collecting' ? '采集中'
                    : state === 'idle' ? '已适配·暂无会话'
                      : state === 'unsupported' ? '暂不支持读取' : '未发现会话';
                  return (
                    <div key={a.agent} className="coverage-row" data-testid={`coverage-${a.agent}`}>
                      <span className="coverage-agent">{a.agent}</span>
                      <span className={`badge ${badgeClass}`} data-testid={`coverage-state-${a.agent}`}>{label}</span>
                      {usable ? (
                        <>
                          <span><b>{a.sessions}</b> 会话</span>
                          <span><b>{a.turns}</b> 轮次</span>
                          <span className="coverage-when">最近 {fmtTs(a.last_activity_at)}</span>
                        </>
                      ) : (
                        <span className="coverage-when">{a.reason || '未登记原因'}</span>
                      )}
                      {!usable && a.source_path ? (
                        <span className="coverage-path" title={a.source_path}>{a.source_path}</span>
                      ) : null}
                      {usable && a.sources && a.sources.length > 1 ? (
                        <span className="coverage-path">聚合源：{a.sources.join(' + ')}</span>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            )}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6, marginTop: 9 }}>
              <button className="btn sm" type="button" disabled={loading} onClick={() => void load()}>刷新覆盖</button>
              <button
                className="btn sm"
                type="button"
                onClick={() => {
                  if (window.parent && window.parent !== window) requestShellView('sessions');
                  else window.location.href = 'sessions.html';
                }}
              >
                打开项目共享 →
              </button>
            </div>
          </>
        )}
      </div>
    </section>
  );
}

export default SessionCoverageCard;