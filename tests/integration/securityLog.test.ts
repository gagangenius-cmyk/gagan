// Security audit log: events land in the right workspace with the right
// details, secrets are never logged, and the viewer is filtered and safe.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ALPHA, BETA } from './env.ts';
import { Client, closeDb, signIn, sleep, sqlValue, uniqueTag } from './helpers.ts';

const count = (db: string, where: string, params: unknown[] = []) =>
  sqlValue<number>(`SELECT COUNT(*) FROM \`${db}\`.crm_security_audit_log WHERE ${where}`, params).then(Number);
const marker = `probe${uniqueTag()}`;
let alpha: Client;
beforeAll(async () => {
  alpha = await signIn(ALPHA);
});
afterAll(closeDb);

describe('events', () => {
  it('a failed sign-in is logged with the username, never the password, in its own workspace', async () => {
    const res = await new Client(ALPHA.host).post('/api/auth/login', { username: marker, password: 'Wrong-password-1' });
    expect(res.status).toBe(401);
    await sleep(300);
    expect(await count(ALPHA.db, "event = 'auth.login' AND outcome = 'failure' AND JSON_UNQUOTE(JSON_EXTRACT(detail, '$.username')) = ?", [marker])).toBe(1);
    expect(await count(ALPHA.db, 'detail LIKE ?', ['%Wrong-password-1%'])).toBe(0);
    expect(await count(BETA.db, 'detail LIKE ?', [`%${marker}%`])).toBe(0);
    expect(await sqlValue(`SELECT user_agent FROM \`${ALPHA.db}\`.crm_security_audit_log WHERE detail LIKE ? LIMIT 1`, [`%${marker}%`])).toBe('integration-test');
  });
  it('a successful sign-in is logged', async () => {
    const before = await count(ALPHA.db, "event = 'auth.login' AND outcome = 'success'");
    await signIn(ALPHA);
    await sleep(300);
    expect(await count(ALPHA.db, "event = 'auth.login' AND outcome = 'success'")).toBe(before + 1);
  });
  it('a settings change records the key names, not the secret', async () => {
    const secret = `secret-${marker}-0123456789`;
    expect((await alpha.put('/api/admin/settings/integrations', { settings: { 'intake.api_keys': secret } })).status).toBe(200);
    await sleep(300);
    expect(await count(ALPHA.db, "event = 'settings.updated' AND detail LIKE '%intake.api_keys%'")).toBeGreaterThanOrEqual(1);
    expect(await count(ALPHA.db, 'detail LIKE ?', [`%${secret}%`])).toBe(0);
    await alpha.put('/api/admin/settings/integrations', { settings: { 'intake.api_keys': '' } });
  });
  it('a lead export is logged', async () => {
    const res = await alpha.get('/api/leads?exportType=excel');
    expect(res.status).toBe(200);
    expect(String(res.headers['content-type'])).toMatch(/spreadsheet/);
    await sleep(300);
    expect(await count(ALPHA.db, "event = 'data.exported' AND target_type = 'leads'")).toBeGreaterThanOrEqual(1);
  });
});

describe('viewer', () => {
  it('filters by outcome and event prefix', async () => {
    const res = await alpha.get('/api/admin/security-log?outcome=failure&event=auth.');
    expect(res.status).toBe(200);
    expect(res.json.entries.length).toBeGreaterThan(0);
    expect(res.json.entries.every((e: { outcome: string; event: string }) => e.outcome === 'failure' && e.event.startsWith('auth.'))).toBe(true);
    expect(res.json.retentionDays).toBe(400);
  });
  it('ignores a junk filter instead of injecting it', async () => {
    expect((await alpha.get("/api/admin/security-log?event=x%27%20OR%201%3D1--")).status).toBe(200);
  });
  it('needs sign-in', async () => {
    expect((await new Client(ALPHA.host).get('/api/admin/security-log')).status).toBe(401);
  });
  it("beta's viewer does not show alpha's events", async () => {
    const beta = await signIn(BETA);
    const res = await beta.get('/api/admin/security-log');
    expect(res.status).toBe(200);
    expect(res.text).not.toContain(marker);
    expect(res.text).not.toContain(ALPHA.adminName);
  });
  it('sign-out is logged', async () => {
    const client = await signIn(ALPHA);
    await client.post('/api/auth/logout');
    await sleep(300);
    expect(await count(ALPHA.db, "event = 'auth.logout' AND occurred_at > UTC_TIMESTAMP() - INTERVAL 1 MINUTE")).toBeGreaterThanOrEqual(1);
  });
});
