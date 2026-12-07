// What the current workspace's plan allows, and the seat / branch limits.
//
// Seats are active employees (crm_employee.status = 1). With a subscription,
// users beyond the plan's included seats are billed per seat (up to the
// plan's maximum); during a trial without one, the included seats are the
// limit. Limits only stop adding: a company over its limit (after a
// downgrade, say) keeps every user it has.

import { NextResponse } from 'next/server';
import { QueryTypes } from 'sequelize';
import { sequelize } from '@/lib/sequelize';
import { isMultiTenant } from '@/lib/tenancy/host';
import { currentTenant, inCurrentTenant } from '@/lib/tenancy/context';
import { controlPool, getTenantById, recordControlAudit, type Tenant } from '@/lib/tenancy/control';
import { billingLock, type BillingLock } from './gate';
import { planDefinition, FEATURES, type Feature, type PlanDefinition } from './plans';
import { billingEnabled, seatPriceId, stripe } from './stripe';
import { getSubscriptionRow, LIVE_SUBSCRIPTION_STATUSES, type SubscriptionRow } from './subscriptions';

export type Limits = { seats: number | null; branches: number | null };

/** The limits for a tenant; null = unlimited. */
export function limitsFor(tenant: Pick<Tenant, 'plan' | 'stripeStatus'>): Limits {
  const plan = planDefinition(tenant.plan);
  if (!plan) {
    // No plan: operator-managed. An unknown plan code falls back to Starter's limits.
    return tenant.plan ? { seats: 3, branches: 1 } : { seats: null, branches: null };
  }
  const subscribed = LIVE_SUBSCRIPTION_STATUSES.has(tenant.stripeStatus || '');
  return { seats: subscribed ? plan.maxSeats : plan.includedSeats, branches: plan.maxBranches };
}

export async function countActiveSeats(): Promise<number> {
  const [row] = await sequelize.query<{ total: number }>(
    'SELECT COUNT(*) AS total FROM crm_employee WHERE status = 1',
    { type: QueryTypes.SELECT },
  );
  return Number(row?.total) || 0;
}

export async function countActiveBranches(): Promise<number> {
  const [row] = await sequelize.query<{ total: number }>(
    'SELECT COUNT(*) AS total FROM crm_branch WHERE status = 1',
    { type: QueryTypes.SELECT },
  );
  return Number(row?.total) || 0;
}

export class PlanLimitError extends Error {
  readonly code = 'plan_limit_reached';
}

/** Turns a PlanLimitError into its 402 response; null for any other error. */
export function planLimitResponse(error: unknown): NextResponse | null {
  if (!(error instanceof PlanLimitError)) return null;
  return NextResponse.json({ error: error.message, code: error.code }, { status: 402 });
}

/**
 * Throws PlanLimitError when making these employees active would go past the
 * seat limit. `activating`: ids about to become active (those already active
 * are not counted twice), or a number of new active employees.
 */
export async function assertSeatCapacity(activating: number[] | number): Promise<void> {
  if (!isMultiTenant()) return;
  const { seats } = limitsFor(await currentTenant());
  if (seats === null) return;

  let total: number;
  if (typeof activating === 'number') {
    if (activating <= 0) return;
    total = (await countActiveSeats()) + activating;
  } else {
    const ids = [...new Set(activating.filter((id) => Number.isInteger(id) && id > 0))];
    if (!ids.length) return;
    const [row] = await sequelize.query<{ total: number }>(
      'SELECT COUNT(*) AS total FROM crm_employee WHERE status = 1 AND id NOT IN (:ids)',
      { replacements: { ids }, type: QueryTypes.SELECT },
    );
    total = (Number(row?.total) || 0) + ids.length;
  }
  if (total > seats) {
    throw new PlanLimitError(
      `Your plan allows ${seats} active user${seats === 1 ? '' : 's'}. Deactivate a user or upgrade in Billing to add more.`,
    );
  }
}

export async function assertBranchCapacity(adding = 1): Promise<void> {
  if (!isMultiTenant() || adding <= 0) return;
  const { branches } = limitsFor(await currentTenant());
  if (branches === null) return;
  if ((await countActiveBranches()) + adding > branches) {
    throw new PlanLimitError(
      `Your plan allows ${branches} active branch${branches === 1 ? '' : 'es'}. Upgrade in Billing to add more.`,
    );
  }
}

/**
 * Brings the subscription's seat line item in line with the active users
 * (prorated). Safe to call any time; does nothing without a live
 * subscription or when the count already matches.
 */
