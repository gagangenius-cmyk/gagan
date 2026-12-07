import { afterEach, describe, expect, it, vi } from 'vitest';
import { guardIntakeRequest } from '@/lib/intakeGuard';

const request = (body: string, headers: Record<string, string> = {}) =>
  new Request('http://x/api', { method: 'POST', body, headers });

afterEach(() => vi.unstubAllEnvs());

describe('intake guard, no API keys configured', () => {
  it('accepts a JSON object', async () => expect((await guardIntakeRequest(request('{"a":1}'), '1.1.1.1')).ok).toBe(true));
  it('rejects an array', async () => expect((await guardIntakeRequest(request('[1]'), 'x')).ok).toBe(false));
  it('rejects invalid JSON', async () => expect((await guardIntakeRequest(request('{nope'), 'x')).ok).toBe(false));
  it('rejects an oversized body with 413', async () => {
    const result = await guardIntakeRequest(request(JSON.stringify({ a: 'x'.repeat(40000) })), 'x');
    expect(result.ok).toBe(false);
    expect(result.ok ? 0 : result.status).toBe(413);
  });
});

describe('intake guard with API keys', () => {
  const keys = () => vi.stubEnv('INTAKE_API_KEYS', 'k1-0123456789abcdef,k2-0123456789abcdef');
  it('requires a key', async () => {
    keys();
    const result = await guardIntakeRequest(request('{}'), 'x');
    expect(result.ok ? 0 : result.status).toBe(401);
  });
  it('rejects a wrong key', async () => {
    keys();
    expect((await guardIntakeRequest(request('{}', { 'x-api-key': 'k1-0123456789abcdeX' }), 'x')).ok).toBe(false);
  });
  it('accepts x-api-key and Bearer', async () => {
    keys();
    expect((await guardIntakeRequest(request('{}', { 'x-api-key': 'k2-0123456789abcdef' }), 'x')).ok).toBe(true);
    expect((await guardIntakeRequest(request('{}', { authorization: 'Bearer k1-0123456789abcdef' }), 'x')).ok).toBe(true);
  });
});
