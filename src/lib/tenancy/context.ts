// Which tenant the current code is working for.
//
// Inside an HTTP request the tenant comes from the request host (see
// host.ts); background work (scheduled jobs, the worker) must say which
// tenant it is acting for with runWithTenant(). There is no default tenant:
// code that reaches the database without either gets an error, never another
// company's data.

import { AsyncLocalStorage } from 'node:async_hooks';
import { hostFromHeaders, isMultiTenant } from './host.ts';
import { resolveTenantByHost, SERVABLE_STATUSES, type Tenant } from './control.ts';

declare global {
  var __dmTenantStorage: AsyncLocalStorage<Tenant> | undefined;
}

const storage: AsyncLocalStorage<Tenant> = (globalThis.__dmTenantStorage ??= new AsyncLocalStorage<Tenant>());

export class TenantResolutionError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'TenantResolutionError';
    this.status = status;
  }
}

/** Runs `task` (and everything it awaits) on behalf of `tenant`. */
export function runWithTenant<T>(tenant: Tenant, task: () => Promise<T>): Promise<T> {
  return storage.run(tenant, task);
}

/** The tenant set by runWithTenant(), if any (synchronous; no request lookup). */
export const tenantFromScope = (): Tenant | undefined => storage.getStore();

/**
 * The tenant the current code acts for. Multi-tenant mode only - callers in
 * single mode should not need it (see tenantKeyPrefix()).
 */
export async function currentTenant(): Promise<Tenant> {
  const scoped = storage.getStore();
  if (scoped) return scoped;

  let host = '';
  try {
    const { headers } = await import('next/headers');
    host = hostFromHeaders(await headers());
  } catch {
    throw new TenantResolutionError('No tenant in scope: background work must run inside runWithTenant()', 500);
  }
  const tenant = await resolveTenantByHost(host);
  if (!tenant) throw new TenantResolutionError(`No workspace is configured for ${host || 'this host'}`, 404);
  if (!SERVABLE_STATUSES.has(tenant.status)) {
    throw new TenantResolutionError('This workspace is not available. Contact your administrator.', 403);
  }
  return tenant;
}

/**
 * Runs `task` pinned to the current tenant - for work that outlives the
 * request (fire-and-forget processing after a response is sent), so it never
 * depends on request headers still being readable.
 */
export async function inCurrentTenant<T>(task: () => Promise<T>): Promise<T> {
  if (!isMultiTenant()) return task();
  return runWithTenant(await currentTenant(), task);
}

/**
 * Prefix for anything shared between tenants: cache keys and tags, rate-limit
 * buckets, realtime channels, stored file paths. '' in single-tenant mode, so
 * existing keys and paths are unchanged there.
 */
export async function tenantKeyPrefix(): Promise<string> {
  if (!isMultiTenant()) return '';
  return `t-${(await currentTenant()).slug}:`;
}
