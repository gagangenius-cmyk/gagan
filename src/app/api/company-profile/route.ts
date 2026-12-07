import { NextRequest, NextResponse } from 'next/server';
import { requireAuth, isAuthError } from '@/lib/apiAuth';
import { getCompanyIdentityPayload } from '@/lib/companyProfile';
import { safeErrorMessage } from '@/lib/apiError';

export const dynamic = 'force-dynamic';

// The workspace's own identity for the browser (company profile and each
// branch's legal entity) - loaded once per page by CompanyIdentityLoader and
// used when printing receipts, agreements and reports. No secrets in it.
export async function GET(request: NextRequest) {
  const auth = requireAuth(request);
  if (isAuthError(auth)) return auth;
  try {
    return NextResponse.json(await getCompanyIdentityPayload(), { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    console.error('Failed to load company profile:', error);
    return NextResponse.json({ error: safeErrorMessage(error, 'Could not load the company profile') }, { status: 500 });
  }
}
