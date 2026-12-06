import { NextRequest, NextResponse } from 'next/server';
import { consumeRateLimit, getClientIp } from '@/lib/rateLimiter';

// Collects violations of the report-only strict Content-Security-Policy (see
// next.config.ts) so every inline script can be found and removed before that
// policy is enforced. Public by necessity (browsers send these without
// credentials), so it is rate-limited, size-capped and only logs a summary.
const clip = (value: unknown, max = 300) => (typeof value === 'string' ? value.slice(0, max) : undefined);

export async function POST(request: NextRequest) {
  try {
    const rateLimit = await consumeRateLimit(`csp-report:${getClientIp(request)}`, { maxAttempts: 50, windowMs: 10 * 60 * 1000 });
    if (!rateLimit.allowed) return new NextResponse(null, { status: 204 });
    if (Number(request.headers.get('content-length') || 0) > 16_000) return new NextResponse(null, { status: 204 });

    const body = await request.json().catch(() => null);
    const report = (body?.['csp-report'] ?? body) as Record<string, unknown> | null;
    if (report && typeof report === 'object') {
      console.warn('[csp-report]', JSON.stringify({
        page: clip(report['document-uri']),
        directive: clip(report['violated-directive'] ?? report['effective-directive']),
        blocked: clip(report['blocked-uri']),
        source: clip(report['source-file']),
        line: report['line-number'],
      }));
    }
  } catch {
    // never fail a report
  }
  return new NextResponse(null, { status: 204 });
}
