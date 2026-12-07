// Security regressions from the hardening plan:
//   - every staff API route refuses client-portal, MFA-pending, other-
//     workspace, expired and missing credentials (route sweep)
//   - users cannot read or change records that are not theirs (IDOR)
//   - mass-assigned read-only fields are ignored
//   - cross-site writes are refused (CSRF), security headers are present
//   - a spoofed X-Forwarded-For does not reset the login limit
import fs from 'node:fs';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ALPHA, BETA, JWT_SECRET } from './env.ts';
import { Client, closeDb, createLead, signIn, sql, sqlValue, uniqueTag } from './helpers.ts';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const API_DIR = path.join(ROOT, 'src', 'app', 'api');
const ADVISOR_ROLE = 49; // Immigration Advisor: sees only its own records
const PASSWORD = 'Advisor#Test-Pass-1';
const tag = uniqueTag().replace(/\d/g, (d) => 'abcdefghij'[Number(d)]);

let ceo: Client;
const advisors: Array<{ id: number; username: string; client: Client }> = [];

async function createAdvisor(username: string): Promise<number> {
  const db = `\`${ALPHA.db}\``;
  const hash = bcrypt.hashSync(PASSWORD, 10);
  const columns = (await sql<{ name: string }>(
    `SELECT column_name AS name FROM information_schema.columns WHERE table_schema = ? AND table_name = 'crm_employee' AND column_name <> 'id' AND extra NOT LIKE '%GENERATED%'`,
    [ALPHA.db],
  )).map((c) => `\`${c.name}\``).join(', ');
  const result = await sql<any>(`INSERT INTO ${db}.crm_employee (${columns}) SELECT ${columns} FROM ${db}.crm_employee WHERE username = ?`, [ALPHA.admin]);
  const id = (result as unknown as { insertId: number }).insertId;
  await sql(`UPDATE ${db}.crm_employee SET username = ?, name = ?, email = ?, cemail = ?, role = ?, password = ?, status = 1, must_change_password = 0 WHERE id = ?`,
    [username, `Advisor ${username}`, `${username}@example.org`, `${username}@example.org`, ADVISOR_ROLE, hash, id]);
  return id;
}

beforeAll(async () => {
  ceo = await signIn(ALPHA);
  // Advisors keep their own record in HR (hr.self) - the boundary under test.
  await sql(`INSERT INTO \`${ALPHA.db}\`.crm_role_permissions (role_id, permission_id, status)
             SELECT ?, p.id, 1 FROM \`${ALPHA.db}\`.crm_permissions p
              WHERE p.permission_key = 'hr.self'
                AND NOT EXISTS (SELECT 1 FROM \`${ALPHA.db}\`.crm_role_permissions rp WHERE rp.role_id = ? AND rp.permission_id = p.id)`,
  [ADVISOR_ROLE, ADVISOR_ROLE]);
  for (const n of [1, 2]) {
    const username = `adv${n}${tag}`.slice(0, 30);
    const id = await createAdvisor(username);
    advisors.push({ id, username, client: await signIn(ALPHA, username, PASSWORD) });
  }
});
afterAll(closeDb);

// ── route sweep ──────────────────────────────────────────────────────────────

type Route = { path: string; methods: string[]; file: string };
function apiRoutes(): Route[] {
  const routes: Route[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name === 'route.ts') {
        const source = fs.readFileSync(full, 'utf8');
        const methods = [...new Set([...source.matchAll(/export\s+(?:async\s+function|const)\s+(GET|POST|PUT|PATCH|DELETE)\b/g)].map((m) => m[1]))];
        const rel = path.relative(API_DIR, path.dirname(full)).split(path.sep).join('/');
        const urlPath = `/api/${rel}`.replace(/\/\[\[?\.\.\.[^\]]+\]\]?/g, '/x/y').replace(/\[[^\]]+\]/g, '1').replace(/\/$/, '');
        routes.push({ path: urlPath, methods, file: path.relative(ROOT, full) });
      }
    }
  };
  walk(API_DIR);
  return routes;
}

// Routes that answer without a staff session on purpose. Every entry needs a reason.
const PUBLIC_ROUTES: Record<string, string> = {
  'GET /api/health': 'uptime monitor; details need HEALTHCHECK_TOKEN',
  'GET /api/pusher/config': 'public Pusher key and the workspace channel prefix, needed before sign-in',
  'GET /api/web-to-leads': 'field guide for website integrators (static)',
  'GET /api/pop-to-leads': 'field guide for website integrators (static)',
  'GET /api/live-chat-leads': 'field guide for website integrators (static)',
  'POST /api/auth/logout': 'clears the caller’s own cookies',
  'POST /api/client-portal-auth/logout': 'clears the caller’s own cookies',
  'POST /api/client-error-report': 'browser error reports (rate limited, no data returned)',
  'POST /api/csp-report': 'browser CSP violation reports (no data returned)',
};

