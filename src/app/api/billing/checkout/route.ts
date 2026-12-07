import { NextRequest, NextResponse } from 'next/server';
import type Stripe from 'stripe';
import { requireAuth, isAuthError } from '@/lib/apiAuth';
import { currentTenant } from '@/lib/tenancy/context';
import { getTenantById } from '@/lib/tenancy/control';
import { countActiveBranches, countActiveSeats } from '@/lib/billing/entitlements';
import { parseUtc } from '@/lib/billing/gate';
import { isPlanCode, PLANS } from '@/lib/billing/plans';
import { billingEnabled, planPriceId, seatPriceId, stripe, type BillingInterval } from '@/lib/billing/stripe';
import { ensureStripeCustomer, getSubscriptionRow, LIVE_SUBSCRIPTION_STATUSES } from '@/lib/billing/subscriptions';
import { publicOrigin } from '@/lib/billing/requestOrigin';
import { getCompanyProfile } from '@/lib/companyProfile';

export const dynamic = 'force-dynamic';

const MIN_TRIAL_LEFT_SECONDS = 48 * 60 * 60; // Stripe requires a trial_end at least 48 hours away.

// Starts Stripe Checkout for a first subscription (or a new one after the
// last ended). Changing an existing subscription goes through the portal.
export async function POST(request: NextRequest) {
  const auth = requireAuth(request, ['settings.manage']);
  if (isAuthError(auth)) return auth;
  if (!billingEnabled()) return NextResponse.json({ error: 'Billing is not enabled' }, { status: 404 });

  const body = await request.json().catch(() => ({}));
  const plan = (body as { plan?: unknown }).plan;
  const interval = (body as { interval?: unknown }).interval;
  if (!isPlanCode(plan) || (interval !== 'month' && interval !== 'year')) {
    return NextResponse.json({ error: 'Choose a plan and a billing period' }, { status: 400 });
  }
  const definition = PLANS[plan];
  const priceId = planPriceId(plan, interval as BillingInterval);
  if (!definition.selfServe || !priceId) {
    return NextResponse.json({ error: `${definition.name} is not available for online purchase - contact us` }, { status: 400 });
  }

  const tenant = (await getTenantById((await currentTenant()).id))!;
  if (!tenant.plan) {
    return NextResponse.json({ error: 'This workspace is billed by arrangement - contact us to change it' }, { status: 409 });
  }
  const existing = await getSubscriptionRow(tenant.id);
  if (existing?.stripe_subscription_id && LIVE_SUBSCRIPTION_STATUSES.has(existing.stripe_status || '')) {
    return NextResponse.json({ error: 'This workspace already has a subscription - use Manage billing to change it' }, { status: 409 });
  }

  const [seats, branches] = await Promise.all([countActiveSeats(), countActiveBranches()]);
  if (definition.maxSeats !== null && seats > definition.maxSeats) {
    return NextResponse.json({ error: `${definition.name} allows up to ${definition.maxSeats} active users; you have ${seats}.` }, { status: 409 });
  }
  if (definition.maxBranches !== null && branches > definition.maxBranches) {
    return NextResponse.json({ error: `${definition.name} allows up to ${definition.maxBranches} active branches; you have ${branches}.` }, { status: 409 });
  }

  const extraSeats = Math.max(0, seats - definition.includedSeats);
  const seatPrice = seatPriceId(interval as BillingInterval);
  if (extraSeats > 0 && !seatPrice) {
    return NextResponse.json({ error: 'Per-seat pricing is not configured - contact us' }, { status: 503 });
  }

  const { company } = await getCompanyProfile();
  const customer = await ensureStripeCustomer(tenant, {
    email: company.supportEmail || auth.email || '',
    name: company.legalName || company.displayName || tenant.name,
  });

  // Keep what is left of the free trial: billing starts when it ends.
  const trialEnd = parseUtc(tenant.trialEndsAt);
  const trialEndSeconds = trialEnd ? Math.floor(trialEnd / 1000) : 0;
  const keepTrial = trialEndSeconds - Math.floor(Date.now() / 1000) >= MIN_TRIAL_LEFT_SECONDS;

  const lineItems: Stripe.Checkout.SessionCreateParams.LineItem[] = [{ price: priceId, quantity: 1 }];
  if (extraSeats > 0 && seatPrice) lineItems.push({ price: seatPrice, quantity: extraSeats });

  const origin = publicOrigin(request);
  const automaticTax = process.env.STRIPE_AUTOMATIC_TAX === 'true';
  const session = await stripe().checkout.sessions.create({
    mode: 'subscription',
    customer,
    client_reference_id: String(tenant.id),
    line_items: lineItems,
    subscription_data: {
      metadata: { tenant_id: String(tenant.id), tenant_slug: tenant.slug },
      ...(keepTrial ? { trial_end: trialEndSeconds } : {}),
    },
    allow_promotion_codes: true,
    ...(automaticTax
      ? { automatic_tax: { enabled: true }, tax_id_collection: { enabled: true }, customer_update: { address: 'auto' as const, name: 'auto' as const } }
      : {}),
    success_url: `${origin}/admin/billing?checkout=success`,
    cancel_url: `${origin}/admin/billing?checkout=cancelled`,
  });

  if (!session.url) return NextResponse.json({ error: 'Checkout could not be started' }, { status: 502 });
  return NextResponse.json({ url: session.url });
}
