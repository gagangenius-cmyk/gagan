import Redis from 'ioredis';

// Shared Redis connection (rate limiting now; caching, sessions and job queues
// in later phases). Optional: when REDIS_URL is unset (local dev) callers get
// null and fall back to in-process behaviour. In production with several app
// replicas REDIS_URL must be set, or each replica keeps its own counters.

declare global {
  var __dmRedis: Redis | null | undefined;
}

export function getRedis(): Redis | null {
  if (globalThis.__dmRedis !== undefined) return globalThis.__dmRedis;

  const url = process.env.REDIS_URL;
  if (!url) {
    if (process.env.NODE_ENV === 'production') {
      console.warn('[redis] REDIS_URL is not set - rate limits are per-process only.');
    }
    globalThis.__dmRedis = null;
    return null;
  }

  const client = new Redis(url, {
    // Fail fast instead of queueing commands forever when Redis is down;
    // callers treat an error as "Redis unavailable" and fall back.
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    connectTimeout: 2000,
    lazyConnect: false,
  });
  client.on('error', (error) => {
    console.error('[redis] connection error:', error.message);
  });
  globalThis.__dmRedis = client;
  return client;
}
