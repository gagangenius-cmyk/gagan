// Shared protection for the public, unauthenticated lead-intake endpoints
// (web-to-leads, pop-to-leads, live-chat-leads, lead-intake).
//
// CORS does not protect these: it only restrains browsers, and a script or
// server can POST directly. What does protect them:
//   1. a body-size cap, so a single request cannot make the server buffer and
//      parse megabytes of JSON;
//   2. caller verification - either
//        * an API key (`x-api-key` header) for server-to-server senders such
//          as a WordPress/Contact Form 7 hook or Zapier, keys listed in
//          INTAKE_API_KEYS (comma-separated; compared in constant time), or
//        * a Cloudflare Turnstile token (`cf-turnstile-response` body field or
//          `x-turnstile-token` header) for browser forms, verified with
//          TURNSTILE_SECRET_KEY;
//   3. the per-IP rate limit each route already applies.
//
// Rollout: while neither INTAKE_API_KEYS nor TURNSTILE_SECRET_KEY is set the
// guard runs in "open" mode (legacy behaviour) and logs a warning once, so
// existing forms keep working until the keys / widget are deployed. Set
// INTAKE_REQUIRE_VERIFICATION=false only to keep open mode deliberately.

import { getSetting, type SettingKey } from '@/lib/tenantSettings';
import { isMultiTenant } from '@/lib/tenancy/host';
import crypto from 'crypto';

export const MAX_INTAKE_BODY_BYTES = 32 * 1024;

const TURNSTILE_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

type GuardResult =
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; status: number; error: string };

async function configuredApiKeys(): Promise<string[]> {
  return String(await getSetting('intake.api_keys'))
    .split(',')
    .map((key) => key.trim())
    .filter((key) => key.length >= 16);
}

function safeEqual(a: string, b: string): boolean {
  const left = crypto.createHash('sha256').update(a).digest();
  const right = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(left, right);
}

async function hasValidApiKey(request: Request): Promise<boolean> {
  const provided = request.headers.get('x-api-key')
    || request.headers.get('authorization')?.replace(/^Bearer\s+/i, '')
    || '';
  if (!provided) return false;
  return (await configuredApiKeys()).some((key) => safeEqual(key, provided));
}

async function hasValidTurnstileToken(token: string, ip: string): Promise<boolean> {
  const secret = await getSetting('intake.turnstile_secret');
  if (!secret || !token) return false;
  try {
    const body = new URLSearchParams({ secret, response: token });
    if (ip && ip !== 'unknown') body.set('remoteip', ip);
    const res = await fetch(TURNSTILE_VERIFY_URL, {
      method: 'POST',
      body,
      signal: AbortSignal.timeout(5000),
    });
    const result = (await res.json()) as { success?: boolean };
    return result.success === true;
  } catch (error) {
    console.error('[intake] Turnstile verification failed:', error);
    return false;
  }
}

let warnedOpenMode = false;

/** Reads and size-checks the JSON body, then verifies the caller. */
export async function guardIntakeRequest(request: Request, ip: string): Promise<GuardResult> {
  const declared = Number(request.headers.get('content-length') || 0);
  if (declared > MAX_INTAKE_BODY_BYTES) {
    return { ok: false, status: 413, error: 'Request body too large' };
  }
  const raw = await request.text();
  if (Buffer.byteLength(raw, 'utf8') > MAX_INTAKE_BODY_BYTES) {
    return { ok: false, status: 413, error: 'Request body too large' };
  }

  let data: Record<string, unknown>;
  try {
    const parsed = raw ? JSON.parse(raw) : {};
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, status: 400, error: 'Body must be a JSON object' };
    }
    data = parsed as Record<string, unknown>;
  } catch {
    return { ok: false, status: 400, error: 'Invalid JSON body' };
  }

  const keysConfigured = (await configuredApiKeys()).length > 0;
  const turnstileConfigured = Boolean(await getSetting('intake.turnstile_secret'));

  if (!keysConfigured && !turnstileConfigured) {
    // Multi-tenant mode: a workspace accepts public leads only once it has
    // set an intake key or Turnstile (Settings > Integrations) - an open
    // endpoint on every company's host would invite spam.
    if (isMultiTenant()) {
      return { ok: false, status: 503, error: 'Lead intake is not set up for this workspace' };
    }
    if (process.env.NODE_ENV === 'production' && !warnedOpenMode && process.env.INTAKE_REQUIRE_VERIFICATION !== 'false') {
      warnedOpenMode = true;
      console.warn('[intake] INTAKE_API_KEYS / TURNSTILE_SECRET_KEY not set - public lead intake is accepting unverified submissions.');
    }
    return { ok: true, data };
  }

  if (keysConfigured && await hasValidApiKey(request)) return { ok: true, data };

  const token = String(data['cf-turnstile-response'] || request.headers.get('x-turnstile-token') || '');
  if (turnstileConfigured && await hasValidTurnstileToken(token, ip)) {
    delete data['cf-turnstile-response'];
    return { ok: true, data };
  }

  return { ok: false, status: 401, error: 'Submission could not be verified' };
}

/**
 * Adds the intake CORS headers to `response`, using the company's allowed
 * origins setting `settingKey` (falling back to `fallbackKey`).
 */
export async function withIntakeCors(
  response: Response,
  request: Request,
  settingKey: SettingKey,
  fallbackKey?: SettingKey,
): Promise<Response> {
  const origins = (await getSetting(settingKey)) || (fallbackKey ? await getSetting(fallbackKey) : '');
  for (const [name, value] of Object.entries(intakeCorsHeaders(request, origins))) {
    response.headers.set(name, value);
  }
  return response;
}

/**
 * CORS headers for an intake route. `envValue` may list several origins
 * (comma-separated); the request's Origin is echoed back only if listed.
 * Unset keeps the legacy `*` (no credentials are ever allowed, so `*` cannot
 * expose a logged-in user's session).
 */
export function intakeCorsHeaders(request: Request | null, envValue: string | undefined): Record<string, string> {
  const allowed = String(envValue || '').split(',').map((o) => o.trim()).filter(Boolean);
  const origin = request?.headers.get('origin') || '';
  const allowOrigin = allowed.length === 0 ? '*' : (allowed.includes(origin) ? origin : allowed[0]);
  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, x-api-key, x-turnstile-token',
    'Access-Control-Max-Age': '600',
    ...(allowed.length > 0 ? { Vary: 'Origin' } : {}),
  };
}
