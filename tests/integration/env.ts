// The integration test environment: its own control database, its own
// tenant databases (prefix ttest_) and its own server port, so it never
// touches development data. Passwords below are test-only values.
//
// Relative imports and erasable TypeScript only: also run directly by node
// (tests/integration/prepare.ts, run.ts).

import os from 'node:os';
import path from 'node:path';

export const TEST_PORT = Number(process.env.TEST_PORT) || 3100;
/** Server-level MySQL URL (no database) for a user that may CREATE / DROP DATABASE. */
export const MYSQL_URL = (process.env.TEST_MYSQL_URL || 'mysql://root@127.0.0.1:3306').replace(/\/+$/, '');
export const CONTROL_DB = 'saas_control_test';
export const TENANT_PREFIX = 'ttest_';
export const STORAGE_DIR = process.env.TEST_STORAGE_DIR || path.join(os.tmpdir(), 'crm-integration-files');
export const DIST_DIR = '.next-test';
export const JWT_SECRET = 'integration-test-secret-not-used-anywhere-else-0123456789';

export const SIGNUP_HOST = 'app.localhost';
export const TURNSTILE_TEST_TOKEN = 'XXXX.DUMMY.TOKEN.XXXX';
export const PLATFORM = { host: 'platform.localhost', username: 'testops', name: 'Test Ops', password: 'TestOps#Platform-1' };

export type TestTenant = { slug: string; host: string; db: string; name: string; adminName: string; admin: string; password: string };
const tenant = (slug: string, name: string, adminName: string): TestTenant => ({
  slug,
  host: `${slug}.localhost`,
  db: `${TENANT_PREFIX}${slug}`,
  name,
  adminName,
  admin: `${slug}admin`,
  password: `${slug[0].toUpperCase()}${slug.slice(1)}-Admin#Test-1`,
});
export const ALPHA = tenant('alpha', 'Alpha Immigration', 'Alpha Owner');
export const BETA = tenant('beta', 'Beta Visas', 'Beta Owner');
export const TENANTS = [ALPHA, BETA];

/** Environment of the server under test. Blanks every external integration. */
export function serverEnv(): Record<string, string> {
  return {
    NODE_ENV: process.env.NODE_ENV === 'production' ? 'production' : 'development',
    TENANCY_MODE: 'multi',
    NEXT_PUBLIC_TENANCY_MODE: 'multi',
    NEXT_DIST_DIR: DIST_DIR,
    NEXT_TELEMETRY_DISABLED: '1',
    DATABASE_URL: `${MYSQL_URL}/`,
    CONTROL_DATABASE_URL: `${MYSQL_URL}/${CONTROL_DB}`,
    TENANT_DB_PREFIX: TENANT_PREFIX,
    JWT_SECRET,
    RUN_SCHEDULED_JOBS: 'false',
    PRIVATE_STORAGE_DIR: STORAGE_DIR,
    FILE_STORAGE_DRIVER: 'local',
    DOCUMENT_STORAGE_PROVIDER: 'local',
    TENANT_CACHE_TTL_MS: '500',
    SIGNUP_ENABLED: 'true',
    SIGNUP_HOSTS: SIGNUP_HOST,
    TENANT_ROOT_DOMAIN: 'localhost',
    PLATFORM_ADMIN_HOSTS: PLATFORM.host,
    // Never reach real services from a test run (a local .env may hold real keys).
    // Redis only when TEST_REDIS_URL names a test instance (CI runs one).
    REDIS_URL: process.env.TEST_REDIS_URL || '',
    SENTRY_DSN: '',
    BLOB_READ_WRITE_TOKEN: '',
    PUSHER_APP_ID: '', PUSHER_KEY: '', PUSHER_SECRET: '', PUSHER_CLUSTER: '',
    NEXT_PUBLIC_PUSHER_KEY: '', NEXT_PUBLIC_PUSHER_CLUSTER: '',
    META_APP_ID: '', META_APP_SECRET: '', META_WEBHOOK_VERIFY_TOKEN: '', META_PAGE_ACCESS_TOKEN: '',
    META_PAGE_ID: '', META_AD_ACCOUNT_ID: '', META_LEADS_CRM_ENDPOINT: '', META_INTEGRATION_ENABLED: 'false',
    EMAIL_PROVIDER: '', RESEND_API_KEY: '',
    INTAKE_API_KEYS: '', TURNSTILE_SECRET_KEY: '',
    // Cloudflare's published Turnstile test keys: always pass (signup requires
    // Turnstile in production). Tests send TURNSTILE_TEST_TOKEN.
    SIGNUP_TURNSTILE_SECRET: '1x0000000000000000000000000000000AA',
    SIGNUP_TURNSTILE_SITE_KEY: '1x00000000000000000000AA',
  };
}

/** Environment for scripts/tenancy.ts against the test databases. */
export function cliEnv(): Record<string, string> {
  return {
    TENANCY_MODE: 'multi',
    DATABASE_URL: `${MYSQL_URL}/`,
    CONTROL_DATABASE_URL: `${MYSQL_URL}/${CONTROL_DB}`,
    TENANT_DB_PREFIX: TENANT_PREFIX,
    JWT_SECRET,
  };
}
