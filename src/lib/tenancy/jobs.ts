// Scheduled work in multi-tenant mode: the job runs once per tenant that may
// be served, each run with that tenant in scope (so its queries, caches and
// notifications go to that tenant only). One tenant failing does not stop the
// others. In single-tenant mode the job just runs.

import { isMultiTenant } from './host.ts';
import { listServableTenants } from './control.ts';
import { runWithTenant } from './context.ts';

export async function forEachTenant(jobName: string, job: () => Promise<unknown>): Promise<void> {
  if (!isMultiTenant()) {
    await job();
    return;
  }
  const tenants = await listServableTenants();
  for (const tenant of tenants) {
    try {
      await runWithTenant(tenant, job);
    } catch (error) {
      console.error(`${jobName} failed for tenant ${tenant.slug}:`, error);
    }
  }
}
