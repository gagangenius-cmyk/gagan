// Builds the integration test environment from scratch:
//   drops saas_control_test and every ttest_* database (and nothing else),
//   creates the control plane, two workspaces (alpha, beta) and a platform
//   admin, and empties the test file store.
//
//   npm run test:prepare      (TEST_MYSQL_URL: a server-level URL of a user that
//                              may create databases; default root@127.0.0.1)

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mysql from 'mysql2/promise';
import { cliEnv, CONTROL_DB, MYSQL_URL, PLATFORM, STORAGE_DIR, TENANT_PREFIX, TENANTS } from './env.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function tenancy(args: string[], extraEnv: Record<string, string> = {}) {
  execFileSync(process.execPath, ['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', 'scripts/tenancy.ts', ...args], {
    cwd: ROOT,
    env: { ...process.env, ...cliEnv(), ...extraEnv },
    stdio: ['ignore', 'inherit', 'inherit'],
  });
}

export async function prepare(): Promise<void> {
  const started = Date.now();
  const conn = await mysql.createConnection({ uri: `${MYSQL_URL}/` });
  try {
    const [rows] = await conn.query<mysql.RowDataPacket[]>('SHOW DATABASES');
    for (const { Database: name } of rows as Array<{ Database: string }>) {
      // Only the test environment's own databases.
      if (name === CONTROL_DB || (name.startsWith(TENANT_PREFIX) && /^[a-z0-9_]+$/.test(name))) {
        await conn.query(`DROP DATABASE \`${name}\``);
      }
    }
    await conn.query(`CREATE DATABASE \`${CONTROL_DB}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  } finally {
    await conn.end();
  }
  fs.rmSync(STORAGE_DIR, { recursive: true, force: true });
  fs.mkdirSync(STORAGE_DIR, { recursive: true });

  tenancy(['control:migrate']);
  for (const tenant of TENANTS) {
    tenancy(
      ['tenant:create', '--slug', tenant.slug, '--name', tenant.name, '--host', tenant.host,
        '--admin-name', tenant.adminName, '--admin-username', tenant.admin, '--admin-email', `${tenant.admin}@example.org`],
      { TENANT_ADMIN_PASSWORD: tenant.password },
    );
  }
  tenancy(['platform:admin-create', '--username', PLATFORM.username, '--name', PLATFORM.name], { PLATFORM_ADMIN_PASSWORD: PLATFORM.password });
  console.log(`test environment ready in ${Math.round((Date.now() - started) / 1000)} s`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  prepare().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
