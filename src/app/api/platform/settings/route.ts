import { NextRequest, NextResponse } from 'next/server';
import { platformActor, requirePlatformAdmin } from '@/lib/platform/auth';
import { getPlatformSettings, PlatformSettingsError, updatePlatformSettings } from '@/lib/platform/settings';
import { recordControlAudit } from '@/lib/tenancy/control';
import { PLANS } from '@/lib/billing/plans';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const admin = await requirePlatformAdmin(request);
  if (admin instanceof NextResponse) return admin;
  return NextResponse.json({ settings: await getPlatformSettings(), plans: PLANS });
}

export async function PUT(request: NextRequest) {
  const admin = await requirePlatformAdmin(request);
  if (admin instanceof NextResponse) return admin;
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== 'object') return NextResponse.json({ error: 'Invalid settings' }, { status: 400 });
  try {
    const settings = await updatePlatformSettings(body, platformActor(admin));
    await recordControlAudit(null, platformActor(admin), 'platform.settings_updated', null);
    return NextResponse.json({ settings });
  } catch (error) {
    if (error instanceof PlatformSettingsError) return NextResponse.json({ error: error.message }, { status: 400 });
    throw error;
  }
}
