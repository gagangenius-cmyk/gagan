'use client';

import { useEffect, useMemo, useState } from 'react';
import { Check, Clock, Copy, RefreshCw } from 'lucide-react';
import { FEATURES, type BillingInterval } from '@/lib/billing/plans';
import {
  daysUntil, formatDate, formatMoney, useBilling, type BillingPayment, type BillingState, type CatalogPlan,
} from '@/components/billing/useBilling';

type Message = { type: 'success' | 'error' | 'info'; text: string } | null;

const PAYMENT_STATUS: Record<BillingPayment['status'], { label: string; tone: string }> = {
  awaiting_payment: { label: 'Awaiting payment', tone: 'bg-amber-100 text-amber-800' },
  submitted: { label: 'Waiting for confirmation', tone: 'bg-blue-100 text-blue-800' },
  processing: { label: 'Being confirmed', tone: 'bg-blue-100 text-blue-800' },
  confirmed: { label: 'Confirmed', tone: 'bg-green-100 text-green-800' },
  rejected: { label: 'Not accepted', tone: 'bg-red-100 text-red-800' },
  cancelled: { label: 'Cancelled', tone: 'bg-slate-100 text-slate-600' },
};

const limitText = (used: number, limit: number | null) => (limit === null ? `${used} (no limit)` : `${used} of ${limit}`);
const perPeriod = (interval: BillingInterval) => (interval === 'month' ? 'month' : 'year');

function MessageBox({ message }: { message: Message }) {
  if (!message) return null;
  const tone = message.type === 'success' ? 'bg-green-50 text-green-800' : message.type === 'error' ? 'bg-red-50 text-red-800' : 'bg-blue-50 text-blue-800';
  return <div role="status" className={`rounded-md px-4 py-3 text-sm ${tone}`}>{message.text}</div>;
}

async function send(url: string, method: string, body?: unknown) {
  const response = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || 'Billing is unavailable right now');
  return result;
}

export default function BillingPage() {
  const { billing, reload } = useBilling();
  const [message, setMessage] = useState<Message>(null);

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
            : 'Billing is not enabled for this deployment.'}
        </div>
      </div>
    );
  }

  const lastPayment = billing.payments[0];
  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Billing</h1>
        <p className="mt-1 text-sm text-slate-500">
          Your plan and users. To renew or change plan, choose it below, pay by transfer quoting the reference, and tell us the
          transaction number - we activate it as soon as the payment is confirmed.
        </p>
      </div>

      <MessageBox message={message} />
      {!billing.openPayment && lastPayment?.status === 'rejected' && (
        <MessageBox message={{ type: 'error', text: `Your last payment (${lastPayment.reference}) was not accepted: ${lastPayment.reviewNote || 'no reason given'}` }} />
      )}

      <CurrentPlan billing={billing} />

      {billing.canManage && (billing.openPayment
        ? <OpenPayment billing={billing} payment={billing.openPayment} reload={reload} setMessage={setMessage} />
        : <ChoosePlan billing={billing} reload={reload} setMessage={setMessage} />)}

      {billing.canManage && billing.payments.length > 0 && <PaymentHistory payments={billing.payments} />}
    </div>
  );
}

function CurrentPlan({ billing }: { billing: BillingState }) {
  const paidDays = daysUntil(billing.paidUntil);
  const trialDays = daysUntil(billing.trialEndsAt);
  let status: { label: string; tone: string };
  if (billing.lock) status = { label: 'Read-only - renew to continue', tone: 'bg-red-100 text-red-800' };
  else if (billing.paidUntil && paidDays !== null && paidDays < 0) status = { label: 'Paid period ended (grace)', tone: 'bg-amber-100 text-amber-800' };
  else if (billing.paidUntil) status = { label: `Paid until ${formatDate(billing.paidUntil)}`, tone: 'bg-green-100 text-green-800' };
  else if (trialDays !== null) status = { label: `Trial until ${formatDate(billing.trialEndsAt)}`, tone: 'bg-blue-100 text-blue-800' };
  else status = { label: 'Active', tone: 'bg-green-100 text-green-800' };

  return (
    <section className="rounded-lg border border-slate-200 bg-white p-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Current plan</p>
          <p className="mt-1 text-xl font-semibold text-slate-900">
            {billing.plan?.name ?? 'Unknown plan'}
            {billing.billingInterval && <span className="ml-2 text-sm font-normal text-slate-500">billed {billing.billingInterval === 'month' ? 'monthly' : 'yearly'}</span>}
          </p>
        </div>
        <span className={`rounded-full px-3 py-1 text-xs font-medium ${status.tone}`}>{status.label}</span>
      </div>
      <dl className="mt-5 grid gap-4 sm:grid-cols-3">
        <div>
          <dt className="text-xs text-slate-500">Active users</dt>
          <dd className="text-sm font-medium text-slate-900">{limitText(billing.usage.seats, billing.limits.seats)}</dd>
        </div>
        <div>
          <dt className="text-xs text-slate-500">Active branches</dt>
          <dd className="text-sm font-medium text-slate-900">{limitText(billing.usage.branches, billing.limits.branches)}</dd>
        </div>
        <div>
          <dt className="text-xs text-slate-500">After the paid period</dt>
          <dd className="text-sm text-slate-700">{billing.graceDays} days' grace, then read-only until renewed</dd>
        </div>
      </dl>
    </section>
  );
}

