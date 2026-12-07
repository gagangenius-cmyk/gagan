import { NextRequest, NextResponse } from 'next/server';
import { consumeRateLimit, getClientIp } from '@/lib/rateLimiter';
import { getSignupStatus, signupAvailableHere, submitSignupPayment } from '@/lib/billing/signup';
import { BillingInputError } from '@/lib/billing/manual';

export const dynamic = 'force-dynamic';

const tokenFrom = (request: NextRequest) => request.headers.get('x-signup-token') || '';

function origin(request: NextRequest) {
  const local = (process.env.TENANT_ROOT_DOMAIN || '').endsWith('localhost');
  return { scheme: local ? 'http' : 'https', port: local ? `:${request.nextUrl.port || '3000'}` : '' };
}

// The applicant's status page: where to pay, how much, and whether it is confirmed.
// The token travels in a header (not the URL) so it stays out of server logs.
export async function GET(request: NextRequest) {
  if (!signupAvailableHere(request)) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const limit = await consumeRateLimit(`platform:signup-status:${getClientIp(request)}`, { windowMs: 60_000, maxAttempts: 60 });
  if (!limit.allowed) return NextResponse.json({ error: 'Too many requests' }, { status: 429 });
  const status = await getSignupStatus(tokenFrom(request), origin(request));
  if (!status) return NextResponse.json({ error: 'Sign-up request not found' }, { status: 404 });
  return NextResponse.json(status);
}

// "I have paid": the transaction / receipt number.
export async function POST(request: NextRequest) {
  if (!signupAvailableHere(request)) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const limit = await consumeRateLimit(`platform:signup-submit:${getClientIp(request)}`, { windowMs: 60 * 60 * 1000, maxAttempts: 10 });
  if (!limit.allowed) return NextResponse.json({ error: 'Too many requests' }, { status: 429 });
  const body = (await request.json().catch(() => null)) as { payerReference?: unknown; note?: unknown } | null;
  try {
    await submitSignupPayment(tokenFrom(request), body?.payerReference, body?.note);
    return NextResponse.json({ success: true });
  } catch (error) {
    if (error instanceof BillingInputError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error('Signup payment submission failed:', error);
    return NextResponse.json({ error: 'Your payment details could not be saved' }, { status: 500 });
  }
}
