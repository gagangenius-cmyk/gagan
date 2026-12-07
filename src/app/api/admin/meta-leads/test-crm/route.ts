import { describeCrmEndpoint } from '@/lib/meta/crm-delivery';
import { NextRequest, NextResponse } from 'next/server';
import { requireAuth, isAuthError } from '@/lib/apiAuth';
import { testCrmDelivery } from '@/lib/meta/crm-delivery';

export async function POST(request: NextRequest) {
  const cu = requireAuth(request, ['admin.access', 'marketing.manage']);
  if (isAuthError(cu)) return cu;

  // Only admins (role 1) or high-privilege users should trigger test delivery
  if (cu.role !== 1 && !cu.permissions?.includes('all') && !cu.permissions?.includes('admin.access')) {
    return NextResponse.json({ error: 'Insufficient permissions' }, { status: 403 });
  }

  const result = await testCrmDelivery();
  return NextResponse.json({
    success: result.success,
    status: result.status,
    // Mask response body for security — only show first 500 chars
    body: result.body?.slice(0, 500) ?? null,
    error: result.error,
    endpoint: await describeCrmEndpoint(),
  });
}
