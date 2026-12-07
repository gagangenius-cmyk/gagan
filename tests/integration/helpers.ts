// Shared helpers for the integration tests: an HTTP client that sends the
// workspace host (so one server on 127.0.0.1 serves every tenant), direct
// database access for setup and assertions, and the platform console login.

import crypto from 'node:crypto';
import http from 'node:http';
import mysql from 'mysql2/promise';
import { CONTROL_DB, MYSQL_URL, PLATFORM, TEST_PORT, type TestTenant } from './env.ts';

export type Response = { status: number; headers: http.IncomingHttpHeaders; body: Buffer; text: string; json: any };
type Options = { body?: unknown; rawBody?: Buffer; headers?: Record<string, string>; cookies?: boolean };

export class Client {
  readonly jar = new Map<string, string>();
  readonly host: string;
  constructor(host: string) {
    this.host = host;
  }

  request(method: string, path: string, { body, rawBody, headers = {}, cookies = true }: Options = {}): Promise<Response> {
    return new Promise((resolve, reject) => {
      const all: Record<string, string> = { Host: `${this.host}:${TEST_PORT}`, Origin: `http://${this.host}:${TEST_PORT}`, 'User-Agent': 'integration-test', ...headers };
      if (cookies && this.jar.size && !all.Cookie) all.Cookie = [...this.jar].map(([key, value]) => `${key}=${value}`).join('; ');
      let payload: Buffer | undefined = rawBody;
      if (body !== undefined) {
        all['Content-Type'] = 'application/json';
        payload = Buffer.from(JSON.stringify(body));
      }
      const req = http.request({ host: '127.0.0.1', port: TEST_PORT, method, path, headers: all }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          if (cookies) {
            for (const cookie of res.headers['set-cookie'] ?? []) {
              const [pair] = cookie.split(';');
              const index = pair.indexOf('=');
              const value = pair.slice(index + 1);
              if (value) this.jar.set(pair.slice(0, index), value);
              else this.jar.delete(pair.slice(0, index));
            }
          }
          const data = Buffer.concat(chunks);
          const text = data.toString('utf8');
          let json: unknown;
          try { json = JSON.parse(text); } catch { json = text.slice(0, 300); }
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body: data, text, json });
        });
      });
      req.on('error', reject);
      req.setTimeout(120_000, () => req.destroy(new Error(`timeout: ${method} ${path}`)));
      if (payload) req.write(payload);
      req.end();
    });
  }
  get(path: string, options?: Options) { return this.request('GET', path, options); }
  post(path: string, body?: unknown, options?: Options) { return this.request('POST', path, { ...options, body }); }
  put(path: string, body?: unknown, options?: Options) { return this.request('PUT', path, { ...options, body }); }
  delete(path: string, options?: Options) { return this.request('DELETE', path, options); }
}

/** A signed-in workspace admin. */
export async function signIn(tenant: TestTenant, username = tenant.admin, password = tenant.password): Promise<Client> {
  const client = new Client(tenant.host);
  const res = await client.post('/api/auth/login', { username, password });
  if (res.status !== 200) throw new Error(`sign-in as ${username} on ${tenant.host} failed: ${res.status} ${res.text.slice(0, 200)}`);
  return client;
}

let pool: mysql.Pool | undefined;
/** Runs SQL on the test MySQL server (tables must be qualified with their database). */
export async function sql<T = mysql.RowDataPacket>(query: string, params: unknown[] = []): Promise<T[]> {
  pool ??= mysql.createPool({ uri: `${MYSQL_URL}/`, connectionLimit: 3, dateStrings: true, timezone: 'Z' });
  const [rows] = await pool.query(query, params);
  return rows as T[];
}
export async function sqlValue<T = unknown>(query: string, params: unknown[] = []): Promise<T> {
  const rows = await sql<Record<string, unknown>>(query, params);
  return (rows[0] ? Object.values(rows[0])[0] : undefined) as T;
}
export async function closeDb() {
  await pool?.end();
  pool = undefined;
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** Unique-per-run lowercase tag. */
export const uniqueTag = () => `${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}`;

function base32Decode(input: string): Buffer {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0, value = 0;
  const out: number[] = [];
  for (const ch of input.replace(/=+$/, '').toUpperCase()) {
    value = (value << 5) | alphabet.indexOf(ch);
    bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 0xff); bits -= 8; }
  }
  return Buffer.from(out);
}
export function totp(secret: string): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const h = crypto.createHmac('sha1', base32Decode(secret)).update(counter).digest();
  const o = h[h.length - 1] & 0xf;
  return String((((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1e6).padStart(6, '0');
}

/** Signs in to the platform console (resets the admin's authenticator first). */
export async function platformSignIn(): Promise<Client> {
  await sql(`UPDATE ${CONTROL_DB}.platform_admins SET mfa_enabled = 0, mfa_secret_encrypted = NULL WHERE username = ?`, [PLATFORM.username]);
  const client = new Client(PLATFORM.host);
  let res = await client.post('/api/platform/auth/login', { username: PLATFORM.username, password: PLATFORM.password });
  if (res.status !== 200 || !res.json.secret) throw new Error(`platform sign-in failed: ${res.status} ${res.text.slice(0, 200)}`);
  res = await client.post('/api/platform/auth/mfa', { code: totp(res.json.secret) });
  if (res.status !== 200) throw new Error(`platform MFA failed: ${res.status}`);
  return client;
}

/** Creates a lead through the app (POST /api/leads); extra columns are then set directly. Returns its id. */
export async function createLead(
  client: Client,
  tenant: TestTenant,
  lead: { fname: string; lname: string; email: string; phone: string },
  extra: Record<string, unknown> = {},
): Promise<number> {
  const res = await client.post('/api/leads', { ...lead, nationality: 'India', branch: 1, enquiry: 'Integration test' });
  if (res.status !== 200 && res.status !== 201) throw new Error(`lead create failed: ${res.status} ${res.text.slice(0, 200)}`);
  const id = await sqlValue<number>(`SELECT MAX(id) FROM \`${tenant.db}\`.crm_forum_leads WHERE email = ?`, [lead.email]);
  if (!id) throw new Error('created lead not found');
  if (Object.keys(extra).length) await sql(`UPDATE \`${tenant.db}\`.crm_forum_leads SET ? WHERE id = ?`, [extra, id]);
  return id;
}
