import { NextRequest, NextResponse } from 'next/server';
import { captureError } from '@/lib/errorTracking';
import { consumeRateLimit, getClientIp } from '@/lib/rateLimiter';

const clip = (value: unknown, max: number) => (typeof value === 'string' ? value.slice(0, max) : undefined);

// Receives crashes from the client-side global error boundary
// (src/app/global-error.tsx, a 'use client' component that can't import
// errorTracking.ts directly - it uses Node's `crypto`, which can't be
// bundled into client code). Deliberately public (no auth): a crash can
// happen before/during login, and the whole point is to hear about it
// regardless of session state. No-ops safely (via captureError) when
// SENTRY_DSN isn't configured.
export async function POST(request: NextRequest) {
  try {
    // Public endpoint: cap volume per IP and payload size so it can't be used
    // to flood logs/Sentry. Excess reports are silently dropped.
    const rateLimit = await consumeRateLimit(`client-error-report:${getClientIp(request)}`, { maxAttempts: 20, windowMs: 10 * 60 * 1000 });
    if (!rateLimit.allowed) return NextResponse.json({ success: true });
    if (Number(request.headers.get('content-length') || 0) > 32_000) return NextResponse.json({ success: true });

    const body = await request.json();
    const message = clip(body?.message, 1000) || 'Unknown client error';
    captureError(new Error(message), {
      route: 'client:global-error',
      extra: { digest: clip(body?.digest, 200), url: clip(body?.url, 2000), stack: clip(body?.stack, 8000) },
    });
    return NextResponse.json({ success: true });
  } catch {
    // Never let a broken error report itself become a visible failure.
    return NextResponse.json({ success: true });
  }
}
