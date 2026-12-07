import { NextRequest, NextResponse } from 'next/server';
import { requireAuth, isAuthError } from '@/lib/apiAuth';
import { recordSecurityEvent, employeeActor } from '@/lib/securityAudit';
import { CompanyProfileValidationError, getCompanyIdentityPayload, updateCompanyProfile } from '@/lib/companyProfile';
import { safeErrorMessage } from '@/lib/apiError';

// Company profile (name, legal name, contact details, timezone, currency).
export async function PUT(request: NextRequest) {
  const auth = requireAuth(request, ['settings.manage']);
  if (isAuthError(auth)) return auth;
  try {
    const body = (await request.json().catch(() => null)) as { company?: Record<string, unknown> } | null;
    if (!body?.company || typeof body.company !== 'object') {
      return NextResponse.json({ error: 'Send { company: { ... } }' }, { status: 400 });
    }
    await updateCompanyProfile(body.company, auth.id);
    await recordSecurityEvent({ event: 'settings.updated', request, actor: employeeActor(auth), target: { type: 'company_profile' }, detail: { fields: Object.keys(body.company) } });
    return NextResponse.json(await getCompanyIdentityPayload());
  } catch (error) {
    if (error instanceof CompanyProfileValidationError) {
      return NextResponse.json({ error: error.message }, { status: 422 });
    }
    console.error('Failed to update company profile:', error);
    return NextResponse.json({ error: safeErrorMessage(error, 'Could not save the company profile') }, { status: 500 });
  }
}
