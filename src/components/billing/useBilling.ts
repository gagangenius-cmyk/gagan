'use client';

import { useCallback, useEffect, useState } from 'react';
import type { BillingOverview } from '@/lib/billing/entitlements';
import type { BillingInterval } from '@/lib/billing/stripe';
import type { PlanDefinition } from '@/lib/billing/plans';

export type CatalogPrice = {
  interval: BillingInterval;
  available: boolean;
  price: { amount: number | null; currency: string } | null;
  seatPrice: { amount: number | null; currency: string } | null;
};
export type CatalogPlan = PlanDefinition & { prices: CatalogPrice[] };

export type BillingState = BillingOverview & { canManage: boolean; catalog: CatalogPlan[] };

let cached: BillingState | null = null;
let inFlight: Promise<BillingState | null> | null = null;
const listeners = new Set<(state: BillingState | null) => void>();

/** Loads the workspace's billing state (once per page unless forced). */
export function loadBilling(force = false): Promise<BillingState | null> {
  if (!force && cached) return Promise.resolve(cached);
  if (!force && inFlight) return inFlight;
  inFlight = fetch('/api/billing', { credentials: 'same-origin', cache: 'no-store' })
    .then(async (response) => (response.ok ? ((await response.json()) as BillingState) : null))
    .catch(() => null)
    .then((state) => {
      cached = state;
      for (const listener of listeners) listener(state);
      return state;
    })
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}

export function useBilling(): { billing: BillingState | null; reload: () => Promise<BillingState | null> } {
  const [billing, setBilling] = useState<BillingState | null>(cached);
  useEffect(() => {
    listeners.add(setBilling);
    void loadBilling();
    return () => {
      listeners.delete(setBilling);
    };
  }, []);
  const reload = useCallback(() => loadBilling(true), []);
  return { billing, reload };
}

export function formatMoney(amount: number | null | undefined, currency: string | undefined): string {
  if (amount === null || amount === undefined || !currency) return '';
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency: currency.toUpperCase() }).format(amount / 100);
  } catch {
    return `${(amount / 100).toFixed(2)} ${currency.toUpperCase()}`;
  }
}

/** Whole days until a UTC 'YYYY-MM-DD HH:MM:SS' moment (negative once past). */
export function daysUntil(utc: string | null | undefined): number | null {
  if (!utc) return null;
  const time = Date.parse(`${utc.replace(' ', 'T')}${/[zZ]$/.test(utc) ? '' : 'Z'}`);
  if (Number.isNaN(time)) return null;
  return Math.ceil((time - Date.now()) / (24 * 60 * 60 * 1000));
}
