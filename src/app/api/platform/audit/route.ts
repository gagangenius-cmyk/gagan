import { NextRequest, NextResponse } from 'next/server';
import type mysql from 'mysql2/promise';
import { requirePlatformAdmin } from '@/lib/platform/auth';
import { controlPool } from '@/lib/tenancy/control';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const admin = await requirePlatformAdmin(request);
  if (admin instanceof NextResponse) return admin;
  const tenantId = Number(request.nextUrl.searchParams.get('tenant')) || null;
  const [rows] = await controlPool().query<mysql.RowDataPacket[]>(
    `SELECT a.id, a.tenant_id, t.slug AS tenant_slug, a.actor, a.action, a.detail, a.created_at
       FROM control_audit_log a LEFT JOIN tenants t ON t.id = a.tenant_id
      WHERE (? IS NULL OR a.tenant_id = ?)
      ORDER BY a.id DESC LIMIT 300`,
    [tenantId, tenantId],
  );
  return NextResponse.json({ entries: rows });
}
