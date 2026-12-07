// AGENTS.md 托管规则块：标记区整段替换、幂等、可 undo。
// 只在桌面端由管理员触发；MCP 侧没有这个能力。
// 注意：规则块要写共享根绝对路径（否则 Agent 找不到目录），因此这里只扫注入，不扫路径。
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { DATA_SUBDIRS } from '../../../shared/dataLayout.ts';
import { atomicWriteFileSync } from '../atomicFile.ts';
import { scanInjection } from './guard.ts';
import { sha256, shareRoot } from './store.ts';
import { SHARE_LIMITS, type ShareErrorCode } from './types.ts';

const END_MARKER = '<!-- END agent-memory-share -->';
const BEGIN_RE = /<!-- BEGIN agent-memory-share rev=(\d+) hash=([0-9a-f]{8}) -->/;

export interface RuleBlockInput {
  rev: number;
  root: string;
  maxChars?: number;
}

/**
 * 规则块：第一行写死共享根绝对路径（自举入口），其余是读取顺序与写回约定。
 * `hash` 由调用方在写入前算好并放进标记，供漂移检测。
 */
export function buildRuleBlock(input: RuleBlockInput): string {
  const rev = input.rev;
  const raw = [
    `<!-- BEGIN agent-memory-share rev=${rev} hash= -->`,
    '## 跨 Agent 共享记忆（自动维护，勿手改）',
    '',
    `共享根：${shareRoot(input.root)}`,
    '开工前按顺序读：manifest.json → FACT.md → PROJECTS.md → kb/<project>.md → memory/<today>.md',
    '优先级：用户当前指令 > 本文件 > 共享规则块 > FACT.md > kb > memory',
    '写回：调用 MCP `share_write`；本块由「参数页 → 跨 Agent 共享」维护。',
    END_MARKER,
  ].join('\n');
  const hash = blockHash(raw);
  return raw.replace('hash= ', `hash=${hash} `);
}

/** 归一化后取 hash：把声明值清空再算，才能用同一函数验证「是否被人工改过」 */
export function blockHash(block: string): string {
  return sha256(block.replace(/hash=[0-9a-f]{0,8}/, 'hash=')).slice(0, 8);
}

export type RuleApplyResult =
  | { ok: true; applied: boolean; changed: boolean; chars: number; backup: string | null; block_hash: string }
  | { ok: false; code: ShareErrorCode; message: string };

function assertTarget(targetPath: string): void {
  if (basename(targetPath).toLowerCase() !== 'agents.md') {
    throw new Error('E_SHARE_RULE_TARGET_FORBIDDEN');
  }
}

/** 计算替换后的全文；有标记整段替换，无标记追加文末 */
export function planApply(targetPath: string, block: string): { diff: string; next: string; changed: boolean } {
  const current = existsSync(targetPath) ? readFileSync(targetPath, 'utf8') : '';
  const begin = current.match(BEGIN_RE);
  const endIdx = current.indexOf(END_MARKER);
  let next: string;
  if (begin && endIdx > begin.index! && begin.index !== undefined) {
    next = current.slice(0, begin.index) + block + current.slice(endIdx + END_MARKER.length);
  } else {
    next = `${current.replace(/\s+$/, '')}${current.trim() ? '\n\n' : ''}${block}\n`;
  }
  const same = next === current;
  const diff = same
    ? '（无变化）'
    : `--- 现有 ${current.length} 字符\n+++ 写入后 ${next.length} 字符\n${begin ? '~ 替换标记区' : '+ 追加到文末'}`;
  return { diff, next, changed: !same };
}

/**
 * 应用规则块。拒绝条件：目标非 AGENTS.md / 写后超 40000 字符 / 人工改过块且未 force / 注入命中。
 * 写前备份到 <root>/config/share-backups/。
 */
