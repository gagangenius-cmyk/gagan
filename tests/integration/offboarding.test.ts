// Workspace offboarding: cancel -> restorable for the retention period ->
// the nightly purge drops its database, files and hosts.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cliEnv, CONTROL_DB, STORAGE_DIR, TENANT_PREFIX } from './env.ts';
import { Client, closeDb, platformSignIn, sleep, sql, sqlValue } from './helpers.ts';

const C = CONTROL_DB;
const slug = `bye${Date.now().toString(36).slice(-5)}`;
const db = `${TENANT_PREFIX}${slug}`;
const host = `${slug}.localhost`;
const ROOT = path.resolve(import.meta.dirname, '..', '..');
const tenancy = (...args: string[]) => execFileSync(process.execPath, ['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', 'scripts/tenancy.ts', ...args], {
  cwd: ROOT, encoding: 'utf8', env: { ...process.env, ...cliEnv(), PRIVATE_STORAGE_DIR: STORAGE_DIR, TENANT_ADMIN_PASSWORD: 'Bye-Admin#Test-1' },
});
const databaseExists = async () => (await sql(`SHOW DATABASES LIKE '${db}'`)).length === 1;

let platform: Client, tenantId: number, folder: string;
const act = (body: Record<string, unknown>) => platform.post(`/api/platform/tenants/${tenantId}`, body);

beforeAll(async () => {
  tenancy('tenant:create', '--slug', slug, '--name', 'Bye Bye Visas', '--host', host, '--admin-name', 'Bye Admin', '--admin-username', 'byeadmin', '--admin-email', 'bye@example.org');
  tenantId = await sqlValue<number>(`SELECT id FROM ${C}.tenants WHERE slug = ?`, [slug]);
  folder = path.join(STORAGE_DIR, `tenant-${tenantId}`);
  fs.mkdirSync(path.join(folder, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(folder, 'docs', 'a.txt'), 'x');
  platform = await platformSignIn();
}, 120_000);
afterAll(closeDb);

describe('cancel and restore', () => {
  it('the workspace answers before cancelling', async () => {
    expect((await new Client(host).post('/api/auth/login', { username: 'byeadmin', password: 'x' })).status).toBe(401);
  });
  it('cancelling needs the typed address and a reason', async () => {
    expect((await act({ action: 'cancel', confirmSlug: 'wrong', reason: 'test' })).status).toBe(400);
    expect((await act({ action: 'cancel', confirmSlug: slug })).status).toBe(400);
  });
  it('cancels: closed at once, deletion scheduled in 30 days', async () => {
    const res = await act({ action: 'cancel', confirmSlug: slug, reason: 'customer left' });
    expect(res.status).toBe(200);
    expect(Math.round((Date.parse(`${res.json.purgeAfter}Z`) - Date.now()) / 864e5)).toBe(30);
    await sleep(700);
    expect((await new Client(host).post('/api/auth/login', { username: 'byeadmin', password: 'x' })).status).toBe(403);
    expect((await act({ action: 'suspend' })).status).toBe(400);
  });
  it('restores as suspended, then cancels again', async () => {
    expect((await act({ action: 'restore', reason: 'changed mind' })).status).toBe(200);
    expect(await sqlValue(`SELECT CONCAT(status, '|', IFNULL(purge_after, '-')) FROM ${C}.tenants WHERE id = ?`, [tenantId])).toBe('suspended|-');
    expect((await act({ action: 'cancel', confirmSlug: slug, reason: 'left for good' })).status).toBe(200);
  });
});

describe('purge', () => {
  it('nothing is deleted before the date', async () => {
    expect(tenancy('tenant:purge-due')).toContain('0 workspace(s) deleted');
    expect(await databaseExists()).toBe(true);
  });
  it('deletes the database, files and hosts once due, keeping an anonymised row and the audit trail', async () => {
    await sql(`UPDATE ${C}.tenants SET purge_after = UTC_TIMESTAMP() - INTERVAL 1 MINUTE WHERE id = ?`, [tenantId]);
    expect(tenancy('tenant:purge-due')).toContain('1 workspace(s) deleted');
    expect(await databaseExists()).toBe(false);
    expect(fs.existsSync(folder)).toBe(false);
    expect(Number(await sqlValue(`SELECT COUNT(*) FROM ${C}.tenant_domains WHERE tenant_id = ?`, [tenantId]))).toBe(0);
    const [row] = await sql<any>(`SELECT slug, name, db_name, purged_at FROM ${C}.tenants WHERE id = ?`, [tenantId]);
    expect(row).toMatchObject({ slug: `deleted-${tenantId}`, name: `Deleted workspace #${tenantId}`, db_name: `purged_${tenantId}` });
    expect(row.purged_at).not.toBeNull();
    const actions = await sqlValue<string>(`SELECT GROUP_CONCAT(action ORDER BY id) FROM ${C}.control_audit_log WHERE tenant_id = ? AND action LIKE 'tenant.%'`, [tenantId]);
    expect(actions).toContain('tenant.cancelled,tenant.restored,tenant.cancelled,tenant.purged');
  });
  it('a second run does nothing; a deleted workspace cannot be restored', async () => {
    expect(tenancy('tenant:purge-due')).toContain('0 workspace(s) deleted');
    expect((await act({ action: 'restore' })).status).toBe(400);
  });
  it('the console shows it as deleted and its old address no longer resolves', async () => {
    const list = await platform.get('/api/platform/tenants');
    expect(list.json.tenants.find((t: { id: number }) => t.id === tenantId)?.purged_at).toBeTruthy();
    await sleep(700);
    expect((await new Client(host).get('/api/auth/me')).status).toBe(404);
  });
});
