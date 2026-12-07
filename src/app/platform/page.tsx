'use client';

// Platform console: platform admins confirm payments (which activates or
// extends a workspace), manage workspaces, and set prices and payment
// instructions. Served only on PLATFORM_ADMIN_HOSTS (the API answers 404
// elsewhere).

import { useCallback, useEffect, useState } from 'react';
import { Loader2, LogOut, RefreshCw, ShieldCheck } from 'lucide-react';
import { formatDate, formatMoney } from '@/components/billing/useBilling';

type Me = { id: number; username: string; name: string };
type Tab = 'payments' | 'workspaces' | 'settings' | 'audit';

async function api<T = Record<string, unknown>>(url: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetch(url, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: 'no-store',
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(result.error || `Request failed (${response.status})`), { status: response.status });
  return result as T;
}

const input = 'rounded-md border border-slate-300 px-2.5 py-1.5 text-sm';
const primary = 'rounded-md bg-slate-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-700 disabled:opacity-50';
const secondary = 'rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-50';

export default function PlatformConsole() {
  const [me, setMe] = useState<Me | null>(null);
  const [checked, setChecked] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [tab, setTab] = useState<Tab>('payments');

  const loadMe = useCallback(async () => {
    try {
      setMe(await api<Me>('/api/platform/me'));
    } catch (error) {
      if ((error as { status?: number }).status === 404) setUnavailable(true);
      setMe(null);
    } finally {
      setChecked(true);
    }
  }, []);
  useEffect(() => {
    void loadMe();
  }, [loadMe]);

  if (unavailable) return <main className="p-10 text-sm text-slate-500">Not found.</main>;
  if (!checked) return <main className="p-10 text-slate-500"><Loader2 className="h-5 w-5 animate-spin" /></main>;
  if (!me) return <SignIn onDone={loadMe} />;

  return (
    <main className="min-h-screen bg-slate-50">
      <header className="flex items-center justify-between border-b border-slate-200 bg-white px-6 py-3">
        <div className="flex items-center gap-2 font-semibold text-slate-900"><ShieldCheck className="h-5 w-5" /> Platform console</div>
        <div className="flex items-center gap-3 text-sm text-slate-600">
          {me.name}
          <button
            type="button"
            className={secondary}
            onClick={async () => {
              await api('/api/platform/auth/logout', 'POST').catch(() => {});
              setMe(null);
            }}
          >
            <LogOut className="inline h-4 w-4" /> Sign out
          </button>
        </div>
      </header>
      <nav className="flex gap-1 border-b border-slate-200 bg-white px-6">
        {(['payments', 'workspaces', 'settings', 'audit'] as Tab[]).map((value) => (
          <button
            key={value}
            type="button"
            onClick={() => setTab(value)}
            className={`border-b-2 px-3 py-2 text-sm capitalize ${tab === value ? 'border-slate-900 font-medium text-slate-900' : 'border-transparent text-slate-500 hover:text-slate-800'}`}
          >
            {value}
          </button>
        ))}
      </nav>
      <div className="mx-auto max-w-6xl p-6">
        {tab === 'payments' && <Payments />}
        {tab === 'workspaces' && <Workspaces />}
        {tab === 'settings' && <Settings />}
        {tab === 'audit' && <Audit />}
      </div>
    </main>
  );
}

// ── sign in ─────────────────────────────────────────────────────────────────