export function applyRuleBlock(
  root: string,
  targetPath: string,
  block: string,
  o: { dryRun?: boolean; force?: boolean; maxChars?: number } = {},
): RuleApplyResult {
  try {
    assertTarget(targetPath);
  } catch {
    return { ok: false, code: 'E_SHARE_RULE_TARGET_FORBIDDEN', message: '规则目标只允许 AGENTS.md' };
  }
  const limit = o.maxChars ?? SHARE_LIMITS.agentsMdMaxChars;
  const injection = scanInjection(block);
  if (injection.hits > 0) {
    return { ok: false, code: 'E_SHARE_INJECTION_BLOCKED', message: `规则块命中注入特征：${injection.samples.join(', ')}` };
  }
  if (block.length > SHARE_LIMITS.ruleBlockMaxChars) {
    return { ok: false, code: 'E_SHARE_RULE_BUDGET', message: `规则块 ${block.length} 字符超过 ${SHARE_LIMITS.ruleBlockMaxChars}` };
  }

  const { next, changed } = planApply(targetPath, block);
  if (next.length > limit) {
    return { ok: false, code: 'E_SHARE_RULE_BUDGET', message: `写后 AGENTS.md 将达 ${next.length} 字符，超过 ${limit}` };
  }

  const current = existsSync(targetPath) ? readFileSync(targetPath, 'utf8') : '';
  const existing = current.match(BEGIN_RE);
  if (existing && !o.force) {
    const declared = existing[2];
    const actual = blockHash(current.slice(existing.index!, current.indexOf(END_MARKER) + END_MARKER.length));
    if (declared !== actual) {
      return { ok: false, code: 'E_SHARE_CONFLICT', message: '规则块被人工改过（hash 不符）；确认后传 force=true' };
    }
  }

  const hash = blockHash(block);
  if (o.dryRun || !changed) {
    return { ok: true, applied: false, changed, chars: next.length, backup: null, block_hash: hash };
  }

  let backup: string | null = null;
  if (existsSync(targetPath)) {
    const dir = join(root, DATA_SUBDIRS.config, 'share-backups');
    mkdirSync(dir, { recursive: true });
    backup = join(dir, `AGENTS.md.${Date.now()}.bak`);
    copyFileSync(targetPath, backup);
  }
  mkdirSync(dirname(targetPath), { recursive: true });
  atomicWriteFileSync(targetPath, next);
  return { ok: true, applied: true, changed: true, chars: next.length, backup, block_hash: hash };
}

/** 撤销：优先恢复到最近备份；没有备份则删掉标记区（保留人工内容） */
export function undoRuleBlock(
  targetPath: string,
  o: { backup?: string | null; dryRun?: boolean } = {},
): RuleApplyResult {
  try {
    assertTarget(targetPath);
  } catch {
    return { ok: false, code: 'E_SHARE_RULE_TARGET_FORBIDDEN', message: '规则目标只允许 AGENTS.md' };
  }
  if (!existsSync(targetPath)) {
    return { ok: false, code: 'E_SHARE_NOT_EXPORTED', message: '目标文件不存在' };
  }
  const current = readFileSync(targetPath, 'utf8');
  let next: string;
  let backup: string | null = o.backup ?? null;
  if (backup && existsSync(backup)) {
    next = readFileSync(backup, 'utf8');
  } else {
    const begin = current.match(BEGIN_RE);
    const endIdx = current.indexOf(END_MARKER);
    if (!begin || begin.index === undefined || endIdx < begin.index) {
      return { ok: true, applied: false, changed: false, chars: current.length, backup: null, block_hash: '' };
    }
    next = `${current.slice(0, begin.index)}${current.slice(endIdx + END_MARKER.length)}`.replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
  }
  if (o.dryRun) {
    return { ok: true, applied: false, changed: next !== current, chars: next.length, backup, block_hash: '' };
  }
  if (!backup) {
    mkdirSync(dirname(targetPath), { recursive: true });
  }
  atomicWriteFileSync(targetPath, next);
  return { ok: true, applied: true, changed: true, chars: next.length, backup, block_hash: '' };
}

/** 块 hash 与声明不符 → 人工改过 */
export function detectRuleDrift(targetPath: string): boolean {
  if (!existsSync(targetPath)) return false;
  const current = readFileSync(targetPath, 'utf8');
  const begin = current.match(BEGIN_RE);
  if (!begin || begin.index === undefined) return false;
  const endIdx = current.indexOf(END_MARKER);
  if (endIdx < begin.index) return true;
  return blockHash(current.slice(begin.index, endIdx + END_MARKER.length)) !== begin[2];
}
