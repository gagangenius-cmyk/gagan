// Runs the integration tests end to end:
//   1. rebuilds the test environment (prepare.ts)       skip with --no-prepare
//   2. starts the app on TEST_PORT (3100) against it    --server=dev (default)
//                                                       --build (production build into
//                                                         .next-test, then next start; CI)
//                                                       --server=start (after a build
//                                                         with NEXT_DIST_DIR=.next-test)
//                                                       --server=none (already running)
//   3. runs vitest --project integration (or, with --e2e, the Playwright
//      browser tests in tests/e2e), then stops the server.
// Extra arguments after -- go to vitest / Playwright, e.g.
//   npm run test:integration -- -- privacy
//
// Your own dev server (port 3000, .next) keeps running: the test server uses
// .next-test and its own databases.

import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DIST_DIR, serverEnv, TEST_PORT } from './env.ts';
import { prepare } from './prepare.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const args = process.argv.slice(2);
const split = args.indexOf('--');
const own = split === -1 ? args : args.slice(0, split);
const vitestArgs = split === -1 ? [] : args.slice(split + 1);
const build = own.includes('--build');
const mode = (build ? 'start' : own.find((a) => a.startsWith('--server='))?.split('=')[1] ?? 'dev') as 'dev' | 'start' | 'none';
const shouldPrepare = !own.includes('--no-prepare');
const e2e = own.includes('--e2e');
const LOG = path.join(ROOT, DIST_DIR, 'server.log');

function healthy(): Promise<boolean> {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port: TEST_PORT, path: '/api/health', timeout: 5000 }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
  });
}

async function waitForServer(server: ChildProcess | null, seconds: number) {
  for (let i = 0; i < seconds; i++) {
    if (await healthy()) return;
    if (server && server.exitCode !== null) throw new Error(`the test server exited (${server.exitCode}); see ${LOG}`);
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error(`the test server did not become healthy on port ${TEST_PORT} within ${seconds} s; see ${LOG}`);
}

function stop(server: ChildProcess | null) {
  if (!server?.pid || server.exitCode !== null) return;
  if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(server.pid), '/T', '/F'], { stdio: 'ignore' });
  else try { process.kill(-server.pid, 'SIGTERM'); } catch { /* already gone */ }
}

async function main(): Promise<number> {
  if (shouldPrepare) {
    await prepare();
    // Next's data cache outlives the server and is keyed by tenant id; the
    // fresh databases reuse ids 1 and 2, so old entries would be served.
    fs.rmSync(path.join(ROOT, DIST_DIR, 'cache', 'fetch-cache'), { recursive: true, force: true });
  }
  if (build) {
    console.log(`building the multi-tenant app into ${DIST_DIR} ...`);
    const result = spawnSync(process.execPath, [path.join(ROOT, 'node_modules', 'next', 'dist', 'bin', 'next'), 'build'], {
      cwd: ROOT, env: { ...process.env, ...serverEnv(), NODE_ENV: 'production' } as NodeJS.ProcessEnv, stdio: 'inherit',
    });
    if (result.status !== 0) throw new Error('build failed');
  }
  let server: ChildProcess | null = null;
  if (mode !== 'none') {
    if (await healthy()) throw new Error(`port ${TEST_PORT} is already in use - stop that server or pass --server=none`);
    fs.mkdirSync(path.dirname(LOG), { recursive: true });
    const log = fs.openSync(LOG, 'w');
    const nextBin = path.join(ROOT, 'node_modules', 'next', 'dist', 'bin', 'next');
    const env = { ...process.env, ...serverEnv(), ...(mode === 'start' ? { NODE_ENV: 'production' } : {}) } as NodeJS.ProcessEnv;
    server = spawn(process.execPath, [nextBin, mode, '-p', String(TEST_PORT)], {
      cwd: ROOT, env, stdio: ['ignore', log, log], detached: process.platform !== 'win32',
    });
    console.log(`test server (next ${mode}) starting on port ${TEST_PORT}, log: ${LOG}`);
  }
  try {
    await waitForServer(server, mode === 'dev' ? 240 : 90);
    const runner = e2e
      ? [path.join(ROOT, 'node_modules', '@playwright', 'test', 'cli.js'), 'test', ...vitestArgs]
      : [path.join(ROOT, 'node_modules', 'vitest', 'vitest.mjs'), 'run', '--project', 'integration', ...vitestArgs];
    const result = spawnSync(process.execPath, runner, {
      cwd: ROOT, env: { ...process.env, TEST_SERVER_MODE: mode }, stdio: 'inherit',
    });
    return result.status ?? 1;
  } finally {
    stop(server);
  }
}

main().then((code) => process.exit(code), (error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
