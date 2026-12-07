import { NextRequest, NextResponse } from 'next/server';
import { createRenewalPayment } from '@/lib/billing/manual';
import { countActiveSeats } from '@/lib/billing/entitlements';
import { actorFor, billingErrorResponse, requireBillingManager } from '@/lib/billing/routeHelpers';

export const dynamic = 'force-dynamic';

// Start a renewal / plan change: returns the amount and the reference to
// quote on the transfer. Nothing changes until a platform admin confirms the
// payment.
export async function POST(request: NextRequest) {
  const scope = await requireBillingManager(request);
  if (scope instanceof NextResponse) return scope;
  const body = (await request.json().catch(() => null)) as { plan?: unknown; interval?: unknown; seats?: unknown } | null;
  try {
    const payment = await createRenewalPayment(
      scope.tenant,
      { plan: body?.plan, interval: body?.interval, seats: body?.seats },
      await countActiveSeats(),
      actorFor(scope.user),
    );
    return NextResponse.json({ success: true, id: payment.id, reference: payment.reference_code }, { status: 201 });
  } catch (error) {
    return billingErrorResponse(error, 'The payment request could not be created');
  }
}
