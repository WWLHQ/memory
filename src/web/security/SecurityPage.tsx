// 账号与安全页（REQ-006 / P12）T4 编排
// 批次47：成员/密钥读真实后端（/api/accounts、/api/keys）；安全操作真写内核审计账本 + mirror 上抛。
// 结构照定稿：检查摘要 / 危险操作卡（11 张真实卡）/ 账号与密钥 / L0 审计 四个页签。
// 徽标按真实状态显示：TLS 取当前协议、脱敏用内核 sanitizeL1 运行时探针、审计链取服务端 integrity。
import { useState, useEffect, useCallback, useRef } from 'react';
import { DEFAULT_POLICY } from './defaults.ts';
import { useSecurityMirror } from './useSecurityMirror.ts';
import { coreL0Status, coreLoadL0Audit, coreSecurityAudit, coreL0LockWrite, type L0AuditRow } from './coreSecurity.ts';
import { newRequestId } from '../kernel.ts';
import { sanitizeL1 } from '../../core/memagent/layerRules.ts';
import type { L0VaultStatus } from '../../core/memagent/types.ts';
import { PwdPolicyCard } from './PwdPolicyCard.tsx';
import { KeyTable, MemberTable, RoleMatrixCard } from './SecurityCards.tsx';
import { AdminAccountCard } from './AccountAdminCard.tsx';
import { L0AdminCard } from './L0AdminCard.tsx';
import { MyWriteWrapCard } from './MyWriteWrapCard.tsx';
import { LegacyLedgerCard } from './LegacyLedgerCard.tsx';
import { LedgerResetCard } from './LedgerResetCard.tsx';
import { RulesRejudgeCard } from './RulesRejudgeCard.tsx';
import { FieldBackfillCard } from './FieldBackfillCard.tsx';
import { L0SplitCard } from './L0SplitCard.tsx';
import { L0MigrateCard } from './L0MigrateCard.tsx';
import { RebuildFromL0Card } from './RebuildFromL0Card.tsx';
import { L0RecoveryCard } from './L0RecoveryCard.tsx';
import { L0FilteredCard } from './L0FilteredCard.tsx';
import { L0OwnerBackfillCard } from './L0OwnerBackfillCard.tsx';
import { TenantIdentityCard } from './TenantIdentityCard.tsx';
import { OwnerBindingsCard } from './OwnerBindingsCard.tsx';
import { useSessionContext, currentSessionId } from '../shared/session.ts';
import { hostCall } from '../../desktop/hostBridge.ts';
import { l0ActionLabel, l0CheckTone } from './l0Check.ts';
import { logoutCurrentSession } from '../shell/ShellLoginDialog.tsx';
import { requestShellView } from '../shared/shellNavigate.ts';
import { useToast } from './useToast.tsx';
import {
  fetchAccounts, fetchApiKeys, mintApiKey, revokeApiKey, fetchPwdPolicy, savePwdPolicy,
  fetchMirrorIntegrity, resealMirrorAudit, type AccountView, type ApiKeyRecord, type MirrorIntegrityView,
} from './accountsClient.ts';
import type { ApiKey, PwdPolicy } from './types.ts';
import { useHostTheme } from '../shared/hostTheme.ts';
import '../shared/afPage.css';
import '../shared/cxPage.css';
import './securityWorkspace.css';

/** 错误原文保留在 title，正文只说人话；不把 E_* 枚举直接摆在界面 */
const humanError = (raw?: string | null): string => {
  const text = String(raw ?? '').trim();
  if (!text) return '';
  if (text.includes('L0 授权端口未注入') || text.includes('E_NOT_IMPLEMENTED')) return 'L0 授权端口未接入（桌面版可用）';
  if (text.includes('宿主能力不可用') || text.includes('非桌面壳环境')) return '非桌面运行环境，本机服务不可用';
  if (/^unknown$/i.test(text)) return '原因未知';
  return text.replace(/\[E_[A-Z0-9_]+\]\s*/g, '').trim() || '读取失败';
};

/** 服务端密钥记录 → 表格视图（masked 只含 label/尾号，绝不含明文） */
function toKeyView(k: ApiKeyRecord): ApiKey {
  const tail = k.key_id.slice(-6);
  // 服务端是毫秒时间戳；表格按 ISO 日期展示（此前误当字符串会直接 TypeError）
  const created = new Date(k.created_at).toISOString();
  return {
    id: k.key_id,
    masked: k.label ? `${k.label} · …${tail}` : `…${tail}`,
    created_at: created,
    last_rotated: created,
    revoked: k.revoked_at !== undefined,
  };
}

function errText(e: unknown): string {
  const o = e as { code?: string; message?: string };
  return `${o?.code ? `[${o.code}] ` : ''}${o?.message ?? String(e)}`;
}

function fmtTime(ts: number): string {
  return new Date(ts).toLocaleString('zh-CN', { hour12: false });
}

const L0_ACTION_TEXT: Record<string, string> = {
  l0_view: '查看 L0',
  l0_write: '写入 L0',
  l0_auth_fail: 'L0 鉴权失败',
  l0_admin: 'L0 管理操作',
  security_change: '安全变更',
};

/** 维护页签登记的真实任务数（与页面卡片一一对应；不再用 issues 现算） */
const MAINT_TASK_COUNT = 11;

type CheckTone = 'ok' | 'warn' | 'err' | 'info' | 'hint';

interface Remedy {
  why: string;
  need: string;
  after: string;
  action?: 'l0' | 'role' | 'reseal' | 'admin-login';
}

