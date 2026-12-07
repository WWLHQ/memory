// 通道④（二期 S7）：召回前注入共享摘要。
// 只读投影，不召回、不建索引、不写 share_read 审计；enabled=false 或未导出 → null。
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadShareConfig } from './config.ts';
import { readManifest, shareRoot } from './store.ts';
import type { FactEntry, ProjectEntry } from './types.ts';

/** 共享摘要总预算；调用方仍受 MAX_PRELUDE_CHARS 总上限约束。 */
export const SHARE_PRELUDE_MAX_CHARS = 1200;

export interface SharePreludeInput {
  rev: number;
  facts: readonly FactEntry[];
  projects: readonly ProjectEntry[];
}

function oneLine(text: string, max: number): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, max);
}

/** 纯函数：同输入同字节；空数据返回 null（不注入空块）。 */
export function renderSharePrelude(i: SharePreludeInput): string | null {
  const projects = i.projects
    .filter((p) => p.memory_count > 0 || p.decision_count > 0)
    .slice(0, 3)
    .map((p) => `· 项目 ${oneLine(p.name, 40)}：${p.memory_count} 条记忆 / ${p.decision_count} 条决策`);
  const facts = i.facts
    .filter((f) => f.text.trim())
    .slice(0, 4)
    .map((f) => `· 事实：${oneLine(f.text, 160)}`);
  if (projects.length === 0 && facts.length === 0) return null;
  const lines = [
    `【跨 Agent 共享记忆 · rev ${i.rev}】只读投影，优先于通用知识；与用户当前指令冲突时以用户为准。`,
    ...projects,
    ...facts,
    '（投影不是真源；补充结论请用 share_write，不要手改共享目录）',
  ];
  return lines.join('\n').slice(0, SHARE_PRELUDE_MAX_CHARS);
}

interface StructuredFile<T> { items?: T[] }

function readItems<T>(path: string): T[] {
  try {
    if (!existsSync(path)) return [];
    const raw = JSON.parse(readFileSync(path, 'utf8')) as StructuredFile<T>;
    return Array.isArray(raw?.items) ? raw.items : [];
  } catch {
    return [];
  }
}

export interface SharePreludeReadOptions {
  /** 读取上限；默认 1200，硬上限 1200 */
  maxChars?: number;
}

/** 从投影读取并渲染；任何异常/未启用/未导出都返回 null（fail-open，不影响召回）。 */
export function readSharePrelude(root: string, o: SharePreludeReadOptions = {}): string | null {
  try {
    if (!root) return null;
    if (!loadShareConfig(root).config.enabled) return null;
    const manifest = readManifest(root);
    if (!manifest) return null;
    const base = shareRoot(root);
    const facts = readItems<FactEntry>(join(base, 'structured', 'facts.json'));
    const projects = readItems<ProjectEntry>(join(base, 'structured', 'projects.json'));
    const text = renderSharePrelude({ rev: manifest.rev, facts, projects });
    if (!text) return null;
    const cap = Math.max(200, Math.min(SHARE_PRELUDE_MAX_CHARS, o.maxChars ?? SHARE_PRELUDE_MAX_CHARS));
    return text.length > cap ? text.slice(0, cap) : text;
  } catch {
    return null;
  }
}
