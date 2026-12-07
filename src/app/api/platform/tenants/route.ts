import { NextRequest, NextResponse } from 'next/server';
import type mysql from 'mysql2/promise';
import { requirePlatformAdmin } from '@/lib/platform/auth';
import { controlPool } from '@/lib/tenancy/control';
import { billingLock } from '@/lib/billing/gate';

export const dynamic = 'force-dynamic';

// Every workspace with its billing state and latest recorded usage.
export async function GET(request: NextRequest) {
  const admin = await requirePlatformAdmin(request);
  if (admin instanceof NextResponse) return admin;
  const [rows] = await controlPool().query<mysql.RowDataPacket[]>(
    `SELECT t.id, t.slug, t.name, t.status, t.plan, t.trial_ends_at, t.paid_until, t.billing_interval, t.extra_seats, t.created_at, t.cancelled_at, t.purge_after, t.purged_at,
            (SELECT GROUP_CONCAT(h.host ORDER BY h.is_primary DESC SEPARATOR ',') FROM tenant_domains h WHERE h.tenant_id = t.id) AS hosts,
            u.seats, u.branches, u.leads, u.storage_bytes, u.usage_date
       FROM tenants t
       LEFT JOIN tenant_usage u ON u.tenant_id = t.id AND u.usage_date = (SELECT MAX(u2.usage_date) FROM tenant_usage u2 WHERE u2.tenant_id = t.id)
      ORDER BY t.id DESC`,
  );
  return NextResponse.json({
    tenants: rows.map((row) => ({
      ...row,
      lock: billingLock({ plan: row.plan, trialEndsAt: row.trial_ends_at, paidUntil: row.paid_until }),
    })),
  });
}
