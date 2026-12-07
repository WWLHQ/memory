// share-config.json 的读写与校验。
// 位置：<dataRoot>/config/share-config.json（走 classifiedPath，FILE_PLACEMENT 已归类到 config）。
// 默认 enabled=false：未启用时本模块只读不写，既有行为不变。
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { basename, dirname, isAbsolute } from 'node:path';
import { classifiedPath } from '../../../shared/dataLayout.ts';
import { atomicWriteFileSync } from '../atomicFile.ts';
import { DEFAULT_SHARE_CONFIG, SHARE_LIMITS, type ShareConfig, type ShareRuleTarget } from './types.ts';

export interface LoadedShareConfig {
  config: ShareConfig;
  errors: string[];
  exists: boolean;
  path: string;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function bool(v: unknown, fallback: boolean): boolean {
  return typeof v === 'boolean' ? v : fallback;
}

function intIn(v: unknown, fallback: number, min: number, max: number): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? Math.trunc(v) : fallback;
  return Math.min(max, Math.max(min, n));
}

function targetsOf(v: unknown): ShareRuleTarget[] {
  if (!Array.isArray(v)) return [];
  const out: ShareRuleTarget[] = [];
  for (const item of v) {
    if (!isRecord(item)) continue;
    if (typeof item.path !== 'string' || item.path.length === 0) continue;
    if (item.kind !== 'project') continue;
    out.push({ path: item.path, kind: 'project' });
  }
  return out;
}

export function shareConfigPath(root: string): string {
  return classifiedPath(root, 'share-config.json');
}

/** 每次返回新对象，避免调用方改到 DEFAULT_SHARE_CONFIG */
export function defaultShareConfig(): ShareConfig {
  return {
    schema: DEFAULT_SHARE_CONFIG.schema,
    enabled: DEFAULT_SHARE_CONFIG.enabled,
    auto_export: DEFAULT_SHARE_CONFIG.auto_export,
    retention: { ...DEFAULT_SHARE_CONFIG.retention },
    limits: { ...DEFAULT_SHARE_CONFIG.limits },
    rules: { ...DEFAULT_SHARE_CONFIG.rules, targets: [] },
    import: { ...DEFAULT_SHARE_CONFIG.import },
  };
}

/** 宽松归一：未知/越界字段回退默认值，绝不因为一个坏字段丢掉整份配置 */
export function normalizeShareConfig(raw: unknown): ShareConfig {
  const cfg = defaultShareConfig();
  if (!isRecord(raw)) return cfg;

  cfg.enabled = bool(raw.enabled, cfg.enabled);
  if (raw.auto_export === 'off' || raw.auto_export === 'share_only' || raw.auto_export === 'all') {
    cfg.auto_export = raw.auto_export;
  }

  if (isRecord(raw.retention)) {
    cfg.retention.episodic_days = intIn(raw.retention.episodic_days, cfg.retention.episodic_days, 1, 365);
    cfg.retention.archive_revs = intIn(raw.retention.archive_revs, cfg.retention.archive_revs, 1, 50);
    cfg.retention.journal_max_bytes = intIn(
      raw.retention.journal_max_bytes,
      cfg.retention.journal_max_bytes,
      1024,
      64 * 1024 * 1024,
    );
  }

  if (isRecord(raw.limits)) {
    cfg.limits.max_file_bytes = intIn(raw.limits.max_file_bytes, cfg.limits.max_file_bytes, 1024, 64 * 1024 * 1024);
    cfg.limits.max_total_bytes = intIn(raw.limits.max_total_bytes, cfg.limits.max_total_bytes, 1024, 256 * 1024 * 1024);
    cfg.limits.max_episodes_per_day = intIn(raw.limits.max_episodes_per_day, cfg.limits.max_episodes_per_day, 1, 500);
  }

  if (isRecord(raw.rules)) {
    cfg.rules.enabled = bool(raw.rules.enabled, cfg.rules.enabled);
    cfg.rules.targets = targetsOf(raw.rules.targets);
    cfg.rules.max_block_chars = intIn(
      raw.rules.max_block_chars,
      cfg.rules.max_block_chars,
      200,
      SHARE_LIMITS.ruleBlockMaxChars,
    );
  }

  if (isRecord(raw.import)) {
    cfg.import.enabled = bool(raw.import.enabled, cfg.import.enabled);
    cfg.import.require_checksums = bool(raw.import.require_checksums, cfg.import.require_checksums);
  }

  return cfg;
}

/** 返回人读错误列表；空数组 = 合法 */
export function validateShareConfig(cfg: ShareConfig): string[] {
  const errors: string[] = [];

  if (cfg.limits.max_file_bytes > cfg.limits.max_total_bytes) {
    errors.push('limits.max_file_bytes 不得大于 limits.max_total_bytes');
  }
  if (cfg.retention.archive_revs < 1) errors.push('retention.archive_revs 至少为 1');
  if (cfg.retention.episodic_days < 1) errors.push('retention.episodic_days 至少为 1');
  if (cfg.rules.max_block_chars > SHARE_LIMITS.ruleBlockMaxChars) {
    errors.push(`rules.max_block_chars 不得超过 ${SHARE_LIMITS.ruleBlockMaxChars}`);
  }
  for (const t of cfg.rules.targets) {
    if (!isAbsolute(t.path)) {
      errors.push(`rules.targets 必须是绝对路径：${t.path}`);
      continue;
    }
    if (basename(t.path).toLowerCase() !== 'agents.md') {
      errors.push(`rules.targets 只允许 AGENTS.md：${t.path}`);
    }
  }
  return errors;
}

export function loadShareConfig(root: string): LoadedShareConfig {
  const path = shareConfigPath(root);
  const exists = existsSync(path);
  if (!exists) return { config: defaultShareConfig(), errors: [], exists: false, path };

  try {
    const raw: unknown = JSON.parse(readFileSync(path, 'utf8'));
    const config = normalizeShareConfig(raw);
    return { config, errors: validateShareConfig(config), exists: true, path };
  } catch (err) {
    return {
      config: defaultShareConfig(),
      errors: [`share-config.json 解析失败：${(err as Error).message}`],
      exists: true,
      path,
    };
  }
}

/** 保存前归一 + 校验；非法配置直接抛错，绝不写半份 */
export function saveShareConfig(root: string, cfg: ShareConfig): ShareConfig {
  const normalized = normalizeShareConfig(cfg);
  const errors = validateShareConfig(normalized);
  if (errors.length > 0) throw new Error(`invalid share config: ${errors.join('; ')}`);

  const path = shareConfigPath(root);
  mkdirSync(dirname(path), { recursive: true });
  atomicWriteFileSync(path, JSON.stringify(normalized, null, 2), { mode: 0o600 });
  return normalized;
}
