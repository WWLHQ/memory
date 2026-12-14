// 接入源配置（KB-MOUNT v1 §3.2 五步配置 / §5.2 出站默认 deny）。
// 只做「选源 + 策略」的建档与校验，不触发扫描；扫描由 scanner 负责。
// 只读锁在契约层恒 true：本文件不提供任何「关闭只读」的入口（§3.2 第 4 步）。
import { promises as fs } from 'node:fs';
import { ulid } from '../ulid.ts';
import { KbStore } from './store.ts';
import { looksLikeVault } from './obsidianScan.ts';
import type { DocumentClass, EgressMode, KbSource, SourcePolicy } from './types.ts';

/** 默认分类白名单（§3.2 第 2 步）：草稿默认不勾 */
export const DEFAULT_CLASSES: DocumentClass[] = ['spec', 'postmortem', 'manual', 'note'];

/** 默认策略：.txt 关、只读恒真、出站 deny（§0.2 / §5.2） */
export function defaultPolicy(overrides: Partial<Pick<SourcePolicy, 'classes' | 'includeTxt'>> = {}): SourcePolicy {
  return {
    classes: overrides.classes ?? [...DEFAULT_CLASSES],
    includeTxt: overrides.includeTxt ?? false,
    readOnly: true,
    egress: 'deny',
  };
}

export interface CreateSourceInput {
  dataRoot: string;
  /** vault 根的绝对路径 */
  root: string;
  classes?: DocumentClass[];
  includeTxt?: boolean;
  /** 目录没有 `.obsidian/` 时，必须显式确认「这是 Obsidian 目录吗」（§3.2 第 1 步） */
  confirmNonVault?: boolean;
  now?: number;
  newVaultId?: () => string;
}

export type CreateSourceResult =
  | { ok: true; source: KbSource; created: boolean }
  | { ok: false; reason: 'root_missing' | 'not_a_directory' | 'need_vault_confirm' };

/**
 * 建档一个 Obsidian 只读源。
 * - 同一 root 已有 source 时复用（不重复建，vault_uuid 不随路径变化，§2.3）；
 * - 无 `.obsidian/` 目录需 `confirmNonVault=true`，否则拒绝并让 UI 二次确认。
 */
export async function createObsidianSource(input: CreateSourceInput): Promise<CreateSourceResult> {
  let stat: Awaited<ReturnType<typeof fs.stat>>;
  try {
    stat = await fs.stat(input.root);
  } catch {
    return { ok: false, reason: 'root_missing' };
  }
  if (!stat.isDirectory()) return { ok: false, reason: 'not_a_directory' };

  const isVault = await looksLikeVault(input.root);
  if (!isVault && input.confirmNonVault !== true) {
    return { ok: false, reason: 'need_vault_confirm' };
  }

  const store = new KbStore(input.dataRoot);
  const existing = store.loadSources().find((s) => s.kind === 'obsidian' && s.root === input.root);
  if (existing) {
    // 已有源：只更新策略，保留 vault_uuid 与游标
    const next: KbSource = {
      ...existing,
      policy: defaultPolicy({ classes: input.classes, includeTxt: input.includeTxt }),
    };
    store.upsertSource(next);
    return { ok: true, source: next, created: false };
  }

  const now = input.now ?? Date.now();
  const vaultId = input.newVaultId?.() ?? ulid();
  const source: KbSource = {
    source_id: `obsidian:${vaultId}`,
    kind: 'obsidian',
    root: input.root,
    auth_ref: null,
    include: [],
    exclude: [],
    policy: defaultPolicy({ classes: input.classes, includeTxt: input.includeTxt }),
    cursor: { last_commit_seq: 0, path: null, scanned_at: null },
    enabled: true,
    created_at: now,
  };
  store.upsertSource(source);
  return { ok: true, source, created: true };
}

/** 列出已建档源 */
export function listSources(dataRoot: string): KbSource[] {
  return new KbStore(dataRoot).loadSources();
}

/** 取单个源 */
export function getSource(dataRoot: string, sourceId: string): KbSource | null {
  return listSources(dataRoot).find((s) => s.source_id === sourceId) ?? null;
}

/**
 * 更新策略（分类白名单 / .txt 开关）。
 * 只读锁与 egress 不在可改范围：前者恒 true，后者 P3 才有入口（§5.2 默认 deny）。
 */
export function updateSourcePolicy(
  dataRoot: string,
  sourceId: string,
  // egress 属 §5.2 / §7.3 的人工策略闸门：只允许显式传值，默认不动（deny → deny）
  patch: { classes?: DocumentClass[]; includeTxt?: boolean; egress?: EgressMode | 'deny' },
): KbSource | null {
  const store = new KbStore(dataRoot);
  const sources = store.loadSources();
  const index = sources.findIndex((s) => s.source_id === sourceId);
  if (index < 0) return null;
  const current = sources[index];
  const next: KbSource = {
    ...current,
    policy: {
      ...current.policy,
      ...(patch.classes !== undefined ? { classes: patch.classes } : {}),
      ...(patch.includeTxt !== undefined ? { includeTxt: patch.includeTxt } : {}),
      ...(patch.egress !== undefined ? { egress: patch.egress } : {}),
      readOnly: true,
    },
  };
  sources[index] = next;
  store.saveSources(sources);
  return next;
}

/**
 * 扫描成功后回写「本源的最近一次成功扫描时间」（批次124 A 修复）。
 *
 * 为什么必须回写：Obsidian 走的是「全量 stat 快路径 + content_hash 去重」，没有 commit 游标，
 * 扫描器以前只写旁表 `state.last_scan_at`；而页面「最近扫描」列读的是 `source.cursor.scanned_at`
 * → 本地 vault 明明扫完、页头也显示 22:30，源表却恒显「未运行」，同一页两个答案。
 * 该字段是**每源**真值（多源并存时不会把 A 的扫描时间算到 B 头上）。
 * dryRun（试扫）不调用：试扫不落盘，也不该让「最近扫描」看起来像跑过一次真扫。
 */
export function touchSourceScan(dataRoot: string, sourceId: string, scanAt: number): KbSource | null {
  const store = new KbStore(dataRoot);
  const sources = store.loadSources();
  const index = sources.findIndex((s) => s.source_id === sourceId);
  if (index < 0) return null;
  const current = sources[index];
  sources[index] = { ...current, cursor: { ...current.cursor, scanned_at: scanAt } };
  store.saveSources(sources);
  return sources[index];
}

/** 启用/停用源（停用不删旁表、不删记忆条目） */
export function setSourceEnabled(dataRoot: string, sourceId: string, enabled: boolean): KbSource | null {
  const store = new KbStore(dataRoot);
  const sources = store.loadSources();
  const index = sources.findIndex((s) => s.source_id === sourceId);
  if (index < 0) return null;
  sources[index] = { ...sources[index], enabled };
  store.saveSources(sources);
  return sources[index];
}