const forged = (claims: Record<string, unknown>, options: jwt.SignOptions = {}) =>
  jwt.sign(claims, JWT_SECRET, { algorithm: 'HS256', expiresIn: '5m', ...options });

// Runs against a production build only (npm run test:integration -- --build, as
// in CI): the development server compiles each of ~280 routes on first use,
// which is too slow and memory-hungry for a sweep.
const sweep = process.env.TEST_SERVER_MODE === 'start' ? describe : describe.skip;
sweep('route sweep: staff routes refuse other kinds of credentials', () => {
  it('every route', async () => {
    const betaToken = (await signIn(BETA)).jar.get('auth-token')!;
    const staffClaims = { id: 1, email: 'x@example.org', role: 45, branch: 1, region: 1, type: 'director', roleName: 'CEO', permissions: ['all'] };
    const credentials: Record<string, string | null> = {
      none: null,
      'client-portal token': forged({ principalType: 'client', leadId: 1, email: 'c@example.org', name: 'Client' }, { audience: ALPHA.host }),
      'MFA-pending token': forged({ id: 1, purpose: 'mfa-pending' }, { audience: ALPHA.host }),
      "beta's staff token": betaToken,
      'expired staff token': jwt.sign({ ...staffClaims, exp: Math.floor(Date.now() / 1000) - 60 }, JWT_SECRET, { algorithm: 'HS256', audience: ALPHA.host }),
      'staff token without audience': forged(staffClaims),
    };
    const routes = apiRoutes();
    expect(routes.length).toBeGreaterThan(200);
    const jobs: Array<() => Promise<string | null>> = [];
    for (const route of routes) {
      if (route.path.startsWith('/api/platform') || route.path.startsWith('/api/signup')) continue; // 404 on workspace hosts (billing.test.ts)
      for (const method of route.methods) {
        for (const [label, token] of Object.entries(credentials)) {
          if (label === 'client-portal token' && /^\/api\/client-?portal/.test(route.path)) continue; // client routes accept it
          if (PUBLIC_ROUTES[`${method} ${route.path}`]) continue;
          const ip = `198.51.100.${(jobs.length % 250) + 1}`;
          jobs.push(async () => {
            // A client IP of its own (TEST-NET-2), so the sweep does not use up
            // the rate limits other suites share on the loopback address.
            const headers: Record<string, string> = { 'X-Real-IP': ip };
            if (token) Object.assign(headers, { Cookie: `auth-token=${token}; client-token=${token}`, Authorization: `Bearer ${token}` });
            const res = await new Client(ALPHA.host).request(method, route.path, {
              headers, cookies: false, ...(method === 'GET' || method === 'DELETE' ? {} : { body: {} }),
            });
            return res.status >= 200 && res.status < 300 ? `${method} ${route.path} -> ${res.status} with ${label}  (${route.file})` : null;
          });
        }
      }
    }
    const failures: string[] = [];
    for (let i = 0; i < jobs.length; i += 8) {
      const batch = await Promise.all(jobs.slice(i, i + 8).map((job) => job()));
      failures.push(...batch.filter((f): f is string => f !== null));
    }
    expect(failures, failures.join('\n')).toEqual([]);
  }, 900_000);
});

// ── records that are not yours ───────────────────────────────────────────────

