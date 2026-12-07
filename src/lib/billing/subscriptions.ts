// The control plane's copy of each tenant's Stripe subscription. Stripe is
// the source of truth: every change is read back from Stripe (never taken
// from a webhook payload as-is, so events arriving late or out of order
// cannot roll the state back) and mirrored here and onto the tenant.

import type Stripe from 'stripe';
import type mysql from 'mysql2/promise';
import { controlPool, getTenantById, invalidateTenantCache, recordControlAudit, type Tenant, type TenantStatus } from '@/lib/tenancy/control';
import { planForPrice, isSeatPrice, stripe, type BillingInterval } from './stripe';

export type SubscriptionRow = {
  tenant_id: number;
  stripe_customer_id: string;
  stripe_subscription_id: string | null;
  stripe_status: string | null;
  plan: string | null;
  billing_interval: BillingInterval | null;
  extra_seats: number;
  current_period_end: string | null;
  cancel_at_period_end: number;
  billing_email: string | null;
};

export async function getSubscriptionRow(tenantId: number): Promise<SubscriptionRow | null> {
  const [rows] = await controlPool().query<(SubscriptionRow & mysql.RowDataPacket)[]>(
    'SELECT * FROM tenant_subscriptions WHERE tenant_id = ? LIMIT 1',
    [tenantId],
  );
  return rows[0] ?? null;
}

/** Statuses under which the tenant holds a paid (or paid-trial) subscription. */
export const LIVE_SUBSCRIPTION_STATUSES = new Set(['trialing', 'active', 'past_due', 'unpaid']);

/** The tenant's Stripe customer, created on first use. */
export async function ensureStripeCustomer(tenant: Tenant, contact: { email: string; name: string }): Promise<string> {
  const existing = await getSubscriptionRow(tenant.id);
  if (existing) return existing.stripe_customer_id;
  const customer = await stripe().customers.create(
    {
      email: contact.email || undefined,
      name: contact.name || tenant.name,
      metadata: { tenant_id: String(tenant.id), tenant_slug: tenant.slug },
    },
    // Two admins clicking "choose plan" at once still get one customer.
    { idempotencyKey: `tenant-customer-${tenant.id}` },
  );
  await controlPool().query(
    `INSERT INTO tenant_subscriptions (tenant_id, stripe_customer_id, billing_email) VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE tenant_id = tenant_id`,
    [tenant.id, customer.id, contact.email || null],
  );
  await recordControlAudit(tenant.id, 'billing', 'billing.customer_created', { customer: customer.id });
  return (await getSubscriptionRow(tenant.id))!.stripe_customer_id;
}

const toDate = (unixSeconds: number | null | undefined) =>
  unixSeconds ? new Date(unixSeconds * 1000) : null;

const customerIdOf = (customer: string | Stripe.Customer | Stripe.DeletedCustomer) =>
  typeof customer === 'string' ? customer : customer.id;

/** Tenant status that follows from Stripe's subscription status. */
function tenantStatusFor(stripeStatus: string): TenantStatus | null {
  switch (stripeStatus) {
    case 'trialing':
      return 'trialing';
    case 'active':
      return 'active';
    case 'past_due':
    case 'unpaid':
    case 'canceled':
    case 'incomplete_expired':
    case 'paused':
      // Still servable: the billing gate makes the workspace read-only so
      // the company can sign in and pay. Operators suspend or cancel by hand.
      return 'past_due';
    default:
      return null; // incomplete: first payment still in progress - leave as is
  }
}

export class SubscriptionMismatchError extends Error {}

/**
 * Reads the subscription from Stripe and mirrors it. Returns the tenant it
 * belongs to, or null when it is not one of ours (no tenant_id metadata).
 */
