'use client';

import { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Clock, Copy, Loader2, XCircle } from 'lucide-react';
import { formatDate, formatMoney } from '@/components/billing/useBilling';

type Status = {
  status: 'awaiting_payment' | 'payment_submitted' | 'processing' | 'approved' | 'rejected' | 'expired';
  companyName: string;
  host: string;
  plan: string;
  interval: 'month' | 'year';
  seats: number;
  expiresAt: string;
  payment: { id: number; reference_code: string; amount: string; currency: string; status: string; payer_reference: string | null; submitted_at: string | null } | null;
  paymentInstructions: string;
  loginUrl: string | null;
  reviewNote: string | null;
};

const shell = (children: React.ReactNode) => (
  <main className="flex min-h-screen items-center justify-center bg-slate-50 p-6">
    <div className="w-full max-w-xl space-y-5 rounded-xl border border-slate-200 bg-white p-8 shadow-sm">{children}</div>
  </main>
);

export default function SignupStatusPage() {
  const [token, setToken] = useState('');
  const [state, setState] = useState<Status | null>(null);
  const [missing, setMissing] = useState(false);
  const [payerReference, setPayerReference] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let value = window.location.hash.slice(1);
    try {
      if (value) window.localStorage.setItem('signup-token', value);
      else value = window.localStorage.getItem('signup-token') || '';
    } catch {
      // private mode
    }
    if (value) setToken(value);
    else setMissing(true);
  }, []);

  const load = useCallback(async () => {
    if (!token) return;
    const response = await fetch('/api/signup/status', { headers: { 'X-Signup-Token': token }, cache: 'no-store' });
    if (!response.ok) {
      setMissing(true);
      return;
    }
    setState((await response.json()) as Status);
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  // While waiting for confirmation, look again every 30 seconds.
  useEffect(() => {
    if (state?.status !== 'payment_submitted' && state?.status !== 'processing') return;
    const timer = window.setInterval(() => void load(), 30_000);
    return () => window.clearInterval(timer);
  }, [state?.status, load]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const response = await fetch('/api/signup/status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Signup-Token': token },
        body: JSON.stringify({ payerReference, note }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || 'Your payment details could not be saved');
      await load();
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : 'Your payment details could not be saved');
    } finally {
      setBusy(false);
    }
  };

  if (missing) {
    return shell(
      <p className="text-sm text-slate-600">
        This sign-up could not be found. Open the link you were given after registering, or contact us.
      </p>,
    );
  }
  if (!state) {
    return shell(<p className="flex items-center gap-2 text-slate-500"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</p>);
  }

  const heading = <h1 className="text-xl font-semibold text-slate-900">{state.companyName}</h1>;
  const summary = (
    <p className="text-sm text-slate-500">
      <span className="capitalize">{state.plan}</span> plan · {state.seats} users · billed {state.interval === 'month' ? 'monthly' : 'yearly'} ·{' '}
      <span className="font-mono">{state.host}</span>
    </p>
  );

  if (state.status === 'approved') {
    return shell(
      <div className="text-center">
        <CheckCircle2 className="mx-auto h-10 w-10 text-green-600" aria-hidden />
        <h1 className="mt-3 text-xl font-semibold text-slate-900">Your workspace is ready</h1>
        <p className="mt-2 text-sm text-slate-600">Your payment is confirmed. Sign in with the username and password you chose.</p>
        {state.loginUrl ? (
          <a href={state.loginUrl} className="mt-6 inline-block rounded-md bg-blue-600 px-5 py-2.5 text-sm font-medium text-white hover:bg-blue-700">
            Go to {state.host}
          </a>
        ) : null}
      </div>,
    );
  }
  if (state.status === 'rejected' || state.status === 'expired') {
    return shell(
      <>
        <XCircle className="h-8 w-8 text-red-600" aria-hidden />
        {heading}
        <p className="text-sm text-slate-700">
          {state.status === 'rejected'
            ? `We could not confirm your payment${state.reviewNote ? `: ${state.reviewNote}` : '.'}`
            : 'This sign-up expired before a payment was reported.'}
        </p>
        <p className="text-sm text-slate-600">
          You can <a href="/signup" className="font-medium text-blue-700 underline">register again</a> or contact us.
        </p>
      </>,
    );
  }

  const payment = state.payment;
  return shell(
    <>
      {heading}
      {summary}
      {payment ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="rounded-md bg-slate-50 p-4">
            <p className="text-xs text-slate-500">Amount to pay</p>
            <p className="text-2xl font-semibold text-slate-900">{formatMoney(payment.amount, payment.currency)}</p>
          </div>
          <div className="rounded-md bg-slate-50 p-4">
            <p className="text-xs text-slate-500">Quote this reference</p>
            <p className="flex items-center gap-2 font-mono text-2xl font-semibold text-slate-900">
              {payment.reference_code}
              <button
                type="button"
                aria-label="Copy reference"
                onClick={() => { void navigator.clipboard?.writeText(payment.reference_code); setCopied(true); }}
                className="text-slate-400 hover:text-slate-700"
              >
                {copied ? <CheckCircle2 className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
              </button>
            </p>
          </div>
        </div>
      ) : null}

      {state.status === 'awaiting_payment' ? (
        <>
          <div>
            <h2 className="text-sm font-semibold text-slate-900">How to pay</h2>
            <p className="mt-1 whitespace-pre-wrap rounded-md border border-slate-200 p-4 text-sm text-slate-700">{state.paymentInstructions}</p>
            <p className="mt-2 text-xs text-slate-500">
              Your workspace address is held until {formatDate(state.expiresAt)}. Bookmark this page to come back to it.
            </p>
          </div>
          <form onSubmit={submit} className="space-y-3">
            <label className="block text-sm font-medium text-slate-700">
              After paying: transaction or receipt number
              <input
                required
                minLength={3}
                maxLength={255}
                value={payerReference}
                onChange={(e) => setPayerReference(e.target.value)}
                className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
              />
            </label>
            <label className="block text-sm font-medium text-slate-700">
              Note (optional)
              <textarea maxLength={1000} rows={2} value={note} onChange={(e) => setNote(e.target.value)} className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 text-sm" />
            </label>
            {error ? <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p> : null}
            <button type="submit" disabled={busy} className="w-full rounded-md bg-blue-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-60">
              {busy ? 'Sending…' : 'I have paid'}
            </button>
          </form>
        </>
      ) : (
        <p className="flex items-start gap-2 rounded-md bg-blue-50 p-4 text-sm text-blue-900">
          <Clock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          Thank you - we received your payment details{payment?.payer_reference ? ` (transaction ${payment.payer_reference})` : ''}.
          Your workspace will be activated as soon as we confirm the payment. This page updates by itself.
        </p>
      )}
    </>,
  );
}
