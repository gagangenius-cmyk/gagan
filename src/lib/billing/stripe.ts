// Stripe client and the price IDs that make up each plan.
//
// Billing runs only in multi-tenant mode with STRIPE_SECRET_KEY set. Prices
// are created in the Stripe dashboard (one Product per plan, a monthly and a
// yearly recurring Price each, plus a per-seat Product with a monthly and a
// yearly Price) and named here by env var:
//
//   STRIPE_PRICE_STARTER_MONTHLY / _YEARLY
//   STRIPE_PRICE_PRO_MONTHLY / _YEARLY
//   STRIPE_PRICE_ENTERPRISE_MONTHLY / _YEARLY   (optional: sold by contract)
//   STRIPE_PRICE_SEAT_MONTHLY / _YEARLY         (each user beyond the plan's included seats)

import Stripe from 'stripe';
import { isMultiTenant } from '@/lib/tenancy/host';
import { PLAN_CODES, type PlanCode } from './plans';

export type BillingInterval = 'month' | 'year';
export const BILLING_INTERVALS: readonly BillingInterval[] = ['month', 'year'];

export const billingEnabled = (): boolean => isMultiTenant() && Boolean(process.env.STRIPE_SECRET_KEY);

declare global {
  var __dmStripe: Stripe | undefined;
}

export function stripe(): Stripe {
  if (globalThis.__dmStripe) return globalThis.__dmStripe;
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) throw new Error('STRIPE_SECRET_KEY is not set');
  const config: Stripe.StripeConfig = { maxNetworkRetries: 2, timeout: 20_000, appInfo: { name: 'crm-billing' } };
  // Local testing against a stand-in API server. Never honoured in production.
  const override = process.env.STRIPE_API_BASE;
  if (override && process.env.NODE_ENV !== 'production') {
    const url = new URL(override);
    config.host = url.hostname;
    config.port = url.port || (url.protocol === 'https:' ? 443 : 80);
    config.protocol = url.protocol === 'https:' ? 'https' : 'http';
  }
  globalThis.__dmStripe = new Stripe(key, config);
  return globalThis.__dmStripe;
}

const envSuffix = (interval: BillingInterval) => (interval === 'month' ? 'MONTHLY' : 'YEARLY');
const priceEnv = (name: string) => (process.env[name] || '').trim() || null;

export const planPriceId = (plan: PlanCode, interval: BillingInterval): string | null =>
  priceEnv(`STRIPE_PRICE_${plan.toUpperCase()}_${envSuffix(interval)}`);

export const seatPriceId = (interval: BillingInterval): string | null =>
  priceEnv(`STRIPE_PRICE_SEAT_${envSuffix(interval)}`);

/** Which plan (and interval) a Stripe price ID belongs to, if any. */
export function planForPrice(priceId: string): { plan: PlanCode; interval: BillingInterval } | null {
  for (const plan of PLAN_CODES) {
    for (const interval of BILLING_INTERVALS) {
      if (planPriceId(plan, interval) === priceId) return { plan, interval };
    }
  }
  return null;
}

export const isSeatPrice = (priceId: string): boolean =>
  BILLING_INTERVALS.some((interval) => seatPriceId(interval) === priceId);

declare global {
  var __dmStripePriceCache: Map<string, { amount: number | null; currency: string; expires: number }> | undefined;
}
const priceCache = (globalThis.__dmStripePriceCache ??= new Map());

/** Display amount of a price (cached an hour); null when it cannot be read. */
export async function priceAmount(priceId: string): Promise<{ amount: number | null; currency: string } | null> {
  const hit = priceCache.get(priceId);
  if (hit && hit.expires > Date.now()) return { amount: hit.amount, currency: hit.currency };
  try {
    const price = await stripe().prices.retrieve(priceId);
    const entry = { amount: price.unit_amount, currency: price.currency, expires: Date.now() + 60 * 60 * 1000 };
    priceCache.set(priceId, entry);
    return { amount: entry.amount, currency: entry.currency };
  } catch (error) {
    console.error(`Stripe price ${priceId} could not be read:`, error instanceof Error ? error.message : error);
    return null;
  }
}
