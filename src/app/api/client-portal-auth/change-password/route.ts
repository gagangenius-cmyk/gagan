import { NextRequest, NextResponse } from 'next/server';
import { requireClientAuth, isClientAuthError } from '@/lib/clientApiAuth';
import { recordSecurityEvent } from '@/lib/securityAudit';
import { ClientPortalService } from '@/services/client-portal-service';
import { consumeRateLimit } from '@/lib/rateLimiter';

export async function POST(request: NextRequest) {
  const client = requireClientAuth(request);
  if (isClientAuthError(client)) return client;

  const rateLimit = await consumeRateLimit(`client-change-password:${client.leadId}`, { maxAttempts: 10, windowMs: 60 * 60 * 1000 });
  if (!rateLimit.allowed) {
    return NextResponse.json(
      { error: 'Too many attempts. Please try again later.' },
      { status: 429, headers: { 'Retry-After': String(rateLimit.retryAfterSeconds) } },
    );
  }

  try {
    const { newPassword } = await request.json() as Record<string, unknown>;
    if (!newPassword || String(newPassword).length < 8) {
      return NextResponse.json({ error: 'New password must be at least 8 characters' }, { status: 400 });
    }

    await ClientPortalService.changePassword(client.leadId, String(newPassword));
    await recordSecurityEvent({ event: 'client.password_changed', request, actor: { type: 'client', id: client.leadId, name: client.name }, target: { type: 'lead', id: client.leadId } });
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Client portal change-password error:', error);
    return NextResponse.json({ error: 'Failed to change password' }, { status: 500 });
  }
}
