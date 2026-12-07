// Tenant isolation: tokens, data, caches, files and realtime channels of one
// workspace are never usable or visible from another.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ALPHA, BETA, CONTROL_DB } from './env.ts';
import { Client, closeDb, signIn, sqlValue, uniqueTag } from './helpers.ts';

let alpha: Client, beta: Client;
beforeAll(async () => {
  alpha = await signIn(ALPHA);
  beta = await signIn(BETA);
});
afterAll(closeDb);

describe('routing', () => {
  it('health answers on a bare host', async () => {
    expect((await new Client('127.0.0.1').get('/api/health')).status).toBe(200);
  });
  it('an unknown host gets 404', async () => {
    expect((await new Client('nobody.localhost').get('/api/leads')).status).toBe(404);
  });
});

describe('sessions stay in their workspace', () => {
  it('own profile works', async () => {
    const res = await alpha.get('/api/profile');
    expect(res.status).toBe(200);
    expect(res.json.profile?.name).toBe(ALPHA.adminName);
  });
  it("alpha's cookie is refused on beta", async () => {
    const res = await new Client(BETA.host).get('/api/profile', { headers: { Cookie: `auth-token=${alpha.jar.get('auth-token')}` } });
    expect(res.status).toBe(401);
  });
  it("alpha's token as Bearer is refused on beta", async () => {
    const headers = { Authorization: `Bearer ${alpha.jar.get('auth-token')}` };
    expect((await new Client(BETA.host).get('/api/profile', { headers })).status).toBe(401);
    expect((await new Client(BETA.host).get('/api/leads?limit=5', { headers })).status).toBe(401);
  });
  // The workspace is the forwarded host (nginx always overwrites it with the
  // real one); the token must name that same workspace.
  it("forwarding to beta with alpha's cookie is refused", async () => {
    const res = await new Client(ALPHA.host).get('/api/profile', {
      headers: { Cookie: `auth-token=${alpha.jar.get('auth-token')}`, 'X-Forwarded-Host': BETA.host },
    });
    expect(res.status).toBe(401);
  });
  it("alpha's refresh token is refused on beta, works on alpha", async () => {
    const refresh = alpha.jar.get('refresh-token');
    const res = await new Client(BETA.host).post('/api/auth/refresh', undefined, { headers: { Cookie: `refresh-token=${refresh}` }, cookies: false });
    expect(res.status).toBe(401);
    expect((await alpha.post('/api/auth/refresh')).status).toBe(200);
  });
});

describe('data', () => {
  it("beta's lead is invisible to alpha", async () => {
    const marker = `Isolation${uniqueTag().replace(/\d/g, (d) => String.fromCharCode(97 + Number(d)))}`;
    const res = await beta.post('/api/leads', {
      fname: marker, lname: 'Tenant', email: `${marker.toLowerCase()}@beta.test`, phone: `+97150${String(Date.now()).slice(-7)}`,
      nationality: 'India', branch: 1, enquiry: 'Isolation test',
    });
    expect([200, 201]).toContain(res.status);
    expect((await beta.get(`/api/leads?search=${marker}`)).text).toContain(marker);
    const inAlpha = await alpha.get(`/api/leads?search=${marker}`);
    expect(inAlpha.status).toBe(200);
    expect(inAlpha.text).not.toContain(marker);
  });
  it('dashboard caches are per workspace', async () => {
    // Each workspace's total must match its own database. Other suites add
    // leads too, so make sure the two counts differ before comparing.
    const count = (db: string) => sqlValue<number>(`SELECT COUNT(*) FROM \`${db}\`.crm_forum_leads`).then(Number);
    if ((await count(ALPHA.db)) === (await count(BETA.db))) {
      const extra = `Dashboard${uniqueTag().replace(/\d/g, (d) => String.fromCharCode(97 + Number(d)))}`;
      const created = await beta.post('/api/leads', {
        fname: extra, lname: 'Tenant', email: `${extra.toLowerCase()}@beta.test`, phone: `+97151${String(Date.now()).slice(-7)}`,
        nationality: 'India', branch: 1, enquiry: 'Isolation test',
      });
      expect([200, 201]).toContain(created.status);
    }
    const [a, b] = await Promise.all([alpha.get('/api/admin/dashboard'), beta.get('/api/admin/dashboard')]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    const total = (r: { text: string }) => Number(r.text.match(/"totalLeads":(\d+)/)?.[1]);
    expect(total(a)).toBe(await count(ALPHA.db));
    expect(total(b)).toBe(await count(BETA.db));
    expect(total(a)).not.toBe(total(b));
  });
  it('realtime channel prefixes differ', async () => {
    const ids = {
      alpha: await sqlValue<number>(`SELECT id FROM ${CONTROL_DB}.tenants WHERE slug = ?`, [ALPHA.slug]),
      beta: await sqlValue<number>(`SELECT id FROM ${CONTROL_DB}.tenants WHERE slug = ?`, [BETA.slug]),
    };
    expect((await new Client(ALPHA.host).get('/api/pusher/config')).json.channelPrefix).toBe(`t${ids.alpha}-`);
    expect((await new Client(BETA.host).get('/api/pusher/config')).json.channelPrefix).toBe(`t${ids.beta}-`);
  });
});

describe('under concurrency', () => {
  it('60 interleaved requests each see their own workspace', async () => {
    const results = await Promise.all(Array.from({ length: 60 }, (_, i) => {
      const [client, name] = i % 2 ? [beta, BETA.adminName] : [alpha, ALPHA.adminName];
      return client.get('/api/profile').then((r) => r.status === 200 && r.json?.profile?.name === name);
    }));
    expect(results.filter((ok) => !ok)).toHaveLength(0);
  });
});

describe('files', () => {
  it("beta cannot read alpha's upload by its key", async () => {
    const boundary = `----it${Date.now()}`;
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex');
    const rawBody = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="dot.png"\r\nContent-Type: image/png\r\n\r\n`),
      png,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const upload = await alpha.request('POST', '/api/upload', { rawBody, headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}` } });
    const url: string | undefined = upload.json?.url ?? upload.json?.data?.url ?? upload.json?.fileUrl;
    expect(upload.status).toBe(200);
    expect(typeof url).toBe('string');
    const path = url!.replace(/^https?:\/\/[^/]+/, '');
    const own = await alpha.get(path);
    expect(own.status).toBe(200);
    expect(own.body.subarray(0, 4).toString('hex')).toBe('89504e47');
    expect((await beta.get(path)).status).toBe(404);
  });
});
