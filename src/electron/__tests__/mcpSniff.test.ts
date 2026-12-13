// 通用 MCP 配置嗅探回归（2026-12-13，B 层）：只认结构证据——
// 「文件名像」不算，必须真的读到 mcpServers/mcp_servers 服务表才生成运行时配方。
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import {
  autoSpecFromHit, autoSpecId, buildAutoMcpSpecs, detectMcpSurface, sniffMcpConfig,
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
