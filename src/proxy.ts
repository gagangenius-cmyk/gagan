import { NextRequest, NextResponse } from 'next/server';
import { hostFromHeaders, isMultiTenant } from '@/lib/tenancy/host';
import { resolveTenantByHost, SERVABLE_STATUSES } from '@/lib/tenancy/control';
import { billingGate } from '@/lib/billing/gate';

// Next.js 16 request proxy (formerly middleware). Runs before every /api route.
//
// CSRF defence: the staff and client sessions are cookies, so a page on
// another site could make the browser send them along with a forged
// POST/PUT/DELETE. SameSite=Lax already blocks most of that; this adds a hard
// check that state-changing API requests sent by a browser come from our own
// origin. Requests without Origin and Sec-Fetch-Site (server-to-server calls,
// curl, webhooks) are unaffected - they cannot carry a victim's cookies.
//
// Multi-tenant mode (TENANCY_MODE=multi) adds two things:
//  - the request host must belong to a tenant that may be served (404 / 403
//    otherwise), so no route ever runs for an unknown host;
//  - every JWT the request carries (session cookies or Bearer header) must
//    name this host as its audience. One that was minted on another tenant's
//    host is removed before the route sees it, so the request simply counts
//    as signed out there. requireAuth() checks the audience again.
//  - billing: API routes of a module the plan does not include answer 402,
//    and a workspace whose paid period (plus grace) ended turns read-only
//    (src/lib/billing/gate.ts).

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

// Endpoints that are meant to be called cross-origin (public website forms,
// third-party webhooks, scheduled jobs, browser-sent reports) or that only
// accept Authorization-header credentials, which browsers never attach on
// their own.
const CROSS_ORIGIN_ALLOWED = [
  '/api/web-to-leads',
  '/api/pop-to-leads',
  '/api/live-chat-leads',
  '/api/lead-intake',
  '/api/webhooks/',
  '/api/cron/',
  '/api/csp-report',
  '/api/client-error-report',
  '/api/v1/',
];

// Reachable on any host in multi-tenant mode: uptime probes (bare IP), and the
// platform's own endpoints - self-serve signup and the platform console -
// which belong to no tenant and check their own hosts.
const TENANTLESS_PATHS = new Set(['/api/health']);
const TENANTLESS_PREFIXES = ['/api/signup', '/api/platform'];
const isTenantless = (pathname: string) =>
  TENANTLESS_PATHS.has(pathname)
  || TENANTLESS_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));

// Cookies that hold JWTs; refresh-token is opaque and lives in the tenant DB.
const JWT_COOKIES = ['auth-token', 'client-auth-token', 'mfa-pending-token'];

const isCrossOriginAllowed = (pathname: string) =>
  CROSS_ORIGIN_ALLOWED.some((prefix) => pathname === prefix || pathname.startsWith(prefix.endsWith('/') ? prefix : `${prefix}/`));

const extraAllowedOrigins = (process.env.ALLOWED_ORIGINS || '')
  .split(',')
  .map((origin) => origin.trim().toLowerCase())
  .filter(Boolean);

function isSameOrigin(request: NextRequest, origin: string): boolean {
  let originHost: string;
  try {
    originHost = new URL(origin).host.toLowerCase();
  } catch {
    return false;
  }
  if (extraAllowedOrigins.includes(origin.toLowerCase())) return true;
  // Behind nginx/Cloudflare the public host arrives in Host (nginx passes it
  // through) or X-Forwarded-Host.
  const requestHost = (request.headers.get('x-forwarded-host') || request.headers.get('host') || request.nextUrl.host)
    .split(',')[0]
    .trim()
    .toLowerCase();
  return originHost === requestHost;
}

/**
 * The `aud` claim of a JWT, read without verifying it. Enough here: a token
 * whose payload was edited fails signature verification in the route anyway.
 * Anything that isn't a JWT yields undefined.
 */
function unverifiedAudience(token: string): unknown {
  const parts = token.split('.');
  if (parts.length !== 3) return undefined;
  try {
    const json = atob(parts[1].replace(/-/g, '+').replace(/_/g, '/'));
    const claims = JSON.parse(json) as { aud?: unknown };
    return claims && typeof claims === 'object' ? claims.aud : undefined;
  } catch {
    return undefined;
  }
}

const issuedFor = (token: string, host: string) => {
  const aud = unverifiedAudience(token);
  return aud === host || (Array.isArray(aud) && aud.length === 1 && aud[0] === host);
};

/** Request headers without credentials minted for another host, or null if none. */
function withoutForeignTokens(request: NextRequest, host: string): Headers | null {
  const headers = new Headers(request.headers);
  let changed = false;

  for (const name of JWT_COOKIES) {
    const value = request.cookies.get(name)?.value;
    if (value && !issuedFor(value, host)) {
      request.cookies.delete(name);
      changed = true;
    }
  }
  if (changed) {
    const cookie = request.cookies.toString();
    if (cookie) headers.set('cookie', cookie);
    else headers.delete('cookie');
  }

  const bearer = request.headers.get('authorization')?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (bearer && bearer.split('.').length === 3 && !issuedFor(bearer, host)) {
    headers.delete('authorization');
    changed = true;
  }
  return changed ? headers : null;
}

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (!SAFE_METHODS.has(request.method) && !isCrossOriginAllowed(pathname)) {
    const origin = request.headers.get('origin');
    const fetchSite = request.headers.get('sec-fetch-site');
    const crossSite = origin
      ? origin === 'null' || !isSameOrigin(request, origin)
      : fetchSite === 'cross-site';
    if (crossSite) {
      return NextResponse.json({ error: 'Cross-site request blocked' }, { status: 403 });
    }
  }

  if (isMultiTenant() && !isTenantless(pathname)) {
    const host = hostFromHeaders(request.headers);
    let tenant;
    try {
      tenant = await resolveTenantByHost(host);
    } catch (error) {
      console.error('Tenant lookup failed:', error);
      return NextResponse.json({ error: 'Service temporarily unavailable' }, { status: 503 });
    }
    if (!tenant) {
      return NextResponse.json({ error: 'No workspace is configured for this address' }, { status: 404 });
    }
    if (!SERVABLE_STATUSES.has(tenant.status)) {
      return NextResponse.json({ error: 'This workspace is not available. Contact your administrator.' }, { status: 403 });
    }
    const gate = billingGate(tenant, request.method, pathname);
    if (!gate.allowed) {
      return NextResponse.json(
        { error: gate.message, code: gate.code, ...(gate.code === 'plan_upgrade_required' ? { feature: gate.feature } : { lock: gate.lock }) },
        { status: gate.status },
      );
    }
    const headers = withoutForeignTokens(request, host);
    if (headers) return NextResponse.next({ request: { headers } });
  }

  return NextResponse.next();
}

export const config = {
  matcher: ['/api/:path*'],
};
