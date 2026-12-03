// Agent 接入页容器（REQ-003 · 批次48 起 1:1 对齐设计真源 stratum-a-full.html pg-agent 段）：
// 单页版式 af-head → 一键接入流水线（三步）→ 扫描明细 → Agent 卡区(af-g3) → MCP 客户端面板 → 网页版对话接入。
// 业务内核复用 src/agentOnboard/*（状态机/校验/服务），此处只做"原型逻辑 → React state"的翻译。
// 批次16：登录自动接入结果经 storage 事件即时恢复；卡片接真实统计/熔断/延迟/租户。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AgentRealStats, DiscoveredAgent, InstalledAgent, UiAgentCard,
} from '../../types/agentOnboard.ts';
import { hasActiveSession } from '../Home/crossTabAuth.ts';
import { AgentCard, toolRef } from './AgentCard.tsx';
import type { TestEvidence } from './TestPanel.tsx';
import { OneClickOnboard } from './OneClickOnboard.tsx';
import { restoreCards, restoreDiscovered, makeCard, specOf } from './cards.ts';
import { addAgentCard } from './store.ts';
import {
  ONBOARD_STATE_KEY, readOnboardState, writeOnboardState,
  type OnboardMcpSummary, type OnboardState,
} from './onboardState.ts';
import { getOnboardInjectPreview } from './coreOnboard.ts';
import { getKernelStorage, getTenant } from '../kernel.ts';
import {
  loadAgentLedger, mergeLedgerIntoCards, recordAgentAction,
  type AgentActionInput, type OnboardTenant,
} from './ledger.ts';
import { normalizeAgentKey, statsForAgent, useBackendMirror } from './useBackendMirror.ts';
import {
  ONBOARD_FAILURE_KEY, hasAutoScannedSession, readOnboardFailure, resetAutoOnboardState, runAutoOnboard,
} from './autoOnboard.ts';
import { hostCapability } from '../../desktop/hostBridge.ts';
import { useHostTheme } from '../shared/hostTheme.ts';
import { useSessionContext } from '../shared/session.ts';
import { requestShellView } from '../shared/shellNavigate.ts';
import './theme.css';
import '../shared/connPage.css';

// 19.10 运行时检测当前端（实现已抽到 shared/detectForm.ts：壳层启动自动接入也要用同一份）。
// 这里原样再导出，页面内部与既有调用方（含测试）的引用路径都不变。
import { detectForm } from '../shared/detectForm.ts';
export { detectForm };

