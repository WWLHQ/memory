// S5-H14（2026-12-08）：项目级反思指令（Directives）——编辑、版本历史、只作约束不作证据。
//
// 存储：落 P_SYSTEM 的 preference 记忆（与 params:v1 / growth:v1 同一类内部配置行），
// 不写进业务项目召回，因此不会被当成证据。当前版与历史版分前缀：
//   `directive:v1:<project_id>`          当前生效
//   `directive:v1:history:<project_id>:<ulid>` 历史版本（只增）
// 纪律：指令只进 prompt 的 DIRECTIVES 段当约束，绝不进 evidence_refs；变更写 param_save 审计。
import type { Memory, StorageBackend } from './types.ts';
import { ulid } from './ulid.ts';
import { sha256hex } from './sync.ts';

export const DIRECTIVE_PREFIX = 'directive:v1:';
export const DIRECTIVE_HISTORY_PREFIX = 'directive:v1:history:';
export const DIRECTIVE_MAX_CHARS = 2_000;

export interface DirectiveRecord {
  project_id: string;
  text: string;
  updated_at: number;
  updated_by: string;
  version: number;
}

export interface DirectiveHistoryItem {
  text: string;
  updated_at: number;
  updated_by: string;
  version: number;
}

interface Packed {
  v: 1;
  project_id: string;
  text: string;
  updated_at: number;
  updated_by: string;
  version: number;
}

function parseRow(m: Memory): Packed | null {
  const body = m.content.startsWith(DIRECTIVE_HISTORY_PREFIX)
    ? m.content.slice(DIRECTIVE_HISTORY_PREFIX.length)
    : m.content.startsWith(DIRECTIVE_PREFIX) ? m.content.slice(DIRECTIVE_PREFIX.length) : null;
  if (body === null) return null;
  try {
    const parsed: unknown = JSON.parse(body);
    if (!parsed || typeof parsed !== 'object') return null;
    const p = parsed as Partial<Packed>;
    if (typeof p.project_id !== 'string' || typeof p.text !== 'string') return null;
    return {
      v: 1,
      project_id: p.project_id,
      text: p.text,
      updated_at: typeof p.updated_at === 'number' ? p.updated_at : (m.updated_at ?? m.created_at ?? 0),
      updated_by: typeof p.updated_by === 'string' ? p.updated_by : 'system',
      version: typeof p.version === 'number' ? p.version : (m.version ?? 1),
    };
  } catch {
    return null;
  }
}

function directiveRows(mems: Memory[]): Memory[] {
  return mems.filter((m) => m.user_id === 'system' && m.category === 'preference'
    && m.content.startsWith(DIRECTIVE_PREFIX));
}

/** 读当前生效的指令；无记录 / 解析失败 = null（不猜、不拿历史版冒充当前版）。 */
export async function loadDirective(storage: StorageBackend, project_id: string): Promise<DirectiveRecord | null> {
  if (!project_id) return null;
  const mems = await storage.listMemories({ project_id: 'P_SYSTEM' });
  for (const m of directiveRows(mems)) {
    if (m.content.startsWith(DIRECTIVE_HISTORY_PREFIX)) continue;
    const parsed = parseRow(m);
    if (parsed && parsed.project_id === project_id) {
      return {
        project_id: parsed.project_id,
        text: parsed.text,
        updated_at: parsed.updated_at,
        updated_by: parsed.updated_by,
        version: parsed.version,
      };
    }
  }
  return null;
}

/** 版本历史（倒序，最多 limit 条）；不返回当前版（当前版走 loadDirective）。 */
export async function listDirectiveHistory(
  storage: StorageBackend, project_id: string, limit = 20,
): Promise<DirectiveHistoryItem[]> {
  if (!project_id) return [];
  const mems = await storage.listMemories({ project_id: 'P_SYSTEM' });
  const out: DirectiveHistoryItem[] = [];
  for (const m of mems) {
    if (!m.content.startsWith(DIRECTIVE_HISTORY_PREFIX)) continue;
    const parsed = parseRow(m);
    if (!parsed || parsed.project_id !== project_id) continue;
    out.push({
      text: parsed.text,
      updated_at: parsed.updated_at,
      updated_by: parsed.updated_by,
      version: parsed.version,
    });
  }
  return out.sort((a, b) => b.updated_at - a.updated_at).slice(0, Math.max(1, limit));
}

