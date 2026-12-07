import { randomUUID } from 'crypto';
import { getRedis } from '@/lib/redis';
import { tenantKeyPrefix } from '@/lib/tenancy/context';

// Sliding-window rate limiter.
// - With REDIS_URL set: counters live in Redis (sorted set per key), so limits
//   hold across app replicas and restarts.
// - Without it, or if Redis errors: falls back to an in-process map, so a
//   Redis outage degrades protection instead of taking login down.
const WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const MAX_ATTEMPTS = 5;
const KEY_PREFIX = 'rl:';

// Multi-tenant mode: buckets are per tenant ("t-acme:<ip>:<email>"), so the
// same username on two workspaces never shares (or locks out) a counter.
// Keys starting "platform:" (self-serve signup, on no tenant's host) are
// shared across the whole platform.
const scopedKey = async (key: string) => (key.startsWith('platform:') ? key : `${await tenantKeyPrefix()}${key}`);

type LimitOptions = { windowMs?: number; maxAttempts?: number };
type LimitResult = { allowed: boolean; retryAfterSeconds: number };

// ── in-process fallback ─────────────────────────────────────────────────────
const attemptsByKey = new Map<string, number[]>();

function pruneOld(timestamps: number[], windowMs: number, now: number): number[] {
  return timestamps.filter((t) => now - t < windowMs);
}

function memoryCheck(key: string, windowMs: number, maxAttempts: number): LimitResult {
  const now = Date.now();
  const timestamps = pruneOld(attemptsByKey.get(key) || [], windowMs, now);
  if (timestamps.length >= maxAttempts) {
    return { allowed: false, retryAfterSeconds: Math.ceil((windowMs - (now - timestamps[0])) / 1000) };
  }
  return { allowed: true, retryAfterSeconds: 0 };
}

function memoryRecord(key: string, windowMs: number): void {
  const now = Date.now();
  const timestamps = pruneOld(attemptsByKey.get(key) || [], windowMs, now);
  timestamps.push(now);
  attemptsByKey.set(key, timestamps);
}

// Keep the map from growing unbounded under sustained scanning/abuse.
const SWEEP_WINDOW_MS = 24 * 60 * 60 * 1000;
setInterval(() => {
  const now = Date.now();
  for (const [key, timestamps] of attemptsByKey) {
    if (pruneOld(timestamps, SWEEP_WINDOW_MS, now).length === 0) attemptsByKey.delete(key);
  }
}, 60 * 60 * 1000).unref?.();

// ── public API ──────────────────────────────────────────────────────────────

/** Is another attempt allowed for this key right now? Does not count an attempt. */
export async function checkRateLimit(baseKey: string, options?: LimitOptions): Promise<LimitResult> {
  const key = await scopedKey(baseKey);
  const windowMs = options?.windowMs ?? WINDOW_MS;
  const maxAttempts = options?.maxAttempts ?? MAX_ATTEMPTS;
  const redis = getRedis();
  if (redis) {
    try {
      const redisKey = KEY_PREFIX + key;
      const now = Date.now();
      const [, countResult, oldestResult] = (await redis
        .multi()
        .zremrangebyscore(redisKey, 0, now - windowMs)
        .zcard(redisKey)
        .zrange(redisKey, 0, 0, 'WITHSCORES')
        .exec()) || [];
      const count = Number(countResult?.[1] || 0);
      if (count >= maxAttempts) {
        const oldest = Number((oldestResult?.[1] as string[] | undefined)?.[1] || now);
        return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((windowMs - (now - oldest)) / 1000)) };
      }
      return { allowed: true, retryAfterSeconds: 0 };
    } catch (error) {
      console.error('[rateLimiter] Redis check failed, using in-process fallback:', (error as Error).message);
    }
  }
  return memoryCheck(key, windowMs, maxAttempts);
}

/** Counts one attempt (e.g. a failed login, or any request for per-request limits). */
export async function recordFailedAttempt(baseKey: string, options?: { windowMs?: number }): Promise<void> {
  const key = await scopedKey(baseKey);
  const windowMs = options?.windowMs ?? WINDOW_MS;
  const redis = getRedis();
  if (redis) {
    try {
      const redisKey = KEY_PREFIX + key;
      const now = Date.now();
      await redis.multi().zadd(redisKey, now, `${now}:${randomUUID()}`).pexpire(redisKey, windowMs).exec();
      return;
    } catch (error) {
      console.error('[rateLimiter] Redis record failed, using in-process fallback:', (error as Error).message);
    }
  }
  memoryRecord(key, windowMs);
}

export async function clearRateLimit(baseKey: string): Promise<void> {
  const key = await scopedKey(baseKey);
  attemptsByKey.delete(key);
  const redis = getRedis();
  if (redis) {
    try {
      await redis.del(KEY_PREFIX + key);
    } catch (error) {
      console.error('[rateLimiter] Redis clear failed:', (error as Error).message);
    }
  }
}

/**
 * Check-and-count in one call, for limits on every request (password reset,
 * public intake forms) rather than only on failures.
 */
export async function consumeRateLimit(key: string, options?: LimitOptions): Promise<LimitResult> {
  const result = await checkRateLimit(key, options);
  if (result.allowed) await recordFailedAttempt(key, options);
  return result;
}

/**
 * The caller's IP, from the one header our own reverse proxy sets.
 *
 * X-Forwarded-For's first entry is whatever the client typed, so trusting it
 * let anyone reset their login rate limit (or fake an office IP for
 * attendance) by sending a new value per request. nginx (see
 * deploy/nginx/nginx.conf) resolves the real client IP - from Cloudflare's
 * CF-Connecting-IP when the request came through a Cloudflare edge IP - and
 * overwrites X-Real-IP with it. Set TRUSTED_IP_HEADER to change which header
 * is trusted (e.g. "cf-connecting-ip" when Cloudflare talks to the app
 * directly). Outside production, X-Forwarded-For is used as a convenience.
 */
export function getClientIp(request: Request): string {
  const trustedHeader = (process.env.TRUSTED_IP_HEADER || 'x-real-ip').toLowerCase();
  const trusted = request.headers.get(trustedHeader)?.split(',')[0]?.trim();
  if (trusted) return trusted;
  if (process.env.NODE_ENV !== 'production') {
    return request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown';
  }
  return 'unknown';
}
