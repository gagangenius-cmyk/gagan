'use client';

import { Suspense, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { Check, CreditCard, ExternalLink, RefreshCw } from 'lucide-react';
import { FEATURES } from '@/lib/billing/plans';
import type { BillingInterval } from '@/lib/billing/stripe';
import { daysUntil, formatMoney, useBilling, type CatalogPlan } from '@/components/billing/useBilling';

type Message = { type: 'success' | 'error' | 'info'; text: string } | null;

const STATUS_LABELS: Record<string, string> = {
  trialing: 'Trial',
  active: 'Active',
  past_due: 'Payment overdue',
  unpaid: 'Unpaid',
  canceled: 'Cancelled',
  incomplete: 'Awaiting first payment',
  incomplete_expired: 'Expired',
  paused: 'Paused',
};

const formatDate = (utc: string | null | undefined) => {
  if (!utc) return '';
  const time = Date.parse(`${utc.replace(' ', 'T')}${/[zZ]$/.test(utc) ? '' : 'Z'}`);
  return Number.isNaN(time) ? '' : new Date(time).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
};

const limitText = (used: number, limit: number | null) => (limit === null ? `${used} (no limit)` : `${used} of ${limit}`);

function MessageBox({ message }: { message: Message }) {
  if (!message) return null;
  const tone = message.type === 'success' ? 'bg-green-50 text-green-800' : message.type === 'error' ? 'bg-red-50 text-red-800' : 'bg-blue-50 text-blue-800';
  return <div role="status" className={`rounded-md px-4 py-3 text-sm ${tone}`}>{message.text}</div>;
}

export default function BillingPage() {
  // useSearchParams needs a Suspense boundary.
  return (
    <Suspense fallback={null}>
      <Billing />
    </Suspense>
  );
}

function Billing() {
  const { billing, reload } = useBilling();
  const searchParams = useSearchParams();
  const [period, setPeriod] = useState<BillingInterval>('month');
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<Message>(null);

  // Back from Stripe Checkout: the webhook activates the plan within moments.
  useEffect(() => {
    const outcome = searchParams.get('checkout');
    if (outcome === 'cancelled') setMessage({ type: 'info', text: 'Checkout was cancelled - nothing was charged.' });
    if (outcome !== 'success') return;
    setMessage({ type: 'success', text: 'Thank you! Your subscription is being activated…' });
    let tries = 0;
    const timer = window.setInterval(async () => {
      tries += 1;
      const state = await reload();
      if (state?.subscription || tries >= 10) {
        window.clearInterval(timer);
        if (state?.subscription) setMessage({ type: 'success', text: 'Your subscription is active. Thank you!' });
      }
    }, 2000);
    return () => window.clearInterval(timer);
  }, [searchParams, reload]);

  const go = async (endpoint: string, body?: unknown) => {
    setBusy(endpoint);
    setMessage(null);
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.url) throw new Error(result.error || 'Billing is unavailable right now');
      window.location.assign(result.url);
    } catch (error) {
      setMessage({ type: 'error', text: error instanceof Error ? error.message : 'Billing is unavailable right now' });
      setBusy(null);
    }
  };

  if (!billing) {
    return (
      <div className="flex h-64 items-center justify-center text-slate-500">
        <RefreshCw className="mr-2 h-5 w-5 animate-spin" /> Loading billing…
      </div>
    );
  }

  if (!billing.enabled || billing.managed) {
    return (
      <div className="mx-auto max-w-3xl space-y-4">
        <h1 className="text-2xl font-bold text-slate-900">Billing</h1>
        <div className="rounded-lg border border-slate-200 bg-white p-6 text-sm text-slate-600">
          {billing.managed
            ? 'This workspace is billed by arrangement, with every module included. Contact us about any change.'
            : 'Online billing is not enabled for this deployment.'}
        </div>
      </div>
    );
  }

  const sub = billing.subscription;
  const subscribed = Boolean(sub && ['trialing', 'active', 'past_due', 'unpaid'].includes(sub.stripe_status || ''));
  const trialDays = daysUntil(billing.trialEndsAt);
  const statusLabel = sub ? STATUS_LABELS[sub.stripe_status || ''] || sub.stripe_status : (trialDays !== null && trialDays > 0 ? 'Free trial' : 'Trial ended');

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Billing</h1>
        <p className="mt-1 text-sm text-slate-500">Your plan, users and payment details. Payments are handled securely by Stripe.</p>
      </div>

      <MessageBox message={message} />

      <section className="grid gap-4 rounded-lg border border-slate-200 bg-white p-6 sm:grid-cols-4" aria-label="Current plan">
        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Plan</p>
          <p className="mt-1 text-lg font-semibold text-slate-900">{billing.plan?.name ?? '—'}</p>
          <p className="text-sm text-slate-600">{statusLabel}</p>
        </div>
        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">{sub ? (sub.cancel_at_period_end ? 'Ends on' : 'Renews on') : 'Trial ends'}</p>
          <p className="mt-1 text-lg font-semibold text-slate-900">
            {sub ? formatDate(sub.current_period_end) || '—' : formatDate(billing.trialEndsAt) || '—'}
          </p>
          {sub?.billing_interval ? <p className="text-sm text-slate-600">Billed {sub.billing_interval === 'year' ? 'yearly' : 'monthly'}</p> : null}
        </div>
        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Active users</p>
          <p className="mt-1 text-lg font-semibold text-slate-900">{limitText(billing.usage.seats, billing.limits.seats)}</p>
          {billing.plan ? (
            <p className="text-sm text-slate-600">
              {billing.plan.includedSeats} included{sub && sub.extra_seats > 0 ? ` + ${sub.extra_seats} extra` : ''}
            </p>
          ) : null}
        </div>
        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Active branches</p>
          <p className="mt-1 text-lg font-semibold text-slate-900">{limitText(billing.usage.branches, billing.limits.branches)}</p>
        </div>
      </section>

      {billing.canManage && billing.hasCustomer ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white p-4">
          <p className="text-sm text-slate-600">
            Change plan, update the payment method, download invoices or cancel in the Stripe customer portal.
          </p>
          <button
            onClick={() => go('/api/billing/portal')}
            disabled={busy !== null}
            className="inline-flex items-center gap-2 rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-60"
          >
            <ExternalLink className="h-4 w-4" aria-hidden /> {busy === '/api/billing/portal' ? 'Opening…' : 'Manage billing'}
          </button>
        </div>
      ) : null}

      {!subscribed && billing.canManage ? (
        <section className="space-y-4" aria-label="Choose a plan">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-lg font-semibold text-slate-900">Choose a plan</h2>
            <div className="inline-flex rounded-md border border-slate-300 bg-white p-0.5" role="group" aria-label="Billing period">
              {(['month', 'year'] as const).map((option) => (
                <button
                  key={option}
                  onClick={() => setPeriod(option)}
                  aria-pressed={period === option}
                  className={`rounded px-3 py-1.5 text-sm font-medium ${period === option ? 'bg-blue-600 text-white' : 'text-slate-700 hover:bg-slate-50'}`}
                >
                  {option === 'month' ? 'Monthly' : 'Yearly'}
                </button>
              ))}
            </div>
          </div>
          {trialDays !== null && trialDays > 2 ? (
            <p className="text-sm text-slate-600">You will not be charged until your trial ends on {formatDate(billing.trialEndsAt)}.</p>
          ) : null}
          <div className="grid gap-4 md:grid-cols-3">
            {billing.catalog.map((plan) => (
              <PlanCard
                key={plan.code}
                plan={plan}
                interval={period}
                current={billing.plan?.code === plan.code}
                busy={busy !== null}
                onChoose={() => go('/api/billing/checkout', { plan: plan.code, interval: period })}
              />
            ))}
          </div>
        </section>
      ) : null}

      {!billing.canManage ? (
        <p className="text-sm text-slate-500">Only administrators can change the plan or payment details.</p>
      ) : null}
    </div>
  );
}

