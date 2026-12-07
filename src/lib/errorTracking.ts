// Lightweight, dependency-free error reporting - no centralized error
// tracking existed anywhere in this project; every failure path across all
// ~261 API routes was a bare console.error with no aggregation, alerting,
// or trend visibility. Deliberately NOT the full @sentry/nextjs SDK: that
// package wraps next.config.js and adds sentry.client/server/edge.config.ts
// files that change the build pipeline in ways that can't be verified
// without a real Sentry account/DSN to test against, on a Turbopack-based
// Next.js 16 project. Instead this talks to Sentry's plain HTTP "Store API"
// directly (stable, documented, unchanged for years) - same
// "works with zero config, upgrades itself the moment real credentials
// exist" contract already established by src/lib/pusherServer.ts.
//
// Set SENTRY_DSN (the DSN string from your Sentry project settings, e.g.
// https://<publicKey>@<org>.ingest.sentry.io/<projectId>) to turn this on.
// Every call site keeps calling console.error too - this is additive.

interface ParsedDsn {
  origin: string;
  host: string;
  projectId: string;
  publicKey: string;
}

function parseDsn(dsn: string): ParsedDsn | null {
  try {
    const url = new URL(dsn);
    const publicKey = url.username;
    const projectId = url.pathname.replace(/^\//, '');
    if (!publicKey || !projectId || !url.host) return null;
    return { origin: url.origin, host: url.host, projectId, publicKey };
  } catch {
    return null;
  }
}

let cachedDsn: ParsedDsn | null | undefined;

function getDsn(): ParsedDsn | null {
  if (cachedDsn !== undefined) return cachedDsn;
  const raw = process.env.SENTRY_DSN;
  cachedDsn = raw ? parseDsn(raw) : null;
  return cachedDsn;
}

export const isErrorTrackingConfigured = (): boolean => getDsn() !== null;

export interface CaptureErrorContext {
  // Route path or a short label identifying where this was caught, e.g.
  // '/api/admin/invoices-payments'.
  route?: string;
  /** Workspace slug or host; worked out from the request when omitted. */
  tenant?: string | null;
  userId?: number | string | null;
  extra?: Record<string, unknown>;
}

// Fire-and-forget, same contract as pushNotification/logDataAccess - a
// tracking-service outage must never affect the request that hit the
// original error, which has already been (or is about to be) handled by
// its own catch block and a normal error response sent to the caller.
export function captureError(error: unknown, context: CaptureErrorContext = {}): void {
  const dsn = getDsn();
  if (!dsn) return; // No-op when SENTRY_DSN isn't set - callers keep their own console.error.

  void (async () => {
    try {
      // Personal data stays out of the tracker: error texts (SQL duplicates,
      // validation messages) can quote emails and phone or ID numbers.
      const message = scrub(error instanceof Error ? error.message : String(error));
      const tenant = context.tenant ?? (await currentTenantTag());
      const errorName = error instanceof Error ? error.name : 'Error';
      const eventId = crypto.randomUUID().replace(/-/g, '');

      const payload: Record<string, unknown> = {
        event_id: eventId,
        timestamp: new Date().toISOString(),
        platform: 'node',
        level: 'error',
        logger: 'navigator-next',
        message: { formatted: message },
        exception: {
          values: [{
            type: errorName,
            value: message,
            stacktrace: error instanceof Error && error.stack ? { frames: stackFrames(error.stack) } : undefined,
          }],
        },
        environment: process.env.SENTRY_ENVIRONMENT || process.env.NODE_ENV || 'development',
        release: process.env.APP_VERSION || undefined,
        server_name: process.env.HOSTNAME || undefined,
        tags: {
          ...(context.route ? { route: context.route } : {}),
          ...(tenant ? { tenant } : {}),
          tenancy: process.env.TENANCY_MODE === 'multi' ? 'multi' : 'single',
        },
        user: context.userId !== undefined && context.userId !== null ? { id: String(context.userId) } : undefined,
        extra: context.extra ? JSON.parse(scrub(JSON.stringify(context.extra))) : undefined,
      };

      await fetch(`${dsn.origin}/api/${dsn.projectId}/store/`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Sentry-Auth': `Sentry sentry_version=7, sentry_client=navigator-next-custom/1.0, sentry_key=${dsn.publicKey}`,
        },
        body: JSON.stringify(payload),
      });
    } catch (sendError) {
      console.error('Failed to forward error to Sentry:', sendError);
    }
  })();
}

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
// 7+ digits, optionally with separators: phone, passport, Emirates ID, card numbers.
const LONG_NUMBER = /\+?\d[\d\s-]{5,}\d/g;

/** Masks emails and long numbers in text sent to the tracker. */
export const scrub = (text: string): string => text.replace(EMAIL, '[email]').replace(LONG_NUMBER, '[number]');

function stackFrames(stack: string) {
  // Sentry wants the innermost frame last.
  return stack.split('\n').slice(1, 30).map((line) => {
    const match = line.match(/at (?:(.+?) \()?(.+?):(\d+):(\d+)\)?$/);
    return match
      ? { function: match[1] || '<anonymous>', filename: match[2], lineno: Number(match[3]), colno: Number(match[4]) }
      : { function: line.trim() };
  }).reverse();
}

async function currentTenantTag(): Promise<string | null> {
  try {
    const { tenantFromScope } = await import('@/lib/tenancy/context');
    const scoped = tenantFromScope();
    if (scoped) return scoped.slug;
  } catch {
    // tenancy not loaded
  }
  try {
    const { headers } = await import('next/headers');
    return (await headers()).get('host') || null;
  } catch {
    return null; // outside a request (scheduled job)
  }
}
