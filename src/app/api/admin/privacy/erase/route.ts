import { NextRequest, NextResponse } from 'next/server';
import { requireAuth, isAuthError } from '@/lib/apiAuth';
import { safeErrorMessage } from '@/lib/apiError';
import { isCeo } from '@/lib/roleChecks';
import { eraseSubject, recordPrivacyRequest, subjectHint } from '@/lib/privacy/subjectRequests';
import { readPrivacyBody } from '@/lib/privacy/routeInput';
import { employeeActor, recordSecurityEvent } from '@/lib/securityAudit';

export const dynamic = 'force-dynamic';

// Right to erasure: de-identifies the person everywhere. Irreversible, so
// only the CEO may run it, with confirm: "ERASE" and a reason.
export async function POST(request: NextRequest) {
  const auth = requireAuth(request, ['settings.manage']);
  if (isAuthError(auth)) return auth;
  if (!isCeo(auth)) return NextResponse.json({ error: 'Only the CEO can erase personal data' }, { status: 403 });
  const body = await readPrivacyBody(request);
  if (!body || !body.leadIds.length) return NextResponse.json({ error: 'Select the lead records to erase' }, { status: 400 });
  if (body.confirm !== 'ERASE') return NextResponse.json({ error: 'Type ERASE to confirm' }, { status: 400 });
  if (!body.note) return NextResponse.json({ error: 'Give the reason or request reference' }, { status: 400 });
  const hint = subjectHint(body.query);
  try {
    const summary = await eraseSubject(body.leadIds, body.query);
    await recordPrivacyRequest({ type: 'erasure', hint, leadIds: summary.leadIds, status: 'completed', user: auth, note: body.note, summary });
    void recordSecurityEvent({
      event: 'privacy.subject_erased', actor: employeeActor(auth), target: { type: 'lead', id: summary.leadIds.join(',') },
      detail: { subject: hint, tables: Object.keys(summary.tables).length, files: summary.filesDeleted }, request,
    });
    return NextResponse.json({ summary });
  } catch (error) {
    await recordPrivacyRequest({ type: 'erasure', hint, leadIds: body.leadIds, status: 'failed', user: auth, note: body.note }).catch(() => undefined);
    void recordSecurityEvent({ event: 'privacy.subject_erased', outcome: 'failure', actor: employeeActor(auth), target: { type: 'lead', id: body.leadIds.join(',') }, request });
    return NextResponse.json({ error: safeErrorMessage(error, 'Erasure failed - nothing was changed') }, { status: 500 });
  }
}
