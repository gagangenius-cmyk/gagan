// Operator CLI for the multi-tenant control plane. Runs on Node 22+ type
// stripping:  npm run tenancy -- <command> [--flag value ...]
//
//   control:migrate
//   tenant:list
//   tenant:create  --slug acme --name "Acme Immigration" --host acme.example.com
//                  --admin-name "Jane Doe" --admin-username jane --admin-email jane@acme.test
//                  [--country "United Arab Emirates"] [--branch "Head Office"] [--plan pro]
//                  [--timezone Asia/Dubai] [--currency AED] [--legal-name "Acme Immigration LLC"]
//                  [--trial-days 14]   (--plan starter|pro|enterprise; no --plan = operator-managed, no limits)
//                  (admin password: TENANT_ADMIN_PASSWORD env var, never a flag,
//                   so it stays out of shell history)
//   tenant:adopt   --slug dm --name "DM Consultants" --db crm_gagan --host crm.example.com
//                  [--applied-through 20261210_saved_reports_table.sql | --mark-applied] [--legacy-dm]
//                  (--legacy-dm: the original DM database - keeps its own agreement templates)
//   tenant:migrate --slug acme | --all
//   tenant:status  --slug acme --status suspended
//   tenant:plan    --slug acme --plan enterprise|pro|starter|none
//                  (normally set by confirming a payment in the platform console)
//   tenant:cancel  --slug acme --reason "customer left"   (closed now, deleted after
//                  OFFBOARDING_RETENTION_DAYS, default 30; same as the console button)
//   tenant:restore --slug acme   (before deletion; comes back suspended)
//   tenant:purge-due             (deletes cancelled workspaces past their date - the
//                  nightly job does this; export first: deploy/backup/export-tenant.sh)
//   platform:admin-create --username ops --name "Ops Team" [--email ops@example.com]
//                  (password: PLATFORM_ADMIN_PASSWORD env var, never a flag; the
//                   authenticator is set up at the first sign-in on /platform)
//   platform:admin-reset-mfa --username ops   (lost phone: set up again at next sign-in)
//   platform:admin-disable   --username ops

import dotenv from 'dotenv';
import bcrypt from 'bcryptjs';
import { controlPool, getTenantBySlug, listTenants, recordControlAudit, type TenantStatus } from '../src/lib/tenancy/control.ts';
import { adoptExistingTenant, migrateControlPlane, migrateTenant, provisionTenant } from '../src/lib/tenancy/provision.ts';
import { cancelTenant, purgeDueTenants, restoreTenant } from '../src/lib/tenancy/offboarding.ts';

dotenv.config({ quiet: true });

const [command, ...rest] = process.argv.slice(2);
const flags: Record<string, string[]> = {};
for (let i = 0; i < rest.length; i++) {
  const key = rest[i].replace(/^--/, '');
  const value = rest[i + 1] && !rest[i + 1].startsWith('--') ? rest[++i] : 'true';
  (flags[key] ??= []).push(value);
}
const flag = (name: string) => flags[name]?.[0];
const required = (name: string) => {
  const value = flag(name);
  if (!value) throw new Error(`--${name} is required`);
  return value;
};
const log = (message: string) => console.log(message);
const actor = `cli:${process.env.USERNAME || process.env.USER || 'operator'}`;

