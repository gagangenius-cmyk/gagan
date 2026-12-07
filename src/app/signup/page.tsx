'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Building2, Check, Loader2 } from 'lucide-react';
import { FEATURES, type BillingInterval, type PlanDefinition } from '@/lib/billing/plans';
import { formatMoney } from '@/components/billing/useBilling';

type SignupPlan = PlanDefinition & { prices: Record<BillingInterval, number | null> };
type SignupConfig = {
  rootDomain: string;
  countries: string[];
  open: boolean;
  currency: string;
  seatPrice: Record<BillingInterval, number | null>;
  plans: SignupPlan[];
  turnstileSiteKey: string | null;
};

type Form = {
  companyName: string;
  slug: string;
  adminName: string;
  adminEmail: string;
  adminUsername: string;
  password: string;
  country: string;
  plan: string;
  interval: BillingInterval;
  seats: number;
};

declare global {
  interface Window {
    turnstile?: {
      render: (element: HTMLElement, options: { sitekey: string; callback: (token: string) => void; 'expired-callback'?: () => void }) => string;
      reset: (id?: string) => void;
    };
  }
}

const inputClass = 'mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 text-sm shadow-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500';

const slugFrom = (name: string) =>
  name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').replace(/^[^a-z]+/, '').slice(0, 30);

