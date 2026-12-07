// Self-serve signup: a company registers on the platform host
// (SIGNUP_HOSTS), chooses a plan and gets payment instructions with a
// reference code. Nothing is created until a platform admin confirms the
// payment (src/lib/billing/manual.ts); then the workspace appears at
// {slug}.{TENANT_ROOT_DOMAIN}.
//
// Guarded: off unless SIGNUP_ENABLED=true, Cloudflare Turnstile (required in
// production), a per-IP limit and a platform-wide daily cap.

import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import type mysql from 'mysql2/promise';
import { controlPool, getTenantBySlug, recordControlAudit, SLUG_PATTERN } from '@/lib/tenancy/control';
import { hostFromHeaders, isMultiTenant, normalizeHost } from '@/lib/tenancy/host';
import { getPlatformSettings } from '@/lib/platform/settings';
import { notifyPlatformAdmins } from '@/lib/platform/mail';
import { BillingInputError, insertPayment, quote, submitPayment, type PaymentRow } from './manual';
import { PLAN_CODES } from './plans';

export const SIGNUP_COUNTRIES = {
  'United Arab Emirates': { currency: 'AED', timezone: 'Asia/Dubai' },
  India: { currency: 'INR', timezone: 'Asia/Kolkata' },
  Qatar: { currency: 'QAR', timezone: 'Asia/Qatar' },
  Kuwait: { currency: 'KWD', timezone: 'Asia/Kuwait' },
} as const;
export type SignupCountry = keyof typeof SIGNUP_COUNTRIES;

const RESERVED_SLUGS = new Set([
  'www', 'app', 'api', 'admin', 'platform', 'billing', 'signup', 'login', 'mail', 'smtp', 'status', 'help',
  'support', 'docs', 'blog', 'static', 'assets', 'cdn', 'dev', 'staging', 'test', 'demo', 'internal',
]);

/** Days an unpaid request holds its address. */
const REQUEST_LIFETIME_DAYS = 14;

const strongPassword = z.string()
  .min(12, 'Use at least 12 characters')
  .max(128)
  .refine((value) => /[a-z]/.test(value) && /[A-Z]/.test(value) && /\d/.test(value), 'Use upper and lower case letters and a number');

export const slugSchema = z.string().trim().toLowerCase()
  .regex(SLUG_PATTERN, 'Use 3-42 lowercase letters, digits or hyphens, starting with a letter')
  .refine((slug) => !RESERVED_SLUGS.has(slug), 'That address is reserved');

export const signupSchema = z.object({
  companyName: z.string().trim().min(2).max(120),
  slug: slugSchema,
  adminName: z.string().trim().min(2).max(100),
  adminEmail: z.string().trim().toLowerCase().email().max(190),
  adminUsername: z.string().trim().regex(/^[a-zA-Z0-9._-]{3,40}$/, 'Use 3-40 letters, digits, dots, dashes or underscores'),
  password: strongPassword,
  country: z.enum(Object.keys(SIGNUP_COUNTRIES) as [SignupCountry, ...SignupCountry[]]),
  plan: z.enum(PLAN_CODES),
  interval: z.enum(['month', 'year']),
  seats: z.coerce.number().int().min(1).max(1000).optional(),
  turnstileToken: z.string().max(4096).optional(),
});
export type SignupInput = z.infer<typeof signupSchema>;

export const signupEnabled = () => isMultiTenant() && process.env.SIGNUP_ENABLED === 'true' && Boolean(process.env.TENANT_ROOT_DOMAIN);

/** True when the platform's public pages (signup) are served on this host. */
export function isSignupHost(host: string): boolean {
  const allowed = (process.env.SIGNUP_HOSTS || '').split(',').map(normalizeHost).filter(Boolean);
  return allowed.includes(normalizeHost(host));
}

/** Signup is on, served on this host, and (in production) protected by Turnstile. */
export function signupAvailableHere(request: { headers: Headers }): boolean {
  if (!signupEnabled() || !isSignupHost(hostFromHeaders(request.headers))) return false;
  return process.env.NODE_ENV !== 'production' || Boolean(process.env.SIGNUP_TURNSTILE_SECRET);
}

export const workspaceHost = (slug: string) => `${slug}.${normalizeHost(process.env.TENANT_ROOT_DOMAIN)}`;

export async function verifyTurnstile(token: string | undefined, ip: string): Promise<boolean> {
  const secret = process.env.SIGNUP_TURNSTILE_SECRET;
  if (!secret) {
    // Development convenience only; production refuses to run signup without it.
    return process.env.NODE_ENV !== 'production';
  }
  if (!token) return false;
  try {
    const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ secret, response: token, remoteip: ip }),
      signal: AbortSignal.timeout(8000),
    });
    const result = (await response.json()) as { success?: boolean };
    return result.success === true;
  } catch (error) {
    console.error('Turnstile verification failed:', error);
    return false;
  }
}

async function expireStaleRequests(): Promise<void> {
  await controlPool().query(
    "UPDATE signup_requests SET status = 'expired', password_hash = NULL WHERE status = 'awaiting_payment' AND expires_at < UTC_TIMESTAMP()",
  );
}

/** Whether a workspace address can be requested right now. */
export async function slugAvailable(slug: string): Promise<boolean> {
  await expireStaleRequests();
  if (await getTenantBySlug(slug)) return false;
  const [[row]] = await controlPool().query<mysql.RowDataPacket[]>('SELECT COUNT(*) AS total FROM signup_requests WHERE open_slug = ?', [slug]);
  return !Number(row?.total);
}

const hashToken = (token: string) => crypto.createHash('sha256').update(token).digest('hex');

