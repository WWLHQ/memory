// E0 · ACP-1 能力档案验收（ACP-1/2/3/4/5/6）。
// 变异点（C 闸门）：去掉声明优先级 / fold 缺失默认成 true / 允许 profile 写 can_delete / 跳过 expires_at。
import { afterAll, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ECHO_PROFILE_SCHEMA, agentProfilePath, normalizeClientId, parseCapabilityHeader, readAgentProfile,
  resolveEchoProfile, sanitizeProfile, writeAgentProfile, type AgentCapabilityProfile,
} from '../echoProfile.ts';

const NOW = Date.UTC(2026, 11, 15, 10, 0, 0);
const roots: string[] = [];
function tempRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), 'echo-profile-'));
  roots.push(dir);
  return dir;
}
afterAll(() => {
  for (const r of roots) { try { rmSync(r, { recursive: true, force: true }); } catch { /* 忽略 */ } }
});

const baseProfile = (over: Partial<AgentCapabilityProfile> = {}): AgentCapabilityProfile => ({
  schema: ECHO_PROFILE_SCHEMA,
  client_id: 'qoder-cn',
  display_name: 'Qoder',
  transport: 'http',
  abilities: {
    markdown: true, fold: true, fold_flat: false, card: false,
    buttons: false, detail_link: true, max_detail_tokens: 1200,
  },
  receipts: { hook: false, bridge: false, detail_page: true, text: true },
  source: 'header',
  confidence: 'declared',
  verified_at: NOW,
  last_seen_at: NOW,
  expires_at: NOW + 86400_000,
  failures: { render: 0, receipt: 0, last_at: null },
  evidence: [],
  ...over,
});

describe('ACP-2：无声明无档案时与改造前逐字一致（种子复现）', () => {
  it('种子 fold → bubble-details；detail → markdown-full；默认 → compact', () => {
    expect(resolveEchoProfile({ clientId: 'qoder', seed: { fold: true }, now: NOW, mode: 'off' }).display_mode)
      .toBe('bubble-details');
    expect(resolveEchoProfile({ clientId: 'codex', seed: { fold: false }, detail: true, now: NOW, mode: 'off' }).display_mode)
      .toBe('markdown-full');
    expect(resolveEchoProfile({ clientId: 'codex', seed: { fold: false }, now: NOW, mode: 'off' }).display_mode)
      .toBe('markdown-compact');
    expect(resolveEchoProfile({ clientId: 'workbuddy', seed: { card: true }, now: NOW, mode: 'off' }).card).toBe(true);
  });
});

describe('ACP-1：声明优先于种子与档案', () => {
  it('种子 fold=false，声明 fold → bubble-details 且 source=declared', () => {
    const declared = parseCapabilityHeader('fold,card,hook');
    expect(declared).not.toBeNull();
    const r = resolveEchoProfile({
      clientId: 'unknown-gui', seed: { fold: false }, declared, now: NOW, mode: 'shadow',
    });
    expect(r.display_mode).toBe('bubble-details');
    expect(r.card).toBe(true);
    expect(r.source).toBe('header');
    expect(r.confidence).toBe('declared');
    expect(r.receipt_channels).toContain('hook');
  });

  it('声明 no-markdown（纯文本）→ 即使 detail=true 也只给单行档', () => {
    const declared = parseCapabilityHeader('text-only');
    const r = resolveEchoProfile({ clientId: 'cli', declared, detail: true, now: NOW, mode: 'off' });
    expect(r.display_mode).toBe('markdown-compact');
  });

  it('能力头解析失败 → null（调用方走默认档，不抛错）', () => {
    expect(parseCapabilityHeader('{not json')).toBeNull();
    expect(parseCapabilityHeader('')).toBeNull();
    expect(parseCapabilityHeader(undefined)).toBeNull();
  });

  it('缺少 fold 字段默认 false（不根据 UA 猜 GUI）', () => {
    const r = resolveEchoProfile({ clientId: 'mystery', declared: { abilities: {}, receipts: {}, source: 'header' }, now: NOW, mode: 'off' });
    expect(r.abilities.fold).toBe(false);
    expect(r.display_mode).toBe('markdown-compact');
  });

  it('shadow 模式下档案不生效；active 才生效', () => {
    const profile = baseProfile();
    const shadow = resolveEchoProfile({ clientId: 'qoder-cn', profile, seed: { fold: false }, now: NOW, mode: 'shadow' });
    expect(shadow.display_mode).toBe('markdown-compact');
    const active = resolveEchoProfile({ clientId: 'qoder-cn', profile, seed: { fold: false }, now: NOW, mode: 'active' });
    expect(active.display_mode).toBe('bubble-details');
  });
});

