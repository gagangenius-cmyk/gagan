import { NextRequest, NextResponse } from 'next/server';
import { checkRateLimit, recordFailedAttempt, getClientIp } from '@/lib/rateLimiter';
import { safeErrorMessage } from '@/lib/apiError';
import { guardIntakeRequest, withIntakeCors } from '@/lib/intakeGuard';
import { ingestWebLead } from '@/lib/webLeadIntake';

// Public, unauthenticated intake endpoint (called cross-origin from the
// marketing site, and possibly other legacy Salesforce/Contact Form 7
// integrations — see the GET handler below) — throttle per source IP so it
// can't be used to flood the leads table or exhaust the DB, since there's no
// auth to rate-limit by user.
const INTAKE_RATE_LIMIT = { windowMs: 10 * 60 * 1000, maxAttempts: 20 };

// Allowed origins are a per-company setting (src/lib/tenantSettings.ts);
// withIntakeCors() adds the headers to every response of this route.
const corsHeaders: Record<string, string> = {};
const withCors = (response: Response, request: Request) => withIntakeCors(response, request, 'intake.web_to_leads_origin');

const json = (body: unknown, init?: ResponseInit) => (
  NextResponse.json(body, {
    ...init,
    headers: {
      ...corsHeaders,
      ...(init?.headers || {}),
    },
  })
);

async function handleOPTIONS(_request: Request) {
  return new NextResponse(null, { status: 204, headers: corsHeaders });
}

async function handleGET(_request: Request) {
  return json({
    success: true,
    endpoint: '/api/web-to-leads',
    method: 'POST',
    requiredFields: ['lastName or your-name', 'email or your-email', 'phone or phonetext-718'],
    acceptsSalesforcePayload: true,
    acceptsContactForm7Payload: true,
    optionalFields: {
      branch: 'Branch name, abbreviation, or city; defaults to Dubai when omitted',
      DestinationCountry: 'Matches crm_country_proces.name/id',
      ImmigrationType: 'Matches crm_service.name/id',
      LeadSource: 'Matches crm_source.name/id',
      ResidentCountry: 'Stored as nationality/address text',
    },
    storesReferenceIds: {
      country_interest: 'crm_country_proces.id',
      service_interest: 'crm_service.id',
      market_source: 'crm_source.id',
    },
  });
}

async function handlePOST(request: NextRequest) {
  try {
    const rateLimitKey = `web-to-leads:${getClientIp(request)}`;
    const rateLimit = await checkRateLimit(rateLimitKey, INTAKE_RATE_LIMIT);
    if (!rateLimit.allowed) {
      return json({ success: false, error: 'Too many submissions. Please try again later.' }, {
        status: 429,
        headers: { 'Retry-After': String(rateLimit.retryAfterSeconds) },
      });
    }
    await recordFailedAttempt(rateLimitKey, INTAKE_RATE_LIMIT);

    const guard = await guardIntakeRequest(request, getClientIp(request));
    if (!guard.ok) return json({ success: false, error: guard.error }, { status: guard.status });
    const data = guard.data;

    const result = await ingestWebLead(data, {
      ip: request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || '',
      userAgent: request.headers.get('user-agent') || '',
      host: request.headers.get('host') || '',
    });
    return json(result.body, { status: result.status });
  } catch (error: unknown) {
    const message = safeErrorMessage(error, 'Unknown error');
    console.error('Error creating website lead:', error);
    return json(
      {
        success: false,
        error: 'Internal server error',
        message,
      },
      { status: 500 }
    );
  }
}

export async function OPTIONS(request: NextRequest) {
  return withCors(await handleOPTIONS(request), request);
}

export async function GET(request: NextRequest) {
  return withCors(await handleGET(request), request);
}

export async function POST(request: NextRequest) {
  return withCors(await handlePOST(request), request);
}
