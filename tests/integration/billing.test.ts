// Manual billing end to end: signup -> payment reported -> operator confirms
// -> workspace created; renewals, upgrades, rejection, the read-only lock
// after the paid period, suspension, and the platform console's own auth.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ALPHA, CONTROL_DB, PLATFORM, SIGNUP_HOST, TURNSTILE_TEST_TOKEN } from './env.ts';
import { Client, closeDb, platformSignIn, signIn, sleep, sql, sqlValue, uniqueTag } from './helpers.ts';

const C = CONTROL_DB;
const signup = new Client(SIGNUP_HOST);
const stamp = uniqueTag().slice(-6);
const slug = `pay${stamp}`, slug2 = `rej${stamp}`;
const PW = 'Manual-Billing-2026';
const form = (s: string, extra: Record<string, unknown> = {}) => ({
  companyName: `Paid Co ${s}`, slug: s, adminName: 'Pat Payer', adminEmail: `pat@${s}.test`, adminUsername: 'pat', password: PW,
  country: 'United Arab Emirates', plan: 'starter', interval: 'month', seats: 5, turnstileToken: TURNSTILE_TEST_TOKEN, ...extra,
});
const status = (token: string) => signup.get('/api/signup/status', { headers: { 'X-Signup-Token': token } });
const report = (token: string, payerReference: string, note?: string) =>
  signup.post('/api/signup/status', { payerReference, note }, { headers: { 'X-Signup-Token': token } });

let platform: Client;
afterAll(closeDb);

describe('platform console access', () => {
  it('the platform API does not exist on workspace or signup hosts', async () => {
    expect((await new Client(ALPHA.host).post('/api/platform/auth/login', { username: PLATFORM.username, password: PLATFORM.password })).status).toBe(404);
    expect((await signup.get('/api/platform/me')).status).toBe(404);
  });
  it('needs a session; wrong password refused', async () => {
    expect((await new Client(PLATFORM.host).get('/api/platform/me')).status).toBe(401);
    expect((await new Client(PLATFORM.host).post('/api/platform/auth/login', { username: PLATFORM.username, password: 'wrong-password' })).status).toBe(401);
  });
  it('password alone is not a session; a wrong code is refused', async () => {
    const pending = new Client(PLATFORM.host);
    await sql(`UPDATE ${C}.platform_admins SET mfa_enabled = 0, mfa_secret_encrypted = NULL WHERE username = ?`, [PLATFORM.username]);
    const res = await pending.post('/api/platform/auth/login', { username: PLATFORM.username, password: PLATFORM.password });
    expect(res.json.mfa).toBe('enrol');
    expect((await pending.get('/api/platform/me')).status).toBe(401);
    expect((await pending.post('/api/platform/auth/mfa', { code: '000000' })).status).toBe(401);
  });
  it('signs in with the authenticator code', async () => {
    platform = await platformSignIn();
    const me = await platform.get('/api/platform/me');
    expect(me.json.username).toBe(PLATFORM.username);
  });
  it('the session is useless on a workspace host; a forged cookie is refused', async () => {
    const onWorkspace = await new Client(ALPHA.host).get('/api/platform/me', { headers: { Cookie: `platform-session=${platform.jar.get('platform-session')}` } });
    expect(onWorkspace.status).toBe(404);
    const forged = await new Client(PLATFORM.host).get('/api/platform/payments', { headers: { Cookie: 'platform-session=eyJhbGciOiJIUzI1NiJ9.e30.x' } });
    expect(forged.status).toBe(401);
  });
});

describe('prices and payment instructions', () => {
  beforeAll(async () => {
    if (!platform) platform = await platformSignIn();
  });
  it('signup is closed until payment instructions exist', async () => {
    if (Number(await sqlValue(`SELECT COUNT(*) FROM ${C}.platform_settings`)) > 0) return; // set by an earlier run
    expect((await signup.get('/api/signup')).json.open).toBe(false);
  });
  it('the operator saves prices; validation and auth apply', async () => {
    const res = await platform.put('/api/platform/settings', {
      currency: 'aed', paymentInstructions: 'Bank: Test Bank\nIBAN: AE00 0000 0000 0000\nQuote your reference.',
      prices: { starter: { month: 100, year: 1000 }, pro: { month: 300, year: '' }, enterprise: { month: '', year: '' } },
      seatPrice: { month: 20, year: 200 },
    });
    expect(res.status).toBe(200);
    expect(res.json.settings.currency).toBe('AED');
    expect(res.json.settings.prices.pro.year).toBeNull();
    expect((await platform.put('/api/platform/settings', { currency: 'dollars' })).status).toBe(400);
    expect((await new Client(PLATFORM.host).put('/api/platform/settings', { currency: 'USD' })).status).toBe(401);
  });
});

