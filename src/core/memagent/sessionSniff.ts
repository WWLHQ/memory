// 会话库「结构嗅探」（2026-12-13）：只凭结构识别目录里有没有会话记录，不看品牌。
//  · JSONL：行里有 role（user/assistant/human/ai/system）+ content 字段
//  · Markdown：有小节标题 `## User` / `## Assistant`（或 `User:` 行）
// 单独成模块的原因：采集器（sessionCollector）与 Agent 识别（electron/agentDetect）都要用同一份判据，
// 否则「建卡」和「能采集」会两套口径。node 层专用（静态引用 node:fs），渲染层只能 type-only 引用。
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const SNIFF_SKIP_DIR = /^(cache|caches|gpucache|code cache|crashpad|logs?|node_modules|locales|blob_storage|leveldb|session storage|local storage|service worker)$/i;
const SNIFF_MAX_DIRS = 60;
const SNIFF_MAX_FILES = 80;
const SNIFF_SAMPLE_BYTES = 200_000;

export function looksLikeJsonlTurns(text: string): boolean {
  let checked = 0;
  for (const line of text.split(/\r?\n/)) {
    const s = line.trim();
    if (!s || !s.startsWith('{')) continue;
    checked += 1;
    if (checked > 40) break;
    if (!/"role"\s*:\s*"(user|assistant|human|ai|system)"/i.test(s)) continue;
    if (/"content"\s*:/.test(s)) return true;
  }
  return false;
}

export function looksLikeMarkdownTurns(text: string): boolean {
  return /^#{1,3}\s*(user|human|assistant|ai)\b/im.test(text)
    || /^(user|human|assistant)\s*[:：]\s*\S/im.test(text);
}

/** 在目录里按结构找会话文件；命中即返回「含该文件的目录 + 该用哪个通用解析器」 */
export function sniffSessionStore(
  dir: string, depth = 2,
): { dir: string; parser: 'jsonl' | 'markdown' } | null {
  const queue: Array<{ p: string; d: number }> = [{ p: dir, d: 0 }];
  let visitedDirs = 0;
  let visitedFiles = 0;
  while (queue.length > 0 && visitedDirs < SNIFF_MAX_DIRS && visitedFiles < SNIFF_MAX_FILES) {
    const cur = queue.shift()!;
    visitedDirs += 1;
    let entries: Array<{ name: string; isDir: boolean; isFile: boolean }> = [];
    try {
      entries = readdirSync(cur.p, { withFileTypes: true })
        .map((e) => ({ name: e.name, isDir: e.isDirectory(), isFile: e.isFile() }));
    } catch {
      continue;
    }
    for (const e of entries) {
      const full = join(cur.p, e.name);
      if (e.isDir) {
        if (cur.d < depth && !SNIFF_SKIP_DIR.test(e.name)) queue.push({ p: full, d: cur.d + 1 });
        continue;
      }
      if (!e.isFile) continue;
      const isJsonl = /\.jsonl$/i.test(e.name);
      const isMd = /\.md$/i.test(e.name);
      if (!isJsonl && !isMd) continue;
      visitedFiles += 1;
      let text = '';
      try {
        text = readFileSync(full, 'utf8').slice(0, SNIFF_SAMPLE_BYTES);
      } catch {
        continue;
      }
      if (isJsonl && looksLikeJsonlTurns(text)) return { dir: cur.p, parser: 'jsonl' };
      if (isMd && looksLikeMarkdownTurns(text)) return { dir: cur.p, parser: 'markdown' };
    }
  }
  return null;
}

/** 通用会话库候选目录（按名字推导，不写死盘符/用户路径） */
export function genericSessionDirs(name: string, home: string): string[] {
  if (!home) return [];
  const raw = name.trim().toLowerCase();
  const slug = raw.replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '');
  const dashed = raw.replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-').replace(/^-+|-+$/g, '');
  const roaming = join(home, 'AppData', 'Roaming');
  const local = join(home, 'AppData', 'Local');
  const out = [
    join(roaming, name), join(roaming, slug), join(roaming, dashed),
    join(local, name), join(local, slug),
    join(home, `.${slug}`), join(home, `.${dashed}`),
  ];
  return [...new Set(out)].filter((p) => !!p && existsSync(p));
}

/** 通用采集源名（与既有「按名字小写连字符」口径一致，避免另造一套命名） */
export function genericSessionSourceName(name: string): string {
  const s = name.trim().toLowerCase().replace(/\s+/g, '-');
  return s || 'auto-agent';
}