function ChoosePlan({ billing, reload, setMessage }: {
  billing: BillingState;
  reload: () => Promise<unknown>;
  setMessage: (message: Message) => void;
}) {
  const [period, setPeriod] = useState<BillingInterval>(billing.billingInterval ?? 'month');
  const [planCode, setPlanCode] = useState<string>(billing.plan?.code ?? 'starter');
  const [seats, setSeats] = useState<number>(Math.max(billing.paidSeats ?? 0, billing.usage.seats, 1));
  const [busy, setBusy] = useState(false);
  const plan = billing.catalog.find((entry) => entry.code === planCode) ?? billing.catalog[0];
  const currency = billing.currency;

  // Keep the users within what the chosen plan allows.
  useEffect(() => {
    if (!plan) return;
    setSeats((current) => {
      let next = Math.max(current, plan.includedSeats, billing.usage.seats);
      if (plan.maxSeats !== null) next = Math.min(next, plan.maxSeats);
      return next;
    });
  }, [plan, billing.usage.seats]);

  const total = useMemo(() => {
    if (!plan) return null;
    const base = plan.prices[period];
    const extra = Math.max(0, seats - plan.includedSeats);
    const seatPrice = billing.seatPrice?.[period] ?? null;
    if (base === null || (extra > 0 && seatPrice === null)) return null;
    return base + extra * (seatPrice ?? 0);
  }, [plan, period, seats, billing.seatPrice]);

  const tooFew = plan && seats < billing.usage.seats;
  const request = async () => {
    if (!plan) return;
    setBusy(true);
    setMessage(null);
    try {
      await send('/api/billing/payments', 'POST', { plan: plan.code, interval: period, seats });
      await reload();
      setMessage({ type: 'info', text: 'Payment details are ready below. Pay quoting the reference, then enter your transaction number.' });
    } catch (error) {
      setMessage({ type: 'error', text: error instanceof Error ? error.message : 'Could not create the payment' });
    } finally {
      setBusy(false);
    }
  };

  const renewing = billing.plan?.code === plan?.code && billing.billingInterval === period && billing.paidSeats === seats;
  return (
    <section className="space-y-4 rounded-lg border border-slate-200 bg-white p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold text-slate-900">Renew or change plan</h2>
        <div className="inline-flex rounded-lg border border-slate-200 p-0.5 text-sm" role="group" aria-label="Billing period">
          {(['month', 'year'] as const).map((value) => (
            <button
              key={value}
              type="button"
              onClick={() => setPeriod(value)}
              aria-pressed={period === value}
              className={`rounded-md px-3 py-1.5 ${period === value ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-50'}`}
            >
              {value === 'month' ? 'Monthly' : 'Yearly'}
            </button>
          ))}
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-3">
        {billing.catalog.map((entry) => (
          <PlanCard key={entry.code} plan={entry} period={period} currency={currency} selected={entry.code === plan?.code}
            current={entry.code === billing.plan?.code} onSelect={() => setPlanCode(entry.code)} />
        ))}
      </div>

      {plan && (
        <div className="flex flex-wrap items-end justify-between gap-4 border-t border-slate-100 pt-4">
          <label className="text-sm text-slate-700">
            Users
            <input
              type="number"
              min={plan.includedSeats}
              max={plan.maxSeats ?? undefined}
              value={seats}
              onChange={(event) => setSeats(Math.max(1, Math.floor(Number(event.target.value) || 0)))}
              className="ml-2 w-24 rounded-md border border-slate-300 px-2 py-1"
            />
            <span className="ml-2 text-xs text-slate-500">
              {plan.includedSeats} included{plan.maxSeats !== null ? `, up to ${plan.maxSeats}` : ''}
              {billing.seatPrice?.[period] != null && ` · ${formatMoney(billing.seatPrice[period], currency)} per extra user`}
            </span>
          </label>
          <div className="text-right">
            <p className="text-xs text-slate-500">Total per {perPeriod(period)}</p>
            <p className="text-2xl font-semibold text-slate-900">{total === null ? 'Not available' : formatMoney(total, currency)}</p>
          </div>
        </div>
      )}
      {tooFew && <p className="text-sm text-red-700">You have {billing.usage.seats} active users - choose at least that many, or deactivate users first.</p>}

      <div className="flex justify-end">
        <button
          type="button"
          onClick={request}
          disabled={busy || total === null || Boolean(tooFew)}
          className="rounded-lg bg-[var(--cmg-blue,#2563eb)] px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
        >
          {busy ? 'Preparing…' : renewing ? 'Renew - get payment details' : 'Get payment details'}
        </button>
      </div>
    </section>
  );
}

