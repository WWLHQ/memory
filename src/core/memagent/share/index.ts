// 共享投影门面：status / export / read / write / import。
// 纪律：
//   · 只读投影目录，绝不把投影当输入（导入走显式 bundle）；
//   · enabled=false → 零目录、零文件、零审计；
//   · share_read 不调用召回、不建索引、不写 recall 审计。
import type { Memory, ProjectRecord, StorageBackend } from '../types.ts';
import type { ScopeAccount } from '../mcpAuth.ts';
import { exactKeyDigest } from '../dedup.ts';
import { ulid } from '../ulid.ts';
import { guardFile, guardItem } from './guard.ts';
import { decideMemory } from './policy.ts';
import { deriveEpisodes, deriveFacts, deriveKb, derivePrefs, deriveProjects, deriveTools } from './derive.ts';
import {
  renderBootstrapMd,
  renderEpisodicMd,
  renderExcludedMd,
  renderExpiredMd,
  renderFactMd,
  renderKbMd,
  renderProjectsMd,
  renderRewriteBriefs,
  renderStructured,
  renderToolsMd,
  renderUserMd,
  safeProjectFile,
  type RenderInput,
} from './render.ts';
import {
  appendJournal,
  commitManifest,
  detectDrift,
  ensureDirs,
  listReadableFiles,
  pruneArchive,
  pruneGenerated,
  readManifest,
  readShareFile,
  sha256,
  shareRoot,
  snapshotRev,
  writeShareFile,
} from './store.ts';
import { loadShareConfig, saveShareConfig } from './config.ts';
import { applyImport } from './import.ts';
import { emptyShareState, loadShareState, saveShareState } from './state.ts';
import {
  SHARE_LIMITS,
  SHARE_SCHEMA,
  type EpisodeDay,
  type EpisodeEntry,
  type KbEntry,
  type ShareConfig,
  type ShareErrorCode,
  type ShareExcludeReason,
  type ShareExportResult,
  type ShareFileReceipt,
  type ShareImportResult,
  type ShareManifest,
  type SharePersonalSource,
  type ShareReadResult,
  type ShareSessionSource,
  type ShareStatus,
  type ShareWriteArgs,
  type ShareWriteResult,
  type PrefEntry,
} from './types.ts';

export interface ShareWriteInput {
  content: string;
  project_id: string;
  category: 'fact' | 'decision' | 'preference';
  source: 'share';
  origin: 'share';
  share_rev: number;
}

export interface ShareDeps {
  root: string;
  storage?: StorageBackend;
  account?: ScopeAccount;
  /** 缺省从 share-config.json 读；主进程可传内存配置避免重复读盘 */
  config?: ShareConfig;
  now?: () => number;
  /** 仅主进程注入；MCP 侧为 undefined → USER.md 降级 */
  personal?: SharePersonalSource[];
  /** 可选：会话摘要（主进程从 SessionStore 映射） */
  sessions?: ShareSessionSource[];
  /** 真写入口：MCP 侧用 MemoryAgent.write；测试注入桩 */
  write?: (input: ShareWriteInput) => Promise<{ mem_id?: string; status?: string }>;
  /** 规则目标（绝对路径），仅桌面端配置 */
  rulesTargets?: string[];
}

type Deps = ShareDeps;

function nowOf(d: Deps): number {
  return d.now ? d.now() : Date.now();
}

function configOf(d: Deps): ShareConfig {
  return d.config ?? loadShareConfig(d.root).config;
}

function inScope(account: ScopeAccount | undefined, projectId: string): boolean {
  if (!account || account.is_admin) return true;
  const scope = account.scope_project_ids ?? [];
  return scope.length === 0 || scope.includes(projectId);
}

async function audit(
  d: Deps,
  action: 'share_read' | 'share_export' | 'share_write' | 'share_import' | 'share_conflict' | 'share_bootstrap',
  detail: Record<string, unknown>,
  projectId?: string,
): Promise<void> {
  if (!d.storage) return;
  try {
    await d.storage.appendAudit({
      request_id: `req_share_${ulid()}`,
      action,
      ts: nowOf(d),
      ...(projectId ? { project_id: projectId } : {}),
      ...(d.account ? { user_id: d.account.user_id, enterprise_id: d.account.enterprise_id, team_id: d.account.team_id } : {}),
      detail,
    });
  } catch {
    /* 审计失败不阻断业务 */
  }
}

