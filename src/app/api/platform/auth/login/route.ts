import { NextRequest, NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import { consumeRateLimit, getClientIp } from '@/lib/rateLimiter';
import { encryptSecret } from '@/lib/encryption';
import { buildOtpAuthUrl, generateTotpSecret } from '@/lib/totp';
import { controlPool } from '@/lib/tenancy/control';
import { getPlatformAdmin, notFound, onPlatformHost, setMfaCookie } from '@/lib/platform/auth';

export const dynamic = 'force-dynamic';

// Compared against when the username is unknown, so both cases take as long.
let dummyHash: string | undefined;
const dummy = () => (dummyHash ??= bcrypt.hashSync(`unused-${Date.now()}`, 12));
const failed = () => NextResponse.json({ error: 'Wrong username or password' }, { status: 401 });

// Step 1 of 2: username and password. Then the authenticator code (auth/mfa).
export async function POST(request: NextRequest) {
  if (!onPlatformHost(request)) return notFound();
  const ip = getClientIp(request);
  const body = (await request.json().catch(() => null)) as { username?: unknown; password?: unknown } | null;
  const username = String(body?.username ?? '').trim().slice(0, 60);
  const password = String(body?.password ?? '').slice(0, 200);

  for (const key of [`platform:admin-login:${ip}`, `platform:admin-login-user:${username.toLowerCase()}`]) {
    const limit = await consumeRateLimit(key, { windowMs: 15 * 60 * 1000, maxAttempts: 10 });
    if (!limit.allowed) {
      return NextResponse.json({ error: 'Too many attempts. Try again later.' }, { status: 429, headers: { 'Retry-After': String(limit.retryAfterSeconds) } });
    }
  }
  if (!username || !password) return failed();

  const admin = await getPlatformAdmin({ username });
  const valid = await bcrypt.compare(password, admin?.password_hash || dummy());
  if (!admin || !valid || admin.status !== 1) return failed();

  if (admin.mfa_enabled === 1 && admin.mfa_secret_encrypted) {
    const response = NextResponse.json({ mfa: 'verify' });
    setMfaCookie(response, admin.id, 'verify');
    return response;
  }
  // First sign-in: a fresh authenticator secret, active once a code from it is entered.
  const secret = generateTotpSecret();
  await controlPool().query('UPDATE platform_admins SET mfa_secret_encrypted = ?, mfa_enabled = 0 WHERE id = ?', [encryptSecret(secret), admin.id]);
  const response = NextResponse.json({
    mfa: 'enrol',
    secret,
    otpauthUrl: buildOtpAuthUrl({ secret, accountName: admin.username, issuer: process.env.PLATFORM_NAME || 'CRM Platform' }),
  });
  setMfaCookie(response, admin.id, 'enrol');
  return response;
}
