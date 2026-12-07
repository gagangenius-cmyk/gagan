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
//                  (plans sold by contract; Stripe-billed tenants change plan in the portal)

import dotenv from 'dotenv';
import { controlPool, getTenantBySlug, listTenants, recordControlAudit, type TenantStatus } from '../src/lib/tenancy/control.ts';
import { adoptExistingTenant, migrateControlPlane, migrateTenant, provisionTenant } from '../src/lib/tenancy/provision.ts';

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
    default:
      log('Commands: control:migrate | tenant:list | tenant:create | tenant:adopt | tenant:migrate | tenant:status | tenant:plan');
      process.exitCode = command ? 1 : 0;
  }
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => controlPool().end().catch(() => {}));
