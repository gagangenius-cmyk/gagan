// Personal-data requests (GDPR / UAE PDPL): find, export and erase a person
// in one workspace without touching another.
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ALPHA, BETA, CONTROL_DB, STORAGE_DIR } from './env.ts';
import { Client, closeDb, createLead, signIn, sleep, sql, sqlValue, uniqueTag } from './helpers.ts';

const tag = uniqueTag().replace(/\d/g, (d) => 'abcdefghij'[Number(d)]); // names may not contain digits
const email = `subject.${tag}@example.org`;
const phone = `+971 55 ${String(Date.now()).slice(-7)}`;
const digits = phone.replace(/\D/g, '');
const fileName = `privacy-${tag}.txt`;
let alpha: Client, leadId: number, betaLeadId: number, filePath: string;

beforeAll(async () => {
  alpha = await signIn(ALPHA);
  const beta = await signIn(BETA);
  const person = { fname: 'Jane', lname: `Subject${tag}`, email: email.toUpperCase(), phone };
  const pii = { passport_number: `P${tag}`, address: '12 Test Street', lead_remark: 'called about visa', dob: '1990-01-02' };
  leadId = await createLead(alpha, ALPHA, person, pii);
  betaLeadId = await createLead(beta, BETA, person, pii);
  await sql(`INSERT INTO \`${ALPHA.db}\`.crm_forum_leads_remarks (lead, remark) VALUES (?, ?)`, [leadId, `private remark ${tag}`]);
  const tenantId = await sqlValue<number>(`SELECT id FROM ${CONTROL_DB}.tenants WHERE slug = ?`, [ALPHA.slug]);
  filePath = path.join(STORAGE_DIR, `tenant-${tenantId}`, 'privacy', fileName);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, 'passport scan');
  await sql(`INSERT INTO \`${ALPHA.db}\`.crm_client_documents (document_id, lead_id, checklist_key, document_label, file_url, file_name) VALUES (UUID(), ?, 'passport', 'Passport', ?, 'jane-passport.pdf')`,
    [leadId, `/api/files/privacy/${fileName}`]);
  await sql(`INSERT INTO \`${ALPHA.db}\`.crm_client_credentials (client_credential_id, lead_id, email, password_hash) VALUES (UUID(), ?, ?, 'x')`, [leadId, email]);
});
afterAll(closeDb);

describe('find', () => {
  it('needs sign-in', async () => {
    expect((await new Client(ALPHA.host).get(`/api/admin/privacy/subjects?email=${encodeURIComponent(email)}`)).status).toBe(401);
  });
  it('finds the person by email (any case) and by phone in another format, in this workspace only', async () => {
    const byEmail = await alpha.get(`/api/admin/privacy/subjects?email=${encodeURIComponent(email)}`);
    expect(byEmail.json.matches.map((m: { id: number }) => m.id)).toEqual([leadId]);
    const byPhone = await alpha.get(`/api/admin/privacy/subjects?phone=${encodeURIComponent(`00${digits}`)}`);
    expect(byPhone.json.matches.map((m: { id: number }) => m.id)).toEqual([leadId]);
  });
});

describe('export', () => {
  it('returns every record as a JSON attachment, without secrets', async () => {
    const res = await alpha.post('/api/admin/privacy/export', { email, phone, leadIds: [leadId], note: `test ${tag}` });
    expect(res.status).toBe(200);
    expect(String(res.headers['content-disposition'])).toMatch(/attachment/);
    expect(res.json.leadIds).toEqual([leadId]);
    expect(res.json.leads).toHaveLength(1);
    expect(res.json.leads[0].passport_number).toBe(`P${tag}`);
    expect(JSON.stringify(res.json.linkedRecords.crm_forum_leads_remarks)).toContain(tag);
    expect(res.json.linkedRecords.crm_client_documents).toBeTruthy();
    expect(res.text).not.toContain('password_hash');
    expect(res.json.leads[0]).not.toHaveProperty('password');
  });
});

describe('erase', () => {
  it('requires the typed confirmation and a reason', async () => {
    expect((await alpha.post('/api/admin/privacy/erase', { email, phone, leadIds: [leadId], note: 'x' })).status).toBe(400);
    expect((await alpha.post('/api/admin/privacy/erase', { email, phone, leadIds: [leadId], confirm: 'ERASE' })).status).toBe(400);
  });
  it('de-identifies the person, deletes files and the portal login', async () => {
    const res = await alpha.post('/api/admin/privacy/erase', { email, phone, leadIds: [leadId], confirm: 'ERASE', note: `request ${tag}` });
    expect(res.status).toBe(200);
    expect(res.json.summary).toMatchObject({ filesDeleted: 1, portalLoginsRemoved: 1 });
    const [lead] = await sql<any>(`SELECT fname, lname, email, phone, passport_number, address, dob, lead_remark FROM \`${ALPHA.db}\`.crm_forum_leads WHERE id = ?`, [leadId]);
    expect(lead.fname).toBe('Erased');
    expect(lead.lname).toBe(`person #${leadId}`);
    expect(lead.dob).toBeNull();
    expect(JSON.stringify(lead)).not.toContain(tag);
    expect(JSON.stringify(lead)).not.toContain(digits);
    expect(await sqlValue(`SELECT remark FROM \`${ALPHA.db}\`.crm_forum_leads_remarks WHERE lead = ?`, [leadId])).not.toContain(tag);
    expect(fs.existsSync(filePath)).toBe(false);
    expect(await sqlValue(`SELECT file_url FROM \`${ALPHA.db}\`.crm_client_documents WHERE lead_id = ?`, [leadId])).not.toContain('/api/files/');
    expect(Number(await sqlValue(`SELECT COUNT(*) FROM \`${ALPHA.db}\`.crm_client_credentials WHERE lead_id = ?`, [leadId]))).toBe(0);
  });
  it('leaves the same person in another workspace untouched', async () => {
    expect(await sqlValue(`SELECT lname FROM \`${BETA.db}\`.crm_forum_leads WHERE id = ?`, [betaLeadId])).toBe(`Subject${tag}`);
  });
  it('the person is no longer found', async () => {
    expect((await alpha.get(`/api/admin/privacy/subjects?email=${encodeURIComponent(email)}`)).json.matches).toHaveLength(0);
  });
  it('the register keeps both requests with a masked subject; both are in the security log', async () => {
    const res = await alpha.get('/api/admin/privacy/requests');
    const mine = res.json.requests.filter((r: { note: string | null }) => (r.note ?? '').includes(tag));
    expect(mine.map((r: { request_type: string }) => r.request_type).sort()).toEqual(['access', 'erasure']);
    for (const r of mine) {
      expect(r.subject_hint).toMatch(/^s\*\*\*@example\.org, \*\*\*\d{4}$/);
      expect(r.subject_hint).not.toContain(tag);
    }
    await sleep(300);
    expect(Number(await sqlValue(
      `SELECT COUNT(*) FROM \`${ALPHA.db}\`.crm_security_audit_log WHERE event IN ('privacy.subject_exported', 'privacy.subject_erased') AND target_id = ?`,
      [String(leadId)],
    ))).toBe(2);
  });
});
