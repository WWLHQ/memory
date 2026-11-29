import { sha256hex } from './sync.ts';

export type FactQuality =
  | 'actual'
  | 'provider_reported'
  | 'derived'
  | 'estimated'
  | 'mixed'
  | 'unavailable'
  | 'stale'
  | 'not_applicable';

export interface EchoFact<T> {
  value: T | null;
  quality: FactQuality;
  source: string;
  method?: string;
  observed_at?: number;
  reason?: string;
}

export function actualFact<T>(value: T, source: string, observedAt?: number): EchoFact<T> {
  return { value, quality: 'actual', source, ...(observedAt === undefined ? {} : { observed_at: observedAt }) };
}

export function providerFact<T>(value: T, source: string, observedAt?: number): EchoFact<T> {
  return { value, quality: 'provider_reported', source, ...(observedAt === undefined ? {} : { observed_at: observedAt }) };
}

export function derivedFact<T>(value: T, source: string, method: string, observedAt?: number): EchoFact<T> {
  return { value, quality: 'derived', source, method, ...(observedAt === undefined ? {} : { observed_at: observedAt }) };
}

export function estimatedFact<T>(value: T, source: string, method: string, observedAt?: number): EchoFact<T> {
  return { value, quality: 'estimated', source, method, ...(observedAt === undefined ? {} : { observed_at: observedAt }) };
}

export function unavailableFact<T>(source: string, reason: string, observedAt?: number): EchoFact<T> {
  return { value: null, quality: 'unavailable', source, reason, ...(observedAt === undefined ? {} : { observed_at: observedAt }) };
}

export function staleFact<T>(source: string, reason: string, observedAt?: number): EchoFact<T> {
  return { value: null, quality: 'stale', source, reason, ...(observedAt === undefined ? {} : { observed_at: observedAt }) };
}

export function notApplicableFact<T>(source: string, reason: string): EchoFact<T> {
  return { value: null, quality: 'not_applicable', source, reason };
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`;
}

export function hashEchoSnapshot<T>(snapshot: T): string {
  return sha256hex(canonicalJson(snapshot));
}
