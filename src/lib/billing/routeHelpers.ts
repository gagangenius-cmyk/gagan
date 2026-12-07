import { NextRequest, NextResponse } from 'next/server';
import { requireAuth, isAuthError } from '@/lib/apiAuth';
import type { User } from '@/lib/auth';
import { isMultiTenant } from '@/lib/tenancy/host';
import { currentTenant } from '@/lib/tenancy/context';
import type { Tenant } from '@/lib/tenancy/control';
import { BillingInputError } from './manual';

/** A billed workspace and an employee allowed to manage its billing - or the response to return. */
export async function requireBillingManager(request: NextRequest): Promise<{ user: User; tenant: Tenant } | NextResponse> {
  const user = requireAuth(request, ['settings.manage']);
  if (isAuthError(user)) return user;
  if (!isMultiTenant()) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const tenant = await currentTenant();
  if (!tenant.plan) return NextResponse.json({ error: 'This workspace is managed by the platform - there is nothing to pay here' }, { status: 409 });
  return { user, tenant };
}

export function billingErrorResponse(error: unknown, fallback: string): NextResponse {
  if (error instanceof BillingInputError) return NextResponse.json({ error: error.message }, { status: error.status });
  console.error(`${fallback}:`, error);
  return NextResponse.json({ error: fallback }, { status: 500 });
}

export const actorFor = (user: User) => `employee:${user.id}:${user.name}`.slice(0, 120);
