import { NextRequest, NextResponse } from 'next/server';
import { requireAuth, isAuthError } from '@/lib/apiAuth';
import { getBillingOverview } from '@/lib/billing/entitlements';
import { getOpenPayment, recentPayments, type PaymentRow } from '@/lib/billing/manual';
import { PLANS, PLAN_CODES } from '@/lib/billing/plans';
import { getPlatformSettings } from '@/lib/platform/settings';
import { currentTenant } from '@/lib/tenancy/context';
import { safeErrorMessage } from '@/lib/apiError';

export const dynamic = 'force-dynamic';

const publicPayment = (row: PaymentRow) => ({
  id: row.id,
  reference: row.reference_code,
  kind: row.kind,
  plan: row.plan,
  interval: row.billing_interval,
  seats: row.seats,
  amount: Number(row.amount),
  currency: row.currency,
  status: row.status,
  payerReference: row.payer_reference,
  submittedAt: row.submitted_at,
  reviewedAt: row.reviewed_at,
  reviewNote: row.review_note,
  periodEnd: row.period_end,
  createdAt: row.created_at,
});

// The workspace's plan, limits and billing state. Any signed-in employee may
// read it (the layout uses it to hide modules the plan lacks and to show the
// renewal banner); prices, payments and renewing need settings.manage.
export async function GET(request: NextRequest) {
  const auth = requireAuth(request);
  if (isAuthError(auth)) return auth;
  try {
    const overview = await getBillingOverview();
    const canManage = overview.enabled && !overview.managed
      && Boolean(auth.permissions?.includes('all') || auth.permissions?.includes('settings.manage'));
    if (!canManage) return NextResponse.json({ ...overview, canManage: false, catalog: [], openPayment: null, payments: [], paymentInstructions: '' });

    const [settings, tenant] = await Promise.all([getPlatformSettings(), currentTenant()]);
    const [open, history] = await Promise.all([getOpenPayment(tenant.id), recentPayments(tenant.id)]);
    const catalog = PLAN_CODES.map((code) => ({
      ...PLANS[code],
      prices: settings.prices[code],
    }));
    return NextResponse.json({
      ...overview,
      canManage: true,
      currency: settings.currency,
      seatPrice: settings.seatPrice,
      catalog,
      openPayment: open ? publicPayment(open) : null,
      payments: history.map(publicPayment),
      paymentInstructions: settings.paymentInstructions,
    });
  } catch (error) {
    console.error('Billing overview failed:', error);
    return NextResponse.json({ error: safeErrorMessage(error, 'Billing details could not be loaded') }, { status: 500 });
  }
}
