// What the current workspace's plan allows, and the seat / branch limits.
//
// Seats are active employees (crm_employee.status = 1). A workspace may have
// as many active users as it paid for: the plan's included users plus the
// extra users bought with the last confirmed payment (never past the plan's
// maximum). Limits only stop adding: a company over its limit (after a
// downgrade, say) keeps every user it has.

import { NextResponse } from 'next/server';
import { QueryTypes } from 'sequelize';
import { sequelize } from '@/lib/sequelize';
import { isMultiTenant } from '@/lib/tenancy/host';
import { currentTenant } from '@/lib/tenancy/context';
import { getTenantById, type Tenant } from '@/lib/tenancy/control';
import { billingLock, GRACE_DAYS, type BillingLock } from './gate';
import { planDefinition, FEATURES, type BillingInterval, type Feature, type PlanDefinition } from './plans';

export type Limits = { seats: number | null; branches: number | null };

/** The limits for a tenant; null = unlimited. */
export function limitsFor(tenant: Pick<Tenant, 'plan' | 'extraSeats'>): Limits {
  const plan = planDefinition(tenant.plan);
  if (!plan) {
    // No plan: operator-managed. An unknown plan code falls back to Starter's limits.
    return tenant.plan ? { seats: 3, branches: 1 } : { seats: null, branches: null };
  }
  const paid = plan.includedSeats + Math.max(0, tenant.extraSeats || 0);
  return { seats: plan.maxSeats === null ? paid : Math.min(paid, plan.maxSeats), branches: plan.maxBranches };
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
      `Your plan allows ${seats} active user${seats === 1 ? '' : 's'}. Deactivate a user, or add users in Billing.`,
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

export type BillingOverview = {
  /** Billing applies to this workspace (multi-tenant mode). */
  enabled: boolean;
  plan: PlanDefinition | null;
  /** Operator-managed workspace (no plan): every feature, no limits, nothing to pay here. */
  managed: boolean;
  features: Record<Feature, boolean>;
  status: Tenant['status'] | null;
  trialEndsAt: string | null;
  paidUntil: string | null;
  billingInterval: BillingInterval | null;
  /** Paid users (included + extra). */
  paidSeats: number | null;
  graceDays: number;
  lock: BillingLock | null;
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
      paidUntil: null, billingInterval: null, paidSeats: null, graceDays: GRACE_DAYS, lock: null,
      usage: { seats, branches }, limits: { seats: null, branches: null },
    };
  }
  // Fresh from the control plane, not the 60-second host cache: this is the
  // screen people look at right after a payment is confirmed.
  const scoped = await currentTenant();
  const tenant = (await getTenantById(scoped.id)) ?? scoped;
  const plan = planDefinition(tenant.plan);
  const limits = limitsFor(tenant);
  return {
    enabled: true,
    plan,
    managed: !tenant.plan,
    features: allFeatures((feature) => !tenant.plan || (plan?.features.includes(feature) ?? false)),
    status: tenant.status,
    trialEndsAt: tenant.trialEndsAt,
    paidUntil: tenant.paidUntil,
    billingInterval: tenant.billingInterval,
    paidSeats: plan ? limits.seats : null,
    graceDays: GRACE_DAYS,
    lock: billingLock(tenant),
    usage: { seats, branches },
    limits,
  };
}
