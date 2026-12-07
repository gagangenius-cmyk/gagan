import { NextRequest, NextResponse } from 'next/server';
import { requireAuth, isAuthError } from '@/lib/apiAuth';
import { safeErrorMessage } from '@/lib/apiError';
import { findSubjects } from '@/lib/privacy/subjectRequests';

export const dynamic = 'force-dynamic';

// Lead records matching the person's email and / or phone.
export async function GET(request: NextRequest) {
  const auth = requireAuth(request, ['settings.manage']);
  if (isAuthError(auth)) return auth;
  const email = request.nextUrl.searchParams.get('email');
  const phone = request.nextUrl.searchParams.get('phone');
  try {
    const matches = await findSubjects({ email, phone });
    return NextResponse.json({ matches });
  } catch (error) {
    return NextResponse.json({ error: safeErrorMessage(error, 'Search failed') }, { status: 500 });
  }
}
