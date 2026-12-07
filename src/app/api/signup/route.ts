import { NextRequest, NextResponse } from 'next/server';
import { hostFromHeaders } from '@/lib/tenancy/host';
import { consumeRateLimit, getClientIp } from '@/lib/rateLimiter';
import {
  createWorkspace, isSignupHost, signupEnabled, signupSchema, SignupError, SIGNUP_COUNTRIES, verifyTurnstile, workspaceHost,
} from '@/lib/billing/signup';
import { PLANS } from '@/lib/billing/plans';
import { getTenantBySlug } from '@/lib/tenancy/control';

export const dynamic = 'force-dynamic';
// Provisioning creates and loads a database.
export const maxDuration = 120;

const unavailable = () => NextResponse.json({ error: 'Not found' }, { status: 404 });

function signupAvailableHere(request: NextRequest): boolean {
  if (!signupEnabled() || !isSignupHost(hostFromHeaders(request.headers))) return false;
  // Never without a bot check in production.
  return process.env.NODE_ENV !== 'production' || Boolean(process.env.SIGNUP_TURNSTILE_SECRET);
}

// Form setup, and "is this address free?" (?slug=acme).
export async function GET(request: NextRequest) {
  if (!signupAvailableHere(request)) return unavailable();
  const slug = request.nextUrl.searchParams.get('slug');
  if (slug !== null) {
    const limit = await consumeRateLimit(`platform:signup-check:${getClientIp(request)}`, { windowMs: 60_000, maxAttempts: 30 });
    if (!limit.allowed) return NextResponse.json({ error: 'Too many requests' }, { status: 429 });
    const parsed = signupSchema.shape.slug.safeParse(slug);
    if (!parsed.success) return NextResponse.json({ available: false, reason: parsed.error.issues[0]?.message });
    const taken = Boolean(await getTenantBySlug(parsed.data));
    return NextResponse.json({ available: !taken, host: workspaceHost(parsed.data), reason: taken ? 'That address is taken' : undefined });
  }
  const trialPlan = PLANS[(process.env.TRIAL_PLAN as keyof typeof PLANS) || 'pro'] ?? PLANS.pro;
  return NextResponse.json({
    rootDomain: process.env.TENANT_ROOT_DOMAIN,
    countries: Object.keys(SIGNUP_COUNTRIES),
    trial: { days: Number(process.env.TRIAL_DAYS) || 14, plan: trialPlan.name, seats: trialPlan.includedSeats },
    turnstileSiteKey: process.env.SIGNUP_TURNSTILE_SITE_KEY || null,
  });
}

export async function POST(request: NextRequest) {
  if (!signupAvailableHere(request)) return unavailable();
  const ip = getClientIp(request);
  const limit = await consumeRateLimit(`platform:signup:${ip}`, { windowMs: 60 * 60 * 1000, maxAttempts: 3 });
  if (!limit.allowed) {
    return NextResponse.json(
      { error: 'Too many signups from this network. Please try again later.' },
      { status: 429, headers: { 'Retry-After': String(limit.retryAfterSeconds) } },
    );
  }

  const parsed = signupSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return NextResponse.json({ error: issue ? `${issue.path.join('.') || 'form'}: ${issue.message}` : 'Invalid form', field: issue?.path[0] }, { status: 400 });
  }
  if (!(await verifyTurnstile(parsed.data.turnstileToken, ip))) {
    return NextResponse.json({ error: 'Please complete the verification and try again' }, { status: 400 });
  }

  try {
    const { host } = await createWorkspace(parsed.data);
    const scheme = host.endsWith('.localhost') ? 'http' : 'https';
    const port = host.endsWith('.localhost') ? `:${request.nextUrl.port || '3000'}` : '';
    return NextResponse.json({ success: true, loginUrl: `${scheme}://${host}${port}/login` }, { status: 201 });
  } catch (error) {
    if (error instanceof SignupError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error('Signup failed:', error);
    return NextResponse.json({ error: 'Your workspace could not be created. Please try again or contact us.' }, { status: 500 });
  }
}