/** 每条「需处理」的真实原因 / 所需身份或密钥 / 处理后的状态（与 checks 的 testid 一一对应） */
const REMEDY: Record<string, Remedy> = {
  'chk-session': {
    why: '无有效会话（401/403）。',
    need: '重新登录。',
    after: '转为通过。',
  },
  'chk-role': {
    why: '成员账号，危险操作被锁。',
    need: '用管理员账号登录；成员不能自提权。',
    after: '管理员登录后通过。',
    action: 'admin-login',
  },
  'chk-policy': {
    why: '策略读不到，显示默认值。',
    need: '登录 + 后端可达；修改需管理员。',
    after: '读取后转为通过。',
  },
  'chk-l0': {
    why: '密钥环状态读取失败。',
    need: '管理员会话；确认桌面端主进程可达后重新读取。',
    after: '读取成功后恢复。',
  },
  'chk-l0audit': {
    why: '安全审计不可读或为空。',
    need: '桌面端运行；先产生一次安全操作。',
    after: '读到条目后通过。',
  },
  'chk-chain': {
    why: '存在未签名旧段或断链。',
    need: '管理员会话 + home-mirror.key；断链不可封存。',
    after: '补签后 sealed 增加；断链报 E_MIRROR_CHAIN_BROKEN。',
    action: 'reseal',
  },
  'chk-ipc': {
    why: '敏感 IPC 均要求会话。',
    need: '无需处理。',
    after: '只读说明。',
  },
  'chk-up': {
    why: '上行/裁决依赖会话。',
    need: '登录；人工裁决需管理员。',
    after: '只读说明。',
  },
};

