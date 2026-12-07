'use client';

import { useCallback, useEffect, useState } from 'react';
import type { BillingOverview } from '@/lib/billing/entitlements';
import type { BillingInterval, PlanDefinition } from '@/lib/billing/plans';

/** Price per period; null = not offered for that period. */
export type CatalogPlan = PlanDefinition & { prices: Record<BillingInterval, number | null> };

export type BillingPayment = {
  id: number;
  reference: string;
  kind: 'signup' | 'renewal';
  plan: string;
  interval: BillingInterval;
  seats: number;
  amount: number;
  currency: string;
  status: 'awaiting_payment' | 'submitted' | 'processing' | 'confirmed' | 'rejected' | 'cancelled';
  payerReference: string | null;
  submittedAt: string | null;
  reviewedAt: string | null;
  reviewNote: string | null;
  periodEnd: string | null;
  createdAt: string;
};

export type BillingState = BillingOverview & {
  canManage: boolean;
  catalog: CatalogPlan[];
  currency?: string;
  seatPrice?: Record<BillingInterval, number | null>;
  openPayment: BillingPayment | null;
  payments: BillingPayment[];
  paymentInstructions: string;
};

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

/** Formats a decimal amount (e.g. 149.5) in a currency. */
export function formatMoney(amount: number | string | null | undefined, currency: string | undefined): string {
  if (amount === null || amount === undefined || amount === '' || !currency) return '';
  const value = Number(amount);
  if (!Number.isFinite(value)) return '';
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency: currency.toUpperCase() }).format(value);
  } catch {
    return `${value.toFixed(2)} ${currency.toUpperCase()}`;
  }
}

export function formatDate(utc: string | null | undefined): string {
  if (!utc) return '';
  const time = Date.parse(`${utc.replace(' ', 'T')}${/[zZ]|[+-]\d\d:?\d\d$/.test(utc) ? '' : 'Z'}`);
  return Number.isNaN(time) ? '' : new Date(time).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

/** Whole days until a UTC 'YYYY-MM-DD HH:MM:SS' moment (negative once past). */
export function daysUntil(utc: string | null | undefined): number | null {
  if (!utc) return null;
  const time = Date.parse(`${utc.replace(' ', 'T')}${/[zZ]$/.test(utc) ? '' : 'Z'}`);
  if (Number.isNaN(time)) return null;
  return Math.ceil((time - Date.now()) / (24 * 60 * 60 * 1000));
}