export async function syncSubscription(subscriptionId: string, source: string): Promise<number | null> {
  const subscription = await stripe().subscriptions.retrieve(subscriptionId);
  const tenantId = Number(subscription.metadata?.tenant_id);
  if (!Number.isInteger(tenantId) || tenantId <= 0) return null;

  const tenant = await getTenantById(tenantId);
  if (!tenant) throw new SubscriptionMismatchError(`Subscription ${subscription.id} names unknown tenant ${tenantId}`);

  const customerId = customerIdOf(subscription.customer);
  const row = await getSubscriptionRow(tenantId);
  // Metadata is ours, but the customer is the binding check: a subscription
  // can only update the tenant whose customer it was created for.
  if (row && row.stripe_customer_id !== customerId) {
    throw new SubscriptionMismatchError(`Subscription ${subscription.id} belongs to customer ${customerId}, not tenant ${tenantId}'s`);
  }
  // A newer subscription of the same tenant wins; a stale one (for example the
  // old one being cancelled after a re-subscribe) must not overwrite it.
  if (row?.stripe_subscription_id && row.stripe_subscription_id !== subscription.id && LIVE_SUBSCRIPTION_STATUSES.has(row.stripe_status || '')
      && !LIVE_SUBSCRIPTION_STATUSES.has(subscription.status)) {
    return tenantId;
  }

  let plan: string | null = null;
  let interval: BillingInterval | null = null;
  let extraSeats = 0;
  for (const item of subscription.items.data) {
    const priceId = item.price.id;
    const planPrice = planForPrice(priceId);
    if (planPrice) {
      plan = planPrice.plan;
      interval = planPrice.interval;
    } else if (isSeatPrice(priceId)) {
      extraSeats += item.quantity ?? 0;
    }
  }
  const periodEnd = subscription.items.data.reduce<number | null>(
    (latest, item) => (item.current_period_end && (!latest || item.current_period_end > latest) ? item.current_period_end : latest),
    null,
  );

  const pool = controlPool();
  await pool.query(
    `INSERT INTO tenant_subscriptions
       (tenant_id, stripe_customer_id, stripe_subscription_id, stripe_status, plan, billing_interval, extra_seats,
        current_period_end, cancel_at_period_end, last_event_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP())
     ON DUPLICATE KEY UPDATE
       stripe_subscription_id = VALUES(stripe_subscription_id), stripe_status = VALUES(stripe_status),
       plan = COALESCE(VALUES(plan), plan), billing_interval = COALESCE(VALUES(billing_interval), billing_interval),
       extra_seats = VALUES(extra_seats), current_period_end = VALUES(current_period_end),
       cancel_at_period_end = VALUES(cancel_at_period_end), last_event_at = VALUES(last_event_at)`,
    [tenantId, customerId, subscription.id, subscription.status, plan, interval, extraSeats,
      toDate(periodEnd), subscription.cancel_at_period_end ? 1 : 0],
  );

  // The tenant row: plan, lifecycle status (never overriding an operator's
  // suspension), trial end and when payment first went overdue.
  const operatorHeld = tenant.status === 'suspended' || tenant.status === 'cancelled' || tenant.status === 'provisioning';
  const nextStatus = operatorHeld ? null : tenantStatusFor(subscription.status);
  const overdue = subscription.status === 'past_due' || subscription.status === 'unpaid';
  await pool.query(
    `UPDATE tenants SET
       plan = COALESCE(?, plan),
       status = COALESCE(?, status),
       trial_ends_at = CASE WHEN ? IS NOT NULL THEN ? ELSE trial_ends_at END,
       past_due_since = CASE WHEN ? THEN COALESCE(past_due_since, UTC_TIMESTAMP()) ELSE NULL END
     WHERE id = ?`,
    [plan, nextStatus, toDate(subscription.trial_end), toDate(subscription.trial_end), overdue ? 1 : 0, tenantId],
  );
  invalidateTenantCache();
  await recordControlAudit(tenantId, 'stripe', 'billing.subscription_synced', {
    source, subscription: subscription.id, status: subscription.status, plan, extraSeats,
  });
  return tenantId;
}
