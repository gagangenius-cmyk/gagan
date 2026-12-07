import { NextRequest, NextResponse } from 'next/server';
import { BillingInputError, confirmPayment } from '@/lib/billing/manual';
import { platformActor, requirePlatformAdmin } from '@/lib/platform/auth';

export const dynamic = 'force-dynamic';
// Confirming a sign-up creates and loads the workspace database.
export const maxDuration = 120;

type Context = { params: Promise<{ id: string }> };

// The money has arrived: activate the workspace (sign-up) or extend it (renewal).
export async function POST(request: NextRequest, context: Context) {
  const admin = await requirePlatformAdmin(request);
  if (admin instanceof NextResponse) return admin;
  const id = Number((await context.params).id);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: 'Payment not found' }, { status: 404 });
  const body = (await request.json().catch(() => null)) as { paidUntil?: string | null; note?: string | null } | null;
  try {
    const tenantId = await confirmPayment(id, { paidUntil: body?.paidUntil ?? null, note: body?.note ?? null }, platformActor(admin));
    return NextResponse.json({ success: true, tenantId });
  } catch (error) {
    if (error instanceof BillingInputError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error('Payment confirmation failed:', error);
    return NextResponse.json({ error: 'The payment could not be confirmed - nothing was changed. Check the server log and try again.' }, { status: 500 });
  }
}
