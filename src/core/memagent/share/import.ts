// 迁移包：校验 → 预演 → 回流。默认 dry_run；即使传 false 也要求显式 resolve。
// 安全：逐条过 guardItem；private / L0 / 未确认一律剔除，只写 reason 码。
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { Category } from '../types.ts';
import { isCategory } from '../types.ts';
import { exactKeyDigest } from '../dedup.ts';
import { guardItem } from './guard.ts';
import { assertSafeRel, sha256, shareRoot } from './store.ts';
import type { ShareDeps } from './index.ts';
import type {
  ShareErrorCode,
  ShareExcludeReason,
  ShareImportResult,
  ShareResolve,
} from './types.ts';

export const BUNDLE_SCHEMA = 'memagent.share.bundle.v1';

export interface BundleRecord {
  content: string;
  project_id: string;
  category: Category;
  mem_id?: string;
  sensitivity?: 'public' | 'team' | 'private';
  has_l0?: boolean;
  visibility?: 'private' | 'project' | 'team';
  confirmed?: boolean;
  created_at?: number;
}

export interface BundleManifest {
  schema: typeof BUNDLE_SCHEMA;
  rev: number;
  created_at: number;
  source: string;
  counts: { records: number; files: number };
}

export type BundleVerifyResult =
  | { ok: true; manifest: BundleManifest; files: string[] }
  | { ok: false; code: ShareErrorCode; message: string };

function readJson<T>(path: string): T | null {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T;
  } catch {
    return null;
  }
}

/** 逐文件校验 checksums.sha256；任一不符 → 零写入 */
export function verifyBundle(dir: string, requireChecksums = true): BundleVerifyResult {
  if (!existsSync(dir)) return { ok: false, code: 'E_SHARE_NOT_EXPORTED', message: `迁移包不存在：${dir}` };
  const manifest = readJson<BundleManifest>(join(dir, 'manifest.json'));
  if (!manifest || manifest.schema !== BUNDLE_SCHEMA) {
    return { ok: false, code: 'E_SHARE_CHECKSUM_MISMATCH', message: 'manifest.json 缺失或 schema 不符' };
  }
  const checksumPath = join(dir, 'checksums.sha256');
  if (!existsSync(checksumPath)) {
    return requireChecksums
      ? { ok: false, code: 'E_SHARE_CHECKSUM_MISMATCH', message: '缺少 checksums.sha256' }
      : { ok: true, manifest, files: [] };
  }
  const files: string[] = [];
  for (const line of readFileSync(checksumPath, 'utf8').split(/\r?\n/)) {
    const m = line.trim().match(/^([0-9a-f]{64})\s+\*?(.+)$/i);
    if (!m) continue;
    const [, expected, rel] = m;
    // RISK-09：校验路径同样过 assertSafeRel，恶意 checksums 里的 ../../.. 不得读包外文件。
    let safeRel: string;
    try {
      safeRel = assertSafeRel(rel);
    } catch {
      return { ok: false, code: 'E_SHARE_CHECKSUM_MISMATCH', message: `非法文件路径：${rel}` };
    }
    const abs = join(dir, safeRel);
    if (!existsSync(abs)) return { ok: false, code: 'E_SHARE_CHECKSUM_MISMATCH', message: `缺少文件：${rel}` };
    if (sha256(readFileSync(abs)) !== expected.toLowerCase()) {
      return { ok: false, code: 'E_SHARE_CHECKSUM_MISMATCH', message: `校验失败：${rel}` };
    }
    files.push(rel);
  }
  if (requireChecksums && files.length === 0) {
    return { ok: false, code: 'E_SHARE_CHECKSUM_MISMATCH', message: 'checksums.sha256 为空' };
  }
  return { ok: true, manifest, files };
}

function readRecords(dir: string): BundleRecord[] {
  const path = join(dir, 'records', 'records.jsonl');
  if (!existsSync(path)) return [];
  const out: BundleRecord[] = [];
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const raw = JSON.parse(trimmed) as Record<string, unknown>;
      if (typeof raw.content !== 'string' || typeof raw.project_id !== 'string') continue;
      if (!isCategory(raw.category)) continue;
      out.push({
        content: raw.content,
        project_id: raw.project_id,
        category: raw.category,
        ...(typeof raw.mem_id === 'string' ? { mem_id: raw.mem_id } : {}),
        ...(raw.sensitivity === 'private' || raw.sensitivity === 'public' || raw.sensitivity === 'team'
          ? { sensitivity: raw.sensitivity }
          : {}),
        ...(raw.has_l0 === true ? { has_l0: true } : {}),
        ...(raw.visibility === 'private' || raw.visibility === 'project' || raw.visibility === 'team'
          ? { visibility: raw.visibility }
          : {}),
        ...(raw.confirmed === true ? { confirmed: true } : {}),
        ...(raw.confirmed === false ? { confirmed: false } : {}),
        ...(typeof raw.created_at === 'number' ? { created_at: raw.created_at } : {}),
      });
    } catch {
      /* 坏行跳过，不半导入 */
    }
  }
  return out;
}

