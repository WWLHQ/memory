// 批次159/160 QUAL-07：会话采集/存储域拆分后对外 API 不变（re-export 同一引用 + 行映射/源清单/表结构独立可用）
// @vitest-environment node
// （批次160 起本文件含 sessionStoreSchema 的 node:sqlite 用例，需要 Node 环境）
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import * as collector from '../sessionCollector.ts';
import * as parsers from '../sessionParsers.ts';
import * as sources from '../sessionSources.ts';
import { clampInt, escapeLike, rowToTurn } from '../sessionStoreRows.ts';
import { SESSION_SCHEMA_SQL, ensureSessionSchema } from '../sessionStoreSchema.ts';

describe('批次159 QUAL-07：sessionCollector → sessionParsers 拆分', () => {
  it('解析器仍从 sessionCollector 导出，且与 sessionParsers 是同一函数引用', () => {
    const names = [
      'parseClaudeJsonl', 'parseCodexJsonl', 'parseScnetJsonl', 'parseWorkbuddyMd', 'parseWorkbuddyJsonl',
      'parseDshProjcache', 'parseWebchatMd', 'stripPluginInjection', 'isPluginInjected',
      'readHermesSessions', 'readZcodeSessions', 'findHermesCnDb',
    ] as const;
    for (const k of names) expect(typeof (collector as Record<string, unknown>)[k], k).toBe('function');
    expect(collector.parseClaudeJsonl).toBe(parsers.parseClaudeJsonl);
    expect(collector.parseWorkbuddyJsonl).toBe(parsers.parseWorkbuddyJsonl);
    expect(collector.stripPluginInjection).toBe(parsers.stripPluginInjection);
  });
});

describe('批次159 QUAL-07：sessionStore → sessionStoreRows 拆分', () => {
  it('rowToTurn 只透出领域字段（ts/mem_id/meta_json 为 null 时不带键，role 非 assistant 归一为 user）', () => {
    const t = rowToTurn({
      turn_id: 't1', session_id: 's1', seq: 2, role: 'weird', content: '正文', content_sha: 'sha',
      ts: null, chars: 2, mem_id: null, meta_json: null,
    });
    expect(t).toEqual({ turn_id: 't1', session_id: 's1', seq: 2, role: 'user', content: '正文', content_sha: 'sha', chars: 2 });
  });

  it('clampInt / escapeLike 行为保持', () => {
    expect(clampInt('x', 0, 10, 3)).toBe(3);
    expect(clampInt(99, 0, 10, 3)).toBe(10);
    expect(clampInt(2.9, 0, 10, 3)).toBe(2);
    expect(escapeLike('a%b_c\\d')).toBe('a\\%b\\_c\\\\d');
  });
});

describe('批次160 QUAL-07：sessionCollector → sessionSources 拆分', () => {
  it('源清单/归口函数仍从 sessionCollector 导出，且与 sessionSources 是同一函数引用', () => {
    const names = [
      'defaultAgentSources', 'unsupportedAgentSessionSources', 'agentSessionInventory', 'buildAgentCoverage',
      'normalizeAgentName', 'webchatSiteOf', 'agentFor', 'webchatExportSource',
    ] as const;
    for (const k of names) expect(typeof (collector as Record<string, unknown>)[k], k).toBe('function');
    expect(collector.defaultAgentSources).toBe(sources.defaultAgentSources);
    expect(collector.webchatExportSource).toBe(sources.webchatExportSource);
    expect(collector.buildAgentCoverage).toBe(sources.buildAgentCoverage);
  });

  it('defaultAgentSources 只列真实存在的目录（缺失的 Agent 源不编造），webchatExportSource 固定双角色', () => {
    const srcs = sources.defaultAgentSources({ home: '/__no_such_home__', appData: '/__no_such_appdata__', workbuddyRoot: '/__no_such_wb__' });
    expect(Array.isArray(srcs)).toBe(true);
    for (const s of srcs) expect(s.dir.length).toBeGreaterThan(0);
    const wc = sources.webchatExportSource('/tmp/chat-exports');
    expect(wc.roles).toEqual(['user', 'assistant']);
    expect(wc.parser).toBe('webchat-md');
    expect(sources.agentFor(wc, 'deepseek/2026-01-01.md')).toBe('webchat-export:deepseek');
  });
});

describe('批次160 QUAL-07：sessionStore → sessionStoreSchema 拆分', () => {
  it('ensureSessionSchema 建齐四张表；旧库缺 Phase 2 列时补齐；重复调用幂等', () => {
    const db = new DatabaseSync(':memory:');
    try {
      // 模拟 Phase 2 之前的旧库：sessions 存在但缺 pinned / archived_at / legacy_key
      db.exec(`CREATE TABLE sessions (
        session_id TEXT PRIMARY KEY, session_key TEXT NOT NULL UNIQUE, project_id TEXT NOT NULL,
        source_agent TEXT NOT NULL, title TEXT NOT NULL, status TEXT NOT NULL, visibility TEXT NOT NULL,
        last_activity_at INTEGER NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
      )`);
      ensureSessionSchema(db);
      ensureSessionSchema(db); // 幂等：不报错、不重复建
      const cols = (db.prepare('PRAGMA table_info(sessions)').all() as Array<{ name: string }>).map((c) => c.name);
      expect(cols).toEqual(expect.arrayContaining(['pinned', 'archived_at', 'legacy_key']));
      const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>).map((t) => t.name);
      expect(tables).toEqual(expect.arrayContaining(['sessions', 'session_turns', 'session_source_health', 'handoff_offers']));
      expect(SESSION_SCHEMA_SQL).toContain('CREATE TABLE IF NOT EXISTS handoff_offers');
    } finally {
      db.close();
    }
  });
});