function PlanCard({ plan, period, currency, selected, current, onSelect }: {
  plan: CatalogPlan;
  period: BillingInterval;
  currency: string | undefined;
  selected: boolean;
  current: boolean;
  onSelect: () => void;
}) {
  const price = plan.prices[period];
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      className={`flex flex-col rounded-lg border p-4 text-left transition ${selected ? 'border-[var(--cmg-blue,#2563eb)] ring-2 ring-[var(--cmg-blue,#2563eb)]/30' : 'border-slate-200 hover:border-slate-300'}`}
    >
      <div className="flex items-center justify-between">
        <span className="font-semibold text-slate-900">{plan.name}</span>
        {current && <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-600">Current</span>}
      </div>
      <span className="mt-2 text-xl font-semibold text-slate-900">
        {price === null ? 'Contact us' : <>{formatMoney(price, currency)}<span className="text-sm font-normal text-slate-500">/{perPeriod(period)}</span></>}
      </span>
      <span className="mt-1 text-xs text-slate-500">
        {plan.includedSeats} users included · {plan.maxBranches === null ? 'unlimited branches' : `${plan.maxBranches} branch${plan.maxBranches === 1 ? '' : 'es'}`}
      </span>
      <p className="mt-3 text-sm text-slate-600">{plan.description}</p>
      {plan.features.length > 0 && (
        <ul className="mt-3 space-y-1 text-sm text-slate-700">
          {plan.features.map((feature) => (
            <li key={feature} className="flex gap-2"><Check className="mt-0.5 h-4 w-4 shrink-0 text-green-600" aria-hidden />{FEATURES[feature]}</li>
          ))}
        </ul>
      )}
    </button>
  );
}