export interface ImportPlan {
  ok: boolean;
  accepted: Array<{ record: BundleRecord; text: string; digest: string }>;
  deduped: number;
  conflicts: number;
  conflict_ids: string[];
  excluded: Partial<Record<ShareExcludeReason, number>>;
  error?: { code: ShareErrorCode; message: string };
}

/** 预演：返回「进 N / 剔 M / 冲 C」，零写入。
 *  冲突定义：同 mem_id、不同内容（内核无用户自定义 key，不猜语义键）。
 *  resolve 缺省时冲突既不进也不剔，留给人在真导入前决定。 */
export async function planImport(
  dir: string,
  d: ShareDeps,
  resolve?: ShareResolve,
): Promise<ImportPlan> {
  const verified = verifyBundle(dir, d.config?.import.require_checksums ?? true);
  if (!verified.ok) return { ok: false, accepted: [], deduped: 0, conflicts: 0, conflict_ids: [], excluded: {}, error: { code: verified.code, message: verified.message } };

  const existing = d.storage ? await d.storage.listMemories({}) : [];
  const digests = new Set(existing.map((m) => exactKeyDigest(m.content)));
  const byMemId = new Map(existing.map((m) => [m.mem_id, m]));
  const accepted: ImportPlan['accepted'] = [];
  const excluded: Partial<Record<ShareExcludeReason, number>> = {};
  const conflictIds: string[] = [];
  let deduped = 0;

  for (const record of readRecords(dir)) {
    if (record.has_l0 === true || record.sensitivity === 'private' || record.visibility === 'private') {
      const reason: ShareExcludeReason = record.has_l0 === true ? 'l0' : 'sensitivity_private';
      excluded[reason] = (excluded[reason] ?? 0) + 1;
      continue;
    }
    if (record.confirmed === false) {
      excluded.unconfirmed = (excluded.unconfirmed ?? 0) + 1;
      continue;
    }
    const g = guardItem(record.content);
    if (!g.ok) {
      const reason: ShareExcludeReason = g.code === 'E_SHARE_INJECTION_BLOCKED' ? 'unconfirmed' : 'sensitivity_private';
      excluded[reason] = (excluded[reason] ?? 0) + 1;
      continue;
    }
    const digest = exactKeyDigest(g.text);
    if (digests.has(digest)) {
      deduped += 1;
      continue;
    }
    if (record.mem_id) {
      const local = byMemId.get(record.mem_id);
      if (local && exactKeyDigest(local.content) !== digest) {
        conflictIds.push(record.mem_id);
        if (resolve !== 'overwrite') continue;
      }
    }
    digests.add(digest);
    accepted.push({ record, text: g.text, digest });
  }

  return { ok: true, accepted, deduped, conflicts: conflictIds.length, conflict_ids: conflictIds, excluded };
}