function bumpReasons(target: Partial<Record<ShareExcludeReason, number>>, reason: ShareExcludeReason): void {
  target[reason] = (target[reason] ?? 0) + 1;
}

interface GuardedList<T> {
  kept: T[];
  blocked: number;
  injectionBlocked: number;
  total: number;
}

function guardList<T>(items: readonly T[], textOf: (item: T) => string): GuardedList<T> {
  const result = guardFile(items.map(textOf));
  const blocked = new Set(result.blocked.map((b) => b.index));
  return {
    kept: items.filter((_, idx) => !blocked.has(idx)),
    blocked: result.blockedCount,
    injectionBlocked: result.injectionBlocked,
    total: result.total,
  };
}

function degraded(ratio: number, total: number): boolean {
  return total > 0 && ratio > SHARE_LIMITS.injectionDegradeRatio;
}

function isoNow(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}+08:00`;
}

interface ExportPlan {
  rev: number;
  files: Map<string, string>;
  counts: Map<string, number>;
  receipts: ShareFileReceipt[];
  degradedFiles: string[];
  excluded: Partial<Record<ShareExcludeReason, number>>;
  memoryCount: number;
  selected: number;
  statsOnly: Set<string>;
  expired: string[];
}

async function planExport(d: Deps, cfg: ShareConfig, now: number, mode: 'full' | 'incremental'): Promise<ExportPlan> {
  const mems = d.storage ? await d.storage.listMemories({}) : [];
  const projects: ProjectRecord[] = d.storage ? await d.storage.listProjects({}) : [];
  const excluded: Partial<Record<ShareExcludeReason, number>> = {};
  const accepted: Memory[] = [];
  const expired: string[] = [];

  for (const m of mems) {
    if (!inScope(d.account, m.project_id)) {
      bumpReasons(excluded, 'disabled');
      continue;
    }
    const target = m.category === 'fact' ? 'fact' : 'kb';
    const decision = decideMemory(m, { now, minStabilityDays: SHARE_LIMITS.factMinStabilityDays, target });
    if (!decision.include) {
      if (decision.reason === 'expired' && m.category === 'fact') {
        const g = guardItem(m.content);
        if (g.ok) expired.push(g.text);
      }
      bumpReasons(excluded, decision.reason);
      continue;
    }
    const g = guardItem(m.content);
    if (!g.ok) {
      bumpReasons(excluded, g.code === 'E_SHARE_INJECTION_BLOCKED' ? 'unconfirmed' : 'sensitivity_private');
      continue;
    }
    accepted.push({ ...m, content: g.text });
  }

  const factItems = deriveFacts(accepted, now);
  const factGuard = guardList(factItems, (f) => f.text);
  const facts = factGuard.kept;

  const allKb = deriveKb(accepted);
  const kb = new Map<string, KbEntry[]>();
  let kbInjection = 0;
  let kbTotal = 0;
  for (const [pid, list] of allKb) {
    const g = guardList(list, (e) => e.text);
    kbInjection += g.injectionBlocked;
    kbTotal += g.total;
    if (g.kept.length > 0) kb.set(pid, g.kept);
  }

  const toolsGuard = guardList(deriveTools(accepted), (t) => t.text);
  const projectsList = deriveProjects(projects, accepted);

  const prefsRaw = derivePrefs(d.personal ?? []);
  const prefsGuard = guardList(prefsRaw, (p) => p.text);
  const prefs: PrefEntry[] = prefsGuard.kept;

  const episodes: EpisodeDay[] = [];
  let episodeInjection = 0;
  let episodeTotal = 0;
  for (const day of deriveEpisodes(d.sessions ?? [], {
    days: cfg.retention.episodic_days,
    now,
    maxPerDay: cfg.limits.max_episodes_per_day,
  })) {
    const safeEntries: EpisodeEntry[] = [];
    for (const e of day.entries) {
      const fields = [e.goal, ...e.decisions, ...e.pitfalls, ...e.next_actions].filter(Boolean);
      const g = guardFile(fields);
      episodeTotal += g.total;
      episodeInjection += g.injectionBlocked;
      if (g.blockedCount === 0) safeEntries.push(e);
    }
    if (safeEntries.length > 0) episodes.push({ date: day.date, entries: safeEntries });
  }

  const sample: RenderInput = {
    rev: 0,
    generatedAt: now,
    facts,
    projects: projectsList,
    prefs,
    episodes,
    kb,
    tools: toolsGuard.kept,
    excluded,
  };

  const degradedFiles: string[] = [];
  if (!d.personal) degradedFiles.push('USER.md');

  const statsOnly = new Set<string>();
  if (degraded(factGuard.injectionBlocked / Math.max(1, factGuard.total), 1)) statsOnly.add('FACT.md');
  if (degraded(kbInjection / Math.max(1, kbTotal), 1)) {
    for (const pid of kb.keys()) statsOnly.add(`kb/${pid}.md`);
  }
  if (degraded(episodeInjection / Math.max(1, episodeTotal), 1)) {
    for (const e of episodes) statsOnly.add(`memory/${e.date}.md`);
  }

  const prev = loadShareState(d.root);
  const manifest = readManifest(d.root);
  const rev = Math.max(prev?.rev ?? 0, manifest?.rev ?? 0) + 1;

  const input: RenderInput = { ...sample, rev, statsOnly };
  const files = new Map<string, string>();
  const counts = new Map<string, number>();

  files.set('BOOTSTRAP.md', renderBootstrapMd(rev));
  files.set('FACT.md', renderFactMd(input));
  counts.set('FACT.md', facts.length);
  files.set('PROJECTS.md', renderProjectsMd(input));
  counts.set('PROJECTS.md', projectsList.length);
  files.set('USER.md', renderUserMd(input));
  counts.set('USER.md', prefs.length);
  files.set('TOOLS.md', renderToolsMd(input));
  counts.set('TOOLS.md', toolsGuard.kept.length);
  for (const [pid, entries] of kb) {
    const rel = safeProjectFile(pid);
    files.set(rel, renderKbMd(pid, entries, input));
    counts.set(rel, entries.length);
  }
  for (const day of episodes) {
    const rel = `memory/${day.date}.md`;
    files.set(rel, renderEpisodicMd(day));
    counts.set(rel, day.entries.length);
  }
  const structured = renderStructured(input);
  for (const [kind, body] of Object.entries(structured)) {
    files.set(`structured/${kind}.json`, body);
    const parsed = JSON.parse(body) as { items?: unknown[] };
    counts.set(`structured/${kind}.json`, Array.isArray(parsed.items) ? parsed.items.length : 0);
  }
  const briefs = renderRewriteBriefs(input);
  files.set('rewrite/SOUL.brief.md', briefs.soul);
  files.set('rewrite/IDENTITY.brief.md', briefs.identity);
  files.set('excluded/excluded.md', renderExcludedMd(input));
  counts.set('excluded/excluded.md', Object.values(excluded).reduce((a, b) => a + (b ?? 0), 0));
  files.set(
    'excluded/excluded.json',
    `${JSON.stringify({
      schema: 'memagent.share.excluded.v1',
      generated_at: now,
      total: Object.values(excluded).reduce((a, b) => a + (b ?? 0), 0),
      reasons: excluded,
    }, null, 2)}\n`,
  );
  if (expired.length > 0) {
    files.set('archive/facts-expired.md', renderExpiredMd(expired, now));
    counts.set('archive/facts-expired.md', expired.length);
  }

  const prevFiles = prev?.files ?? {};
  const receipts: ShareFileReceipt[] = [...files.entries()].map(([path, content]) => ({
    path,
    bytes: Buffer.byteLength(content, 'utf8'),
    sha256: sha256(content),
    count: counts.get(path) ?? 0,
    stale: mode === 'incremental' && prevFiles[path]?.sha256 === sha256(content),
  }));

  return {
    rev,
    files,
    counts,
    receipts,
    degradedFiles,
    excluded,
    memoryCount: mems.length,
    selected: accepted.length,
    statsOnly,
    expired,
  };
}

export async function getShareStatus(d: Deps, o: { audit?: boolean } = {}): Promise<ShareStatus> {
  const cfg = configOf(d);
  const root = shareRoot(d.root);
  const manifest = readManifest(d.root);
  const state = loadShareState(d.root);
  const drift = state ? detectDrift(d.root, state) : { drifted: false };
  const status: ShareStatus = {
    enabled: cfg.enabled,
    root,
    rev: manifest?.rev ?? state?.rev ?? null,
    last_export_at: state?.last_export_at ?? null,
    last_mode: state?.last_mode ?? null,
    degraded: manifest?.degraded ?? [],
    drifted: drift.drifted,
    last_error: state?.last_error ?? null,
    excluded: manifest?.selection.reasons ?? {},
    files: manifest?.files ?? [],
  };
  if (o.audit) {
    await audit(d, 'share_read', {
      rev: status.rev, files: status.files.map((f) => f.path), chars: 0, source: 'status',
    });
  }
  return status;
}

export async function exportShare(
  d: Deps,
  o: { mode: 'full' | 'incremental'; dryRun?: boolean },
): Promise<ShareExportResult> {
  const started = Date.now();
  const cfg = configOf(d);
  if (!cfg.enabled) {
    return {
      ok: false, rev: 0, mode: o.mode, dry_run: o.dryRun === true, changed: [], unchanged: [],
      bytes: 0, ms: 0, degraded: [],
      error: { code: 'E_SHARE_DISABLED', message: '共享未启用：请先在参数页打开「跨 Agent 共享」' },
    };
  }
  const now = nowOf(d);
  const plan = await planExport(d, cfg, now, o.mode);

  const totalBytes = [...plan.files.values()].reduce((sum, s) => sum + Buffer.byteLength(s, 'utf8'), 0);
  if (totalBytes > cfg.limits.max_total_bytes) {
    return {
      ok: false, rev: plan.rev, mode: o.mode, dry_run: o.dryRun === true, changed: [], unchanged: [],
      bytes: totalBytes, ms: Date.now() - started, degraded: plan.degradedFiles,
      error: { code: 'E_SHARE_BUDGET_EXCEEDED', message: `投影总量 ${totalBytes}B 超过上限 ${cfg.limits.max_total_bytes}B` },
    };
  }
  const oversized = [...plan.files.entries()].find(([, s]) => Buffer.byteLength(s, 'utf8') > cfg.limits.max_file_bytes);
  if (oversized) {
    return {
      ok: false, rev: plan.rev, mode: o.mode, dry_run: o.dryRun === true, changed: [], unchanged: [],
      bytes: totalBytes, ms: Date.now() - started, degraded: plan.degradedFiles,
      error: { code: 'E_SHARE_BUDGET_EXCEEDED', message: `文件 ${oversized[0]} 超过单文件上限 ${cfg.limits.max_file_bytes}B` },
    };
  }

  const prev = loadShareState(d.root);
  const prevFiles = prev?.files ?? {};
  const changed = plan.receipts.filter((r) => prevFiles[r.path]?.sha256 !== r.sha256);
  const unchanged = plan.receipts.filter((r) => prevFiles[r.path]?.sha256 === r.sha256).map((r) => r.path);

  if (o.dryRun) {
    return {
      ok: true, rev: plan.rev, mode: o.mode, dry_run: true,
      changed, unchanged, bytes: totalBytes, ms: Date.now() - started, degraded: plan.degradedFiles,
    };
  }

  ensureDirs(d.root);
  const prevRev = Math.max(prev?.rev ?? 0, readManifest(d.root)?.rev ?? 0);
  if (prevRev > 0) snapshotRev(d.root, prevRev);

  for (const receipt of plan.receipts) {
    const body = plan.files.get(receipt.path);
    if (body === undefined) continue;
    const written = writeShareFile(d.root, receipt.path, body, {
      maxFileBytes: cfg.limits.max_file_bytes,
      count: receipt.count,
    });
    if ('error' in written) {
      const state = loadShareState(d.root) ?? emptyShareState();
      state.last_error = `${written.path} 超过单文件上限`;
      saveShareState(d.root, state);
      return {
        ok: false, rev: plan.rev, mode: o.mode, dry_run: false, changed: [], unchanged,
        bytes: totalBytes, ms: Date.now() - started, degraded: plan.degradedFiles,
        error: { code: 'E_SHARE_BUDGET_EXCEEDED', message: `文件 ${written.path} 超过单文件上限` },
      };
    }
  }

  pruneGenerated(d.root, new Set(plan.files.keys()));
  pruneArchive(d.root, cfg.retention.archive_revs);

  const manifest: ShareManifest = {
    schema: SHARE_SCHEMA.manifest,
    rev: plan.rev,
    generated_at: now,
    generated_at_iso: isoNow(now),
    source: { memory_count: plan.memoryCount, selected: plan.selected, audit_tail: 0 },
    selection: { excluded: Object.values(plan.excluded).reduce((a, b) => a + (b ?? 0), 0), reasons: plan.excluded },
    files: plan.receipts,
    degraded: plan.degradedFiles,
    rules: { applied_rev: loadShareState(d.root)?.rules?.['AGENTS.md']?.rev ?? null, targets: d.rulesTargets ?? [] },
    gates: {
      sanitize: 'pass',
      secret_scan: 'pass',
      injection_scan: plan.statsOnly.size > 0 ? 'degraded' : 'pass',
    },
  };

  appendJournal(d.root, {
    ts: now, event: 'export', rev: plan.rev, mode: o.mode,
    files: plan.receipts.map((r) => r.path), bytes: totalBytes,
  }, cfg.retention.journal_max_bytes);

  commitManifest(d.root, manifest);

  const state = loadShareState(d.root) ?? emptyShareState();
  state.rev = plan.rev;
  state.last_export_at = now;
  state.last_mode = o.mode;
  state.source_digest = sha256(plan.receipts.map((r) => `${r.path}:${r.sha256}`).join('\n'));
  state.files = Object.fromEntries(plan.receipts.map((r) => [r.path, { sha256: r.sha256, bytes: r.bytes, count: r.count ?? 0 }]));
  state.last_error = null;
  saveShareState(d.root, state);

  await audit(d, 'share_export', {
    mode: o.mode, rev: plan.rev, files: plan.receipts.length, bytes: totalBytes, ms: Date.now() - started,
  });

  return {
    ok: true, rev: plan.rev, mode: o.mode, dry_run: false,
    changed, unchanged, bytes: totalBytes, ms: Date.now() - started, degraded: plan.degradedFiles,
  };
}

const READ_ORDER = ['BOOTSTRAP.md', 'FACT.md', 'PROJECTS.md', 'kb/', 'memory/', 'USER.md', 'TOOLS.md'];

export async function readShare(
  d: Deps,
  a: { query?: string; files?: string[]; max_chars?: number } = {},
): Promise<ShareReadResult> {
  const cfg = configOf(d);
  const empty = (code: ShareErrorCode, message: string): ShareReadResult => ({
    ok: false, rev: 0, files: [], chars: 0, truncated: false, omitted: [], markdown: '', error: { code, message },
  });
  if (!cfg.enabled) return empty('E_SHARE_DISABLED', '共享未启用');

  const manifest = readManifest(d.root);
  if (!manifest) return empty('E_SHARE_NOT_EXPORTED', '尚无投影：请先执行一次导出');

  const all = listReadableFiles(d.root);
  let selected = a.files && a.files.length > 0
    ? a.files.filter((f) => all.includes(f))
    : all;
  const q = (a.query ?? '').trim().toLowerCase();
  if (q) {
    selected = selected.filter((f) => (readShareFile(d.root, f) ?? '').toLowerCase().includes(q));
  }
  selected.sort((x, y) => {
    const rank = (p: string) => {
      const idx = READ_ORDER.findIndex((o) => (o.endsWith('/') ? p.startsWith(o) : p === o));
      return idx === -1 ? 99 : idx;
    };
    return rank(x) - rank(y) || (x < y ? -1 : 1);
  });

  const budget = Math.max(500, Math.min(SHARE_LIMITS.readMaxChars, a.max_chars ?? SHARE_LIMITS.readMaxChars));
  const parts: string[] = [];
  const included: string[] = [];
  const omitted: string[] = [];
  let chars = 0;
  let truncated = false;

  for (const rel of selected) {
    const body = readShareFile(d.root, rel);
    if (body === null) {
      omitted.push(rel);
      continue;
    }
    const section = `\n\n<!-- file: ${rel} -->\n${body}`;
    if (chars + section.length > budget) {
      const remain = budget - chars;
      if (remain > 200 && parts.length === 0) {
        parts.push(section.slice(0, remain) + '\n\n…（已截断）');
        included.push(rel);
        chars = budget;
        truncated = true;
      } else {
        omitted.push(rel);
        truncated = true;
      }
      continue;
    }
    parts.push(section);
    included.push(rel);
    chars += section.length;
  }

  const header = `# 跨 Agent 共享记忆（rev ${manifest.rev}）\n\n> 只读投影，不是真源；写回请用 \`share_write\`。`;
  const markdown = `${header}${parts.join('')}`;

  await audit(d, 'share_read', { rev: manifest.rev, files: included, chars });

  return {
    ok: true, rev: manifest.rev, files: included, chars: markdown.length,
    truncated, omitted, markdown,
  };
}

