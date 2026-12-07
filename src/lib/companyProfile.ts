// Server side of the workspace identity: crm_company_profile (one row) and
// crm_branch_legal_profiles, read from the current company's database.
//
// Effective legal profile of a branch, in order:
//   1. its stored row in crm_branch_legal_profiles (generic template);
//   2. DM Consultants' hardcoded profile - only for the DM workspace
//      (legacy_dm_templates = 1, or any single-company deployment);
//   3. built from the company profile and the branch record.
// A company therefore never sees another company's legal details.

import { QueryTypes } from 'sequelize';
import { sequelize } from '@/lib/sequelize';
import { isMultiTenant } from '@/lib/tenancy/host';
import { tenantKeyPrefix } from '@/lib/tenancy/context';
import {
  BLANK_AGREEMENT_PROFILE,
  getLegacyBranchAgreementProfile,
  type BranchAgreementProfile,
} from '@/lib/branchAgreementProfiles';
import type { BranchIdentity, CompanyIdentity, CompanyIdentityPayload } from '@/lib/companyIdentity';

type CompanyRow = {
  display_name: string;
  legal_name: string;
  trading_as: string;
  logo_url: string;
  primary_color: string;
  support_email: string;
  support_phone: string;
  website: string;
  address: string;
  timezone: string;
  default_currency: string;
  legacy_dm_templates: number;
};

type BranchRow = {
  id: number;
  name: string | null;
  abbrv: string | null;
  address: string | null;
  ar_address: string | null;
  email: string | null;
  mobile: string | null;
  legal_branch_id: number | null;
  legal_name_en: string | null;
  legal_name_ar: string | null;
  address_en: string | null;
  address_ar: string | null;
  regulatory_line_en: string | null;
  regulatory_line_ar: string | null;
  contact_line_en: string | null;
  contact_line_ar: string | null;
  id_label_en: string | null;
  id_label_ar: string | null;
  currency_code: string | null;
  tax_line_en: string | null;
  tax_line_ar: string | null;
  governing_law_en: string | null;
  governing_law_ar: string | null;
};

export type CompanyProfileState = {
  company: CompanyIdentity;
  legacyTemplates: boolean;
};

declare global {
  var __dmCompanyProfileCache: Map<string, { value: CompanyProfileState; expires: number }> | undefined;
}
const cache = (globalThis.__dmCompanyProfileCache ??= new Map());
const CACHE_TTL_MS = 30_000;

const EMPTY_COMPANY: CompanyIdentity = {
  displayName: '',
  legalName: '',
  tradingAs: '',
  logoUrl: '',
  primaryColor: '#1d4ed8',
  supportEmail: '',
  supportPhone: '',
  website: '',
  address: '',
  timezone: 'UTC',
  defaultCurrency: 'USD',
};

/** The current company's profile (cached 30 s per company). */
export async function getCompanyProfile(): Promise<CompanyProfileState> {
  const scope = await tenantKeyPrefix();
  const hit = cache.get(scope);
  if (hit && hit.expires > Date.now()) return hit.value;

  let row: CompanyRow | undefined;
  try {
    [row] = await sequelize.query<CompanyRow>('SELECT * FROM crm_company_profile WHERE id = 1 LIMIT 1', {
      type: QueryTypes.SELECT,
    });
  } catch (error) {
    // Table not migrated yet (single-company deployment before
    // 20261211_company_profile_and_settings.sql): behave as before.
    if (isMultiTenant()) throw error;
  }
  const value: CompanyProfileState = {
    company: row
      ? {
          displayName: row.display_name,
          legalName: row.legal_name,
          tradingAs: row.trading_as,
          logoUrl: row.logo_url,
          primaryColor: row.primary_color,
          supportEmail: row.support_email,
          supportPhone: row.support_phone,
          website: row.website,
          address: row.address,
          timezone: row.timezone || 'UTC',
          defaultCurrency: row.default_currency || 'USD',
        }
      : EMPTY_COMPANY,
    // Every single-company deployment is DM Consultants' own.
    legacyTemplates: !isMultiTenant() || Number(row?.legacy_dm_templates) === 1,
  };
  cache.set(scope, { value, expires: Date.now() + CACHE_TTL_MS });
  return value;
}

export async function invalidateCompanyProfileCache(): Promise<void> {
  cache.delete(await tenantKeyPrefix());
}

const text = (value: string | null | undefined) => String(value ?? '').trim();

function storedProfile(row: BranchRow, company: CompanyIdentity): BranchAgreementProfile {
  return {
    legalNameEn: text(row.legal_name_en) || company.legalName || company.displayName,
    legalNameAr: text(row.legal_name_ar),
    addressEn: text(row.address_en) || text(row.address),
    addressAr: text(row.address_ar) || text(row.ar_address),
    regulatoryLineEn: text(row.regulatory_line_en),
    regulatoryLineAr: text(row.regulatory_line_ar),
    contactLineEn: text(row.contact_line_en) || undefined,
    contactLineAr: text(row.contact_line_ar) || undefined,
    idLabelEn: text(row.id_label_en) || BLANK_AGREEMENT_PROFILE.idLabelEn,
    idLabelAr: text(row.id_label_ar) || BLANK_AGREEMENT_PROFILE.idLabelAr,
    currencyCode: text(row.currency_code) || company.defaultCurrency,
    taxLineEn: text(row.tax_line_en) || BLANK_AGREEMENT_PROFILE.taxLineEn,
    taxLineAr: text(row.tax_line_ar) || BLANK_AGREEMENT_PROFILE.taxLineAr,
    governingLawEn: text(row.governing_law_en),
    governingLawAr: text(row.governing_law_ar),
    templateVariant: 'gulf',
    templateKey: 'generic',
  };
}

