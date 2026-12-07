'use client';

import { useCallback, useEffect, useState } from 'react';
import { Download, Search, Trash2 } from 'lucide-react';

type Match = { id: number; name: string; email: string | null; phone: string | null; status: string | null; created: string | null };
type RequestRow = {
  id: number;
  request_type: 'access' | 'erasure';
  subject_hint: string;
  lead_ids: unknown;
  status: 'completed' | 'failed';
  handled_by_name: string | null;
  note: string | null;
  created_at: string;
};

const parseIds = (value: unknown): string => {
  const list = typeof value === 'string' ? (() => { try { return JSON.parse(value); } catch { return []; } })() : value;
  return Array.isArray(list) ? list.join(', ') : '';
};

export default function PrivacyRequestsPage() {
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [matches, setMatches] = useState<Match[] | null>(null);
  const [selected, setSelected] = useState<number[]>([]);
  const [note, setNote] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [requests, setRequests] = useState<RequestRow[]>([]);

  const loadRequests = useCallback(async () => {
    const response = await fetch('/api/admin/privacy/requests', { cache: 'no-store' });
    if (response.ok) setRequests((await response.json()).requests ?? []);
  }, []);
  useEffect(() => { void loadRequests(); }, [loadRequests]);

  const search = async () => {
    setMessage(null);
    setBusy(true);
    try {
      const params = new URLSearchParams();
      if (email.trim()) params.set('email', email.trim());
      if (phone.trim()) params.set('phone', phone.trim());
      const response = await fetch(`/api/admin/privacy/subjects?${params}`, { cache: 'no-store' });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Search failed');
      setMatches(result.matches);
      setSelected(result.matches.map((match: Match) => match.id));
    } catch (error) {
      setMessage({ kind: 'error', text: error instanceof Error ? error.message : 'Search failed' });
    } finally {
      setBusy(false);
    }
  };

  const body = () => JSON.stringify({ email, phone, leadIds: selected, note, confirm });

  const exportData = async () => {
    setMessage(null);
    setBusy(true);
    try {
      const response = await fetch('/api/admin/privacy/export', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body() });
      if (!response.ok) throw new Error((await response.json()).error || 'Export failed');
      const blob = await response.blob();
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = `personal-data-${new Date().toISOString().slice(0, 10)}.json`;
      link.click();
      URL.revokeObjectURL(link.href);
      setMessage({ kind: 'ok', text: 'Export downloaded. Send it to the person through a secure channel.' });
      void loadRequests();
    } catch (error) {
      setMessage({ kind: 'error', text: error instanceof Error ? error.message : 'Export failed' });
    } finally {
      setBusy(false);
    }
  };

  const erase = async () => {
    setMessage(null);
    setBusy(true);
    try {
      const response = await fetch('/api/admin/privacy/erase', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body() });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Erasure failed');
      const tables = Object.keys(result.summary.tables).length;
      setMessage({ kind: 'ok', text: `Erased: ${result.summary.leadIds.length} lead record(s), ${tables} table(s) updated, ${result.summary.filesDeleted} file(s) deleted.` });
      setMatches(null);
      setSelected([]);
      setConfirm('');
      void loadRequests();
    } catch (error) {
      setMessage({ kind: 'error', text: error instanceof Error ? error.message : 'Erasure failed' });
    } finally {
      setBusy(false);
    }
  };

  const input = 'mt-1 block w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-sm';
  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Privacy requests</h1>
        <p className="mt-1 text-sm text-slate-500">
          When a person asks for a copy of their data, or for it to be erased (GDPR, UAE PDPL). Check who they are before you act.
          Erasure keeps payment and contract records but removes everything that identifies the person. It cannot be undone.
        </p>
      </div>

      <div className="space-y-4 rounded-lg border border-slate-200 bg-white p-4">
        <div className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
          <label className="text-xs text-slate-500">Email
            <input className={input} type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          </label>
          <label className="text-xs text-slate-500">Phone
            <input className={input} value={phone} onChange={(e) => setPhone(e.target.value)} />
          </label>
          <button type="button" disabled={busy || (!email.trim() && !phone.trim())} onClick={() => void search()}
            className="rounded-md bg-slate-900 px-4 py-2 text-sm text-white disabled:opacity-40">
            <Search className="mr-1 inline h-4 w-4" /> Find records
          </button>
        </div>

        {matches ? (
          matches.length === 0 ? (
            <p className="text-sm text-slate-500">No lead records match. The export still covers other records with this email or phone.</p>
          ) : (
            <table className="min-w-full text-sm">
              <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
                <tr><th className="p-2" /><th className="p-2">Lead</th><th className="p-2">Name</th><th className="p-2">Email</th><th className="p-2">Phone</th><th className="p-2">Status</th><th className="p-2">Created</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {matches.map((match) => (
                  <tr key={match.id}>
                    <td className="p-2">
                      <input type="checkbox" aria-label={`Include lead ${match.id}`} checked={selected.includes(match.id)}
                        onChange={(e) => setSelected(e.target.checked ? [...selected, match.id] : selected.filter((id) => id !== match.id))} />
                    </td>
                    <td className="p-2">#{match.id}</td>
                    <td className="p-2">{match.name}</td>
                    <td className="p-2">{match.email}</td>
                    <td className="p-2">{match.phone}</td>
                    <td className="p-2">{match.status}</td>
                    <td className="p-2">{match.created}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )
        ) : null}

        {matches ? (
          <div className="grid gap-3 border-t border-slate-100 pt-4 sm:grid-cols-2">
            <label className="text-xs text-slate-500 sm:col-span-2">Reason or request reference (kept in the register)
              <input className={input} value={note} maxLength={1000} onChange={(e) => setNote(e.target.value)} />
            </label>
            <div>
              <button type="button" disabled={busy} onClick={() => void exportData()}
                className="rounded-md border border-slate-300 px-4 py-2 text-sm text-slate-800 hover:bg-slate-50 disabled:opacity-40">
                <Download className="mr-1 inline h-4 w-4" /> Export their data
              </button>
            </div>
            <div className="space-y-2 rounded-md border border-red-200 bg-red-50 p-3">
              <p className="text-xs text-red-800">Erase the selected records. Only the CEO can do this. Type ERASE to confirm.</p>
              <div className="flex gap-2">
                <input className="w-32 rounded-md border border-red-300 px-2 py-1.5 text-sm" value={confirm} onChange={(e) => setConfirm(e.target.value)} aria-label="Type ERASE to confirm" />
                <button type="button" disabled={busy || confirm !== 'ERASE' || !selected.length || !note.trim()} onClick={() => void erase()}
                  className="rounded-md bg-red-700 px-4 py-1.5 text-sm text-white disabled:opacity-40">
                  <Trash2 className="mr-1 inline h-4 w-4" /> Erase
                </button>
              </div>
            </div>
          </div>
        ) : null}

        {message ? (
          <p role={message.kind === 'error' ? 'alert' : 'status'}
            className={`rounded-md px-4 py-3 text-sm ${message.kind === 'error' ? 'bg-red-50 text-red-800' : 'bg-green-50 text-green-800'}`}>
            {message.text}
          </p>
        ) : null}
      </div>

      <div>
        <h2 className="mb-2 text-lg font-semibold text-slate-900">Register</h2>
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
          <table className="min-w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
              <tr><th className="p-3">When</th><th className="p-3">Request</th><th className="p-3">Person</th><th className="p-3">Leads</th><th className="p-3">Result</th><th className="p-3">By</th><th className="p-3">Reason</th></tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {requests.length === 0 ? (
                <tr><td colSpan={7} className="p-6 text-center text-slate-500">No requests yet.</td></tr>
              ) : requests.map((row) => (
                <tr key={row.id}>
                  <td className="whitespace-nowrap p-3 text-xs text-slate-600">{row.created_at}</td>
                  <td className="p-3">{row.request_type === 'erasure' ? 'Erasure' : 'Copy of data'}</td>
                  <td className="p-3 text-xs">{row.subject_hint}</td>
                  <td className="p-3 text-xs">{parseIds(row.lead_ids)}</td>
                  <td className={`p-3 text-xs ${row.status === 'failed' ? 'text-red-700' : 'text-green-700'}`}>{row.status}</td>
                  <td className="p-3 text-xs">{row.handled_by_name}</td>
                  <td className="max-w-xs break-words p-3 text-xs text-slate-500">{row.note}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
