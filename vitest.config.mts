import path from 'node:path';
import { defineConfig } from 'vitest/config';

// Two suites:
//   unit         pure logic, no database or server (npm test)
//   integration  HTTP tests against a running multi-tenant server and its
//                MySQL (npm run test:integration - see tests/README.md)
export default defineConfig({
  resolve: {
    alias: { '@': path.resolve(import.meta.dirname, 'src') },
  },
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          include: ['tests/unit/**/*.test.ts'],
          environment: 'node',
          env: {
            NODE_ENV: 'test',
            JWT_SECRET: 'unit-test-secret-not-used-anywhere-else-0123456789',
            TENANCY_MODE: 'single',
          },
        },
      },
      {
        extends: true,
        test: {
          name: 'integration',
          include: ['tests/integration/**/*.test.ts'],
          environment: 'node',
          // One server and one database: files run one after another.
          fileParallelism: false,
          testTimeout: 60_000,
          hookTimeout: 120_000,
          globalSetup: ['tests/integration/globalSetup.ts'],
        },
      },
    ],
  },
});
