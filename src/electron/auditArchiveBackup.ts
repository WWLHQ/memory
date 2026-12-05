// 职责：审计归档备份清单。归档跟 ledgerDir 走，只复制普通文件，不递归/不跟随符号链接。
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

export interface AuditArchiveSource {
  src: string;
  /** 相对备份根的稳定逻辑名（含 audit-archive/） */
  name: string;
}

export function listAuditArchiveSources(auditPath: string): AuditArchiveSource[] {
  const dir = join(dirname(auditPath), 'audit-archive');
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile())
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((e) => ({ src: join(dir, e.name), name: join('audit-archive', e.name) }));
}
