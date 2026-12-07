import { NextRequest, NextResponse } from 'next/server';
import { sequelize } from '@/lib/sequelize';
import { safeErrorMessage } from '@/lib/apiError';
import { isMultiTenant } from '@/lib/tenancy/host';
import { controlPool } from '@/lib/tenancy/control';
import { getRedis } from '@/lib/redis';
import crypto from 'node:crypto';

// Standard uptime/readiness endpoint - deliberately public (no requireAuth):
// load balancers, container orchestrators, and external uptime monitors
// (UptimeRobot, Pingdom, a k8s liveness/readiness probe, etc.) hit this
// without credentials. Never returns anything sensitive (no stack traces,
// no connection strings) - just enough to say "the app is up" and "the
// database is reachable", each independently, so a monitor can tell a full
// outage apart from "the app booted but can't reach MySQL".
//
// Returns 200 when healthy, 503 when the database is unreachable - the
// status code itself is what most infrastructure actually checks, the JSON
// body is for humans looking at it directly.

export const dynamic = 'force-dynamic';

async function checkDatabase(): Promise<{ connected: boolean; latencyMs: number; error?: string }> {
  const start = Date.now();
  try {
    // Multi-tenant mode: probes reach the app on a bare host that belongs to
    // no tenant, so check the database server (no tenant database selected)
    // and the control plane instead.
    if (isMultiTenant()) {
      await sequelize.query('SELECT 1', { tenantless: true } as Parameters<typeof sequelize.query>[1]);
      await controlPool().query('SELECT 1');
    } else {
      await sequelize.query('SELECT 1');
    }
    return { connected: true, latencyMs: Date.now() - start };
  } catch (error) {
    return {
      connected: false,
      latencyMs: Date.now() - start,
      error: safeErrorMessage(error, 'Unknown database error'),
    };
  }
}

async function checkRedis(): Promise<{ configured: boolean; connected: boolean; latencyMs?: number }> {
  const redis = getRedis();
  if (!redis) return { configured: false, connected: false };
  const start = Date.now();
  try {
    await Promise.race([redis.ping(), new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 2000))]);
    return { configured: true, connected: true, latencyMs: Date.now() - start };
  } catch {
    return { configured: true, connected: false, latencyMs: Date.now() - start };
  }
}

// Details (error text, Redis, versions) only for a caller with
// HEALTHCHECK_TOKEN (header x-health-token) - or anyone outside production.
function mayBeVerbose(request: NextRequest): boolean {
  const expected = process.env.HEALTHCHECK_TOKEN;
  if (!expected) return process.env.NODE_ENV !== 'production';
  const given = Buffer.from(request.headers.get('x-health-token') || '');
  const wanted = Buffer.from(expected);
  return given.length === wanted.length && crypto.timingSafeEqual(given, wanted);
}

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const verbose = searchParams.get('verbose') === 'true' && mayBeVerbose(request);

  const [database, redis] = await Promise.all([checkDatabase(), checkRedis()]);
  // Redis is part of health only where it is configured (rate limits and
  // caches fall back to memory, but several replicas then disagree).
  const healthy = database.connected && (!redis.configured || redis.connected);

  const body: Record<string, unknown> = {
    status: healthy ? 'ok' : 'degraded',
    timestamp: new Date().toISOString(),
    uptimeSeconds: Math.round(process.uptime()),
    database: { connected: database.connected, latencyMs: database.latencyMs },
    redis: redis.configured ? { connected: redis.connected } : 'not configured',
  };

  if (!database.connected && verbose) {
    (body.database as Record<string, unknown>).error = database.error;
  }

  if (verbose) {
    body.realtime = {
      // Whether live push (Pusher) is configured - the app degrades
      // gracefully to polling either way, so this is informational, not a
      // health condition on its own.
      pusherConfigured: Boolean(
        process.env.PUSHER_APP_ID && process.env.PUSHER_KEY && process.env.PUSHER_SECRET && process.env.PUSHER_CLUSTER
      ),
    };
    body.nodeVersion = process.version;
    body.release = process.env.APP_VERSION || null;
    if (redis.configured) body.redis = redis;
  }

  return NextResponse.json(body, { status: healthy ? 200 : 503 });
}

// Some load balancers/uptime monitors send HEAD requests instead of GET.
export async function HEAD() {
  const database = await checkDatabase();
  return new NextResponse(null, { status: database.connected ? 200 : 503 });
}
