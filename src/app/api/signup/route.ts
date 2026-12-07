import { NextRequest, NextResponse } from 'next/server';
import { consumeRateLimit, getClientIp } from '@/lib/rateLimiter';
import {
  createSignupRequest, signupAvailableHere, signupSchema, slugAvailable, SIGNUP_COUNTRIES, verifyTurnstile, workspaceHost,
} from '@/lib/billing/signup';
import { BillingInputError } from '@/lib/billing/manual';
import { PLANS, PLAN_CODES } from '@/lib/billing/plans';
import { getPlatformSettings } from '@/lib/platform/settings';

export const dynamic = 'force-dynamic';

const unavailable = () => NextResponse.json({ error: 'Not found' }, { status: 404 });

// Form setup (plans and prices), and "is this address free?" (?slug=acme).
export async function GET(request: NextRequest) {
  if (!signupAvailableHere(request)) return unavailable();
  const slug = request.nextUrl.searchParams.get('slug');
  if (slug !== null) {
    const limit = await consumeRateLimit(`platform:signup-check:${getClientIp(request)}`, { windowMs: 60_000, maxAttempts: 30 });
    if (!limit.allowed) return NextResponse.json({ error: 'Too many requests' }, { status: 429 });
    const parsed = signupSchema.shape.slug.safeParse(slug);
    if (!parsed.success) return NextResponse.json({ available: false, reason: parsed.error.issues[0]?.message });
    const available = await slugAvailable(parsed.data);
    return NextResponse.json({ available, host: workspaceHost(parsed.data), reason: available ? undefined : 'That address is taken' });
  }
  const settings = await getPlatformSettings();
  return NextResponse.json({
    rootDomain: process.env.TENANT_ROOT_DOMAIN,
    countries: Object.keys(SIGNUP_COUNTRIES),
    open: Boolean(settings.paymentInstructions),
    currency: settings.currency,
    seatPrice: settings.seatPrice,
    plans: PLAN_CODES.map((code) => ({ ...PLANS[code], prices: settings.prices[code] })),
    turnstileSiteKey: process.env.SIGNUP_TURNSTILE_SITE_KEY || null,
  });
}

// Registers the company and returns the token of its status page, where the
// payment instructions and reference are. Nothing is created until a
// platform admin confirms the payment.
export async function POST(request: NextRequest) {
  if (!signupAvailableHere(request)) return unavailable();
  const ip = getClientIp(request);
  const parsed = signupSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return NextResponse.json({ error: issue ? `${issue.path.join('.') || 'form'}: ${issue.message}` : 'Invalid form', field: issue?.path[0] }, { status: 400 });
  }
  // Counted once the form is well-formed, so a typo does not use up an attempt.
  const limit = await consumeRateLimit(`platform:signup:${ip}`, { windowMs: 60 * 60 * 1000, maxAttempts: 5 });
  if (!limit.allowed) {
    return NextResponse.json(
      { error: 'Too many sign-ups from this network. Please try again later.' },
      { status: 429, headers: { 'Retry-After': String(limit.retryAfterSeconds) } },
    );
  }
  if (!(await verifyTurnstile(parsed.data.turnstileToken, ip))) {
    return NextResponse.json({ error: 'Please complete the verification and try again' }, { status: 400 });
  }

  try {
    const { token } = await createSignupRequest(parsed.data, ip);
    return NextResponse.json({ success: true, token }, { status: 201 });
  } catch (error) {
    if (error instanceof BillingInputError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error('Signup failed:', error);
    return NextResponse.json({ error: 'Your sign-up could not be saved. Please try again or contact us.' }, { status: 500 });
  }
}