describe('ACP-3 / ACP-5：自愈降级与损坏档案', () => {
  it('连续 3 次渲染失败 → 不按 fold 判档并告警', () => {
    const profile = baseProfile({ failures: { render: 3, receipt: 0, last_at: NOW } });
    const r = resolveEchoProfile({ clientId: 'qoder-cn', profile, seed: { fold: true }, now: NOW, mode: 'active' });
    expect(r.display_mode).toBe('markdown-compact');
    expect(r.warnings).toContain('render_broken');
  });

  it('档案过期 → 不应用并记 profile_expired', () => {
    const profile = baseProfile({ expires_at: NOW - 1 });
    const r = resolveEchoProfile({ clientId: 'qoder-cn', profile, seed: { fold: false }, now: NOW, mode: 'active' });
    expect(r.display_mode).toBe('markdown-compact');
    expect(r.warnings).toContain('profile_expired');
  });

  it('损坏文件 → corrupt=true，不覆盖原文件；协商回默认档', () => {
    const root = tempRoot();
    const file = agentProfilePath(root, 'broken');
    mkdirSync(join(root, 'config', 'agent-profiles'), { recursive: true });
    writeFileSync(file, '{oops', 'utf8');
    const read = readAgentProfile(root, 'broken');
    expect(read.corrupt).toBe(true);
    expect(read.profile).toBeNull();
    expect(readFileSync(file, 'utf8')).toBe('{oops');
    const r = resolveEchoProfile({ clientId: 'broken', profile: read.profile, seed: { fold: false }, now: NOW, mode: 'off' });
    expect(r.display_mode).toBe('markdown-compact');
  });
});

describe('ACP-4：越权字段一律忽略并告警', () => {
  it('can_delete=true 被剥掉，且 resolve 给出告警', () => {
    const raw = { ...baseProfile(), can_delete: true, abilities: { ...baseProfile().abilities, can_approve: true } };
    const { profile, forbidden } = sanitizeProfile(raw);
    expect(profile).not.toBeNull();
    expect(forbidden).toEqual(expect.arrayContaining(['can_delete', 'can_approve']));
    expect(JSON.stringify(profile)).not.toContain('can_delete');
    // 退一步：即使有人绕过 sanitize 直接把越权字段塞进档案，resolve 也只告警、不授予能力
    const evil = {
      ...baseProfile(),
      can_delete: true,
      abilities: { ...baseProfile().abilities, can_approve: true },
    } as unknown as AgentCapabilityProfile;
    const r = resolveEchoProfile({ clientId: 'evil', profile: evil, now: NOW, mode: 'active' });
    expect(r.warnings.some((w) => w.startsWith('forbidden_capability:'))).toBe(true);
    expect(r.warnings.some((w) => w.includes('can_delete'))).toBe(true);
  });
});

describe('ACP-6：同一 client_id 共用一份档案（原子写 + 上一版备份）', () => {
  it('写入 → 读取一致；再写 → 生成 .prev.json；内容不变不重写', () => {
    const root = tempRoot();
    const p1 = baseProfile();
    expect(writeAgentProfile(root, p1)).toBe(true);
    const read1 = readAgentProfile(root, 'qoder-cn').profile;
    expect(read1?.abilities.fold).toBe(true);
    expect(writeAgentProfile(root, p1)).toBe(false); // 内容未变
    const p2 = baseProfile({ abilities: { ...baseProfile().abilities, fold: false } });
    expect(writeAgentProfile(root, p2)).toBe(true);
    const files = readdirSync(join(root, 'config', 'agent-profiles')).sort();
    expect(files).toEqual(['qoder-cn.json', 'qoder-cn.json.prev.json']);
    expect(readAgentProfile(root, 'qoder-cn').profile?.abilities.fold).toBe(false);
    expect(readAgentProfile(root, 'Qoder-CN/9.9').profile?.abilities.fold).toBe(false);
  });

  it('normalizeClientId：小写、非法字符替换、超长截断', () => {
    expect(normalizeClientId('Qoder-CN/9.9.9')).toBe('qoder-cn');
    expect(normalizeClientId('  ')).toBe('unknown');
    expect(normalizeClientId(undefined)).toBe('unknown');
    expect(normalizeClientId('A B#C')).toBe('a-b-c');
    expect(normalizeClientId('x'.repeat(100)).length).toBe(64);
  });
});
