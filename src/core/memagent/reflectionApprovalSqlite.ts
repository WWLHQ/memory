// S2-2（2026-12-08）：Reflect 写回审批的 SQLite 实现（规格 §6.4 两张表）。
//
// 与 reflectionDerivedSqlite 同结构：只暴露端口，建表由 SqliteStorage 统一执行。
// 两条纪律（测试钉住）：
// 1) 原子消费：`UPDATE ... WHERE consumed_at IS NULL`，并发只有一个赢家；
// 2) 幂等账本：同 idem_key 已存在则不覆盖，保首次结果（重放零新增）。
import type { DatabaseSync } from 'node:sqlite';
import type { ReflectApprovalRecord, ReflectApprovalStore, ReflectWriteLedgerRecord } from './reflectionApproval.ts';

interface ApprovalRow {
  approval_id: string; proposal_hash: string; project_id: string; policy_version: string;
  action: string; subject: string; delegated_agent_id: string | null;
  payload_json: string; signature: string;
  issued_at: number; expires_at: number;
  consumed_at: number | null; consumed_by: string | null;
}

interface LedgerRow {
  idem_key: string; approval_id: string; reflection_id: string | null;
  request_id: string; result_json: string; created_at: number;
}

export class SqliteReflectApprovalStore implements ReflectApprovalStore {
  constructor(private readonly db: DatabaseSync) {}

  private toRecord(row: ApprovalRow): ReflectApprovalRecord {
    return { ...row };
  }

  async issueApproval(a: ReflectApprovalRecord): Promise<void> {
    this.db.prepare(`
      INSERT INTO reflect_approvals
        (approval_id, proposal_hash, project_id, policy_version, action, subject, delegated_agent_id,
         payload_json, signature, issued_at, expires_at, consumed_at, consumed_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(approval_id) DO NOTHING
    `).run(
      a.approval_id, a.proposal_hash, a.project_id, a.policy_version, a.action, a.subject,
      a.delegated_agent_id, a.payload_json, a.signature, a.issued_at, a.expires_at,
      a.consumed_at, a.consumed_by,
    );
  }

  async getApproval(approval_id: string): Promise<ReflectApprovalRecord | null> {
    const row = this.db.prepare('SELECT * FROM reflect_approvals WHERE approval_id = ?')
      .get(approval_id) as ApprovalRow | undefined;
    return row ? this.toRecord(row) : null;
  }

  /** S2-4：页面提案列表读口。只回凭证元数据；unconsumed = 只回未消费（可被审批/执行的）行。 */
  async listApprovals(filter: { project_id?: string; unconsumed?: boolean; limit?: number } = {}): Promise<ReflectApprovalRecord[]> {
    const clauses: string[] = [];
    const args: Array<string | number> = [];
    if (filter.project_id !== undefined) { clauses.push('project_id = ?'); args.push(filter.project_id); }
    if (filter.unconsumed) clauses.push('consumed_at IS NULL');
    const where = clauses.length ? ` WHERE ${clauses.join(' AND ')}` : '';
    const limit = Math.max(0, Math.floor(filter.limit ?? 50));
    const sql = `SELECT * FROM reflect_approvals${where} ORDER BY issued_at DESC LIMIT ?`;
    const rows = this.db.prepare(sql).all(...args, limit) as unknown as ApprovalRow[];
    return rows.map((row) => this.toRecord(row));
  }

  async claimApproval(approval_id: string, consumed_by: string, now: number): Promise<boolean> {
    const res = this.db.prepare(`
      UPDATE reflect_approvals SET consumed_at = ?, consumed_by = ?
      WHERE approval_id = ? AND consumed_at IS NULL
    `).run(now, consumed_by, approval_id);
    return Number(res.changes) === 1;
  }

  async getWriteResult(idem_key: string): Promise<ReflectWriteLedgerRecord | null> {
    const row = this.db.prepare('SELECT * FROM reflect_write_ledger WHERE idem_key = ?')
      .get(idem_key) as LedgerRow | undefined;
    return row ? { ...row } : null;
  }

  /** 验收 12.2：按审批号查账本（识别「已消费但没写成」的孤儿审批） */
  async listWriteResultsByApproval(approval_id: string): Promise<ReflectWriteLedgerRecord[]> {
    const rows = this.db.prepare(`
      SELECT * FROM reflect_write_ledger WHERE approval_id = ? ORDER BY created_at DESC LIMIT 5
    `).all(approval_id) as unknown as LedgerRow[];
    return rows.map((row) => ({ ...row }));
  }

  async recordWrite(rec: ReflectWriteLedgerRecord): Promise<void> {
    this.db.prepare(`
      INSERT INTO reflect_write_ledger
        (idem_key, approval_id, reflection_id, request_id, result_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(idem_key) DO NOTHING
    `).run(rec.idem_key, rec.approval_id, rec.reflection_id, rec.request_id, rec.result_json, rec.created_at);
  }

  async unclaimApproval(approval_id: string, holder: string, _now: number): Promise<boolean> {
    // 失败补偿：仅当「本 holder 持有占用」时释放回 null，避免误释放他人已消费的审批。
    const res = this.db.prepare(`
      UPDATE reflect_approvals SET consumed_at = NULL, consumed_by = NULL
      WHERE approval_id = ? AND consumed_at IS NOT NULL AND consumed_by = ?
    `).run(approval_id, holder);
    return Number(res.changes) === 1;
  }
}
