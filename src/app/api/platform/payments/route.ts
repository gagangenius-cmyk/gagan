import { NextRequest, NextResponse } from 'next/server';
import type mysql from 'mysql2/promise';
import { requirePlatformAdmin } from '@/lib/platform/auth';
import { controlPool } from '@/lib/tenancy/control';

export const dynamic = 'force-dynamic';

const FILTERS: Record<string, string> = {
  review: "p.status IN ('submitted','processing')",
  open: "p.status IN ('awaiting_payment','submitted','processing')",
  done: "p.status IN ('confirmed','rejected','cancelled')",
  all: '1 = 1',
};

// Payments to confirm, newest reported first.
export async function GET(request: NextRequest) {
  const admin = await requirePlatformAdmin(request);
  if (admin instanceof NextResponse) return admin;
  const filterClause = FILTERS[request.nextUrl.searchParams.get('filter') || 'review'] ?? FILTERS.review;
  const [rows] = await controlPool().query<mysql.RowDataPacket[]>(
    // sql-safe: filter clause is one of the fixed FILTERS strings
    `SELECT p.id, p.reference_code, p.kind, p.plan, p.billing_interval, p.seats, p.amount, p.currency, p.status,
            p.payer_reference, p.payer_note, p.submitted_at, p.reviewed_by, p.reviewed_at, p.review_note, p.period_end, p.created_at,
            p.tenant_id, t.slug AS tenant_slug, t.name AS tenant_name, t.paid_until AS tenant_paid_until, t.plan AS tenant_plan,
            r.id AS request_id, r.company_name, r.slug AS request_slug, r.admin_name, r.admin_email, r.admin_username, r.country,
            r.status AS request_status
       FROM manual_payments p
       LEFT JOIN tenants t ON t.id = p.tenant_id
       LEFT JOIN signup_requests r ON r.id = p.signup_request_id
      WHERE ${filterClause}
      ORDER BY (p.status = 'submitted') DESC, COALESCE(p.submitted_at, p.created_at) DESC
      LIMIT 200`,
  );
  return NextResponse.json({ payments: rows });
}