export async function createSignupRequest(input: SignupInput, ip: string): Promise<{ token: string }> {
  const settings = await getPlatformSettings();
  const offer = quote(settings, input.plan, input.interval, input.seats);
  if (!settings.paymentInstructions) throw new BillingInputError('Sign-up is not open yet - please contact us', 503);

  const dailyCap = Number(process.env.SIGNUP_DAILY_LIMIT) || 25;
  const [[recent]] = await controlPool().query<mysql.RowDataPacket[]>(
    'SELECT COUNT(*) AS total FROM signup_requests WHERE created_at > UTC_TIMESTAMP() - INTERVAL 1 DAY',
  );
  if (Number(recent?.total) >= dailyCap) {
    throw new BillingInputError('We are not taking new sign-ups right now. Please try again tomorrow or contact us.', 503);
  }
  if (!(await slugAvailable(input.slug))) throw new BillingInputError('That workspace address is taken - try another', 409);

  const token = crypto.randomBytes(24).toString('base64url');
  const conn = await controlPool().getConnection();
  let requestId: number;
  let reference: string;
  try {
    await conn.beginTransaction();
    const [created] = await conn.query<mysql.ResultSetHeader>(
      `INSERT INTO signup_requests (access_token_hash, company_name, slug, admin_name, admin_email, admin_username, password_hash,
         country, plan, billing_interval, seats, ip, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP() + INTERVAL ? DAY)`,
      [hashToken(token), input.companyName, input.slug, input.adminName, input.adminEmail, input.adminUsername,
        await bcrypt.hash(input.password, 12), input.country, offer.plan, offer.interval, offer.seats, ip.slice(0, 64), REQUEST_LIFETIME_DAYS],
    );
    requestId = created.insertId;
    ({ reference } = await insertPayment(conn, { kind: 'signup', signupRequestId: requestId, quote: offer, createdBy: 'signup' }));
    await conn.commit();
  } catch (error) {
    await conn.rollback().catch(() => {});
    // Lost a race for the address (open_slug is unique).
    if ((error as { code?: string }).code === 'ER_DUP_ENTRY') throw new BillingInputError('That workspace address is taken - try another', 409);
    throw error;
  } finally {
    conn.release();
  }
  await recordControlAudit(null, 'signup', 'signup.requested', { requestId, slug: input.slug, plan: offer.plan, reference });
  return { token };
}

export type SignupStatus = {
  status: string;
  companyName: string;
  host: string;
  plan: string;
  interval: string;
  seats: number;
  expiresAt: string;
  payment: Pick<PaymentRow, 'id' | 'reference_code' | 'amount' | 'currency' | 'status' | 'payer_reference' | 'submitted_at'> | null;
  paymentInstructions: string;
  loginUrl: string | null;
  reviewNote: string | null;
};

async function findRequest(token: string) {
  if (!token || token.length > 100) return null;
  await expireStaleRequests();
  const [[request]] = await controlPool().query<mysql.RowDataPacket[]>(
    'SELECT * FROM signup_requests WHERE access_token_hash = ? LIMIT 1',
    [hashToken(token)],
  );
  return request ?? null;
}

export async function getSignupStatus(token: string, origin: { scheme: string; port: string }): Promise<SignupStatus | null> {
  const request = await findRequest(token);
  if (!request) return null;
  const [[payment]] = await controlPool().query<(PaymentRow & mysql.RowDataPacket)[]>(
    "SELECT * FROM manual_payments WHERE signup_request_id = ? AND kind = 'signup' ORDER BY id DESC LIMIT 1",
    [request.id],
  );
  const host = workspaceHost(String(request.slug));
  return {
    status: String(request.status),
    companyName: String(request.company_name),
    host,
    plan: String(request.plan),
    interval: String(request.billing_interval),
    seats: Number(request.seats),
    expiresAt: String(request.expires_at),
    payment: payment
      ? {
          id: payment.id, reference_code: payment.reference_code, amount: payment.amount, currency: payment.currency,
          status: payment.status, payer_reference: payment.payer_reference, submitted_at: payment.submitted_at,
        }
      : null,
    paymentInstructions: (await getPlatformSettings()).paymentInstructions,
    loginUrl: request.status === 'approved' ? `${origin.scheme}://${host}${origin.port}/login` : null,
    reviewNote: request.status === 'rejected' ? (request.review_note as string | null) : null,
  };
}

/** The applicant reports their payment (transaction / receipt number). */
export async function submitSignupPayment(token: string, payerReference: unknown, payerNote: unknown): Promise<void> {
  const request = await findRequest(token);
  if (!request) throw new BillingInputError('Sign-up request not found', 404);
  if (!['awaiting_payment', 'payment_submitted'].includes(String(request.status))) {
    throw new BillingInputError('This sign-up can no longer be changed', 409);
  }
  const [[payment]] = await controlPool().query<mysql.RowDataPacket[]>(
    "SELECT id FROM manual_payments WHERE signup_request_id = ? AND kind = 'signup' ORDER BY id DESC LIMIT 1",
    [request.id],
  );
  if (!payment) throw new BillingInputError('Payment not found', 404);
  await submitPayment({ signupRequestId: Number(request.id) }, Number(payment.id), payerReference, payerNote);
  await controlPool().query("UPDATE signup_requests SET status = 'payment_submitted' WHERE id = ?", [request.id]);
  await recordControlAudit(null, 'signup', 'signup.payment_submitted', { requestId: request.id });
  void notifyPlatformAdmins(`Payment submitted: ${request.company_name}`, `${request.company_name} (${request.slug}) reported a sign-up payment.`);
}
