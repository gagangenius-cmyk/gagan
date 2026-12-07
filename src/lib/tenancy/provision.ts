// Creating tenant databases and keeping them migrated.
//
//   provisionTenant()       new tenant: database, baseline schema, reference
//                           data, migrations, first branch and CEO account,
//                           then registered in the control plane.
//   adoptExistingTenant()   registers a database that already exists (the
//                           original single-company DM database = tenant #1).
//   migrateTenant()         applies migrations/*.sql not yet recorded in the
//                           tenant's schema_migrations table.
//   migrateControlPlane()   applies db/control/*.sql.
//
// Provisioning needs a MySQL account that may CREATE DATABASE
// (TENANT_ADMIN_DATABASE_URL, falling back to DATABASE_URL). The app's runtime
// account only needs privileges on the tenant databases (`tenant\_%`.*).
//
// Relative imports only: shared by the app and scripts/tenancy.ts.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import mysql from 'mysql2/promise';
import { splitSqlStatements } from './sqlScript.ts';
import {
  controlPool,
  DB_NAME_PATTERN,
  getTenantBySlug,
  invalidateTenantCache,
  recordControlAudit,
  SLUG_PATTERN,
  type Tenant,
  type TenantStatus,
} from './control.ts';
import { normalizeHost } from './host.ts';

const ROOT = process.cwd();
const TENANT_SQL_DIR = path.join(ROOT, 'db', 'tenant');
const MIGRATIONS_DIR = path.join(ROOT, 'migrations');
const CONTROL_SQL_DIR = path.join(ROOT, 'db', 'control');

export type Logger = (message: string) => void;
const silent: Logger = () => {};

/** Server-level connection (no default database) able to create databases. */
export async function adminConnection(): Promise<mysql.Connection> {
  const raw = process.env.TENANT_ADMIN_DATABASE_URL || process.env.DATABASE_URL;
  if (!raw) throw new Error('TENANT_ADMIN_DATABASE_URL (or DATABASE_URL) must be set');
  const url = new URL(raw);
  url.pathname = '/';
  return mysql.createConnection({ uri: url.toString(), dateStrings: true, multipleStatements: false });
}

export const tenantDbName = (slug: string) =>
  `${process.env.TENANT_DB_PREFIX || 'tenant_'}${slug.replace(/-/g, '_')}`;

export const quoteIdent = (name: string) => {
  if (!DB_NAME_PATTERN.test(name)) throw new Error(`Refusing unsafe database name: ${name}`);
  return `\`${name}\``;
};

// Older migrations predate IF NOT EXISTS for indexes/columns; re-creating an
// object that already exists is the intended idempotent outcome (the same
// rule scripts/setup-database.js always applied).
const ALREADY_EXISTS = new Set(['ER_DUP_KEYNAME', 'ER_DUP_FIELDNAME', 'ER_TABLE_EXISTS_ERROR', 'ER_FK_DUP_NAME', 'ER_CANT_DROP_FIELD_OR_KEY']);
const alreadyExists = (error: unknown) => {
  const { code = '', message = '' } = error as { code?: string; message?: string };
  // MariaDB reports a duplicate foreign key name as errno 121 on ALTER TABLE.
  return ALREADY_EXISTS.has(code) || (code === 'ER_CANT_CREATE_TABLE' && /errno: 121/.test(message));
};

async function runScript(
  conn: mysql.Connection,
  file: string,
  log: Logger,
  options: { tolerateExisting?: boolean } = {},
): Promise<number> {
  const statements = splitSqlStatements(fs.readFileSync(file, 'utf8'));
  for (const sql of statements) {
    try {
      await conn.query(sql);
    } catch (error) {
      if (options.tolerateExisting && alreadyExists(error)) continue;
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`${path.basename(file)}: ${message}\n  in: ${sql.slice(0, 200)}`);
    }
  }
  log(`  applied ${path.basename(file)} (${statements.length} statements)`);
  return statements.length;
}

const sha256 = (text: string) => crypto.createHash('sha256').update(text).digest('hex');