export interface SaveDirectiveInput {
  project_id: string;
  /** 空字符串 = 清空当前指令（旧内容仍进历史，可回看） */
  text: string;
  request_id: string;
  updated_by: string;
  enterprise_id?: string;
  team_id?: string;
  now?: number;
}

export interface SaveDirectiveResult {
  mem_id: string;
  version: number;
  /** true = 本次清空；false = 写入/更新 */
  cleared: boolean;
  text_len: number;
}

/**
 * 保存项目指令：旧当前版先进历史（若有），再删旧、写新。
 * 版本号连续递增（取旧当前版 + 历史最大值 + 1），审计只落长度/哈希/预览，不落全文。
 */
export async function saveDirective(
  storage: StorageBackend, input: SaveDirectiveInput,
): Promise<SaveDirectiveResult> {
  const projectId = input.project_id.trim();
  if (!projectId || projectId.length > 128) throw new Error('project_id 非法（1–128 字符）');
  const text = String(input.text ?? '').trim();
  if (text.length > DIRECTIVE_MAX_CHARS) throw new Error(`指令过长（上限 ${DIRECTIVE_MAX_CHARS} 字）`);
  const now = input.now ?? Date.now();
  const mems = await storage.listMemories({ project_id: 'P_SYSTEM' });
  const rows = directiveRows(mems);
  const currentRow = rows.find((m) => !m.content.startsWith(DIRECTIVE_HISTORY_PREFIX)
    && parseRow(m)?.project_id === projectId) ?? null;
  const current = currentRow ? parseRow(currentRow) : null;
  const maxVersion = rows.reduce((max, m) => {
    const p = parseRow(m);
    return p && p.project_id === projectId ? Math.max(max, p.version) : max;
  }, 0);
  // 旧当前版进历史：同文重复保存不制造重复历史条目（只更新时间与版本）
  if (current && current.text !== text) {
    const history: Memory = {
      mem_id: `directive_hist_${ulid(now)}`,
      project_id: 'P_SYSTEM', user_id: 'system',
      enterprise_id: input.enterprise_id ?? '', team_id: input.team_id ?? '',
      category: 'preference', layer: 'L1',
      // 历史行必须带 history 前缀，否则会被当成当前版读到。
      content: `${DIRECTIVE_HISTORY_PREFIX}${JSON.stringify({
        v: 1, project_id: projectId, text: current.text, updated_at: current.updated_at,
        updated_by: current.updated_by, version: current.version,
      })}`,
      decay_class: 'hot', pinned: true, locked: false,
      version: 1, created_at: current.updated_at, updated_at: current.updated_at,
    };
    await storage.putMemory(history);
  }
  if (currentRow) await storage.deleteMemory(currentRow.mem_id);
  const version = maxVersion + 1;
  let mem_id = `directive_${ulid(now)}`;
  if (text) {
    const mem: Memory = {
      mem_id,
      project_id: 'P_SYSTEM', user_id: 'system',
      enterprise_id: input.enterprise_id ?? '', team_id: input.team_id ?? '',
      category: 'preference', layer: 'L1',
      content: `${DIRECTIVE_PREFIX}${JSON.stringify({
        v: 1, project_id: projectId, text, updated_at: now, updated_by: input.updated_by, version,
      })}`,
      decay_class: 'hot', pinned: true, locked: false,
      version: 1, created_at: now, updated_at: now,
    };
    await storage.putMemory(mem);
  } else {
    mem_id = '';
  }
  await storage.appendAudit({
    request_id: input.request_id, action: 'param_save', form: 'web',
    project_id: 'P_SYSTEM', user_id: input.updated_by, ts: now,
    detail: {
      kind: 'reflect_directive',
      target_project: projectId,
      cleared: !text,
      text_len: text.length,
      text_sha256: text ? sha256hex(text) : null,
      // 预览只用于审计排查；全文只在账本行里，不额外复制到审计
      preview: text.slice(0, 120),
      version,
    },
  });
  return { mem_id, version, cleared: !text, text_len: text.length };
}
