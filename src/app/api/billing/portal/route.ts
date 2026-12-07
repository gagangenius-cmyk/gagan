import { NextRequest, NextResponse } from 'next/server';
import { requireAuth, isAuthError } from '@/lib/apiAuth';
import { currentTenant } from '@/lib/tenancy/context';
import { billingEnabled, stripe } from '@/lib/billing/stripe';
import { getSubscriptionRow } from '@/lib/billing/subscriptions';
import { publicOrigin } from '@/lib/billing/requestOrigin';

export const dynamic = 'force-dynamic';

// Stripe Customer Portal: payment methods, invoices, plan changes and
// cancellation (as configured in the Stripe dashboard's portal settings).
export async function POST(request: NextRequest) {
  const auth = requireAuth(request, ['settings.manage']);
  if (isAuthError(auth)) return auth;
  if (!billingEnabled()) return NextResponse.json({ error: 'Billing is not enabled' }, { status: 404 });

  const row = await getSubscriptionRow((await currentTenant()).id);
  if (!row) return NextResponse.json({ error: 'Choose a plan first' }, { status: 409 });

  const session = await stripe().billingPortal.sessions.create({
    customer: row.stripe_customer_id,
    return_url: `${publicOrigin(request)}/admin/billing`,
  });
  return NextResponse.json({ url: session.url });
}
