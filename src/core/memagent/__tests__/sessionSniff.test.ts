// 通用会话库嗅探回归（2026-12-13，C 层）：只凭结构识别（JSONL 的 role/content 行、Markdown 的
// ## User/## Assistant 小节），命中才注册采集源；识别不了如实报「未嗅探到」，不造假。
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import {
  agentSessionInventory, defaultAgentSources, genericSessionDirs, sniffSessionStore,
} from '../sessionCollector.ts';

describe('sniffSessionStore（结构嗅探）', () => {
  test('JSONL：有 role + content 行 → parser=jsonl', () => {
    const d = mkdtempSync(join(tmpdir(), 'sniff-jsonl-'));
    try {
      mkdirSync(join(d, 'sessions'));
      writeFileSync(
        join(d, 'sessions', 'a.jsonl'),
        `${JSON.stringify({ role: 'user', content: 'hi' })}\n${JSON.stringify({ role: 'assistant', content: 'yo' })}\n`,
      );
      expect(sniffSessionStore(d)).toEqual({ dir: join(d, 'sessions'), parser: 'jsonl' });
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });

  test('Markdown：## User / ## Assistant 小节 → parser=markdown', () => {
    const d = mkdtempSync(join(tmpdir(), 'sniff-md-'));
    try {
      writeFileSync(join(d, 'chat.md'), '# Session\n\n## User\n你好\n\n## Assistant\n在的\n');
      expect(sniffSessionStore(d)).toEqual({ dir: d, parser: 'markdown' });
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });

  test('结构不符 → null（普通日志/配置不注册采集源）', () => {
    const d = mkdtempSync(join(tmpdir(), 'sniff-none-'));
    try {
      writeFileSync(join(d, 'app.log'), 'boot ok\n');
      writeFileSync(join(d, 'settings.json'), '{"theme":"dark"}');
      writeFileSync(join(d, 'notes.md'), '# 标题\n普通正文\n');
      expect(sniffSessionStore(d)).toBeNull();
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });
});

describe('通用会话覆盖（默认源 + 覆盖表）', () => {
  const homeWith = (name: string): string => {
    const home = mkdtempSync(join(tmpdir(), 'generic-home-'));
    const dir = join(home, 'AppData', 'Roaming', name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'chat.jsonl'), `${JSON.stringify({ role: 'user', content: 'hello' })}\n`);
    return home;
  };

  test('候选目录按名字推导（%APPDATA%/<名字>）', () => {
    const home = homeWith('Acme Agent');
    try {
      expect(genericSessionDirs('Acme Agent', home)).toContain(join(home, 'AppData', 'Roaming', 'Acme Agent'));
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test('未登记适配器的 Agent 被结构嗅探命中 → 注册采集源 + 覆盖状态 source', () => {
    const home = homeWith('Acme Agent');
    try {
      const sources = defaultAgentSources({ home, agents: ['Acme Agent'] });
      const hit = sources.find((s) => s.name === 'acme-agent');
      expect(hit).toMatchObject({ parser: 'jsonl', dir: join(home, 'AppData', 'Roaming', 'Acme Agent') });
      const inv = agentSessionInventory(['Acme Agent'], { home, appData: join(home, 'AppData', 'Roaming') });
      expect(inv[0]).toMatchObject({ agent: 'Acme Agent', state: 'source', sources: ['acme-agent'] });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test('嗅探不到会话文件 → no_store 且原因说明（不冒充已适配）', () => {
    const home = mkdtempSync(join(tmpdir(), 'generic-empty-'));
    try {
      mkdirSync(join(home, 'AppData', 'Roaming', 'Quiet Agent'), { recursive: true });
      const inv = agentSessionInventory(['Quiet Agent'], { home, appData: join(home, 'AppData', 'Roaming') });
      expect(inv[0].state).toBe('no_store');
      expect(inv[0].reason).toContain('未嗅探到');
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
