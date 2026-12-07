'use client';

import { useEffect, useMemo, useState } from 'react';
import { Building2, KeyRound, Landmark, RefreshCw, Save, RotateCcw } from 'lucide-react';
import type { CompanyIdentity, CompanyIdentityPayload } from '@/lib/companyIdentity';
import { setCompanyIdentity } from '@/lib/companyIdentity';
import type { BranchAgreementProfile } from '@/lib/branchAgreementProfiles';

type Tab = 'company' | 'branches' | 'integrations';
type Message = { type: 'success' | 'error'; text: string } | null;

type SettingSummary = {
  key: string;
  label: string;
  secret: boolean;
  value?: string;
  source: 'workspace' | 'server' | 'default' | 'unset';
};

const COMPANY_FIELDS: Array<{ key: keyof CompanyIdentity; label: string; placeholder?: string; help?: string }> = [
  { key: 'displayName', label: 'Company name', placeholder: 'Acme Immigration' },
  { key: 'legalName', label: 'Registered legal name', placeholder: 'Acme Immigration Consultants LLC', help: 'Printed on agreements and receipts unless a branch has its own legal entity.' },
  { key: 'tradingAs', label: 'Trading as' },
  { key: 'address', label: 'Registered address' },
  { key: 'supportEmail', label: 'Support email' },
  { key: 'supportPhone', label: 'Support phone' },
  { key: 'website', label: 'Website', placeholder: 'https://' },
  { key: 'logoUrl', label: 'Logo URL', placeholder: 'https://… or /api/files/…' },
  { key: 'primaryColor', label: 'Brand colour', placeholder: '#1d4ed8' },
  { key: 'timezone', label: 'Timezone', placeholder: 'Asia/Dubai', help: 'IANA name; used for branches in countries the app does not recognise.' },
  { key: 'defaultCurrency', label: 'Default currency', placeholder: 'AED' },
];

const BRANCH_FIELDS: Array<{ key: string; label: string; long?: boolean; rtl?: boolean }> = [
  { key: 'legalNameEn', label: 'Legal name (English)' },
  { key: 'legalNameAr', label: 'Legal name (Arabic)', rtl: true },
  { key: 'addressEn', label: 'Address (English)' },
  { key: 'addressAr', label: 'Address (Arabic)', rtl: true },
  { key: 'regulatoryLineEn', label: 'Licence / registration line (English)' },
  { key: 'regulatoryLineAr', label: 'Licence / registration line (Arabic)', rtl: true },
  { key: 'contactLineEn', label: 'Contact line (English)' },
  { key: 'contactLineAr', label: 'Contact line (Arabic)', rtl: true },
  { key: 'idLabelEn', label: 'Client ID label (English)' },
  { key: 'idLabelAr', label: 'Client ID label (Arabic)', rtl: true },
  { key: 'currencyCode', label: 'Currency' },
  { key: 'taxLineEn', label: 'Tax line (English)' },
  { key: 'taxLineAr', label: 'Tax line (Arabic)', rtl: true },
  { key: 'governingLawEn', label: 'Governing law clause (English)', long: true },
  { key: 'governingLawAr', label: 'Governing law clause (Arabic)', long: true, rtl: true },
];

const SOURCE_LABEL: Record<SettingSummary['source'], string> = {
  workspace: 'Set for this workspace',
  server: 'From server configuration',
  default: 'Default',
  unset: 'Not set',
};

const inputClass = 'mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500';

const profileToForm = (profile: BranchAgreementProfile): Record<string, string> =>
  Object.fromEntries(BRANCH_FIELDS.map(({ key }) => [key, String((profile as unknown as Record<string, unknown>)[key] ?? '')]));

async function send<T>(url: string, method: string, body?: unknown): Promise<T> {
  const response = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(json.error || `Request failed (${response.status})`);
  return json as T;
}

function Notice({ message }: { message: Message }) {
  if (!message) return null;
  return (
    <div className={`rounded-md px-4 py-3 text-sm ${message.type === 'success' ? 'bg-green-50 text-green-800' : 'bg-red-50 text-red-800'}`}>
      {message.text}
    </div>
  );
}

