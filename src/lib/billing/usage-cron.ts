// Nightly, per tenant: record usage (seats, branches, leads, stored files)
// in the control plane, and reconcile the subscription's seat count with the
// active users - catching any change whose immediate sync was lost.

import { promises as fs } from 'node:fs';
import path from 'node:path';
import { QueryTypes } from 'sequelize';
import { sequelize } from '@/lib/sequelize';
import { isMultiTenant } from '@/lib/tenancy/host';
import { forEachTenant } from '@/lib/tenancy/jobs';
import { currentTenant } from '@/lib/tenancy/context';
import { controlPool } from '@/lib/tenancy/control';
import { storageRoot } from '@/lib/storage';
import { countActiveBranches, countActiveSeats, syncSeats } from './entitlements';

declare global {
  var __dmBillingUsageCronStarted: boolean | undefined;
}

async function directorySize(dir: string): Promise<number> {
  let total = 0;
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) total += await directorySize(full);
    else if (entry.isFile()) total += (await fs.stat(full).catch(() => ({ size: 0 }))).size;
  }
  return total;
}

export async function recordUsageForCurrentTenant(): Promise<void> {
  const tenant = await currentTenant();
  const [seats, branches, [leadRow]] = await Promise.all([
    countActiveSeats(),
    countActiveBranches(),
    sequelize.query<{ total: number }>('SELECT COUNT(*) AS total FROM crm_forum_leads', { type: QueryTypes.SELECT }),
  ]);
  // Local private storage keeps each tenant under tenant-<id>/ (src/lib/storage.ts).
  const storageBytes = await directorySize(path.join(storageRoot(), `tenant-${tenant.id}`));
  await controlPool().query(
    `INSERT INTO tenant_usage (tenant_id, usage_date, seats, branches, leads, storage_bytes)
     VALUES (?, UTC_DATE(), ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE seats = VALUES(seats), branches = VALUES(branches), leads = VALUES(leads),
       storage_bytes = VALUES(storage_bytes), recorded_at = CURRENT_TIMESTAMP`,
    [tenant.id, seats, branches, Number(leadRow?.total) || 0, storageBytes],
  );
  await syncSeats();
}

export async function runBillingUsageJob(): Promise<void> {
  await forEachTenant('billing-usage', recordUsageForCurrentTenant);
}

export async function startBillingUsageCron() {
  if (!isMultiTenant() || globalThis.__dmBillingUsageCronStarted) return { started: false };
  let cron: { schedule: (expression: string, task: () => void | Promise<void>, options: { timezone: string }) => unknown };
  try {
    const cronPackage = await import('node-cron');
    cron = (cronPackage.default || cronPackage) as typeof cron;
  } catch (error) {
    console.warn('node-cron is not available; billing usage job was not started.', error);
    return { started: false };
  }
  cron.schedule('30 2 * * *', async () => {
    try {
      await runBillingUsageJob();
    } catch (error) {
      console.error('Billing usage job failed:', error);
    }
  }, { timezone: 'UTC' });
  globalThis.__dmBillingUsageCronStarted = true;
  return { started: true };
}
