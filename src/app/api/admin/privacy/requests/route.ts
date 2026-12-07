import { NextRequest, NextResponse } from 'next/server';
import { QueryTypes } from 'sequelize';
import { sequelize } from '@/lib/sequelize';
import { requireAuth, isAuthError } from '@/lib/apiAuth';
import { safeErrorMessage } from '@/lib/apiError';

export const dynamic = 'force-dynamic';

// Register of handled requests (newest 200), as evidence for the regulator.
export async function GET(request: NextRequest) {
  const auth = requireAuth(request, ['settings.manage']);
  if (isAuthError(auth)) return auth;
  try {
    const requests = await sequelize.query(
      `SELECT id, request_type, subject_hint, lead_ids, status, handled_by_name, note, summary, created_at
         FROM crm_privacy_requests ORDER BY id DESC LIMIT 200`,
      { type: QueryTypes.SELECT },
    );
    return NextResponse.json({ requests });
  } catch (error) {
    return NextResponse.json({ error: safeErrorMessage(error, 'Could not load requests') }, { status: 500 });
  }
}
