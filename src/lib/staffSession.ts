// Glue between authentication (src/lib/auth.ts) and server-side sessions
// (src/lib/sessions.ts): starts a session after a successful login / MFA step
// and renews it from a refresh token.

import type { NextRequest, NextResponse } from 'next/server';
import { generateToken, buildAuthSessionForEmployeeId, type AuthUser } from '@/lib/auth';
import { createSession, rotateSession, setSessionCookies, revokeSessionByRefreshToken } from '@/lib/sessions';
import { getClientIp } from '@/lib/rateLimiter';
import { tokenAudience } from '@/lib/tenancy/host';
import { recordSecurityEvent } from '@/lib/securityAudit';

const metaOf = (request: NextRequest) => ({
  ip: getClientIp(request),
  userAgent: request.headers.get('user-agent'),
});

/** Creates the session row and sets both cookies on `response`. */
export async function startStaffSession(request: NextRequest, response: NextResponse, user: AuthUser): Promise<void> {
  const { sessionId, refreshToken } = await createSession(user.id, metaOf(request));
  setSessionCookies(response, generateToken(user, sessionId, tokenAudience(request.headers)), refreshToken);
}

/**
 * Exchanges a refresh token for a fresh access token built from the current
 * employee record. Returns null (caller clears cookies) when the token is
 * unknown/expired/revoked/reused or the employee is no longer active.
 */
export async function refreshStaffSession(request: NextRequest, refreshToken: string) {
  const rotation = await rotateSession(refreshToken, metaOf(request));
  if (!rotation.ok) {
    if (rotation.reason === 'reused') {
      // A refresh token used twice means it was copied: the session is revoked.
      await recordSecurityEvent({
        event: 'auth.session_reuse', outcome: 'failure', request,
        actor: { type: 'employee', id: rotation.employeeId }, detail: { sessionId: rotation.sessionId, action: 'session_revoked' },
      });
    }
    return null;
  }
  const user = await buildAuthSessionForEmployeeId(rotation.employeeId);
  if (!user) {
    // Deactivated (status != 1) or deleted: end the session for good.
    await revokeSessionByRefreshToken(rotation.refreshToken || refreshToken, 'employee_inactive');
    return null;
  }
  return {
    user,
    accessToken: generateToken(user, rotation.sessionId, tokenAudience(request.headers)),
    refreshToken: rotation.refreshToken,
  };
}