export default function SignupPage() {
  const router = useRouter();
  const [config, setConfig] = useState<SignupConfig | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [form, setForm] = useState<Form>({
    companyName: '', slug: '', adminName: '', adminEmail: '', adminUsername: '', password: '', country: '', plan: '', interval: 'month', seats: 0,
  });
  const [slugTouched, setSlugTouched] = useState(false);
  const [slugState, setSlugState] = useState<{ available: boolean; reason?: string } | null>(null);
  const [turnstileToken, setTurnstileToken] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const turnstileRef = useRef<HTMLDivElement>(null);
  const widgetId = useRef<string | null>(null);

  useEffect(() => {
    fetch('/api/signup', { cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) throw new Error();
        const data = (await response.json()) as SignupConfig;
        setConfig(data);
        const first = data.plans.find((plan) => plan.prices.month !== null || plan.prices.year !== null) ?? data.plans[0];
        setForm((current) => ({
          ...current,
          country: data.countries[0] || '',
          plan: first?.code ?? '',
          interval: first && first.prices.month === null ? 'year' : 'month',
          seats: first?.includedSeats ?? 1,
        }));
      })
      .catch(() => setUnavailable(true));
  }, []);

  // Cloudflare Turnstile, when configured.
  useEffect(() => {
    const siteKey = config?.turnstileSiteKey;
    if (!siteKey || !turnstileRef.current) return;
    const render = () => {
      if (!window.turnstile || !turnstileRef.current || widgetId.current) return;
      widgetId.current = window.turnstile.render(turnstileRef.current, {
        sitekey: siteKey,
        callback: setTurnstileToken,
        'expired-callback': () => setTurnstileToken(''),
      });
    };
    if (window.turnstile) return render();
    const script = document.createElement('script');
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    script.async = true;
    script.onload = render;
    document.head.appendChild(script);
  }, [config?.turnstileSiteKey]);

  // "Is this address free?"
  useEffect(() => {
    if (!form.slug || form.slug.length < 3) {
      setSlugState(null);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const response = await fetch(`/api/signup?slug=${encodeURIComponent(form.slug)}`, { signal: controller.signal });
        if (response.ok) setSlugState(await response.json());
      } catch {
        // ignore: checked again on submit
      }
    }, 350);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [form.slug]);

  const plan = config?.plans.find((entry) => entry.code === form.plan) ?? null;
  const total = useMemo(() => {
    if (!plan || !config) return null;
    const base = plan.prices[form.interval];
    const extra = Math.max(0, form.seats - plan.includedSeats);
    const seatPrice = config.seatPrice[form.interval];
    if (base === null || (extra > 0 && seatPrice === null)) return null;
    return base + extra * (seatPrice ?? 0);
  }, [plan, config, form.interval, form.seats]);

  const choosePlan = (code: string) => {
    const chosen = config?.plans.find((entry) => entry.code === code);
    if (!chosen) return;
    setForm((current) => {
      let seats = Math.max(current.seats, chosen.includedSeats);
      if (chosen.maxSeats !== null) seats = Math.min(seats, chosen.maxSeats);
      return { ...current, plan: code, seats };
    });
  };

  const update = (key: Exclude<keyof Form, 'seats' | 'interval'>, value: string) => {
    setForm((current) => {
      const next = { ...current, [key]: value };
      if (key === 'companyName' && !slugTouched) next.slug = slugFrom(value);
      return next;
    });
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError('');
    if (config?.turnstileSiteKey && !turnstileToken) {
      setError('Please complete the verification.');
      return;
    }
    setSubmitting(true);
    try {
      const response = await fetch('/api/signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...form, turnstileToken: turnstileToken || undefined }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || 'Your sign-up could not be saved');
      // The token stays in the fragment: never sent to a server, never logged.
      try {
        window.localStorage.setItem('signup-token', result.token);
      } catch {
        // private mode - the link still works
      }
      router.push(`/signup/status#${result.token}`);
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : 'Your sign-up could not be saved');
      if (widgetId.current) window.turnstile?.reset(widgetId.current);
      setTurnstileToken('');
    } finally {
      setSubmitting(false);
    }
  };

  if (unavailable) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-slate-50 p-6">
        <p className="text-slate-600">Sign-up is not available here.</p>
      </main>
    );
  }

  if (config && !config.open) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-slate-50 p-6">
        <p className="text-slate-600">Sign-up opens soon. Please contact us to get started.</p>
      </main>
    );
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-50 p-6">
      <form onSubmit={submit} className="w-full max-w-3xl space-y-5 rounded-xl border border-slate-200 bg-white p-8 shadow-sm" noValidate>
        <div>
          <Building2 className="h-8 w-8 text-blue-600" aria-hidden />
          <h1 className="mt-2 text-2xl font-bold text-slate-900">Create your workspace</h1>
          <p className="mt-1 text-sm text-slate-600">
            Choose a plan and register. You will get payment details and a reference; your workspace is activated as soon as
            we confirm your payment.
          </p>
        </div>

        {config ? (
          <fieldset className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <legend className="text-sm font-medium text-slate-700">Plan</legend>
              <div className="inline-flex rounded-lg border border-slate-200 p-0.5 text-sm" role="group" aria-label="Billing period">
                {(['month', 'year'] as const).map((value) => (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={form.interval === value}
                    onClick={() => setForm((current) => ({ ...current, interval: value }))}
                    className={`rounded-md px-3 py-1 ${form.interval === value ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-50'}`}
                  >
                    {value === 'month' ? 'Monthly' : 'Yearly'}
                  </button>
                ))}
              </div>
            </div>
            <div className="grid gap-3 md:grid-cols-3">
              {config.plans.map((entry) => {
                const price = entry.prices[form.interval];
                const selected = entry.code === form.plan;
                return (
                  <button
                    key={entry.code}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => choosePlan(entry.code)}
                    className={`rounded-lg border p-4 text-left text-sm ${selected ? 'border-blue-600 ring-2 ring-blue-600/30' : 'border-slate-200 hover:border-slate-300'}`}
                  >
                    <span className="block font-semibold text-slate-900">{entry.name}</span>
                    <span className="mt-1 block text-lg font-semibold text-slate-900">
                      {price === null ? 'Contact us' : `${formatMoney(price, config.currency)} / ${form.interval}`}
                    </span>
                    <span className="mt-1 block text-xs text-slate-500">
                      {entry.includedSeats} users · {entry.maxBranches === null ? 'unlimited branches' : `${entry.maxBranches} branch${entry.maxBranches === 1 ? '' : 'es'}`}
                    </span>
                    <ul className="mt-2 space-y-1 text-xs text-slate-600">
                      {entry.features.map((feature) => (
                        <li key={feature} className="flex gap-1.5"><Check className="h-3.5 w-3.5 shrink-0 text-green-600" aria-hidden />{FEATURES[feature]}</li>
                      ))}
                    </ul>
                  </button>
                );
              })}
            </div>
            {plan ? (
              <div className="flex flex-wrap items-end justify-between gap-3">
                <label className="text-sm text-slate-700">
                  Users
                  <input
                    type="number"
                    min={plan.includedSeats}
                    max={plan.maxSeats ?? undefined}
                    value={form.seats}
                    onChange={(e) => setForm((current) => ({ ...current, seats: Math.max(1, Math.floor(Number(e.target.value) || 0)) }))}
                    className="ml-2 w-24 rounded-md border border-slate-300 px-2 py-1"
                  />
                  <span className="ml-2 text-xs text-slate-500">
                    {plan.includedSeats} included{plan.maxSeats !== null ? `, up to ${plan.maxSeats}` : ''}
                    {config.seatPrice[form.interval] !== null ? ` · ${formatMoney(config.seatPrice[form.interval], config.currency)} per extra user` : ''}
                  </span>
                </label>
                <p className="text-right text-sm text-slate-600">
                  Total{' '}
                  <span className="text-xl font-semibold text-slate-900">{total === null ? 'not available' : formatMoney(total, config.currency)}</span>
                  {' '}per {form.interval}
                </p>
              </div>
            ) : null}
          </fieldset>
        ) : null}

        <label className="block text-sm font-medium text-slate-700">
          Company name
          <input className={inputClass} required maxLength={120} value={form.companyName} onChange={(e) => update('companyName', e.target.value)} />
        </label>

        <label className="block text-sm font-medium text-slate-700">
          Workspace address
          <div className="mt-1 flex rounded-md shadow-sm">
            <input
              className="block w-full rounded-l-md border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
              required
              maxLength={42}
              value={form.slug}
              onChange={(e) => {
                setSlugTouched(true);
                update('slug', e.target.value.toLowerCase());
              }}
              aria-describedby="slug-help"
            />
            <span className="inline-flex items-center rounded-r-md border border-l-0 border-slate-300 bg-slate-50 px-3 text-sm text-slate-500">
              .{config?.rootDomain ?? ''}
            </span>
          </div>
          <span id="slug-help" className={`mt-1 block text-xs font-normal ${slugState && !slugState.available ? 'text-red-600' : 'text-slate-500'}`}>
            {slugState ? (slugState.available ? 'Available' : slugState.reason || 'Not available') : 'Lowercase letters, digits and hyphens.'}
          </span>
        </label>

        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block text-sm font-medium text-slate-700">
            Your name
            <input className={inputClass} required maxLength={100} value={form.adminName} onChange={(e) => update('adminName', e.target.value)} autoComplete="name" />
          </label>
          <label className="block text-sm font-medium text-slate-700">
            Work email
            <input className={inputClass} type="email" required maxLength={190} value={form.adminEmail} onChange={(e) => update('adminEmail', e.target.value)} autoComplete="email" />
          </label>
          <label className="block text-sm font-medium text-slate-700">
            Username
            <input className={inputClass} required maxLength={40} value={form.adminUsername} onChange={(e) => update('adminUsername', e.target.value)} autoComplete="username" />
          </label>
          <label className="block text-sm font-medium text-slate-700">
            Password
            <input className={inputClass} type="password" required minLength={12} maxLength={128} value={form.password} onChange={(e) => update('password', e.target.value)} autoComplete="new-password" />
            <span className="mt-1 block text-xs font-normal text-slate-500">12+ characters, upper and lower case and a number.</span>
          </label>
        </div>

        <label className="block text-sm font-medium text-slate-700">
          Country of your head office
          <select className={inputClass} value={form.country} onChange={(e) => update('country', e.target.value)}>
            {config?.countries.map((country) => <option key={country} value={country}>{country}</option>)}
          </select>
        </label>

        {config?.turnstileSiteKey ? <div ref={turnstileRef} /> : null}

        {error ? <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p> : null}

        <button
          type="submit"
          disabled={submitting || !config || total === null || (slugState !== null && !slugState.available)}
          className="inline-flex w-full items-center justify-center gap-2 rounded-md bg-blue-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-60"
        >
          {submitting ? <><Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Saving…</> : 'Register and get payment details'}
        </button>
      </form>
    </main>
  );
}