function OpenPayment({ billing, payment, reload, setMessage }: {
  billing: BillingState;
  payment: BillingPayment;
  reload: () => Promise<unknown>;
  setMessage: (message: Message) => void;
}) {
  const [payerReference, setPayerReference] = useState(payment.payerReference ?? '');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const planName = billing.catalog.find((entry) => entry.code === payment.plan)?.name ?? payment.plan;
  const status = PAYMENT_STATUS[payment.status];

  const run = async (action: () => Promise<unknown>, done: string) => {
    setBusy(true);
    setMessage(null);
    try {
      await action();
      await reload();
      setMessage({ type: 'success', text: done });
    } catch (error) {
      setMessage({ type: 'error', text: error instanceof Error ? error.message : 'Something went wrong' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="space-y-4 rounded-lg border border-slate-200 bg-white p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">Payment {payment.reference}</h2>
          <p className="text-sm text-slate-500">
            {planName}, {payment.seats} users, {payment.interval === 'month' ? 'one month' : 'one year'}
          </p>
        </div>
        <span className={`rounded-full px-3 py-1 text-xs font-medium ${status.tone}`}>{status.label}</span>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="rounded-md bg-slate-50 p-4">
          <p className="text-xs text-slate-500">Amount to pay</p>
          <p className="text-2xl font-semibold text-slate-900">{formatMoney(payment.amount, payment.currency)}</p>
        </div>
        <div className="rounded-md bg-slate-50 p-4">
          <p className="text-xs text-slate-500">Quote this reference with your payment</p>
          <p className="flex items-center gap-2 font-mono text-2xl font-semibold text-slate-900">
            {payment.reference}
            <button
              type="button"
              aria-label="Copy reference"
              onClick={() => { void navigator.clipboard?.writeText(payment.reference); setCopied(true); }}
              className="text-slate-400 hover:text-slate-700"
            >
              {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
            </button>
          </p>
        </div>
      </div>

      {payment.status === 'awaiting_payment' ? (
        <>
          <div>
            <h3 className="text-sm font-semibold text-slate-900">How to pay</h3>
            <p className="mt-1 whitespace-pre-wrap rounded-md border border-slate-200 p-4 text-sm text-slate-700">
              {billing.paymentInstructions || 'Contact us for payment details.'}
            </p>
          </div>
          <form
            className="space-y-3"
            onSubmit={(event) => {
              event.preventDefault();
              void run(() => send(`/api/billing/payments/${payment.id}`, 'POST', { payerReference, note }),
                'Thank you - we will confirm your payment shortly and your subscription will be updated.');
            }}
          >
            <label className="block text-sm text-slate-700">
              Transaction or receipt number
              <input
                required
                minLength={3}
                maxLength={255}
                value={payerReference}
                onChange={(event) => setPayerReference(event.target.value)}
                className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2"
              />
            </label>
            <label className="block text-sm text-slate-700">
              Note (optional)
              <textarea
                maxLength={1000}
                rows={2}
                value={note}
                onChange={(event) => setNote(event.target.value)}
                className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2"
              />
            </label>
            <div className="flex flex-wrap justify-between gap-3">
              <button
                type="button"
                disabled={busy}
                onClick={() => void run(() => send(`/api/billing/payments/${payment.id}`, 'DELETE'), 'The payment request was cancelled.')}
                className="rounded-lg border border-slate-300 px-4 py-2 text-sm text-slate-700 disabled:opacity-50"
              >
                Cancel and choose again
              </button>
              <button type="submit" disabled={busy} className="rounded-lg bg-[var(--cmg-blue,#2563eb)] px-4 py-2 text-sm font-medium text-white disabled:opacity-50">
                {busy ? 'Sending…' : 'I have paid'}
              </button>
            </div>
          </form>
        </>
      ) : (
        <p className="flex items-start gap-2 rounded-md bg-blue-50 p-4 text-sm text-blue-900">
          <Clock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          You reported this payment{payment.payerReference ? ` (transaction ${payment.payerReference})` : ''}
          {payment.submittedAt ? ` on ${formatDate(payment.submittedAt)}` : ''}. We will update your subscription as soon as it is confirmed.
        </p>
      )}
    </section>
  );
}

function PaymentHistory({ payments }: { payments: BillingPayment[] }) {
  return (
    <section className="rounded-lg border border-slate-200 bg-white p-6">
      <h2 className="mb-3 text-lg font-semibold text-slate-900">Payments</h2>
      <div className="overflow-x-auto">
        <table className="min-w-full text-sm">
          <thead className="text-left text-xs uppercase tracking-wide text-slate-500">
            <tr>
              <th className="py-2 pr-4">Reference</th>
              <th className="py-2 pr-4">Date</th>
              <th className="py-2 pr-4">Plan</th>
              <th className="py-2 pr-4">Amount</th>
              <th className="py-2 pr-4">Status</th>
              <th className="py-2">Period until</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {payments.map((payment) => (
              <tr key={payment.id}>
                <td className="py-2 pr-4 font-mono">{payment.reference}</td>
                <td className="py-2 pr-4">{formatDate(payment.createdAt)}</td>
                <td className="py-2 pr-4 capitalize">{payment.plan} · {payment.seats} users · {payment.interval === 'month' ? 'monthly' : 'yearly'}</td>
                <td className="py-2 pr-4">{formatMoney(payment.amount, payment.currency)}</td>
                <td className="py-2 pr-4">
                  <span className={`rounded-full px-2 py-0.5 text-xs ${PAYMENT_STATUS[payment.status].tone}`}>{PAYMENT_STATUS[payment.status].label}</span>
                </td>
                <td className="py-2">{formatDate(payment.periodEnd)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
