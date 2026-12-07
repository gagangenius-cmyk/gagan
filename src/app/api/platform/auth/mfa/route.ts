import { NextRequest, NextResponse } from 'next/server';
import { consumeRateLimit } from '@/lib/rateLimiter';
import { decryptSecret } from '@/lib/encryption';
import { verifyTotpCode } from '@/lib/totp';
import { controlPool, recordControlAudit } from '@/lib/tenancy/control';
import {
  getPlatformAdmin, MFA_COOKIE, notFound, onPlatformHost, platformActor, setSessionCookie, verifyPlatformToken,
} from '@/lib/platform/auth';

export const dynamic = 'force-dynamic';

declare global {
  // Last accepted code per admin, so a code cannot be used twice.
  var __dmPlatformUsedCodes: Map<number, string> | undefined;
}
const usedCodes = (globalThis.__dmPlatformUsedCodes ??= new Map());

// Step 2 of 2: the authenticator code. Completes enrolment on first sign-in.
export async function POST(request: NextRequest) {
  if (!onPlatformHost(request)) return notFound();
  const pending = verifyPlatformToken(request.cookies.get(MFA_COOKIE)?.value, ['verify', 'enrol']);
  if (!pending) return NextResponse.json({ error: 'Sign in again' }, { status: 401 });

  const limit = await consumeRateLimit(`platform:admin-mfa:${pending.adminId}`, { windowMs: 15 * 60 * 1000, maxAttempts: 8 });
  if (!limit.allowed) return NextResponse.json({ error: 'Too many attempts. Try again later.' }, { status: 429 });

  const admin = await getPlatformAdmin({ id: pending.adminId });
  if (!admin || admin.status !== 1 || !admin.mfa_secret_encrypted) return NextResponse.json({ error: 'Sign in again' }, { status: 401 });
  if (pending.stage === 'verify' && admin.mfa_enabled !== 1) return NextResponse.json({ error: 'Sign in again' }, { status: 401 });

  const body = (await request.json().catch(() => null)) as { code?: unknown } | null;
  const code = String(body?.code ?? '').replace(/\s+/g, '');
  const secretKey = `${admin.id}:${code}`;
  if (!verifyTotpCode(decryptSecret(admin.mfa_secret_encrypted), code) || usedCodes.get(admin.id) === secretKey) {
    return NextResponse.json({ error: 'That code is not valid' }, { status: 401 });
  }
  usedCodes.set(admin.id, secretKey);

  await controlPool().query('UPDATE platform_admins SET mfa_enabled = 1, last_login_at = UTC_TIMESTAMP() WHERE id = ?', [admin.id]);
  await recordControlAudit(null, platformActor(admin), pending.stage === 'enrol' ? 'platform.mfa_enrolled' : 'platform.login', null);
  const response = NextResponse.json({ success: true });
  setSessionCookie(response, admin.id);
  return response;
}