describe('record ownership (IDOR)', () => {
  let leadId: number;
  beforeAll(async () => {
    leadId = await createLead(ceo, ALPHA, {
      fname: 'Owned', lname: `Lead${tag}`, email: `owned-${tag}@example.org`, phone: `+97156${String(Date.now()).slice(-7)}`,
    }, { Counsilor: advisors[0].id, assignTo: advisors[0].id });
  });

  it("the owner can read the lead; another advisor cannot read or change it", async () => {
    expect((await advisors[0].client.get(`/api/leads/${leadId}`)).status).toBe(200);
    expect((await advisors[1].client.get(`/api/leads/${leadId}`)).status).toBe(403);
    const edit = await advisors[1].client.put(`/api/leads/${leadId}`, { lead_remark: 'hijacked' });
    expect(edit.status).toBe(403);
    expect(await sqlValue(`SELECT lead_remark FROM \`${ALPHA.db}\`.crm_forum_leads WHERE id = ?`, [leadId])).not.toBe('hijacked');
  });
  it("the other advisor's lead list does not include it", async () => {
    const list = await advisors[1].client.get(`/api/leads?search=${encodeURIComponent(`Lead${tag}`)}`);
    expect(list.status).toBe(200);
    expect(list.text).not.toContain(`Lead${tag}`);
  });
  it("an advisor can see their own salary record but not a colleague's", async () => {
    const own = await advisors[0].client.get(`/api/admin/hr/compensation?employee_id=${advisors[0].id}`);
    expect(own.status).not.toBe(403);
    const other = await advisors[0].client.get(`/api/admin/hr/compensation?employee_id=${advisors[1].id}`);
    expect(other.status).toBe(403);
    const ceoRecord = await advisors[0].client.get('/api/admin/hr/compensation?employee_id=1');
    expect(ceoRecord.status).toBe(403);
  });
  it('an advisor cannot manage employees or roles', async () => {
    expect((await advisors[0].client.post('/api/admin/employees', { name: 'Sneaky', username: 'sneaky' })).status).toBe(403);
    expect((await advisors[0].client.put('/api/admin/employees', { id: advisors[0].id, role: 45 })).status).toBe(403);
    expect(Number(await sqlValue(`SELECT role FROM \`${ALPHA.db}\`.crm_employee WHERE id = ?`, [advisors[0].id]))).toBe(ADVISOR_ROLE);
  });
});

// ── mass assignment ──────────────────────────────────────────────────────────

describe('mass assignment', () => {
  it('generic create/update ignore id, created and created_by', async () => {
    const name = `Campaign ${tag}`;
    const created = await ceo.post('/api/admin/campaigns', { campaign: name, status: 1, id: 999999, created_by: 4242, created: '2000-01-01 00:00:00' });
    expect(created.status).toBe(201);
    const [row] = await sql<any>(`SELECT id, created_by, YEAR(created) AS year FROM \`${ALPHA.db}\`.crm_campaigns WHERE campaign = ?`, [name]);
    expect(row.id).not.toBe(999999);
    expect(row.created_by).not.toBe(4242);
    expect(row.year).not.toBe(2000);
    const updated = await ceo.put('/api/admin/campaigns', { id: row.id, campaign: `${name} 2`, created_by: 4242 });
    expect(updated.status).toBe(200);
    expect(await sqlValue(`SELECT created_by FROM \`${ALPHA.db}\`.crm_campaigns WHERE id = ?`, [row.id])).not.toBe(4242);
  });
});

// ── browser-facing protections ───────────────────────────────────────────────

describe('cross-site requests and headers', () => {
  it('a write from another site is refused even with a valid session', async () => {
    const res = await ceo.post('/api/leads', { fname: 'Csrf', lname: 'Attempt', email: `csrf-${tag}@example.org`, phone: '+971500000001' }, {
      headers: { Origin: 'https://evil.example' },
    });
    expect(res.status).toBe(403);
    const fetchSite = await ceo.post('/api/leads', { fname: 'Csrf', lname: 'Attempt' }, { headers: { Origin: '', 'Sec-Fetch-Site': 'cross-site' } });
    expect(fetchSite.status).toBe(403);
  });
  it('pages and API responses carry the security headers', async () => {
    for (const target of ['/login', '/api/health']) {
      const res = await new Client(ALPHA.host).get(target);
      expect(res.headers['x-content-type-options'], target).toBe('nosniff');
      expect(res.headers['x-frame-options'], target).toBe('DENY');
      expect(res.headers['referrer-policy'], target).toBe('strict-origin-when-cross-origin');
      expect(String(res.headers['content-security-policy']), target).toContain("frame-ancestors 'none'");
    }
  });
  it('API errors do not leak SQL', async () => {
    const res = await ceo.get("/api/leads?sortBy=id%27%20OR%201%3D1--&search=%27");
    expect(res.text).not.toMatch(/SQL syntax|ER_PARSE_ERROR|sqlMessage/i);
  });
});

// ── rate limiting ────────────────────────────────────────────────────────────

describe('login rate limit', () => {
  // Development trusts X-Forwarded-For (local testing); production never does.
  it.runIf(process.env.TEST_SERVER_MODE === 'start')('rotating X-Forwarded-For does not reset the limit (production)', async () => {
    const username = `limit${tag}`;
    const statuses: number[] = [];
    for (let n = 0; n < 7; n++) {
      const res = await new Client(ALPHA.host).post('/api/auth/login', { username, password: 'wrong' }, { headers: { 'X-Forwarded-For': `203.0.113.${n + 1}` } });
      statuses.push(res.status);
    }
    expect(statuses.slice(-2)).toEqual([429, 429]);
  });
});
