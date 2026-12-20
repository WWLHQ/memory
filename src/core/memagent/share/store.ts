// 投影落盘与提交点。写顺序固定：
//   archive 快照 → 内容文件 → structured → JOURNAL → manifest.json（提交点）→ manifest.yaml → state
// 中途崩溃时 manifest 仍是旧 rev，读者看到旧 rev 完整套，不会读到半套。
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
} from 'node:fs';
import { dirname, join, normalize, relative, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { DATA_SUBDIRS } from '../../../shared/dataLayout.ts';
import { atomicWriteFileSync } from '../atomicFile.ts';
import {
  SHARE_SCHEMA,
  type ShareFileReceipt,
  type ShareJournalEvent,
  type ShareManifest,
  type ShareState,
} from './types.ts';

export const MANIFEST_FILE = 'manifest.json';
export const MANIFEST_YAML_FILE = 'manifest.yaml';
export const JOURNAL_FILE = 'JOURNAL.jsonl';

export function shareRoot(root: string): string {
  return join(normalize(root), DATA_SUBDIRS.exports, 'agent-memory-share');
}

export function sha256(text: string | Buffer): string {
  return createHash('sha256').update(text).digest('hex');
}

/** RISK-10：Windows 保留设备名（含带扩展名的 CON.md 形态） */
const WINDOWS_RESERVED_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;

/** 只允许相对路径；拒绝绝对路径、..、Windows 备用数据流（:）、保留设备名与尾随点/空格（RISK-09/10） */
export function assertSafeRel(rel: string): string {
  if (typeof rel !== 'string' || rel.includes('\0')) throw new Error(`非法投影路径：${String(rel)}`);
  const clean = normalize(rel);
  if (!clean || clean === '.' || clean.startsWith('..') || /^[A-Za-z]:/.test(clean)
    || clean.startsWith(sep) || clean.includes(`..${sep}`) || clean.startsWith('/')) {
    throw new Error(`非法投影路径：${rel}`);
  }
  for (const part of clean.split(/[\\/]+/)) {
    if (!part || part === '.' || part === '..' || part.includes(':')) throw new Error(`非法投影路径：${rel}`);
    if (/[. ]$/.test(part)) throw new Error(`非法投影路径：${rel}`);
    if (WINDOWS_RESERVED_RE.test(part)) throw new Error(`非法投影路径：${rel}`);
  }
  return clean;
}

export function ensureDirs(root: string): void {
  const base = shareRoot(root);
  for (const dir of [base, join(base, 'kb'), join(base, 'memory'), join(base, 'structured'), join(base, 'rewrite'), join(base, 'excluded'), join(base, 'archive')]) {
    mkdirSync(dir, { recursive: true });
  }
}

export function writeShareFile(
  root: string,
  rel: string,
  content: string,
  opts: { maxFileBytes: number; count?: number },
): ShareFileReceipt | { error: 'too_large'; bytes: number; path: string } {
  const safeRel = assertSafeRel(rel);
  const bytes = Buffer.byteLength(content, 'utf8');
  if (bytes > opts.maxFileBytes) return { error: 'too_large', bytes, path: safeRel };
  const abs = join(shareRoot(root), safeRel);
  mkdirSync(dirname(abs), { recursive: true });
  atomicWriteFileSync(abs, content);
  return {
    path: safeRel.split(sep).join('/'),
    bytes,
    sha256: sha256(content),
    ...(typeof opts.count === 'number' ? { count: opts.count } : {}),
  };
}

export function readShareFile(root: string, rel: string): string | null {
  const abs = join(shareRoot(root), assertSafeRel(rel));
  if (!existsSync(abs)) return null;
  try {
    return readFileSync(abs, 'utf8');
  } catch {
    return null;
  }
}

export function renderManifestYaml(m: ShareManifest): string {
  const lines: string[] = [
    `schema: ${m.schema}`,
    `rev: ${m.rev}`,
    `generated_at: ${m.generated_at}`,
    `generated_at_iso: "${m.generated_at_iso}"`,
    `source:`,
    `  memory_count: ${m.source.memory_count}`,
    `  selected: ${m.source.selected}`,
    `  audit_tail: ${m.source.audit_tail}`,
    `selection:`,
    `  excluded: ${m.selection.excluded}`,
    `  reasons:`,
    ...Object.entries(m.selection.reasons).map(([k, v]) => `    ${k}: ${v}`),
    `files:`,
    ...m.files.flatMap((f) => [
      `  - path: "${f.path}"`,
      `    bytes: ${f.bytes}`,
      `    sha256: "${f.sha256}"`,
      `    count: ${f.count ?? 0}`,
      `    mode: ${f.write_mode ?? 'generated'}`,
      `    stale: ${f.stale === true}`,
    ]),
    `degraded: [${m.degraded.map((d) => `"${d}"`).join(', ')}]`,
    `rules:`,
    `  applied_rev: ${m.rules.applied_rev ?? 'null'}`,
    `  targets: [${m.rules.targets.map((t) => `"${t}"`).join(', ')}]`,
    `gates:`,
    `  sanitize: ${m.gates.sanitize}`,
    `  secret_scan: ${m.gates.secret_scan}`,
    `  injection_scan: ${m.gates.injection_scan}`,
  ];
  return `${lines.join('\n')}\n`;
}

/** 提交点：先 json，再 yaml（yaml 失败不影响 json 的真源地位） */
export function commitManifest(root: string, m: ShareManifest): void {
  const base = shareRoot(root);
  mkdirSync(base, { recursive: true });
  atomicWriteFileSync(join(base, MANIFEST_FILE), `${JSON.stringify(m, null, 2)}\n`);
  try {
    atomicWriteFileSync(join(base, MANIFEST_YAML_FILE), renderManifestYaml(m));
  } catch {
    /* 镜像失败不阻塞：JSON 是机器真源 */
  }
}

export function readManifest(root: string): ShareManifest | null {
  const abs = join(shareRoot(root), MANIFEST_FILE);
  if (!existsSync(abs)) return null;
  try {
    const raw = JSON.parse(readFileSync(abs, 'utf8')) as ShareManifest;
    if (raw?.schema !== SHARE_SCHEMA.manifest || typeof raw.rev !== 'number') return null;
    return raw;
  } catch {
    return null;
  }
}

function copyTree(src: string, dest: string): void {
  if (!existsSync(src)) return;
  const st = statSync(src);
  if (st.isDirectory()) {
    mkdirSync(dest, { recursive: true });
    for (const name of readdirSync(src)) copyTree(join(src, name), join(dest, name));
    return;
  }
  mkdirSync(dirname(dest), { recursive: true });
  copyFileSync(src, dest);
}

/** 导出前把「当前已发布的一整套」快照到 archive/rev-<rev>/；同一 rev 只快照一次 */
export function snapshotRev(root: string, rev: number): string | null {
  if (!Number.isFinite(rev) || rev <= 0) return null;
  const base = shareRoot(root);
  const dest = join(base, 'archive', `rev-${rev}`);
  if (existsSync(dest)) return dest;
  if (!existsSync(join(base, MANIFEST_FILE))) return null;
  mkdirSync(dest, { recursive: true });
  for (const name of ['FACT.md', 'PROJECTS.md', 'USER.md', 'TOOLS.md', 'BOOTSTRAP.md', MANIFEST_FILE, MANIFEST_YAML_FILE]) {
    const src = join(base, name);
    if (existsSync(src)) copyFileSync(src, join(dest, name));
  }
  for (const dir of ['kb', 'memory', 'structured', 'rewrite', 'excluded']) {
    copyTree(join(base, dir), join(dest, dir));
  }
  return dest;
}

/** 只保留最近 keep 个 rev 快照；返回被删除的目录名 */
export function pruneArchive(root: string, keep: number): string[] {
  const dir = join(shareRoot(root), 'archive');
  if (!existsSync(dir)) return [];
  const revs = readdirSync(dir)
    .filter((n) => /^rev-\d+$/.test(n))
    .map((n) => ({ n, rev: Number(n.slice(4)) }))
    .sort((a, b) => a.rev - b.rev);
  const removed: string[] = [];
  for (const item of revs.slice(0, Math.max(0, revs.length - Math.max(1, keep)))) {
    rmSync(join(dir, item.n), { recursive: true, force: true });
    removed.push(item.n);
  }
  return removed;
}

export interface DriftReport {
  drifted: boolean;
  missing: string[];
  modified: string[];
}

/** 外部手改投影 → drifted；只告警，绝不自动吸收（防第二真源） */
export function detectDrift(root: string, state: ShareState): DriftReport {
  const missing: string[] = [];
  const modified: string[] = [];
  for (const [rel, expected] of Object.entries(state.files)) {
    const abs = join(shareRoot(root), assertSafeRel(rel));
    if (!existsSync(abs)) {
      missing.push(rel);
      continue;
    }
    try {
      if (sha256(readFileSync(abs)) !== expected.sha256) modified.push(rel);
    } catch {
      missing.push(rel);
    }
  }
  return { drifted: missing.length > 0 || modified.length > 0, missing, modified };
}

/** JOURNAL：一行一事件，只记 id/hash/计数，不记正文 */
export function appendJournal(root: string, event: ShareJournalEvent, maxBytes: number): void {
  const base = shareRoot(root);
  mkdirSync(base, { recursive: true });
  const file = join(base, JOURNAL_FILE);
  if (existsSync(file) && statSync(file).size >= maxBytes) {
    const archive = join(base, 'archive', `journal-${Date.now()}.jsonl`);
    mkdirSync(dirname(archive), { recursive: true });
    try {
      renameSync(file, archive);
    } catch {
      /* 轮转失败就继续追加，不阻塞导出 */
    }
  }
  const line = `${JSON.stringify(event)}\n`;
  appendFileSync(file, line, 'utf8');
}

/** 清掉不再生成的文件（kb/、memory/），archive 与 manifest 永不在此列 */
export function pruneGenerated(root: string, keepRel: ReadonlySet<string>): string[] {
  const base = shareRoot(root);
  const removed: string[] = [];
  for (const dir of ['kb', 'memory']) {
    const abs = join(base, dir);
    if (!existsSync(abs)) continue;
    for (const name of readdirSync(abs)) {
      const rel = `${dir}/${name}`;
      if (keepRel.has(rel)) continue;
      try {
        unlinkSync(join(abs, name));
        removed.push(rel);
      } catch {
        /* 被占用就下次再说，不半删 */
      }
    }
  }
  return removed;
}

/** 供 readShare 枚举：返回相对路径（不含 archive/structured） */
export function listReadableFiles(root: string): string[] {
  const base = shareRoot(root);
  const out: string[] = [];
  for (const name of ['BOOTSTRAP.md', 'FACT.md', 'PROJECTS.md', 'USER.md', 'TOOLS.md']) {
    if (existsSync(join(base, name))) out.push(name);
  }
  for (const dir of ['kb', 'memory']) {
    const abs = join(base, dir);
    if (!existsSync(abs)) continue;
    for (const name of readdirSync(abs).sort()) {
      if (name.endsWith('.md')) out.push(`${dir}/${name}`);
    }
  }
  return out;
}

export function relOf(root: string, abs: string): string {
  return relative(shareRoot(root), abs).split(sep).join('/');
}
