import { NextRequest, NextResponse } from 'next/server';
import { QueryTypes } from 'sequelize';
import { sequelize, connectDB } from '@/lib/sequelize';
import { verifyPassword, hashPassword } from '@/lib/auth';
import { requireAuth, isAuthError } from '@/lib/apiAuth';
import { checkRateLimit, recordFailedAttempt, clearRateLimit } from '@/lib/rateLimiter';
import { HRService } from '@/services/hr-service';
import { revokeAllSessionsForEmployee } from '@/lib/sessions';
import { recordSecurityEvent, employeeActor } from '@/lib/securityAudit';

let dbReady = false;
const ensureDB = async () => { if (!dbReady) { await connectDB(); dbReady = true; } };

export async function POST(request: NextRequest) {
  await ensureDB();
  await HRService.ensureEmployeeCoreColumns();

  const currentUser = requireAuth(request);
  if (isAuthError(currentUser)) return currentUser;

  // A stolen session must not be able to brute-force the current password.
  const rateLimitKey = `change-password:${currentUser.id}`;
  const rateLimit = await checkRateLimit(rateLimitKey);
  if (!rateLimit.allowed) {
    return NextResponse.json(
      { error: 'Too many attempts. Please try again later.' },
      { status: 429, headers: { 'Retry-After': String(rateLimit.retryAfterSeconds) } },
    );
  }

  const { currentPassword, newPassword } = await request.json().catch(() => ({}));
  if (!currentPassword || !newPassword) {
    return NextResponse.json({ error: 'Current and new password are required' }, { status: 400 });
  }
  if (String(newPassword).length < 8) {
    return NextResponse.json({ error: 'New password must be at least 8 characters' }, { status: 400 });
  }

  const [row] = await sequelize.query<{ password: string | null }>(
    'SELECT password FROM crm_employee WHERE id = :userId LIMIT 1',
    { replacements: { userId: currentUser.id }, type: QueryTypes.SELECT }
  );

  const stored = row?.password ?? '';
  const passwordOk = stored ? await verifyPassword(currentPassword, stored).catch(() => false) : false;

  if (!passwordOk) {
    await recordFailedAttempt(rateLimitKey);
    await recordSecurityEvent({ event: 'auth.password_changed', outcome: 'failure', request, actor: employeeActor(currentUser), detail: { reason: 'wrong_current_password' } });
    return NextResponse.json({ error: 'Current password is incorrect' }, { status: 400 });
  }
  await clearRateLimit(rateLimitKey);

  const newHash = await hashPassword(newPassword);
  await sequelize.query(
    'UPDATE crm_employee SET password = :newHash, must_change_password = 0 WHERE id = :userId',
    { replacements: { newHash, userId: currentUser.id } }
  );
  // Sign out every other device; the current session stays signed in.
  await revokeAllSessionsForEmployee(currentUser.id, 'password_change', currentUser.sid);
  await recordSecurityEvent({ event: 'auth.password_changed', request, actor: employeeActor(currentUser), detail: { otherSessionsRevoked: true } });

  return NextResponse.json({ success: true });
}
