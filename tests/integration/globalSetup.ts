import http from 'node:http';
import { TEST_PORT } from './env.ts';

// The integration suite needs the test server and databases: run it through
// `npm run test:integration`, which prepares them and starts the server.
export default async function setup() {
  const ok = await new Promise<boolean>((resolve) => {
    const req = http.get({ host: '127.0.0.1', port: TEST_PORT, path: '/api/health', timeout: 5000 }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
  });
  if (!ok) throw new Error(`No healthy test server on port ${TEST_PORT}. Run: npm run test:integration`);
}