export async function writeShare(d: Deps, a: ShareWriteArgs): Promise<ShareWriteResult> {
  const cfg = configOf(d);
  const before = loadShareState(d.root)?.rev ?? readManifest(d.root)?.rev ?? 0;
  const fail = (code: ShareErrorCode, message: string): ShareWriteResult => ({
    ok: false, action: a.action ?? 'apply', deduped: false, mem_id: null,
    rev_before: before, rev_after: before, changed: [], error: { code, message },
  });

  if (!cfg.enabled) return fail('E_SHARE_DISABLED', '共享未启用');
  if (!inScope(d.account, a.project_id)) return fail('E_SHARE_SCOPE_DENIED', `项目 ${a.project_id} 不在当前作用域内`);

  const guarded = guardItem(a.content);
  if (!guarded.ok) return fail(guarded.code, `内容未通过安全闸：${guarded.hits.join(', ')}`);

  const digest = exactKeyDigest(guarded.text);
  const existing = d.storage ? await d.storage.listMemories({ project_id: a.project_id }) : [];
  const dup = existing.find((m) => exactKeyDigest(m.content) === digest);
  if (dup) {
    return {
      ok: true, action: a.action ?? 'apply', deduped: true, mem_id: dup.mem_id,
      rev_before: before, rev_after: before, changed: [], diff: '',
    };
  }

  const action = a.action ?? 'apply';
  if (action === 'propose' || !d.write) {
    return {
      ok: true, action: 'propose', deduped: false, mem_id: null,
      rev_before: before, rev_after: before, changed: [],
      diff: `+ [${a.project_id}] ${guarded.text.slice(0, 200)}`,
    };
  }

  const category = a.scope === 'preference' ? 'preference' : a.scope === 'decision' ? 'decision' : 'fact';
  const wrote = await d.write({
    content: guarded.text, project_id: a.project_id, category,
    source: 'share', origin: 'share', share_rev: before + 1,
  });

  let after = before;
  const changed: string[] = [];
  if (cfg.auto_export !== 'off') {
    const exp = await exportShare(d, { mode: 'incremental' });
    if (exp.ok) {
      after = exp.rev;
      changed.push(...exp.changed.map((c) => c.path));
    }
  }

  await audit(d, 'share_write', {
    mem_id: wrote.mem_id ?? null, scope: a.scope, rev_before: before, rev_after: after,
    deduped: false, status: wrote.status ?? 'ok',
  }, a.project_id);

  return {
    ok: true, action: 'apply', deduped: false, mem_id: wrote.mem_id ?? null,
    rev_before: before, rev_after: after, changed,
  };
}

export { saveShareConfig };
export type { ShareImportResult };

export async function importShare(
  d: Deps,
  a: { bundle: string; dryRun: boolean; resolve?: 'keep_local' | 'overwrite' },
): Promise<ShareImportResult> {
  return applyImport(a.bundle, d, { dryRun: a.dryRun, resolve: a.resolve });
}
