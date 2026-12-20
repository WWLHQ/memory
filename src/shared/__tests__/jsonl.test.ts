// 批次158 QUAL-03：共享 JSONL 写口与逐行边界（home 登录审计 / 内核审计账本共用）
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { appendJsonlLineSync, appendJsonlTextSync, jsonlLine, jsonlLineEntries } from '../jsonl.ts';

describe('shared/jsonl（批次158 QUAL-03）', () => {
  it('jsonlLine / appendJsonlLineSync / appendJsonlTextSync：逐行追加并返回字节数', () => {
    const dir = mkdtempSync(join(tmpdir(), 'jsonl-'));
    const file = join(dir, 'sample.jsonl');
    try {
      const a = { request_id: 'r1', text: '中文一行' };
      const n1 = appendJsonlLineSync(file, a);
      expect(n1).toBe(Buffer.byteLength(jsonlLine(a), 'utf8'));
      const n2 = appendJsonlTextSync(file, jsonlLine({ request_id: 'r2' }));
      expect(n2).toBeGreaterThan(0);
      expect(readFileSync(file, 'utf8')).toBe(`${JSON.stringify(a)}\n${JSON.stringify({ request_id: 'r2' })}\n`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('jsonlLineEntries：给出每行字节偏移，末尾无换行残行标记 hasNewline=false', () => {
    const raw = '{"a":1}\n\n{"b":2}\n{"half":';
    const entries = [...jsonlLineEntries(raw)];
    expect(entries.map((e) => e.line)).toEqual(['{"a":1}', '', '{"b":2}', '{"half":']);
    expect(entries.map((e) => e.start)).toEqual([0, 8, 9, 17]);
    expect(entries.map((e) => e.hasNewline)).toEqual([true, true, true, false]);
    expect(entries[3]?.isLast).toBe(true);
    expect(entries[3]?.next).toBe(Buffer.byteLength(raw, 'utf8'));
    expect(raw.slice(0, entries[3]?.start)).toBe('{"a":1}\n\n{"b":2}\n');
  });
});
