// 首页「运行仪表盘」（2026-12 新增）：单屏回答四件事——现在有多少存量、今天在发生什么、
// 最近的真实动态、运行链路有没有卡住。
//
// 数据只走既有 `loadOverview()`：一次并行读取内核账本 / 审计 / 主进程遥测 / health / billing。
// 不新增 IPC、不新增字段、不引第三方图表库；样式沿用 .ov-page + .af-*（STRATUM 设计系统）。
// 读不到就显示「未取数 / 不可用」并给真实原因，绝不用 0 或演示数冒充。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { loadOverview, type OverviewSnapshot } from '../shell/overview.ts';
import { useHostTheme } from '../shared/hostTheme.ts';
import { buildDashboardModel, barWidth, sparkPoints, type DashTone } from './dashboardModel.ts';
import '../shared/p0.css';
import '../overview/overviewPage.css';
import './dashboard.css';

/** 自动刷新间隔：与壳层概览一致，12 秒（页面不可见时跳过，避免后台空转） */
const REFRESH_MS = 12_000;

const TONE_DOT: Record<DashTone, string> = {
  ok: 'var(--ok)', warn: 'var(--warn)', bad: 'var(--bad)', mut: 'var(--muted)',
};

function Sparkline({ series }: { series: number[] }) {
  const points = sparkPoints(series);
  if (!points) return null;
  return (
    <svg className="af-spark" viewBox="0 0 100 30" preserveAspectRatio="none" role="img" aria-label="最近召回 payload tokens 曲线">
      <polyline points={points} fill="none" stroke="var(--accent)" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

export function DashboardPage() {
  useHostTheme();
  const [snap, setSnap] = useState<OverviewSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(true);
  const busy = useRef(false);

  const refresh = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      const next = await loadOverview();
      if (!alive.current) return;
      setSnap(next);
      setError(null);
    } catch (e) {
      if (!alive.current) return;
      setError(String((e as Error)?.message ?? e));
    } finally {
      busy.current = false;
      if (alive.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    alive.current = true;
    void refresh();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refresh();
    }, REFRESH_MS);
    const onVisible = () => { if (document.visibilityState === 'visible') void refresh(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      alive.current = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [refresh]);

  const model = useMemo(() => (snap ? buildDashboardModel(snap) : null), [snap]);

  return (
    <div className="ov-page db-page">
      <div className="ov-scroll">
        <div className="hmx">
          <div className="af-head">
            <h1>运行仪表盘</h1>
            <span className="sub">
              {snap
                ? `${snap.kernelMode === 'host' ? '本机账本' : '浏览器内存账本'} · 更新于 ${model?.footer.loadedAt ?? '未取数'}`
                : loading ? '正在读取真实账本…' : '尚未取数'}
            </span>
            <div className="right">
              <button type="button" className="af-btn sm" onClick={() => void refresh()} disabled={loading}>
                {loading ? '读取中…' : '刷新'}
              </button>
              <a className="af-btn sm" href="overview.html">总览工作台</a>
              <a className="af-btn sm" href="audit.html">审计全量</a>
            </div>
          </div>

          {error && (
            <div className="af-alert bad" role="alert">
              <span className="tag">读取失败</span>
              <span>{error}（页面不会用 0 或示例数据代替）</span>
            </div>
          )}
          {model?.alerts.map((a) => (
            <div className={`af-alert${a.tone === 'bad' ? ' bad' : a.tone === 'warn' ? ' warn' : ''}`} key={`${a.tag}:${a.text}`}>
              <span className="tag">{a.tag}</span>
              <span>{a.text}</span>
              {a.href && <a className="af-link" href={a.href}>{a.linkLabel ?? '查看'}</a>}
            </div>
          ))}

          {!snap && !error && (
            <div className="hmx-wait">{loading ? '读取中：内核账本、审计、主进程遥测、健康检查…' : '没有可显示的读数'}</div>
          )}

          {model && (
            <>
              <div className="af-g4 db-kpi">
                {model.kpis.map((k) => (
                  <section className="af-panel af-stat" key={k.key} data-testid={`kpi-${k.key}`}>
                    <div className="k"><span>{k.label}</span><span>{k.key === 'token' ? '近 40 次' : '实时'}</span></div>
                    <div className="v">
                      {k.value}
                      {k.unit && <em>{k.unit}</em>}
                    </div>
                    <div className={`d${k.value === '未采样' || k.value === '未取数' ? ' mut' : ''}`}>{k.sub}</div>
                    {k.series && k.series.length >= 2 && <Sparkline series={k.series} />}
                  </section>
                ))}
              </div>

              <div className="db-split">
                <div className="af-stack">
                  <section className="af-panel">
                    <div className="af-ph">
                      <h3>最近召回</h3>
                      <span className="hint">近 1 小时 · 最多 8 条</span>
                    </div>
                    {model.recalls.length === 0 ? (
                      <div className="af-pb af-note">近 1 小时没有真实召回记录；这不是 0 次，而是账本里还没有可展示的行。</div>
                    ) : (
                      <div className="af-list bordered db-recall-list">
                        {model.recalls.map((r, i) => (
                          <div className="af-li" key={`${r.at}:${r.requestId}:${i}`}>
                            <span className="rk">{String(i + 1).padStart(2, '0')}</span>
                            <span className="nm db-ellipsis" title={r.query}>{r.query}</span>
                            <span className="ds">命中 {r.hits} · 质量 {r.quality}</span>
                            <span className="rt">{r.layers}</span>
                            <span className="rt">{r.at}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>

                  <section className="af-panel">
                    <div className="af-ph">
                      <h3>最新动态</h3>
                      <span className="hint">最近 10 条审计 · 只读</span>
                    </div>
                    {model.audits.length === 0 ? (
                      <div className="af-pb af-note">审计暂无可展示行（读取失败时上方已有红色原因，不会补 0）。</div>
                    ) : (
                      <div className="af-audit">
                        {model.audits.map((a, i) => (
                          <div className="row" key={`${a.t}:${a.action}:${i}`}>
                            <span className="t">{a.t}</span>
                            <span className="a">{a.action}</span>
                            <span className="m" title={a.memo}>{a.memo}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>
                </div>

                <div className="af-stack">
                  <section className="af-panel">
                    <div className="af-ph">
                      <h3>层级分布</h3>
                      <span className="hint">L0–L6 · 真实账本</span>
                    </div>
                    {model.layers.length === 0 ? (
                      <div className="af-pb af-note">分层计数未取数（账本读取失败或为空）。</div>
                    ) : (
                      <div className="af-pb db-layers">
                        {model.layers.map((l) => (
                          <div className="db-layer" key={l.layer}>
                            <span className="db-layer-lb">{l.layer}</span>
                            <span className="db-layer-bar">
                              <i style={{ width: barWidth(l.count, model.layerMax), background: l.color }} />
                            </span>
                            <span className="db-layer-v">{l.count.toLocaleString('zh-CN')}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>

                  <section className="af-panel">
                    <div className="af-ph">
                      <h3>运行状态</h3>
                      <span className="hint">逐项独立取数</span>
                    </div>
                    <div className="af-list">
                      {model.runtime.map((r) => (
                        <div className="af-li" key={r.label}>
                          <span className="st" style={{ background: TONE_DOT[r.tone] }} />
                          <span className="nm">{r.label}</span>
                          <span className="ds" title={r.detail ?? ''}>{r.detail ?? ''}</span>
                          <span className={`rt${r.tone === 'ok' ? ' ok' : r.tone === 'warn' || r.tone === 'bad' ? ' warn' : ''}`}>{r.value}</span>
                        </div>
                      ))}
                    </div>
                  </section>

                  <section className="af-panel">
                    <div className="af-ph">
                      <h3>需要处理</h3>
                      <span className="hint">按真实告警汇总</span>
                    </div>
                    {model.alerts.length === 0 ? (
                      <div className="af-pb af-note">暂无阻塞项。这里只汇总已取到的真实告警，不生成「建议」。</div>
                    ) : (
                      <div className="af-list">
                        {model.alerts.map((a) => (
                          <div className="af-li" key={`need:${a.tag}:${a.text}`}>
                            <span className="st" style={{ background: a.tone === 'bad' ? 'var(--bad)' : a.tone === 'warn' ? 'var(--warn)' : 'var(--accent)' }} />
                            <span className="nm">{a.tag}</span>
                            <span className="ds" title={a.text}>{a.text}</span>
                            {a.href && <a className="rt" href={a.href}>{a.linkLabel ?? '处理'}</a>}
                          </div>
                        ))}
                      </div>
                    )}
                  </section>
                </div>
              </div>

              <div className="af-foot">
                <span>数据根 {model.footer.dataRoot}</span>
                <span>健康 {model.footer.endpoint}</span>
                <span className="af-foot-right">
                  <span>内核 {model.footer.kernelMode}</span>
                  <span>取数 {model.footer.loadedAt}</span>
                </span>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
