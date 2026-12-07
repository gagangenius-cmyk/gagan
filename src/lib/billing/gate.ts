// Whether a workspace's billing state lets a request through. Pure (no
// database): src/proxy.ts calls it with the tenant it already resolved.
//
//  - A feature the plan does not include: 402 on its API routes.
//  - Billing lock (trial over without a plan, payment overdue beyond the
//    grace period, subscription ended): the workspace turns read-only.
//    Everyone can still sign in, read and export their data, and buy or fix
//    a plan; website and Meta leads keep arriving so none are lost.

import { featureForApiPath, planAllows, type Feature } from './plans.ts';

export const PAST_DUE_GRACE_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

export type BillingSnapshot = {
  plan: string | null;
  trialEndsAt: string | null;
  pastDueSince: string | null;
  /** Stripe's subscription status as last seen; null when never subscribed. */
  stripeStatus: string | null;
};

export type BillingLock = 'trial_ended' | 'payment_overdue' | 'subscription_ended';

/** Control-plane DATETIMEs are written and read as UTC. */
export function parseUtc(value: string | null | undefined): number | null {
  if (!value) return null;
  const time = Date.parse(`${value.replace(' ', 'T')}${/[zZ]|[+-]\d\d:?\d\d$/.test(value) ? '' : 'Z'}`);
  return Number.isNaN(time) ? null : time;
}

export function billingLock(snapshot: BillingSnapshot, now = Date.now()): BillingLock | null {
  switch (snapshot.stripeStatus) {
    case 'active':
    case 'trialing':
      return null;
    case 'past_due':
    case 'unpaid': {
      const since = parseUtc(snapshot.pastDueSince) ?? now;
      return now - since > PAST_DUE_GRACE_DAYS * DAY_MS ? 'payment_overdue' : null;
    }
    case 'canceled':
    case 'incomplete_expired':
    case 'paused':
      return 'subscription_ended';
    default: {
      // Never subscribed (or the first payment is still being made).
      const trialEnd = parseUtc(snapshot.trialEndsAt);
      return trialEnd !== null && now > trialEnd ? 'trial_ended' : null;
    }
  }
}

export const LOCK_MESSAGES: Record<BillingLock, string> = {
  trial_ended: 'Your free trial has ended. Choose a plan in Billing to keep working - your data is safe and still readable.',
  payment_overdue: 'Payment for this workspace is overdue. Update your payment method in Billing to keep working - your data is safe and still readable.',
  subscription_ended: 'This workspace has no active subscription. Choose a plan in Billing to keep working - your data is safe and still readable.',
};

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

// Writes allowed while locked: signing in and out, password changes, paying,
// and incoming leads.
const WRITABLE_WHILE_LOCKED = [
  '/api/auth/',
  '/api/client-portal-auth/',
  '/api/profile/change-password',
  '/api/billing/',
  '/api/web-to-leads',
  '/api/pop-to-leads',
  '/api/live-chat-leads',
  '/api/lead-intake',
  '/api/webhooks/meta',
  '/api/csp-report',
  '/api/client-error-report',
];

const writableWhileLocked = (pathname: string) =>
  WRITABLE_WHILE_LOCKED.some((prefix) =>
    prefix.endsWith('/') ? pathname.startsWith(prefix) : pathname === prefix || pathname.startsWith(`${prefix}/`));

export type GateDecision =
  | { allowed: true }
  | { allowed: false; status: 402; code: 'plan_upgrade_required'; feature: Feature; message: string }
  | { allowed: false; status: 402; code: 'billing_locked'; lock: BillingLock; message: string };

export function billingGate(snapshot: BillingSnapshot, method: string, pathname: string, now = Date.now()): GateDecision {
  const feature = featureForApiPath(pathname);
  if (feature && !planAllows(snapshot.plan, feature)) {
    return {
      allowed: false,
      status: 402,
      code: 'plan_upgrade_required',
      feature,
      message: 'This feature is not included in your plan. An administrator can upgrade in Billing.',
    };
  }
  if (!READ_METHODS.has(method.toUpperCase()) && !writableWhileLocked(pathname)) {
    const lock = billingLock(snapshot, now);
    if (lock) return { allowed: false, status: 402, code: 'billing_locked', lock, message: LOCK_MESSAGES[lock] };
  }
  return { allowed: true };
}
