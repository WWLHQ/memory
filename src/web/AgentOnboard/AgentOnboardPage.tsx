// Agent 接入页容器（REQ-003 · 批次48 起 1:1 对齐设计真源 stratum-a-full.html pg-agent 段）：
// 单页版式 af-head → 一键接入流水线（三步）→ 扫描明细 → Agent 卡区(af-g3) → MCP 客户端面板 → 网页版对话接入。
// 业务内核复用 src/agentOnboard/*（状态机/校验/服务），此处只做"原型逻辑 → React state"的翻译。
// 批次16：登录自动接入结果经 storage 事件即时恢复；卡片接真实统计/熔断/延迟/租户。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AgentRealStats, DiscoveredAgent, InstalledAgent, UiAgentCard,
} from '../../types/agentOnboard.ts';
import { hasActiveSession } from '../Home/crossTabAuth.ts';
import { AgentCard, statusOf, toolRef } from './AgentCard.tsx';
import { FormBadge } from './FormBadge.tsx';
import type { TestEvidence } from './TestPanel.tsx';
import { restoreCards, restoreDiscovered, makeCard, specOf } from './cards.ts';
import { addAgentCard, removeAgentCard } from './store.ts';
import { findAutoPruneCards, findUndetectedCards } from './undetectedCards.ts';
import type { DiscoverSignals } from './autoDiscovery.ts';
import {
  ONBOARD_STATE_KEY, readOnboardState, writeOnboardState,
  type OnboardState,
} from './onboardState.ts';
import { getOnboardInjectPreview } from './coreOnboard.ts';
import { hasMcpConfigSurface } from '../../agentOnboard/mcpClients.ts';
import { getKernelStorage, getTenant } from '../kernel.ts';
import {
  loadAgentLedger, mergeLedgerIntoCards, recordAgentAction,
  type AgentActionInput, type OnboardTenant,
} from './ledger.ts';
import { normalizeAgentKey, statsForAgent, toServiceInput, useBackendMirror } from './useBackendMirror.ts';

/**
 * 2026-12-13：卡片行与右侧详情必须同口径。
 * 后端审计没有 test/auto_bind 样本时，用本次扫描的 MCP 实测（ok/ms/at）补 1 个真实样本——
 * 否则卡片有数字、详情却「未取数/无样本」，用户看到的就是两套口径。
 */
export function liveStatsOf(a: UiAgentCard): AgentRealStats | undefined {
  if (!a.mcp?.checked) return undefined;
  return {
    tests: 1,
    passed: a.mcp.ok ? 1 : 0,
    ...(a.mcp.ms != null ? { avgRtt: a.mcp.ms, lastRtt: a.mcp.ms } : {}),
    ...(a.mcp.at != null ? { lastTestAt: a.mcp.at } : {}),
  } as AgentRealStats;
}
import {
  ONBOARD_FAILURE_KEY, hasAutoScannedSession, readOnboardFailure, resetAutoOnboardState, runAutoOnboard,
} from './autoOnboard.ts';
import { hostCall, hostCapability } from '../../desktop/hostBridge.ts';
import { isDesktopAppClient } from '../../shared/desktopAppClients.ts';
import { useHostTheme } from '../shared/hostTheme.ts';
import { useSessionContext } from '../shared/session.ts';
import { requestShellView } from '../shared/shellNavigate.ts';
import { SessionCoverageCard } from './SessionCoverageCard.tsx';
import './theme.css';
import '../shared/connPage.css';

// 19.10 运行时检测当前端（实现已抽到 shared/detectForm.ts：壳层启动自动接入也要用同一份）。
// 这里原样再导出，页面内部与既有调用方（含测试）的引用路径都不变。
import { detectForm } from '../shared/detectForm.ts';
export { detectForm };

const RUNNING_STAGES = ['读取安装痕迹…', '按默认策略绑定…', '逐个验证安装…', '写入审计…'];

