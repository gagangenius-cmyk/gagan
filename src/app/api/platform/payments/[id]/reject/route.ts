import { NextRequest, NextResponse } from 'next/server';
import { BillingInputError, rejectPayment } from '@/lib/billing/manual';
import { platformActor, requirePlatformAdmin } from '@/lib/platform/auth';

export const dynamic = 'force-dynamic';

type Context = { params: Promise<{ id: string }> };

// The payment did not arrive (or was wrong). The reason is shown to the company.
export async function POST(request: NextRequest, context: Context) {
  const admin = await requirePlatformAdmin(request);
  if (admin instanceof NextResponse) return admin;
  const id = Number((await context.params).id);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: 'Payment not found' }, { status: 404 });
  const body = (await request.json().catch(() => null)) as { note?: unknown } | null;
  try {
    await rejectPayment(id, body?.note, platformActor(admin));
    return NextResponse.json({ success: true });
  } catch (error) {
    if (error instanceof BillingInputError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error('Payment rejection failed:', error);
    return NextResponse.json({ error: 'The payment could not be rejected' }, { status: 500 });
  }
}