function SignIn({ onDone }: { onDone: () => void }) {
  const [step, setStep] = useState<'password' | 'verify' | 'enrol'>('password');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [enrolment, setEnrolment] = useState<{ secret: string; otpauthUrl: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      if (step === 'password') {
        const result = await api<{ mfa: 'verify' | 'enrol'; secret?: string; otpauthUrl?: string }>('/api/platform/auth/login', 'POST', { username, password });
        setPassword('');
        if (result.mfa === 'enrol') setEnrolment({ secret: result.secret!, otpauthUrl: result.otpauthUrl! });
        setStep(result.mfa);
      } else {
        await api('/api/platform/auth/mfa', 'POST', { code });
        onDone();
      }
    } catch (submitError) {
      const message = submitError instanceof Error ? submitError.message : 'Sign-in failed';
      setError(message);
      if (message === 'Sign in again') setStep('password');
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-50 p-6">
      <form onSubmit={submit} className="w-full max-w-sm space-y-4 rounded-xl border border-slate-200 bg-white p-8 shadow-sm">
        <h1 className="flex items-center gap-2 text-lg font-semibold text-slate-900"><ShieldCheck className="h-5 w-5" /> Platform console</h1>
        {step === 'password' ? (
          <>
            <label className="block text-sm text-slate-700">Username
              <input className={`${input} mt-1 block w-full`} value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" required />
            </label>
            <label className="block text-sm text-slate-700">Password
              <input className={`${input} mt-1 block w-full`} type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
            </label>
          </>
        ) : (
          <>
            {step === 'enrol' && enrolment ? (
              <div className="space-y-2 text-sm text-slate-700">
                <p>Two-step sign-in is required. Add this account to an authenticator app (Google Authenticator, 1Password, Authy…) with this setup key:</p>
                <p className="break-all rounded-md bg-slate-100 p-2 font-mono text-xs">{enrolment.secret}</p>
                <p className="text-xs text-slate-500">Or open <a className="underline" href={enrolment.otpauthUrl}>this link</a> on the phone with the app.</p>
              </div>
            ) : (
              <p className="text-sm text-slate-700">Enter the 6-digit code from your authenticator app.</p>
            )}
            <label className="block text-sm text-slate-700">Code
              <input className={`${input} mt-1 block w-full font-mono tracking-widest`} inputMode="numeric" autoComplete="one-time-code" maxLength={6}
                value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} required autoFocus />
            </label>
          </>
        )}
        {error ? <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p> : null}
        <button type="submit" disabled={busy} className={`${primary} w-full py-2`}>{busy ? 'Checking…' : step === 'password' ? 'Continue' : 'Sign in'}</button>
      </form>
    </main>
  );
}

// ── payments ────────────────────────────────────────────────────────────────

type PaymentRow = {
  id: number; reference_code: string; kind: 'signup' | 'renewal'; plan: string; billing_interval: 'month' | 'year'; seats: number;
  amount: string; currency: string; status: string; payer_reference: string | null; payer_note: string | null; submitted_at: string | null;
  reviewed_by: string | null; reviewed_at: string | null; review_note: string | null; period_end: string | null; created_at: string;
  tenant_id: number | null; tenant_slug: string | null; tenant_name: string | null; tenant_paid_until: string | null; tenant_plan: string | null;
  request_id: number | null; company_name: string | null; request_slug: string | null; admin_name: string | null; admin_email: string | null;
  admin_username: string | null; country: string | null; request_status: string | null;
};

const STATUS_TONE: Record<string, string> = {
  awaiting_payment: 'bg-amber-100 text-amber-800',
  submitted: 'bg-blue-100 text-blue-800',
  processing: 'bg-blue-100 text-blue-800',
  confirmed: 'bg-green-100 text-green-800',
  rejected: 'bg-red-100 text-red-800',
  cancelled: 'bg-slate-100 text-slate-600',
};

function Payments() {
  const [filter, setFilter] = useState<'review' | 'open' | 'done' | 'all'>('review');
  const [rows, setRows] = useState<PaymentRow[] | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    setError('');
    try {
      setRows((await api<{ payments: PaymentRow[] }>(`/api/platform/payments?filter=${filter}`)).payments);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Could not load payments');
    }
  }, [filter]);
  useEffect(() => {
    void load();
  }, [load]);

  return (
    <section className="space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex gap-1">
          {([['review', 'To confirm'], ['open', 'All open'], ['done', 'Closed'], ['all', 'All']] as const).map(([value, label]) => (
            <button key={value} type="button" onClick={() => setFilter(value)} className={filter === value ? primary : secondary}>{label}</button>
          ))}
        </div>
        <button type="button" onClick={() => void load()} className={secondary}><RefreshCw className="inline h-4 w-4" /> Refresh</button>
      </div>
      {error ? <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p> : null}
      {rows === null ? <Loader2 className="h-5 w-5 animate-spin text-slate-400" /> : rows.length === 0 ? (
        <p className="rounded-lg border border-slate-200 bg-white p-6 text-sm text-slate-500">Nothing here.</p>
      ) : rows.map((row) => <PaymentCard key={row.id} row={row} onChanged={load} />)}
    </section>
  );
}

