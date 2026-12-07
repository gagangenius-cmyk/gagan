import { NextRequest, NextResponse } from 'next/server';
import { requireAuth, isAuthError } from '@/lib/apiAuth';
import { recordSecurityEvent, employeeActor } from '@/lib/securityAudit';
import {
  CompanyProfileValidationError,
  deleteBranchLegalProfile,
  getCompanyIdentityPayload,
  invalidateCompanyProfileCache,
  saveBranchLegalProfile,
} from '@/lib/companyProfile';
import { safeErrorMessage } from '@/lib/apiError';

type RouteContext = { params: Promise<{ branchId: string }> };

const branchIdOf = async (context: RouteContext) => {
  const id = Number((await context.params).branchId);
  return Number.isInteger(id) && id > 0 ? id : null;
};

// The legal entity a branch contracts as (agreement header, receipts).
export async function PUT(request: NextRequest, context: RouteContext) {
  const auth = requireAuth(request, ['settings.manage']);
  if (isAuthError(auth)) return auth;
  const branchId = await branchIdOf(context);
  if (!branchId) return NextResponse.json({ error: 'Invalid branch' }, { status: 400 });
  try {
    const body = (await request.json().catch(() => null)) as { profile?: Record<string, unknown> } | null;
    if (!body?.profile || typeof body.profile !== 'object') {
      return NextResponse.json({ error: 'Send { profile: { ... } }' }, { status: 400 });
    }
    await saveBranchLegalProfile(branchId, body.profile, auth.id);
    await recordSecurityEvent({ event: 'settings.updated', request, actor: employeeActor(auth), target: { type: 'branch_legal_profile', id: branchId }, detail: { fields: Object.keys(body.profile) } });
    await invalidateCompanyProfileCache();
    return NextResponse.json(await getCompanyIdentityPayload());
  } catch (error) {
    if (error instanceof CompanyProfileValidationError) {
      return NextResponse.json({ error: error.message }, { status: 422 });
    }
    console.error('Failed to save branch legal profile:', error);
    return NextResponse.json({ error: safeErrorMessage(error, 'Could not save the branch profile') }, { status: 500 });
  }
}

// Back to the default (company profile, or DM's own for the DM workspace).
export async function DELETE(request: NextRequest, context: RouteContext) {
  const auth = requireAuth(request, ['settings.manage']);
  if (isAuthError(auth)) return auth;
  const branchId = await branchIdOf(context);
  if (!branchId) return NextResponse.json({ error: 'Invalid branch' }, { status: 400 });
  try {
    await deleteBranchLegalProfile(branchId);
    await recordSecurityEvent({ event: 'settings.updated', request, actor: employeeActor(auth), target: { type: 'branch_legal_profile', id: branchId }, detail: { action: 'reset_to_default' } });
    await invalidateCompanyProfileCache();
    return NextResponse.json(await getCompanyIdentityPayload());
  } catch (error) {
    console.error('Failed to reset branch legal profile:', error);
    return NextResponse.json({ error: safeErrorMessage(error, 'Could not reset the branch profile') }, { status: 500 });
  }
}