function PlanCard({ plan, interval, current, busy, onChoose }: {
  plan: CatalogPlan; interval: BillingInterval; current: boolean; busy: boolean; onChoose: () => void;
}) {
  const price = plan.prices.find((entry) => entry.interval === interval);
  const amount = formatMoney(price?.price?.amount, price?.price?.currency);
  const seat = formatMoney(price?.seatPrice?.amount, price?.seatPrice?.currency);
  return (
    <div className={`flex flex-col rounded-lg border bg-white p-5 ${current ? 'border-blue-500 ring-1 ring-blue-500' : 'border-slate-200'}`}>
      <div className="flex items-baseline justify-between">
        <h3 className="text-base font-semibold text-slate-900">{plan.name}</h3>
        {current ? <span className="rounded bg-blue-50 px-2 py-0.5 text-xs font-medium text-blue-700">Your trial</span> : null}
      </div>
      <p className="mt-1 text-sm text-slate-600">{plan.description}</p>
      <p className="mt-4 text-2xl font-bold text-slate-900">
        {plan.selfServe ? (amount ? <>{amount}<span className="text-sm font-normal text-slate-500">/{interval}</span></> : '—') : 'Custom'}
      </p>
      <ul className="mt-4 flex-1 space-y-1.5 text-sm text-slate-700">
        <li className="flex gap-2"><Check className="mt-0.5 h-4 w-4 shrink-0 text-green-600" aria-hidden />{plan.includedSeats} users included{seat ? `, then ${seat} per user` : ''}{plan.maxSeats ? ` (up to ${plan.maxSeats})` : ''}</li>
        <li className="flex gap-2"><Check className="mt-0.5 h-4 w-4 shrink-0 text-green-600" aria-hidden />{plan.maxBranches === null ? 'Unlimited branches' : `${plan.maxBranches} branch${plan.maxBranches === 1 ? '' : 'es'}`}</li>
        {plan.features.map((feature) => (
          <li key={feature} className="flex gap-2"><Check className="mt-0.5 h-4 w-4 shrink-0 text-green-600" aria-hidden />{FEATURES[feature]}</li>
        ))}
      </ul>
      {plan.selfServe ? (
        <button
          onClick={onChoose}
          disabled={busy || !price?.available}
          className="mt-5 inline-flex items-center justify-center gap-2 rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-60"
        >
          <CreditCard className="h-4 w-4" aria-hidden /> {price?.available ? `Choose ${plan.name}` : 'Not available'}
        </button>
      ) : (
        <p className="mt-5 text-center text-sm text-slate-600">Contact us for Enterprise pricing.</p>
      )}
    </div>
  );
}
