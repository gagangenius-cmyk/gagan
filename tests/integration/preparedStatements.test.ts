// Regression: one shared pool switches databases with USE; mysql2's cached
// prepared statements must not survive the switch (they stay bound to the
// database they were prepared in). Interleaved intake writes in two
// workspaces must each land, with their remark, in their own database.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { ALPHA, BETA, type TestTenant } from './env.ts';
import { Client, closeDb, signIn, sqlValue, uniqueTag } from './helpers.ts';

const KEYS = { alpha: 'alpha-intake-key-0123456789', beta: 'beta-intake-key-0123456789' };
let alpha: Client, beta: Client;
const before: Record<string, number> = {};
const tag = uniqueTag();

beforeAll(async () => {
  alpha = await signIn(ALPHA);
  beta = await signIn(BETA);
  await alpha.put('/api/admin/settings/integrations', { settings: { 'intake.api_keys': KEYS.alpha } });
  await beta.put('/api/admin/settings/integrations', { settings: { 'intake.api_keys': KEYS.beta } });
  for (const t of [ALPHA, BETA]) before[t.slug] = Number(await sqlValue(`SELECT COALESCE(MAX(id), 0) FROM \`${t.db}\`.crm_forum_leads`));
});
afterAll(async () => {
  await alpha.put('/api/admin/settings/integrations', { settings: { 'intake.api_keys': '' } });
  await beta.put('/api/admin/settings/integrations', { settings: { 'intake.api_keys': '' } });
  await closeDb();
});

const send = (t: TestTenant, n: number) => new Client(t.host).post('/api/web-to-leads', {
  lastName: `Interleave ${t.slug} ${n}`, email: `il-${tag}-${t.slug}-${n}@example.com`, phone: `+9715${String(Date.now() + n).slice(-8)}`,
}, { headers: { 'x-api-key': KEYS[t.slug as 'alpha' | 'beta'] } });

it('24 interleaved and concurrent intake writes are accepted', async () => {
  const statuses: number[] = [];
  for (let n = 0; n < 6; n++) {
    statuses.push((await send(ALPHA, n)).status, (await send(BETA, n)).status);
  }
  const burst = await Promise.all(Array.from({ length: 12 }, (_, n) => send(n % 2 ? BETA : ALPHA, 100 + n)));
  statuses.push(...burst.map((r) => r.status));
  expect(statuses.every((s) => s === 201)).toBe(true);
});

it.each([[ALPHA, BETA], [BETA, ALPHA]])('$slug got its 12 leads, none of the other, each with its own remark', async (own, other) => {
  const db = `\`${own.db}\``;
  expect(Number(await sqlValue(`SELECT COUNT(*) FROM ${db}.crm_forum_leads WHERE id > ? AND email LIKE ?`, [before[own.slug], `il-${tag}-%`]))).toBe(12);
  expect(Number(await sqlValue(`SELECT COUNT(*) FROM ${db}.crm_forum_leads WHERE email LIKE ?`, [`il-${tag}-${other.slug}-%`]))).toBe(0);
  const missing = await sqlValue(
    `SELECT COUNT(*) FROM ${db}.crm_forum_leads l WHERE l.id > ? AND l.email LIKE ?
       AND NOT EXISTS (SELECT 1 FROM ${db}.crm_remarks r WHERE r.lead_id = l.id AND r.action = 'lead_created')`,
    [before[own.slug], `il-${tag}-%`],
  );
  expect(Number(missing)).toBe(0);
});
