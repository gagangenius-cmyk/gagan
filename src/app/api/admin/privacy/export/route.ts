import { NextRequest, NextResponse } from 'next/server';
import { requireAuth, isAuthError } from '@/lib/apiAuth';
import { safeErrorMessage } from '@/lib/apiError';
import { exportSubject, recordPrivacyRequest, subjectHint } from '@/lib/privacy/subjectRequests';
import { readPrivacyBody } from '@/lib/privacy/routeInput';
import { employeeActor, recordSecurityEvent } from '@/lib/securityAudit';

export const dynamic = 'force-dynamic';

// Right of access: every record of the person, as a JSON file.
export async function POST(request: NextRequest) {
  const auth = requireAuth(request, ['settings.manage']);
  if (isAuthError(auth)) return auth;
  const body = await readPrivacyBody(request);
  if (!body || (!body.query.email && !body.query.phone)) {
    return NextResponse.json({ error: 'Give the person\'s email or phone' }, { status: 400 });
  }
  const hint = subjectHint(body.query);
  try {
    const data = await exportSubject(body.leadIds, body.query);
    const counts = {
      leads: data.leads.length,
      linkedTables: Object.keys(data.linkedRecords).length,
      contactTables: Object.keys(data.matchedByContact).length,
    };
    await recordPrivacyRequest({ type: 'access', hint, leadIds: data.leadIds, status: 'completed', user: auth, note: body.note, summary: counts });
    void recordSecurityEvent({
      event: 'privacy.subject_exported', actor: employeeActor(auth), target: { type: 'lead', id: data.leadIds.join(',') || null },
      detail: { subject: hint, ...counts }, request,
    });
    const stamp = new Date().toISOString().slice(0, 10);
    return new NextResponse(JSON.stringify(data, null, 2), {
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="personal-data-${stamp}.json"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (error) {
    await recordPrivacyRequest({ type: 'access', hint, leadIds: body.leadIds, status: 'failed', user: auth, note: body.note }).catch(() => undefined);
    return NextResponse.json({ error: safeErrorMessage(error, 'Export failed') }, { status: 500 });
  }
}
