// The workspace's own identity (company profile + each branch's legal
// entity), as the browser knows it. Loaded once per page from
// /api/company-profile by <CompanyIdentityLoader /> and read synchronously by
// the receipt / agreement / report printers, which run in the browser.
//
// Never populated on the server: one server process serves many companies,
// so server code resolves the identity per request (src/lib/companyProfile.ts)
// and passes it along explicitly.

import type { BranchAgreementProfile } from './branchAgreementProfiles';

export type CompanyIdentity = {
  displayName: string;
  legalName: string;
  tradingAs: string;
  logoUrl: string;
  primaryColor: string;
  supportEmail: string;
  supportPhone: string;
  website: string;
  address: string;
  timezone: string;
  defaultCurrency: string;
};

export type BranchIdentity = {
  branchId: number;
  abbrv: string;
  name: string;
  /** The profile in effect (stored, DM legacy, or built from the company profile). */
  profile: BranchAgreementProfile;
  /** True when the branch has its own stored legal profile. */
  stored: boolean;
};

export type CompanyIdentityPayload = {
  multiTenant: boolean;
  legacyTemplates: boolean;
  company: CompanyIdentity;
  branches: BranchIdentity[];
  /** For a branch not in the list. */
  fallbackProfile: BranchAgreementProfile;
};

let loaded: CompanyIdentityPayload | null = null;
const listeners = new Set<() => void>();

const normalizeKey = (abbrv: string | null | undefined) => String(abbrv || '').trim().toLowerCase();

/** Browser only. */
export function setCompanyIdentity(payload: CompanyIdentityPayload): void {
  if (typeof window === 'undefined') return;
  loaded = payload;
  for (const listener of listeners) listener();
}

export const getLoadedCompanyIdentity = (): CompanyIdentityPayload | null =>
  typeof window === 'undefined' ? null : loaded;

export function subscribeCompanyIdentity(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The loaded profile for a branch (or the workspace fallback); null before loading. */
export function lookupLoadedBranchProfile(abbrv: string | null | undefined): BranchAgreementProfile | null {
  const identity = getLoadedCompanyIdentity();
  if (!identity) return null;
  const key = normalizeKey(abbrv);
  return identity.branches.find((branch) => normalizeKey(branch.abbrv) === key)?.profile ?? identity.fallbackProfile;
}

/**
 * Whether this build serves several companies (NEXT_PUBLIC_TENANCY_MODE,
 * set alongside TENANCY_MODE). Decides the before-loading default: DM's own
 * details for the single-company build, blanks otherwise.
 */
export const isMultiTenantBuild = (): boolean =>
  getLoadedCompanyIdentity()?.multiTenant
  ?? (String(process.env.NEXT_PUBLIC_TENANCY_MODE || process.env.TENANCY_MODE || '').toLowerCase() === 'multi');

/**
 * DM Consultants' own wording for their workspace (and the single-company
 * build before the profile has loaded); the company's own otherwise.
 */
export function usesLegacyDmIdentity(): boolean {
  const identity = getLoadedCompanyIdentity();
  if (identity) return identity.legacyTemplates;
  return !isMultiTenantBuild();
}

/** Name to print on documents and page titles. */
export function companyDisplayName(fallback = ''): string {
  const company = getLoadedCompanyIdentity()?.company;
  return company?.displayName || company?.legalName || fallback;
}