function PaymentCard({ row, onChanged }: { row: PaymentRow; onChanged: () => Promise<void> }) {
  const [mode, setMode] = useState<'idle' | 'confirm' | 'reject'>('idle');
  const [paidUntil, setPaidUntil] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const open = row.status === 'awaiting_payment' || row.status === 'submitted';
  const who = row.kind === 'signup' ? row.company_name : row.tenant_name;

  const act = async () => {
    setBusy(true);
    setError('');
    try {
      if (mode === 'confirm') await api(`/api/platform/payments/${row.id}/confirm`, 'POST', { paidUntil: paidUntil || null, note: note || null });
      else await api(`/api/platform/payments/${row.id}/reject`, 'POST', { note });
      setMode('idle');
      await onChanged();
    } catch (actError) {
      setError(actError instanceof Error ? actError.message : 'Failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <article className="rounded-lg border border-slate-200 bg-white p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="font-semibold text-slate-900">
            {who} <span className="ml-1 rounded bg-slate-100 px-1.5 py-0.5 text-xs font-normal text-slate-600">{row.kind === 'signup' ? 'New sign-up' : 'Renewal'}</span>
          </p>
          <p className="text-sm text-slate-500">
            <span className="capitalize">{row.plan}</span> · {row.seats} users · {row.billing_interval === 'month' ? 'monthly' : 'yearly'} ·{' '}
            <span className="font-mono">{row.kind === 'signup' ? row.request_slug : row.tenant_slug}</span>
            {row.kind === 'renewal' && row.tenant_paid_until ? ` · paid until ${formatDate(row.tenant_paid_until)}` : ''}
          </p>
          {row.kind === 'signup' ? (
            <p className="text-sm text-slate-500">{row.admin_name} · {row.admin_email} · {row.country}</p>
          ) : null}
        </div>
        <div className="text-right">
          <p className="text-lg font-semibold text-slate-900">{formatMoney(row.amount, row.currency)}</p>
          <p className="font-mono text-sm text-slate-700">{row.reference_code}</p>
          <span className={`mt-1 inline-block rounded-full px-2 py-0.5 text-xs ${STATUS_TONE[row.status] ?? ''}`}>{row.status.replace('_', ' ')}</span>
        </div>
      </div>
      <dl className="mt-3 grid gap-2 text-sm sm:grid-cols-3">
        <div><dt className="text-xs text-slate-500">Payer's transaction no.</dt><dd className="font-mono">{row.payer_reference || '—'}</dd></div>
        <div><dt className="text-xs text-slate-500">Reported</dt><dd>{row.submitted_at ? formatDate(row.submitted_at) : 'not yet'}</dd></div>
        <div><dt className="text-xs text-slate-500">Requested</dt><dd>{formatDate(row.created_at)}</dd></div>
        {row.payer_note ? <div className="sm:col-span-3"><dt className="text-xs text-slate-500">Payer's note</dt><dd className="whitespace-pre-wrap">{row.payer_note}</dd></div> : null}
        {row.reviewed_by ? (
          <div className="sm:col-span-3">
            <dt className="text-xs text-slate-500">Reviewed</dt>
            <dd>{row.reviewed_by} on {formatDate(row.reviewed_at)}{row.review_note ? ` - ${row.review_note}` : ''}{row.period_end ? ` · period until ${formatDate(row.period_end)}` : ''}</dd>
          </div>
        ) : null}
      </dl>

      {open && mode === 'idle' ? (
        <div className="mt-4 flex gap-2">
          <button type="button" className={primary} onClick={() => setMode('confirm')}>Confirm payment received</button>
          <button type="button" className={secondary} onClick={() => setMode('reject')}>Reject</button>
        </div>
      ) : null}
      {open && mode !== 'idle' ? (
        <div className="mt-4 space-y-3 rounded-md bg-slate-50 p-4">
          {mode === 'confirm' ? (
            <>
              <p className="text-sm text-slate-700">
                Check that {formatMoney(row.amount, row.currency)} with reference <span className="font-mono">{row.reference_code}</span> has arrived.{' '}
                {row.kind === 'signup' ? 'Confirming creates the workspace (takes up to a minute).' : 'Confirming extends the paid period and applies the plan.'}
              </p>
              <label className="block text-sm text-slate-700">
                Paid until (optional - default: one {row.billing_interval} from {row.kind === 'renewal' ? 'the current end, or today' : 'today'})
                <input type="date" className={`${input} ml-2`} value={paidUntil} onChange={(e) => setPaidUntil(e.target.value)} />
              </label>
            </>
          ) : (
            <p className="text-sm text-slate-700">The reason is shown to the company.</p>
          )}
          <label className="block text-sm text-slate-700">
            {mode === 'confirm' ? 'Note (optional)' : 'Reason'}
            <input className={`${input} mt-1 block w-full`} value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} />
          </label>
          {error ? <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p> : null}
          <div className="flex gap-2">
            <button type="button" className={primary} disabled={busy || (mode === 'reject' && note.trim().length < 3)} onClick={() => void act()}>
              {busy ? <><Loader2 className="inline h-4 w-4 animate-spin" /> Working…</> : mode === 'confirm' ? 'Confirm and activate' : 'Reject payment'}
            </button>
            <button type="button" className={secondary} disabled={busy} onClick={() => setMode('idle')}>Back</button>
          </div>
        </div>
      ) : null}
    </article>
  );
}

// ── workspaces ──────────────────────────────────────────────────────────────

type TenantRow = {
  id: number; slug: string; name: string; status: string; plan: string | null; trial_ends_at: string | null; paid_until: string | null;
  billing_interval: string | null; extra_seats: number; created_at: string; hosts: string | null; seats: number | null; branches: number | null;
  leads: number | null; storage_bytes: number | null; usage_date: string | null; lock: string | null;
  cancelled_at: string | null; purge_after: string | null; purged_at: string | null;
};

function Workspaces() {
  const [rows, setRows] = useState<TenantRow[] | null>(null);
  const [editing, setEditing] = useState<number | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try {
      setRows((await api<{ tenants: TenantRow[] }>('/api/platform/tenants')).tenants);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Could not load workspaces');
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const act = async (id: number, body: Record<string, unknown>) => {
    setError('');
    try {
      await api(`/api/platform/tenants/${id}`, 'POST', body);
      setEditing(null);
      await load();
    } catch (actError) {
      setError(actError instanceof Error ? actError.message : 'Failed');
    }
  };

  if (!rows) return <Loader2 className="h-5 w-5 animate-spin text-slate-400" />;
  return (
    <section className="space-y-3">
      {error ? <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p> : null}
      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
        <table className="min-w-full text-sm">
          <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
            <tr><th className="p-3">Workspace</th><th className="p-3">Status</th><th className="p-3">Plan</th><th className="p-3">Paid until</th><th className="p-3">Usage</th><th className="p-3" /></tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {rows.map((row) => (
              <tr key={row.id} className="align-top">
                <td className="p-3">
                  <p className="font-medium text-slate-900">{row.name}</p>
                  <p className="font-mono text-xs text-slate-500">{row.hosts || row.slug}</p>
                </td>
                <td className="p-3">
                  {row.purged_at ? 'deleted' : row.status}
                  {row.status === 'cancelled' && !row.purged_at && row.purge_after
                    ? <span className="block text-xs text-red-700">deleted on {formatDate(row.purge_after)}</span> : null}
                  {row.purged_at ? <span className="block text-xs text-slate-500">{formatDate(row.purged_at)}</span> : null}
                  {row.lock ? <span className="ml-1 rounded bg-red-100 px-1.5 text-xs text-red-800">read-only</span> : null}
                </td>
                <td className="p-3 capitalize">
                  {row.plan ?? <span className="normal-case text-slate-500">managed (all)</span>}
                  {row.plan ? <span className="block text-xs normal-case text-slate-500">+{row.extra_seats} users · {row.billing_interval ?? '—'}</span> : null}
                </td>
                <td className="p-3">{row.paid_until ? formatDate(row.paid_until) : row.trial_ends_at ? `trial ${formatDate(row.trial_ends_at)}` : '—'}</td>
                <td className="p-3 text-xs text-slate-600">
                  {row.usage_date ? <>{row.seats} users · {row.branches} branches · {row.leads} leads<br />{((row.storage_bytes ?? 0) / 1048576).toFixed(1)} MB</> : '—'}
                </td>
                <td className="p-3 text-right">
                  {row.purged_at ? null : editing === row.id ? (
                    <TenantEditor row={row} onAct={(body) => act(row.id, body)} onClose={() => setEditing(null)} />
                  ) : (
                    <button type="button" className={secondary} onClick={() => setEditing(row.id)}>Manage</button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function TenantEditor({ row, onAct, onClose }: { row: TenantRow; onAct: (body: Record<string, unknown>) => Promise<void>; onClose: () => void }) {
  const [plan, setPlan] = useState(row.plan ?? 'none');
  const [extraSeats, setExtraSeats] = useState(String(row.extra_seats));
  const [paidUntil, setPaidUntil] = useState(row.paid_until?.slice(0, 10) ?? '');
  return (
    <div className="ml-auto w-72 space-y-3 rounded-md bg-slate-50 p-3 text-left">
      {row.status === 'cancelled' ? (
        <div className="space-y-2">
          <p className="text-xs text-slate-600">Cancelled. Its data is deleted on {row.purge_after ? formatDate(row.purge_after) : '—'} unless restored.</p>
          <div className="flex gap-2">
            <button type="button" className={secondary} onClick={() => void onAct({ action: 'restore' })}>Restore (as suspended)</button>
            <button type="button" className={secondary} onClick={onClose}>Close</button>
          </div>
        </div>
      ) : <>
      <div className="flex gap-2">
        {row.status === 'suspended' ? (
          <button type="button" className={secondary} onClick={() => void onAct({ action: 'reactivate' })}>Reactivate</button>
        ) : (
          <button
            type="button"
            className={secondary}
            onClick={() => {
              if (window.confirm(`Suspend ${row.name}? Nobody can use it until it is reactivated.`)) void onAct({ action: 'suspend' });
            }}
          >
            Suspend
          </button>
        )}
        <button type="button" className={secondary} onClick={onClose}>Close</button>
      </div>
      <div className="space-y-1">
        <p className="text-xs text-slate-500">Paid until (goodwill extension or correction)</p>
        <div className="flex gap-2">
          <input type="date" className={input} value={paidUntil} onChange={(e) => setPaidUntil(e.target.value)} />
          <button type="button" className={primary} disabled={!paidUntil} onClick={() => void onAct({ action: 'set_paid_until', paidUntil })}>Set</button>
        </div>
      </div>
      <div className="space-y-1">
        <p className="text-xs text-slate-500">Plan and extra users</p>
        <div className="flex gap-2">
          <select className={input} value={plan} onChange={(e) => setPlan(e.target.value)}>
            <option value="starter">Starter</option>
            <option value="pro">Pro</option>
            <option value="enterprise">Enterprise</option>
            <option value="none">Managed (all, unbilled)</option>
          </select>
          <input type="number" min={0} className={`${input} w-16`} value={extraSeats} onChange={(e) => setExtraSeats(e.target.value)} disabled={plan === 'none'} />
          <button type="button" className={primary} onClick={() => void onAct({ action: 'set_plan', plan, extraSeats: Number(extraSeats) || 0 })}>Set</button>
        </div>
      </div>
      <div className="space-y-1 border-t border-slate-200 pt-2">
        <p className="text-xs text-slate-500">Close the workspace: nobody can use it, and its database and files are deleted after the retention period (it can be restored until then). Export it for the customer first if they asked for their data.</p>
        <button
          type="button"
          className="rounded-md border border-red-300 px-3 py-1.5 text-sm text-red-700 hover:bg-red-50"
          onClick={() => {
            const confirmSlug = window.prompt(`Cancel ${row.name}? Type its address (${row.slug}) to confirm.`);
            if (confirmSlug === null) return;
            const reason = window.prompt('Reason (kept in the audit log)');
            if (reason) void onAct({ action: 'cancel', confirmSlug, reason });
          }}
        >
          Cancel workspace
        </button>
      </div>
      </>}
    </div>
  );
}

// ── settings ────────────────────────────────────────────────────────────────

type SettingsShape = {
  paymentInstructions: string;
  currency: string;
  prices: Record<string, Record<'month' | 'year', number | null>>;
  seatPrice: Record<'month' | 'year', number | null>;
};
type PlanInfo = Record<string, { name: string; includedSeats: number; maxSeats: number | null }>;

const toField = (value: number | null) => (value === null ? '' : String(value));

type SettingsForm = { paymentInstructions: string; currency: string; prices: Record<string, Record<'month' | 'year', string>>; seatPrice: Record<'month' | 'year', string> };

const toForm = (settings: SettingsShape): SettingsForm => ({
  paymentInstructions: settings.paymentInstructions,
  currency: settings.currency,
  prices: Object.fromEntries(Object.entries(settings.prices).map(([plan, value]) => [plan, { month: toField(value.month), year: toField(value.year) }])),
  seatPrice: { month: toField(settings.seatPrice.month), year: toField(settings.seatPrice.year) },
});

function Settings() {
  const [plans, setPlans] = useState<PlanInfo>({});
  const [form, setForm] = useState<SettingsForm | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    void api<{ settings: SettingsShape; plans: PlanInfo }>('/api/platform/settings').then((result) => {
      setForm(toForm(result.settings));
      setPlans(result.plans);
    });
  }, []);

  if (!form) return <Loader2 className="h-5 w-5 animate-spin text-slate-400" />;
  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    setMessage(null);
    try {
      const result = await api<{ settings: SettingsShape }>('/api/platform/settings', 'PUT', form);
      setForm(toForm(result.settings));
      setMessage({ ok: true, text: 'Saved.' });
    } catch (saveError) {
      setMessage({ ok: false, text: saveError instanceof Error ? saveError.message : 'Could not save' });
    }
  };

  return (
    <form onSubmit={save} className="space-y-6 rounded-lg border border-slate-200 bg-white p-6">
      <div>
        <h2 className="font-semibold text-slate-900">Payment instructions</h2>
        <p className="text-sm text-slate-500">
          Shown to companies with the amount and their reference - bank name, account name, IBAN / account number, SWIFT, other ways to pay.
          Sign-up stays closed until this is filled in.
        </p>
        <textarea rows={7} className={`${input} mt-2 block w-full font-mono`} value={form.paymentInstructions}
          onChange={(e) => setForm({ ...form, paymentInstructions: e.target.value })} maxLength={4000} />
      </div>
      <div>
        <h2 className="font-semibold text-slate-900">Prices</h2>
        <p className="text-sm text-slate-500">Leave a price empty to stop offering that plan for that period.</p>
        <label className="mt-2 block text-sm text-slate-700">Currency
          <input className={`${input} ml-2 w-20 uppercase`} value={form.currency} maxLength={3} onChange={(e) => setForm({ ...form, currency: e.target.value.toUpperCase() })} />
        </label>
        <table className="mt-3 text-sm">
          <thead className="text-left text-xs text-slate-500"><tr><th className="pr-4">Plan</th><th className="pr-4">Monthly</th><th>Yearly</th></tr></thead>
          <tbody>
            {Object.entries(form.prices).map(([plan, value]) => (
              <tr key={plan}>
                <td className="py-1 pr-4">{plans[plan]?.name ?? plan} <span className="text-xs text-slate-500">({plans[plan]?.includedSeats} users incl.)</span></td>
                {(['month', 'year'] as const).map((interval) => (
                  <td key={interval} className="py-1 pr-4">
                    <input className={`${input} w-28`} inputMode="decimal" value={value[interval]}
                      onChange={(e) => setForm({ ...form, prices: { ...form.prices, [plan]: { ...value, [interval]: e.target.value } } })} />
                  </td>
                ))}
              </tr>
            ))}
            <tr>
              <td className="py-1 pr-4">Each extra user</td>
              {(['month', 'year'] as const).map((interval) => (
                <td key={interval} className="py-1 pr-4">
                  <input className={`${input} w-28`} inputMode="decimal" value={form.seatPrice[interval]}
                    onChange={(e) => setForm({ ...form, seatPrice: { ...form.seatPrice, [interval]: e.target.value } })} />
                </td>
              ))}
            </tr>
          </tbody>
        </table>
      </div>
      {message ? <p className={`rounded-md px-3 py-2 text-sm ${message.ok ? 'bg-green-50 text-green-800' : 'bg-red-50 text-red-800'}`}>{message.text}</p> : null}
      <button type="submit" className={primary}>Save settings</button>
    </form>
  );
}

// ── audit ───────────────────────────────────────────────────────────────────

type AuditRow = { id: number; tenant_slug: string | null; actor: string; action: string; detail: unknown; created_at: string };

function Audit() {
  const [rows, setRows] = useState<AuditRow[] | null>(null);
  useEffect(() => {
    void api<{ entries: AuditRow[] }>('/api/platform/audit').then((result) => setRows(result.entries));
  }, []);
  if (!rows) return <Loader2 className="h-5 w-5 animate-spin text-slate-400" />;
  return (
    <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
      <table className="min-w-full text-sm">
        <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
          <tr><th className="p-3">When (UTC)</th><th className="p-3">Who</th><th className="p-3">Workspace</th><th className="p-3">What</th><th className="p-3">Detail</th></tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {rows.map((row) => (
            <tr key={row.id} className="align-top">
              <td className="whitespace-nowrap p-3 text-xs">{row.created_at}</td>
              <td className="p-3 text-xs">{row.actor}</td>
              <td className="p-3 font-mono text-xs">{row.tenant_slug ?? '—'}</td>
              <td className="p-3 text-xs">{row.action}</td>
              <td className="max-w-md break-all p-3 font-mono text-xs text-slate-500">{row.detail ? (typeof row.detail === 'string' ? row.detail : JSON.stringify(row.detail)) : ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
