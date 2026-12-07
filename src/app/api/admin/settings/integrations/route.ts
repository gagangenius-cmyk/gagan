import { NextRequest, NextResponse } from 'next/server';
import { requireAuth, isAuthError } from '@/lib/apiAuth';
import { recordSecurityEvent, employeeActor } from '@/lib/securityAudit';
import { describeSettings, SettingValidationError, updateSettings } from '@/lib/tenantSettings';
import { safeErrorMessage } from '@/lib/apiError';

// Integration settings of this workspace (Meta lead ads, public lead intake).
// Secret values are write-only: GET reports only whether each is set.
export async function GET(request: NextRequest) {
  const auth = requireAuth(request, ['settings.manage']);
  if (isAuthError(auth)) return auth;
  try {
    return NextResponse.json({ settings: await describeSettings() });
  } catch (error) {
    console.error('Failed to load integration settings:', error);
    return NextResponse.json({ error: safeErrorMessage(error, 'Could not load settings') }, { status: 500 });
  }
}

export async function PUT(request: NextRequest) {
  const auth = requireAuth(request, ['settings.manage']);
  if (isAuthError(auth)) return auth;
  try {
    const body = (await request.json().catch(() => null)) as { settings?: Record<string, unknown> } | null;
    if (!body?.settings || typeof body.settings !== 'object') {
      return NextResponse.json({ error: 'Send { settings: { key: value } }' }, { status: 400 });
    }
    await updateSettings(body.settings, auth.id);
    // Keys only: several of these values are secrets.
    await recordSecurityEvent({ event: 'settings.updated', request, actor: employeeActor(auth), target: { type: 'integration_settings' }, detail: { keys: Object.keys(body.settings) } });
    return NextResponse.json({ settings: await describeSettings() });
  } catch (error) {
    if (error instanceof SettingValidationError) {
      return NextResponse.json({ error: error.message }, { status: 422 });
    }
    console.error('Failed to save integration settings:', error);
    return NextResponse.json({ error: safeErrorMessage(error, 'Could not save settings') }, { status: 500 });
  }
}
