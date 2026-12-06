import { NextRequest, NextResponse } from 'next/server';
import { verifyToken, type User } from '@/lib/auth';
import { verifyClientToken } from '@/lib/clientAuth';
import { checkLeadRecordAccess, checkOpportunityRecordAccess } from '@/lib/branchScopeGuard';
import { readStoredFile } from '@/lib/storage';
import { INLINE_TYPES } from '@/lib/fileType';

export const runtime = 'nodejs';

const notFound = () => NextResponse.json({ error: 'File not found' }, { status: 404 });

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
    default:
      // Handbook, event images, expense receipts, client-upload-portal files:
      // any signed-in staff member (these used to be fully public URLs).
      return true;
  }
}

export async function GET(request: NextRequest, context: { params: Promise<{ key: string[] }> }) {
  const { key: segments } = await context.params;
  const key = segments.map((s) => decodeURIComponent(s)).join('/');

  const staffToken = request.cookies.get('auth-token')?.value
    || request.headers.get('authorization')?.replace(/^Bearer\s+/i, '');
  const staff = staffToken ? verifyToken(staffToken) : null;

  let allowed = false;
  if (staff) {
    allowed = await staffMayRead(staff, key.split('/'));
  } else {
    const clientToken = request.cookies.get('client-auth-token')?.value;
    const client = clientToken ? verifyClientToken(clientToken) : null;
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