const RUNNING_STAGES = ['扫描注册信号中…', '自动分级中…', '按默认值绑定中…', '测通并写审计中…'];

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
    lastTest?: { ok: boolean; reason: string };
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
      return {
        ...a,
        ...(c.circuit ? { circuit: c.circuit as UiAgentCard['circuit'] } : {}),
        ...(c.priority ? { badge: c.priority.toLowerCase() as UiAgentCard['badge'] } : {}),
        ...(state ? { state } : {}),
      };
    }));
  }, []);
  const backend = useBackendMirror(onCards, setStats);
  const refreshBackend = backend.refresh;
  // 初始态 = 用户真实接入过的卡片/发现行/安装痕迹（localStorage 持久化）
  const [agents, setAgents] = useState<UiAgentCard[]>(restoreCards);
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
  const [mcpSummary, setMcpSummary] = useState<OnboardMcpSummary | null>(() => initial?.mcp ?? null);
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
  /** 流水线最近一次触发方式（设计稿 hint：trigger=login|manual|discover） */
  const [lastTrigger, setLastTrigger] = useState<string>(() => (initial ? 'login' : '未触发'));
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
    } catch {
      /* 账本不可达：保留本地快照，不伪造状态 */
    }
  }, [ledgerTenant]);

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
    setAgents((prev) => mergeRestored(prev, restoreCards()));
    setDiscovered(restoreDiscovered());
    setInstalled(st.installed ?? []);
    setInstalledProbes(st.installedProbes ?? {});
    setInstalledSource(st.source === 'host' ? 'host' : 'browser');
    setMcpSummary(st.mcp ?? null);
    setAutoOnboarded(true);
    setFailure('');
    setStageIndex(3);
    setLastTrigger('login');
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
          ? (checked ? '已开启项目 ID 跨 Agent 共享' : '已关闭：该项目记忆不再跨 Agent 共享')
          : (checked ? '个人偏好跨 Agent/项目共享（按用户）' : '个人偏好随项目隔离'),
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
            reason: r.reason,
          },
        }));
        // 真实拨测结果落回卡片状态点：失败 → 降级，绝不滞留「已连通」
        const st = uiStateOf(r.status);
        if (st) patchAgent(i, (x) => ({ ...x, state: st }));
        setFailureReasons((m) => {
          const next = { ...m };
          if (r.ok) delete next[a.name];
          else next[a.name] = r.reason ?? '接入后端不可达，本地未验证';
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
        patchAgent(i, (x) => ({ ...x, key: { ...x.key, last: '刚轮换', rotated: true } }));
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
      toast(`已保存 ${a.name} 接入配置`);
      backend.save(a);
      // A29：接入/改配置写内核审计（result=ok 才会被账本回放采用）
      logAgent({ action: 'agent_onboard', agent: a.name, op: 'configure', result: 'ok', status: 'CONFIGURED', rev: a.rev });
    }
  };

  const onRidClick = (name: string) => toast(`打开审计页（独立窗口）定位 ${name} 的请求链路`);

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
            return;
          }
          if (out.state) applyStoredState(out.state);
          // A29：一键接入逐家写内核审计（状态/原因取后端回执，后端不可达则如实标失败）
          const byName = new Map((out.backendCards ?? []).map((c) => [normalizeAgentKey(c.agent_name), c]));
          for (const d of out.discovered) {
            const c = byName.get(normalizeAgentKey(d.name));
            const connected = c?.status === 'CONNECTED';
            logAgent({
              action: 'auto_bind', agent: d.name, op: 'one_click',
              result: connected ? 'pass' : 'fail',
              status: c?.status ?? 'DEGRADED',
              priority: c?.priority,
              reason: c?.lastTest?.reason ?? out.backendError,
              durationMs: c?.lastTest?.durationMs,
              rev: c?.rev,
            });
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
  }, [running, session.role, session.sid, form, toast, applyStoredState, clearStageTimers, logAgent]);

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

  const onRebindAll = () => {
    if (running) return;
    for (const d of discovered) {
      backend.unbind(d.name);
      logAgent({ action: 'unbound', agent: d.name, op: 'rebind_all', result: 'ok' });
    }
    resetAutoOnboardState();
    setAutoOnboarded(false);
    setDiscovered([]);
    setMcpSummary(null);
    setFailure('');
    setStageIndex(-1);
    toast('已清除接入状态，重新扫描本机…');
    runPipeline('discover');
  };

  const onUnbind = (i: number) => {
    const d = discovered[i];
    if (!d) return;
    const next = discovered.map((x, idx) => (idx === i ? { ...x, bound: false } : x));
    setDiscovered(next);
    setAgents((prev) => prev.map((a) => (a.name === d.name ? { ...a, state: 'onboard' as const } : a)));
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
    addAgentCard(f.agent, card);
    setAgents((prev) => [...prev, card]);
    backend.save(card);
    logAgent({ action: 'agent_onboard', agent: f.agent, op: 'manual_add', result: 'ok', status: 'CONFIGURED' });
    refreshStats();
    toast(`已新增接入卡片：${f.agent}（未连通；点「测试接入」验证）`);
  };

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

  const mcpText = mcpSummary
    ? [
        mcpSummary.wired.length > 0
          ? `已写入 ${mcpSummary.wired.join('、')}${mcpSummary.changed.length > 0 ? `（本次新增 ${mcpSummary.changed.join('、')}）` : ''}`
          : '',
        mcpSummary.manual.length > 0 ? `需手工添加 ${mcpSummary.manual.join('、')}（无稳定可写配置）` : '',
        mcpSummary.failed.length > 0
          ? `失败 ${mcpSummary.failed.map((f) => `${f.client}（${f.reason}）`).join('；')}`
          : '',
      ].filter(Boolean).join(' · ')
    : '';
  const failureNode = failure ? (
    <div className="af-alert warn" data-testid="onboard-failure">
      <span className="tag">WARN</span>
      <span>⚠ 自动接入未完成：{failure} —— 请点「🔍 手动检测」重试（逐路读取本机安装痕迹）。</span>
    </div>
  ) : null;

  // 设计稿三步流水线：①扫描 ②绑定 ③拨测；真实数据注 note，不抄演示值。
  // 步骤态：完成=stageIndex≥k；进行中=running 且前一步已完成；其余=未到（pend 灰圈数字）。
  const boundCount = discovered.filter((d) => d.bound).length;
  const pipelineSteps = [
    {
      k: 1, title: '扫描',
      note: `hostScan + hostAgentDetect · 命中 ${discovered.length} Agent；MCP 客户端计数见「MCP 接入」页`,
    },
    { k: 2, title: '绑定', note: `auto_bind 审计 ×${boundCount} · 卡片 rev 递增 · expectedRev 并发校验` },
    { k: 3, title: '拨测', note: 'agent_test 真实写审计 · 成功率/延时来自 /audit' },
  ];

  const selectedAgent = agents.find((a) => a.name === selectedName) ?? agents[0] ?? null;
  const connectedCount = agents.filter((a) => a.state === 'connected').length;
  const degradedCount = agents.filter((a) => a.state === 'degraded').length;
  const totalTests = Object.values(stats).reduce((n, s) => n + s.tests, 0);
  const totalPassed = Object.values(stats).reduce((n, s) => n + s.passed, 0);
  const passRate = totalTests > 0 ? `${((totalPassed / totalTests) * 100).toFixed(1)}%` : '无样本';
  const stateText = (a: UiAgentCard): { text: string; cls: string } =>
    a.state === 'connected' ? { text: '已连通', cls: 'ok' }
      : a.state === 'degraded' ? { text: '已降级', cls: 'warn' }
        : { text: '待接入', cls: '' };
  const initials = (name: string): string =>
    name.replace(/[^A-Za-z\u4e00-\u9fa5]/g, '').slice(0, 2).toUpperCase() || 'AG';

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
              <b>{connectedCount}</b> 个已连通
              <span className="sep" />
              最近扫描 <b>{running ? '扫描中' : failure ? '失败' : stageIndex >= 3 ? '已完成' : '待扫描'}</b>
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
            <div className="d">全部来自本机真实扫描</div>
          </div>
          <div className="kpi">
            <div className="k">已连通</div>
            <div className="v">{connectedCount}<em>/ {agents.length}</em></div>
            <div className="d">按最近一次真实拨测</div>
          </div>
          <div className={`kpi${degradedCount ? ' warn' : ''}`}>
            <div className="k">需处理</div>
            <div className="v">{degradedCount}<em>个</em></div>
            <div className="d">{degradedCount ? agents.filter((a) => a.state === 'degraded').map((a) => a.name).join('、') : '没有降级或失败卡片'}</div>
          </div>
          <div className="kpi">
            <div className="k">今日拨测</div>
            <div className="v">{totalTests}<em>次</em></div>
            <div className="d">通过 {totalPassed} · 成功率 {passRate}</div>
          </div>
        </div>

        {failureNode}

        <div className="tabs" role="tablist">
          <button className={`tab${tab === 0 ? ' active' : ''}`} type="button" role="tab" aria-selected={tab === 0} data-testid="agent-tab-0" onClick={() => setTab(0)}>
            Agent <span className="num">{agents.length}</span>
          </button>
          <button className={`tab${tab === 1 ? ' active' : ''}`} type="button" role="tab" aria-selected={tab === 1} data-testid="agent-tab-1" onClick={() => setTab(1)}>
            扫描与发现 <span className="num">{discovered.length}</span>
          </button>
        </div>

        <div hidden={tab !== 0}>
          <div className="conn-layout">
            <div className="stack">
              <div className="mcp-toolbar">
                <div className="chips">
                  <span className="chip on">全部 <b>{agents.length}</b></span>
                  <span className="chip">已连通 <b>{connectedCount}</b></span>
                  <span className="chip">需处理 <b>{degradedCount}</b></span>
                </div>
                <div className="right">
                  <span className="badge">真实拨测</span>
                  <button className="btn sm" type="button" onClick={() => refreshStats()}>按状态排序</button>
                </div>
              </div>

              {agents.length === 0 ? (
                <div className="empty" data-testid="cards-empty">
                  <div className="ec">0</div>
                  <b>尚无接入卡片</b>
                  <span>完成一次本机扫描后，绑定的 Agent 会出现在这里。</span>
                  <button className="btn primary sm" type="button" onClick={() => setTab(1)}>去扫描本机</button>
                </div>
              ) : (
                <div className="agent-list" id="agent-list">
                  {agents.map((a) => {
                    const stt = stateText(a);
                    const st = statsForAgent(stats, a.name);
                    const conn = st && st.tests > 0 ? `${Math.round((st.passed / st.tests) * 100)}%` : '未取数';
                    const rtt = st?.avgRtt ?? st?.lastRtt;
                    const lat = rtt != null ? (rtt >= 1000 ? `${(rtt / 1000).toFixed(1)}s` : `${Math.round(rtt)}ms`) : '未取数';
                    const last = st?.lastTestAt ? new Date(st.lastTestAt).toLocaleTimeString('zh-CN', { hour12: false }) : '无样本';
                    return (
                      <button
                        key={a.name} type="button"
                        className={`agent-row${selectedAgent?.name === a.name ? ' sel' : ''}`}
                        data-agent-name={a.name} data-state={a.state}
                        onClick={() => setSelectedName(a.name)}
                      >
                        <div className="agent-logo">{initials(a.name)}</div>
                        <div style={{ minWidth: 0 }}>
                          <div className="agent-name"><b>{a.name}</b><span className={`badge ${stt.cls}`}>{stt.text}</span><span className="badge plain">优先 {a.badge.toUpperCase()}</span></div>
                          <div className="agent-sub"><span>最近拨测 {last}</span><span className="sep" /><span>{a.key.last ? '凭据已配置' : '凭据未记录'}</span><span className="sep" /><span>尝试 {st?.tests ?? 0} 次</span></div>
                          <div className="agent-metrics"><span>成功率<b>{conn}</b></span><span>平均延时<b>{lat}</b></span><span>密钥<b>{a.key.mask || '未记录'}</b></span></div>
                        </div>
                        <div className="agent-state"><span className={`badge ${stt.cls}`}>{stt.cls === 'ok' ? '正常' : stt.cls === 'warn' ? '待处理' : '待接入'}</span><span className="t">{last}</span></div>
                      </button>
                    );
                  })}
                </div>
              )}

              <section className="card">
                <div className="card-hd"><h2>默认策略</h2><span className="right mini">自动绑定沿用，可逐卡修改</span></div>
                <div className="card-bd">
                  <div className="agent-rule-strip">
                    <div className="r"><b>项目隔离</b>按项目共享，不跨项目串记忆</div>
                    <div className="r"><b>偏好共享</b>个人偏好在 Agent 间保持一致</div>
                    <div className="r"><b>双通道</b>推送主，拉取补偿</div>
                    <div className="r"><b>写入边界</b>默认只读召回，写入需确认</div>
                  </div>
                </div>
              </section>

              <section className="card" data-testid="mcp-moved-entry">
                <div className="card-hd">
                  <h2>MCP 客户端</h2><span className="badge info">独立页</span>
                  <span className="right"><button className="btn sm" type="button" data-testid="mcp-moved-open" onClick={() => {
                    if (window.parent && window.parent !== window) requestShellView('mcp-clients');
                    else window.location.href = 'mcp.html';
                  }}>打开 MCP 接入 →</button></span>
                </div>
                <div className="card-bd"><div className="note">客户端清单、配置写入与实测连通，统一在「MCP 接入」维护，本页不再重复。</div></div>
              </section>
            </div>

            <aside className="rail">
              <section className="card agent-detail">
                <div className="card-hd">
                  <h2>接入配置</h2>
                  <span className={`badge ${selectedAgent ? stateText(selectedAgent).cls : ''}`}>{selectedAgent ? stateText(selectedAgent).text : '未接入'}</span>
                  <span className="right mini">第 {selectedAgent?.rev ?? 0} 版</span>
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
                        stats={statsForAgent(stats, a.name)}
                        tenantOverride={tenantLabel}
                        onToolChange={(t, c) => onToolChange(i, t, c)}
                        onIsoChange={(k, c) => onIsoChange(i, k, c)}
                        onChanChange={(ch, c) => onChanChange(i, ch, c)}
                        onAct={(act) => onAct(i, act)}
                        onRidClick={onRidClick}
                        onRevoke={discovered.findIndex((d) => d.name === a.name) >= 0 ? () => onUnbind(discovered.findIndex((d) => d.name === a.name)) : undefined}
                      />
                    ))}
                  </div>
                  {!selectedAgent && <div className="empty sm"><div className="ec">0</div><b>还没有可展示的接入卡片</b><span>先完成本机扫描与绑定。</span></div>}
                </div>
              </section>

              <section className="card" data-testid="agent-log-collection-privacy">
                <div className="card-hd"><h2>本机会话采集说明</h2></div>
                <div className="card-bd">
                  <dl className="kv">
                    <dt>读取范围</dt>
                    <dd>只读已识别 Agent 的会话/记忆目录（如 ~/.claude/projects、~/.workbuddy/projects）和「导出和同步目录」；不读浏览器历史、Cookie 或其它文件。</dd>
                    <dt>频率</dt>
                    <dd>每 5 分钟增量扫描一次，单轮最多 50 条；只读游标之后的新内容，重复内容去重。</dd>
                    <dt>如何关闭</dt>
                    <dd>本版没有单独的采集总开关；退出本应用即停止采集。要停止某个来源：停用该 Agent 并移走/清空其会话目录后，该来源会自动跳过；网页版对话停用插件并清空导出目录即可停止新增。已入库内容可在「记忆管理」删除。</dd>
                  </dl>
                  <div className="note">采集器只写本机记忆库；若启用了团队同步，入库内容会按同步配置发往团队库。</div>
                </div>
              </section>

              <section className="card">
                <div className="card-hd"><h2>拨测口径</h2></div>
                <div className="card-bd">
                  <dl className="kv">
                    <dt>成功率</dt><dd>真实拨测通过数 ÷ 总次数</dd>
                    <dt>平均延时</dt><dd>最近样本均值，无样本显示未取数</dd>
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
                <span className="right mini" data-testid="pipeline-hint">trigger={lastTrigger} · sid 记账去重 · {running ? '本轮进行中' : stageIndex >= 3 ? '本轮已完成' : '待触发'}</span>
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
                  <button className="btn sm" type="button" disabled={installedBusy || running} onClick={onManualDetect}>手动检测</button>
                </div>
                <div className="signal-row" style={{ marginTop: 9 }}>
                  <span>发现信号</span>
                  <span className="switch-row"><span className="switch on" role="switch" aria-label="MCP 注册表" />MCP 注册表</span>
                  <span className="switch-row"><span className="switch on" role="switch" aria-label="本机进程" />本机进程</span>
                  <span className="switch-row"><span className="switch on" role="switch" aria-label="推送心跳" />推送心跳</span>
                  <span className="switch-row"><span className="switch" role="switch" aria-label="手动兜底" />手动兜底</span>
                </div>
              </div>
            </section>

            <OneClickOnboard
              form={form}
              discovered={discovered}
              running={running}
              stageIndex={stageIndex}
              scanState={scanState}
              onDiscover={onDiscover}
              onUnbind={onUnbind}
              onSignalChange={() => { /* 信号源仅影响发现范围，原型默认全开即全部展示 */ }}
              autoOnboarded={autoOnboarded}
              onRebindAll={onRebindAll}
              installedAgents={installed}
              installedProbes={installedProbes}
              installedSource={installedSource}
              installedReason={failure || undefined}
              installedBusy={installedBusy}
              onManualDetect={onManualDetect}
              onAddCardForInstalled={onAddCardForInstalled}
            />

            {mcpText && (
              <p className="note" data-testid="mcp-wire-summary">
                MCP 接入（自动写入已连通 Agent）：{mcpText} · 端点 {mcpSummary?.endpoint}；各客户端的真实接入状态见「MCP 接入」页。
              </p>
            )}
          </div>
        </div>
      </div>

      <div className={toastMsg ? 'toast show' : 'toast'} id="toast">{toastMsg}</div>
    </div>
  );
}
