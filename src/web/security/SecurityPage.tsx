// 账号与安全页（REQ-006 / P12）T4 编排
// 批次47：成员/密钥读真实后端（/api/accounts、/api/keys）；安全操作真写内核审计账本 + mirror 上抛。
// 结构照定稿：检查摘要 / 危险操作卡（11 张真实卡）/ 账号与密钥 / L0 审计 四个页签。
// 徽标按真实状态显示：TLS 取当前协议、脱敏用内核 sanitizeL1 运行时探针、审计链取服务端 integrity。
import { useState, useEffect, useCallback, useRef } from 'react';
import { DEFAULT_POLICY } from './defaults.ts';
import { useSecurityMirror } from './useSecurityMirror.ts';
import { coreL0Status, coreLoadL0Audit, coreSecurityAudit, type L0AuditRow } from './coreSecurity.ts';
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
import { useSessionContext } from '../shared/session.ts';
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

type CheckTone = 'ok' | 'warn' | 'err' | 'info';

interface Remedy {
  why: string;
  need: string;
  after: string;
  action?: 'l0' | 'role' | 'reseal' | 'admin-login';
}

/** 每条「需处理」的真实原因 / 所需身份或密钥 / 处理后的状态（与 checks 的 testid 一一对应） */
const REMEDY: Record<string, Remedy> = {
  'chk-session': {
    why: '当前没有有效登录会话，后端与管理 IPC 一律拒绝（401/403）。',
    need: '用本机账号重新登录（管理员账号可解锁全部操作）。',
    after: '该项转为「通过」；依赖会话的检查同步刷新。',
  },
  'chk-role': {
    why: '你现在用的是普通成员账号，所以危险设置和管理接口都被锁住了——这是权限设计，不是出了故障。',
    need: '用管理员账号重新登录。你自己没法把当前成员账号改成管理员：改角色这一步本身就需要管理员（系统不允许自己给自己提权）。若这个成员账号确实要永久升为管理员，请让另一位管理员在「密钥与凭证」里改，改完该账号的旧会话会失效，仍要重新登录。',
    after: '换成管理员账号登录后会全面部检查通过，危险设置解锁，这项自动消失。',
    action: 'admin-login',
  },
  'chk-policy': {
    why: '密码策略未能从后端读取（接口失败或会话失效），页面只能显示默认值。',
    need: '有效登录会话 + 后端 /api/policy 可达；修改策略还需管理员角色。',
    after: '读取成功后显示后端已生效值，该项转为「通过」。',
  },
  'chk-l0': {
    why: '这里显示「读取失败 E_AUTH_L0」是因为完整密钥环状态只有管理员能看——普通成员一查就被拒绝，并不代表密钥环真的坏了。你的日常读写不受影响。',
    need: '用管理员账号重新登录就能看到完整状态。注意：成员会话下仍能读到「写密钥是否已解锁」这个你真正关心的结果（见下方 L0 卡），只是看不到完整的管理细节。',
    after: '换成管理员账号登录后，这项会显示真实的管理密码包装、写锁和授权状态，自动转为正常。',
    action: 'admin-login',
  },
  'chk-l0audit': {
    why: '内核 L0/安全变更审计读不到或为空，无法证明最近的安全操作有留痕。',
    need: '内核审计账本可读（桌面壳运行中）；空账本需先产生一次真实安全操作。',
    after: '读到审计条目后该项转为「通过」。',
  },
  'chk-chain': {
    why: '审计链存在旧版未签名段（sealed 与前缀 legacy 混存），或链校验失败/接口不可达。',
    need: '管理员会话 + 本机 home-mirror.key（0600，与账本同目录）；断链时不可封存。',
    after: '旧段补签成功后 sealed 增加、未签名归零、追加 mirror_reseal 审计；断链则报 E_MIRROR_CHAIN_BROKEN 并点名 seq。',
    action: 'reseal',
  },
  'chk-ipc': {
    why: '程序架构事实：所有敏感 IPC 都要求会话并由主进程强制权限。',
    need: '无需处理；如需变更权限策略请改主进程代码。',
    after: '该行不会自动转为通过（只读说明行）。',
  },
  'chk-up': {
    why: '上行/裁决依赖登录会话与管理员身份。',
    need: '登录会话；人工裁决需管理员。',
    after: '保持只读说明；真实通道状态见同步页。',
  },
};

