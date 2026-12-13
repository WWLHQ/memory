// AI 助手接入页 ·「APP」页签（2026-12-12 用户口径；页面 2026-12-13 由「网页端接入」更名）
// 腾讯 ima / 豆包 / 千问 / 腾讯元宝 / Kimi 是聊天桌面端：没有 MCP 客户端配置面，不属于 Agent 接入。
// 它们从 Agent 指纹表移出后在此如实展示「本机是否安装 + 可用的网页版采集入口」，
// 不伪造接入状态，也不为它们建 Agent 卡片。
import { useEffect, useState } from 'react';
import { hostCall, hostCapability } from '../../desktop/hostBridge.ts';
import { DESKTOP_APP_CLIENTS } from '../../shared/desktopAppClients.ts';
import { webchatSiteLabel } from '../../shared/webchatSites.ts';
import type { InstalledAgent } from '../../types/agentOnboard.ts';

type ProbeState = 'loading' | 'ok' | 'browser' | 'error';

interface Probe {
  state: ProbeState;
  found: InstalledAgent[];
  error?: string;
}

export function DesktopAppsCard() {
  const [probe, setProbe] = useState<Probe>({ state: 'loading', found: [] });

  useEffect(() => {
    if (hostCapability() === 'none') {
      setProbe({ state: 'browser', found: [], error: '非桌面壳环境，无法读取本机安装痕迹' });
      return;
    }
    let alive = true;
    setProbe({ state: 'loading', found: [] });
    hostCall<{ found?: InstalledAgent[] }>('hostAgentDetect:run')
      .then((r) => {
        if (!alive) return;
        if (!Array.isArray(r?.found)) {
          setProbe({ state: 'error', found: [], error: '主进程未返回安装痕迹' });
          return;
        }
        setProbe({ state: 'ok', found: r.found });
      })
      .catch((e) => {
        if (alive) setProbe({ state: 'error', found: [], error: String((e as Error)?.message ?? e) });
      });
    return () => { alive = false; };
  }, []);

  const byName = new Map(probe.found.map((f) => [f.agent.trim().toLowerCase(), f]));
  const hitCount = DESKTOP_APP_CLIENTS.filter((a) => byName.has(a.name.toLowerCase())).length;

  return (
    <section className="card" data-testid="desktop-apps-card">
      <div className="card-hd">
        <h2>桌面聊天类 AI 应用</h2>
        <span className={`badge ${probe.state === 'ok' ? 'ok' : 'warn'}`} data-testid="desktop-apps-count">
          {probe.state === 'ok'
            ? `本机检出 ${hitCount} / ${DESKTOP_APP_CLIENTS.length}`
            : probe.state === 'loading' ? '扫描中' : '未取数'}
        </span>
      </div>
      <div className="card-bd">
        <p className="note" data-testid="desktop-apps-note">
          这些是聊天桌面端，<b>没有 MCP 客户端配置面，不属于 Agent 接入</b>；这里只如实展示本机是否安装。
          需要采集对话时，用对应网页版登录后到「站点」页签开启采集。
        </p>
        {probe.state === 'browser' || probe.state === 'error' ? (
          <div className="notice warn" data-testid="desktop-apps-degraded">
            <span className="ni">!</span>
            <div>{probe.error ?? '安装痕迹读取失败'}；不展示猜测结果。</div>
          </div>
        ) : null}
        <div data-testid="desktop-apps-rows">
          {DESKTOP_APP_CLIENTS.map((a) => {
            const hit = byName.get(a.name.toLowerCase());
            const status = probe.state !== 'ok' ? '未取数' : hit ? '已安装' : '未检测到';
            return (
              <div className="diag-row" key={a.name} data-testid={`desktop-app-${a.name}`}>
                <span className={`badge ${hit && probe.state === 'ok' ? 'ok' : ''}`}>{status}</span>
                <span><b>{a.name}</b> · {a.reason}</span>
                <b>{probe.state !== 'ok'
                  ? '未取数'
                  : hit?.source ?? (a.webSiteKey ? `网页版：${webchatSiteLabel(a.webSiteKey)}` : '暂无网页采集支持')}</b>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
