import { describe, expect, it } from 'vitest';
import { parseReflectInput, reflectBudget } from '../reflectContract.ts';
import { ReflectError } from '../reflectTypes.ts';

describe('Reflect 契约', () => {
  it('合法输入补默认值并裁剪空白，预算不能由调用方越级', () => {
    expect(parseReflectInput({ query: '  为什么这样设计  ' })).toMatchObject({
      query: '为什么这样设计', budget: 'medium', max_tokens: 1200, include_based_on: true, write_policy: 'read_only',
    });
    expect(reflectBudget('low', 4096).max_tokens).toBe(512);
    expect(() => parseReflectInput({ query: 'x', budget: 'low', max_tokens: 1200 })).toThrow(ReflectError);
  });

  it('未知字段、越界数值、非法枚举与非法 schema 全部拒绝', () => {
    for (const input of [
      { query: 'x', unknown: 1 }, { query: '' }, { query: 'x', max_tokens: 255 },
      { query: 'x', max_tokens: 4097 }, { query: 'x', budget: 'huge' },
      { query: 'x', include_based_on: 'yes' }, { query: 'x', write_policy: 'auto' },
      { query: 'x', response_schema: { $ref: 'https://example.invalid/schema' } },
      { query: 'x', response_schema: { type: 'object', properties: { x: { type: 'string', pattern: '(a+)+$' } } } },
      { query: 'x', response_schema: { type: 'object', additionalProperties: true } },
    ]) {
      expect(() => parseReflectInput(input)).toThrow(ReflectError);
    }
  });

  it('受限 schema 支持对象/数组/枚举，拒绝过深嵌套', () => {
    expect(() => parseReflectInput({ query: 'x', response_schema: {
      type: 'object', required: ['answer'], additionalProperties: false,
      properties: { answer: { type: 'string', maxLength: 100 }, refs: { type: 'array', items: { type: 'string', enum: ['E1'] } } },
    } })).not.toThrow();
    let schema: Record<string, unknown> = { type: 'string' };
    for (let i = 0; i < 8; i++) schema = { type: 'object', properties: { nested: schema } };
    expect(() => parseReflectInput({ query: 'x', response_schema: schema })).toThrow(ReflectError);
  });
});
