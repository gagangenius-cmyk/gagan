// Sign-in for platform admins - the people who confirm payments and run the
// platform console. Separate from workspace employees in every way: its own
// table (platform_admins in the control plane), its own signing key, its own
// cookies, and only on the hosts in PLATFORM_ADMIN_HOSTS. TOTP is mandatory:
// enrolled at the first sign-in, asked at every one.

import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { NextRequest, NextResponse } from 'next/server';
import type mysql from 'mysql2/promise';
import { controlPool } from '@/lib/tenancy/control';
import { hostFromHeaders, isMultiTenant, normalizeHost } from '@/lib/tenancy/host';

export const SESSION_COOKIE = 'platform-session';
export const MFA_COOKIE = 'platform-mfa';
const SESSION_SECONDS = 8 * 60 * 60;
const MFA_SECONDS = 5 * 60;
const AUDIENCE = 'platform-admin';

export type PlatformAdmin = {
  id: number;
  username: string;
  name: string;
  email: string | null;
  mfa_enabled: number;
  mfa_secret_encrypted: string | null;
  status: number;
};

/** True when the platform console is served on this host. */
export function isPlatformHost(host: string): boolean {
  if (!isMultiTenant()) return false;
  const allowed = (process.env.PLATFORM_ADMIN_HOSTS || '').split(',').map(normalizeHost).filter(Boolean);
  return allowed.includes(normalizeHost(host));
}

function signingKey(): Buffer {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error('JWT_SECRET is not set');
  // Derived, so a workspace token can never pass as a platform one.
  return crypto.createHmac('sha256', secret).update('platform-admin-session').digest();
}

type Claims = { sub: string; stage: 'session' | 'verify' | 'enrol' };

export function signPlatformToken(adminId: number, stage: Claims['stage']): string {
  return jwt.sign({ stage }, signingKey(), {
    subject: String(adminId),
    audience: AUDIENCE,
    algorithm: 'HS256',
    expiresIn: stage === 'session' ? SESSION_SECONDS : MFA_SECONDS,
  });
}

export function verifyPlatformToken(token: string | undefined, stages: Claims['stage'][]): { adminId: number; stage: Claims['stage'] } | null {
  if (!token) return null;
  try {
    const claims = jwt.verify(token, signingKey(), { audience: AUDIENCE, algorithms: ['HS256'] }) as jwt.JwtPayload & Claims;
    const adminId = Number(claims.sub);
    if (!Number.isInteger(adminId) || !stages.includes(claims.stage)) return null;
    return { adminId, stage: claims.stage };
  } catch {
    return null;
  }
}

const cookieOptions = (maxAge: number) => ({
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'strict' as const,
  path: '/',
  maxAge,
});

export function setSessionCookie(response: NextResponse, adminId: number): void {
  response.cookies.set(SESSION_COOKIE, signPlatformToken(adminId, 'session'), cookieOptions(SESSION_SECONDS));
  response.cookies.set(MFA_COOKIE, '', cookieOptions(0));
}

export function setMfaCookie(response: NextResponse, adminId: number, stage: 'verify' | 'enrol'): void {
  response.cookies.set(MFA_COOKIE, signPlatformToken(adminId, stage), cookieOptions(MFA_SECONDS));
}

export function clearPlatformCookies(response: NextResponse): void {
  response.cookies.set(SESSION_COOKIE, '', cookieOptions(0));
  response.cookies.set(MFA_COOKIE, '', cookieOptions(0));
}

export async function getPlatformAdmin(where: { id: number } | { username: string }): Promise<(PlatformAdmin & { password_hash: string }) | null> {
  const [rows] = await controlPool().query<mysql.RowDataPacket[]>(
    'id' in where ? 'SELECT * FROM platform_admins WHERE id = ?' : 'SELECT * FROM platform_admins WHERE username = ?',
    ['id' in where ? where.id : where.username],
  );
  return (rows[0] as (PlatformAdmin & { password_hash: string }) | undefined) ?? null;
}

export const notFound = () => NextResponse.json({ error: 'Not found' }, { status: 404 });

/** Only on a platform host; 404 elsewhere so the console cannot be found from a workspace. */
export const onPlatformHost = (request: NextRequest) => isPlatformHost(hostFromHeaders(request.headers));

/** The signed-in platform admin (session cookie, MFA done, still active) - or the response to return. */
export async function requirePlatformAdmin(request: NextRequest): Promise<PlatformAdmin | NextResponse> {
  if (!onPlatformHost(request)) return notFound();
  const session = verifyPlatformToken(request.cookies.get(SESSION_COOKIE)?.value, ['session']);
  if (!session) return NextResponse.json({ error: 'Sign in again' }, { status: 401 });
  const admin = await getPlatformAdmin({ id: session.adminId });
  if (!admin || admin.status !== 1 || admin.mfa_enabled !== 1) {
    return NextResponse.json({ error: 'Sign in again' }, { status: 401 });
  }
  const { password_hash: _omit, ...safe } = admin;
  void _omit;
  return safe;
}

export const platformActor = (admin: Pick<PlatformAdmin, 'id' | 'username'>) => `platform:${admin.username}`;
