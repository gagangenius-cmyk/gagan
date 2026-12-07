import { NextRequest, NextResponse } from 'next/server';
import { cancelRenewalPayment, submitPayment } from '@/lib/billing/manual';
import { recordControlAudit } from '@/lib/tenancy/control';
import { notifyPlatformAdmins } from '@/lib/platform/mail';
import { actorFor, billingErrorResponse, requireBillingManager } from '@/lib/billing/routeHelpers';

export const dynamic = 'force-dynamic';

type Context = { params: Promise<{ id: string }> };

const paymentId = async (context: Context) => {
  const id = Number((await context.params).id);
  return Number.isInteger(id) && id > 0 ? id : null;
};

// "We have paid": the transaction / receipt number goes to the platform
// admins for review.
export async function POST(request: NextRequest, context: Context) {
  const scope = await requireBillingManager(request);
  if (scope instanceof NextResponse) return scope;
  const id = await paymentId(context);
  if (!id) return NextResponse.json({ error: 'Payment not found' }, { status: 404 });
  const body = (await request.json().catch(() => null)) as { payerReference?: unknown; note?: unknown } | null;
  try {
    await submitPayment({ tenantId: scope.tenant.id }, id, body?.payerReference, body?.note);
    await recordControlAudit(scope.tenant.id, actorFor(scope.user), 'billing.payment_submitted', { paymentId: id });
    void notifyPlatformAdmins(`Payment submitted: ${scope.tenant.name}`, `${scope.tenant.name} (${scope.tenant.slug}) reported a renewal payment.`);
    return NextResponse.json({ success: true });
  } catch (error) {
    return billingErrorResponse(error, 'The payment could not be submitted');
  }
}

export async function DELETE(request: NextRequest, context: Context) {
  const scope = await requireBillingManager(request);
  if (scope instanceof NextResponse) return scope;
  const id = await paymentId(context);
  if (!id) return NextResponse.json({ error: 'Payment not found' }, { status: 404 });
  try {
    await cancelRenewalPayment(scope.tenant.id, id, actorFor(scope.user));
    return NextResponse.json({ success: true });
  } catch (error) {
    return billingErrorResponse(error, 'The payment could not be cancelled');
  }
}