export async function syncSeats(): Promise<{ changed: boolean; extraSeats?: number }> {
  if (!billingEnabled()) return { changed: false };
  const tenant = await currentTenant();
  const plan = planDefinition(tenant.plan);
  const row = await getSubscriptionRow(tenant.id);
  if (!plan || !row?.stripe_subscription_id || !LIVE_SUBSCRIPTION_STATUSES.has(row.stripe_status || '') || !row.billing_interval) {
    return { changed: false };
  }
  const wanted = Math.max(0, (await countActiveSeats()) - plan.includedSeats);
  if (wanted === row.extra_seats) return { changed: false, extraSeats: wanted };

  const seatPrice = seatPriceId(row.billing_interval);
  if (!seatPrice) {
    console.error(`Seat price for ${row.billing_interval}ly billing is not configured; ${tenant.slug} not updated`);
    return { changed: false };
  }
  const subscription = await stripe().subscriptions.retrieve(row.stripe_subscription_id);
  const seatItem = subscription.items.data.find((item) => item.price.id === seatPrice);
  const items = seatItem
    ? [wanted === 0 ? { id: seatItem.id, deleted: true } : { id: seatItem.id, quantity: wanted }]
    : wanted > 0 ? [{ price: seatPrice, quantity: wanted }] : [];
  if (!items.length) return { changed: false, extraSeats: wanted };

  await stripe().subscriptions.update(row.stripe_subscription_id, { items, proration_behavior: 'create_prorations' });
  // The webhook mirrors the result too; recording it now keeps a burst of
  // changes from sending the same update twice.
  await controlPool().query('UPDATE tenant_subscriptions SET extra_seats = ? WHERE tenant_id = ?', [wanted, tenant.id]);
  await recordControlAudit(tenant.id, 'billing', 'billing.seats_synced', { from: row.extra_seats, to: wanted });
  return { changed: true, extraSeats: wanted };
}

/** Fire-and-forget seat sync after users were added, (de)activated or removed. */
export function requestSeatSync(): void {
  if (!billingEnabled()) return;
  inCurrentTenant(syncSeats).catch((error) => console.error('Seat sync failed:', error));
}

export type BillingOverview = {
  enabled: boolean;
  plan: PlanDefinition | null;
  /** Operator-managed workspace (no plan): every feature, no limits, no self-serve billing. */
  managed: boolean;
  features: Record<Feature, boolean>;
  status: Tenant['status'] | null;
  trialEndsAt: string | null;
  lock: BillingLock | null;
  pastDueSince: string | null;
  subscription: Pick<SubscriptionRow, 'stripe_status' | 'billing_interval' | 'extra_seats' | 'current_period_end' | 'cancel_at_period_end'> | null;
  hasCustomer: boolean;
  usage: { seats: number; branches: number };
  limits: Limits;
};

const allFeatures = (allowed: (feature: Feature) => boolean) =>
  Object.fromEntries((Object.keys(FEATURES) as Feature[]).map((feature) => [feature, allowed(feature)])) as Record<Feature, boolean>;

export async function getBillingOverview(): Promise<BillingOverview> {
  const [seats, branches] = await Promise.all([countActiveSeats(), countActiveBranches()]);
  if (!isMultiTenant()) {
    return {
      enabled: false, plan: null, managed: true, features: allFeatures(() => true), status: null, trialEndsAt: null,
      lock: null, pastDueSince: null, subscription: null, hasCustomer: false,
      usage: { seats, branches }, limits: { seats: null, branches: null },
    };
  }
  // Fresh from the control plane, not the 60-second host cache: this is the
  // screen people look at right after paying.
  const scoped = await currentTenant();
  const tenant = (await getTenantById(scoped.id)) ?? scoped;
  const plan = planDefinition(tenant.plan);
  const row = await getSubscriptionRow(tenant.id);
  return {
    enabled: billingEnabled(),
    plan,
    managed: !tenant.plan,
    features: allFeatures((feature) => !tenant.plan || (plan?.features.includes(feature) ?? false)),
    status: tenant.status,
    trialEndsAt: tenant.trialEndsAt,
    lock: billingLock(tenant),
    pastDueSince: tenant.pastDueSince,
    subscription: row?.stripe_subscription_id
      ? {
          stripe_status: row.stripe_status,
          billing_interval: row.billing_interval,
          extra_seats: row.extra_seats,
          current_period_end: row.current_period_end,
          cancel_at_period_end: row.cancel_at_period_end,
        }
      : null,
    hasCustomer: Boolean(row),
    usage: { seats, branches },
    limits: limitsFor(tenant),
  };
}
