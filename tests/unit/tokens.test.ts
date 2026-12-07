// C1 regression: every token kind shares one signing secret, so a staff route
// must refuse client-portal and MFA-pending tokens, foreign algorithms and
// (multi-tenant) tokens without a tenant audience.
import jwt from 'jsonwebtoken';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { generateMfaPendingToken, generateToken, verifyMfaPendingToken, verifyToken, type User } from '@/lib/auth';
import { generateClientToken, verifyClientToken } from '@/lib/clientAuth';
import { audienceMatches } from '@/lib/tenancy/host';

const SECRET = process.env.JWT_SECRET!;
const user: User = {
  id: 7, name: 'Test', email: 't@example.org', cemail: 't@example.org', role: 1, branch: 1, region: 1,
  type: 'staff', roleName: 'CEO', wfh: 0, permissions: ['leads.view'],
};

afterEach(() => vi.unstubAllEnvs());

describe('staff token verification', () => {
  it('accepts a staff session token', () => {
    expect(verifyToken(generateToken(user, 'sid-1'))?.id).toBe(7);
  });
  it('refuses a client-portal token', () => {
    const token = generateClientToken({ leadId: 5, email: 'c@example.org', name: 'Client' });
    expect(verifyClientToken(token)?.leadId).toBe(5);
    expect(verifyToken(token)).toBeNull();
  });
  it('refuses an MFA-pending token', () => {
    const token = generateMfaPendingToken(7);
    expect(verifyMfaPendingToken(token)).toBe(7);
    expect(verifyToken(token)).toBeNull();
  });
  it('a staff token is not a client token', () => {
    expect(verifyClientToken(generateToken(user))).toBeNull();
  });
  it('refuses unsigned (alg none) and wrongly signed tokens', () => {
    const claims = { id: 7, permissions: ['*'] };
    expect(verifyToken(jwt.sign(claims, '', { algorithm: 'none' } as jwt.SignOptions))).toBeNull();
    expect(verifyToken(jwt.sign(claims, 'another-secret-0123456789abcdef'))).toBeNull();
    expect(verifyToken(jwt.sign(claims, SECRET, { algorithm: 'HS512' }))).toBeNull();
  });
  it('refuses an expired token', () => {
    expect(verifyToken(jwt.sign({ ...user, exp: Math.floor(Date.now() / 1000) - 10 }, SECRET))).toBeNull();
  });
});

describe('multi-tenant audience', () => {
  const headers = (host: string) => new Headers({ host });
  it('refuses to mint a token without a tenant host', () => {
    vi.stubEnv('TENANCY_MODE', 'multi');
    expect(() => generateToken(user)).toThrow();
  });
  it('refuses a token without an audience', () => {
    const token = generateToken(user);
    vi.stubEnv('TENANCY_MODE', 'multi');
    expect(verifyToken(token)).toBeNull();
  });
  it('a token for tenant A does not match tenant B', () => {
    vi.stubEnv('TENANCY_MODE', 'multi');
    const claims = jwt.decode(generateToken(user, 's', 'acme.example.com')) as { aud?: string };
    expect(audienceMatches(claims, headers('acme.example.com:443'))).toBe(true);
    expect(audienceMatches(claims, headers('globex.example.com'))).toBe(false);
    expect(audienceMatches({}, headers('acme.example.com'))).toBe(false);
  });
});
