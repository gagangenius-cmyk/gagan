// Workspace offboarding (multi-tenant mode).
//
//   cancelTenant()     the workspace is closed at once (nobody can sign in)
//                      and kept for OFFBOARDING_RETENTION_DAYS (default 30)
//                      so it can be restored or exported for the customer.
//   restoreTenant()    undoes a cancellation before the purge.
//   purgeDueTenants()  nightly: for each cancelled workspace past its date,
//                      drops its database, deletes its files and hosts, and
//                      anonymises its control-plane row. Payments are kept
//                      (accounting records); the signup request's contact
//                      details are erased. Nightly backups still hold the
//                      data until they rotate out (BACKUP_RETENTION_DAYS).
//
// Relative imports only: shared by the app and scripts/tenancy.ts.

import fs from 'node:fs/promises';
import path from 'node:path';
import type mysql from 'mysql2/promise';
import { controlPool, DB_NAME_PATTERN, invalidateTenantCache, recordControlAudit, type Tenant } from './control.ts';
import { adminConnection, quoteIdent } from './provision.ts';

export const OFFBOARDING_RETENTION_DAYS = () => Math.max(7, Number(process.env.OFFBOARDING_RETENTION_DAYS) || 30);

type Log = (line: string) => void;

export async function cancelTenant(tenant: Tenant, actor: string, reason: string | null): Promise<{ purgeAfter: string }> {
  if (tenant.status === 'cancelled') throw new Error('Already cancelled');
  if (tenant.status === 'provisioning') throw new Error('The workspace is still being created');
  const days = OFFBOARDING_RETENTION_DAYS();
  await controlPool().query(
    `UPDATE tenants SET status = 'cancelled', cancelled_at = UTC_TIMESTAMP(), purge_after = UTC_TIMESTAMP() + INTERVAL ? DAY
      WHERE id = ? AND purged_at IS NULL`,
    [days, tenant.id],
  );
  const [[row]] = await controlPool().query<(mysql.RowDataPacket & { purge_after: string })[]>('SELECT purge_after FROM tenants WHERE id = ?', [tenant.id]);
  invalidateTenantCache();
  await recordControlAudit(tenant.id, actor, 'tenant.cancelled', { from: tenant.status, purgeAfter: row.purge_after, reason });
  return { purgeAfter: row.purge_after };
}

export async function restoreTenant(tenantId: number, actor: string, reason: string | null): Promise<void> {
  // Back to suspended: the operator reactivates it once billing is sorted out.
  const [result] = await controlPool().query<mysql.ResultSetHeader>(
    `UPDATE tenants SET status = 'suspended', cancelled_at = NULL, purge_after = NULL
      WHERE id = ? AND status = 'cancelled' AND purged_at IS NULL`,
    [tenantId],
  );
  if (!result.affectedRows) throw new Error('Only a cancelled workspace that has not been deleted can be restored');
  invalidateTenantCache();
  await recordControlAudit(tenantId, actor, 'tenant.restored', { reason });
}

function storageFolder(tenantId: number): string {
  const root = path.resolve(process.env.PRIVATE_STORAGE_DIR || path.join(process.cwd(), 'private-storage', 'files'));
  return path.join(root, `tenant-${tenantId}`);
}

/** Deletes every cancelled workspace whose retention period has ended. */
export async function purgeDueTenants(actor = 'system:offboarding', log: Log = console.log): Promise<number> {
  const pool = controlPool();
  const [due] = await pool.query<(mysql.RowDataPacket & { id: number; slug: string; db_name: string })[]>(
    `SELECT id, slug, db_name FROM tenants
      WHERE status = 'cancelled' AND purged_at IS NULL AND purge_after IS NOT NULL AND purge_after <= UTC_TIMESTAMP()
      ORDER BY id`,
  );
  let purged = 0;
  for (const tenant of due) {
    try {
      await purgeTenant(tenant, actor, log);
      purged += 1;
    } catch (error) {
      log(`[offboarding] FAILED to delete workspace ${tenant.slug}: ${error instanceof Error ? error.message : String(error)}`);
      await recordControlAudit(tenant.id, actor, 'tenant.purge_failed', { error: error instanceof Error ? error.message : String(error) }).catch(() => undefined);
    }
  }
  return purged;
}

async function purgeTenant(tenant: { id: number; slug: string; db_name: string }, actor: string, log: Log): Promise<void> {
  const pool = controlPool();
  if (!DB_NAME_PATTERN.test(tenant.db_name)) throw new Error('invalid database name');
  // Claim it (a second worker, or a restore at the same moment, then does nothing).
  const [claim] = await pool.query<mysql.ResultSetHeader>(
    `UPDATE tenants SET purged_at = UTC_TIMESTAMP()
      WHERE id = ? AND status = 'cancelled' AND purged_at IS NULL AND purge_after <= UTC_TIMESTAMP()`,
    [tenant.id],
  );
  if (!claim.affectedRows) return;
  invalidateTenantCache();
  try {
    const conn = await adminConnection();
    try {
      // sql-safe: quoteIdent() only accepts names matching DB_NAME_PATTERN
      await conn.query(`DROP DATABASE IF EXISTS ${quoteIdent(tenant.db_name)}`);
    } finally {
      await conn.end();
    }
  } catch (error) {
    await pool.query('UPDATE tenants SET purged_at = NULL WHERE id = ?', [tenant.id]);
    throw error;
  }
  await fs.rm(storageFolder(tenant.id), { recursive: true, force: true });
  await pool.query('DELETE FROM tenant_domains WHERE tenant_id = ?', [tenant.id]);
  await pool.query('DELETE FROM tenant_usage WHERE tenant_id = ?', [tenant.id]);
  await pool.query(
    `UPDATE signup_requests SET company_name = 'Deleted workspace', admin_name = '[erased]', admin_email = CONCAT('erased-', id, '@invalid'),
            admin_username = CONCAT('erased', id), password_hash = NULL, ip = NULL WHERE tenant_id = ?`,
    [tenant.id],
  );
  // The row stays (payments point at it); the slug and database name are freed.
  await pool.query(
    `UPDATE tenants SET name = CONCAT('Deleted workspace #', id), slug = CONCAT('deleted-', id), db_name = CONCAT('purged_', id) WHERE id = ?`,
    [tenant.id],
  );
  await recordControlAudit(tenant.id, actor, 'tenant.purged', { slug: tenant.slug, database: tenant.db_name });
  log(`[offboarding] deleted workspace ${tenant.slug} (database ${tenant.db_name}, files, hosts)`);
}
