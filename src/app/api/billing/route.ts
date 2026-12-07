import { NextRequest, NextResponse } from 'next/server';
import { requireAuth, isAuthError } from '@/lib/apiAuth';
import { getBillingOverview } from '@/lib/billing/entitlements';
import { PLANS, PLAN_CODES } from '@/lib/billing/plans';
import { BILLING_INTERVALS, billingEnabled, planPriceId, priceAmount, seatPriceId } from '@/lib/billing/stripe';
import { safeErrorMessage } from '@/lib/apiError';

export const dynamic = 'force-dynamic';

// The workspace's plan, limits and billing state. Any signed-in employee may
// read it (the layout uses it to hide modules the plan lacks and to show the
// trial / overdue banner); changing it needs settings.manage.
export async function GET(request: NextRequest) {
  const auth = requireAuth(request);
  if (isAuthError(auth)) return auth;
  try {
    const overview = await getBillingOverview();
    const canManage = auth.permissions?.includes('all') || auth.permissions?.includes('settings.manage');

    // Prices only for people who can buy, and only when billing is on.
    let catalog: Array<Record<string, unknown>> = [];
    if (overview.enabled && canManage && !overview.managed) {
      catalog = await Promise.all(PLAN_CODES.map(async (code) => {
        const plan = PLANS[code];
        const prices = await Promise.all(BILLING_INTERVALS.map(async (interval) => {
          const id = planPriceId(code, interval);
          const seatId = seatPriceId(interval);
          return {
            interval,
            available: Boolean(id) && plan.selfServe,
            price: id ? await priceAmount(id) : null,
            seatPrice: seatId ? await priceAmount(seatId) : null,
          };
        }));
        return { ...plan, prices };
      }));
    }

    return NextResponse.json({ ...overview, canManage: Boolean(canManage) && billingEnabled(), catalog });
  } catch (error) {
    console.error('Billing overview failed:', error);
    return NextResponse.json({ error: safeErrorMessage(error, 'Billing details could not be loaded') }, { status: 500 });
  }
}