/** Applies every migrations/*.sql file the tenant has not recorded yet, in name order. */
export async function migrateTenant(
  dbName: string,
  options: {
    log?: Logger;
    markOnly?: boolean;
    /** Record migrations up to and including this file as applied; run the rest. */
    appliedThrough?: string;
    conn?: mysql.Connection;
  } = {},
): Promise<string[]> {
  const log = options.log || silent;
  const conn = options.conn || (await adminConnection());
  try {
    // sql-safe: quoteIdent() only accepts names matching DB_NAME_PATTERN
    await conn.query(`USE ${quoteIdent(dbName)}`);
    await conn.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name VARCHAR(190) NOT NULL PRIMARY KEY,
      checksum CHAR(64) NOT NULL,
      applied_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    const [rows] = await conn.query<mysql.RowDataPacket[]>('SELECT name FROM schema_migrations');
    const applied = new Set(rows.map((r) => String(r.name)));
    const files = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
    if (options.appliedThrough && !files.includes(options.appliedThrough)) {
      throw new Error(`Unknown migration ${options.appliedThrough}`);
    }
    const done: string[] = [];
    let recorded = 0;
    for (const name of files) {
      if (applied.has(name)) continue;
      const file = path.join(MIGRATIONS_DIR, name);
      const recordOnly = options.markOnly || (options.appliedThrough !== undefined && name <= options.appliedThrough);
      if (recordOnly) recorded += 1;
      else await runScript(conn, file, log, { tolerateExisting: true });
      await conn.query('INSERT INTO schema_migrations (name, checksum) VALUES (?, ?)', [name, sha256(fs.readFileSync(file, 'utf8'))]);
      done.push(name);
    }
    if (recorded) log(`  recorded ${recorded} migrations as already applied`);
    return done;
  } finally {
    if (!options.conn) await conn.end();
  }
}

