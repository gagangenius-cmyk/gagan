import { NextRequest, NextResponse } from 'next/server';
import { REFRESH_COOKIE, clearSessionCookies, setSessionCookies } from '@/lib/sessions';
import { refreshStaffSession } from '@/lib/staffSession';
import { consumeRateLimit, getClientIp } from '@/lib/rateLimiter';
import { captureError } from '@/lib/errorTracking';

// Called by the browser's fetch wrapper (src/contexts/AuthContext.tsx) when an
// API call returns 401 because the 15-minute access token expired.
export async function POST(request: NextRequest) {
  const limit = await consumeRateLimit(`auth-refresh:${getClientIp(request)}`, { windowMs: 60_000, maxAttempts: 60 });
  if (!limit.allowed) {
    return NextResponse.json({ error: 'Too many requests' }, { status: 429, headers: { 'Retry-After': String(limit.retryAfterSeconds) } });
  }

  const refreshToken = request.cookies.get(REFRESH_COOKIE)?.value;
  if (!refreshToken) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });

  try {
    const renewed = await refreshStaffSession(request, refreshToken);
    if (!renewed) {
      const response = NextResponse.json({ error: 'Session expired' }, { status: 401 });
      clearSessionCookies(response);
      return response;
    }
    const { user } = renewed;
    const response = NextResponse.json({
      user: {
        id: user.id, name: user.name, email: user.email, cemail: user.cemail, role: user.role,
        branch: user.branch, region: user.region, type: user.type, roleName: user.roleName,
        photo: user.photo, wfh: user.wfh, permissions: user.permissions, mustChangePassword: user.mustChangePassword,
      },
    });
    setSessionCookies(response, renewed.accessToken, renewed.refreshToken);
    return response;
  } catch (error) {
    console.error('Session refresh error:', error);
    captureError(error, { route: 'POST /api/auth/refresh' });
    return NextResponse.json({ error: 'Unable to refresh session' }, { status: 500 });
  }
}
