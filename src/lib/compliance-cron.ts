// Nightly compliance housekeeping (03:00 UTC), once per workspace:
//  - security log rows past SECURITY_AUDIT_RETENTION_DAYS are deleted.
// and once (multi-tenant mode): cancelled workspaces past their retention
// period are deleted (src/lib/tenancy/offboarding.ts).
// Runs in the process that runs scheduled jobs (RUN_SCHEDULED_JOBS).

import { forEachTenant } from '@/lib/tenancy/jobs';
import { purgeOldSecurityEvents } from '@/lib/securityAudit';
import { isMultiTenant } from '@/lib/tenancy/host';
import { purgeDueTenants } from '@/lib/tenancy/offboarding';

declare global {
  var __dmComplianceCronStarted: boolean | undefined;
}

export async function runComplianceJob(): Promise<void> {
  if (isMultiTenant()) {
    try {
      const deleted = await purgeDueTenants();
      if (deleted) console.log(`[compliance] deleted ${deleted} cancelled workspace(s)`);
    } catch (error) {
      console.error('[compliance] workspace deletion failed:', error);
    }
  }
  await forEachTenant('compliance', async () => {
    const purged = await purgeOldSecurityEvents();
    if (purged) console.log(`[compliance] purged ${purged} security log rows past retention`);
  });
}

export async function startComplianceCron() {
  if (globalThis.__dmComplianceCronStarted) return { started: false };
  let cron: { schedule: (expression: string, task: () => void | Promise<void>, options: { timezone: string }) => unknown };
  try {
    const cronPackage = await import('node-cron');
    cron = (cronPackage.default || cronPackage) as typeof cron;
  } catch (error) {
    console.warn('node-cron is not available; compliance job was not started.', error);
    return { started: false };
  }
  cron.schedule('0 3 * * *', async () => {
    try {
      await runComplianceJob();
    } catch (error) {
      console.error('Compliance job failed:', error);
    }
  }, { timezone: 'UTC' });
  globalThis.__dmComplianceCronStarted = true;
  return { started: true };
}
