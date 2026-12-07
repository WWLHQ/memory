// 13 类目标文件的渲染。全部确定性：排序固定、无时间随机、同输入同字节。
// 安全：输入必须已经过 policy + guard；本模块不读库、不扫密钥、不补数据。
import type {
  EpisodeDay,
  FactEntry,
  KbEntry,
  PrefEntry,
  ProjectEntry,
  ShareExcludeReason,
  ToolEntry,
} from './types.ts';

export interface RenderInput {
  rev: number;
  generatedAt: number;
  facts: FactEntry[];
  projects: ProjectEntry[];
  prefs: PrefEntry[];
  episodes: EpisodeDay[];
  kb: Map<string, KbEntry[]>;
  tools: ToolEntry[];
  excluded: Partial<Record<ShareExcludeReason, number>>;
  /** 被整份降级为 stats-only 的文件路径（只写条目数） */
  statsOnly?: ReadonlySet<string>;
}

const HEADER = (title: string, i: RenderInput): string =>
  `# ${title}\n\n<!-- rev=${i.rev} generated=${new Date(i.generatedAt).toISOString()} -->\n`
  + `> 由记忆内核单向生成，**只读**；手改会被下次导出覆盖。写回请用 MCP \`share_write\`。\n`;

/** 单行化 + 上限：投影是给人/Agent 读的摘要，不搬运整段长文 */
export function oneLine(text: string, max = 500): string {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  return s.length <= max ? s : `${s.slice(0, max - 1)}…`;
}

const dateOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** 项目 ID 作为文件名：只允许安全字符，其余用 %XX（不产生路径分隔符） */
export function safeProjectFile(projectId: string): string {
  const safe = String(projectId).replace(/[^A-Za-z0-9._-]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`);
  return `kb/${safe || '_'}.md`;
}

export function renderFactMd(i: RenderInput): string {
  if (i.statsOnly?.has('FACT.md')) {
    return `${HEADER('稳定事实（FACT）', i)}\n已降级为统计视图：${i.facts.length} 条（内容因注入拦截率超限未写入）。\n`;
  }
  const lines = [HEADER('稳定事实（FACT）', i)];
  lines.push('');
  for (const f of i.facts) {
    const meta = [`observed ${dateOf(f.observed_at)}`, `source ${f.source}`, `confidence ${f.confidence.toFixed(2)}`];
    if (f.valid_until) meta.push(`valid_until ${dateOf(f.valid_until)}`);
    lines.push(`- **[${f.project_id}]** ${oneLine(f.text)}  \n  <sub>${meta.join(' · ')} · mem ${f.mem_id}</sub>`);
  }
  if (i.facts.length === 0) lines.push('_暂无满足稳定度门槛的事实。_');
  lines.push('');
  return lines.join('\n');
}

export function renderUserMd(i: RenderInput): string {
  const lines = [`# 用户偏好（USER）\n\n<!-- rev=${i.rev} -->\n> 仅含已确认、非私密的偏好；不含账号、邮箱、令牌与绝对路径。\n`];
  const topics = [...new Set(i.prefs.map((p) => p.topic))].sort();
  for (const topic of topics) {
    lines.push(`\n## ${topic}\n`);
    for (const p of i.prefs.filter((x) => x.topic === topic)) {
      lines.push(`- ${oneLine(p.text, 300)}`);
    }
  }
  if (i.prefs.length === 0) lines.push('\n_暂无已确认偏好。_\n');
  return lines.join('\n');
}

export function renderProjectsMd(i: RenderInput): string {
  const lines = [HEADER('项目索引（PROJECTS）', i), '\n| 项目 | 名称 | 记忆 | 决策 | 置顶 | 最近活动 | kb |\n|---|---|---:|---:|---:|---|---|'];
  for (const p of i.projects) {
    const kb = p.memory_count > 0 ? `[kb](${safeProjectFile(p.project_id)})` : '—';
    lines.push(`| \`${p.project_id}\` | ${oneLine(p.name, 80)} | ${p.memory_count} | ${p.decision_count} | ${p.pinned_count} | ${dateOf(p.last_activity)} | ${kb} |`);
  }
  if (i.projects.length === 0) lines.push('\n_暂无项目。_\n');
  return lines.join('\n');
}

export function renderKbMd(projectId: string, entries: KbEntry[], i: RenderInput): string {
  const lines = [HEADER(`项目知识库：${projectId}`, i)];
  const sections: Array<[string, string]> = [
    ['decision', '决策'],
    ['pitfall', '踩坑'],
    ['insight', '洞察'],
    ['context', '上下文'],
  ];
  for (const [cat, label] of sections) {
    const rows = entries.filter((e) => e.category === cat).sort((a, b) => a.created_at - b.created_at);
    if (rows.length === 0) continue;
    lines.push(`\n## ${label}\n`);
    for (const e of rows.slice(-20)) {
      lines.push(`- ${dateOf(e.created_at)} · [${e.mem_id}] ${oneLine(e.text)}`);
    }
  }
  if (entries.length === 0) lines.push('\n_暂无条目。_\n');
  return lines.join('\n');
}

export function renderToolsMd(i: RenderInput): string {
  const lines = [HEADER('工具与环境（TOOLS）', i)];
  for (const t of i.tools) {
    lines.push(`\n## ${oneLine(t.name, 60)}\n\n${oneLine(t.text, 400)}\n\n<sub>observed ${dateOf(t.observed_at)}</sub>`);
  }
  if (i.tools.length === 0) lines.push('\n_暂无已确认工具事实。_\n');
  return lines.join('\n');
}

/** 自举文件：**不写绝对路径**（共享目录内禁止出现用户绝对路径），改为「本文件所在目录」 */
export function renderBootstrapMd(rev: number): string {
  return `# 共享记忆引导（rev ${rev}）

本文件所在目录即共享根，由记忆内核单向生成，**只读**。手改会被下次导出覆盖。

## 读取顺序
1. \`manifest.json\` —— 先看 rev 与文件清单
2. \`FACT.md\` —— 稳定事实（含 observed_at / source / confidence / valid_until）
3. \`PROJECTS.md\` —— 项目索引
4. \`kb/<当前项目>.md\` —— 决策 / 踩坑 / 约定
5. \`memory/<今天>.md\`（必要时加昨天）
6. \`USER.md\` —— 仅偏好；\`TOOLS.md\` —— 仅工具事实

禁止把 \`archive/\` 与 \`structured/*.json\` 放进对话上下文（token 与噪声）。

## 冲突优先级
用户当前指令 > 本地 AGENTS.md > 共享规则块 > FACT.md > kb/<项目>.md > memory/<日期>.md

## 写回
如需补充结论，调用 MCP \`share_write\`；**不要改本目录文件**。
`;
}

export function renderEpisodicMd(day: EpisodeDay): string {
  const lines = [`# ${day.date} 会话纪要\n\n> 按天蒸馏，每条 ≤120 字；只含非私密会话。\n`];
  for (const e of day.entries) {
    lines.push(`\n## ${oneLine(e.title, 100)}\n`);
    if (e.goal) lines.push(`- 目标：${oneLine(e.goal, 120)}`);
    for (const d of e.decisions) lines.push(`- 决策：${oneLine(d, 120)}`);
    for (const p of e.pitfalls) lines.push(`- 踩坑：${oneLine(p, 120)}`);
    for (const a of e.next_actions) lines.push(`- 待办：${oneLine(a, 120)}`);
    lines.push(`- 会话：\`${e.session_id}\` · 最近活动 ${dateOf(e.last_activity_at)}`);
  }
  return lines.join('\n');
}

export function renderStructured(i: RenderInput): Record<'facts' | 'projects' | 'prefs' | 'episodes', string> {
  const wrap = (kind: string, items: unknown): string =>
    `${JSON.stringify({ schema: `memagent.share.${kind}.v1`, rev: i.rev, generated_at: i.generatedAt, items }, null, 2)}\n`;
  return {
    facts: wrap('facts', i.facts),
    projects: wrap('projects', i.projects),
    prefs: wrap('prefs', i.prefs),
    episodes: wrap('episodes', i.episodes),
  };
}

/** 人格/身份只出改写建议，绝不自动合并 */
export function renderRewriteBriefs(i: RenderInput): { soul: string; identity: string } {
  const candidates = [
    ...i.facts.slice(0, 20).map((f) => `- [fact] ${oneLine(f.text, 160)}`),
    ...[...i.kb.values()].flat().filter((e) => e.category === 'decision').slice(0, 20).map((e) => `- [decision] ${oneLine(e.text, 160)}`),
  ].join('\n');
  const common = `# 改写建议（{KIND}）

> 本文件是**建议**，不会被自动写入 SOUL.md / IDENTITY.md。人格与身份不硬合并。
> 只有在用户明确同意后，手工挑选下列条目改写；冲突时以用户当前指令为准。

## 候选素材
${candidates || '_暂无。_'}
`;
  return {
    soul: common.replace('{KIND}', 'SOUL') + '\n## 建议改法\n\n- 把「长期稳定的价值取向」写进 SOUL.md。\n- 把「具体项目结论」留在共享投影，不要塞进人格文件。\n',
    identity: common.replace('{KIND}', 'IDENTITY') + '\n## 建议改法\n\n- 只补充角色/名称/职责，不复制项目事实。\n- 身份冲突时由用户裁决，不自动覆盖。\n',
  };
}

export function renderExpiredMd(texts: readonly string[], now: number): string {
  return `# 已过期事实（仅留档）\n\n> 生成于 ${new Date(now).toISOString()}；这些条目已过 \`valid_until\`，不再进 FACT.md，也不参与读取。\n\n${texts
    .map((t) => `- ${t.replace(/\r?\n/g, ' ')}`)
    .join('\n')}\n`;
}

export function renderExcludedMd(i: RenderInput): string {
  return `# 已排除条目（只写 reason 码，不写正文）

\`\`\`json
${JSON.stringify({ rev: i.rev, reasons: i.excluded }, null, 2)}
\`\`\`
`;
}
