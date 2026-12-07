import { revalidateTag, unstable_cache } from 'next/cache';
import { isMultiTenant } from './tenancy/host.ts';
import { currentTenant, runWithTenant, tenantKeyPrefix } from './tenancy/context.ts';

// Shared cache-tag vocabulary for Next.js's built-in data cache
// (unstable_cache), used to cache the expensive dashboard/report
// aggregates in src/app/api/admin/dashboard, /api/analytics,
// /api/monitoring, /api/reports* etc. Previously every one of those routes
// recomputed its full aggregation from scratch on every single request -
// no caching layer of any kind existed anywhere in this codebase.
//
// Each cached query function (defined per-route with `unstable_cache(fn,
// [key], { tags, revalidate })`, Next's own documented pattern - see any of
// the routes above) is tagged with whichever of these describe the tables
// it reads. `invalidateReportCaches()` is called from the handful of
// high-traffic write choke points every mutation already funnels through
// (insertLeadRecord, recordLeadAssignment - see their own call sites) so a
// lead being created/reassigned/status-changed shows up immediately rather
// than waiting out the revalidate window. The per-route `revalidate`
// seconds is the safety-net upper bound on staleness for every write path
// that *isn't* explicitly hooked (most payment/appointment mutations) -
// pick something reasonable per route, not "revalidate: false".
export const CACHE_TAGS = {
  leads: 'data:leads',
  appointments: 'data:appointments',
  payments: 'data:payments',
  employees: 'data:employees',
  targets: 'data:targets',
} as const;

export type ReportCacheTag = typeof CACHE_TAGS[keyof typeof CACHE_TAGS];

type CacheOptions = { tags: ReportCacheTag[]; revalidate: number };

/**
 * unstable_cache, kept apart per tenant. unstable_cache keys entries only by
 * the function's arguments and forbids reading request headers inside the
 * cached function, so a plain unstable_cache would hand one company's
 * dashboard to another. In multi-tenant mode each tenant gets its own cached
 * function, with the tenant in its key parts and tags, and the computation
 * runs with that tenant in scope (so its queries reach that tenant's DB).
 */
export function tenantCache<Args extends unknown[], Result>(
  compute: (...args: Args) => Promise<Result>,
  keyParts: string[],
  options: CacheOptions,
): (...args: Args) => Promise<Result> {
  if (!isMultiTenant()) return unstable_cache(compute, keyParts, options);

  const perTenant = new Map<string, (...args: Args) => Promise<Result>>();
  return async (...args: Args) => {
    const tenant = await currentTenant();
    let cached = perTenant.get(tenant.slug);
    if (!cached) {
      const prefix = `t-${tenant.slug}:`;
      cached = unstable_cache(compute, [prefix, ...keyParts], {
        ...options,
        tags: options.tags.map((tag) => `${prefix}${tag}`),
      });
      perTenant.set(tenant.slug, cached);
    }
    const run = cached;
    return runWithTenant(tenant, () => run(...args));
  };
}

/**
 * Marks the current tenant's cached reports that read `tags` as stale.
 * Never throws (a failed invalidation must not break the write it follows);
 * callers need not await it.
 */
export async function invalidateReportCaches(tags: ReportCacheTag[]): Promise<void> {
  let prefix: string;
  try {
    prefix = await tenantKeyPrefix();
  } catch (error) {
    console.error('Failed to resolve tenant for cache invalidation:', error);
    return;
  }
  for (const baseTag of tags) {
    const tag = `${prefix}${baseTag}`;
    try {
      // This Next.js build's revalidateTag requires an explicit cache-life
      // "profile" as a second argument (newer signature than the classic
      // single-arg revalidateTag docs still describe) - { expire: 0 } says
      // "this tag's data is stale as of now", which is exactly on-demand
      // invalidation's intent. Verified empirically (see the live cache
      // test run alongside this change) that a call immediately after this
      // one is treated as a cache miss rather than serving stale data.
      revalidateTag(tag, { expire: 0 });
    } catch (error) {
      // revalidateTag throws if called outside a request/action context in
      // some Next.js execution modes (e.g. a cron tick) - never let a cache
      // invalidation failure break the write it's attached to.
      console.error(`Failed to revalidate cache tag "${tag}":`, error);
    }
  }
}
