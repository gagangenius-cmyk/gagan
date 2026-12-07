// Manual billing. Every payment is a row in manual_payments with a reference
// code the payer quotes on their transfer:
//   signup  - a company that registered; confirming it creates the workspace;
//   renewal - an existing workspace renewing or changing plan; confirming it
//             extends the paid period.
// Payments are confirmed or rejected by a platform admin in the console.

import crypto from 'node:crypto';
import type mysql from 'mysql2/promise';
import { controlPool, getTenantById, invalidateTenantCache, recordControlAudit, type Tenant } from '@/lib/tenancy/control';
import { provisionTenant } from '@/lib/tenancy/provision';
import { parseUtc } from './gate';
import { PLANS, isPlanCode, type BillingInterval, type PlanCode } from './plans';
import { getPlatformSettings, type PlatformSettings } from '@/lib/platform/settings';
import { sendPlatformEmail } from '@/lib/platform/mail';

export class BillingInputError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

export type Quote = { plan: PlanCode; interval: BillingInterval; seats: number; extraSeats: number; amount: number; currency: string };

/** Price of a plan for a period with this many users. Throws BillingInputError. */
export function quote(settings: PlatformSettings, plan: unknown, interval: unknown, seatsInput: unknown): Quote {
  if (!isPlanCode(plan)) throw new BillingInputError('Choose a plan');
  if (interval !== 'month' && interval !== 'year') throw new BillingInputError('Choose monthly or yearly billing');
  const definition = PLANS[plan];
  const seats = seatsInput === undefined || seatsInput === null || seatsInput === ''
    ? definition.includedSeats
    : Math.max(definition.includedSeats, Math.floor(Number(seatsInput)));
  if (!Number.isFinite(seats) || seats > 1000) throw new BillingInputError('Enter a number of users');
  if (definition.maxSeats !== null && seats > definition.maxSeats) {
    throw new BillingInputError(`${definition.name} allows up to ${definition.maxSeats} users`);
  }
  const base = settings.prices[plan][interval];
  if (base === null) throw new BillingInputError(`${definition.name} is not available ${interval === 'month' ? 'monthly' : 'yearly'} - contact us`);
  const extraSeats = seats - definition.includedSeats;
  const seatPrice = settings.seatPrice[interval];
  if (extraSeats > 0 && seatPrice === null) throw new BillingInputError(`Additional users are not available - choose ${definition.includedSeats} users or contact us`);
  const amount = Math.round((base + extraSeats * (seatPrice ?? 0)) * 100) / 100;
  return { plan, interval, seats, extraSeats, amount, currency: settings.currency };
}

const REFERENCE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const newReference = () =>
  `PAY-${Array.from({ length: 7 }, () => REFERENCE_ALPHABET[crypto.randomInt(REFERENCE_ALPHABET.length)]).join('')}`;

