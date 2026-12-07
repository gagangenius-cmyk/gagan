'use client';

import { useEffect, useRef, useState } from 'react';
import { Building2, CheckCircle2, Loader2 } from 'lucide-react';

type SignupConfig = {
  rootDomain: string;
  countries: string[];
  trial: { days: number; plan: string; seats: number };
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
  const [config, setConfig] = useState<SignupConfig | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [form, setForm] = useState<Form>({ companyName: '', slug: '', adminName: '', adminEmail: '', adminUsername: '', password: '', country: '' });
  const [slugTouched, setSlugTouched] = useState(false);
  const [slugState, setSlugState] = useState<{ available: boolean; reason?: string } | null>(null);
  const [turnstileToken, setTurnstileToken] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [loginUrl, setLoginUrl] = useState('');
  const turnstileRef = useRef<HTMLDivElement>(null);
  const widgetId = useRef<string | null>(null);

  useEffect(() => {
    fetch('/api/signup', { cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) throw new Error();
        const data = (await response.json()) as SignupConfig;
        setConfig(data);
        setForm((current) => ({ ...current, country: data.countries[0] || '' }));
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

  const update = (key: keyof Form, value: string) => {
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
      if (!response.ok) throw new Error(result.error || 'Your workspace could not be created');
      setLoginUrl(result.loginUrl);
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : 'Your workspace could not be created');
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

  if (loginUrl) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-slate-50 p-6">
        <div className="max-w-md rounded-xl border border-slate-200 bg-white p-8 text-center shadow-sm">
          <CheckCircle2 className="mx-auto h-10 w-10 text-green-600" aria-hidden />
          <h1 className="mt-3 text-xl font-semibold text-slate-900">Your workspace is ready</h1>
          <p className="mt-2 text-sm text-slate-600">Sign in with the username and password you just chose.</p>
          <a href={loginUrl} className="mt-6 inline-block rounded-md bg-blue-600 px-5 py-2.5 text-sm font-medium text-white hover:bg-blue-700">
            Go to {new URL(loginUrl).host}
          </a>
        </div>
      </main>
    );
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-50 p-6">
      <form onSubmit={submit} className="w-full max-w-lg space-y-5 rounded-xl border border-slate-200 bg-white p-8 shadow-sm" noValidate>
        <div>
          <Building2 className="h-8 w-8 text-blue-600" aria-hidden />
          <h1 className="mt-2 text-2xl font-bold text-slate-900">Start your free trial</h1>
          {config ? (
            <p className="mt-1 text-sm text-slate-600">
              {config.trial.days} days of the {config.trial.plan} plan for up to {config.trial.seats} users. No card needed.
            </p>
          ) : null}
        </div>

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
          disabled={submitting || !config || (slugState !== null && !slugState.available)}
          className="inline-flex w-full items-center justify-center gap-2 rounded-md bg-blue-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-60"
        >
          {submitting ? <><Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Creating your workspace… (up to a minute)</> : 'Create workspace'}
        </button>
      </form>
    </main>
  );
}
