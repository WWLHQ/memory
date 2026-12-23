// Agent 接入服务层(REQ-003 T11 集成 / T12 E2E 链路)
// 把 stateMachine + validators + 审计 串成"卡片 -> 校验 -> 状态机 -> 审计"闭环。
// 真实后端接入时，把本类的卡片存储/审计替换为 API 调用即可，校验与状态机不变。

import { AgentStatus, transition } from './stateMachine.ts';
import { ulid } from '../core/memagent/ulid.ts';
import { validateOnboard, type Violation } from './validators.ts';
import type { AgentCard, AgentCardInput, Form, Priority } from '../types/agentOnboard.ts';

/** 可注入后端（如 AgentOnboardClient）；为空则走零依赖内存实现（向后兼容）。 */
export interface OnboardBackend {
  cards: Map<string, AgentCard>;
  configure(input: AgentCardInput, tenant?: TenantStamp): Promise<ConfigureResult> | ConfigureResult;
  /** expectedRev：并发版本校验（A29），缺省不校验（兼容旧调用方） */
  testConnect(name: string, expectedRev?: number, tenant?: TenantStamp): Promise<TestResult> | TestResult;
  rotateKey(name: string, expectedRev?: number, tenant?: TenantStamp): Promise<RotateResult> | RotateResult;
  revokeKey(name: string, expectedRev?: number, tenant?: TenantStamp): Promise<RevokeKeyResult> | RevokeKeyResult;
  oneClickOnboard(agents: DiscoverInput[], form?: Form, tenant?: TenantStamp): Promise<OneClickResult> | OneClickResult;
  revokeBind(name: string, expectedRev?: number, tenant?: TenantStamp): Promise<RevokeBindResult> | RevokeBindResult;
  getAudit(): Promise<AuditEntry[]> | AuditEntry[];
  getCards(): Promise<AgentCard[]> | AgentCard[];
}

export interface ConfigureResult {
  ok: boolean;
  card?: AgentCard;
  violations?: Violation[];
  /** 并发版本冲突等拒绝原因（A29） */
  reason?: string;
  /** 当前账本版本（reason=version_conflict 时回显，供调用方刷新后重试） */
  rev?: number;
}
export interface TestResult {
  ok: boolean;
  card?: AgentCard;
  requestId?: string;
  reason?: string;
  /** 当前账本版本（A29 冲突回显） */
  rev?: number;
}
export interface RotateResult {
  ok: boolean;
  card?: AgentCard;
  /** 一次性明文密钥：仅本次响应返回，服务端只保存 keyHash/keyTail */
  key?: string;
  reason?: string;
  /** 当前账本版本（A29 冲突回显） */
  rev?: number;
}

/** 撤销密钥 / 撤销绑定（A29：带并发版本校验与冲突回显） */
export interface RevokeKeyResult {
  ok: boolean;
  reason?: string;
  rev?: number;
}
export interface RevokeBindResult {
  ok: boolean;
  reason?: string;
  rev?: number;
}

/** 单家 Agent 的真实探测结果（失败原因必填，供 UI 如实展示） */
export interface ProbeResult {
  ok: boolean;
  /** 失败原因 / 通过证据（如「命中安装证据（cli）：…」） */
  reason: string;
  /** 可选溯源（真实安装路径 / 命令 / 卸载项） */
  evidence?: string;
}

/**
 * 真实拨测（批量签名：一次扫描回答多家，避免一键接入逐家重复扫描）。
 * 缺省不注入 = 无法验证 → 测试一律不得报 CONNECTED（Phase C 验收）。
 * RISK-04：真实本机探测已异步化（子进程 execFile），允许返回 Promise；同步 fake 仍可直接返回 Map。
 */
export type AgentProbe = (agentNames: string[]) => Map<string, ProbeResult> | Promise<Map<string, ProbeResult>>;

/**
 * A29 同步范围：接入卡片是本机接入配置（密钥/通道/探测结论），**不进 sync 上行/下行**
 * —— 同步只搬记忆主表，跨机复制本机密钥与安装痕迹既不安全也失真。
 */
export const ONBOARD_SYNC_SCOPE = 'local-only' as const;
/**
 * A29 防衰减：接入卡片不是 Memory 行，不进 gc/遗忘周期，也不存在 DecayClass；
 * 因此**天然豁免衰减，无需 pin**（pin 只对记忆主表行有意义）。
 */
export const ONBOARD_DECAY_EXEMPT = true as const;

