// Control plane: the registry of tenants and the hosts that reach them.
// Lives in its own database (CONTROL_DATABASE_URL, e.g. saas_control), never
// in a tenant database. Schema: db/control/*.sql (npm run tenancy -- control:migrate).
//
// Relative imports only: shared by the app and scripts/tenancy.ts.

import mysql from 'mysql2/promise';
import { normalizeHost } from './host.ts';

export type TenantStatus = 'provisioning' | 'trialing' | 'active' | 'past_due' | 'suspended' | 'cancelled';

export type Tenant = {
  id: number;
  slug: string;
  name: string;
  dbName: string;
  status: TenantStatus;
  plan: string | null;
  /** Billing state (see src/lib/billing/gate.ts); null for unbilled tenants. */
  trialEndsAt: string | null;
  /** End of the paid period (NULL = not billed: operator-managed). */
  paidUntil: string | null;
  billingInterval: 'month' | 'year' | null;
  /** Users bought on top of the plan's included seats. */
  extraSeats: number;
};

/** Tenants whose users may sign in and use the app. */
export const SERVABLE_STATUSES: ReadonlySet<TenantStatus> = new Set(['trialing', 'active', 'past_due']);

/** Database names are interpolated into USE/CREATE statements: keep them boring. */
export const DB_NAME_PATTERN = /^[a-z][a-z0-9_]{2,63}$/;
export const SLUG_PATTERN = /^[a-z][a-z0-9-]{1,40}[a-z0-9]$/;

declare global {
  var __dmControlPool: mysql.Pool | undefined;
  var __dmTenantHostCache: Map<string, { tenant: Tenant | null; expires: number }> | undefined;
}

export function controlPool(): mysql.Pool {
  if (globalThis.__dmControlPool) return globalThis.__dmControlPool;
  const uri = process.env.CONTROL_DATABASE_URL;
  if (!uri) throw new Error('CONTROL_DATABASE_URL must be set when TENANCY_MODE=multi');
  globalThis.__dmControlPool = mysql.createPool({
    uri,
    connectionLimit: Number(process.env.CONTROL_DB_POOL_MAX) || 5,
    dateStrings: true,
    // DATETIMEs here (trial ends, paid until) are written and read as UTC.
    timezone: 'Z',
    enableKeepAlive: true,
  });
  return globalThis.__dmControlPool;
}

type TenantRow = {
  id: number;
  slug: string;
  name: string;
  db_name: string;
  status: TenantStatus;
  plan: string | null;
  trial_ends_at: string | null;
  paid_until: string | null;
  billing_interval: 'month' | 'year' | null;
  extra_seats: number;
};

const toTenant = (row: TenantRow): Tenant => {
  if (!DB_NAME_PATTERN.test(row.db_name)) {
    throw new Error(`Tenant ${row.slug} has an invalid database name`);
  }
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    dbName: row.db_name,
    status: row.status,
    plan: row.plan,
    trialEndsAt: row.trial_ends_at,
    paidUntil: row.paid_until,
    billingInterval: row.billing_interval,
    extraSeats: Number(row.extra_seats) || 0,
  };
};

const TENANT_COLUMNS = 't.id, t.slug, t.name, t.db_name, t.status, t.plan, t.trial_ends_at, t.paid_until, t.billing_interval, t.extra_seats';

const hostCache = (globalThis.__dmTenantHostCache ??= new Map());
// TENANT_CACHE_TTL_MS: how long a host's tenant (status, plan, billing state)
// is cached per process - also how long another replica takes to notice a
// suspension or a payment.
const POSITIVE_TTL_MS = Number(process.env.TENANT_CACHE_TTL_MS) || 60_000;
const NEGATIVE_TTL_MS = Math.min(15_000, POSITIVE_TTL_MS);

/**
 * The tenant a host belongs to, or null. Cached per process (60 s; unknown
 * hosts 15 s) so the lookup costs nothing on the hot path. Status changes
 * (suspension) therefore take up to a minute unless invalidateTenantCache()
 * is called in the process that made them.
 */
export async function resolveTenantByHost(rawHost: string): Promise<Tenant | null> {
  const host = normalizeHost(rawHost);
  if (!host) return null;
  const cached = hostCache.get(host);
  if (cached && cached.expires > Date.now()) return cached.tenant;

  const [rows] = await controlPool().query<(TenantRow & mysql.RowDataPacket)[]>(
    `SELECT ${TENANT_COLUMNS} FROM tenant_domains d JOIN tenants t ON t.id = d.tenant_id WHERE d.host = ? LIMIT 1`,
    [host],
  );
  const tenant = rows[0] ? toTenant(rows[0]) : null;
  hostCache.set(host, { tenant, expires: Date.now() + (tenant ? POSITIVE_TTL_MS : NEGATIVE_TTL_MS) });
  return tenant;
}

export function invalidateTenantCache(): void {
  hostCache.clear();
}

export async function getTenantById(id: number): Promise<Tenant | null> {
  const [rows] = await controlPool().query<(TenantRow & mysql.RowDataPacket)[]>(
    `SELECT ${TENANT_COLUMNS} FROM tenants t WHERE t.id = ? LIMIT 1`,
    [id],
  );
  return rows[0] ? toTenant(rows[0]) : null;
}

export async function getTenantBySlug(slug: string): Promise<Tenant | null> {
  const [rows] = await controlPool().query<(TenantRow & mysql.RowDataPacket)[]>(
    `SELECT ${TENANT_COLUMNS} FROM tenants t WHERE t.slug = ? LIMIT 1`,
    [slug],
  );
  return rows[0] ? toTenant(rows[0]) : null;
}

export async function listTenants(statuses?: TenantStatus[]): Promise<Tenant[]> {
  const where = statuses?.length ? 'WHERE t.status IN (?)' : '';
  const [rows] = await controlPool().query<(TenantRow & mysql.RowDataPacket)[]>(
    `SELECT ${TENANT_COLUMNS} FROM tenants t ${where} ORDER BY t.id`,
    statuses?.length ? [statuses] : [],
  );
  return rows.map(toTenant);
}

/** Tenants whose scheduled jobs should run. */
export const listServableTenants = () => listTenants([...SERVABLE_STATUSES]);

export async function recordControlAudit(tenantId: number | null, actor: string, action: string, detail?: unknown): Promise<void> {
  await controlPool().query(
    'INSERT INTO control_audit_log (tenant_id, actor, action, detail) VALUES (?, ?, ?, ?)',
    [tenantId, actor.slice(0, 120), action.slice(0, 80), detail === undefined ? null : JSON.stringify(detail)],
  );
}