/** 本机时区 HH:mm（最近扫描时间，不展示秒） */
function fmtClock(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}`;
}

function keyName(name: string): string {
  return name.trim().toLowerCase();
}

function initials(name: string): string {
  return name.replace(/[^A-Za-z\u4e00-\u9fa5]/g, '').slice(0, 2).toUpperCase() || 'AG';
}

/** 把真实扫描信号（安装命中 / MCP 实测）合并进已有卡片，保留用户配置 */
function withSignals(cards: UiAgentCard[], discovered: DiscoveredAgent[]): UiAgentCard[] {
  const byName = new Map(discovered.map((d) => [keyName(d.name), d]));
  return cards.map((a) => {
    const d = byName.get(keyName(a.name));
    if (!d) return a;
    return {
      ...a,
      ...(d.installHit ? { installHit: true } : {}),
      ...(d.mcp ? { mcp: d.mcp } : {}),
    };
  });
}

/** R2：记忆读写须带 project_id（关闭共享后请确认 project_id 仍可解析） */
function checkR2(a: UiAgentCard): string | null {
  if (toolRef(a.tools.write).on && !a.iso.projShare) {
    return '记忆读写须带项目 ID（关闭共享后请确认项目 ID 仍可解析）';
  }
  return null;
}

/** R4：双通道至少开一个 */
function checkR4(a: UiAgentCard): string | null {
  if (!a.chan.webhook && !a.chan.api) return '双通道（Webhook + API 拉取）至少开一个，否则记忆库无法采集';
  return null;
}

/** 服务层真实状态 → 原型状态点；未知/缺省 → undefined（保持现状，不臆造连通） */
function uiStateOf(status?: string): UiAgentCard['state'] | undefined {
  switch (status) {
    case 'CONNECTED': return 'connected';
    case 'DEGRADED': return 'degraded';
    case 'CONFIGURED':
    case 'ONBOARD': return 'onboard';
    default: return undefined;
  }
}

/** 合并恢复卡片：保留内存中已改配置，只补新出现的卡片 */
function mergeRestored(prev: UiAgentCard[], restored: UiAgentCard[]): UiAgentCard[] {
  const seen = new Set(prev.map((a) => a.name.toLowerCase()));
  const added = restored.filter((a) => !seen.has(a.name.toLowerCase()));
  return added.length > 0 ? [...prev, ...added] : prev;
}

export function AgentOnboardPage() {
  useHostTheme();
  const form = useMemo(detectForm, []);
  const session = useSessionContext();
  const tenantLabel = session.context
    ? `${session.context.enterprise_id} / ${session.context.team_id}`
    : undefined;
  const initial = readOnboardState();
  const initialFailure = readOnboardFailure();
  /** 真实拨测失败原因（来自服务层 lastTest；UI 如实展示，不滞留「已连通」） */
  const [failureReasons, setFailureReasons] = useState<Record<string, string>>({});
  /** 后端审计汇总的真实指标（成功率 / 平均延时 / 最近轮换） */
  const [stats, setStats] = useState<Record<string, AgentRealStats>>({});
  // 后端已有卡片合并回填：按 agent_name 匹配本地卡片，同步 circuit/badge/status（不增删行数）
  const onCards = useCallback((cards: Array<{
    agent_name: string; circuit?: string; priority?: string; status?: string;
    rev?: number; keyTail?: string; keyRotatedAt?: number; keyRevoked?: boolean;
    lastTest?: { ok: boolean; reason: string; at?: number; durationMs?: number; probe?: 'install' | 'mcp' };
  }>) => {
    setFailureReasons((prev) => {
      const next = { ...prev };
      for (const c of cards) {
        if (!c.lastTest) continue;
        // 键按归一化名存，读取时同样归一化（避免大小写/空白不同导致失败原因丢失）
        const key = normalizeAgentKey(c.agent_name);
        if (c.lastTest.ok) delete next[key];
        else next[key] = c.lastTest.reason;
      }
      return next;
    });
    setAgents((prev) => prev.map((a) => {
      const key = normalizeAgentKey(a.name);
      const c = cards.find((x) => normalizeAgentKey(x.agent_name) === key);
      if (!c) return a;
      const state = uiStateOf(c.status);
      let keyPatch = a.key;
      if (c.keyTail) keyPatch = { ...keyPatch, mask: `•••• ${c.keyTail}`, tail: c.keyTail };
      if (typeof c.keyRotatedAt === 'number') keyPatch = { ...keyPatch, rotatedAt: c.keyRotatedAt };
      if (c.keyRevoked) keyPatch = { ...keyPatch, last: '已吊销' };
      return {
        ...a,
        ...(c.circuit ? { circuit: c.circuit as UiAgentCard['circuit'] } : {}),
        ...(c.priority ? { badge: c.priority.toLowerCase() as UiAgentCard['badge'] } : {}),
        ...(state ? { state } : {}),
        ...(typeof c.rev === 'number' ? { rev: c.rev } : {}),
        ...(c.status === 'CONNECTED' ? { installHit: true } : {}),
        key: keyPatch,
      };
    }));
  }, []);
  const backend = useBackendMirror(onCards, setStats);
  const refreshBackend = backend.refresh;
  // 初始态 = 用户真实接入过的卡片/发现行/安装痕迹（localStorage 持久化）
  const [agents, setAgents] = useState<UiAgentCard[]>(() => withSignals(restoreCards(), initial?.discovered ?? []));
  const [discovered, setDiscovered] = useState<DiscoveredAgent[]>(restoreDiscovered);
  const [installed, setInstalled] = useState<InstalledAgent[]>(
    () => initial?.installed ?? initialFailure?.installed ?? [],
  );
  const [installedProbes, setInstalledProbes] = useState<Record<string, string>>(
    () => initial?.installedProbes ?? initialFailure?.installedProbes ?? {},
  );
  const [installedSource, setInstalledSource] = useState<'host' | 'browser' | null>(
    () => (hostCapability() === 'none' ? 'browser' : initial?.source === 'host' ? 'host' : null),
  );
  const [installedBusy, setInstalledBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const [autoOnboarded, setAutoOnboarded] = useState(() => !!initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [injectShown, setInjectShown] = useState<Record<string, boolean>>({});
  /** 本次测试回执（后端 request_id / 后端不可达的未验证原因 + 账本 top5 注入预览） */
  const [evidence, setEvidence] = useState<Record<string, TestEvidence>>({});
  const [running, setRunning] = useState(false);
  const [stageIndex, setStageIndex] = useState(() => (initial ? 3 : -1));
  const [scanState, setScanState] = useState(() => {
    if (initialFailure) return `本次自动接入失败 · ${initialFailure.reason}`;
    if (initial) return `完成 · 发现并绑定 ${initial.agentNames.length} 个 · 宿主真扫`;
    return '待扫描';
  });
  const [toastMsg, setToastMsg] = useState('');
  /** 流水线最近一次触发方式（只用于人话提示，不外泄内部字段） */
  const [lastTrigger, setLastTrigger] = useState<string>(() => (initial ? 'login' : '未触发'));
  /** 最近一次完成扫描的时间（真实 lastOnboardAt，HH:mm） */
  const [lastOnboardAt, setLastOnboardAt] = useState<number | null>(() => initial?.lastOnboardAt ?? null);
  /** 发现信号（关掉的信号不参与下一轮扫描） */
  const [signals, setSignals] = useState<DiscoverSignals>({ mcp: true, proc: true, hb: true, manual: true });
  /** 胶囊筛选 / 搜索 / 排序 */
  const [filter, setFilter] = useState<'all' | 'ok' | 'warn'>('all');
  const [query, setQuery] = useState('');
  const [sortMode, setSortMode] = useState<'state' | 'recent'>('state');
  // 这两个状态必须在任何提前 return 之前声明（P0-3：未登录门禁曾把它们挡在 Hook 顺序之外）。
  const [tab, setTab] = useState(0);
  const [selectedName, setSelectedName] = useState<string>('');
  /** MCP 客户端计数随面板迁到「MCP 接入」页，本页不再读取（避免重复扫描） */
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const stageTimers = useRef<Array<ReturnType<typeof setTimeout>>>([]);
  /** 指标刷新重试定时器（接入写入与审计读取有毫秒级竞态，幂等重拉两次） */
  const statTimers = useRef<Array<ReturnType<typeof setTimeout>>>([]);
  /** 启动补扫只跑一次（StrictMode 双挂载 / 依赖变化不重复触发） */
  const autoScanRef = useRef(false);

  const toast = useCallback((m: string) => {
    setToastMsg(m);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToastMsg(''), 2600);
  }, []);

  const clearStageTimers = useCallback(() => {
    for (const t of stageTimers.current) clearTimeout(t);
    stageTimers.current = [];
  }, []);

  /** 指标重拉：立即 + 800ms/2400ms 各补一次，覆盖 auto_bind 落盘与页面读取的竞态 */
  const refreshStats = useCallback(() => {
    for (const t of statTimers.current) clearTimeout(t);
    statTimers.current = [];
    void refreshBackend();
    for (const ms of [800, 2400]) {
      statTimers.current.push(setTimeout(() => { void refreshBackend(); }, ms));
    }
  }, [refreshBackend]);

  /** A29：当前租户（会话优先，缺省回退本机默认租户；账本按它隔离） */
  const ledgerTenant = useMemo<OnboardTenant>(() => {
    const t = getTenant();
    return {
      enterprise_id: session.context?.enterprise_id ?? t.enterprise_id,
      team_id: session.context?.team_id ?? t.team_id,
      ...(session.context?.user_id ? { user_id: session.context.user_id } : {}),
    };
  }, [session.context]);

  /** A29：从内核账本重建页面状态（账本为空 → 保留本地缓存，不臆造） */
  const syncLedger = useCallback(async () => {
    try {
      const ledger = await loadAgentLedger(getKernelStorage(), ledgerTenant);
      if (ledger.agents.length === 0) return;
      setAgents((prev) => mergeLedgerIntoCards(prev, ledger));
      // 账本记的是历史动作，后端 /agents 才是当前真值：合并后回刷一次，
      // 避免一次超时写下的旧 DEGRADED 把后端已 CONNECTED 的卡片长期压成「已降级」。
      void backend.refresh();
    } catch {
      /* 账本不可达：保留本地快照，不伪造状态 */
    }
  }, [ledgerTenant, backend]);

  /** A29：接入动作统一写内核审计（写后立即按账本重建状态） */
  const logAgent = useCallback((input: Omit<AgentActionInput, 'tenant' | 'form'>) => {
    void recordAgentAction(getKernelStorage(), { ...input, tenant: ledgerTenant, form })
      .then(() => syncLedger())
      .catch(() => { /* 账本写入失败：动作本身已完成，页面保留当前状态 */ });
  }, [ledgerTenant, form, syncLedger]);

  useEffect(() => () => {
    clearTimeout(toastTimer.current);
    clearStageTimers();
    for (const t of statTimers.current) clearTimeout(t);
  }, [clearStageTimers]);

  // A29：挂载即按账本重建（本地缓存被清/换窗口时，状态仍由内核审计恢复）
  useEffect(() => { void syncLedger(); }, [syncLedger]);

  // 从别的窗口/页面回到接入页时重拉一次真实指标（不轮询，不伪造）
  useEffect(() => {
    const onVisible = () => { if (!document.hidden) refreshStats(); };
    window.addEventListener('focus', onVisible);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('focus', onVisible);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [refreshStats]);

  /** 把持久化接入状态同步到页面（登录自动接入完成 / 手动检测成功 / 跨 iframe storage 事件） */
  const applyStoredState = useCallback((st: OnboardState) => {
    const restored = restoreCards();
    setAgents((prev) => withSignals(mergeRestored(prev, restored), st.discovered ?? []));
    setDiscovered(restoreDiscovered());
    setInstalled(st.installed ?? []);
    setInstalledProbes(st.installedProbes ?? {});
    setInstalledSource(st.source === 'host' ? 'host' : 'browser');
    setAutoOnboarded(true);
    setFailure('');
    // 4 = 四步流水线全部完成（扫描/绑定/验证/审计）；3 只表示「审计进行中」
    setStageIndex(4);
    setLastTrigger('login');
    setLastOnboardAt(st.lastOnboardAt);
    setScanState(`完成 · 发现并绑定 ${st.agentNames.length} 个 · 宿主真扫`);
    refreshStats();
  }, [refreshStats]);

  /** 登录自动接入在其他 iframe 完成后，storage 事件即时刷新（无需切页重扫） */
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== ONBOARD_STATE_KEY && e.key !== ONBOARD_FAILURE_KEY) return;
      const st = readOnboardState();
      if (st) applyStoredState(st);
      const f = readOnboardFailure();
      if (f) {
        setFailure(f.reason);
        setInstalled(f.installed ?? []);
        setInstalledProbes(f.installedProbes ?? {});
        setInstalledSource(f.source === 'browser' ? 'browser' : 'host');
        setScanState(`本次自动接入失败 · ${f.reason}`);
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [applyStoredState]);

  /** 更新第 i 张卡片并重算 R4 */
  const patchAgent = useCallback((i: number, patch: (a: UiAgentCard) => UiAgentCard) => {
    setAgents((prev) => {
      const next = prev.map((a, idx) => (idx === i ? patch(a) : a));
      const err = checkR4(next[i]);
      setErrors((e) => ({ ...e, [next[i].name]: err ?? '' }));
      return next;
    });
  }, []);

  /* ---------- 开关交互 ---------- */
  const onToolChange = (i: number, tool: 'recall' | 'write' | 'pref', checked: boolean) => {
    patchAgent(i, (a) => {
      // 惰性提升布尔为对象：原型 pref 可能是 false，直接测值会报 TypeError
      if (tool === 'pref') a.tools.pref = { ...toolRef(a.tools.pref), on: checked };
      else if (tool === 'write') a.tools.write = { ...toolRef(a.tools.write), on: checked };
      else a.tools.recall = { ...a.tools.recall, on: checked };

      // R3：scene=critical 时 mode 不得 minimal（16.5）
      if (tool === 'recall' && a.tools.recall.scene === 'critical' && a.tools.recall.mode === 'minimal') {
        a.tools.recall.mode = '';
        toast('严重场景禁止极简模式，已回落自动');
      }
      return a;
    });
  };

  const onIsoChange = (i: number, key: 'projShare' | 'prefCross', checked: boolean) => {
    patchAgent(i, (a) => {
      a.iso = { ...a.iso, [key]: checked };
      toast(
        key === 'projShare'
          ? (checked ? '已开启：项目记忆可跨 Agent 共享' : '已关闭：该项目记忆不再跨 Agent 共享')
          : (checked ? '已开启：偏好可跨项目复用' : '已关闭：偏好不跨项目复用'),
      );
      return a;
    });
  };

  const onChanChange = (i: number, ch: 'webhook' | 'api', checked: boolean) => {
    patchAgent(i, (a) => {
      a.chan = { ...a.chan, [ch]: checked };
      return a;
    });
  };

  /* ---------- 操作按钮 ---------- */
  const onAct = (i: number, act: 'test' | 'rotate' | 'save') => {
    const a = agents[i];
    if (!a) return;
    if (act === 'test') {
      if (a.circuit === 'OPEN') return;
      setInjectShown((s) => ({ ...s, [a.name]: true }));
      void backend.test(a.name).then(async (r) => {
        const inject = await getOnboardInjectPreview(getKernelStorage()).catch(() => null);
        setEvidence((e) => ({
          ...e,
          [a.name]: {
            rid: r.requestId ?? null,
            inject,
            local: r.via === 'local',
            ok: r.ok,
            rtt: r.rtt,
            reason: r.reason,
          },
        }));
        // 真实探测结果落回卡片状态点：失败 → 降级；成功只代表安装痕迹命中，不代表 MCP 连通。
        const st = uiStateOf(r.status);
        if (st) patchAgent(i, (x) => ({ ...x, state: st, ...(r.ok ? { installHit: true } : {}) }));
        setFailureReasons((m) => {
          const next = { ...m };
          const key = normalizeAgentKey(a.name);
          if (r.ok) delete next[key];
          else next[key] = r.reason ?? '接入后端不可达，本地未验证';
          return next;
        });
        // A29：测试结论也写内核账本（页面状态随后从账本重建，不依赖后端 JSON 审计）
        logAgent({
          action: 'agent_test', agent: a.name, op: 'test',
          result: r.ok ? 'pass' : 'fail', status: r.status, reason: r.reason,
          durationMs: typeof r.rtt === 'number' ? r.rtt : undefined,
          requestId: r.requestId ?? undefined, rev: r.rev,
        });
        void refreshStats(); // 指标（成功率/平均延时/最近测试）随真实审计刷新
        toast(r.ok
          ? `测试通过：${a.name}${r.requestId ? ` · ${r.requestId}` : ''} · ${r.rtt}ms（已记审计）`
          : `测试未通过：${a.name} —— ${r.reason ?? '接入后端不可达，本地未验证'}`);
      });
    }
    if (act === 'rotate') {
      // 真实轮换回执成功后才更新脱敏值（对齐原型 act('rotate')：加「（新）」/「刚轮换」）
      void backend.rotate(a.name).then((r) => {
        if (!r.ok) {
          toast(`轮换失败：${a.name} —— ${r.reason ?? '接入后端不可达，密钥未轮换'}`);
          return;
        }
        patchAgent(i, (x) => ({
          ...x,
          key: {
            ...x.key,
            last: '刚轮换',
            rotated: true,
            rotatedAt: Date.now(),
            ...(r.card?.keyTail ? { mask: `•••• ${r.card.keyTail}`, tail: r.card.keyTail } : {}),
          },
        }));
        logAgent({
          action: 'agent_rotate', agent: a.name, op: 'rotate', result: 'ok',
          keyTail: r.card?.keyTail, rev: r.rev,
        });
        refreshStats();
        toast(`已轮换，旧 Key ${a.key.grace} 小时内仍有效`);
      });
    }
    if (act === 'save') {
      const r2 = checkR2(a);
      if (r2) { toast(r2); return; }
      void backend.save(a).then((r) => {
        if (!r.ok) {
          toast(`保存失败：${r.reason ?? '接入服务未确认'}；当前修改仅在本页，请重试`);
          logAgent({
            action: 'agent_onboard', agent: a.name, op: 'configure',
            result: r.code === 'version_conflict' ? 'rejected' : 'fail',
            status: 'CONFIGURED', reason: r.reason, rev: a.rev,
          });
          if (r.code === 'version_conflict' && r.rev !== undefined) {
            setAgents((prev) => prev.map((x, idx) => idx === i ? { ...x, rev: r.rev } : x));
            void refreshBackend();
          }
          return;
        }
        const saved = r.card;
        if (r.rev !== undefined) {
          setAgents((prev) => prev.map((x, idx) => idx === i ? { ...x, rev: r.rev } : x));
        }
        try { addAgentCard(a.name, { ...a, ...(r.rev !== undefined ? { rev: r.rev } : {}) }); } catch { /* 本地快照失败不否定服务端已保存 */ }
        // A29：只有服务端确认后才写成功审计；开关/隔离仍是档案，不等于执行端已强制。
        logAgent({
          action: 'agent_onboard', agent: a.name, op: 'configure', result: 'ok',
          status: saved?.status ?? 'CONFIGURED', priority: saved?.priority, circuit: saved?.circuit,
          rev: r.rev,
          config: {
            mcpTools: saved?.mcpTools ?? toServiceInput(a).mcpTools,
            isolation: saved?.isolation ?? toServiceInput(a).isolation,
            channels: saved?.channels ?? toServiceInput(a).channels,
            enforcement: 'archived_only',
          },
        });
        toast(`已保存 ${a.name} 接入档案；工具开关与隔离策略尚未被 MCP 执行端强制`);
        void refreshBackend();
      });
    }
  };

  const onRidClick = (name: string, rid?: string) => {
    if (!rid) {
      toast(`尚未生成 ${name} 的审计回执`);
      return;
    }
    // 真跳审计：壳层内切到审计页；独立窗口直接带 ?chain= 深链。
    const msg = `已打开审计页，定位 ${name} 的请求链路：${rid}`;
    if (window.parent && window.parent !== window) {
      requestShellView('audit');
      toast(msg);
    } else if (/jsdom/i.test(navigator.userAgent)) {
      // 单测环境没有真实导航；只验证点击行为与回执，不伪造页面。
      toast(msg);
    } else {
      window.location.href = `audit.html?chain=${encodeURIComponent(rid)}`;
    }
  };

  /* ---------- 自动接入：三路真扫 → 建卡 → auto_bind → 写 MCP ---------- */
  const runPipeline = useCallback((mode: 'discover' | 'manual' | 'auto') => {
    if (running) return;
    setRunning(true);
    setInstalledBusy(true);
    setFailure('');
    setLastTrigger(mode === 'auto' ? 'login' : mode);
    clearStageTimers();
    if (mode === 'discover') {
      setStageIndex(-1);
      setScanState('待扫描');
      [0, 1, 2].forEach((i) => {
        stageTimers.current.push(setTimeout(() => {
          setStageIndex(i);
          setScanState(RUNNING_STAGES[i]);
        }, 430 * (i + 1)));
      });
    } else if (mode === 'manual') {
      setStageIndex(3);
      setScanState('手动检测中…（宿主真扫 + 安装痕迹 + MCP 配置）');
    } else {
      setStageIndex(-1);
      setScanState('启动后自动扫描…（宿主真扫 + 安装痕迹 + MCP 配置）');
    }
    const begin = () => {
      setStageIndex(3);
      setScanState('宿主真扫 + 安装痕迹 + MCP 配置中…');
      void runAutoOnboard({
        role: session.role,
        sid: session.sid,
        form,
        signals,
        trigger: mode === 'manual' ? 'manual' : mode === 'auto' ? 'auto' : 'rebind',
      })
        .then((out) => {
          setInstalled(out.installed);
          setInstalledProbes(out.installedProbes);
          setInstalledSource(out.scan.capability === 'none' ? 'browser' : 'host');
          if (!out.ok) {
            const reason = out.reason ?? '未知原因';
            setFailure(reason);
            setScanState(`自动接入失败 · ${reason}`);
            toast(`自动接入失败：${reason}（可点「手动检测」重试）`);
            // 后端可能仍在绑定（超过客户端超时）：稍后用真值刷新，避免整页停留在失败态
            stageTimers.current.push(
              setTimeout(() => { void refreshStats(); }, 10_000),
              setTimeout(() => { void refreshStats(); }, 35_000),
            );
            return;
          }
          if (out.state) applyStoredState(out.state);
          // A29：一键接入逐家写内核审计（状态/原因取后端回执，后端不可达则如实标失败）
          const byName = new Map((out.backendCards ?? []).map((c) => [normalizeAgentKey(c.agent_name), c]));
          if (byName.size === 0) {
            // 后端没给回执（多为超时/连接中断）→ 不能把「没拿到」写成 DEGRADED，否则账本回放会把全部卡片刷成已降级
            toast('后端未返回接入回执：本轮不写降级状态；稍后自动刷新真值');
            stageTimers.current.push(
              setTimeout(() => { void refreshStats(); }, 10_000),
              setTimeout(() => { void refreshStats(); }, 35_000),
            );
          } else {
            for (const d of out.discovered) {
              const c = byName.get(normalizeAgentKey(d.name));
              // 名单里找不到回执的卡片同样不臆造状态（保持原值，等刷新）
              if (!c) continue;
              const connected = c.status === 'CONNECTED';
              logAgent({
                action: 'auto_bind', agent: d.name, op: 'one_click',
                result: connected ? 'pass' : 'fail',
                status: c.status,
                priority: c.priority,
                reason: c.lastTest?.reason,
                durationMs: c.lastTest?.durationMs,
                rev: c.rev,
              });
            }
          }
          const mcpNote = out.mcp?.changed.length ? `；MCP 已写入 ${out.mcp.changed.join('、')}` : '';
          const mcpFailed = out.mcp?.failed.length ? `；${out.mcp.failed.length} 个客户端写入失败（见下方说明）` : '';
          toast(`一键接入完成：自动发现 ${out.discovered.length} 个 Agent 并绑定${mcpNote}${mcpFailed}`);
          if (!out.discovered.length) {
            setScanState('完成 · 未发现本机 Agent 安装痕迹 · 宿主真扫');
          }
        })
        .catch((e: unknown) => {
          const reason = (e as Error)?.message ?? String(e);
          setFailure(reason);
          setScanState(`自动接入失败 · ${reason}`);
          toast(`自动接入失败：${reason}`);
        })
        .finally(() => {
          setRunning(false);
          setInstalledBusy(false);
        });
    };
    stageTimers.current.push(setTimeout(begin, mode === 'discover' ? 430 * 3 : 0));
  }, [running, session.role, session.sid, form, signals, toast, applyStoredState, clearStageTimers, logAgent, refreshStats]);

  // 批次18：应用重启恢复会话时没有登录事件 → 接入页挂载后补跑一轮三路真扫。
  // 批次33-A：改按「本次登录会话是否已扫过」判定（用户反馈：首次登录扫一次即可，切页面不该再扫）。
  // 已扫过就不起扫描：挂载初始态已从持久化快照回填卡片/发现行/接入状态，无需重复拉。
  // 无会话交给登录门禁；「手动检测 / 重新接入」始终真扫，不受标记约束。
  useEffect(() => {
    if (autoScanRef.current) return;
    if (!session.sid || session.loading) return;
    autoScanRef.current = true;
    if (hasAutoScannedSession(session.sid)) return;
    runPipeline('auto');
  }, [session.sid, session.loading, runPipeline]);

  const onDiscover = () => runPipeline('discover');
  const onManualDetect = () => runPipeline('manual');
  const toggleSignal = (key: keyof DiscoverSignals) => {
    setSignals((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      const label = key === 'mcp' ? 'MCP 注册表' : key === 'proc' ? '本机进程' : key === 'hb' ? '推送心跳' : '手动兜底';
      toast(`${next[key] ? '已开启' : '已关闭'}「${label}」；下次扫描生效`);
      return next;
    });
  };

  const onRebindAll = () => {
    if (running) return;
    for (const d of discovered) {
      backend.unbind(d.name);
      logAgent({ action: 'unbound', agent: d.name, op: 'rebind_all', result: 'ok' });
    }
    resetAutoOnboardState();
    setAutoOnboarded(false);
    setDiscovered([]);
    setLastOnboardAt(null);
    setFailure('');
    setStageIndex(-1);
    toast('已清除接入状态，重新扫描本机…');
    runPipeline('discover');
  };

  /** 吊销任意已建档卡片（2026-12-12：不再要求该卡必须在「本轮发现名单」里）。
   *  纯文案型 Agent（如 Hermes）也可能来自历史账本，用户同样需要一个明确的移除入口。 */
  const onRevokeCard = (name: string) => {
    setAgents((prev) => prev.filter((a) => a.name !== name));
    setDiscovered((prev) => prev.map((d) => (d.name === name ? { ...d, bound: false } : d)));
    removeAgentCard(name);
    try { backend.unbind(name); } catch { /* 后端不可达：本地已移除 */ }
    logAgent({ action: 'unbound', agent: name, op: 'revoke_card', result: 'ok' });
    const st = readOnboardState();
    if (st) {
      try {
        writeOnboardState({
          ...st,
          agentNames: st.agentNames.filter((n) => n !== name),
          discovered: (st.discovered ?? []).map((d) => (d.name === name ? { ...d, bound: false } : d)),
          seq: Date.now(),
        });
      } catch { /* 存储不可用：本地已移除 */ }
    }
    toast(`已吊销「${name}」的自动绑定（审计 unbound）；可在「扫描与发现」重新接入`);
  };

  const onUnbind = (i: number) => {
    const d = discovered[i];
    if (!d) return;
    const next = discovered.map((x, idx) => (idx === i ? { ...x, bound: false } : x));
    setDiscovered(next);
    setAgents((prev) => prev.map((a) => (a.name === d.name
      ? { ...a, state: 'onboard' as const, installHit: false, mcp: undefined }
      : a)));
    backend.unbind(d.name);
    logAgent({ action: 'unbound', agent: d.name, op: 'unbind', result: 'ok' });
    // 持久化名单同步移除，避免刷新后又回到「已绑定」
    const st = readOnboardState();
    if (st) {
      writeOnboardState({
        ...st,
        agentNames: st.agentNames.filter((n) => n !== d.name),
        discovered: (st.discovered ?? []).filter((x) => x.name !== d.name),
        seq: Date.now(),
      });
    }
    toast(`已撤销 ${d.name} 的自动绑定（审计 unbound）；恢复需重跑一键接入`);
  };

  const onAddCardForInstalled = (f: InstalledAgent) => {
    if (agents.some((a) => a.name.toLowerCase() === f.agent.toLowerCase())) {
      toast(`${f.agent} 已有接入卡片（不重复新增）`);
      return;
    }
    const spec = specOf(f.agent);
    const card = makeCard(f.agent, { ...spec, badge: f.badge, label: f.label });
    card.installHit = true;
    addAgentCard(f.agent, card);
    setAgents((prev) => [...prev, card]);
    void backend.save(card).then((r) => {
      logAgent({
        action: 'agent_onboard', agent: f.agent, op: 'manual_add',
        result: r.ok ? 'ok' : 'fail', status: r.ok ? 'CONFIGURED' : undefined,
        reason: r.ok ? undefined : r.reason, rev: r.rev,
      });
      refreshStats();
      toast(r.ok
        ? `已新增并保存接入档案：${f.agent}（安装命中；MCP 连通待验证）`
        : `卡片已新增，但服务端保存失败：${r.reason ?? '未确认'}；请勿视为配置已生效`);
    });
  };

  /** 「再次检测不到 → 提示删除卡片」：用户确认后做四处清理（本地快照/持久化名单/后端卡片/内存态）。 */
  const onDeleteUndetected = (name: string) => {
    const ok = typeof window === 'undefined' || typeof window.confirm !== 'function'
      ? true
      : window.confirm(`本机已检测不到「${name}」的安装痕迹，确认删除这张接入卡片？`);
    if (!ok) return;
    removeAgentCard(name);
    const st = readOnboardState();
    if (st) {
      writeOnboardState({
        ...st,
        agentNames: st.agentNames.filter((n) => n !== name),
        discovered: (st.discovered ?? []).filter((d) => d.name !== name),
        seq: Date.now(),
      });
    }
    // UI 先落地，后端清理 best-effort（即便后端不可达，卡片也已从本地移除）
    setAgents((prev) => prev.filter((a) => a.name !== name));
    setDiscovered((prev) => prev.filter((d) => d.name !== name));
    try { backend.unbind(name); } catch { /* 后端不可达：本地已删，重新扫描可能再发现该卡 */ }
    // 直接写账本审计（不触发 syncLedger 的 merge，否则 bound=false 会把刚删的卡合并回来）。
    // 账本里该卡 bound=false，刷新时 restoreCards 无快照 + merge 不补卡 → 不复活。
    void recordAgentAction(getKernelStorage(), {
      action: 'unbound', agent: name, op: 'undetected_delete', result: 'ok',
      tenant: ledgerTenant, form,
    }).catch(() => { /* 账本不可达：删除动作本身已完成 */ });
    toast(`已删除「${name}」接入卡片；如重新安装可再次扫描接入`);
  };

  /** 自动清理（2026-12-12 用户口径「直接自动删除」）：本机已无安装证据的卡片 / 聊天类桌面端卡片。
   *  与 onDeleteUndetected 的区别只是不弹确认；清理范围一致（本地快照 + 持久化名单 + 后端卡片 + 账本 unbound）。 */
  const onAutoPrune = useCallback((names: string[]) => {
    if (names.length === 0) return;
    const alive = new Set(names.map((n) => n.toLowerCase()));
    for (const n of names) removeAgentCard(n);
    const st = readOnboardState();
    if (st) {
      try {
        writeOnboardState({
          ...st,
          agentNames: st.agentNames.filter((n) => !alive.has(n.toLowerCase())),
          discovered: (st.discovered ?? []).filter((d) => !alive.has(d.name.toLowerCase())),
          seq: Date.now(),
        });
      } catch { /* 存储不可用：本地已删 */ }
    }
    setAgents((prev) => prev.filter((a) => !alive.has(a.name.toLowerCase())));
    setDiscovered((prev) => prev.filter((d) => !alive.has(d.name.toLowerCase())));
    for (const n of names) {
      try { backend.unbind(n); } catch { /* 后端不可达：本地已删 */ }
      void recordAgentAction(getKernelStorage(), {
        action: 'unbound', agent: n, op: 'auto_prune', result: 'ok',
        tenant: ledgerTenant, form,
      }).catch(() => { /* 账本不可达：删除动作本身已完成 */ });
    }
    toast(`已自动删除 ${names.length} 张无安装证据的接入卡片：${names.join('、')}`);
  }, [backend, ledgerTenant, form, toast]);

  /** 本机安装证据快照（硬证据 = 可建卡；软证据 = 仅证明「用过」，用来避免误删）。 */
  const liveInstallRef = useRef<{ hard: Set<string>; soft: Set<string> } | null>(null);
  // 2026-12-13：安装证据是异步回填的，必须有个状态位触发清理 effect——否则「挂载时 agents 没变」
  // 会让 effect 永不二次执行，历史假卡（OpenCode）就永远删不掉。
  const [installTick, setInstallTick] = useState(0);
  const pruneScanRef = useRef(false);
  const agentsRef = useRef(agents);
  agentsRef.current = agents;

  // 挂载后单跑一次安装证据扫描：不依赖「本会话已扫过」标记，保证卡片清理用当前真值。
  // 2026-12-13 用户明确「没安装的直接删除」：不再等登录会话——安装探测是纯本机只读 IPC，
  // 没有会话也能跑；否则未登录时历史假卡（如已卸载的 OpenCode）会一直挂着。
  useEffect(() => {
    if (pruneScanRef.current) return;
    if (session.loading) return;
    pruneScanRef.current = true;
    if (hostCapability() === 'none') return;
    void hostCall<{ found?: InstalledAgent[]; softFound?: InstalledAgent[]; probes?: Record<string, string> }>(
      'hostAgentDetect:run',
    ).then((r) => {
      const found = Array.isArray(r?.found) ? r.found : null;
      // 一路探测都没跑起来 → 视为扫描失败，不删任何卡片（宁可不删，也不误删）
      if (!found || Object.keys(r?.probes ?? {}).length === 0) return;
      const soft = Array.isArray(r?.softFound) ? r.softFound : [];
      liveInstallRef.current = {
        hard: new Set(found.map((f) => normalizeAgentKey(f.agent))),
        soft: new Set(soft.map((f) => normalizeAgentKey(f.agent))),
      };
      setInstalled(found.filter((f) => !isDesktopAppClient(f.agent)));
      setInstalledProbes(r?.probes ?? {});
      setInstalledSource('host');
      setInstallTick((n) => n + 1);
    }).catch(() => { /* 宿主不可达：保留现状，等手动检测 */ });
  }, [session.sid, session.loading]);

  // 卡片清理：聊天类桌面端 + 声称已接入但硬/软证据都找不到的卡片，直接删除（含账本回放出来的历史卡）。
  useEffect(() => {
    const live = liveInstallRef.current;
    if (!live) return;
    const victims = findAutoPruneCards(agentsRef.current, live);
    if (victims.length > 0) onAutoPrune(victims);
  }, [agents, onAutoPrune, installTick]);

  // 登录门禁：未登录 → 提示并阻止
  if (!hasActiveSession()) {
    return (
      <div className="aob-page" data-testid="agent-onboard-page">
        <div className="aob-gate">
          <div className="aob-gate-card">
            <h2>请先登录</h2>
            <p>登录后可访问 Agent 接入页（REQ-003）。点击确定跳转至首页登录后重试。</p>
            <button
              className="af-btn pri"
              id="btnGotoLoginFromAgent"
              type="button"
              onClick={() => {
                if (window.opener) window.close();
                else window.location.href = '/index.html';
              }}
            >
              → 前往登录页
            </button>
          </div>
        </div>
      </div>
    );
  }

  const freshInstalled = installed.filter((f) => !agents.some((a) => keyName(a.name) === keyName(f.agent)));
  const failureNode = failure ? (
    <div className="notice warn" data-testid="onboard-failure">
      <span className="ni">!</span>
      <div><b>自动接入未完成。</b> {failure} · 可点「手动检测」重试。</div>
      <div className="right">
        <button className="btn xs" type="button" data-testid="onboard-retry" onClick={onManualDetect}>重试</button>
      </div>
    </div>
  ) : null;

  // 四步流水线：①扫描 ②绑定 ③验证 ④审计；注记只写人话，不外泄内部字段。
  const boundCount = discovered.filter((d) => d.bound).length;
  const pipelineSteps = [
    { k: 1, title: '扫描', note: `读取安装痕迹与 MCP 配置，命中 ${discovered.length} 个 Agent` },
    { k: 2, title: '绑定', note: `按默认策略写入，${boundCount} 个绑定` },
    { k: 3, title: '验证', note: '逐个验证安装痕迹，失败自动降级' },
    // 2026-12-12：第四步「审计」恢复显示（一直存在于 RUNNING_STAGES，之前版式压缩时只画了 3 张卡）
    { k: 4, title: '审计', note: '逐家写内核账本（auto_bind），状态取后端回执，可按 request_id 回查' },
  ];

  const connectedCount = agents.filter((a) => a.mcp?.checked && a.mcp.ok).length;
  // 「未验证」只统计真正有 MCP 配置面、还没实测的卡；纯文案 Agent 不算待办（2026-12-12）
  const unverifiedCount = agents.filter((a) => a.installHit && !a.mcp?.checked && hasMcpConfigSurface(a.name)).length;
  const installHitCount = agents.filter((a) => a.installHit).length;
  const degradedAgents = agents.filter((a) => a.state === 'degraded' || (a.mcp?.checked && !a.mcp.ok));
  const degradedCount = degradedAgents.length;
  // 「再次检测不到」：仅在本轮扫描成功完成后判定，历史命中过安装痕迹但本轮真扫已找不到 → 提示确认删除。
  const undetectedNames = findUndetectedCards({
    cards: agents,
    installed,
    scanFinished: !failure && autoOnboarded && !!lastOnboardAt && !running,
  });
  const undetectedSet = new Set(undetectedNames.map((n) => n.toLowerCase()));
  const totalTests = Object.values(stats).reduce((n, s) => n + (s.todayTests ?? 0), 0);
  const totalPassed = Object.values(stats).reduce((n, s) => n + (s.todayPassed ?? 0), 0);
  const passRate = totalTests > 0 ? `${((totalPassed / totalTests) * 100).toFixed(1)}%` : '无样本';
  const lastScanText = running ? '扫描中' : lastOnboardAt ? fmtClock(lastOnboardAt) : '未扫描';
  const visibleAgents = (() => {
    const q = query.trim().toLowerCase();
    const rank = (a: UiAgentCard) => (a.state === 'degraded' || (a.mcp?.checked && !a.mcp.ok) ? 0 : a.state === 'connected' ? 1 : 2);
    const filtered = agents.filter((a) => {
      if (q && !a.name.toLowerCase().includes(q)) return false;
      if (filter === 'ok') return a.mcp?.checked === true && a.mcp.ok === true;
      if (filter === 'warn') return a.state === 'degraded' || (a.mcp?.checked === true && a.mcp.ok === false);
      return true;
    });
    return [...filtered].sort((x, y) => {
      if (sortMode === 'recent') {
        return (statsForAgent(stats, y.name)?.lastTestAt ?? 0) - (statsForAgent(stats, x.name)?.lastTestAt ?? 0);
      }
      const r = rank(x) - rank(y);
      if (r !== 0) return r;
      return (statsForAgent(stats, y.name)?.lastTestAt ?? 0) - (statsForAgent(stats, x.name)?.lastTestAt ?? 0);
    });
  })();
  const selectedAgent = visibleAgents.find((a) => a.name === selectedName) ?? visibleAgents[0] ?? null;

  return (
    <div className="cn-page" data-testid="agent-onboard-page">
      <div className="page">
        <div className="page-head" data-testid="agent-head">
          <div>
            <h1>Agent 接入</h1>
            <div className="page-sub">
              <span className={`live${failure ? ' bad' : ''}`} />
              本机已接入 <b>{agents.length}</b> 个 Agent
              <span className="sep" />
              安装命中 <b>{installHitCount}</b>
              <span className="sep" />
              MCP 已连通 <b>{connectedCount}</b>
              <span className="sep" />
              最近扫描 <b>{lastScanText}</b>
            </div>
            <div className="lead">自动发现本机 Agent，按默认值绑定；每个绑定都可撤销。</div>
          </div>
          <div className="ph-actions">
            <button className="btn" type="button" data-testid="head-rebind-all" onClick={onRebindAll}>撤销并重接</button>
            <button className="btn" type="button" data-testid="head-manual-detect" disabled={installedBusy || running} onClick={onManualDetect}>手动检测</button>
            <button className="btn primary" type="button" data-testid="agent-scan" aria-label="⚡ 自动发现并接入本机 Agent" disabled={running} onClick={onDiscover}>
              {running ? '接入中…' : '自动发现并接入'}
            </button>
          </div>
        </div>

        <div className="kpis">
          <div className="kpi">
            <div className="k">已接入</div>
            <div className="v">{agents.length}<em>个</em></div>
            <div className="d">安装命中 {installHitCount} 个</div>
          </div>
          <div className="kpi">
            <div className="k">MCP 已连通</div>
            <div className="v">{connectedCount}<em>/ {agents.length}</em></div>
            <div className="d">实测 tools/list · 未验证 {unverifiedCount}</div>
          </div>
          <div className={`kpi${degradedCount ? ' warn' : ''}`}>
            <div className="k">需处理</div>
            <div className="v">{degradedCount}<em>个</em></div>
            <div className="d">{degradedCount ? degradedAgents.map((a) => a.name).join('、') : '没有降级或不通的卡片'}</div>
          </div>
          <div className="kpi">
            <div className="k">今日探测</div>
            <div className="v">{totalTests}<em>次</em></div>
            <div className="d">通过 {totalPassed} · 成功率 {passRate}</div>
          </div>
        </div>

        {failureNode}

        {undetectedNames.length > 0 ? (
          <div className="notice warn" data-testid="undetected-notice">
            <span className="ni">!</span>
            <div>
              <b>以下 {undetectedNames.length} 张卡片本机已检测不到安装痕迹</b>（可能已卸载）。确认后删除卡片；若仍在使用请重新扫描。
              <div className="undetected-rows">
                {undetectedNames.map((n) => (
                  <span className="undetected-chip" data-undetected={n} key={n}>
                    {n}
                    <button className="btn xs" type="button" data-testid={`undetected-delete-${n}`} onClick={() => onDeleteUndetected(n)}>删除卡片</button>
                  </span>
                ))}
              </div>
            </div>
          </div>
        ) : null}

        <div className="tabs" role="tablist">
          <button className={`tab${tab === 0 ? ' active' : ''}`} type="button" role="tab" aria-selected={tab === 0} data-testid="agent-tab-0" onClick={() => setTab(0)}>
            Agent <span className="num">{agents.length}</span>
          </button>
          <button className={`tab${tab === 1 ? ' active' : ''}`} type="button" role="tab" aria-selected={tab === 1} data-testid="agent-tab-1" onClick={() => setTab(1)}>
            扫描与发现 <span className="num">{freshInstalled.length}</span>
          </button>
        </div>

        <div hidden={tab !== 0}>
          <div className="conn-layout">
            <div className="stack">
              <div className="mcp-toolbar">
                <div className="chips" role="group" aria-label="按状态筛选">
                  {([['all', '全部', agents.length], ['ok', 'MCP 已连通', connectedCount], ['warn', '需处理', degradedCount]] as const).map(([id, label, n]) => (
                    <button key={id} type="button" className={`chip${filter === id ? ' on' : ''}`} data-filter={id} onClick={() => setFilter(id)}>
                      {label} <b>{n}</b>
                    </button>
                  ))}
                </div>
                <div className="right">
                  <input className="input" style={{ width: 180, height: 27 }} placeholder="搜索 Agent" aria-label="搜索 Agent" value={query} onChange={(e) => setQuery(e.target.value)} />
                  <button className="btn sm" type="button" data-testid="agent-sort" onClick={() => setSortMode((m) => (m === 'state' ? 'recent' : 'state'))}>
                    {sortMode === 'state' ? '按状态排序' : '按最近排序'}
                  </button>
                </div>
              </div>

              {agents.length === 0 ? (
                <div className="empty" data-testid="cards-empty">
                  <div className="ec">0</div>
                  <b>尚无接入卡片</b>
                  <span>完成一次本机扫描后，绑定的 Agent 会出现在这里。</span>
                  <button className="btn primary sm" type="button" onClick={() => setTab(1)}>去扫描本机</button>
                </div>
              ) : visibleAgents.length === 0 ? (
                <div className="empty sm" data-testid="cards-filter-empty">
                  <div className="ec">0</div><b>没有匹配的 Agent</b><span>换个筛选条件或清空搜索。</span>
                </div>
              ) : (
                <div className="agent-list" id="agent-list">
                  {visibleAgents.map((a) => {
                    const stt = statusOf(a, hasMcpConfigSurface(a.name));
                    const st = statsForAgent(stats, a.name) ?? liveStatsOf(a);
                    const conn = st && st.tests > 0 ? `${Math.round((st.passed / st.tests) * 100)}%` : '未取数';
                    const rtt = st?.avgRtt ?? st?.lastRtt;
                    const lat = rtt != null ? (rtt >= 1000 ? `${(rtt / 1000).toFixed(1)}s` : `${Math.round(rtt)}ms`) : '未取数';
                    const last = st?.lastTestAt ? fmtClock(st.lastTestAt) : '未检测';
                    const keyMask = a.key.tail ? `•••• ${a.key.tail}` : '统一令牌';
                    const credential = !!a.key.tail || !!a.key.rotatedAt || (!!a.key.last && !['未记录', '未配置', '已吊销'].includes(a.key.last));
                    const undetected = undetectedSet.has(a.name.toLowerCase());
                    return (
                      <button
                        key={a.name} type="button"
                        className={`agent-row${selectedAgent?.name === a.name ? ' sel' : ''}`}
                        data-agent-name={a.name} data-state={stt.cls === 'ok' ? 'ok' : stt.cls === 'warn' ? 'warn' : 'onboard'}
                        data-undetected={undetected ? 'true' : undefined}
                        onClick={() => setSelectedName(a.name)}
                      >
                        <div className="agent-logo">{initials(a.name)}</div>
                        <div style={{ minWidth: 0 }}>
                          <div className="agent-name"><b>{a.name}</b><span className={`badge ${stt.cls}`}>{stt.text}</span>{undetected ? <span className="badge warn" data-testid={`undetected-badge-${a.name}`}>检测不到</span> : null}</div>
                          <div className="agent-sub"><span>最近检测 {last}</span><span className="sep" /><span>{credential ? '凭据已配置' : '统一令牌·无逐卡密钥'}</span><span className="sep" /><span>探测 {st?.tests ?? 0} 次</span>{undetected ? <><span className="sep" /><span>本机已检测不到安装痕迹</span></> : null}</div>
                          <div className="agent-metrics"><span>通过率<b>{conn}</b></span><span>平均耗时<b>{lat}</b></span><span>凭据<b>{keyMask}</b></span></div>
                        </div>
                        <div className="agent-state"><span className={`badge ${stt.cls}`}>{stt.cls === 'ok' ? '正常' : stt.cls === 'warn' ? '待处理' : stt.cls === 'muted' ? '仅文案' : '待验证'}</span><span className="t">{last}</span></div>
                      </button>
                    );
                  })}
                </div>
              )}

              <SessionCoverageCard agentNames={agents.map((a) => a.name)} />

              <section className="card">
                <div className="card-hd"><h2>默认策略</h2><span className="right mini">自动绑定沿用，可逐卡修改</span></div>
                <div className="card-bd">
                  <div className="agent-rule-strip">
                    <div className="r"><b>项目隔离</b>按项目共享，不跨项目串记忆</div>
                    <div className="r"><b>偏好共享</b>个人偏好在 Agent 间保持一致</div>
                    <div className="r"><b>双通道</b>推送主，拉取补偿</div>
                    <div className="r"><b>写入边界</b>默认只读召回，P2 写入需确认</div>
                  </div>
                </div>
              </section>

            </div>

            <aside className="rail">
              <section className="card agent-detail">
                <div className="card-hd">
                  <h2>接入配置</h2>
                  <span className={`badge ${selectedAgent ? statusOf(selectedAgent).cls : ''}`}>{selectedAgent ? statusOf(selectedAgent).text : '未接入'}</span>
                  <span className="right mini" data-testid="detail-rev">{selectedAgent?.rev ? `第 ${selectedAgent.rev} 版` : '版本未同步'}</span>
                </div>
                <div className="card-bd">
                  <div id="cards">
                    {agents.map((a, i) => (
                      <AgentCard
                        key={a.name}
                        hidden={selectedAgent?.name !== a.name}
                        agent={a}
                        error={errors[a.name] ?? ''}
                        testDisabled={a.circuit === 'OPEN'}
                        saveDisabled={!!errors[a.name]}
                        injectVisible={!!injectShown[a.name]}
                        testEvidence={evidence[a.name]}
                        failureReason={failureReasons[normalizeAgentKey(a.name)]}
                        stats={statsForAgent(stats, a.name) ?? liveStatsOf(a)}
                        tenantOverride={tenantLabel}
                        onToolChange={(t, c) => onToolChange(i, t, c)}
                        onIsoChange={(k, c) => onIsoChange(i, k, c)}
                        onChanChange={(ch, c) => onChanChange(i, ch, c)}
                        onAct={(act) => onAct(i, act)}
                        onRidClick={onRidClick}
                        mcpCapable={hasMcpConfigSurface(a.name)}
                        onRevoke={() => onRevokeCard(a.name)}
                      />
                    ))}
                  </div>
                  {!selectedAgent && <div className="empty sm"><div className="ec">0</div><b>还没有可展示的接入卡片</b><span>先完成本机扫描与绑定。</span></div>}
                </div>
              </section>

              <section className="card">
                <div className="card-hd"><h2>口径</h2></div>
                <div className="card-bd">
                  <dl className="kv">
                    <dt>探测通过率</dt><dd>安装痕迹命中数 ÷ 探测次数</dd>
                    <dt>MCP 连通</dt><dd>拿配置令牌实测 tools/list，未测显示未验证</dd>
                    <dt>平均耗时</dt><dd>逐家探测耗时均值，无样本显示未取数</dd>
                    <dt>降级</dt><dd>只切补偿通道，数据完整性不变</dd>
                  </dl>
                </div>
              </section>
            </aside>
          </div>
        </div>

        <div hidden={tab !== 1}>
          <div className="stack">
            <section className="card">
              <div className="card-hd">
                <h2>本机扫描</h2>
                <span className={`badge ${running ? 'warn' : failure ? 'bad' : 'ok'}`}>{running ? '进行中' : failure ? '未完成' : '本机真扫'}</span>
                {autoOnboarded && !running ? <span className="badge ok">已自动接入</span> : null}
                <span className="right mini" data-testid="pipeline-hint">
                  {running ? '本轮进行中' : lastTrigger === 'login' ? '本次由登录自动触发 · 已完成' : lastTrigger === 'manual' ? '手动检测 · 已完成' : lastTrigger === 'discover' ? '手动触发 · 已完成' : '待触发'}
                </span>
              </div>
              <div className="card-bd">
                <div className="pipeline af-steps" data-testid="pipeline-steps">
                  {pipelineSteps.map((s) => {
                    const done = stageIndex >= s.k;
                    const cur = running && !done && (s.k === 1 || stageIndex >= s.k - 1);
                    return (
                      <div key={s.k} className={`step af-step${cur ? ' cur' : ''}${!done && !cur ? ' pend' : ''}`} data-step={s.k} data-state={done ? 'done' : cur ? 'cur' : 'pend'}>
                        <div className="n">{done ? '✓' : s.k}</div>
                        <b>{s.title}</b>
                        <span>{s.note}</span>
                      </div>
                    );
                  })}
                </div>
                <div className="row" style={{ marginTop: 9 }}>
                  <button className="btn primary sm" type="button" data-testid="scan-run" disabled={running} onClick={onDiscover}>重新扫描并接入</button>
                  <button className="btn sm" type="button" data-testid="manual-detect" disabled={installedBusy || running} onClick={onManualDetect}>手动检测</button>
                  <FormBadge form={form} />
                  <span className="badge" id="scanState" data-testid="scan-state">{scanState}</span>
                </div>
                <div className="signal-row" style={{ marginTop: 9 }}>
                  <span>发现信号</span>
                  {([['mcp', 'MCP 注册表'], ['proc', '本机进程'], ['hb', '推送心跳'], ['manual', '手动兜底']] as const).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      className="switch-row"
                      data-signal={key}
                      aria-pressed={!!signals[key]}
                      onClick={() => toggleSignal(key)}
                      style={{ background: 'none', border: 0, padding: 0, cursor: 'pointer' }}
                    >
                      <span className={`switch${signals[key] ? ' on' : ''}`} role="switch" aria-checked={!!signals[key]} aria-label={label} />
                      {label}
                    </button>
                  ))}
                </div>
                <p className="note">关掉的信号不参与下一轮扫描；开关只影响发现范围，不改本机配置。</p>
              </div>
            </section>

            <section className="card">
              <div className="card-hd"><h2>已发现 Agent</h2><span className="badge">{discovered.length} 个</span><span className="right mini">发现即绑定，可逐条撤销</span></div>
              <div className="card-bd">
                <div id="found">
                  {discovered.map((d, i) => {
                    const st = d.bound
                      ? d.ok
                        ? <span className="badge ok">已绑定</span>
                        : <span className="badge warn">待补</span>
                      : <span className="badge">未绑定</span>;
                    return (
                      <div className={`found${d.bound ? '' : ' unbound'}`} key={d.name} data-disc={i}>
                        <div className="found-head">
                          <b>{d.name}</b>
                          {st}
                          <span className="found-actions">
                            {d.bound ? <button className="btn xs" data-unbind={i} onClick={() => onUnbind(i)}>撤销</button> : null}
                          </span>
                        </div>
                        <div className="found-meta mini">
                          {d.bound ? (
                            <>
                              信号：{d.signal}{d.source === 'host' ? ' · 宿主真扫' : d.source === 'kernel' ? ' · 内核模拟' : ''}
                              {d.mcp?.checked ? ` · MCP ${d.mcp.ok ? '实测连通' : '实测未连通'}` : ' · MCP 未验证'}
                            </>
                          ) : '未发现信号 · 需手填端点'}
                        </div>
                      </div>
                    );
                  })}
                  {discovered.length === 0 ? (
                    <div className="empty sm" id="scan-empty"><div className="ec">0</div><b>没有发现新的 Agent</b><span>本机安装痕迹为空；安装后点「重新扫描并接入」。</span></div>
                  ) : null}
                </div>
              </div>
            </section>

            <section className="card">
              <div className="card-hd"><h2>新发现</h2><span className="badge">{freshInstalled.length} 个</span><span className="right mini">有安装痕迹，尚未建卡</span></div>
              <div className="card-bd" id="installedAgents" data-testid="installed-agents">
                {freshInstalled.map((f) => (
                  <div className="found" key={f.agent}>
                    <div className="found-head">
                      <b>{f.agent}</b>
                      <span className="found-actions"><button className="btn xs" type="button" onClick={() => onAddCardForInstalled(f)}>新增接入卡片</button></span>
                    </div>
                    <div className="found-meta mini">{f.via === 'cli' ? 'CLI' : f.via === 'app' ? '桌面端' : f.via === 'startmenu' ? '开始菜单' : f.via === 'config' ? '配置文件' : '注册表'} · {f.source}{f.version ? ` · v${f.version}` : ''}</div>
                  </div>
                ))}
                {freshInstalled.length === 0 ? (
                  <div className="empty sm"><div className="ec">0</div><b>没有新发现</b><span>{installedSource === 'browser' ? '浏览器模式无法读取本机安装痕迹。' : '安装痕迹都已建卡。'}</span></div>
                ) : null}
                <p className="note">来源：{installedSource === 'host' ? '主进程真探测' : installedSource === 'browser' ? '浏览器降级（无法探测本机）' : '未探测'} · 已安装 {installed.length} 个 · 探测 {Object.keys(installedProbes).length} 项</p>
              </div>
            </section>
          </div>
        </div>
      </div>

      <div className={toastMsg ? 'toast show' : 'toast'} id="toast">{toastMsg}</div>
    </div>
  );
}



