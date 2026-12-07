'use client';

import { useCallback, useEffect, useState } from 'react';
import { RefreshCw, ShieldAlert, ShieldCheck } from 'lucide-react';

type Entry = {
  id: number;
  occurred_at: string;
  event: string;
  outcome: 'success' | 'failure';
  actor_type: string;
  actor_id: string | null;
  actor_name: string | null;
  target_type: string | null;
  target_id: string | null;
  ip: string | null;
  user_agent: string | null;
  detail: unknown;
};

const EVENT_LABELS: Record<string, string> = {
  'auth.login': 'Sign-in',
  'auth.mfa_verify': 'Two-step code',
  'auth.logout': 'Sign-out',
  'auth.mfa_enrolled': 'Two-step turned on',
  'auth.mfa_disabled': 'Two-step turned off',
  'auth.password_changed': 'Password changed',
  'auth.password_reset_by_admin': 'Password reset by admin',
  'auth.session_reuse': 'Stolen session blocked',
  'client.login': 'Client portal sign-in',
  'client.password_changed': 'Client password changed',
  'user.created': 'User created',
  'user.updated': 'User changed',
  'user.status_changed': 'User access changed',
  'role.created': 'Role created',
  'role.updated': 'Role changed',
  'role.deleted': 'Role deleted',
  'permissions.updated': 'Role permissions changed',
  'settings.updated': 'Settings changed',
  'data.exported': 'Data exported',
  'privacy.subject_exported': 'Personal data exported (request)',
  'privacy.subject_erased': 'Personal data erased (request)',
};

const FILTERS: Array<[string, string]> = [
  ['', 'All events'],
  ['auth.', 'Sign-in and passwords'],
  ['auth.login', 'Sign-ins only'],
  ['user.', 'Users'],
  ['role.', 'Roles'],
  ['permissions.updated', 'Permissions'],
  ['settings.updated', 'Settings'],
  ['data.exported', 'Exports'],
  ['client.', 'Client portal'],
  ['privacy.', 'Privacy requests'],
];

const formatTime = (utc: string) => {
  const time = Date.parse(`${utc.replace(' ', 'T')}${/[zZ]$/.test(utc) ? '' : 'Z'}`);
  return Number.isNaN(time) ? utc : new Date(time).toLocaleString();
};

const describeDetail = (detail: unknown) => {
  if (!detail) return '';
  const value = typeof detail === 'string' ? (() => { try { return JSON.parse(detail); } catch { return detail; } })() : detail;
  if (typeof value !== 'object' || value === null) return String(value);
  return Object.entries(value as Record<string, unknown>)
    .map(([key, item]) => `${key}: ${typeof item === 'object' ? JSON.stringify(item) : String(item)}`)
    .join(' · ');
};

export default function SecurityLogPage() {
  const [event, setEvent] = useState('');
  const [outcome, setOutcome] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<{ entries: Entry[]; pages: number; total: number; retentionDays: number } | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    const params = new URLSearchParams({ page: String(page) });
    if (event) params.set('event', event);
    if (outcome) params.set('outcome', outcome);
    if (from) params.set('from', from);
    if (to) params.set('to', to);
    try {
      const response = await fetch(`/api/admin/security-log?${params}`, { cache: 'no-store' });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Could not load the security log');
      setData(result);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Could not load the security log');
    } finally {
      setLoading(false);
    }
  }, [event, outcome, from, to, page]);

  useEffect(() => {
    void load();
  }, [load]);

  const select = 'rounded-md border border-slate-300 px-2.5 py-1.5 text-sm';
  return (
    <div className="mx-auto max-w-7xl space-y-4">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Security log</h1>
        <p className="mt-1 text-sm text-slate-500">
          Sign-ins, password and two-step changes, changes to users, roles and settings, and data exports in this workspace.
          {data ? ` Kept for ${data.retentionDays} days.` : ''}
        </p>
      </div>

      <div className="flex flex-wrap items-end gap-3 rounded-lg border border-slate-200 bg-white p-4">
        <label className="text-xs text-slate-500">Event
          <select className={`${select} mt-1 block`} value={event} onChange={(e) => { setEvent(e.target.value); setPage(1); }}>
            {FILTERS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <label className="text-xs text-slate-500">Result
          <select className={`${select} mt-1 block`} value={outcome} onChange={(e) => { setOutcome(e.target.value); setPage(1); }}>
            <option value="">Any</option>
            <option value="failure">Failed / blocked</option>
            <option value="success">Succeeded</option>
          </select>
        </label>
        <label className="text-xs text-slate-500">From
          <input type="date" className={`${select} mt-1 block`} value={from} onChange={(e) => { setFrom(e.target.value); setPage(1); }} />
        </label>
        <label className="text-xs text-slate-500">To
          <input type="date" className={`${select} mt-1 block`} value={to} onChange={(e) => { setTo(e.target.value); setPage(1); }} />
        </label>
        <button type="button" onClick={() => void load()} className="ml-auto rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50">
          <RefreshCw className={`inline h-4 w-4 ${loading ? 'animate-spin' : ''}`} /> Refresh
        </button>
      </div>

      {error ? <p role="alert" className="rounded-md bg-red-50 px-4 py-3 text-sm text-red-800">{error}</p> : null}

      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
        <table className="min-w-full text-sm">
          <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
            <tr>
              <th className="p-3">When</th>
              <th className="p-3">Event</th>
              <th className="p-3">Who</th>
              <th className="p-3">On</th>
              <th className="p-3">From</th>
              <th className="p-3">Details</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {data?.entries.length === 0 ? (
              <tr><td colSpan={6} className="p-6 text-center text-slate-500">No events.</td></tr>
            ) : data?.entries.map((entry) => (
              <tr key={entry.id} className="align-top">
                <td className="whitespace-nowrap p-3 text-xs text-slate-600">{formatTime(entry.occurred_at)}</td>
                <td className="p-3">
                  <span className="flex items-center gap-1.5">
                    {entry.outcome === 'failure'
                      ? <ShieldAlert className="h-4 w-4 shrink-0 text-red-600" aria-label="Failed" />
                      : <ShieldCheck className="h-4 w-4 shrink-0 text-green-600" aria-label="Succeeded" />}
                    {EVENT_LABELS[entry.event] ?? entry.event}
                  </span>
                </td>
                <td className="p-3 text-xs">
                  {entry.actor_name || (entry.actor_id ? `${entry.actor_type} #${entry.actor_id}` : <span className="text-slate-400">unknown</span>)}
                  {entry.actor_type !== 'employee' ? <span className="ml-1 text-slate-400">({entry.actor_type})</span> : null}
                </td>
                <td className="p-3 text-xs text-slate-600">{entry.target_type ? `${entry.target_type}${entry.target_id ? ` #${entry.target_id}` : ''}` : ''}</td>
                <td className="p-3 text-xs text-slate-600" title={entry.user_agent ?? undefined}>{entry.ip ?? ''}</td>
                <td className="max-w-md break-words p-3 text-xs text-slate-500">{describeDetail(entry.detail)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {data && data.pages > 1 ? (
        <div className="flex items-center justify-between text-sm text-slate-600">
          <span>{data.total} events</span>
          <div className="flex gap-2">
            <button type="button" disabled={page <= 1} onClick={() => setPage(page - 1)} className="rounded-md border border-slate-300 px-3 py-1 disabled:opacity-40">Previous</button>
            <span className="px-2 py-1">Page {page} of {data.pages}</span>
            <button type="button" disabled={page >= data.pages} onClick={() => setPage(page + 1)} className="rounded-md border border-slate-300 px-3 py-1 disabled:opacity-40">Next</button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