/** Inserts a payment with a fresh reference code; returns its id and code. */
export async function insertPayment(
  conn: mysql.Pool | mysql.PoolConnection,
  fields: { kind: 'signup' | 'renewal'; signupRequestId?: number | null; tenantId?: number | null; quote: Quote; createdBy: string },
): Promise<{ id: number; reference: string }> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const reference = newReference();
    try {
      const [result] = await conn.query<mysql.ResultSetHeader>(
        `INSERT INTO manual_payments (reference_code, kind, signup_request_id, tenant_id, plan, billing_interval, seats, amount, currency, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [reference, fields.kind, fields.signupRequestId ?? null, fields.tenantId ?? null, fields.quote.plan, fields.quote.interval,
          fields.quote.seats, fields.quote.amount, fields.quote.currency, fields.createdBy],
      );
      return { id: result.insertId, reference };
    } catch (error) {
      if ((error as { code?: string }).code !== 'ER_DUP_ENTRY') throw error;
    }
  }
  throw new Error('Could not allocate a payment reference');
}

/** `from` plus one month or year, keeping the day where the month allows. */
export function addInterval(from: Date, interval: BillingInterval): Date {
  const result = new Date(from.getTime());
  const day = result.getUTCDate();
  result.setUTCDate(1);
  if (interval === 'month') result.setUTCMonth(result.getUTCMonth() + 1);
  else result.setUTCFullYear(result.getUTCFullYear() + 1);
  const daysInMonth = new Date(Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0)).getUTCDate();
  result.setUTCDate(Math.min(day, daysInMonth));
  return result;
}

export type PaymentRow = {
  id: number;
  reference_code: string;
  kind: 'signup' | 'renewal';
  signup_request_id: number | null;
  tenant_id: number | null;
  plan: PlanCode;
  billing_interval: BillingInterval;
  seats: number;
  amount: string;
  currency: string;
  status: 'awaiting_payment' | 'submitted' | 'processing' | 'confirmed' | 'rejected' | 'cancelled';
  payer_reference: string | null;
  payer_note: string | null;
  submitted_at: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  review_note: string | null;
  period_end: string | null;
  created_by: string;
  created_at: string;
};

const OPEN_STATUSES = ['awaiting_payment', 'submitted'];

// ── renewals (from inside a workspace) ──────────────────────────────────────

export async function getOpenPayment(tenantId: number): Promise<PaymentRow | null> {
  const [rows] = await controlPool().query<(PaymentRow & mysql.RowDataPacket)[]>(
    `SELECT * FROM manual_payments WHERE tenant_id = ? AND kind = 'renewal' AND status IN ('awaiting_payment','submitted','processing')
     ORDER BY id DESC LIMIT 1`,
    [tenantId],
  );
  return rows[0] ?? null;
}

export async function recentPayments(tenantId: number, limit = 10): Promise<PaymentRow[]> {
  const [rows] = await controlPool().query<(PaymentRow & mysql.RowDataPacket)[]>(
    'SELECT * FROM manual_payments WHERE tenant_id = ? ORDER BY id DESC LIMIT ?',
    [tenantId, limit],
  );
  return rows;
}

export async function createRenewalPayment(
  tenant: Tenant,
  request: { plan: unknown; interval: unknown; seats: unknown },
  activeSeats: number,
  actor: string,
): Promise<PaymentRow> {
  const settings = await getPlatformSettings();
  const offer = quote(settings, request.plan, request.interval, request.seats);
  if (offer.seats < activeSeats) {
    throw new BillingInputError(`You have ${activeSeats} active users - choose at least ${activeSeats}, or deactivate users first`);
  }
  const open = await getOpenPayment(tenant.id);
  if (open && open.status !== 'awaiting_payment') {
    throw new BillingInputError('A payment is already being reviewed - you can start a new one once it is confirmed', 409);
  }
  if (open) {
    await controlPool().query("UPDATE manual_payments SET status = 'cancelled' WHERE id = ? AND status = 'awaiting_payment'", [open.id]);
  }
  const { id } = await insertPayment(controlPool(), { kind: 'renewal', tenantId: tenant.id, quote: offer, createdBy: actor });
  await recordControlAudit(tenant.id, actor, 'billing.payment_requested', { paymentId: id, plan: offer.plan, interval: offer.interval, seats: offer.seats, amount: offer.amount });
  return (await getPayment(id))!;
}

export async function getPayment(id: number): Promise<PaymentRow | null> {
  const [rows] = await controlPool().query<(PaymentRow & mysql.RowDataPacket)[]>('SELECT * FROM manual_payments WHERE id = ?', [id]);
  return rows[0] ?? null;
}

const cleanText = (value: unknown, max: number) => String(value ?? '').trim().slice(0, max);

/** The payer says they have paid: their transfer reference goes to review. */
export async function submitPayment(
  scope: { tenantId: number } | { signupRequestId: number },
  paymentId: number,
  payerReference: unknown,
  payerNote: unknown,
): Promise<void> {
  const reference = cleanText(payerReference, 255);
  if (reference.length < 3) throw new BillingInputError('Enter the transaction or receipt number of your payment');
  const [column, value] = 'tenantId' in scope ? ['tenant_id', scope.tenantId] : ['signup_request_id', scope.signupRequestId];
  const [result] = await controlPool().query<mysql.ResultSetHeader>(
    // sql-safe: column is one of two fixed names chosen above
    `UPDATE manual_payments SET status = 'submitted', payer_reference = ?, payer_note = ?, submitted_at = UTC_TIMESTAMP()
      WHERE id = ? AND ${column} = ? AND status IN ('awaiting_payment','submitted')`,
    [reference, cleanText(payerNote, 1000) || null, paymentId, value],
  );
  if (!result.affectedRows) throw new BillingInputError('This payment can no longer be changed', 409);
}

export async function cancelRenewalPayment(tenantId: number, paymentId: number, actor: string): Promise<void> {
  const [result] = await controlPool().query<mysql.ResultSetHeader>(
    "UPDATE manual_payments SET status = 'cancelled' WHERE id = ? AND tenant_id = ? AND status = 'awaiting_payment'",
    [paymentId, tenantId],
  );
  if (!result.affectedRows) throw new BillingInputError('Only a payment that has not been submitted can be cancelled', 409);
  await recordControlAudit(tenantId, actor, 'billing.payment_cancelled', { paymentId });
}

// ── platform console: confirm / reject ──────────────────────────────────────

type SignupRow = {
  id: number;
  status: string;
  company_name: string;
  slug: string;
  admin_name: string;
  admin_email: string;
  admin_username: string;
  password_hash: string | null;
  country: string;
  plan: PlanCode;
  billing_interval: BillingInterval;
  seats: number;
};

export type ConfirmOptions = { paidUntil?: string | null; note?: string | null };

function resolvePaidUntil(override: string | null | undefined, computed: Date): Date {
  if (!override) return computed;
  const parsed = parseUtc(/^\d{4}-\d{2}-\d{2}$/.test(override) ? `${override} 23:59:59` : override);
  if (parsed === null || parsed < Date.now()) throw new BillingInputError('Paid-until must be a future date');
  return new Date(parsed);
}

/**
 * Confirms a payment. For a signup this creates the workspace (the slow
 * part); for a renewal it extends the paid period and applies the plan.
 * Returns the tenant id.
 */
export async function confirmPayment(paymentId: number, options: ConfirmOptions, actor: string): Promise<number> {
  const pool = controlPool();
  const payment = await getPayment(paymentId);
  if (!payment) throw new BillingInputError('Payment not found', 404);
  // Claim it, so a double click cannot provision twice.
  const [claim] = await pool.query<mysql.ResultSetHeader>(
    "UPDATE manual_payments SET status = 'processing' WHERE id = ? AND status IN ('awaiting_payment','submitted')",
    [paymentId],
  );
  if (!claim.affectedRows) throw new BillingInputError(`This payment is already ${payment.status.replace('_', ' ')}`, 409);
  const note = cleanText(options.note, 1000) || null;

  try {
    let tenantId: number;
    let paidUntil: Date;
    if (payment.kind === 'signup') {
      const [[request]] = await pool.query<(SignupRow & mysql.RowDataPacket)[]>('SELECT * FROM signup_requests WHERE id = ?', [payment.signup_request_id]);
      if (!request || !request.password_hash) throw new BillingInputError('The signup request is no longer available', 409);
      await pool.query("UPDATE signup_requests SET status = 'processing' WHERE id = ?", [request.id]);
      paidUntil = resolvePaidUntil(options.paidUntil, addInterval(new Date(), payment.billing_interval));
      const { SIGNUP_COUNTRIES, workspaceHost } = await import('./signup');
      const country = SIGNUP_COUNTRIES[request.country as keyof typeof SIGNUP_COUNTRIES];
      const tenant = await provisionTenant({
        slug: request.slug,
        name: request.company_name,
        hosts: [workspaceHost(request.slug)],
        admin: { name: request.admin_name, username: request.admin_username, email: request.admin_email, passwordHash: request.password_hash },
        adminMustChangePassword: false,
        branch: { name: 'Head Office', country: request.country },
        company: { legalName: request.company_name, timezone: country?.timezone, currency: country?.currency },
        status: 'active',
        plan: payment.plan,
        paidUntil,
        billingInterval: payment.billing_interval,
        extraSeats: Math.max(0, payment.seats - PLANS[payment.plan].includedSeats),
        discardOnFailure: true,
        actor,
      });
      tenantId = tenant.id;
      await pool.query(
        "UPDATE signup_requests SET status = 'approved', tenant_id = ?, password_hash = NULL, review_note = ? WHERE id = ?",
        [tenantId, note, request.id],
      );
      void notifyApproved(request, workspaceHost(request.slug), paidUntil);
    } else {
      const tenant = payment.tenant_id ? await getTenantById(payment.tenant_id) : null;
      if (!tenant) throw new BillingInputError('The workspace no longer exists', 409);
      const currentEnd = parseUtc(tenant.paidUntil);
      // Same terms: the new period follows the current one. A change of plan,
      // period or users starts now (the operator can set another date).
      const sameTerms = tenant.plan === payment.plan && tenant.billingInterval === payment.billing_interval
        && tenant.extraSeats === Math.max(0, payment.seats - PLANS[payment.plan].includedSeats);
      const from = sameTerms && currentEnd && currentEnd > Date.now() ? new Date(currentEnd) : new Date();
      paidUntil = resolvePaidUntil(options.paidUntil, addInterval(from, payment.billing_interval));
      await pool.query(
        `UPDATE tenants SET plan = ?, billing_interval = ?, extra_seats = ?, paid_until = ?, trial_ends_at = NULL,
           status = CASE WHEN status IN ('suspended','cancelled','provisioning') THEN status ELSE 'active' END
         WHERE id = ?`,
        [payment.plan, payment.billing_interval, Math.max(0, payment.seats - PLANS[payment.plan].includedSeats), paidUntil, tenant.id],
      );
      tenantId = tenant.id;
      invalidateTenantCache();
    }
    await pool.query(
      `UPDATE manual_payments SET status = 'confirmed', tenant_id = ?, period_end = ?, reviewed_by = ?, reviewed_at = UTC_TIMESTAMP(), review_note = ?
        WHERE id = ?`,
      [tenantId, paidUntil, actor, note, paymentId],
    );
    await recordControlAudit(tenantId, actor, 'billing.payment_confirmed', {
      paymentId, reference: payment.reference_code, amount: payment.amount, currency: payment.currency, plan: payment.plan, paidUntil: paidUntil.toISOString(),
    });
    return tenantId;
  } catch (error) {
    // Back to where it was, so it can be retried.
    const previous = payment.status === 'awaiting_payment' ? 'awaiting_payment' : 'submitted';
    await pool.query("UPDATE manual_payments SET status = ? WHERE id = ? AND status = 'processing'", [previous, paymentId]).catch(() => {});
    if (payment.signup_request_id) {
      await pool.query(
        "UPDATE signup_requests SET status = ? WHERE id = ? AND status = 'processing'",
        [previous === 'submitted' ? 'payment_submitted' : 'awaiting_payment', payment.signup_request_id],
      ).catch(() => {});
    }
    throw error;
  }
}

export async function rejectPayment(paymentId: number, note: unknown, actor: string): Promise<void> {
  const reason = cleanText(note, 1000);
  if (reason.length < 3) throw new BillingInputError('Give a reason - the company sees it');
  const pool = controlPool();
  const payment = await getPayment(paymentId);
  if (!payment) throw new BillingInputError('Payment not found', 404);
  const [result] = await pool.query<mysql.ResultSetHeader>(
    `UPDATE manual_payments SET status = 'rejected', reviewed_by = ?, reviewed_at = UTC_TIMESTAMP(), review_note = ?
      WHERE id = ? AND status IN ('awaiting_payment','submitted')`,
    [actor, reason, paymentId],
  );
  if (!result.affectedRows) throw new BillingInputError(`This payment is already ${payment.status.replace('_', ' ')}`, 409);
  if (payment.signup_request_id) {
    // Frees the workspace address.
    await pool.query("UPDATE signup_requests SET status = 'rejected', review_note = ?, password_hash = NULL WHERE id = ?", [reason, payment.signup_request_id]);
  }
  await recordControlAudit(payment.tenant_id, actor, 'billing.payment_rejected', { paymentId, reference: payment.reference_code, reason });
}

async function notifyApproved(request: SignupRow, host: string, paidUntil: Date): Promise<void> {
  const loginUrl = `https://${host}/login`;
  await sendPlatformEmail(
    request.admin_email,
    'Your workspace is ready',
    `<p>Hello ${escapeHtml(request.admin_name)},</p>
     <p>Your payment has been confirmed and your workspace for <strong>${escapeHtml(request.company_name)}</strong> is ready.</p>
     <p>Sign in at <a href="${loginUrl}">${loginUrl}</a> with the username <strong>${escapeHtml(request.admin_username)}</strong> and the password you chose.</p>
     <p>Your subscription is paid until ${paidUntil.toISOString().slice(0, 10)}.</p>`,
  );
}

const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]!));

export const isOpenPaymentStatus = (status: string) => OPEN_STATUSES.includes(status);
