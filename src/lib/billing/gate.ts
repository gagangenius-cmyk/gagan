// Whether a workspace's billing state lets a request through. Pure (no
// database): src/proxy.ts calls it with the tenant it already resolved.
//
//  - A feature the plan does not include: 402 on its API routes.
//  - Billing lock (the paid period ended more than GRACE_DAYS ago, or an
//    operator-granted trial ended without a payment): the workspace turns
//    read-only. Everyone can still sign in, read and export their data and
//    renew in Billing; website and Meta leads keep arriving so none are lost.

import { featureForApiPath, planAllows, type Feature } from './plans.ts';

export const GRACE_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

export type BillingSnapshot = {
  plan: string | null;
  trialEndsAt: string | null;
  /** End of the paid period; null when the tenant is not billed. */
  paidUntil: string | null;
};

export type BillingLock = 'trial_ended' | 'subscription_expired';

/** Control-plane DATETIMEs are written and read as UTC. */
export function parseUtc(value: string | null | undefined): number | null {
  if (!value) return null;
  const time = Date.parse(`${value.replace(' ', 'T')}${/[zZ]|[+-]\d\d:?\d\d$/.test(value) ? '' : 'Z'}`);
  return Number.isNaN(time) ? null : time;
}

export function billingLock(snapshot: BillingSnapshot, now = Date.now()): BillingLock | null {
  const paidUntil = parseUtc(snapshot.paidUntil);
  if (paidUntil !== null) {
    return now > paidUntil + GRACE_DAYS * DAY_MS ? 'subscription_expired' : null;
  }
  const trialEnd = parseUtc(snapshot.trialEndsAt);
  return trialEnd !== null && now > trialEnd ? 'trial_ended' : null;
}

export const LOCK_MESSAGES: Record<BillingLock, string> = {
  trial_ended: 'Your free trial has ended. Choose a plan in Billing to keep working - your data is safe and still readable.',
  subscription_expired: 'The paid period of this workspace has ended. Renew in Billing to keep working - your data is safe and still readable.',
};

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

// Writes allowed while locked: signing in and out, password changes,
// renewing, and incoming leads.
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
