'use client';

import Link from 'next/link';
import { AlertTriangle, Clock, Lock } from 'lucide-react';
import { LOCK_MESSAGES } from '@/lib/billing/gate';
import { FEATURES, type Feature } from '@/lib/billing/plans';
import { daysUntil, formatDate, type BillingState } from './useBilling';

/** Banner across the top of every admin page: renewal due, paid period ended, read-only. */
export function BillingBanner({ billing }: { billing: BillingState | null }) {
  if (!billing?.enabled || billing.managed) return null;
  const billingLink = billing.canManage ? (
    <Link href="/admin/billing" className="font-semibold underline underline-offset-2">Open Billing</Link>
  ) : (
    <span>Ask an administrator to open Billing.</span>
  );

  if (billing.lock) {
    return (
      <div role="alert" className="flex items-start gap-2 border-b border-red-200 bg-red-50 px-6 py-2.5 text-sm text-red-800">
        <Lock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
        <p>{LOCK_MESSAGES[billing.lock]} {billingLink}</p>
      </div>
    );
  }
  const renewSoon = (days: number) => (days <= 0 ? 'today' : `in ${days} day${days === 1 ? '' : 's'}`);
  if (billing.paidUntil) {
    const days = daysUntil(billing.paidUntil);
    if (days !== null && days < 0) {
      const left = billing.graceDays + days;
      return (
        <div role="status" className="flex items-start gap-2 border-b border-amber-200 bg-amber-50 px-6 py-2.5 text-sm text-amber-900">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          <p>
            The paid period of this workspace has ended. Renew {left <= 0 ? 'today' : `within ${left} day${left === 1 ? '' : 's'}`} to keep
            working - after that the workspace becomes read-only. {billingLink}
          </p>
        </div>
      );
    }
    if (days !== null && days <= 14 && billing.canManage && !billing.openPayment) {
      return (
        <div role="status" className="flex items-start gap-2 border-b border-blue-200 bg-blue-50 px-6 py-2.5 text-sm text-blue-900">
          <Clock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          <p>Your subscription is paid until {formatDate(billing.paidUntil)} (ends {renewSoon(days)}). Renew now so there is no interruption. {billingLink}</p>
        </div>
      );
    }
    return null;
  }
  const days = daysUntil(billing.trialEndsAt);
  if (days !== null && days <= 7) {
    return (
      <div role="status" className="flex items-start gap-2 border-b border-blue-200 bg-blue-50 px-6 py-2.5 text-sm text-blue-900">
        <Clock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
        <p>Your trial ends {renewSoon(days)}. Choose a plan and pay to keep working without interruption. {billingLink}</p>
      </div>
    );
  }
  return null;
}

/** Shown instead of a page whose module the plan does not include. */
export function PlanUpgradeNotice({ feature, canManage }: { feature: Feature; canManage: boolean }) {
  return (
    <div className="mx-auto mt-16 max-w-lg rounded-xl border border-[var(--cmg-border,#e5e7eb)] bg-white p-8 text-center shadow-sm">
      <Lock className="mx-auto mb-3 h-8 w-8 text-gray-400" aria-hidden />
      <h1 className="text-lg font-semibold text-gray-900">Not included in your plan</h1>
      <p className="mt-2 text-sm text-gray-600">{FEATURES[feature]} is available on a higher plan.</p>
      {canManage ? (
        <Link href="/admin/billing" className="mt-5 inline-block rounded-lg bg-[var(--cmg-blue,#2563eb)] px-4 py-2 text-sm font-medium text-white">
          See plans
        </Link>
      ) : (
        <p className="mt-4 text-sm text-gray-500">Ask an administrator about upgrading.</p>
      )}
    </div>
  );
}