export function SecurityPage() {
  useHostTheme();
  const [tab, setTab] = useState(0);
  // T3（§14.1）：管理台入口 href '?tab=overview' → 落「检查摘要」页签（壳层管理台复用本页，不新增入口）
  useEffect(() => {
    const t = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('tab') : null;
    if (t === 'overview') setTab(0);
  }, []);
  const [policy, setPolicy] = useState<PwdPolicy>(DEFAULT_POLICY);
  const [policyErr, setPolicyErr] = useState<string>('');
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
      tone: role === 'admin' ? 'ok' : 'warn',
      v: role === 'admin' ? '管理员（维护操作可用）' : role === 'member' ? '普通成员（维护操作只读）' : '未登录（维护操作不可用）',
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
      tone: l0Err ? 'err' : l0 ? (l0.write_unlocked ? 'warn' : 'ok') : 'info',
      v: l0Err ? `读取失败：${humanError(l0Err)}` : l0
        ? `管理密码包装 ${l0.has_admin_wrap ? '已设置' : '未设置'} · 写密钥 ${l0.write_unlocked ? '已解锁' : '锁定'} · 活跃授权 ${l0.active_grants}`
        : '读取中…',
    },
    {
      k: 'L0 读写审计',
      testid: 'chk-l0audit',
      tone: l0AuditErr ? 'err' : l0Audit && l0Audit.length > 0 ? 'ok' : 'warn',
      v: l0AuditErr ? `读取失败：${l0AuditErr}` : l0Audit ? `账本最近 ${l0Audit.length} 条 L0/安全变更审计（上限 30）` : '读取中…',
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

return (
    <div className="p0-page af-page" data-testid="security-page">
      <div className="cx-page">
        <header className="cx-head">
          <div className="cx-head-main">
            <div className="cx-title"><h1>账号与安全</h1></div>
            <div className="cx-sub">账号与权限 · 密钥环 · 审计链 · 失败写明原因</div>
          </div>
          <div className="cx-actions">
            <button type="button" className="cx-btn" data-testid="security-refresh-all" onClick={() => void refreshChecks()}>重新检查</button>
            <button
              type="button"
              className={`cx-badge ${issueCount > 0 ? 'warn' : 'ok'}`}
              data-testid="security-issue-chip"
              aria-expanded={issuesOpen}
              aria-controls="sec-issue-list"
              title={issueCount > 0 ? `展开这 ${issueCount} 项分别是什么、怎么处理` : '当前没有需处理项'}
              style={{ cursor: issueCount > 0 ? 'pointer' : 'default', height: 29, padding: '0 10px' }}
              disabled={issueCount === 0}
              onClick={() => setIssuesOpen((v) => !v)}
            >
              <span className="led" />
              {issueCount > 0 ? `${issueCount} 项需处理` : '全部检查通过'}
              {issueCount > 0 && <span className="cx-caret" aria-hidden />}
            </button>
          </div>
        </header>

        {/* 顶部真实读数：会话 / 角色 / L0 / 审计链；失败直接写错误，不换成「通过」 */}
        <div className="cx-kpis" data-testid="security-readout">
          <div className="cx-kpi">
            <div className="k">账号与角色</div>
            <div className="v sm">{role ?? '未登录'}</div>
            <div className="d">{role === 'admin' ? `管理员 · 账号 ${accounts.length} 条` : role === 'member' ? '普通成员 · 危险操作只读' : '无会话 · 敏感接口 401/403'}</div>
          </div>
          <div className="cx-kpi">
            <div className="k">登录会话</div>
            <div className="v sm">{loading ? '校验中' : context ? context.user_id : sid ? '会话无效' : '未登录'}</div>
            <div className={context ? 'd ok' : 'd err'}>{context ? `角色 ${context.role ?? 'member'}` : '没有有效登录会话'}</div>
          </div>
          <div className="cx-kpi">
            <div className="k">L0 密钥环</div>
            <div className={`v sm${l0Err ? ' err' : ''}`}>{l0Err ? '不可用' : l0 ? (l0.write_unlocked ? '已解锁' : '已锁定') : '读取中'}</div>
            <div className={l0Err ? 'd err' : 'd'} title={l0Err || undefined}>{l0Err ? humanError(l0Err) : l0 ? `包装${l0.has_admin_wrap ? '已设置' : '未设置'} · 活跃授权 ${l0.active_grants}` : '读取内核密钥环状态中'}</div>
          </div>
          <div className="cx-kpi">
            <div className="k">审计链完整性</div>
            <div className={`v sm${chain && !chain.ok ? ' err' : ''}`}>{chain ? (chain.ok ? `sealed ${chain.sealed}` : '不可校验') : '读取中'}</div>
            <div className={chain && (!chain.ok || chain.legacy_unsealed > 0) ? 'd warn' : 'd'}>{chain ? (chain.ok ? (chain.legacy_unsealed > 0 ? `未签名旧段 ${chain.legacy_unsealed} 条` : 'HMAC-SHA256 链完整') : (chain.error ?? chain.reason ?? '接口不可达')) : '读取中'}</div>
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
                    <div className="sec-issue-grid">
                      <div><span>为什么</span>{r?.why ?? '该检查未通过，原因见上方状态。'}</div>
                      <div><span>需要</span>{r?.need ?? '管理员/运维确认。'}</div>
                      <div><span>处理后</span>{r?.after ?? '修复后该项实时转为通过，计数随之下降。'}</div>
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
                            {chain && !chain.ok ? '链校验失败：禁止封存' : role !== 'admin' ? '需管理员会话' : '只补签名，不改内容'}
                          </span>
                        </>
                      )}
                      {r?.action === 'admin-login' && (
                        <>
                          <button type="button" className="cx-btn primary" data-testid="sec-fix-admin-login" onClick={() => void switchToAdmin()}>退出，用管理员账号重新登录</button>
                          <span className="cx-note small">当前账号无法给自己提权，换账号是唯一可行路径。</span>
                        </>
                      )}
                      {!r?.action && <span className="cx-note small">需按上述步骤人工处理（无可用的一键接口）。</span>}
                    </div>
                  </div>
                );
              })}
              {issueMsg && <div className="cx-note ok" data-testid="sec-issue-msg">{issueMsg}</div>}
              {issueErr && <div className="cx-note err" data-testid="sec-issue-err">{issueErr}</div>}
            </div>
          </section>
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
              {i === 1 && role === 'admin' ? <span className="n">{accounts.length}</span> : null}
              {i === 2 && role === 'admin' ? <span className="n">{rawKeys.length}</span> : null}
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
                    <thead><tr><th style={{ width: 130 }}>检查项</th><th style={{ width: 76 }}>状态</th><th>说明</th></tr></thead>
                    <tbody>
                      {checks.map((c) => (
                        <tr key={c.k} data-testid={c.testid}>
                          <td>{c.k}</td>
                          <td><span className={`cx-badge ${c.tone === 'warn' ? 'warn' : c.tone === 'err' ? 'err' : c.tone === 'ok' ? 'ok' : ''}`}>{c.tone === 'ok' ? '通过' : c.tone === 'warn' ? '需处理' : c.tone === 'err' ? '失败' : '只读'}</span></td>
                          <td className="sec-check-desc">{c.v}</td>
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
                    <div><span>L0 加密</span><b>AES-256-GCM</b><em>内核密钥环</em></div>
                    <div><span>审计签名</span><b>HMAC-SHA256</b><em>{chain ? (chain.ok ? '链完整' : '不可校验') : '读取中'}</em></div>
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
                    <button type="button" className="cx-btn" data-testid="security-jump-policy" onClick={() => jumpToTab(1, 'pwd-upper')}>密码策略 <b>{policy.min_len}</b></button>
                    <button type="button" className="cx-btn" data-testid="security-jump-l0" onClick={() => jumpToTab(1, 'l0-admin-card')}>解锁 L0 <b>{l0Err ? '不可用' : l0?.write_unlocked ? '已解锁' : '锁定'}</b></button>
                    <button type="button" className="cx-btn" data-testid="security-jump-danger" onClick={() => setTab(3)}>维护任务 <b>{13 - issues.length}</b></button>
                  </div>
                </div>
              </section>
            </div>
          </div>

          <div className="cx-grid4" data-testid="security-groups">
            <section className="cx-panel" data-testid="security-group-account">
              <div className="cx-ph"><h3>账号与角色</h3><span className="hint">真实账号表</span></div>
              <div className="cx-pb">
                <p className="cx-note">当前身份与可改范围</p>
                <div className="sec-mini">
                  <span>当前角色 <b>{role ?? '未登录'}</b></span>
                  <span>账号表 <b>{role === 'admin' ? `${accounts.length} 条` : '需管理员'}</b></span>
                  <span>密钥 <b>{role === 'admin' ? `${rawKeys.length} 条` : '需管理员'}</b></span>
                </div>
                <div className="cx-toolbar" style={{ marginTop: 8 }}>
                  <button type="button" className="cx-btn" onClick={() => jumpToTab(1, 'admin-accounts-card')}>打开账号</button>
                </div>
              </div>
            </section>

            <section className="cx-panel" data-testid="security-group-session">
              <div className="cx-ph"><h3>登录会话</h3><span className="hint">真实策略</span></div>
              <div className="cx-pb">
                <p className="cx-note">登录、密码与脱敏是否真实生效</p>
                <div className="sec-mini">
                  <span>会话 <b>{context ? '有效' : sid ? '无效' : '未登录'}</b></span>
                  <span>最小长度 <b>{policy.min_len}</b></span>
                  <span>TLS <b>{tlsOn ? 'https' : proto}</b></span>
                  <span>脱敏 <b>{desensOn ? '已启用' : '未生效'}</b></span>
                </div>
                <div className="cx-toolbar" style={{ marginTop: 8 }}>
                  <button type="button" className="cx-btn" onClick={() => jumpToTab(1, 'pwd-upper')}>打开密码策略</button>
                </div>
              </div>
            </section>

            <section className="cx-panel" data-testid="security-group-l0">
              <div className="cx-ph"><h3>L0 密钥环</h3><span className="hint">真实状态</span></div>
              <div className="cx-pb">
                <p className="cx-note">密钥可用性与写解锁</p>
                <div className="sec-mini">
                  <span>状态 <b>{l0Err ? '不可用' : l0 ? (l0.write_unlocked ? '写密钥已解锁' : '写密钥锁定') : '读取中'}</b></span>
                  <span>管理密码包装 <b>{l0 ? (l0.has_admin_wrap ? '已设置' : '未设置') : '读取中'}</b></span>
                  <span className={l0Err ? 'err' : ''}>错误 <b className={l0Err ? 'err' : ''} title={l0Err || undefined}>{l0Err ? humanError(l0Err) : '无'}</b></span>
                </div>
                <div className="cx-toolbar" style={{ marginTop: 8 }}>
                  <button type="button" className="cx-btn" onClick={() => jumpToTab(1, 'l0-admin-card')}>管理 L0</button>
                  <button type="button" className="cx-btn" data-testid="security-refresh-l0" onClick={() => void refreshChecks()}>重新读取</button>
                </div>
              </div>
            </section>

            <section className="cx-panel" data-testid="security-group-chain">
              <div className="cx-ph"><h3>审计链完整性</h3><span className="hint">签名链</span></div>
              <div className="cx-pb">
                <p className="cx-note">账本是否被改过，旧段能否补签</p>
                <div className="sec-mini">
                  <span>结论 <b>{chain ? (chain.ok ? '链完整' : '校验失败 / 不可达') : '读取中'}</b></span>
                  <span>sealed <b>{chain?.sealed ?? '未读取'}</b></span>
                  <span>未签名旧段 <b className={chain && chain.legacy_unsealed > 0 ? 'err' : ''}>{chain ? chain.legacy_unsealed : '未读取'}</b></span>
                  <span>错误 <b title={chain?.error ?? chain?.reason ?? undefined}>{chain && !chain.ok ? humanError(chain.error ?? chain.reason) : '无'}</b></span>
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
                </div>
              </div>
            </section>
          </div>
        </div>

        {/* ── 1. 账号与访问 ── */}
        <div hidden={tab !== 1} data-testid="danger-panel" className="cx-body">
          <div className="sec-cols" data-testid="danger-cards">
            <div className="sec-col">
              <div data-testid="danger-card-01"><AdminAccountCard /></div>
              <div data-testid="danger-card-03"><L0AdminCard enabled={role === 'admin'} /></div>
              <div data-testid="danger-card-13"><OwnerBindingsCard enabled={role === 'admin'} /></div>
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
              <div data-testid="danger-card-12"><TenantIdentityCard enabled={role === 'admin'} /></div>
            </div>
          </div>
          {policyErr ? <div className="cx-note warn" data-testid="pwd-policy-error">{policyErr}</div> : null}
          <div className="cx-note small" data-testid="pwd-policy-scope">
            密码策略已保存到本机登录后端，刷新后保持；历史密码查重暂无数据，不参与校验。
          </div>
        </div>

        {/* ── 2. 密钥与凭证 ── */}
        <div hidden={tab !== 2} data-testid="security-keys" className="cx-body">
          <div className="cx-grid2">
            <RoleMatrixCard />
            <MyWriteWrapCard />
          </div>
          <MemberTable accounts={accounts} error={accErr} />
          <KeyTable
            keys={rawKeys.map(toKeyView)}
            busy={busy}
            error={keysErr}
            onRotate={(id) => void onRotateKey(id)}
            onRevoke={(id) => void onRevokeKey(id)}
          />
          <div className="cx-grid2">
            <div data-testid="danger-card-04"><L0SplitCard enabled={role === 'admin'} /></div>
            <div data-testid="danger-card-06"><L0RecoveryCard enabled={role === 'admin'} /></div>
          </div>
        </div>

        {/* ── 3. 数据维护 ── */}
        <div hidden={tab !== 3} data-testid="maintenance-panel" className="cx-body">
          <div className="cx-note">写操作执行前自动备份；L0 操作需先解锁写密钥。</div>
          <div className="cx-grid2" data-testid="maintenance-cards">
            <div data-testid="danger-card-05"><L0MigrateCard enabled={role === 'admin'} /></div>
            <div data-testid="danger-card-07"><LegacyLedgerCard enabled={role === 'admin'} /></div>
            <div data-testid="danger-card-08"><LedgerResetCard enabled={role === 'admin'} /></div>
            <div data-testid="danger-card-09"><RulesRejudgeCard enabled={role === 'admin'} /></div>
            <div data-testid="danger-card-10"><FieldBackfillCard enabled={role === 'admin'} /></div>
            <div data-testid="danger-card-11"><RebuildFromL0Card enabled={role === 'admin'} /></div>
            <div data-testid="danger-card-14"><L0FilteredCard enabled={Boolean(role)} /></div>
            <div data-testid="danger-card-15"><L0OwnerBackfillCard enabled={Boolean(role)} role={role} /></div>
          </div>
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
                <div><span>算法</span><b>{chain?.algorithm ?? 'HMAC-SHA256'}</b></div>
              </div>
              <p className="cx-note small">封存动作在「安全概览 → 审计链完整性」执行；断链时禁止封存。</p>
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
                  <thead><tr><th style={{ width: 165 }}>时间</th><th style={{ width: 130 }}>动作</th><th>说明</th><th style={{ width: 160 }}>request_id</th></tr></thead>
                  <tbody>
                    {l0Audit.map((a) => (
                      <tr key={`${a.request_id}-${a.ts}`}>
                        <td>{fmtTime(a.ts)}</td>
                        <td>{L0_ACTION_TEXT[a.action] ?? a.action}</td>
                        <td>{a.op || '无'}</td>
                        <td className="mono">{a.request_id}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              {!l0AuditErr && !l0Audit && <div className="cx-note" style={{ padding: 12 }}>读取内核审计账本中…</div>}
              <p className="cx-note small" style={{ padding: '8px 14px 12px', margin: 0 }}>只读内核真实审计；不展示 L0 明文、恢复码或密钥材料。</p>
            </div>
          </section>
        </div>

        {toast}
      </div>
    </div>
  );
}