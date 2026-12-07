// share-state.json 读写。状态可丢：丢了由 manifest + 现有文件重建；
// 重建时 rev 取 manifest，绝不倒退（见 store.ts，S1）。
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { classifiedPath } from '../../../shared/dataLayout.ts';
import { atomicWriteFileSync } from '../atomicFile.ts';
import { SHARE_SCHEMA, type ShareFileState, type ShareRuleState, type ShareState } from './types.ts';

export function shareStatePath(root: string): string {
  return classifiedPath(root, 'share-state.json');
}

export function emptyShareState(): ShareState {
  return {
    schema: SHARE_SCHEMA.state,
    rev: 0,
    last_export_at: null,
    last_mode: null,
    source_digest: null,
    files: {},
    rules: {},
    last_error: null,
  };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function filesOf(v: unknown): Record<string, ShareFileState> {
  const out: Record<string, ShareFileState> = {};
  if (!isRecord(v)) return out;
  for (const [key, raw] of Object.entries(v)) {
    if (!isRecord(raw)) continue;
    if (typeof raw.sha256 !== 'string') continue;
    out[key] = {
      sha256: raw.sha256,
      bytes: typeof raw.bytes === 'number' ? raw.bytes : 0,
      count: typeof raw.count === 'number' ? raw.count : 0,
    };
  }
  return out;
}

function rulesOf(v: unknown): Record<string, ShareRuleState> {
  const out: Record<string, ShareRuleState> = {};
  if (!isRecord(v)) return out;
  for (const [key, raw] of Object.entries(v)) {
    if (!isRecord(raw)) continue;
    if (typeof raw.rev !== 'number' || typeof raw.block_hash !== 'string') continue;
    out[key] = {
      rev: raw.rev,
      block_hash: raw.block_hash,
      ...(typeof raw.backup === 'string' ? { backup: raw.backup } : {}),
    };
  }
  return out;
}

/** 缺失或损坏都返回 null（状态不是真源，调用方按空状态重建） */
export function loadShareState(root: string): ShareState | null {
  const path = shareStatePath(root);
  if (!existsSync(path)) return null;
  try {
    const raw: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (!isRecord(raw)) return null;
    if (raw.schema !== SHARE_SCHEMA.state) return null;
    if (typeof raw.rev !== 'number' || !Number.isFinite(raw.rev) || raw.rev < 0) return null;
    return {
      schema: SHARE_SCHEMA.state,
      rev: Math.trunc(raw.rev),
      last_export_at: typeof raw.last_export_at === 'number' ? raw.last_export_at : null,
      last_mode: raw.last_mode === 'full' || raw.last_mode === 'incremental' ? raw.last_mode : null,
      source_digest: typeof raw.source_digest === 'string' ? raw.source_digest : null,
      files: filesOf(raw.files),
      rules: rulesOf(raw.rules),
      last_error: typeof raw.last_error === 'string' ? raw.last_error : null,
    };
  } catch {
    return null;
  }
}

export function saveShareState(root: string, state: ShareState): void {
  const path = shareStatePath(root);
  mkdirSync(dirname(path), { recursive: true });
  atomicWriteFileSync(path, JSON.stringify(state, null, 2), { mode: 0o600 });
}
