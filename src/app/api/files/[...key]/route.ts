import { NextRequest, NextResponse } from 'next/server';
import { verifyToken, type User } from '@/lib/auth';
import { verifyClientToken } from '@/lib/clientAuth';
import { checkLeadRecordAccess, checkOpportunityRecordAccess } from '@/lib/branchScopeGuard';
import { readStoredFile } from '@/lib/storage';
import { sequelize } from '@/lib/sequelize';
import { QueryTypes } from 'sequelize';
import { INLINE_TYPES } from '@/lib/fileType';
import { audienceMatches } from '@/lib/tenancy/host';

export const runtime = 'nodejs';

const notFound = () => NextResponse.json({ error: 'File not found' }, { status: 404 });

const positiveId = (value: string | number | undefined | null) => {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
};

/** Looks up the opportunity a related row belongs to; null when it does not exist. */
async function opportunityIdOf(sql: string, id: number): Promise<number | null> {
  const [row] = await sequelize.query<{ opportunityId: number | null }>(sql, { replacements: { id }, type: QueryTypes.SELECT });
  return positiveId(row?.opportunityId ?? null);
}

const canSeeOpportunity = async (user: User, opportunityId: number | null) =>
  opportunityId !== null && !(await checkOpportunityRecordAccess(user, opportunityId));

const hasAny = (user: User, permissions: string[]) =>
  user.permissions?.includes('all') || permissions.some((p) => user.permissions?.includes(p));

// Which signed-in staff member may read which file, by storage prefix. Files
// are always stored under a prefix naming the record they belong to (see the
// storeFile() callers), so the check reuses the record-level access rules.
async function staffMayRead(user: User, segments: string[]): Promise<boolean> {
  const [area, a, b] = segments;
  switch (area) {
    case 'hr-employee-documents':
    case 'leave-documents':
      return hasAny(user, ['hr.view', 'hr.manage']) || a === String(user.id);
    case 'generated-documents':
      return a === 'wps' ? hasAny(user, ['hr.view', 'hr.manage', 'finance.view', 'finance.manage']) : true;
    case 'operations': {
      const leadId = Number(b);
      return Number.isFinite(leadId) && leadId > 0 && !(await checkLeadRecordAccess(user, leadId));
    }
    case 'client-portal-documents':
    case 'lead-documents':
    case 'documents':
    case 'third-party-receipts': {
      const leadId = Number(a);
      return Number.isFinite(leadId) && leadId > 0 && !(await checkLeadRecordAccess(user, leadId));
    }
    case 'opportunity-documents':
    case 'opportunity-payments': {
      const opportunityId = Number(a);
      return Number.isFinite(opportunityId) && opportunityId > 0 && !(await checkOpportunityRecordAccess(user, opportunityId));
    }
    case 'evaluation-report-documents':
    case 'evaluation-report':
    case 'payment-proofs': {
      // <area>/lead-<id>/... (uploaded from the lead wizards)
      const leadId = positiveId(String(a || '').replace(/^lead-/, ''));
      return leadId !== null && !(await checkLeadRecordAccess(user, leadId));
    }
    case 'opportunity-payment-receipts': {
      // opportunity-payment-receipts/<paymentId>/<file>
      const paymentId = positiveId(a);
      return paymentId !== null && canSeeOpportunity(user, await opportunityIdOf(
        'SELECT opportunityId FROM crm_opportunity_payments WHERE id = :id LIMIT 1', paymentId));
    }
    case 'client-documents': {
      // client-documents/<upload portal id>/<file> (uploaded by the client via a portal link)
      const portalId = positiveId(a);
      return portalId !== null && canSeeOpportunity(user, await opportunityIdOf(
        'SELECT opportunity_id AS opportunityId FROM crm_client_upload_portals WHERE id = :id LIMIT 1', portalId));
    }
    case 'hr-handbook':
    case 'events':
    case 'expenses':
    case 'avatars':
    case 'appointments':
    case 'uploads':
      // Shared, non-client material (handbook, event images, expense
      // receipts, avatars, meeting proofs): any signed-in staff member.
      return true;
    default:
      // Unknown area: deny. A new upload folder must be added above with
      // the rule for the record it belongs to.
      return false;
  }
}

export async function GET(request: NextRequest, context: { params: Promise<{ key: string[] }> }) {
  const { key: segments } = await context.params;
  const key = segments.map((s) => decodeURIComponent(s)).join('/');

  const staffToken = request.cookies.get('auth-token')?.value
    || request.headers.get('authorization')?.replace(/^Bearer\s+/i, '');
  const staffClaims = staffToken ? verifyToken(staffToken) : null;
  const staff = staffClaims && audienceMatches(staffClaims as unknown as { aud?: unknown }, request.headers) ? staffClaims : null;

  let allowed = false;
  if (staff) {
    allowed = await staffMayRead(staff, key.split('/'));
  } else {
    const clientToken = request.cookies.get('client-auth-token')?.value;
    const clientClaims = clientToken ? verifyClientToken(clientToken) : null;
    const client = clientClaims && audienceMatches(clientClaims as unknown as { aud?: unknown }, request.headers) ? clientClaims : null;
    // Clients only ever see the documents they uploaded themselves.
    allowed = Boolean(client && key.startsWith(`client-portal-documents/${client.leadId}/`));
    if (!client) return NextResponse.json({ error: 'Authentication is required' }, { status: 401 });
  }
  // Same response for "forbidden" and "missing" so keys cannot be probed.
  if (!allowed) return notFound();

  const file = await readStoredFile(key);
  if (!file) return notFound();

  const fileName = key.split('/').pop() || 'file';
  const disposition = INLINE_TYPES.has(file.contentType) ? 'inline' : 'attachment';
  return new NextResponse(new Uint8Array(file.data), {
    headers: {
      'Content-Type': file.contentType,
      'Content-Length': String(file.data.length),
      'Content-Disposition': `${disposition}; filename="${fileName.replace(/"/g, '')}"`,
      'Cache-Control': 'private, max-age=300',
      'X-Content-Type-Options': 'nosniff',
      // Even if a file were somehow rendered as a document, it gets no script
      // and no access to the app's origin.
      'Content-Security-Policy': "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox",
    },
  });
}