async function main() {
  switch (command) {
    case 'control:migrate': {
      const done = await migrateControlPlane(log);
      log(done.length ? `Control plane: ${done.length} migration(s) applied.` : 'Control plane is up to date.');
      break;
    }
    case 'tenant:list': {
      const tenants = await listTenants();
      console.table(tenants);
      break;
    }
    case 'tenant:create': {
      const password = process.env.TENANT_ADMIN_PASSWORD;
      if (!password) throw new Error('Set TENANT_ADMIN_PASSWORD for the first admin account');
      await provisionTenant({
        slug: required('slug'),
        name: required('name'),
        hosts: flags.host || [],
        admin: { name: required('admin-name'), username: required('admin-username'), email: required('admin-email'), password },
        branch: { name: flag('branch'), country: flag('country') },
        company: { legalName: flag('legal-name'), timezone: flag('timezone'), currency: flag('currency') },
        plan: flag('plan') || null,
        trialDays: flag('trial-days') ? Number(flag('trial-days')) : undefined,
        actor,
        log,
      });
      break;
    }
    case 'tenant:adopt': {
      const tenant = await adoptExistingTenant({
        slug: required('slug'),
        name: required('name'),
        dbName: required('db'),
        hosts: flags.host || [],
        markApplied: flag('mark-applied') === 'true',
        appliedThrough: flag('applied-through'),
        legacyDm: flag('legacy-dm') === 'true',
        actor,
        log,
      });
      log(`Adopted ${tenant.dbName} as tenant #${tenant.id} (${tenant.slug}).`);
      break;
    }
    case 'tenant:migrate': {
      const tenants = flag('all') ? await listTenants() : [await getTenantBySlug(required('slug'))];
      for (const tenant of tenants) {
        if (!tenant) throw new Error('Unknown tenant');
        log(`${tenant.slug} (${tenant.dbName})`);
        const done = await migrateTenant(tenant.dbName, { log });
        log(`  ${done.length} migration(s) applied`);
      }
      break;
    }
    case 'tenant:status': {
      const tenant = await getTenantBySlug(required('slug'));
      if (!tenant) throw new Error('Unknown tenant');
      const status = required('status') as TenantStatus;
      await controlPool().query('UPDATE tenants SET status = ? WHERE id = ?', [status, tenant.id]);
      await recordControlAudit(tenant.id, actor, 'tenant.status', { from: tenant.status, to: status });
      log(`${tenant.slug}: ${tenant.status} -> ${status} (app caches refresh within a minute)`);
      break;
    }
    case 'tenant:plan': {
      const tenant = await getTenantBySlug(required('slug'));
      if (!tenant) throw new Error('Unknown tenant');
      const requested = required('plan');
      const plan = requested === 'none' ? null : requested;
      if (plan !== null && !['starter', 'pro', 'enterprise'].includes(plan)) throw new Error('--plan must be starter, pro, enterprise or none');
      await controlPool().query('UPDATE tenants SET plan = ? WHERE id = ?', [plan, tenant.id]);
      await recordControlAudit(tenant.id, actor, 'tenant.plan', { from: tenant.plan, to: plan });
      log(`${tenant.slug}: plan ${tenant.plan ?? 'none'} -> ${plan ?? 'none'} (app caches refresh within a minute)`);
      break;
    }
    case 'tenant:cancel': {
      const tenant = await getTenantBySlug(required('slug'));
      if (!tenant) throw new Error('Unknown tenant');
      const { purgeAfter } = await cancelTenant(tenant, actor, required('reason'));
      log(`${tenant.slug}: cancelled; its database and files are deleted after ${purgeAfter} UTC unless restored`);
      break;
    }
    case 'tenant:restore': {
      const tenant = await getTenantBySlug(required('slug'));
      if (!tenant) throw new Error('Unknown tenant');
      await restoreTenant(tenant.id, actor, flag('reason') ?? null);
      log(`${tenant.slug}: restored as suspended - reactivate it in the console once billing is settled`);
      break;
    }
    case 'tenant:purge-due': {
      const deleted = await purgeDueTenants(actor, log);
      log(`${deleted} workspace(s) deleted`);
      break;
    }
    case 'platform:admin-create': {
      const username = required('username');
      if (!/^[a-zA-Z0-9._-]{3,60}$/.test(username)) throw new Error('--username: 3-60 letters, digits, dots, dashes or underscores');
      const password = process.env.PLATFORM_ADMIN_PASSWORD || '';
      if (password.length < 14 || !/[a-z]/.test(password) || !/[A-Z]/.test(password) || !/\d/.test(password)) {
        throw new Error('Set PLATFORM_ADMIN_PASSWORD (14+ characters, upper and lower case and a number) in the environment');
      }
      await controlPool().query(
        'INSERT INTO platform_admins (username, name, email, password_hash) VALUES (?, ?, ?, ?)',
        [username, required('name'), flag('email') ?? null, await bcrypt.hash(password, 12)],
      );
      await recordControlAudit(null, actor, 'platform.admin_created', { username });
      log(`Platform admin ${username} created. Sign in on a PLATFORM_ADMIN_HOSTS host at /platform to set up the authenticator.`);
      break;
    }
    case 'platform:admin-reset-mfa':
    case 'platform:admin-disable': {
      const username = required('username');
      const disable = command === 'platform:admin-disable';
      const [result] = await controlPool().query<import('mysql2').ResultSetHeader>(
        disable
          ? 'UPDATE platform_admins SET status = 0 WHERE username = ?'
          : 'UPDATE platform_admins SET mfa_enabled = 0, mfa_secret_encrypted = NULL WHERE username = ?',
        [username],
      );
      if (!result.affectedRows) throw new Error('Unknown platform admin');
      await recordControlAudit(null, actor, disable ? 'platform.admin_disabled' : 'platform.admin_mfa_reset', { username });
      log(disable ? `${username} can no longer sign in.` : `${username} sets up a new authenticator at the next sign-in.`);
      break;
    }
    default:
      log('Commands: control:migrate | tenant:list | tenant:create | tenant:adopt | tenant:migrate | tenant:status | tenant:plan'
        + ' | platform:admin-create | platform:admin-reset-mfa | platform:admin-disable');
      process.exitCode = command ? 1 : 0;
  }
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => controlPool().end().catch(() => {}));
