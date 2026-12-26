// 接入页的「采集覆盖」：只报真实会话库读数（来源 Agent / 会话数 / 轮次数 / 最近采集）。
// 没有来源就写未发现，不按 Agent 清单伪造 0 以外的数字；浏览器直开显示桌面端未连接。
import { useCallback, useEffect, useState } from 'react';
import { hostCall } from '../../desktop/hostBridge.ts';
import { requestShellView } from '../shared/shellNavigate.ts';
import type { SessionAgentCoverage } from '../../core/memagent/sessionTypes.ts';
import { formatVaultExportReceipt, type VaultRunLike } from './vaultExportReceipt.ts';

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
  /** Agent 对话导出目录（独立绝对路径）：只回计数/目录/人话回执 */
  const [archiveDir, setArchiveDir] = useState('');
  const [archiveDirExists, setArchiveDirExists] = useState(true);
  const [archiveCount, setArchiveCount] = useState(0);
  const [archiveSubdir, setArchiveSubdir] = useState('D:/Work Folder/Obsidian Vault/08_Material_素材/Agent对话归档');
  const [archiveSubdirInput, setArchiveSubdirInput] = useState('D:/Work Folder/Obsidian Vault/08_Material_素材/Agent对话归档');
  const [archiveAuto, setArchiveAuto] = useState(false);
  const [archiveSaving, setArchiveSaving] = useState(false);
  const [archiveRunning, setArchiveRunning] = useState(false);
  const [archiveReceipt, setArchiveReceipt] = useState('');
  const [archiveErr, setArchiveErr] = useState('');

  const loadArchive = useCallback(async () => {
    try {
      const r = await hostCall<{ ok: boolean; dir?: string; exists?: boolean; fileCount?: number; archiveDir?: string; autoEnabled?: boolean }>('agentArchive:get', []);
      if (r && r.ok && typeof r.dir === 'string') {
        setArchiveDir(r.dir);
        setArchiveDirExists(r.exists !== false);
        setArchiveCount(typeof r.fileCount === 'number' ? r.fileCount : 0);
      }
      if (r && r.ok && typeof r.archiveDir === 'string' && r.archiveDir) {
        setArchiveSubdir(r.archiveDir);
        setArchiveSubdirInput(r.archiveDir);
      }
      if (r && r.ok && typeof r.autoEnabled === 'boolean') setArchiveAuto(r.autoEnabled);
    } catch {
      /* 归档读数失败不阻塞覆盖读数 */
    }
  }, []);

  /** 保存 Agent 归档设置（独立绝对导出目录 / 自动导出开关） */
  const saveAgentArchive = useCallback(async (patch: { agentArchiveDir?: string; enabled?: boolean }) => {
    setArchiveSaving(true);
    setArchiveErr('');
    try {
      const res = await hostCall<{ ok: boolean; dir?: string; archiveDir?: string; error?: string }>('agentArchive:set', [patch]);
      if (!res?.ok) { setArchiveErr(res?.error || '保存 Agent 归档设置失败'); return; }
      if (typeof res.archiveDir === 'string' && res.archiveDir) {
        setArchiveSubdir(res.archiveDir);
        setArchiveSubdirInput(res.archiveDir);
      }
      if (typeof res.dir === 'string') setArchiveDir(res.dir);
      await loadArchive();
    } catch (e) {
      setArchiveErr(String((e as Error)?.message ?? e));
    } finally {
      setArchiveSaving(false);
    }
  }, [loadArchive]);

  /** 选择 Agent 导出目录（绝对路径，仅回填输入框，点保存路径才生效） */
  const pickAgentArchiveDir = useCallback(async () => {
    try {
      const res = await hostCall<{ ok: boolean; dir?: string; canceled?: boolean; error?: string }>('agentArchive:pickDir', []);
      if (res?.ok && res.dir) {
        setArchiveSubdirInput(res.dir);
        setArchiveErr('');
      } else if (!res?.canceled) {
        setArchiveErr(res?.error || '选择导出路径失败');
      }
    } catch (e) {
      setArchiveErr(String((e as Error)?.message ?? e));
    }
  }, []);

  /** 导出时若目录不存在：弹目录选择框并立即保存，返回新目录；取消返回 null */
  const ensureAgentArchiveDir = useCallback(async (): Promise<string | null> => {
    const picked = await hostCall<{ ok: boolean; dir?: string; canceled?: boolean; error?: string }>('agentArchive:pickDir', []);
    if (!picked?.ok || !picked.dir) {
      if (!picked?.canceled) setArchiveErr(picked?.error || '选择导出路径失败');
      return null;
    }
    const saved = await hostCall<{ ok: boolean; dir?: string; archiveDir?: string; error?: string }>('agentArchive:set', [{ agentArchiveDir: picked.dir }]);
    if (!saved?.ok) {
      setArchiveErr(saved?.error || '保存导出路径失败');
      return null;
    }
    setArchiveSubdir(saved.archiveDir || picked.dir);
    setArchiveSubdirInput(saved.archiveDir || picked.dir);
    if (typeof saved.dir === 'string') setArchiveDir(saved.dir);
    return picked.dir;
  }, []);

  /** 导出全部 Agent 对话（清洗脱敏门 + 幂等）到指定导出目录 */
  const runAgentArchive = useCallback(async () => {
    setArchiveRunning(true);
    setArchiveErr('');
    setArchiveReceipt('');
    try {
      let res = await hostCall<VaultRunLike>('agentArchive:run', ['all']);
      if (!res?.ok && res?.dirMissing) {
        const dir = await ensureAgentArchiveDir();
        if (!dir) { setArchiveErr('导出已取消：需要先指定导出路径'); return; }
        res = await hostCall<VaultRunLike>('agentArchive:run', ['all']);
      }
      if (!res?.ok) { setArchiveErr(res?.error || '导出失败'); return; }
      setArchiveReceipt(formatVaultExportReceipt(res));
      await loadArchive();
    } catch (e) {
      setArchiveErr(String((e as Error)?.message ?? e));
    } finally {
      setArchiveRunning(false);
    }
  }, [loadArchive, ensureAgentArchiveDir]);

  const openAgentArchive = useCallback(async () => {
    try {
      const res = await hostCall<{ ok: boolean; error?: string }>('agentArchive:open', []);
      if (!res?.ok) setArchiveErr(res?.error || '打开归档目录失败');
    } catch (e) {
      setArchiveErr(String((e as Error)?.message ?? e));
    }
  }, []);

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
  useEffect(() => { void loadArchive(); }, [loadArchive]);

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
            <div data-testid="agent-archive-section" style={{ marginTop: 14, paddingTop: 12, borderTop: '1px solid rgba(127,127,127,0.25)' }}>
              <div className="mini" style={{ marginBottom: 6 }}>
                把已入库的 Agent 对话清洗脱敏后写成 Markdown，存到 <code>{archiveDir || archiveSubdir}</code>（完整路径可改，默认
                <code>D:/Work Folder/Obsidian Vault/08_Material_素材/Agent对话归档</code>）。
                只追加、不覆盖，不改记忆库主账本；每次采集会自动导出新采集的对话。目录不存在时导出会让你重新指定导出路径。
              </div>
              <div style={{ marginTop: 6 }}>
                <label>
                  <input
                    type="checkbox"
                    data-testid="agent-archive-auto-toggle"
                    checked={archiveAuto}
                    disabled={archiveSaving}
                    onChange={(e) => void saveAgentArchive({ enabled: e.target.checked })}
                  />{' '}
                  开启后每次采集自动导出（与网页导出共用开关）
                </label>
              </div>
              <div style={{ marginTop: 8, display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                <label htmlFor="agentArchiveDir">保存路径（完整绝对路径）：</label>
                <input
                  id="agentArchiveDir"
                  type="text"
                  data-testid="agent-archive-dir-input"
                  value={archiveSubdirInput}
                  placeholder="D:/Work Folder/Obsidian Vault/08_Material_素材/Agent对话归档"
                  onChange={(e) => setArchiveSubdirInput(e.target.value)}
                  style={{ padding: '4px 8px', border: '1px solid var(--border, #d1d5db)', borderRadius: 5, minWidth: 320 }}
                />
                <button
                  className="btn sm"
                  type="button"
                  data-testid="agent-archive-pick-dir"
                  disabled={archiveSaving}
                  onClick={() => void pickAgentArchiveDir()}
                >
                  选择路径
                </button>
                <button
                  className="btn sm"
                  type="button"
                  data-testid="agent-archive-save-settings"
                  disabled={archiveSaving}
                  onClick={() => void saveAgentArchive({ agentArchiveDir: archiveSubdirInput })}
                >
                  {archiveSaving ? '保存中…' : '保存路径'}
                </button>
              </div>
              {!archiveDirExists && archiveDir && (
                <div className="mini" data-testid="agent-archive-dir-missing" style={{ marginTop: 4 }}>
                  导出路径不存在：{archiveDir}（导出时会让你重新选择保存路径）
                </div>
              )}
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center', marginTop: 8 }}>
                <button
                  className="btn sm"
                  type="button"
                  data-testid="agent-archive-run"
                  disabled={archiveRunning}
                  onClick={() => void runAgentArchive()}
                >
                  {archiveRunning ? '导出中…' : '导出全部 Agent 对话'}
                </button>
                <button
                  className="btn sm"
                  type="button"
                  data-testid="agent-archive-open"
                  onClick={() => void openAgentArchive()}
                >
                  打开归档目录
                </button>
                <span className="mini" data-testid="agent-archive-count">已归档 {archiveCount} 份</span>
              </div>
              {archiveDir && (
                <div className="mini" data-testid="agent-archive-dir" style={{ marginTop: 4, wordBreak: 'break-all' }}>
                  保存路径：{archiveDir}
                </div>
              )}
              {archiveReceipt && <div className="mini" data-testid="agent-archive-receipt" style={{ marginTop: 4 }}>{archiveReceipt}</div>}
              {archiveErr && <div className="mini" data-testid="agent-archive-err" style={{ marginTop: 4 }}>{archiveErr}</div>}
            </div>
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