export function SecurityPage() {
  useHostTheme();
  const [tab, setTab] = useState(0);
  // 2026-12-07：管理台入口已并入本页，「管理台」不再是独立导航项；?tab=overview 仍兼容旧链接。
  useEffect(() => {
    const t = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('tab') : null;
    if (t === 'overview') setTab(0);
  }, []);
  const [policy, setPolicy] = useState<PwdPolicy>(DEFAULT_POLICY);
  const [policyErr, setPolicyErr] = useState<string>('');
  const [recovery, setRecovery] = useState<{ has_recovery?: boolean; fingerprint?: string; created_at?: number } | null>(null);
  const [recoveryErr, setRecoveryErr] = useState<string>('');
  const [lastCheckedAt, setLastCheckedAt] = useState<number>(0);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [accounts, setAccounts] = useState<AccountView[]>([]);
  const [rawKeys, setRawKeys] = useState<ApiKeyRecord[]>([]);
  const [keysErr, setKeysErr] = useState<string>('');
  const [accErr, setAccErr] = useState<string>('');
  const [busy, setBusy] = useState(false);
  const { node: toast, show } = useToast();
  const mirror = useSecurityMirror();
  // 批次7：敏感安全操作（策略/成员/密钥）仅管理员；后端与管理 IPC 同样强制
  const { sid, context, role, loading } = useSessionContext();
  // L0 密钥环 / L0 审计 / mirror 审计链：真实接口，失败如实显示错误码
  const [l0, setL0] = useState<L0VaultStatus | null>(null);
  const [l0Err, setL0Err] = useState<string>('');
  const [l0Audit, setL0Audit] = useState<L0AuditRow[] | null>(null);
  const [l0AuditErr, setL0AuditErr] = useState<string>('');
  const [chain, setChain] = useState<MirrorIntegrityView | null>(null);
  // 批次63：「N 项需处理」chip 可点开，逐条给原因/所需身份/处理后状态与可执行动作
  const [issuesOpen, setIssuesOpen] = useState(false);
  const [issueMsg, setIssueMsg] = useState('');
  const [issueErr, setIssueErr] = useState('');
  const [resealing, setResealing] = useState(false);
  const [locking, setLocking] = useState(false);

  const audit = async (msg: string, detail: Record<string, unknown> = {}) => {
    const requestId = newRequestId('req');
    try {
      await coreSecurityAudit('security_change', requestId, { msg, ...detail }); // 内核账本真写
      mirror.audit('security_change', requestId); // G6 上抛
      show(`${msg}（${requestId}）`);
    } catch {
      show(`${msg}（内核暂不可达，未记审计）`);
    }
    return requestId;
  };

  const refresh = useCallback(async () => {
    if (role !== 'admin') {
      setAccounts([]);
      setRawKeys([]);
      setAccErr('需管理员权限');
      setKeysErr('需管理员权限');
      return;
    }
    const [acc, keys] = await Promise.all([fetchAccounts(), fetchApiKeys()]);
    if (acc.ok) {
      setAccounts(acc.items);
      setAccErr('');
    } else {
      setAccounts([]);
      setAccErr(acc.error);
    }
    if (keys.ok) {
      setRawKeys(keys.items);
      setKeysErr('');
    } else {
      setRawKeys([]);
      setKeysErr(keys.error);
    }
  }, [role]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // 批次48 A10：策略从后端读取（未登录不请求，避免匿名探测）；读取失败如实标注并显示默认值
  useEffect(() => {
    if (!role) return;
    let alive = true;
    void (async () => {
      const r = await fetchPwdPolicy();
      if (!alive) return;
      if (!r.ok) { setPolicyErr(`策略读取失败（当前显示默认值）：${r.error}`); return; }
      setPolicy(r.policy);
      setPolicyErr('');
    })();
    return () => { alive = false; };
  }, [role]);

  // 检查摘要的真实数据：L0 密钥环 / L0 审计 / mirror 审计链（互不依赖，各自失败各自报错）
  const refreshChain = useCallback(async () => {
    const v = await fetchMirrorIntegrity();
    setChain(v);
  }, []);

  const refreshChecks = useCallback(async () => {
    try {
      const st = await coreL0Status();
      setL0(st); setL0Err('');
    } catch (e) {
      setL0(null); setL0Err(errText(e));
    }
    try {
      const rows = await coreLoadL0Audit();
      setL0Audit(rows); setL0AuditErr('');
    } catch (e) {
      setL0Audit([]); setL0AuditErr(errText(e));
    }
    await refreshChain();
    try {
      const r = await hostCall<{ has_recovery?: boolean; fingerprint?: string; created_at?: number }>(
        'l0:recoveryStatus', [currentSessionId()],
      );
      setRecovery(r); setRecoveryErr('');
    } catch (e) {
      setRecovery(null); setRecoveryErr(errText(e));
    }
    setLastCheckedAt(Date.now());
  }, [refreshChain]);

  useEffect(() => { void refreshChecks(); }, [refreshChecks]);

  // 卸载时清掉尚未落盘的保存定时器
  useEffect(() => () => { if (saveTimer.current) clearTimeout(saveTimer.current); }, []);

  const onRevokeKey = async (id: string) => {
    if (role !== 'admin') { show('需管理员权限：密钥管理仅管理员可操作'); return; }
    if (!confirm(`确认吊销 ${id}？吊销后立即失效。`)) return;
    setBusy(true);
    const r = await revokeApiKey(id);
    setBusy(false);
    if (!r.ok) { show(`吊销失败：${r.error}`); return; }
    await audit(`密钥 ${id} 已吊销`, { target: 'key', key_id: id });
    await refresh();
  };

  const onRotateKey = async (id: string) => {
    if (role !== 'admin') { show('需管理员权限：密钥管理仅管理员可操作'); return; }
    const row = rawKeys.find((k) => k.key_id === id);
    if (!row) { show('密钥记录已变化，请刷新后重试'); return; }
    setBusy(true);
    // 轮换 = 新建同属主/同范围密钥 → 吊销旧钥（真实两次后端调用，任一步失败都如实报告）
    const minted = await mintApiKey({
      owner_member_id: row.owner_member_id,
      scope_project_ids: row.scope_project_ids,
      ...(row.label ? { label: row.label } : {}),
    });
    if (!minted.ok) {
      setBusy(false);
      show(`轮换失败（未创建新钥）：${minted.error}`);
      return;
    }
    const revoked = await revokeApiKey(id);
    setBusy(false);
    await audit(
      revoked.ok
        ? `密钥 ${id} 已轮换（新钥 ${minted.record.key_id}，旧钥已吊销）`
        : `密钥 ${id} 已新建 ${minted.record.key_id}，但旧钥吊销失败：${revoked.error}`,
      { target: 'key', old_key_id: id, new_key_id: minted.record.key_id, revoked: revoked.ok },
    );
    // 明文只在本次响应出现一次：明确提示，不写入任何本地存储
    show(`新密钥（仅显示一次）：${minted.key}`);
    await refresh();
  };

  // TLS：取当前页面真实协议，不写死「开」
  const tlsOn = typeof location !== 'undefined' && location.protocol === 'https:';
  const proto = typeof location !== 'undefined' ? location.protocol : 'unknown';
  // 脱敏：用内核 sanitizeL1 对样例做运行时探针（掩码生效 = 已启用），不是硬编码
  const probeRaw = 'api_key=abcdef123456';
  const desensOn = sanitizeL1(probeRaw) !== probeRaw;
  const desensOut = sanitizeL1(probeRaw);

  // 成员会话下 `l0:status` 是管理员专属（主进程 requireAdmin），读不到完整密钥环是权限设计，不是故障；
  // 成员自己的写锁状态由「我的写解锁」卡负责。这里不再把「普通成员」和「L0 密钥环不可读」计成 2 项需处理。
  // 若某些环境下成员真读到了 L0 状态（l0 非空），仍按真实状态展示。
  const memberL0Limited = role === 'member' && !l0;

  const checks: Array<{ k: string; v: string; tone: CheckTone; testid: string }> = [
    {
      k: '登录会话',
      testid: 'chk-session',
      tone: sid ? (loading ? 'info' : context ? 'ok' : 'err') : 'err',
      v: sid
        ? (loading ? '校验中（/api/me）' : context ? `有效：${context.user_id} · ${context.role ?? 'member'}` : '会话无效：/api/me 无返回')
        : '未登录',
    },
    {
      k: '管理员角色',
      testid: 'chk-role',
      // 成员是有效角色，只是维护操作只读；不计为「需处理」，未登录才需处理。
      tone: role === 'admin' ? 'ok' : role === 'member' ? 'info' : 'warn',
      v: role === 'admin' ? '管理员（维护操作可用）' : role === 'member' ? '普通成员（维护操作只读；需要维护时切换管理员）' : '未登录（维护操作不可用）',
    },
    {
      k: '密码策略',
      testid: 'chk-policy',
      tone: policyErr ? 'err' : role ? 'ok' : 'warn',
      v: policyErr ? `读取失败：${policyErr}` : role ? `已生效（后端 home-policy.json · min_len ${policy.min_len}）` : '未登录，未读取',
    },
    {
      k: 'L0 密钥环',
      testid: 'chk-l0',
      tone: l0CheckTone(l0, l0Err, memberL0Limited),
      v: memberL0Limited
        ? '成员只读：完整密钥环仅管理员可读；写锁状态看「我的写解锁」卡'
        : l0Err
          ? `读取失败：${humanError(l0Err)}`
          : l0
            ? `管理密码包装 ${l0.has_admin_wrap ? '已设置' : '未设置'} · 写密钥 ${l0.write_unlocked ? '已解锁' : '锁定'} · 活跃授权 ${l0.active_grants}`
            : '读取中…',
    },
    {
      k: 'L0 读写审计',
      testid: 'chk-l0audit',
      tone: l0AuditErr ? 'err' : 'ok',
      v: l0AuditErr ? `读取失败：${l0AuditErr}` : l0Audit ? (l0Audit.length > 0 ? `账本最近 ${l0Audit.length} 条（上限 30）` : '账本为空（尚无安全操作）') : '读取中…',
    },
    {
      k: '审计链完整性',
      testid: 'chk-chain',
      tone: chain ? (chain.ok ? (chain.legacy_unsealed > 0 ? 'warn' : 'ok') : 'err') : 'info',
      v: chain
        ? (chain.ok
          ? `HMAC-SHA256 链完整 · sealed ${chain.sealed}${chain.legacy_unsealed > 0 ? ` · 未签名旧段 ${chain.legacy_unsealed}` : ''}`
          : `不可校验：${chain.error ?? chain.reason ?? 'unknown'}`)
        : '读取中…',
    },
    {
      k: 'IPC 会话校验',
      testid: 'chk-ipc',
      tone: 'info',
      v: '同步/裁决/账号/危险操作 IPC 均要求会话（无会话返回 401/403），权限由主进程/后端强制',
    },
    {
      k: '上行鉴权',
      testid: 'chk-up',
      tone: 'info',
      v: '中枢上下行需登录会话；人工裁决需管理员（见同步页真实通道状态）',
    },
  ];
  // 只把 warn/err 计为「需处理」；清单与计数用同一数组，保证一一对应
  const issues = checks.filter((c) => c.tone === 'warn' || c.tone === 'err');
  const issueCount = issues.length;
  // 解锁写密钥属于提示，不计入「需处理」；单独计数用于顶部与 KPI 口径。
  const hintCount = checks.filter((c) => c.tone === 'hint').length;

  const jumpToTab = (index: number, testid: string) => {
    setTab(index);
    setTimeout(() => {
      const el = document.querySelector(`[data-testid="${testid}"]`);
      el?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    }, 60);
  };

  // 成员会话下管理员/L0 两项无法在本账号内处理：退出现有会话 → 弹登录框换管理员账号。
  // 这是唯一真正可执行的路径；旧版按钮跳到对成员禁用的卡片，是"看得见点不动"的死路。
  const switchToAdmin = async () => {
    setIssueMsg('');
    setIssueErr('');
    try {
      await logoutCurrentSession();
      requestShellView('login');
      setIssueMsg('已退出当前账号。请在弹出的登录框里用管理员账号登录；登录成功后这些项会自动消失。');
    } catch {
      setIssueErr('退出当前账号失败，请手动点击应用顶部的账号入口切换为管理员账号后重试。');
    }
  };

  const doReseal = async () => {
    setIssueMsg('');
    setIssueErr('');
    if (role !== 'admin') {
      setIssueErr('[E_ADMIN_REQUIRED] 封存旧审计段需要管理员会话（后端同样强制）');
      return;
    }
    setResealing(true);
    const r = await resealMirrorAudit();
    setResealing(false);
    if (!r.ok) {
      setIssueErr(`[${r.code ?? 'E_UNKNOWN'}] ${r.error ?? r.reason ?? '封存失败'}${typeof r.broken_at_seq === 'number' ? ` · 断链 seq ${r.broken_at_seq}` : ''}`);
      await refreshChain(); // 失败也刷新：不把旧读数当成功
      return;
    }
    await refreshChain(); // 成功：sealed/未签名/计数实时更新
    setIssueMsg(r.resealed && r.resealed > 0
      ? `已封存 ${r.resealed} 条旧无签名条目；备份 ${r.backup_path ?? '已生成'}；审计已记 mirror_reseal。`
      : '没有需要封存的旧段（状态未变）。');
  };

  // 写密钥锁：直接从安全检查行执行，不再把管理员导向「重新登录」这种无效路径。
  const doLockWrite = async () => {
    setIssueMsg('');
    setIssueErr('');
    if (role !== 'admin') {
      setIssueErr('[E_ADMIN_REQUIRED] 锁定写密钥需要管理员会话（主进程同样强制）');
      return;
    }
    setLocking(true);
    try {
      await coreL0LockWrite();
      await refreshChecks();
      setIssueMsg('写密钥已锁定：新的 L0 写入将返回 E_L0_LOCKED；需要写入时再解锁。');
    } catch (e) {
      setIssueErr(`[E_L0_LOCK_FAILED] ${errText(e)}`);
    } finally {
      setLocking(false);
    }
  };

return (
    <div className="p0-page af-page" data-testid="security-page">
      <div className="cx-page">
        <header className="cx-head">
          <div className="cx-head-main">
            <div className="cx-title"><h1>账号与安全</h1></div>
            <div className="cx-sub">密钥环 · 审计链 · 检查于 {lastCheckedAt ? new Date(lastCheckedAt).toLocaleTimeString('zh-CN', { hour12: false }) : '未检查'}</div>
          </div>
          <div className="cx-actions">
            <button type="button" className="cx-btn" data-testid="security-refresh-all" onClick={() => void refreshChecks()}>重新检查</button>
            <button
              type="button"
              className={`cx-badge ${issueCount > 0 ? 'warn' : hintCount > 0 ? 'hint' : 'ok'}`}
              data-testid="security-issue-chip"
              aria-expanded={issuesOpen}
              aria-controls="sec-issue-list"
              title={issueCount > 0 ? `展开这 ${issueCount} 项分别是什么、怎么处理` : hintCount > 0 ? `${hintCount} 条提示：不是故障，按需处理` : '当前没有需处理项'}
              style={{ cursor: issueCount > 0 ? 'pointer' : 'default', height: 29, padding: '0 10px' }}
              disabled={issueCount === 0}
              onClick={() => setIssuesOpen((v) => !v)}
            >
              <span className="led" />
              {issueCount > 0 ? `${issueCount} 项需处理` : hintCount > 0 ? `${hintCount} 条提示` : '全部检查通过'}
              {issueCount > 0 && <span className="cx-caret" aria-hidden />}
            </button>
          </div>
        </header>

        {/* 顶部真实读数：会话 / 角色 / L0 / 审计链；失败直接写错误，不换成「通过」 */}
        <div className="cx-kpis" data-testid="security-readout">
          <div className="cx-kpi">
            <div className="k">账号与角色</div>
            <div className="v sm">{role ?? '未登录'}</div>
            <div className="d">{role === 'admin' ? (accErr ? '管理员 · 账号读取失败' : `管理员 · 账号 ${accounts.length} 条`) : role === 'member' ? '普通成员 · 危险操作只读' : '无会话 · 敏感接口 401/403'}</div>
          </div>
          <div className="cx-kpi">
            <div className="k">登录会话</div>
            <div className="v sm">{loading ? '校验中' : context ? context.user_id : sid ? '会话无效' : '未登录'}</div>
            <div className={context ? 'd ok' : 'd err'}>{context ? `角色 ${context.role ?? 'member'}` : '没有有效登录会话'}</div>
          </div>
          <div className="cx-kpi">
            <div className="k">L0 密钥环</div>
            <div className={`v sm${l0Err && !memberL0Limited ? ' err' : ''}`}>{memberL0Limited ? '成员只读' : l0Err ? '不可用' : l0 ? (l0.write_unlocked ? '已解锁' : '已锁定') : '读取中'}</div>
            <div className={l0Err && !memberL0Limited ? 'd err' : 'd'} title={l0Err || undefined}>{memberL0Limited ? '完整密钥环仅管理员可读；写锁见「我的写解锁」' : l0Err ? humanError(l0Err) : l0 ? `包装${l0.has_admin_wrap ? '已设置' : '未设置'} · 活跃授权 ${l0.active_grants}` : '读取内核密钥环状态中'}</div>
          </div>
          <div className="cx-kpi">
            <div className="k">待处理</div>
            <div className={`v sm${issueCount > 0 ? ' warn' : ''}`}>{issueCount > 0 ? `${issueCount} 项` : '0 项'}</div>
            <div className={issueCount > 0 ? 'd warn' : hintCount > 0 ? 'd' : 'd ok'}>{issueCount > 0 ? issues.map((c) => c.k).join(' · ') : hintCount > 0 ? `${hintCount} 条提示（非故障）` : '全部检查通过'}</div>
          </div>
        </div>

        {issuesOpen && issueCount > 0 && (
          <section className="cx-panel" id="sec-issue-list" data-testid="sec-issue-list">
            <div className="cx-ph"><h3>需处理 {issueCount} 项</h3><span className="hint">与「安全检查」逐条对应 · 只做真实操作</span></div>
            <div className="cx-pb cx-stack">
              {issues.map((c) => {
                const r = REMEDY[c.testid];
                return (
                  <div key={c.testid} data-testid={`sec-issue-${c.testid}`} className="sec-issue">
                    <div className="sec-issue-hd">
                      <b>{c.k}</b>
                      <span className={`cx-badge ${c.tone === 'err' ? 'err' : 'warn'}`}>{c.tone === 'err' ? '失败' : '需处理'}</span>
                      <span className="cx-note small">{c.v}</span>
                    </div>
                    <div className="cx-toolbar" style={{ marginTop: 6 }}>
                      {r?.action === 'reseal' && (
                        <>
                          <button
                            type="button" className="cx-btn primary" data-testid="sec-fix-chain"
                            disabled={resealing || !chain?.ok || (chain?.legacy_unsealed ?? 0) === 0}
                            onClick={() => void doReseal()}
                          >
                            {resealing ? '封存中…' : `封存未签名旧段${chain ? `（${chain.legacy_unsealed} 条）` : ''}`}
                          </button>
                          <span className="cx-note small">
                            {chain && !chain.ok ? '链校验失败：禁止封存' : role !== 'admin' ? '需管理员会话' : '只补签名'}
                          </span>
                        </>
                      )}
                      {r?.action === 'admin-login' && (
                        <>
                          <button type="button" className="cx-btn primary" data-testid="sec-fix-admin-login" onClick={() => void switchToAdmin()}>退出，用管理员账号重新登录</button>
                          <span className="cx-note small">当前账号不能自提权，换管理员登录。</span>
                        </>
                      )}
                      {!r?.action && <span className="cx-note small">无可用一键接口，需人工处理。</span>}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {issueMsg && (
          <div className="cx-note ok" data-testid="sec-issue-msg" style={{ margin: '8px 0' }}>{issueMsg}</div>
        )}
        {issueErr && (
          <div className="cx-note err" data-testid="sec-issue-err" style={{ margin: '8px 0' }}>{issueErr}</div>
        )}

        <nav className="cx-tabs" role="tablist" aria-label="账号与安全分组">
          {['安全概览', '账号与访问', '密钥与凭证', '数据维护', '审计'].map((label, i) => (
            <button
              key={label} type="button" role="tab" aria-selected={tab === i}
              className={`cx-tab${tab === i ? ' active' : ''}`}
              data-testid={`sec-tab-${i}`} data-tab={i}
              onClick={() => setTab(i)}
            >
              {label}
              {i === 1 && role === 'admin' ? <span className="n">{accErr ? '!' : accounts.length}</span> : null}
              {i === 2 && role === 'admin' ? <span className="n">{keysErr ? '!' : rawKeys.length}</span> : null}
              {i === 4 && l0Audit ? <span className="n">{l0Audit.length}</span> : null}
            </button>
          ))}
        </nav>

        {/* ── 0. 安全概览 ── */}
        <div hidden={tab !== 0} data-testid="security-summary" className="cx-body">
          <div className="sec-overview-grid">
            <section className="cx-panel">
              <div className="cx-ph"><h3>安全检查</h3><span className="hint">8 项 · 逐条如实</span></div>
              <div className="cx-pb flush">
                <div data-testid="security-checks">
                  <table className="p0-table sec-checks">
                    <thead><tr><th style={{ width: 130 }}>检查项</th><th style={{ width: 76 }}>状态</th><th>说明</th><th style={{ width: 92 }}>操作</th></tr></thead>
                    <tbody>
                      {checks.map((c) => (
                        <tr key={c.k} data-testid={c.testid}>
                          <td>{c.k}</td>
                          <td><span className={`cx-badge ${c.tone === 'ok' ? 'ok' : c.tone === 'warn' ? 'warn' : c.tone === 'err' ? 'err' : c.tone === 'hint' ? 'hint' : ''}`}>{c.tone === 'ok' ? '通过' : c.tone === 'warn' ? '需处理' : c.tone === 'err' ? '失败' : c.tone === 'hint' ? '提示' : '只读'}</span></td>
                          <td className="sec-check-desc">{c.v}</td>
                          <td>
                            {c.testid === 'chk-l0' && (
                              l0?.write_unlocked ? (
                                <button
                                  type="button" className="link" data-testid="sec-lock-write"
                                  disabled={locking || role !== 'admin'}
                                  onClick={() => void doLockWrite()}
                                >{locking ? '锁定中…' : '锁定写密钥'}</button>
                              ) : (
                                <button
                                  type="button" className="link" data-testid="sec-l0-action"
                                  onClick={() => jumpToTab(2, 'l0-admin-card')}
                                >{l0ActionLabel(l0, memberL0Limited)}</button>
                              )
                            )}
                            {c.testid === 'chk-chain' && (chain?.legacy_unsealed ?? 0) > 0 && (
                              <button
                                type="button" className="link"
                                disabled={resealing || !chain?.ok || (chain?.legacy_unsealed ?? 0) === 0 || role !== 'admin'}
                                onClick={() => void doReseal()}
                              >{resealing ? '封存中…' : '封存'}</button>
                            )}
                            {c.testid === 'chk-role' && role !== 'admin' && (
                              <button type="button" className="link" onClick={() => void switchToAdmin()}>换管理员</button>
                            )}
                            {!(c.testid === 'chk-role' && role !== 'admin') && !['chk-l0', 'chk-chain'].includes(c.testid) && <span className="cx-note small">—</span>}
                            {c.testid === 'chk-chain' && (chain?.legacy_unsealed ?? 0) === 0 && <span className="cx-note small">无旧段</span>}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </section>

            <div className="cx-stack">
              <section className="cx-panel" data-testid="encrypt-card">
                <div className="cx-ph"><h3>加密基线</h3><span className="hint">运行时探针</span></div>
                <div className="cx-pb">
                  <div className="sec-baseline">
                    <div><span>传输</span><b>{tlsOn ? 'https' : proto}</b><em>{tlsOn ? '已启用' : '未启用 TLS'}</em></div>
                    <div><span>L1 脱敏</span><b>{desensOn ? 'api_key=***' : '未生效'}</b><em>{desensOn ? '已启用' : '探针原文未变化'}</em></div>
                    <div><span>L0 加密</span><b>AES-256-GCM</b><em>内核常量</em></div>
                    <div><span>审计签名</span><b>{chain?.algorithm ?? '未读取'}</b><em>{chain ? (chain.ok ? '链完整' : '不可校验') : '未读取'}</em></div>
                  </div>
                  <p className="cx-note small" data-testid="tls-desens">
                    <b className={tlsOn ? 'cx-note ok' : 'cx-note warn'}>{tlsOn ? 'TLS 已启用' : 'TLS 未启用'}</b>
                    {' · '}{desensOn ? `探针实测：${desensOut.slice(0, 24)}…` : '运行时探针原文未变化，L1 脱敏未生效'}；L0 以密钥环实况为准。
                  </p>
                  <div className="cx-toolbar" style={{ marginTop: 8 }}>
                    <button type="button" className="cx-btn" data-testid="security-refresh-checks" onClick={() => void refreshChecks()}>重新读取</button>
                  </div>
                </div>
              </section>

              <section className="cx-panel">
                <div className="cx-ph"><h3>快捷入口</h3><span className="hint">按需跳转</span></div>
                <div className="cx-pb">
                  <div className="sec-shortcuts">
                    <button type="button" className="cx-btn" data-testid="security-jump-accounts" onClick={() => jumpToTab(1, 'admin-accounts-card')}>成员与角色 <b>{role === 'admin' ? accounts.length : '未取数'}</b></button>
                    <button type="button" className="cx-btn" data-testid="security-jump-policy" onClick={() => jumpToTab(1, 'pwd-upper')}>密码策略 <b>{policyErr ? '默认值' : policy.min_len}</b></button>
                    <button type="button" className="cx-btn" data-testid="security-jump-l0" onClick={() => jumpToTab(1, 'l0-admin-card')}>解锁 L0 <b>{memberL0Limited ? '成员只读' : l0Err ? '不可用' : l0?.write_unlocked ? '已解锁' : '锁定'}</b></button>
                    <button type="button" className="cx-btn" data-testid="security-jump-danger" onClick={() => setTab(3)}>维护任务 <b>{MAINT_TASK_COUNT}</b></button>
                  </div>
                </div>
              </section>
            </div>
          </div>
        </div>

        {/* ── 1. 账号与访问 ── */}
        <div hidden={tab !== 1} data-testid="danger-panel" className="cx-body">
          <section className="cx-panel" data-testid="my-account-card">
            <div className="cx-ph"><h3>我的账号</h3><span className="hint">当前会话</span></div>
            <div className="cx-pb">
              <div className="sec-mini">
                <span>账号 <b>{context?.user_id ?? '未登录'}</b></span>
                <span>角色 <b>{role ?? '未登录'}</b></span>
                <span>团队 <b>{context?.team_id ?? '未记录'}</b></span>
                <span>企业 <b>{context?.enterprise_id ?? '未记录'}</b></span>
                <span>会话 <b>{context ? '有效' : sid ? '无效' : '未登录'}</b></span>
              </div>
              <div className="cx-toolbar" style={{ marginTop: 8 }}>
                <button type="button" className="cx-btn" onClick={() => jumpToTab(1, 'pwd-old')}>修改密码</button>
                <button type="button" className="cx-btn" onClick={() => void switchToAdmin()}>退出登录</button>
              </div>
            </div>
          </section>

          <div className="sec-cols" data-testid="danger-cards">
            <div className="sec-col">
              <div data-testid="danger-card-01"><AdminAccountCard /></div>
            </div>
            <div className="sec-col">
              <div data-testid="danger-card-02"><PwdPolicyCard
                policy={policy}
                readOnly={role !== 'admin'}
                onChange={(next, label) => {
                  if (role !== 'admin') { show('需管理员权限：密码策略仅管理员可修改'); return; }
                  setPolicy(next);
                  void audit(`${label}（已保存到后端）`, { target: 'policy' });
                  if (saveTimer.current) clearTimeout(saveTimer.current);
                  saveTimer.current = setTimeout(() => {
                    void (async () => {
                      const r = await savePwdPolicy(next);
                      if (r.ok) { setPolicy(r.policy); setPolicyErr(''); }
                      else setPolicyErr(`策略保存失败：${r.error}`);
                    })();
                  }, 350);
                }}
              /></div>
            </div>
          </div>
          {policyErr ? <div className="cx-note warn" data-testid="pwd-policy-error">{policyErr}</div> : null}
          <div className="cx-note small" data-testid="pwd-policy-scope">
            策略存本机后端，刷新后保持；历史密码查重未接入。
          </div>
          <MemberTable accounts={accounts} error={accErr} />
          <RoleMatrixCard />
        </div>

        {/* ── 2. 密钥与凭证 ── */}
        <div hidden={tab !== 2} data-testid="security-keys" className="cx-body">
          <div className="cx-kpis" data-testid="keys-readout">
            <div className="cx-kpi">
              <div className="k">管理密码包装</div>
              <div className={`v sm${l0 ? '' : ' err'}`}>{l0 ? (l0.has_admin_wrap ? '已设置' : '未设置') : l0Err ? '不可用' : '读取中'}</div>
              <div className="d">L0Vault</div>
            </div>
            <div className="cx-kpi">
              <div className="k">写密钥</div>
              <div className={`v sm${l0 && !l0.write_unlocked ? ' warn' : ''}`}>{l0 ? (l0.write_unlocked ? '已解锁' : '锁定') : l0Err ? '不可用' : '读取中'}</div>
              <div className="d">{l0 ? `write_unlocked = ${l0.write_unlocked}` : '未读取'}</div>
            </div>
            <div className="cx-kpi">
              <div className="k">活跃授权</div>
              <div className="v sm">{l0 ? l0.active_grants : l0Err ? '不可用' : '读取中'}</div>
              <div className="d">{l0 ? `成员写解锁 ${l0.member_write_wraps}` : '未读取'}</div>
            </div>
            <div className="cx-kpi">
              <div className="k">恢复码</div>
              <div className={`v sm${recoveryErr ? ' err' : ''}`}>{recoveryErr ? '不可用' : recovery ? (recovery.has_recovery ? '已生成' : '未生成') : '读取中'}</div>
              <div className="d">{recovery?.fingerprint ? `指纹 ${recovery.fingerprint}` : recoveryErr ? humanError(recoveryErr) : '未取数'}</div>
            </div>
          </div>
          <div className="cx-grid2">
            <div data-testid="danger-card-03"><L0AdminCard enabled={role === 'admin'} /></div>
            <div className="cx-stack">
              <div data-testid="danger-card-06"><L0RecoveryCard enabled={role === 'admin'} /></div>
              <MyWriteWrapCard />
            </div>
          </div>
          <KeyTable
            keys={rawKeys.map(toKeyView)}
            busy={busy}
            error={keysErr}
            onRotate={(id) => void onRotateKey(id)}
            onRevoke={(id) => void onRevokeKey(id)}
          />
        </div>

        {/* ── 3. 数据维护 ── */}
        <div hidden={tab !== 3} data-testid="maintenance-panel" className="cx-body">
          <div className="cx-note">写操作执行前自动备份；L0 操作需先解锁写密钥</div>
          <section className="cx-panel">
            <div className="cx-ph"><h3>L0 数据</h3><span className="hint">5 项 · 需写密钥</span></div>
            <div className="cx-pb">
              <div className="cx-grid2" data-testid="maintenance-cards-l0">
                <div data-testid="danger-card-04"><L0SplitCard enabled={role === 'admin'} /></div>
                <div data-testid="danger-card-05"><L0MigrateCard enabled={role === 'admin'} /></div>
                <div data-testid="danger-card-11"><RebuildFromL0Card enabled={role === 'admin'} /></div>
                <div data-testid="danger-card-15"><L0OwnerBackfillCard enabled={Boolean(role)} role={role} /></div>
                <div data-testid="danger-card-14"><L0FilteredCard enabled={Boolean(role)} /></div>
              </div>
            </div>
          </section>
          <section className="cx-panel">
            <div className="cx-ph"><h3>记忆账本</h3><span className="hint">4 项 · 批量改写</span></div>
            <div className="cx-pb">
              <div className="cx-grid2" data-testid="maintenance-cards-db">
                <div data-testid="danger-card-09"><RulesRejudgeCard enabled={role === 'admin'} /></div>
                <div data-testid="danger-card-07"><LegacyLedgerCard enabled={role === 'admin'} /></div>
                <div data-testid="danger-card-10"><FieldBackfillCard enabled={role === 'admin'} /></div>
                <div data-testid="danger-card-08"><LedgerResetCard enabled={role === 'admin'} /></div>
              </div>
            </div>
          </section>
          <section className="cx-panel">
            <div className="cx-ph"><h3>身份与归属</h3><span className="hint">2 项 · 重启后生效</span></div>
            <div className="cx-pb">
              <div className="cx-grid2" data-testid="maintenance-cards-id">
                <div data-testid="danger-card-12"><TenantIdentityCard enabled={role === 'admin'} /></div>
                <div data-testid="danger-card-13"><OwnerBindingsCard enabled={role === 'admin'} /></div>
              </div>
            </div>
          </section>
        </div>

        {/* ── 4. 审计 ── */}
        <div hidden={tab !== 4} data-testid="l0-audit-panel" className="cx-body">
          <section className="cx-panel">
            <div className="cx-ph"><h3>审计链</h3><span className="hint">只补签名，不改历史</span></div>
            <div className="cx-pb">
              <div className="sec-audit-chain">
                <div><span>签名链</span><b>{chain ? (chain.ok ? '完整' : '不可校验') : '读取中'}</b></div>
                <div><span>已签名</span><b>{chain?.sealed ?? '未读取'}</b></div>
                <div><span>未签名旧段</span><b className={chain && chain.legacy_unsealed > 0 ? 'warn' : ''}>{chain?.legacy_unsealed ?? '未读取'}</b></div>
                <div><span>最近写入</span><b>{l0Audit && l0Audit.length > 0 ? fmtTime(Math.max(...l0Audit.map((a) => a.ts))) : '未记录'}</b></div>
                <div><span>算法</span><b>{chain?.algorithm ?? '未读取'}</b></div>
              </div>
              <div className="cx-toolbar" style={{ marginTop: 8 }}>
                <button
                  type="button" className="cx-btn primary" data-testid="security-chain-reseal"
                  disabled={resealing || !chain?.ok || (chain?.legacy_unsealed ?? 0) === 0 || role !== 'admin'}
                  onClick={() => void doReseal()}
                >
                  {resealing ? '封存中…' : `封存旧段${chain ? `（${chain.legacy_unsealed}）` : ''}`}
                </button>
                <a className="cx-btn" data-testid="security-jump-audit" href="../audit.html">打开审计日志</a>
                <span className="cx-note small">{chain && !chain.ok ? '断链：禁止封存' : '只补签名'}</span>
              </div>
            </div>
          </section>

          <section className="cx-panel" data-testid="l0-audit-panel-inner">
            <div className="cx-ph"><h3>L0 与安全审计</h3><span className="hint">最近 30 条 · 只读</span></div>
            <div className="cx-pb flush">
              {l0AuditErr && <div className="p0-banner err" data-testid="l0-audit-error" style={{ margin: 12 }}>{l0AuditErr}</div>}
              {!l0AuditErr && l0Audit && l0Audit.length === 0 && (
                <div className="p0-empty dashed" data-testid="l0-audit-empty" style={{ margin: 12 }}>
                  暂无 L0 审计记录；执行 L0 管理或查看动作后在此如实出现。
                </div>
              )}
              {!l0AuditErr && l0Audit && l0Audit.length > 0 && (
                <table className="p0-table" data-testid="l0-audit-table">
                  <thead><tr><th style={{ width: 165 }}>时间</th><th style={{ width: 76 }}>类别</th><th style={{ width: 130 }}>动作</th><th>对象</th><th style={{ width: 160 }}>request_id</th></tr></thead>
                  <tbody>
                    {l0Audit.map((a) => (
                      <tr key={`${a.request_id}-${a.ts}`}>
                        <td>{fmtTime(a.ts)}</td>
                        <td>{a.action.startsWith('l0_') ? 'L0' : '密钥'}</td>
                        <td>{L0_ACTION_TEXT[a.action] ?? a.action}</td>
                        <td>{a.op || '无'}</td>
                        <td className="mono">{a.request_id}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              {!l0AuditErr && !l0Audit && <div className="cx-note" style={{ padding: 12 }}>读取内核审计账本中…</div>}
              <p className="cx-note small" style={{ padding: '8px 14px 12px', margin: 0 }}>只读内核审计；不展示明文、恢复码或密钥材料。</p>
            </div>
          </section>
        </div>

        {toast}
      </div>
    </div>
  );
}