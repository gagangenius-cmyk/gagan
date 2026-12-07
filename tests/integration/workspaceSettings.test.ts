// Company profile, branch legal entities and integration settings are per
// workspace; intake keys, CORS origins and Meta tokens never cross over.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ALPHA, BETA } from './env.ts';
import { Client, closeDb, signIn, uniqueTag } from './helpers.ts';

let alpha: Client, beta: Client;
const KEY = 'alpha-intake-key-0123456789';
const VERIFY = 'alpha-verify-token-xyz';
beforeAll(async () => {
  alpha = await signIn(ALPHA);
  beta = await signIn(BETA);
});
afterAll(async () => {
  await alpha.put('/api/admin/settings/integrations', { settings: { 'intake.api_keys': '', 'meta.webhook_verify_token': '', 'intake.web_to_leads_origin': '' } });
  await closeDb();
});

describe('company profile', () => {
  let branchId: number;
  it('a new workspace has generic templates and no DM entities', async () => {
    const res = await alpha.get('/api/company-profile');
    expect(res.status).toBe(200);
    expect(res.json.legacyTemplates).toBe(false);
    branchId = res.json.branches[0].branchId;
    expect(res.json.branches[0].profile.templateKey).toBe('generic');
    expect(res.text).not.toMatch(/Inzeit|Didactic|Disha|766222/);
  });
  it('saves the company profile; branches fall back to its legal name', async () => {
    const res = await alpha.put('/api/admin/company-profile', {
      company: { displayName: 'Alpha Immigration', legalName: 'Alpha Immigration Consultants LLC', timezone: 'Asia/Kolkata', defaultCurrency: 'inr', address: '1 Alpha Road, Pune' },
    });
    expect(res.status).toBe(200);
    expect(res.json.company).toMatchObject({ legalName: 'Alpha Immigration Consultants LLC', defaultCurrency: 'INR' });
    expect(res.json.branches[0].profile.legalNameEn).toBe('Alpha Immigration Consultants LLC');
  });
  it('rejects an invalid timezone', async () => {
    expect((await alpha.put('/api/admin/company-profile', { company: { timezone: 'Mars/Olympus' } })).status).toBe(422);
  });
  it('saves and resets a branch legal entity', async () => {
    let res = await alpha.put(`/api/admin/company-profile/branches/${branchId}`, {
      profile: { legalNameEn: 'Alpha Gulf FZ-LLC', regulatoryLineEn: 'Licence 12345', currencyCode: 'aed', governingLawEn: 'Laws of Dubai.' },
    });
    const stored = res.json.branches.find((b: { branchId: number }) => b.branchId === branchId);
    expect(res.status).toBe(200);
    expect(stored).toMatchObject({ stored: true, profile: { legalNameEn: 'Alpha Gulf FZ-LLC', currencyCode: 'AED' } });
    res = await alpha.delete(`/api/admin/company-profile/branches/${branchId}`);
    expect(res.json.branches.find((b: { branchId: number }) => b.branchId === branchId).stored).toBe(false);
  });
  it("beta neither sees nor can edit alpha's profile", async () => {
    const res = await beta.get('/api/company-profile');
    expect(res.status).toBe(200);
    expect(res.text).not.toContain('Alpha');
    const hijack = await new Client(BETA.host).put('/api/admin/company-profile', { company: { displayName: 'Hijack' } }, {
      headers: { Cookie: `auth-token=${alpha.jar.get('auth-token')}` },
    });
    expect(hijack.status).toBe(401);
  });
});

const INTAKE_IP = `203.0.113.${(Date.now() % 250) + 1}`;

describe('intake and Meta settings', () => {
  const lead = (n: string) => ({ lastName: `Intake Person ${n}`, email: `intake-${n}-${uniqueTag()}@example.com`, phone: `+97155${String(Date.now()).slice(-7)}` });
  const intake = (client: Client, n: string, key?: string) =>
    // Own client IP (TEST-NET-3) so the intake rate limit starts fresh each run.
    new Client(client.host).post('/api/web-to-leads', lead(n), { headers: { 'X-Real-IP': INTAKE_IP, ...(key ? { 'x-api-key': key } : {}) } });

  it('intake is closed until a key is configured', async () => {
    expect((await intake(alpha, 'a')).status).toBe(503);
  });
  it('saves settings without echoing the secret', async () => {
    const res = await alpha.put('/api/admin/settings/integrations', {
      settings: { 'intake.api_keys': KEY, 'intake.web_to_leads_origin': 'https://alpha.example', 'meta.webhook_verify_token': VERIFY },
    });
    expect(res.status).toBe(200);
    expect(res.text).not.toContain(KEY);
    expect(res.json.settings.find((s: { key: string }) => s.key === 'intake.api_keys')).toMatchObject({ source: 'workspace' });
  });
  it('rejects a short key', async () => {
    expect((await alpha.put('/api/admin/settings/integrations', { settings: { 'intake.api_keys': 'short' } })).status).toBe(422);
  });
  it('the key works only on its own workspace', async () => {
    expect((await intake(alpha, 'b', KEY)).status).toBe(201);
    expect((await intake(alpha, 'c', 'wrong-key-0123456789abcdef')).status).toBe(401);
    expect((await intake(beta, 'd', KEY)).status).toBe(503);
  });
  it('CORS origin is per workspace', async () => {
    const preflight = (host: string) => new Client(host).request('OPTIONS', '/api/web-to-leads', { headers: { Origin: 'https://alpha.example' } });
    expect((await preflight(ALPHA.host)).headers['access-control-allow-origin']).toBe('https://alpha.example');
    expect((await preflight(BETA.host)).headers['access-control-allow-origin']).toBe('*');
  });
  it('Meta webhook verification uses the workspace token', async () => {
    const verify = (host: string, token: string) =>
      new Client(host).get(`/api/webhooks/meta?hub.mode=subscribe&hub.verify_token=${token}&hub.challenge=4242`);
    const ok = await verify(ALPHA.host, VERIFY);
    expect(ok.status).toBe(200);
    expect(String(ok.json)).toBe('4242');
    expect((await verify(ALPHA.host, 'nope')).status).toBe(403);
    expect((await verify(BETA.host, VERIFY)).status).toBe(500);
  });
  it('a Meta test delivery lands in its own workspace only', async () => {
    const res = await alpha.post('/api/admin/meta-leads/test-crm');
    expect(res.status).toBe(200);
    // The lead source Meta sends ("Facebook Lead Ads") must resolve in a new workspace.
    expect(res.json).toMatchObject({ success: true, status: 201, endpoint: 'internal:web-to-leads' });
    expect((await alpha.get('/api/leads?search=Meta%20Integration')).text).toContain('Meta Integration');
    expect((await beta.get('/api/leads?search=Meta%20Integration')).text).not.toContain('Meta Integration');
  });
  it('the Meta settings screen reports per-workspace status', async () => {
    const res = await alpha.get('/api/admin/meta-leads/settings');
    expect(res.status).toBe(200);
    expect(res.json.envStatus).toMatchObject({ webhookVerifyToken: '✓ set', appSecret: '✗ missing' });
  });
});
