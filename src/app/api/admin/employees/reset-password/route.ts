import { NextRequest, NextResponse } from 'next/server';
import { HRService } from '@/services/hr-service';
import { connectDB } from '@/lib/sequelize';
import { requireAuth, isAuthError } from '@/lib/apiAuth';
import { safeErrorMessage } from '@/lib/apiError';
import { revokeAllSessionsForEmployee } from '@/lib/sessions';
import { recordSecurityEvent, employeeActor } from '@/lib/securityAudit';

let dbReady = false;
const ensureDB = async () => { if (!dbReady) { await connectDB(); dbReady = true; } };

// HR-triggered reset (not the employee's own change-password flow): generates a new
// random password, forces a change on next login, and best-effort emails it to the
// employee's company inbox. Returns the plaintext password once so HR isn't stuck if
// the mailer isn't configured - never persisted or logged anywhere.
export async function POST(request: NextRequest) {
  const auth = requireAuth(request, ['employees.manage', 'hr.update']);
  if (isAuthError(auth)) return auth;
  try {
    await ensureDB();
    const body = await request.json();
    const id = Number.parseInt(String(body.id || ''), 10);
    if (!Number.isFinite(id)) {
      return NextResponse.json({ error: 'Valid employee id is required' }, { status: 400 });
    }

    const result = await HRService.resetEmployeePassword(id);
    // The employee's existing sessions must not outlive the reset.
    await revokeAllSessionsForEmployee(id, 'password_reset');
    await recordSecurityEvent({ event: 'auth.password_reset_by_admin', request, actor: employeeActor(auth), target: { type: 'employee', id } });
    return NextResponse.json(result);
  } catch (error) {
    const message = safeErrorMessage(error, 'Failed to reset password');
    console.error('Error resetting employee password:', error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
