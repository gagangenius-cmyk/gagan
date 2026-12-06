import { NextRequest, NextResponse } from 'next/server';

// Next.js 16 request proxy (formerly middleware). Runs before every /api route.
//
// CSRF defence: the staff and client sessions are cookies, so a page on
// another site could make the browser send them along with a forged
// POST/PUT/DELETE. SameSite=Lax already blocks most of that; this adds a hard
// check that state-changing API requests sent by a browser come from our own
// origin. Requests without Origin and Sec-Fetch-Site (server-to-server calls,
// curl, webhooks) are unaffected - they cannot carry a victim's cookies.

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

export function proxy(request: NextRequest) {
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

  return NextResponse.next();
}

export const config = {
  matcher: ['/api/:path*'],
};
