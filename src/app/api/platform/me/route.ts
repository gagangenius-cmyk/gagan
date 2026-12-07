import { NextRequest, NextResponse } from 'next/server';
import { requirePlatformAdmin } from '@/lib/platform/auth';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const admin = await requirePlatformAdmin(request);
  if (admin instanceof NextResponse) return admin;
  return NextResponse.json({ id: admin.id, username: admin.username, name: admin.name });
}