export async function migrateControlPlane(log: Logger = silent): Promise<string[]> {
  const pool = controlPool();
  const conn = await pool.getConnection();
  try {
    await conn.query(`CREATE TABLE IF NOT EXISTS control_migrations (
      name VARCHAR(190) NOT NULL PRIMARY KEY,
      applied_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    const [rows] = await conn.query<mysql.RowDataPacket[]>('SELECT name FROM control_migrations');
    const applied = new Set(rows.map((r) => String(r.name)));
    const done: string[] = [];
    for (const name of fs.readdirSync(CONTROL_SQL_DIR).filter((f) => f.endsWith('.sql')).sort()) {
      if (applied.has(name)) continue;
      for (const sql of splitSqlStatements(fs.readFileSync(path.join(CONTROL_SQL_DIR, name), 'utf8'))) {
        await conn.query(sql);
      }
      await conn.query('INSERT INTO control_migrations (name) VALUES (?)', [name]);
      log(`  applied control ${name}`);
      done.push(name);
    }
    return done;
  } finally {
    conn.release();
  }
}

/**
 * Inserts a row, filling NOT NULL columns that have no default with an empty
 * value of the right type. The legacy tables have many such columns that the
 * app never sets on creation.
 */
async function insertRow(conn: mysql.Connection, table: string, values: Record<string, unknown>): Promise<number> {
  const [columns] = await conn.query<mysql.RowDataPacket[]>(
    `SELECT column_name AS name, data_type AS type FROM information_schema.columns
     WHERE table_schema = DATABASE() AND table_name = ? AND is_nullable = 'NO'
       AND column_default IS NULL AND extra NOT LIKE '%auto_increment%' AND extra NOT LIKE '%GENERATED%'`,
    [table],
  );
  const row: Record<string, unknown> = { ...values };
  for (const { name, type } of columns) {
    if (name in row) continue;
    if (/int|decimal|float|double|bit/.test(type)) row[name] = 0;
    else if (/date|time/.test(type)) row[name] = new Date();
    else row[name] = '';
  }
  const [result] = await conn.query<mysql.ResultSetHeader>(`INSERT INTO \`${table}\` SET ?`, [row]);
  return result.insertId;
}

export type ProvisionInput = {
  slug: string;
  name: string;
  hosts: string[];
  /** password (hashed here) or passwordHash (bcrypt, e.g. from a signup request). */
  admin: { name: string; username: string; email: string; password?: string; passwordHash?: string };
  /** First branch; its country must match a crm_currency.country row. */
  branch?: { name?: string; country?: string; abbrv?: string };
  /** Company profile defaults (editable later in Settings > Company). */
  company?: { legalName?: string; timezone?: string; currency?: string };
  status?: TenantStatus;
  plan?: string | null;
  /** Free trial length; the workspace turns read-only when it ends without a plan. */
  trialDays?: number;
  /** Manual billing: the paid period, its length and users bought beyond the plan's. */
  paidUntil?: Date | null;
  billingInterval?: 'month' | 'year' | null;
  extraSeats?: number;
  /** Default true. Self-serve signup sets false: the admin chose the password. */
  adminMustChangePassword?: boolean;
  /**
   * On failure, drop the database this call created and remove the tenant
   * (self-serve signup: nothing half-built is left behind). Operators keep
   * the default, so a failed run can be inspected.
   */
  discardOnFailure?: boolean;
  actor?: string;
  log?: Logger;
};

export async function provisionTenant(input: ProvisionInput): Promise<Tenant> {
  const log = input.log || silent;
  const slug = input.slug.toLowerCase();
  if (!SLUG_PATTERN.test(slug)) throw new Error('Slug must be 3-42 characters: lowercase letters, digits and hyphens');
  const hosts = [...new Set(input.hosts.map(normalizeHost).filter(Boolean))];
  if (!hosts.length) throw new Error('At least one host is required');
  if (input.admin.passwordHash) {
    if (!/^\$2[aby]\$\d{2}\$/.test(input.admin.passwordHash)) throw new Error('The admin password hash is not a bcrypt hash');
  } else if (!input.admin.password || input.admin.password.length < 10) {
    throw new Error('The admin password must be at least 10 characters');
  }
  const dbName = tenantDbName(slug);
  quoteIdent(dbName);

  const pool = controlPool();
  const [created] = await pool.query<mysql.ResultSetHeader>(
    "INSERT INTO tenants (slug, name, db_name, status, plan) VALUES (?, ?, ?, 'provisioning', ?)",
    [slug, input.name, dbName, input.plan ?? null],
  );
  const tenantId = created.insertId;
  log(`Provisioning tenant #${tenantId} ${slug} -> ${dbName}`);

  const conn = await adminConnection();
  let createdDatabase = false;
  try {
    // sql-safe: quoteIdent() only accepts names matching DB_NAME_PATTERN
    await conn.query(`CREATE DATABASE ${quoteIdent(dbName)} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    createdDatabase = true;
    // sql-safe: quoteIdent() only accepts names matching DB_NAME_PATTERN
    await conn.query(`USE ${quoteIdent(dbName)}`);
    // The baseline keeps legacy zero-date defaults; relax sql_mode while loading it.
    await conn.query("SET SESSION sql_mode = ''");
    await runScript(conn, path.join(TENANT_SQL_DIR, 'baseline.sql'), log);
    await runScript(conn, path.join(TENANT_SQL_DIR, 'reference-data.sql'), log);
    await conn.query("SET SESSION sql_mode = DEFAULT");
    const applied = await migrateTenant(dbName, { log, conn });
    log(`  ${applied.length} migrations applied`);

    const country = input.branch?.country || 'United Arab Emirates';
    const regionId = await insertRow(conn, 'crm_region', { name: country, status: 1 });
    const branchId = await insertRow(conn, 'crm_branch', {
      name: input.branch?.name || 'Head Office',
      branch: country,
      abbrv: (input.branch?.abbrv || 'HQ').toUpperCase().slice(0, 10),
      region: regionId,
      status: 1,
    });
    const [[ceo]] = await conn.query<mysql.RowDataPacket[]>("SELECT id FROM crm_role WHERE name = 'CEO' LIMIT 1");
    if (!ceo) throw new Error('Reference data has no CEO role');
    const adminId = await insertRow(conn, 'crm_employee', {
      name: input.admin.name,
      username: input.admin.username,
      email: input.admin.email,
      password: input.admin.passwordHash || await bcrypt.hash(input.admin.password!, 12),
      must_change_password: input.adminMustChangePassword === false ? 0 : 1,
      role: ceo.id,
      branch: branchId,
      region: regionId,
      status: 1,
    });
    log(`  created branch #${branchId} and CEO account #${adminId} (${input.admin.username})`);

    await conn.query(
      `UPDATE crm_company_profile
          SET display_name = ?, legal_name = ?, support_email = ?, timezone = ?, default_currency = ?
        WHERE id = 1`,
      [
        input.name,
        input.company?.legalName || input.name,
        input.admin.email,
        input.company?.timezone || 'UTC',
        (input.company?.currency || 'USD').toUpperCase(),
      ],
    );

    for (const [i, host] of hosts.entries()) {
      await pool.query('INSERT INTO tenant_domains (host, tenant_id, is_primary) VALUES (?, ?, ?)', [host, tenantId, i === 0 ? 1 : 0]);
    }
    const trialEndsAt = input.trialDays && input.trialDays > 0
      ? new Date(Date.now() + input.trialDays * 24 * 60 * 60 * 1000)
      : null;
    await pool.query(
      'UPDATE tenants SET status = ?, trial_ends_at = ?, paid_until = ?, billing_interval = ?, extra_seats = ? WHERE id = ?',
      [input.status || 'trialing', trialEndsAt, input.paidUntil ?? null, input.billingInterval ?? null, input.extraSeats ?? 0, tenantId],
    );
    await recordControlAudit(tenantId, input.actor || 'system', 'tenant.provisioned', { hosts, dbName });
    invalidateTenantCache();
    log(`Tenant ${slug} ready at ${hosts.join(', ')}`);
  } catch (error) {
    await recordControlAudit(tenantId, input.actor || 'system', 'tenant.provision_failed', {
      error: error instanceof Error ? error.message : String(error),
      discarded: Boolean(input.discardOnFailure),
    }).catch(() => {});
    if (input.discardOnFailure) {
      // Only what this call created: a database that already existed (the
      // CREATE failed) is never dropped.
      if (createdDatabase) {
        // sql-safe: quoteIdent() only accepts names matching DB_NAME_PATTERN
        await conn.query(`DROP DATABASE IF EXISTS ${quoteIdent(dbName)}`).catch((dropError) =>
          console.error(`Could not drop ${dbName} after a failed signup:`, dropError));
      }
      await pool.query("DELETE FROM tenants WHERE id = ? AND status = 'provisioning'", [tenantId]).catch(() => {});
      invalidateTenantCache();
    }
    throw error;
  } finally {
    await conn.end();
  }
  return (await getTenantBySlug(slug))!;
}

/**
 * Registers an existing database as a tenant. With markApplied, every
 * current migration is recorded without running it (the database is known
 * to be up to date); otherwise the idempotent migrations are run once.
 */
export async function adoptExistingTenant(input: {
  slug: string;
  name: string;
  dbName: string;
  hosts: string[];
  markApplied?: boolean;
  /** See migrateTenant(): record up to this migration, run the newer ones. */
  appliedThrough?: string;
  /** The original DM Consultants database: keep its own templates and wording. */
  legacyDm?: boolean;
  status?: TenantStatus;
  actor?: string;
  log?: Logger;
}): Promise<Tenant> {
  const log = input.log || silent;
  const slug = input.slug.toLowerCase();
  if (!SLUG_PATTERN.test(slug)) throw new Error('Invalid slug');
  quoteIdent(input.dbName);
  const hosts = [...new Set(input.hosts.map(normalizeHost).filter(Boolean))];
  if (!hosts.length) throw new Error('At least one host is required');

  const applied = await migrateTenant(input.dbName, { log, markOnly: input.markApplied, appliedThrough: input.appliedThrough });
  log(`  ${applied.length} migrations recorded or applied`);

  const conn = await adminConnection();
  try {
    // sql-safe: quoteIdent() only accepts names matching DB_NAME_PATTERN
    await conn.query(`USE ${quoteIdent(input.dbName)}`);
    await conn.query('INSERT IGNORE INTO crm_company_profile (id) VALUES (1)');
    await conn.query(
      "UPDATE crm_company_profile SET display_name = IF(display_name = '', ?, display_name), legacy_dm_templates = ? WHERE id = 1",
      [input.name, input.legacyDm ? 1 : 0],
    );
  } finally {
    await conn.end();
  }

  const pool = controlPool();
  const [created] = await pool.query<mysql.ResultSetHeader>(
    'INSERT INTO tenants (slug, name, db_name, status) VALUES (?, ?, ?, ?)',
    [slug, input.name, input.dbName, input.status || 'active'],
  );
  for (const [i, host] of hosts.entries()) {
    await pool.query('INSERT INTO tenant_domains (host, tenant_id, is_primary) VALUES (?, ?, ?)', [host, created.insertId, i === 0 ? 1 : 0]);
  }
  await recordControlAudit(created.insertId, input.actor || 'system', 'tenant.adopted', { hosts, dbName: input.dbName });
  invalidateTenantCache();
  return (await getTenantBySlug(slug))!;
}
