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

interface TraeImportResp {
  ok: boolean;
  sessions?: number;
  turns?: number;
  inserted?: number;
  skipped?: number;
  samples?: string[];
  error?: string;
}

/** 名称归一：去大小写与非字母数字/汉字（'deepseek-harness' 与 'deepseek harness' 视为同一个） */
function normName(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]/g, '');
}

/** 采集覆盖行是否与接入卡片一一对应（2026-12-12 用户要求：
 *  接入页没有对应卡片的 Agent 一律不在这张卡里出现，避免出现「没装却列着」的僵尸行）。 */
export function matchesCardName(agent: string, cardNames: string[]): boolean {
  const a = normName(agent);
  if (!a) return false;
  return cardNames.some((c) => {
    const n = normName(c);
    return n.length > 0 && (a === n || a.includes(n) || n.includes(a));
  });
}

export function SessionCoverageCard({ agentNames }: { agentNames?: string[] } = {}) {
  const [data, setData] = useState<CoverageResp | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [traeBusy, setTraeBusy] = useState(false);
  const [traeMsg, setTraeMsg] = useState('');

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

  /** 显式采集 Trae 加密会话库：密钥扫描 + 解密 + 读会话 + 落库，耗时数十秒。 */
  const importTrae = useCallback(async () => {
    setTraeBusy(true);
    setTraeMsg('正在扫描密钥并解密 Trae 会话库，请保持 Trae 运行…');
    try {
      const r = await hostCall<TraeImportResp>('trae:import', []);
      if (!r.ok) {
        setTraeMsg(`采集失败：${r.error || '未知原因'}`);
        return;
      }
      const sessions = r.sessions ?? 0;
      const turns = r.turns ?? 0;
      const inserted = r.inserted ?? 0;
      // 「新入库 0 轮」只在功能真跑通但库内已存在时出现，不能读成失败——分开写清楚。
      setTraeMsg(inserted > 0
        ? `采集完成：读出 ${sessions} 会话 / ${turns} 轮次，新入库 ${inserted} 轮`
        : `采集完成：读出 ${sessions} 会话 / ${turns} 轮次，与库内一致（无新增，无需重复写入）`);
      await load();
    } catch (e) {
      setTraeMsg(`采集失败：${String((e as Error)?.message ?? e)}`);
    } finally {
      setTraeBusy(false);
    }
  }, [load]);

  // 2026-12-12：只展示「接入页有对应接入卡片」的 Agent —— 卡片与覆盖一一对应，
  // 接入页没卡的品牌（历史假阳性 / 已删卡 / 本服务未适配）一律不列。
  const rawAgents = data?.agents ?? [];
  const agents = agentNames && agentNames.length > 0
    ? rawAgents.filter((a) => matchesCardName(a.agent, agentNames))
    : agentNames ? [] : rawAgents;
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
              <div className="r"><b>适配范围</b>只列本页有接入卡片的 Agent（已适配 {adapted} · 暂不支持/未发现会话 {blocked}）</div>
              <div className="r"><b>共享默认</b>接入页「项目共享」开关决定新会话 visibility；已有会话不追溯</div>
            </div>
            {agents.length === 0 ? (
              <div className="note">
                {rawAgents.length > 0
                  ? '本机采集到的会话来源都没有对应的接入卡片（卡片删掉后这里同步不显示）；先在上面接入对应 Agent。'
                  : '未发现任何已采集会话。先确认本机 Agent 日志目录存在并完成扫描；没有来源就显示未发现，不伪造条数。'}
              </div>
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
            {agents.some((a) => /^Trae Code CN$/i.test(a.agent)) ? (
              <div style={{ marginTop: 9, fontSize: 10 }}>
                <button
                  className="btn sm"
                  type="button"
                  data-testid="trae-import-btn"
                  disabled={loading || traeBusy}
                  onClick={() => void importTrae()}
                >
                  {traeBusy ? '采集中…' : '立即采集'}
                </button>
                {traeMsg ? (
                  <span className="mini" data-testid="trae-import-msg" style={{ marginLeft: 8 }}>{traeMsg}</span>
                ) : (
                  <span className="mini" data-testid="trae-auto-hint" style={{ marginLeft: 8 }}>
                    自动采集已开启：Trae 运行且有新会话时自动导入（库无变化不重复扫），按钮仅供立即触发
                  </span>
                )}
              </div>
            ) : null}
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