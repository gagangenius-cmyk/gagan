import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

type Received = { url?: string; auth?: string; body: any };
const received: Received[] = [];
let server: http.Server;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      received.push({ url: req.url, auth: String(req.headers['x-sentry-auth'] ?? ''), body: JSON.parse(body) });
      res.end('{}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  vi.stubEnv('SENTRY_DSN', `http://publickey123@127.0.0.1:${port}/42`);
  vi.stubEnv('APP_VERSION', 'test-1.2.3');
});
afterAll(() => {
  server.close();
  vi.unstubAllEnvs();
});

describe('scrub', () => {
  it.each([
    ["Duplicate entry 'jane.doe@acme.test' for key", "Duplicate entry '[email]' for key"],
    ['call +971 50 123 4567 now', 'call [number] now'],
    ['EID 784-1990-1234567-1', 'EID [number]'],
    ['row 42 of 100', 'row 42 of 100'],
  ])('%s', async (input, output) => {
    const { scrub } = await import('@/lib/errorTracking');
    expect(scrub(input)).toBe(output);
  });
});

describe('captureError', () => {
  it('sends a masked, tagged event to the DSN project', async () => {
    const { captureError } = await import('@/lib/errorTracking');
    captureError(new Error('Duplicate entry jane@acme.test phone 0501234567'), {
      route: 'POST /api/leads', tenant: 'acme', userId: 7, extra: { email: 'x@y.com', id: 5 },
    });
    await vi.waitFor(() => expect(received.length).toBe(1), { timeout: 3000 });
    const event = received[0];
    expect(event.url).toBe('/api/42/store/');
    expect(event.auth).toMatch(/sentry_key=publickey123/);
    const exception = event.body.exception.values[0];
    expect(exception.value).toBe('Duplicate entry [email] phone [number]');
    expect(exception.stacktrace.frames.length).toBeGreaterThan(0);
    expect(event.body.tags).toMatchObject({ route: 'POST /api/leads', tenant: 'acme' });
    expect(event.body.release).toBe('test-1.2.3');
    expect(event.body.environment).toBeTruthy();
    expect(event.body.extra).toMatchObject({ email: '[email]', id: 5 });
  });
});