describe('signup to a working workspace', () => {
  let token: string, paymentId: number, tenantId: number, paidUntil1: string;
  const workspace = new Client(`${slug}.localhost`);

  it('signup opens with plans and prices; invalid choices refused', async () => {
    await sleep(31_000); // the settings cache (30 s) picks up the new prices
    const res = await signup.get('/api/signup');
    expect(res.json).toMatchObject({ open: true, currency: 'AED' });
    expect(res.json.plans).toHaveLength(3);
    const notOffered = await signup.post('/api/signup', form(slug, { plan: 'pro', interval: 'year' }));
    expect(notOffered.status).toBe(400);
    expect(notOffered.json.error).toMatch(/not available/);
    const tooMany = await signup.post('/api/signup', form(slug, { seats: 11 }));
    expect(tooMany.status).toBe(400);
    expect(tooMany.json.error).toMatch(/up to 10/);
  }, 60_000);

  it('saves the request without creating a workspace; the address is held', async () => {
    const res = await signup.post('/api/signup', form(slug));
    expect(res.status).toBe(201);
    token = res.json.token;
    expect(await sqlValue(`SELECT COUNT(*) FROM ${C}.tenants WHERE slug = ?`, [slug])).toBe(0);
    expect(await sqlValue(`SELECT password_hash FROM ${C}.signup_requests WHERE slug = ?`, [slug])).toMatch(/^\$2[aby]\$12\$/);
    expect((await signup.get(`/api/signup?slug=${slug}`)).json.available).toBe(false);
    expect((await signup.post('/api/signup', form(slug2, { slug }))).status).toBe(409);
  });

  it('shows the amount (100 + 2 x 20), reference and instructions', async () => {
    const res = await status(token);
    expect(res.json.status).toBe('awaiting_payment');
    expect(Number(res.json.payment.amount)).toBe(140);
    expect(res.json.payment.reference_code).toMatch(/^PAY-[A-Z2-9]{7}$/);
    expect(res.json.paymentInstructions).toMatch(/IBAN/);
    paymentId = Number(await sqlValue(`SELECT id FROM ${C}.manual_payments WHERE reference_code = ?`, [res.json.payment.reference_code]));
    expect((await status('not-a-real-token')).status).toBe(404);
    expect((await new Client(ALPHA.host).get('/api/signup/status', { headers: { 'X-Signup-Token': token } })).status).toBe(404);
  });

  it('the applicant reports the payment', async () => {
    expect((await report(token, 'x')).status).toBe(400);
    expect((await report(token, 'TRX-778899', 'Paid from Emirates NBD')).status).toBe(200);
    const res = await status(token);
    expect(res.json.status).toBe('payment_submitted');
    expect(res.json.payment.payer_reference).toBe('TRX-778899');
  });

  it('the operator sees it and confirms: the workspace is created', async () => {
    const list = await platform.get('/api/platform/payments?filter=review');
    expect(list.json.payments.find((p: { id: number }) => p.id === paymentId)).toMatchObject({ company_name: `Paid Co ${slug}`, admin_email: `pat@${slug}.test` });
    const res = await platform.post(`/api/platform/payments/${paymentId}/confirm`, { note: 'Seen in bank statement' });
    expect(res.status).toBe(200);
    tenantId = Number(res.json.tenantId);
    const [row] = await sql<any>(`SELECT status, plan, extra_seats, billing_interval, DATEDIFF(paid_until, UTC_TIMESTAMP()) AS days FROM ${C}.tenants WHERE id = ?`, [tenantId]);
    expect(row).toMatchObject({ status: 'active', plan: 'starter', extra_seats: 2, billing_interval: 'month' });
    expect(Number(row.days)).toBeGreaterThanOrEqual(27);
    expect(Number(row.days)).toBeLessThanOrEqual(31);
    expect(await sqlValue(`SELECT password_hash FROM ${C}.signup_requests WHERE slug = ?`, [slug])).toBeNull();
    expect((await platform.post(`/api/platform/payments/${paymentId}/confirm`, {})).status).toBe(409);
  }, 120_000);

  it('the applicant gets a login link and can no longer change the request', async () => {
    const res = await status(token);
    expect(res.json.status).toBe('approved');
    expect(res.json.loginUrl).toMatch(new RegExp(`^https?://${slug}\\.localhost(:\\d+)?/login$`));
    expect((await report(token, 'TRX-again')).status).toBe(409);
  });

  it('the company admin signs in with the password chosen at signup', async () => {
    const res = await workspace.post('/api/auth/login', { username: 'pat', password: PW });
    expect(res.status).toBe(200);
    const billing = await workspace.get('/api/billing');
    expect(billing.json).toMatchObject({ canManage: true, paidSeats: 5, limits: { seats: 5 } });
    expect(billing.json.catalog).toHaveLength(3);
    expect(billing.json.payments).toHaveLength(1);
    paidUntil1 = billing.json.paidUntil;
  });

  it('renewal: cancel an unpaid request, replace one, report, confirm; extends from the current end', async () => {
    let res = await workspace.post('/api/billing/payments', { plan: 'starter', interval: 'month', seats: 1 });
    expect(res.status).toBe(201);
    expect((await workspace.delete(`/api/billing/payments/${res.json.id}`)).status).toBe(200);
    res = await workspace.post('/api/billing/payments', { plan: 'starter', interval: 'month', seats: 5 });
    const replaced = res.json.id;
    expect(res.json.reference).toMatch(/^PAY-/);
    res = await workspace.post('/api/billing/payments', { plan: 'starter', interval: 'month', seats: 5 });
    expect(res.status).toBe(201);
    expect(await sqlValue(`SELECT status FROM ${C}.manual_payments WHERE id = ?`, [replaced])).toBe('cancelled');
    const renewal = res.json.id;
    expect((await workspace.post(`/api/billing/payments/${renewal}`, { payerReference: 'TRX-RENEW-1' })).status).toBe(200);
    expect((await workspace.post('/api/billing/payments', { plan: 'pro', interval: 'month', seats: 10 })).status).toBe(409);
    expect((await workspace.delete(`/api/billing/payments/${renewal}`)).status).toBe(409);
    res = await platform.post(`/api/platform/payments/${renewal}/confirm`, {});
    expect(res.json.tenantId).toBe(tenantId);
    const extended = Number(await sqlValue(`SELECT DATEDIFF(paid_until, ?) FROM ${C}.tenants WHERE id = ?`, [paidUntil1, tenantId]));
    expect(extended).toBeGreaterThanOrEqual(28);
    expect(extended).toBeLessThanOrEqual(31);
  });

  it('upgrade: priced 300 + 2 x 20, operator sets the end date', async () => {
    let res = await workspace.post('/api/billing/payments', { plan: 'pro', interval: 'month', seats: 12 });
    const upgrade = res.json.id;
    expect(Number(await sqlValue(`SELECT amount FROM ${C}.manual_payments WHERE id = ?`, [upgrade]))).toBe(340);
    await workspace.post(`/api/billing/payments/${upgrade}`, { payerReference: 'TRX-UPGRADE' });
    res = await platform.post(`/api/platform/payments/${upgrade}/confirm`, { paidUntil: '2099-01-31' });
    expect(res.status).toBe(200);
    const [row] = await sql<any>(`SELECT plan, extra_seats, DATE_FORMAT(paid_until, '%Y-%m-%d') AS until FROM ${C}.tenants WHERE id = ?`, [tenantId]);
    expect(row).toMatchObject({ plan: 'pro', extra_seats: 2, until: '2099-01-31' });
    await sleep(700); // host cache
    const billing = await workspace.get('/api/billing');
    expect(billing.json).toMatchObject({ plan: { code: 'pro' }, paidSeats: 12, features: { operations: true } });
  });

  it('a rejected payment frees the address and creates nothing', async () => {
    const res = await signup.post('/api/signup', form(slug2));
    const token2 = res.json.token;
    const pay2 = Number(await sqlValue(
      `SELECT p.id FROM ${C}.manual_payments p JOIN ${C}.signup_requests s ON s.id = p.signup_request_id WHERE s.slug = ?`, [slug2]));
    await report(token2, 'TRX-FAKE');
    expect((await platform.post(`/api/platform/payments/${pay2}/reject`, { note: '' })).status).toBe(400);
    expect((await platform.post(`/api/platform/payments/${pay2}/reject`, { note: 'No transfer with this reference arrived' })).status).toBe(200);
    const after = await status(token2);
    expect(after.json.status).toBe('rejected');
    expect(after.json.reviewNote).toMatch(/No transfer/);
    expect((await signup.get(`/api/signup?slug=${slug2}`)).json.available).toBe(true);
    expect(await sqlValue(`SELECT COUNT(*) FROM ${C}.tenants WHERE slug = ?`, [slug2])).toBe(0);
  });

  it('after the paid period + grace the workspace is read-only until a renewal is confirmed', async () => {
    const past = new Date(Date.now() - 10 * 864e5).toISOString().slice(0, 10);
    expect((await platform.post(`/api/platform/tenants/${tenantId}`, { action: 'set_paid_until', paidUntil: past })).status).toBe(200);
    await sleep(700);
    const blocked = await workspace.post('/api/branches', { name: 'Second' });
    expect(blocked.status).toBe(402);
    expect(blocked.json.code).toBe('billing_locked');
    expect((await workspace.get('/api/billing')).json.lock).toBe('subscription_expired');
    const res = await workspace.post('/api/billing/payments', { plan: 'pro', interval: 'month', seats: 12 });
    expect(res.status).toBe(201);
    await workspace.post(`/api/billing/payments/${res.json.id}`, { payerReference: 'TRX-LATE' });
    expect((await platform.post(`/api/platform/payments/${res.json.id}/confirm`, {})).status).toBe(200);
    const days = Number(await sqlValue(`SELECT DATEDIFF(paid_until, UTC_TIMESTAMP()) FROM ${C}.tenants WHERE id = ?`, [tenantId]));
    expect(days).toBeGreaterThanOrEqual(27);
    expect(days).toBeLessThanOrEqual(31);
    await sleep(700);
    const unlocked = await workspace.post('/api/branches', { name: 'Second' });
    expect(unlocked.json?.code).not.toBe('billing_locked');
  });

  it('suspend and reactivate', async () => {
    expect((await platform.post(`/api/platform/tenants/${tenantId}`, { action: 'suspend' })).status).toBe(200);
    await sleep(700);
    expect((await workspace.get('/api/billing')).status).toBeGreaterThanOrEqual(400);
    await platform.post(`/api/platform/tenants/${tenantId}`, { action: 'reactivate' });
    await sleep(700);
    expect((await workspace.get('/api/billing')).status).toBe(200);
  });

  it('an operator-managed workspace has nothing to pay', async () => {
    const alpha = await signIn(ALPHA);
    expect((await alpha.post('/api/billing/payments', { plan: 'pro', interval: 'month', seats: 10 })).status).toBe(409);
    const billing = await alpha.get('/api/billing');
    expect(billing.json.managed).toBe(true);
    expect(billing.json.catalog).toHaveLength(0);
  });

  it('the console lists the workspace with an audit trail; sign-out works', async () => {
    expect((await platform.get('/api/platform/tenants')).json.tenants.some((t: { id: number }) => t.id === tenantId)).toBe(true);
    const audit = await platform.get(`/api/platform/audit?tenant=${tenantId}`);
    const actions = new Set(audit.json.entries.map((e: { action: string }) => e.action));
    for (const action of ['billing.payment_confirmed', 'billing.payment_requested', 'platform.tenant_suspend']) expect(actions).toContain(action);
    await platform.post('/api/platform/auth/logout');
    expect((await platform.get('/api/platform/me')).status).toBe(401);
  });
});
