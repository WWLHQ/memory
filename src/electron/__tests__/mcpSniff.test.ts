// 通用 MCP 配置嗅探回归（2026-12-13，B 层）：只认结构证据——
// 「文件名像」不算，必须真的读到 mcpServers/mcp_servers 服务表才生成运行时配方。
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import {
  autoSpecFromHit, autoSpecId, buildAutoMcpSpecs, detectMcpSurface, sniffMcpConfig, sanitizeGenericAgents,
} from '../mcpSniff.ts';

describe('detectMcpSurface（结构判定）', () => {
  test('JSON：有 mcpServers 才算配置面，普通设置文件不算', () => {
    expect(detectMcpSurface('{"mcpServers":{"x":{"url":"http://a"}}}', 'json')?.keys).toEqual(['x']);
    expect(detectMcpSurface('{"theme":"dark"}', 'json')).toBeNull();
    expect(detectMcpSurface('{bad json', 'json')).toBeNull();
    // mcpServers 不是对象（数组/null）时同样不认
    expect(detectMcpSurface('{"mcpServers":[]}', 'json')).toBeNull();
  });

  test('TOML：段名 [mcp_servers.<name>]', () => {
    expect(detectMcpSurface('[mcp_servers.foo]\nurl = "http://a"\n', 'toml')?.keys).toEqual(['foo']);
    expect(detectMcpSurface('[other]\nurl = "http://a"\n', 'toml')).toBeNull();
  });

  test('YAML 映射：顶层 mcp_servers:', () => {
    const y = 'mcp_servers:\n  foo:\n    url: http://a\n';
    expect(detectMcpSurface(y, 'yaml-map')?.keys).toContain('foo');
    expect(detectMcpSurface('model:\n  name: x\n', 'yaml-map')).toBeNull();
  });
});