export async function applyImport(
  dir: string,
  d: ShareDeps,
  o: { dryRun: boolean; resolve?: ShareResolve },
): Promise<ShareImportResult> {
  if (!(d.config?.import.enabled ?? false)) {
    return {
      ok: false, dry_run: o.dryRun, accepted: 0, deduped: 0, rejected: 0, conflicts: 0, excluded: {},
      error: { code: 'E_SHARE_IMPORT_DISABLED', message: '导入未启用（share-config.json import.enabled=false）' },
    };
  }
  const plan = await planImport(dir, d, o.resolve);
  if (!plan.ok) {
    return {
      ok: false, dry_run: o.dryRun, accepted: 0, deduped: 0, rejected: 0, conflicts: 0, excluded: {},
      error: plan.error,
    };
  }
  const rejected = Object.values(plan.excluded).reduce((a, b) => a + (b ?? 0), 0);

  if (o.dryRun) {
    return {
      ok: true, dry_run: true, accepted: plan.accepted.length, deduped: plan.deduped,
      rejected, conflicts: plan.conflicts, excluded: plan.excluded,
    };
  }
  if (plan.conflicts > 0 && !o.resolve) {
    return {
      ok: false, dry_run: false, accepted: 0, deduped: plan.deduped, rejected, conflicts: plan.conflicts,
      excluded: plan.excluded,
      error: { code: 'E_SHARE_CONFLICT', message: `检测到 ${plan.conflicts} 条同 mem_id 不同内容，请显式 resolve=keep_local|overwrite` },
    };
  }
  if (!d.write) {
    return {
      ok: false, dry_run: false, accepted: 0, deduped: plan.deduped, rejected, conflicts: 0, excluded: plan.excluded,
      error: { code: 'E_SHARE_SCOPE_DENIED', message: '当前通道没有写入能力（请在桌面端执行导入）' },
    };
  }

  let accepted = 0;
  for (const item of plan.accepted) {
    await d.write({
      content: item.text,
      project_id: item.record.project_id,
      category: item.record.category === 'decision' ? 'decision' : item.record.category === 'preference' ? 'preference' : 'fact',
      source: 'share',
      origin: 'share',
      share_rev: 0,
    });
    accepted += 1;
  }

  if (d.storage) {
    try {
      await d.storage.appendAudit({
        request_id: `req_share_import_${Date.now()}`,
        action: 'share_import',
        ts: Date.now(),
        detail: { bundle: basename(dir), accepted, skipped: plan.deduped, excluded: rejected },
      });
    } catch {
      /* 审计失败不阻断 */
    }
    if (plan.conflicts > 0) {
      try {
        await d.storage.appendAudit({
          request_id: `req_share_conflict_${Date.now()}`,
          action: 'share_conflict',
          ts: Date.now(),
          detail: { bundle: basename(dir), conflicts: plan.conflicts, ids: plan.conflict_ids.slice(0, 20) },
        });
      } catch {
        /* 审计失败不阻断 */
      }
    }
  }

  return {
    ok: true, dry_run: false, accepted, deduped: plan.deduped, rejected, conflicts: plan.conflicts, excluded: plan.excluded,
  };
}

/** 生成迁移包：树快照 + 结构化记录 + MIGRATION.md + checksums */
export async function createMigrationBundle(d: ShareDeps, outDir: string): Promise<{ ok: boolean; files: number; error?: string }> {
  const source = shareRoot(d.root);
  if (!existsSync(join(source, 'manifest.json'))) {
    return { ok: false, files: 0, error: '尚无投影：请先导出一次' };
  }
  mkdirSync(join(outDir, 'records'), { recursive: true });
  mkdirSync(join(outDir, 'tree'), { recursive: true });

  const files: string[] = [];
  const copy = (rel: string) => {
    const src = join(source, rel);
    if (!existsSync(src) || statSync(src).isDirectory()) return;
    const dest = join(outDir, rel);
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(src, dest);
    files.push(rel.split('\\').join('/'));
  };
  for (const rel of ['FACT.md', 'PROJECTS.md', 'USER.md', 'TOOLS.md', 'BOOTSTRAP.md']) copy(rel);
  for (const dir of ['kb', 'memory', 'structured', 'rewrite', 'excluded']) {
    const abs = join(source, dir);
    if (!existsSync(abs)) continue;
    for (const name of readdirSync(abs)) copy(`${dir}/${name}`);
  }

  const mems = d.storage ? await d.storage.listMemories({}) : [];
  const lines: string[] = [];
  for (const m of mems) {
    if (m.has_l0 === true || m.sensitivity === 'private') continue;
    const g = guardItem(m.content);
    if (!g.ok) continue;
    lines.push(JSON.stringify({
      mem_id: m.mem_id, project_id: m.project_id, category: m.category, content: g.text,
      ...(m.sensitivity ? { sensitivity: m.sensitivity } : {}),
    }));
  }
  const recordsRel = 'records/records.jsonl';
  writeFileSync(join(outDir, recordsRel), `${lines.join('\n')}\n`, 'utf8');
  files.push(recordsRel);

  const manifest = {
    schema: BUNDLE_SCHEMA,
    rev: 1,
    created_at: Date.now(),
    source: 'agent-memory-share',
    counts: { records: lines.length, files: files.length },
  };
  writeFileSync(join(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  writeFileSync(
    join(outDir, 'MIGRATION.md'),
    `# 迁移包\n\n- 来源：agent-memory-share\n- 记录：${lines.length}\n- 文件：${files.length}\n\n`
    + `## 能迁\n\n已确认、非私密、无 L0 密文的记忆与投影文件。\n\n`
    + `## 不能迁\n\nSOUL.md / IDENTITY.md 正文、BOOT.md / HEARTBEAT.md / state/、私密会话、L0 密文。\n\n`
    + `## 回滚\n\n导入默认 dry_run；真导入前先备份记忆库。\n`,
    'utf8',
  );
  files.push('manifest.json', 'MIGRATION.md');

  const checksums = files
    .map((rel) => `${sha256(readFileSync(join(outDir, rel)))}  ${rel}`)
    .join('\n');
  writeFileSync(join(outDir, 'checksums.sha256'), `${checksums}\n`, 'utf8');

  return { ok: true, files: files.length + 1 };
}