export default function CompanySettingsPage() {
  const [tab, setTab] = useState<Tab>('company');
  const [identity, setIdentity] = useState<CompanyIdentityPayload | null>(null);
  const [company, setCompany] = useState<CompanyIdentity | null>(null);
  const [settings, setSettings] = useState<SettingSummary[]>([]);
  const [settingDraft, setSettingDraft] = useState<Record<string, string>>({});
  const [branchId, setBranchId] = useState<number | null>(null);
  const [branchForm, setBranchForm] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<Message>(null);

  const applyIdentity = (payload: CompanyIdentityPayload) => {
    setIdentity(payload);
    setCompany(payload.company);
    setCompanyIdentity(payload); // documents printed from now on use the new details
  };

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [payload, integration] = await Promise.all([
          send<CompanyIdentityPayload>('/api/company-profile', 'GET'),
          send<{ settings: SettingSummary[] }>('/api/admin/settings/integrations', 'GET'),
        ]);
        if (cancelled) return;
        applyIdentity(payload);
        setSettings(integration.settings);
        if (payload.branches[0]) setBranchId(payload.branches[0].branchId);
      } catch (error) {
        if (!cancelled) setMessage({ type: 'error', text: error instanceof Error ? error.message : 'Failed to load' });
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const selectedBranch = useMemo(
    () => identity?.branches.find((branch) => branch.branchId === branchId) ?? null,
    [identity, branchId],
  );

  useEffect(() => {
    if (selectedBranch) setBranchForm(profileToForm(selectedBranch.profile));
  }, [selectedBranch]);

  const run = async (task: () => Promise<string>) => {
    setSaving(true);
    setMessage(null);
    try {
      setMessage({ type: 'success', text: await task() });
    } catch (error) {
      setMessage({ type: 'error', text: error instanceof Error ? error.message : 'Save failed' });
    } finally {
      setSaving(false);
    }
  };

  const saveCompany = () => run(async () => {
    if (!company) return 'Nothing to save';
    applyIdentity(await send<CompanyIdentityPayload>('/api/admin/company-profile', 'PUT', { company }));
    return 'Company profile saved.';
  });

  const saveBranch = () => run(async () => {
    if (!branchId) return 'Choose a branch';
    applyIdentity(await send<CompanyIdentityPayload>(`/api/admin/company-profile/branches/${branchId}`, 'PUT', { profile: branchForm }));
    return 'Branch legal entity saved.';
  });

  const resetBranch = () => run(async () => {
    if (!branchId) return 'Choose a branch';
    applyIdentity(await send<CompanyIdentityPayload>(`/api/admin/company-profile/branches/${branchId}`, 'DELETE'));
    return 'Branch reset to the default.';
  });

  const saveSettings = () => run(async () => {
    const changes = Object.fromEntries(Object.entries(settingDraft).filter(([, value]) => value !== undefined));
    if (!Object.keys(changes).length) return 'Nothing changed';
    const result = await send<{ settings: SettingSummary[] }>('/api/admin/settings/integrations', 'PUT', { settings: changes });
    setSettings(result.settings);
    setSettingDraft({});
    return 'Integration settings saved.';
  });

  if (loading) {
    return (
      <div className="flex h-64 items-center justify-center text-slate-500">
        <RefreshCw className="mr-2 h-5 w-5 animate-spin" /> Loading company settings…
      </div>
    );
  }

  const tabs = [
    { id: 'company' as const, label: 'Company', icon: Building2 },
    { id: 'branches' as const, label: 'Branch legal entities', icon: Landmark },
    { id: 'integrations' as const, label: 'Integrations', icon: KeyRound },
  ];

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Company settings</h1>
        <p className="mt-1 text-sm text-slate-500">
          Your company&apos;s identity on agreements, receipts and reports, and its integrations.
        </p>
      </div>

      <Notice message={message} />

      <div className="rounded-lg border border-slate-200 bg-white">
        <div className="border-b border-slate-200">
          <nav className="flex gap-6 px-6" aria-label="Tabs">
            {tabs.map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                onClick={() => { setTab(id); setMessage(null); }}
                className={`flex items-center gap-2 border-b-2 py-4 text-sm font-medium ${
                  tab === id ? 'border-blue-600 text-blue-600' : 'border-transparent text-slate-500 hover:text-slate-700'
                }`}
              >
                <Icon className="h-4 w-4" /> {label}
              </button>
            ))}
          </nav>
        </div>

        <div className="space-y-5 p-6">
          {tab === 'company' && company && (
            <>
              <div className="grid gap-4 sm:grid-cols-2">
                {COMPANY_FIELDS.map(({ key, label, placeholder, help }) => (
                  <label key={key} className="block text-sm font-medium text-slate-700">
                    {label}
                    <input
                      className={inputClass}
                      value={company[key]}
                      placeholder={placeholder}
                      onChange={(event) => setCompany({ ...company, [key]: event.target.value })}
                    />
                    {help ? <span className="mt-1 block text-xs font-normal text-slate-500">{help}</span> : null}
                  </label>
                ))}
              </div>
              <div className="flex justify-end">
                <button onClick={saveCompany} disabled={saving} className="inline-flex items-center gap-2 rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50">
                  <Save className="h-4 w-4" /> Save company profile
                </button>
              </div>
            </>
          )}

          {tab === 'branches' && identity && (
            <>
              <p className="text-sm text-slate-600">
                The legal entity each branch contracts as. A branch without its own entry uses the company profile
                {identity.legacyTemplates ? ' (this workspace keeps its original branch contracts for branches without an entry)' : ''}.
              </p>
              <label className="block text-sm font-medium text-slate-700">
                Branch
                <select className={inputClass} value={branchId ?? ''} onChange={(event) => setBranchId(Number(event.target.value))}>
                  {identity.branches.map((branch) => (
                    <option key={branch.branchId} value={branch.branchId}>
                      {branch.name || branch.abbrv || `Branch ${branch.branchId}`}{branch.stored ? ' — own entity' : ''}
                    </option>
                  ))}
                </select>
              </label>
              {selectedBranch && (
                <>
                  <div className="grid gap-4 sm:grid-cols-2">
                    {BRANCH_FIELDS.map(({ key, label, long, rtl }) => (
                      <label key={key} className={`block text-sm font-medium text-slate-700 ${long ? 'sm:col-span-2' : ''}`}>
                        {label}
                        {long ? (
                          <textarea rows={4} dir={rtl ? 'rtl' : undefined} className={inputClass} value={branchForm[key] ?? ''}
                            onChange={(event) => setBranchForm({ ...branchForm, [key]: event.target.value })} />
                        ) : (
                          <input dir={rtl ? 'rtl' : undefined} className={inputClass} value={branchForm[key] ?? ''}
                            onChange={(event) => setBranchForm({ ...branchForm, [key]: event.target.value })} />
                        )}
                      </label>
                    ))}
                  </div>
                  <div className="flex justify-end gap-3">
                    {selectedBranch.stored && (
                      <button onClick={resetBranch} disabled={saving} className="inline-flex items-center gap-2 rounded-md border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50">
                        <RotateCcw className="h-4 w-4" /> Reset to default
                      </button>
                    )}
                    <button onClick={saveBranch} disabled={saving} className="inline-flex items-center gap-2 rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50">
                      <Save className="h-4 w-4" /> Save branch entity
                    </button>
                  </div>
                </>
              )}
            </>
          )}

          {tab === 'integrations' && (
            <>
              <p className="text-sm text-slate-600">
                Secret values are never shown again after saving; type a new value to replace one, or clear the field and save to remove it.
                Public lead forms accept submissions only once an intake API key or Turnstile secret is set.
              </p>
              <div className="space-y-4">
                {settings.map((setting) => (
                  <label key={setting.key} className="block text-sm font-medium text-slate-700">
                    <span className="flex items-center justify-between">
                      {setting.label}
                      <span className={`text-xs font-normal ${setting.source === 'unset' ? 'text-amber-600' : 'text-slate-500'}`}>
                        {SOURCE_LABEL[setting.source]}
                      </span>
                    </span>
                    <input
                      className={inputClass}
                      type={setting.secret ? 'password' : 'text'}
                      autoComplete="off"
                      placeholder={setting.secret ? (setting.source === 'unset' ? 'Not set' : '•••••••• (unchanged)') : ''}
                      value={settingDraft[setting.key] ?? (setting.secret ? '' : setting.value ?? '')}
                      onChange={(event) => setSettingDraft({ ...settingDraft, [setting.key]: event.target.value })}
                    />
                  </label>
                ))}
              </div>
              <div className="flex justify-end">
                <button onClick={saveSettings} disabled={saving} className="inline-flex items-center gap-2 rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50">
                  <Save className="h-4 w-4" /> Save integrations
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
