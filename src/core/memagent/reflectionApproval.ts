// S2-2（2026-12-08）：Reflect 写回审批（规格 G05 / §11 S2-2，复用 lifecycleApproval 的 HMAC 威胁模型）。
//
// 职责边界：只「签发一张可验签、单次消费、有时效的写回凭证 + 幂等账本」，不碰 reflections 本体
// 的写入（那是 S2-3 原子写回的职责）。本文件 = 纯判定 + 存储端口 + DDL + HMAC，不读库、不改状态。
//
// 五类拒绝（规格 §12.2）：
//   缺审批（签名/hash 不全）· 过期 · 已消费 · 改载荷（proposal_hash 或签名对不上）· 越权（他人/跨项目）。
// 幂等（§6.4 reflect_write_ledger）：同幂等键重放返回首次结果，不同载荷 → IDEMPOTENCY_CONFLICT。
//
// 纪律：
// 1) 消费与签发同库事务由 S2-3 保证；本文件只提供「原子占用」的端口方法（claimApproval），
//    调用方在同一事务里先 claim 再写 reflections，claim=false 一律拒绝写；
// 2) HMAC 覆盖「proposal_hash + subject + issued_at」，只改提案内容 → hash 变 → 验签失败；
// 3) 空值如实 null，不补默认。
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { ReflectionProposal } from './reflectionProposal.ts';

export const REFLECT_APPROVAL_ALG = 'hmac-sha256';
/** 规格 G05.3：有效期 15 分钟 */
export const REFLECT_APPROVAL_TTL_MS = 15 * 60 * 1000;

/** §6.4 reflect_approvals 的一行（列名与建表一一对应） */
export interface ReflectApprovalRecord {
  approval_id: string;
  proposal_hash: string;
  project_id: string;
  policy_version: string;
  /** persist_observation | refresh | supersede | revoke */
  action: string;
  subject: string;
  delegated_agent_id: string | null;
  /** 签发时冻结的提案载荷（JSON 串）；改载荷 → proposal_hash 变 → 验签失败 */
  payload_json: string;
  signature: string;
  issued_at: number;
  expires_at: number;
  consumed_at: number | null;
  consumed_by: string | null;
}

/** §6.4 reflect_write_ledger 的一行（幂等账本：同键重放零新增） */
export interface ReflectWriteLedgerRecord {
  idem_key: string;
  approval_id: string;
  reflection_id: string | null;
  request_id: string;
  /** 首次写入的结果快照（重放时原样返回，不重算） */
  result_json: string;
  created_at: number;
}

/** 审批存储端口（后端实现；未实现 = 该后端不支持审批写回，服务层如实降级） */
export interface ReflectApprovalStore {
  issueApproval(a: ReflectApprovalRecord): Promise<void>;
  getApproval(approval_id: string): Promise<ReflectApprovalRecord | null>;
  /**
   * S2-4：读侧列表（页面「查看提案」用；只含签发凭证元数据，不含 payload_json 全文）。
   * 缺省全量按 issued_at 倒序；filter.unconsumed 只回未消费行。
   */
  listApprovals(filter?: { project_id?: string; unconsumed?: boolean; limit?: number }): Promise<ReflectApprovalRecord[]>;
  /**
   * 原子占用：仅当「尚未消费」时把 consumed_at/consumed_by 置上并返回 true（SQLite 走
   * `UPDATE ... WHERE consumed_at IS NULL`，并发只有一个赢家）。已被占用返回 false。
   * 过期/越权/改载荷不在这里判——调用方先 judgeReflectApproval 再 claim，消费与写回同事务。
   */
  claimApproval(approval_id: string, consumed_by: string, now: number): Promise<boolean>;
  /** 幂等账本：同 idem_key 重放返回首次结果；没有则 null */
  getWriteResult(idem_key: string): Promise<ReflectWriteLedgerRecord | null>;
  /**
   * 验收 12.2 收口（2026-12-08）：按**审批号**查账本行（0/1 条）。
   * 用途只有一个——识别「已消费但没记账本」的孤儿审批：claim 与写库跨两张表，
   * 严格同事务做不到，只能靠「失败补偿 + 孤儿可查」兜底；页面据此如实提示，不假装一致。
   * 可选端口：未实现的后端返回 undefined，调用方按「无从判断」处理，不当作没有孤儿。
   */
  listWriteResultsByApproval?(approval_id: string): Promise<ReflectWriteLedgerRecord[]>;
  /** 记录一次写回结果（同键已存在则不覆盖，保首次结果） */
  recordWrite(rec: ReflectWriteLedgerRecord): Promise<void>;
  /**
   * 失败补偿：写回失败（saveReflection 抛错）时把 consumed_at 释放回 null，
   * 让审批可被重新消费——否则「claim 成功但写库失败」会白白烧掉一次审批。
   * 只在「本方持有占用」时释放：仅当 consumed_by === holder 才清，避免误释放已被他人消费的审批。
   */
  unclaimApproval(approval_id: string, holder: string, now: number): Promise<boolean>;
}

