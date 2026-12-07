// Runs an async task at most once per process per key (e.g. "make sure this
// table/column exists"). Concurrent callers share the same in-flight promise;
// a failure is NOT cached, so the next call retries.
//
// Many routes/services issue CREATE TABLE IF NOT EXISTS / SHOW COLUMNS /
// ALTER TABLE checks on every request - a database round trip (and possibly a
// metadata lock) each time. Schema changes belong in migrations; until those
// checks are moved there, this makes each one cost a single round trip per
// process instead of one per request.
//
// Multi-tenant mode: "once" means once per tenant database, so the key is
// prefixed with the current tenant.

import { tenantKeyPrefix } from './tenancy/context.ts';

declare global {
  var __dmRunOnce: Map<string, Promise<unknown>> | undefined;
}

const tasks: Map<string, Promise<unknown>> = (globalThis.__dmRunOnce ??= new Map());

export async function runOnce<T>(baseKey: string, task: () => Promise<T>): Promise<T> {
  const key = `${await tenantKeyPrefix()}${baseKey}`;
  const existing = tasks.get(key) as Promise<T> | undefined;
  if (existing) return existing;
  const promise = task().catch((error) => {
    tasks.delete(key);
    throw error;
  });
  tasks.set(key, promise);
  return promise;
}
