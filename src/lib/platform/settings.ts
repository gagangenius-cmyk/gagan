// Platform-wide settings in the control plane (platform_settings), edited by
// platform admins: how to pay, in which currency, and the price of each plan.

import type mysql from 'mysql2/promise';
import { controlPool } from '@/lib/tenancy/control';
import { PLAN_CODES, type PlanCode } from '@/lib/billing/plans';

export type Interval = 'month' | 'year';
export type PriceTable = Record<PlanCode, Record<Interval, number | null>>;

export type PlatformSettings = {
  /** Shown to companies with the amount and reference to pay (bank details etc.). */
  paymentInstructions: string;
  currency: string;
  prices: PriceTable;
  /** Price per user beyond a plan's included seats, per period. */
  seatPrice: Record<Interval, number | null>;
};

const INTERVALS: Interval[] = ['month', 'year'];
const priceKey = (plan: PlanCode, interval: Interval) => `price.${plan}.${interval}`;
const seatKey = (interval: Interval) => `price.seat.${interval}`;

declare global {
  var __dmPlatformSettingsCache: { value: PlatformSettings; expires: number } | undefined;
}

const toAmount = (raw: string | null | undefined): number | null => {
  if (raw === null || raw === undefined || raw === '') return null;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? Math.round(value * 100) / 100 : null;
};

export async function getPlatformSettings(): Promise<PlatformSettings> {
  const cached = globalThis.__dmPlatformSettingsCache;
  if (cached && cached.expires > Date.now()) return cached.value;
  const [rows] = await controlPool().query<mysql.RowDataPacket[]>('SELECT setting_key, setting_value FROM platform_settings');
  const map = new Map<string, string | null>(rows.map((row) => [String(row.setting_key), row.setting_value as string | null]));
  const prices = Object.fromEntries(PLAN_CODES.map((plan) => [
    plan,
    Object.fromEntries(INTERVALS.map((interval) => [interval, toAmount(map.get(priceKey(plan, interval)))])),
  ])) as PriceTable;
  const value: PlatformSettings = {
    paymentInstructions: map.get('payment.instructions') || '',
    currency: (map.get('payment.currency') || 'USD').toUpperCase(),
    prices,
    seatPrice: { month: toAmount(map.get(seatKey('month'))), year: toAmount(map.get(seatKey('year'))) },
  };
  globalThis.__dmPlatformSettingsCache = { value, expires: Date.now() + 30_000 };
  return value;
}

export class PlatformSettingsError extends Error {}

export async function updatePlatformSettings(input: Partial<PlatformSettings>, actor: string): Promise<PlatformSettings> {
  const changes: Array<[string, string | null]> = [];
  if (input.paymentInstructions !== undefined) {
    const text = String(input.paymentInstructions).trim();
    if (text.length > 4000) throw new PlatformSettingsError('Payment instructions are too long (4000 characters at most)');
    changes.push(['payment.instructions', text]);
  }
  if (input.currency !== undefined) {
    const currency = String(input.currency).trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) throw new PlatformSettingsError('Currency must be a 3-letter code such as AED or USD');
    changes.push(['payment.currency', currency]);
  }
  const amount = (raw: unknown, label: string): string | null => {
    if (raw === null || raw === '' || raw === undefined) return null;
    const value = Number(raw);
    if (!Number.isFinite(value) || value < 0 || value > 10_000_000) throw new PlatformSettingsError(`${label} must be a positive amount`);
    return (Math.round(value * 100) / 100).toFixed(2);
  };
  if (input.prices) {
    for (const plan of PLAN_CODES) {
      for (const interval of INTERVALS) {
        const raw = input.prices[plan]?.[interval];
        if (raw !== undefined) changes.push([priceKey(plan, interval), amount(raw, `${plan} ${interval} price`)]);
      }
    }
  }
  if (input.seatPrice) {
    for (const interval of INTERVALS) {
      const raw = input.seatPrice[interval];
      if (raw !== undefined) changes.push([seatKey(interval), amount(raw, `Seat ${interval} price`)]);
    }
  }
  for (const [key, value] of changes) {
    await controlPool().query(
      `INSERT INTO platform_settings (setting_key, setting_value, updated_by) VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value), updated_by = VALUES(updated_by)`,
      [key, value, actor],
    );
  }
  globalThis.__dmPlatformSettingsCache = undefined;
  return getPlatformSettings();
}
