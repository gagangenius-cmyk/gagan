import { NextRequest, NextResponse } from 'next/server';
import { platformActor, requirePlatformAdmin } from '@/lib/platform/auth';
import { controlPool, getTenantById, invalidateTenantCache, recordControlAudit } from '@/lib/tenancy/control';
import { parseUtc } from '@/lib/billing/gate';
import { PLANS, isPlanCode } from '@/lib/billing/plans';
import { cancelTenant, restoreTenant } from '@/lib/tenancy/offboarding';

export const dynamic = 'force-dynamic';

type Context = { params: Promise<{ id: string }> };
type Body = { action?: string; plan?: unknown; extraSeats?: unknown; paidUntil?: unknown; interval?: unknown; reason?: unknown; confirmSlug?: unknown };

const bad = (error: string) => NextResponse.json({ error }, { status: 400 });

// Operator actions on a workspace. Payments are confirmed under /payments;
// these are for everything else (suspending, a goodwill extension, fixing a plan).
export async function POST(request: NextRequest, context: Context) {
  const admin = await requirePlatformAdmin(request);
  if (admin instanceof NextResponse) return admin;
  const id = Number((await context.params).id);
  const tenant = Number.isInteger(id) && id > 0 ? await getTenantById(id) : null;
  if (!tenant) return NextResponse.json({ error: 'Workspace not found' }, { status: 404 });
  const body = ((await request.json().catch(() => null)) ?? {}) as Body;
  const reason = String(body.reason ?? '').trim().slice(0, 500) || null;
  const pool = controlPool();
  let detail: Record<string, unknown>;

  // Offboarding: closing a workspace (deleted after the retention period) and undoing that.
  if (body.action === 'cancel') {
    if (body.confirmSlug !== tenant.slug) return bad(`Type the workspace address (${tenant.slug}) to confirm`);
    if (!reason) return bad('Give the reason');
    try {
      const { purgeAfter } = await cancelTenant(tenant, platformActor(admin), reason);
      return NextResponse.json({ success: true, purgeAfter });
    } catch (error) {
      return bad(error instanceof Error ? error.message : 'Could not cancel');
    }
  }
  if (body.action === 'restore') {
    try {
      await restoreTenant(id, platformActor(admin), reason);
      return NextResponse.json({ success: true });
    } catch (error) {
      return bad(error instanceof Error ? error.message : 'Could not restore');
    }
  }

  switch (body.action) {
    case 'suspend':
      if (tenant.status === 'suspended') return bad('Already suspended');
      if (tenant.status === 'cancelled') return bad('The workspace is cancelled');
      await pool.query("UPDATE tenants SET status = 'suspended' WHERE id = ?", [id]);
      detail = { from: tenant.status, reason };
      break;
    case 'reactivate':
      if (tenant.status !== 'suspended') return bad('Only a suspended workspace can be reactivated');
      await pool.query("UPDATE tenants SET status = 'active' WHERE id = ?", [id]);
      detail = { reason };
      break;
    case 'set_plan': {
      // null / 'none' = operator-managed (every feature, no limits, never billed).
      const plan = body.plan === null || body.plan === 'none' ? null : body.plan;
      if (plan !== null && !isPlanCode(plan)) return bad('Unknown plan');
      const extraSeats = Math.max(0, Math.floor(Number(body.extraSeats ?? 0)) || 0);
      if (plan && PLANS[plan].maxSeats !== null && PLANS[plan].includedSeats + extraSeats > PLANS[plan].maxSeats!) {
        return bad(`${PLANS[plan].name} allows up to ${PLANS[plan].maxSeats} users`);
      }
      const interval = body.interval === 'month' || body.interval === 'year' ? body.interval : tenant.billingInterval;
      await pool.query('UPDATE tenants SET plan = ?, extra_seats = ?, billing_interval = ? WHERE id = ?', [plan, plan ? extraSeats : 0, interval, id]);
      detail = { from: { plan: tenant.plan, extraSeats: tenant.extraSeats }, to: { plan, extraSeats }, reason };
      break;
    }
    case 'set_paid_until': {
      const raw = String(body.paidUntil ?? '').trim();
      const time = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? parseUtc(`${raw} 23:59:59`) : null;
      if (time === null) return bad('Give the date as YYYY-MM-DD');
      await pool.query('UPDATE tenants SET paid_until = ?, trial_ends_at = NULL WHERE id = ?', [new Date(time), id]);
      detail = { from: tenant.paidUntil, to: raw, reason };
      break;
    }
    default:
      return bad('Unknown action');
  }
  invalidateTenantCache();
  await recordControlAudit(id, platformActor(admin), `platform.tenant_${body.action}`, detail);
  return NextResponse.json({ success: true });
}
