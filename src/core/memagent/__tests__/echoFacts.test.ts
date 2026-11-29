import { describe, expect, it } from 'vitest';
import {
  actualFact, canonicalJson, derivedFact, estimatedFact, hashEchoSnapshot,
  notApplicableFact, providerFact, staleFact, unavailableFact,
} from '../echoFacts.ts';

describe('R0-T EchoFact 质量与快照规范化', () => {
  it('不同来源事实保留各自质量标签，不互相冒充', () => {
    expect(actualFact(1, 'ledger').quality).toBe('actual');
    expect(providerFact(1, 'provider').quality).toBe('provider_reported');
    expect(derivedFact(1, 'ledger', 'sum').quality).toBe('derived');
    expect(estimatedFact(1, 'estimate', 'chars_div_2').quality).toBe('estimated');
    expect(unavailableFact('ledger', 'missing')).toMatchObject({ value: null, quality: 'unavailable' });
    expect(staleFact('ledger', 'expired')).toMatchObject({ value: null, quality: 'stale' });
    expect(notApplicableFact('ledger', 'not_used')).toMatchObject({ value: null, quality: 'not_applicable' });
  });

  it('规范 JSON 按键排序，数组顺序不变，相同事实得到相同哈希', () => {
    expect(canonicalJson({ b: 2, a: [1, 2] })).toBe('{"a":[1,2],"b":2}');
    expect(hashEchoSnapshot({ b: 2, a: [1, 2] })).toBe(hashEchoSnapshot({ a: [1, 2], b: 2 }));
    expect(hashEchoSnapshot({ a: [1, 2] })).not.toBe(hashEchoSnapshot({ a: [2, 1] }));
    expect(hashEchoSnapshot({ a: null })).not.toBe(hashEchoSnapshot({ a: 0 }));
  });
});
