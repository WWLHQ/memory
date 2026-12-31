#!/usr/bin/env node
// docs:gate — AGENTS.md + specs/AGENTS/ 规则文档门禁（真源：specs/AGENTS/规则文档维护与校验方案.md §三）
// 覆盖方案 A2–A9；A7/A8 为警告级不拦门，A1（链接可达）留人工。
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { execSync } from 'node:child_process';

const ROOT = process.cwd();
const errors = [];
const warnings = [];
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

// A2 · AGENTS.md 字符上限（40k，超限 WorkBuddy 整份跳过加载）
const agents = read('AGENTS.md');
const chars = [...agents].length;
if (chars > 40000) errors.push(`A2 AGENTS.md ${chars} > 40000 字符`);

// A3 · 代码索引新鲜度
try {
  execSync('npm run code:index:check', { stdio: 'pipe', cwd: ROOT });
} catch {
  errors.push('A3 code:index 过期（先跑 npm run code:index -- --write）');
}

// A4 · §1.1 工具清单 ≡ mcpSchema.ts#MCP_TOOLS（数量 + 集合双向）
{
  const schema = read('src/core/memagent/mcpSchema.ts');
  const a = schema.indexOf('export const MCP_TOOLS');
  const b = schema.indexOf('\n];', a);
  const real = [...schema.slice(a, b).matchAll(/name:\s*'([a-z_]+)'/g)].map((m) => m[1]);
  const i = agents.indexOf('当前共');
  const seg = agents.slice(i, agents.indexOf('。', i));
  const listed = [...seg.matchAll(/`([a-z_]+)`/g)].map((m) => m[1]);
  const cnt = agents.match(/当前共 \*\*(\d+) 个\*\*/);
  if (cnt && Number(cnt[1]) !== real.length) {
    errors.push(`A4 工具数手抄 ${cnt[1]} ≠ MCP_TOOLS 实际 ${real.length}`);
  }
  const extra = listed.filter((t) => !real.includes(t));
  const missing = real.filter((t) => !listed.includes(t));
  if (extra.length) errors.push(`A4 §1.1 多出工具: ${extra.join(',')}`);
  if (missing.length) errors.push(`A4 §1.1 缺工具: ${missing.join(',')}`);
}

// A5 · 规则文档禁手抄代码行号（符号锚点替代）；已知边界台账整文件豁免（历史登记不改写）
const A5_EXEMPT = new Set(['已知边界台账.md']);
for (const f of readdirSync(join(ROOT, 'specs/AGENTS'))) {
  if (!f.endsWith('.md') || A5_EXEMPT.has(f)) continue;
  const s = read(`specs/AGENTS/${f}`);
  const hits = [...s.matchAll(/[\w.-]+\.(?:ts|tsx|mjs|cjs):\d+/g)].map((m) => m[0]);
  if (hits.length) errors.push(`A5 specs/AGENTS/${f} 手抄行号: ${[...new Set(hits)].join(', ')}`);
}

// A6 · specs/AGENTS/ 规则文档一律中文命名（2026-12-31 用户约定）
for (const f of readdirSync(join(ROOT, 'specs/AGENTS'))) {
  if (f.endsWith('.md') && /[A-Za-z]/.test(f.replace(/\.md$/, ''))) errors.push(`A6 规则文档英文名: specs/AGENTS/${f}`);
}

// A7 · 重复规则粗筛（警告级）：哨兵句在 ≥2 份活规则文档全文出现 → 提示人工裁决
// 豁免：CLAUDE.md（同步集镜像，允许同源复述）、已知边界台账（历史引用）、本方案文档（描述层）
const A7_EXEMPT = new Set(['CLAUDE.md', '已知边界台账.md', '规则文档维护与校验方案.md']);
const SENTINELS = ['宁超上限不丢日志', '两者不可互替', '每轮恰好一次'];
const liveDocs = ['AGENTS.md', ...readdirSync(join(ROOT, 'specs/AGENTS')).filter((f) => f.endsWith('.md') && !A7_EXEMPT.has(f)).map((f) => `specs/AGENTS/${f}`)];
for (const sn of SENTINELS) {
  const where = liveDocs.filter((p) => read(p).includes(sn));
  if (where.length >= 2) warnings.push(`A7 哨兵句「${sn}」出现于 ${where.length} 份文档: ${where.join(', ')}`);
}

// A8 · 同步集漏改（警告级）：工作区改了 mcpSchema.ts 或 AGENTS.md 但没动 CLAUDE.md
try {
  const st = execSync('git status --porcelain', { stdio: 'pipe', cwd: ROOT }).toString();
  const changed = new Set(st.split('\n').map((l) => l.slice(3).trim().replace(/"/g, '')));
  const touch = (p) => [...changed].some((c) => c === p || c.startsWith(p) || c.endsWith('/' + p));
  if ((touch('src/core/memagent/mcpSchema.ts') || touch('AGENTS.md')) && !touch('CLAUDE.md')) {
    warnings.push('A8 同步集疑似漏改：mcpSchema.ts/AGENTS.md 已改但 CLAUDE.md 未动（§1.1 回显段须同源）');
  }
} catch { warnings.push('A8 git status 不可用，跳过同步集检查'); }

// A9 · AGENTS.md 章节号连续（## N. 从 0 起、无断号）
{
  const nums = [...agents.matchAll(/^## (\d+)\./gm)].map((m) => Number(m[1]));
  const expect = nums.map((_, i) => i);
  if (nums.length && nums.some((n, i) => n !== expect[i])) {
    errors.push(`A9 章节号断号: [${nums.join(',')}] 应为 [${expect.join(',')}]`);
  }
}

for (const w of warnings) console.log(`⚠ ${w}`);
if (errors.length) {
  for (const e of errors) console.error(`✗ ${e}`);
  console.error(`docs:gate 失败：${errors.length} 错误 / ${warnings.length} 警告`);
  process.exit(1);
}
console.log(`✅ docs:gate 通过（A2–A6/A9 零错误；A7/A8 警告 ${warnings.length} 条）`);