/** 租户归属（R1：租户只由会话注入，UI 不手填） */
export interface TenantStamp {
  enterprise_id?: string;
  team_id?: string;
}

/**
 * 审计持久化（A29）：服务层审计不再只靠内存数组。
 * 注入后每次 `_audit` 同步落盘（本地 localStorage / 服务端 JSON），重启/新实例可 `load()` 回来。
 */
export interface AuditStore {
  load(): AuditEntry[];
  append(entry: AuditEntry): void;
}

export interface OnboardServiceOptions {
  /** 真实拨测（桌面壳注入本机安装痕迹探测；测试注入 fake） */
  probe?: AgentProbe;
  /** 密钥哈希（服务端注入 SHA-256；浏览器侧不注入 → 只存尾号，不存明文） */
  keyHasher?: (key: string) => string;
  /** 审计持久化（缺省 = 仅内存，兼容旧调用方） */
  auditStore?: AuditStore;
  /** 租户归属（会话/宿主注入；写入卡片与审计） */
  tenant?: TenantStamp;
}

/** 生成真实接入密钥（24 字节随机 → 48 hex，形如 mam_sk_<hex>）；界面恒脱敏，仅服务端持有明文 */
function newApiKey(): string {
  const bytes = new Uint8Array(24);
  globalThis.crypto.getRandomValues(bytes);
  return 'mam_sk_' + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** 安全调用探测：探测抛错 → 视为未通过（不让异常伪装成连通）；async probe 同样兜底 */
async function runProbe(probe: AgentProbe, names: string[]): Promise<Map<string, ProbeResult>> {
  try {
    return await probe(names);
  } catch (e) {
    const reason = `本机探测异常：${(e as Error)?.message ?? String(e)}`;
    return new Map(names.map((n) => [n, { ok: false, reason }]));
  }
}
export interface OneClickResult {
  ok: boolean;
  cards: AgentCard[];
}
export interface AuditEntry {
  ts: number;
  action: string;
  agent?: string;
  [k: string]: unknown;
}
export interface DiscoverInput {
  name: string;
  priority: Priority;
  signal: string;
}

function rid(): string {
  return 'req_' + ulid();
}

/**
 * 接入服务。
 *
 * 泛型 `B` 决定返回形态：`B = null`（内存实现）→ 全部**同步**；
 * `B = OnboardBackend`（注入 HTTP 客户端）→ 全部 **async**。
 * 这样调用方（含测试）无需自行断言同步/异步，类型即文档。
 */
/** Agent 名归一化（重复发现只更新同一条，不刷出多张卡片） */
function agentKey(name: string): string {
  return name.trim().replace(/\s+/g, ' ').toLowerCase();
}

export class AgentOnboardService<B extends OnboardBackend | null = null> {
  backend: B;
  cards: Map<string, AgentCard>;
  /** 内存视图；注入 auditStore 后与持久化同源（append 即落盘，构造时 load 回填） */
  audit: AuditEntry[];
  /** 真实拨测；缺省 → 无法验证连通（测试只降级不谎报） */
  probe?: AgentProbe;
  /** 密钥哈希；缺省不保存哈希（只保留尾号） */
  keyHasher?: (key: string) => string;
  /** A29：审计持久化 */
  auditStore?: AuditStore;
  /** A29：租户归属（写入卡片与审计） */
  tenant?: TenantStamp;

  /** B=null 时同步，B=OnboardBackend 时异步 */
  private _wrap<R>(sync: () => R, asyncFn: () => Promise<R>): R | Promise<R> {
    return this.backend ? asyncFn() : sync();
  }

  constructor(backend?: B, options: OnboardServiceOptions = {}) {
    this.probe = options.probe;
    this.keyHasher = options.keyHasher;
    this.auditStore = options.auditStore;
    this.tenant = options.tenant;
    this.audit = options.auditStore?.load() ?? [];
    this.backend = (backend ?? null) as B;
    if (this.backend) {
      this.cards = (this.backend as unknown as OnboardBackend).cards;
    } else {
      this.cards = new Map<string, AgentCard>();
    }
  }

  /** 会话切换/请求上下文变化时更新租户（卡片与后续审计随之带租户） */
  setTenant(t?: TenantStamp): void {
    this.tenant = t;
  }

  /**
   * 审计：写内存 + 注入的持久化（A29 修复「内存数组重启即丢」）。
   * 每条都带 sync_scope / decay_exempt 两个硬口径，避免被误读为同步/衰减对象。
   */
  _audit(action: string, detail: Record<string, unknown>, tenant?: TenantStamp): AuditEntry {
    // B-02：优先用调用方显式传入的请求级租户快照；缺省才回退实例默认租户（兼容同步调用方）。
    const t = tenant ?? this.tenant;
    const entry: AuditEntry = {
      ts: Date.now(),
      action,
      ...detail,
      ...(t?.enterprise_id ? { enterprise_id: t.enterprise_id } : {}),
      ...(t?.team_id ? { team_id: t.team_id } : {}),
      sync_scope: ONBOARD_SYNC_SCOPE,
      decay_exempt: ONBOARD_DECAY_EXEMPT,
    };
    this.audit.push(entry);
    try {
      this.auditStore?.append(entry);
    } catch {
      /* 持久化失败不阻断接入；内存视图仍可回显（下次重试会再写） */
    }
    return entry;
  }

  /** 按归一化名找卡片（大小写/空白不同不视为两家 Agent） */
  cardKeyOf(name: string): string | undefined {
    if (this.cards.has(name)) return name;
    const key = agentKey(name);
    for (const k of this.cards.keys()) {
      if (agentKey(k) === key) return k;
    }
    return undefined;
  }

  findCard(name: string): AgentCard | undefined {
    const key = this.cardKeyOf(name);
    return key ? this.cards.get(key) : undefined;
  }

  /** 并发版本校验：expectedRev 缺省不校验；不一致 → 记审计并拒绝 */
  private _checkRev(action: string, name: string, card: AgentCard, expectedRev?: number, tenant?: TenantStamp): { ok: true } | { ok: false; rev: number } {
    if (expectedRev === undefined) return { ok: true };
    const rev = card.rev ?? 1;
    if (rev === expectedRev) return { ok: true };
    this._audit(action, {
      agent: name, op: 'version_conflict', result: 'rejected',
      reason: 'version_conflict', expectedRev, rev,
    }, tenant);
    return { ok: false, rev };
  }

  getAudit(): B extends null ? AuditEntry[] : Promise<AuditEntry[]> {
    return this._wrap(
      () => this.audit,
      () => Promise.resolve((this.backend as unknown as OnboardBackend).getAudit()),
    ) as unknown as B extends null ? AuditEntry[] : Promise<AuditEntry[]>;
  }

  getCards(): B extends null ? AgentCard[] : Promise<AgentCard[]> {
    return this._wrap(
      () => [...this.cards.values()],
      () => Promise.resolve((this.backend as unknown as OnboardBackend).getCards()),
    ) as unknown as B extends null ? AgentCard[] : Promise<AgentCard[]>;
  }

  /**
   * 配置一家 Agent 卡片。校验通过 → CONFIGURED，否则返回 violations（R1–R10）。
   * 对应 AC-003.1/AC-003.5/AC-003.6/AC-003.7/AC-003.9。
   */
  private _configure(input: AgentCardInput, tenant?: TenantStamp): ConfigureResult {
    const t = tenant ?? this.tenant;
    const existing = this.findCard(input.agent_name);
    const conflict = existing
      ? this._checkRev('configure', input.agent_name, existing, input.expectedRev, t)
      : { ok: true as const };
    if (!conflict.ok) return { ok: false, reason: 'version_conflict', rev: conflict.rev };

    const card: AgentCard = {
      ...input,
      // 重复发现/重复保存只更新同一条卡片，保留首次登记的名字，避免列表出现两行
      agent_name: existing?.agent_name ?? input.agent_name,
      status: AgentStatus.ONBOARD,
      rev: (existing?.rev ?? 0) + 1,
      ...(t?.enterprise_id ? { enterprise_id: t.enterprise_id } : {}),
      ...(t?.team_id ? { team_id: t.team_id } : {}),
    };
    // 版本号/写前校验值属于请求参数，不落卡片
    delete (card as AgentCard & { expectedRev?: number }).expectedRev;
    // 密钥字段只由 rotateKey 维护；客户端不得注入哈希/尾号
    card.apiKeyPlaintext = null;
    delete card.keyHash;
    delete card.keyTail;
    if (existing) {
      // B-03：服务端维护字段必须在**校验前**无条件继承旧卡片，客户端传入一律不采信。
      // 否则客户端传 circuit:'OPEN' 会先撞 R6 被拒单，继承根本没机会发生；
      // 且先 delete 再只回填 5 个字段会把 keyHash/keyTail 抹掉，审计证不出在用哪把密钥。
      card.keyHash = existing.keyHash;
      card.keyTail = existing.keyTail;
      card.keyRotatedAt = existing.keyRotatedAt;
      card.keyGraceUntil = existing.keyGraceUntil;
      card.keyRevoked = existing.keyRevoked;
      card.tested = existing.tested;
      card.lastTest = existing.lastTest;
      card.requestId = existing.requestId;
      card.circuit = existing.circuit;
      card.status = existing.status; // 保持与 circuit 一致，R6 才能正确判定
    }
    const { ok, violations } = validateOnboard(card);
    if (!ok) return { ok: false, violations };
    // 熔断 OPEN 时必须降级，不因「保存配置」把它伪装成正常
    card.status = card.circuit === 'OPEN' ? AgentStatus.DEGRADED : AgentStatus.CONFIGURED;
    this.cards.set(card.agent_name, card);
    this._audit('configure', {
      agent: card.agent_name, op: 'configure', result: 'ok', rev: card.rev,
      status: card.status, ...(existing ? { updated: true } : { created: true }),
    }, t);
    return { ok: true, card };
  }

  configure(input: AgentCardInput, tenant?: TenantStamp): B extends null ? ConfigureResult : Promise<ConfigureResult> {
    return this._wrap(
      () => this._configure(input, tenant),
      // B-02：backend 分支也需透传租户（注入后端按请求区分租户）
      () => Promise.resolve((this.backend as unknown as OnboardBackend).configure(input, tenant)),
    ) as unknown as B extends null ? ConfigureResult : Promise<ConfigureResult>;
  }

  private async _testConnect(agentName: string, expectedRev?: number, tenant?: TenantStamp): Promise<TestResult> {
    const t = tenant ?? this.tenant;
    const card = this.findCard(agentName);
    if (!card) return { ok: false, reason: 'no-card' };
    const conflict = this._checkRev('test', agentName, card, expectedRev, t);
    if (!conflict.ok) return { ok: false, reason: 'version_conflict', rev: conflict.rev };
    const requestId = rid();
    card.requestId = requestId;
    card.tested = true;
    card.rev = (card.rev ?? 1) + 1;

    // 主通道熔断：直接降级（不再冒充测通）
    if (card.circuit === 'OPEN') {
      const reason = '主通道熔断 OPEN，已降级为仅补偿通道（circuit_open）';
      card.status = transition(card.status, 'CIRCUIT_OPEN');
      card.lastTest = { ok: false, reason, at: Date.now() };
      this._audit('test', { agent: agentName, requestId, status: card.status, result: 'fail', reason: 'circuit_open' }, t);
      return { ok: false, card, requestId, reason };
    }

    // 未注入真实探测：无法验证 → 只降级，绝不谎报 CONNECTED
    if (!this.probe) {
      const reason = '未配置本机探测能力，无法验证连通（not_probed）';
      card.status = transition(card.status, 'TEST_FAIL');
      card.lastTest = { ok: false, reason, at: Date.now() };
      this._audit('test', { agent: agentName, requestId, status: card.status, result: 'fail', reason: 'not_probed' }, t);
      return { ok: false, card, requestId, reason };
    }

    // 真实拨测：以本机安装/连接证据为唯一真相（记录真实探测耗时，供卡片「平均延时」）
    const probeStarted = Date.now();
    const probe = (await runProbe(this.probe, [agentName])).get(agentName)
      ?? { ok: false, reason: `探测未返回「${agentName}」的结果` };
    const durationMs = Date.now() - probeStarted;
    card.status = transition(card.status, probe.ok ? 'TEST_PASS' : 'TEST_FAIL');
    card.lastTest = { ok: probe.ok, reason: probe.reason, at: Date.now(), durationMs, probe: 'install' };
    this._audit('test', {
      agent: agentName, requestId, status: card.status,
      result: probe.ok ? 'pass' : 'fail', reason: probe.reason, durationMs, probe: 'install',
    }, t);
    return { ok: probe.ok, card, requestId, reason: probe.reason };
  }

  /**
   * 测试连通：必记 request_id（R7）；熔断 OPEN → DEGRADED；
   * 真实拨测失败 → TEST_FAIL → DEGRADED（已连通卡片同样回落，见状态机）。
   * 对应 AC-003.3 / AC-003.8。
   */
  testConnect(agentName: string, expectedRev?: number, tenant?: TenantStamp): Promise<TestResult> {
    if (this.backend) {
      return Promise.resolve((this.backend as unknown as OnboardBackend).testConnect(agentName, expectedRev, tenant));
    }
    return this._testConnect(agentName, expectedRev, tenant);
  }

  private _rotateKey(agentName: string, expectedRev?: number, tenant?: TenantStamp): RotateResult {
    const t = tenant ?? this.tenant;
    const card = this.findCard(agentName);
    if (!card) return { ok: false, reason: 'no-card' };
    const conflict = this._checkRev('rotate', agentName, card, expectedRev, t);
    if (!conflict.ok) return { ok: false, reason: 'version_conflict', rev: conflict.rev };
    const now = Date.now();
    const key = newApiKey();
    // 明文只在本次响应一次性返回；卡片只存哈希与尾 4 位（旧实现把明文随 JSON 落盘 + GET 泄露）
    card.apiKeyPlaintext = null;
    card.keyHash = this.keyHasher ? this.keyHasher(key) : undefined;
    card.keyTail = key.slice(-4);
    card.keyRotatedAt = now;
    card.keyGraceUntil = now + 24 * 3600 * 1000; // 24h 宽限（§4/R6）
    card.keyRevoked = false; // 轮换即恢复可用（旧 Key 宽限期内有效）
    card.rev = (card.rev ?? 1) + 1;
    // 审计只记尾 4 位，绝不落明文
    this._audit('rotate', { agent: card.agent_name, keyTail: card.keyTail, rev: card.rev }, t);
    return { ok: true, card, key };
  }

  rotateKey(agentName: string, expectedRev?: number, tenant?: TenantStamp): B extends null ? RotateResult : Promise<RotateResult> {
    return this._wrap(
      () => this._rotateKey(agentName, expectedRev, tenant),
      () => Promise.resolve((this.backend as unknown as OnboardBackend).rotateKey(agentName, expectedRev, tenant)),
    ) as unknown as B extends null ? RotateResult : Promise<RotateResult>;
  }

  revokeKey(agentName: string, expectedRev?: number, tenant?: TenantStamp): B extends null ? RevokeKeyResult : Promise<RevokeKeyResult> {
    return this._wrap(
      () => this._revokeKey(agentName, expectedRev, tenant),
      () => Promise.resolve((this.backend as unknown as OnboardBackend).revokeKey(agentName, expectedRev, tenant)),
    ) as unknown as B extends null ? RevokeKeyResult : Promise<RevokeKeyResult>;
  }

  private _revokeKey(agentName: string, expectedRev?: number, tenant?: TenantStamp): RevokeKeyResult {
    const t = tenant ?? this.tenant;
    const card = this.findCard(agentName);
    if (!card) return { ok: false, reason: 'no-card' };
    const conflict = this._checkRev('revoke', agentName, card, expectedRev, t);
    if (!conflict.ok) return { ok: false, reason: 'version_conflict', rev: conflict.rev };
    card.apiKeyPlaintext = null;
    card.keyHash = undefined; // 吊销后哈希不再可用
    card.keyRevoked = true; // R5/R6 立即失效
    card.rev = (card.rev ?? 1) + 1;
    this._audit('revoke', { agent: card.agent_name, rev: card.rev }, t);
    return { ok: true };
  }

  /**
   * 一键全量接入：发现 → 打标 → 绑定默认值 → 测通（AC-003.4 / R8 / R9 / R10）。
   */
  oneClickOnboard(agents: DiscoverInput[], form: Form = 'desktop', tenant?: TenantStamp): Promise<OneClickResult> {
    if (this.backend) {
      return Promise.resolve((this.backend as unknown as OnboardBackend).oneClickOnboard(agents, form, tenant));
    }
    return this._oneClick(agents, form, tenant);
  }

  private async _oneClick(agents: DiscoverInput[], form: Form, tenant?: TenantStamp): Promise<OneClickResult> {
    const t = tenant ?? this.tenant;
    const result: AgentCard[] = [];
    for (const a of agents) {
      // R8 默认只读召回；P2 写须确认（未确认则禁写）
      const p2 = a.priority === 'P2';
      // 逐家计时：一次扫描回答多家的旧口径会把同一轮耗时抄给所有 Agent（UI 全显同一个数）。
      // 这里逐家探测、逐家记真实耗时；探测本身是安装痕迹查询，不代表 MCP 已连通。
      const probeStarted = Date.now();
      const probeResult: ProbeResult = this.probe
        ? ((await runProbe(this.probe, [a.name])).get(a.name)
          ?? { ok: false, reason: `探测未返回「${a.name}」的结果` })
        : { ok: false, reason: '未配置本机探测能力，无法验证连通（not_probed）' };
      const probeMs = Date.now() - probeStarted;
      // A29 重复发现 = 更新同一条（按归一化名匹配），不新建第二张卡片、不覆盖已有密钥/用户配置
      const existing = this.findCard(a.name);
      const card: AgentCard = existing ? { ...existing } : {
        agent_name: a.name,
        priority: a.priority,
        status: AgentStatus.CONFIGURED,
        tenantManual: false, // R1
        mcpTools: {
          // project_id 须与内核账本真实项目 ID 逐字一致（DEFAULT_PROJECT_ID='P1'，区分大小写）；
          // 写成小写 p1 会静默写/查一个不存在的项目。
          recall_memory: { project_id: 'P1', scene: 'default', mode: null }, // R2 带 project_id
          write_memory: { project_id: 'P1' },
          get_preferences: { user_id: 'u1' },
        },
        channels: { webhook: true, apiPull: true }, // R4 双通道至少一
        apiKeyPlaintext: null, // R5 脱敏
        circuit: 'CLOSED',
        tested: false,
        requestId: null,
        oneClick: {
          enabled: true,
          defaultReadOnly: true, // R8 默认只读召回
          p2Write: false, // R8 敏感写入默认关，P2 须用户确认后才开
          p2Confirm: !p2, // P2 未确认；P0/P1 视为已放行
          bindRevocable: true, // R9 可撤销
        },
        discover: { enabled: true, crossMachine: false }, // R10 限本机
        form,
      };
      // 发现结果更新（配置类字段保留用户已改的值）
      card.agent_name = existing?.agent_name ?? card.agent_name;
      card.priority = a.priority;
      card.tested = probeResult.ok;
      card.requestId = probeResult.ok ? rid() : null;
      card.lastTest = {
        ok: probeResult.ok, reason: probeResult.reason, at: Date.now(),
        durationMs: probeMs, probe: 'install',
      };
      card.rev = (card.rev ?? 0) + 1;
      if (!card.circuit) card.circuit = 'CLOSED';
      // B-02：卡片租户写入用请求级快照，避免异步探测期间被并发请求覆盖
      if (t?.enterprise_id) card.enterprise_id = t.enterprise_id;
      if (t?.team_id) card.team_id = t.team_id;
      // 真实探测通过 → CONNECTED；失败/无探测 → DEGRADED（不谎报已连通）
      card.status = transition(card.status, probeResult.ok ? 'TEST_PASS' : 'TEST_FAIL');
      this.cards.set(card.agent_name, card);
      this._audit('auto_bind', {
        agent: card.agent_name, signal: a.signal, form, priority: a.priority,
        op: existing ? 'duplicate_update' : 'create',
        status: card.status, result: probeResult.ok ? 'pass' : 'fail', reason: probeResult.reason,
        rev: card.rev, durationMs: probeMs, probe: 'install',
      }, t);
      result.push(card);
    }
    return { ok: true, cards: result };
  }

  /** 撤销自动绑定（R9 / 审计 unbound；A29 带并发版本校验） */
  revokeBind(agentName: string, expectedRev?: number, tenant?: TenantStamp): B extends null ? RevokeBindResult : Promise<RevokeBindResult> {
    return this._wrap(
      () => {
        const t = tenant ?? this.tenant;
        const card = this.findCard(agentName);
        if (!card) return { ok: false, reason: 'no-card' };
        const conflict = this._checkRev('unbound', agentName, card, expectedRev, t);
        if (!conflict.ok) return { ok: false, reason: 'version_conflict', rev: conflict.rev };
        const rev = card.rev ?? 1;
        // 删除真实登记键（大小写/空白不同也能删到）
        this.cards.delete(this.cardKeyOf(agentName) ?? agentName);
        this._audit('unbound', { agent: card.agent_name, rev }, t);
        return { ok: true };
      },
      () => Promise.resolve((this.backend as unknown as OnboardBackend).revokeBind(agentName, expectedRev, tenant)),
    ) as unknown as B extends null ? RevokeBindResult : Promise<RevokeBindResult>;
  }
}