function companyBasedProfile(company: CompanyIdentity, branch?: Pick<BranchRow, 'address' | 'ar_address' | 'email' | 'mobile'>): BranchAgreementProfile {
  const contact = [
    branch?.mobile || company.supportPhone ? `Phone: ${branch?.mobile || company.supportPhone}` : '',
    branch?.email || company.supportEmail ? `Email: ${branch?.email || company.supportEmail}` : '',
  ].filter(Boolean).join(' | ');
  return {
    ...BLANK_AGREEMENT_PROFILE,
    legalNameEn: company.legalName || company.displayName,
    addressEn: text(branch?.address) || company.address,
    addressAr: text(branch?.ar_address),
    contactLineEn: contact || undefined,
    currencyCode: company.defaultCurrency,
  };
}

async function branchRows(): Promise<BranchRow[]> {
  return sequelize.query<BranchRow>(
    `SELECT b.id, b.name, b.abbrv, b.address, b.ar_address, b.email, b.mobile,
            p.branch_id AS legal_branch_id, p.legal_name_en, p.legal_name_ar, p.address_en, p.address_ar,
            p.regulatory_line_en, p.regulatory_line_ar, p.contact_line_en, p.contact_line_ar,
            p.id_label_en, p.id_label_ar, p.currency_code, p.tax_line_en, p.tax_line_ar,
            p.governing_law_en, p.governing_law_ar
       FROM crm_branch b
       LEFT JOIN crm_branch_legal_profiles p ON p.branch_id = b.id
      ORDER BY b.id`,
    { type: QueryTypes.SELECT },
  );
}

/** Everything the browser needs to print documents for this workspace. */
export async function getCompanyIdentityPayload(): Promise<CompanyIdentityPayload> {
  const { company, legacyTemplates } = await getCompanyProfile();
  let rows: BranchRow[] = [];
  try {
    rows = await branchRows();
  } catch (error) {
    if (isMultiTenant()) throw error;
  }
  const branches: BranchIdentity[] = rows.map((row) => ({
    branchId: row.id,
    abbrv: text(row.abbrv),
    name: text(row.name),
    stored: row.legal_branch_id !== null,
    profile: row.legal_branch_id !== null
      ? storedProfile(row, company)
      : legacyTemplates
        ? getLegacyBranchAgreementProfile(row.abbrv)
        : companyBasedProfile(company, row),
  }));
  return {
    multiTenant: isMultiTenant(),
    legacyTemplates,
    company,
    branches,
    fallbackProfile: legacyTemplates ? getLegacyBranchAgreementProfile(null) : companyBasedProfile(company),
  };
}

/** Server-side: the effective legal profile of a branch, by crm_branch.abbrv. */
export async function resolveBranchAgreementProfile(abbrv: string | null | undefined): Promise<BranchAgreementProfile> {
  const payload = await getCompanyIdentityPayload();
  const key = text(abbrv).toLowerCase();
  return payload.branches.find((branch) => branch.abbrv.toLowerCase() === key)?.profile ?? payload.fallbackProfile;
}

// ── updates ─────────────────────────────────────────────────────────────────

export class CompanyProfileValidationError extends Error {}

const COMPANY_FIELDS: Record<keyof CompanyIdentity, { column: string; max: number; pattern?: RegExp; message?: string }> = {
  displayName: { column: 'display_name', max: 150 },
  legalName: { column: 'legal_name', max: 200 },
  tradingAs: { column: 'trading_as', max: 200 },
  logoUrl: { column: 'logo_url', max: 500, pattern: /^(|https:\/\/\S+|\/api\/files\/\S+)$/, message: 'Logo must be an https:// URL or an uploaded file' },
  primaryColor: { column: 'primary_color', max: 7, pattern: /^#[0-9a-fA-F]{6}$/, message: 'Colour must look like #1d4ed8' },
  supportEmail: { column: 'support_email', max: 190, pattern: /^(|[^\s@]+@[^\s@]+\.[^\s@]+)$/, message: 'Support email is not a valid address' },
  supportPhone: { column: 'support_phone', max: 50 },
  website: { column: 'website', max: 190, pattern: /^(|https?:\/\/\S+)$/, message: 'Website must start with http:// or https://' },
  address: { column: 'address', max: 500 },
  timezone: { column: 'timezone', max: 64 },
  defaultCurrency: { column: 'default_currency', max: 3, pattern: /^[A-Z]{3}$/, message: 'Currency must be a 3-letter code such as AED' },
};

const isValidTimezone = (zone: string) => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
};