describe('sniffMcpConfig（按目录嗅探）', () => {
  test('安装目录里有真配置 → 命中并给出格式/服务名', () => {
    const d = mkdtempSync(join(tmpdir(), 'sniff-hit-'));
    try {
      writeFileSync(join(d, 'mcp.json'), JSON.stringify({ mcpServers: { 'MultiAgent Memory': { url: 'http://x' } } }));
      const hit = sniffMcpConfig([d]);
      expect(hit).toMatchObject({ format: 'json', serverKey: 'MultiAgent Memory' });
      expect(hit?.path).toBe(join(d, 'mcp.json'));
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });

  test('只有同名但内容无关的配置文件 → 不命中（不猜着写）', () => {
    const d = mkdtempSync(join(tmpdir(), 'sniff-miss-'));
    try {
      mkdirSync(join(d, 'config'));
      writeFileSync(join(d, 'settings.json'), JSON.stringify({ editor: { fontSize: 12 } }));
      writeFileSync(join(d, 'config', 'config.yaml'), 'model: gpt\n');
      expect(sniffMcpConfig([d])).toBeNull();
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });
});

describe('运行时配方（auto:<slug>）', () => {
  test('id 稳定可复现；配方指向真实文件且可写', () => {
    const d = mkdtempSync(join(tmpdir(), 'sniff-spec-'));
    try {
      writeFileSync(join(d, 'mcp.json'), '{"mcpServers":{}}');
      const hit = sniffMcpConfig([d])!;
      const spec = autoSpecFromHit('Acme Agent', hit);
      expect(spec.id).toBe(autoSpecId('Acme Agent'));
      expect(spec.id.startsWith('auto:')).toBe(true);
      expect(spec.configPath).toBe(hit.path);
      expect(spec.writable).toBe(true);
      expect(autoSpecId('Acme Agent')).toBe(spec.id);
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });

  test('批量：命中出配方；未命中只回候选文件清单（如实降级）', () => {
    const a = mkdtempSync(join(tmpdir(), 'sniff-batch-a-'));
    const b = mkdtempSync(join(tmpdir(), 'sniff-batch-b-'));
    try {
      writeFileSync(join(a, 'mcp.json'), '{"mcpServers":{"svc":{}}}');
      writeFileSync(join(b, 'config.json'), '{"theme":"dark"}');
      const r = buildAutoMcpSpecs([
        { name: 'Agent Hit', dirs: [a] },
        { name: 'Agent Miss', dirs: [b] },
      ]);
      expect(r.specs.map((s) => s.name)).toEqual(['Agent Hit']);
      expect(r.sniffed['Agent Hit']).toBe(join(a, 'mcp.json'));
      expect(r.candidates['Agent Miss']?.length).toBe(1);
    } finally {
      rmSync(a, { recursive: true, force: true });
      rmSync(b, { recursive: true, force: true });
    }
  });
});

describe('sanitizeGenericAgents（P3-05 输入防护）', () => {
  test('保留合法的任意盘符安装目录，不误伤', () => {
    const r = sanitizeGenericAgents([
      { name: 'Acme', dirs: ['D:\\Tools\\Acme', 'C:\\Program Files\\Acme'] },
    ]);
    expect(r).toEqual([{ name: 'Acme', dirs: ['D:\\Tools\\Acme', 'C:\\Program Files\\Acme'] }]);
  });

  test('拒绝文件系统根 / Windows 系统目录 / 超长路径', () => {
    const r = sanitizeGenericAgents([
      { name: 'Bad', dirs: ['C:\\', 'D:/', '/', 'C:\\Windows\\System32', '/etc', 'x'.repeat(2000), 'C:\\Program Files\\Good'] },
    ]);
    expect(r[0].dirs).toEqual(['C:\\Program Files\\Good']);
  });

  test('拒绝非数组/非字符串/空 name/无有效 dirs；数量与每项 dirs 有上限', () => {
    expect(sanitizeGenericAgents(null)).toEqual([]);
    expect(sanitizeGenericAgents([{ name: '', dirs: ['C:\\ok'] }])).toEqual([]);
    expect(sanitizeGenericAgents([{ name: 'X', dirs: [123, null] }])).toEqual([]);
    const many = Array.from({ length: 100 }, (_, i) => ({ name: `A${i}`, dirs: ['C:\\ok'] }));
    expect(sanitizeGenericAgents(many).length).toBe(40);
    const manyDirs = { name: 'Y', dirs: Array.from({ length: 50 }, (_, i) => `C:\\ok${i}`) };
    expect(sanitizeGenericAgents([manyDirs])[0].dirs.length).toBe(12);
  });
});

describe('批次149（BUG-13/14/15）', () => {
  test('BUG-13：`..` 绕到系统目录、UNC、设备路径一律拒绝（旧实现只看原始字符串）', () => {
    const r = sanitizeGenericAgents([
      {
        name: 'Bad',
        dirs: [
          'C:\\Tools\\..\\..\\..\\Windows\\System32',
          'C:\\Tools\\..\\..\\..\\ProgramData\\x',
          '\\\\server\\share',
          '\\\\?\\GLOBALROOT',
          'C:\\Program Files\\Good',
        ],
      },
    ]);
    expect(r[0].dirs).toEqual(['C:\\Program Files\\Good']);
  });

  test('BUG-13：name 带路径分隔符或 `..` 一律拒绝（它会被拼进 genericUserDirs 的路径）', () => {
    expect(sanitizeGenericAgents([{ name: '..\\..\\Windows', dirs: ['C:\\ok'] }])).toEqual([]);
    expect(sanitizeGenericAgents([{ name: 'a/b', dirs: ['C:\\ok'] }])).toEqual([]);
    expect(sanitizeGenericAgents([{ name: 'a\\b', dirs: ['C:\\ok'] }])).toEqual([]);
    // 正常名字（含中文、空格、点、下划线）不被误伤
    expect(sanitizeGenericAgents([{ name: 'Acme Agent 测试_v1.2', dirs: ['C:\\ok'] }])).toHaveLength(1);
  });

  test('BUG-14：YAML 只在 mcp_servers 块内取直接子键（不再抓到更前面的 model/providers）', () => {
    const yml = [
      'model: gpt-4',
      'providers:',
      '  openai:',
      '    key: xxx',
      'mcp_servers:',
      '  hermes_tools:',
      '    url: http://127.0.0.1:1/mcp',
      '    timeout: 30',
      'logging:',
      '  level: info',
    ].join('\n');
    const surface = detectMcpSurface(yml, 'yaml-map')!;
    expect(surface.keys).toEqual(['hermes_tools']);
  });

  test('BUG-14：块后仍有其它顶层段时不得越界取值', () => {
    const yml = 'mcp_servers:\n  svc_a:\n    url: http://x\nother:\n  svc_b:\n    url: http://y\n';
    const surface = detectMcpSurface(yml, 'yaml-map')!;
    expect(surface.keys).toEqual(['svc_a']);
  });

  test('BUG-15：id 必须全 ASCII（中文名走稳定短哈希，与显示名解耦）', () => {
    // 旧实现保留 \u4e00-\u9fa5 → `auto:计算服务` 被写进 HTTP 头值 → 非 ASCII 头非法，连不上/身份丢失
    const cn = autoSpecId('计算服务');
    expect(/^auto:[a-z0-9-]+$/.test(cn)).toBe(true);
    expect(cn).toBe(autoSpecId('计算服务')); // 同一名字稳定复现
    expect(cn).not.toBe(autoSpecId('另一个服务'));
    // 已经是 ASCII 的名字仍走可读 slug
    expect(autoSpecId('Acme Agent')).toBe('auto:acme-agent');
  });
});
