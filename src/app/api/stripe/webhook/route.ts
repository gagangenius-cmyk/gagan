import { NextRequest, NextResponse } from 'next/server';
import { billingEnabled, stripe } from '@/lib/billing/stripe';
import { handleStripeEvent } from '@/lib/billing/webhook';

// Stripe -> platform. Tenantless (src/proxy.ts): the event's subscription
// names the tenant. Authenticated only by Stripe's signature over the raw
// body, checked with STRIPE_WEBHOOK_SECRET (and its 5-minute replay window).

export const dynamic = 'force-dynamic';

const MAX_BODY_BYTES = 512 * 1024;

export async function POST(request: NextRequest) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!billingEnabled() || !secret) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }
  const signature = request.headers.get('stripe-signature');
  if (!signature) return NextResponse.json({ error: 'Missing signature' }, { status: 400 });

  const body = await request.text();
  if (body.length > MAX_BODY_BYTES) return NextResponse.json({ error: 'Payload too large' }, { status: 413 });

  let event;
  try {
    event = stripe().webhooks.constructEvent(body, signature, secret);
  } catch {
    return NextResponse.json({ error: 'Invalid signature' }, { status: 400 });
  }

  try {
    const outcome = await handleStripeEvent(event);
    return NextResponse.json({ received: true, outcome });
  } catch (error) {
    console.error(`Stripe event ${event.id} (${event.type}) failed:`, error);
    // Non-2xx: Stripe retries with backoff.
    return NextResponse.json({ error: 'Event could not be processed' }, { status: 500 });
  }
}