export async function updateCompanyProfile(changes: Record<string, unknown>, actorId: number): Promise<void> {
  const sets: string[] = [];
  const replacements: Record<string, unknown> = { actorId };
  for (const [field, raw] of Object.entries(changes)) {
    const spec = COMPANY_FIELDS[field as keyof CompanyIdentity];
    if (!spec) throw new CompanyProfileValidationError(`Unknown field: ${field}`);
    if (typeof raw !== 'string') throw new CompanyProfileValidationError(`${field} must be text`);
    const value = field === 'defaultCurrency' ? raw.trim().toUpperCase() : raw.trim();
    if (value.length > spec.max) throw new CompanyProfileValidationError(`${field} is too long`);
    if (spec.pattern && !spec.pattern.test(value)) throw new CompanyProfileValidationError(spec.message || `${field} is invalid`);
    if (field === 'timezone' && !isValidTimezone(value)) throw new CompanyProfileValidationError('Unknown timezone (use e.g. Asia/Dubai)');
    if (field === 'displayName' && !value) throw new CompanyProfileValidationError('Company name is required');
    sets.push(`${spec.column} = :${field}`);
    replacements[field] = value;
  }
  if (!sets.length) return;
  await sequelize.query('INSERT IGNORE INTO crm_company_profile (id) VALUES (1)');
  // sql-safe: column names come from COMPANY_FIELDS, values are replacements
  await sequelize.query(`UPDATE crm_company_profile SET ${sets.join(', ')}, updated_by = :actorId WHERE id = 1`, {
    replacements,
  });
  await invalidateCompanyProfileCache();
}

const BRANCH_FIELDS = {
  legalNameEn: ['legal_name_en', 200],
  legalNameAr: ['legal_name_ar', 200],
  addressEn: ['address_en', 500],
  addressAr: ['address_ar', 500],
  regulatoryLineEn: ['regulatory_line_en', 500],
  regulatoryLineAr: ['regulatory_line_ar', 500],
  contactLineEn: ['contact_line_en', 300],
  contactLineAr: ['contact_line_ar', 300],
  idLabelEn: ['id_label_en', 80],
  idLabelAr: ['id_label_ar', 80],
  currencyCode: ['currency_code', 3],
  taxLineEn: ['tax_line_en', 500],
  taxLineAr: ['tax_line_ar', 500],
  governingLawEn: ['governing_law_en', 5000],
  governingLawAr: ['governing_law_ar', 5000],
} as const;

export type BranchLegalFields = { [K in keyof typeof BRANCH_FIELDS]?: string };
export const BRANCH_LEGAL_FIELD_NAMES = Object.keys(BRANCH_FIELDS) as Array<keyof typeof BRANCH_FIELDS>;

/** Saves (replaces) a branch's legal profile. */
export async function saveBranchLegalProfile(branchId: number, fields: Record<string, unknown>, actorId: number): Promise<void> {
  const values: Record<string, unknown> = { branchId, actorId };
  for (const [name, [column, max]] of Object.entries(BRANCH_FIELDS)) {
    const raw = fields[name];
    if (raw !== undefined && raw !== null && typeof raw !== 'string') {
      throw new CompanyProfileValidationError(`${name} must be text`);
    }
    let value = String(raw ?? '').trim();
    if (name === 'currencyCode') {
      value = value.toUpperCase();
      if (value && !/^[A-Z]{3}$/.test(value)) throw new CompanyProfileValidationError('Currency must be a 3-letter code');
    }
    if (value.length > max) throw new CompanyProfileValidationError(`${name} is too long`);
    values[column] = value;
  }
  for (const name of Object.keys(fields)) {
    if (!(name in BRANCH_FIELDS)) throw new CompanyProfileValidationError(`Unknown field: ${name}`);
  }
  if (!values.legal_name_en) throw new CompanyProfileValidationError('Legal name (English) is required');

  const [branch] = await sequelize.query<{ id: number }>('SELECT id FROM crm_branch WHERE id = :branchId LIMIT 1', {
    replacements: { branchId },
    type: QueryTypes.SELECT,
  });
  if (!branch) throw new CompanyProfileValidationError('Unknown branch');

  const columns = Object.values(BRANCH_FIELDS).map(([column]) => column);
  // sql-safe: column names come from BRANCH_FIELDS, values are replacements
  await sequelize.query(
    `INSERT INTO crm_branch_legal_profiles (branch_id, ${columns.join(', ')}, updated_by)
     VALUES (:branchId, ${columns.map((c) => `:${c}`).join(', ')}, :actorId)
     ON DUPLICATE KEY UPDATE ${columns.map((c) => `${c} = VALUES(${c})`).join(', ')}, updated_by = VALUES(updated_by)`,
    { replacements: values },
  );
}

export async function deleteBranchLegalProfile(branchId: number): Promise<void> {
  await sequelize.query('DELETE FROM crm_branch_legal_profiles WHERE branch_id = :branchId', {
    replacements: { branchId },
  });
}