/** §6.4 两张表 + 索引；旧库启动即补，无需迁移脚本 */
export const REFLECT_APPROVAL_DDL = `
  CREATE TABLE IF NOT EXISTS reflect_approvals (
    approval_id        TEXT PRIMARY KEY,
    proposal_hash      TEXT NOT NULL,
    project_id         TEXT NOT NULL,
    policy_version     TEXT NOT NULL,
    action             TEXT NOT NULL,
    subject            TEXT NOT NULL,
    delegated_agent_id TEXT,
    payload_json       TEXT NOT NULL,
    signature          TEXT NOT NULL,
    issued_at          INTEGER NOT NULL,
    expires_at         INTEGER NOT NULL,
    consumed_at        INTEGER,
    consumed_by        TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_reflect_approvals_hash
    ON reflect_approvals (proposal_hash);
  CREATE TABLE IF NOT EXISTS reflect_write_ledger (
    idem_key         TEXT PRIMARY KEY,
    approval_id      TEXT NOT NULL,
    reflection_id    TEXT,
    request_id       TEXT NOT NULL,
    result_json      TEXT NOT NULL,
    created_at       INTEGER NOT NULL
  );
`;

/** 签名载荷：只含 hash + subject + issued_at；提案改内容 → hash 变 → 对不上（与 lifecycleApproval 同威胁模型） */
function approvalPayload(hash: string, subject: string, issuedAt: number): string {
  return `${REFLECT_APPROVAL_ALG}:${hash}:${subject}:${issuedAt}`;
}

/** 签发：对提案算 hash 并 HMAC，回填一张未消费的审批 */
export function signReflectApproval(
  proposal: ReflectionProposal,
  expectedHash: string,
  subject: string,
  now: number,
  key: string,
  extra: Partial<Pick<ReflectApprovalRecord, 'approval_id' | 'project_id' | 'policy_version' | 'action' | 'delegated_agent_id' | 'payload_json'>> = {},
): ReflectApprovalRecord {
  if (!key) throw new Error('审批签名密钥为空');
  if (!subject.trim()) throw new Error('审批主体不能为空');
  const hash = expectedHash;
  const signature = createHmac('sha256', key).update(approvalPayload(hash, subject, now)).digest('hex');
  return {
    approval_id: extra.approval_id ?? `apv_${hash.slice(0, 16)}`,
    proposal_hash: hash,
    project_id: extra.project_id ?? proposal.project_id,
    policy_version: extra.policy_version ?? proposal.policy_version,
    action: extra.action ?? 'persist_observation',
    subject,
    delegated_agent_id: extra.delegated_agent_id ?? null,
    payload_json: extra.payload_json ?? JSON.stringify({ proposal_id: proposal.proposal_id }),
    signature,
    issued_at: now,
    expires_at: now + REFLECT_APPROVAL_TTL_MS,
    consumed_at: null,
    consumed_by: null,
  };
}

export type ReflectApprovalVerdict =
  | { ok: true; record: ReflectApprovalRecord }
  | { ok: false; code: 'APPROVAL_INCOMPLETE' | 'APPROVAL_EXPIRED' | 'APPROVAL_CONSUMED'
    | 'PROPOSAL_HASH_MISMATCH' | 'APPROVAL_SIGNATURE_INVALID' | 'APPROVAL_FORBIDDEN'; reason: string };

/**
 * 五类拒绝（纯判定，便于单测）。expected_hash = 当下提案的 reflectionProposalHash；
 * expectedProject / expectedSubject 提供越权判定（跨项目 / 他人审批）。
 */
export function judgeReflectApproval(
  record: ReflectApprovalRecord | null,
  expected_hash: string,
  expected: { project_id: string; subject?: string },
  now: number,
  key: string,
): ReflectApprovalVerdict {
  if (!record) return { ok: false, code: 'APPROVAL_INCOMPLETE', reason: '缺少审批凭证' };
  // 改载荷：当下提案 hash 必须与签发时一致
  if (record.proposal_hash !== expected_hash) {
    return { ok: false, code: 'PROPOSAL_HASH_MISMATCH', reason: '提案载荷与签发时不一致（改载荷）' };
  }
  // 越权：跨项目 / 指定了主体但签发主体不符
  if (record.project_id !== expected.project_id) {
    return { ok: false, code: 'APPROVAL_FORBIDDEN', reason: '审批与目标项目不符（跨项目）' };
  }
  if (expected.subject && record.subject !== expected.subject) {
    return { ok: false, code: 'APPROVAL_FORBIDDEN', reason: '审批主体不符（他人审批）' };
  }
  // 过期
  if (now > record.expires_at) return { ok: false, code: 'APPROVAL_EXPIRED', reason: '审批已过期（15 分钟）' };
  // 已消费
  if (record.consumed_at !== null) return { ok: false, code: 'APPROVAL_CONSUMED', reason: '审批已消费，不可复用' };
  // 验签
  const sigBuf = createHmac('sha256', key).update(approvalPayload(record.proposal_hash, record.subject, record.issued_at)).digest();
  let actual: Buffer;
  try {
    actual = Buffer.from(record.signature, 'hex');
  } catch {
    return { ok: false, code: 'APPROVAL_SIGNATURE_INVALID', reason: '签名格式错误' };
  }
  if (actual.length !== sigBuf.length || !timingSafeEqual(actual, sigBuf)) {
    return { ok: false, code: 'APPROVAL_SIGNATURE_INVALID', reason: '签名校验失败' };
  }
  return { ok: true, record };
}
