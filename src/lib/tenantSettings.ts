// Per-company integration settings (crm_tenant_settings in the company's own
// database). Each setting may fall back to a server environment variable -
// but only in single-tenant mode: in a multi-tenant deployment an env value
// would apply to every company at once (one company's Meta app secret or
// intake key accepted for all of them), so there it never counts.
//
// Secrets are encrypted at rest and are write-only through the API.

import { QueryTypes } from 'sequelize';
import { sequelize } from '@/lib/sequelize';
import { decryptSecret, encryptSecret } from '@/lib/encryption';
import { isMultiTenant } from '@/lib/tenancy/host';
import { tenantKeyPrefix } from '@/lib/tenancy/context';

type SettingDefinition = {
  label: string;
  secret?: boolean;
  /** Single-tenant mode only: env var used when the setting is not stored. */
  env?: string;
  defaultValue?: string;
  maxLength?: number;
};

export const SETTING_DEFINITIONS = {
  'meta.app_id': { label: 'Meta app ID', env: 'META_APP_ID', maxLength: 64 },
  'meta.app_secret': { label: 'Meta app secret', secret: true, env: 'META_APP_SECRET', maxLength: 256 },
  'meta.webhook_verify_token': { label: 'Meta webhook verify token', secret: true, env: 'META_WEBHOOK_VERIFY_TOKEN', maxLength: 256 },
  'meta.page_access_token': { label: 'Meta page access token', secret: true, env: 'META_PAGE_ACCESS_TOKEN', maxLength: 1024 },
  'meta.graph_api_version': { label: 'Graph API version', env: 'META_GRAPH_API_VERSION', defaultValue: 'v21.0', maxLength: 10 },
  // Where Meta leads are delivered. Empty = straight into this CRM.
  'meta.crm_endpoint': { label: 'External lead endpoint (optional)', env: 'META_LEADS_CRM_ENDPOINT', maxLength: 500 },
  'intake.api_keys': { label: 'Lead intake API keys (comma-separated)', secret: true, env: 'INTAKE_API_KEYS', maxLength: 2000 },
  'intake.turnstile_secret': { label: 'Cloudflare Turnstile secret', secret: true, env: 'TURNSTILE_SECRET_KEY', maxLength: 256 },
  'intake.web_to_leads_origin': { label: 'Website form origin(s)', env: 'WEB_TO_LEADS_ALLOWED_ORIGIN', maxLength: 1000 },
  'intake.pop_to_leads_origin': { label: 'Pop-up form origin(s)', env: 'POPTOLEAD_ALLOWED_ORIGIN', maxLength: 1000 },
  'intake.live_chat_origin': { label: 'Live chat origin(s)', env: 'LIVE_CHAT_TO_LEADS_ALLOWED_ORIGIN', maxLength: 1000 },
} as const satisfies Record<string, SettingDefinition>;

export type SettingKey = keyof typeof SETTING_DEFINITIONS;

export const isSettingKey = (key: string): key is SettingKey =>
  Object.prototype.hasOwnProperty.call(SETTING_DEFINITIONS, key);

const definitionOf = (key: SettingKey): SettingDefinition => SETTING_DEFINITIONS[key];

type StoredRow = { setting_key: string; setting_value: string | null; is_secret: number };

declare global {
  var __dmTenantSettingsCache: Map<string, { values: Map<string, string>; expires: number }> | undefined;
}
const cache = (globalThis.__dmTenantSettingsCache ??= new Map());
const CACHE_TTL_MS = 30_000;

async function storedValues(): Promise<Map<string, string>> {
  const scope = await tenantKeyPrefix();
  const hit = cache.get(scope);
  if (hit && hit.expires > Date.now()) return hit.values;

  let rows: StoredRow[] = [];
  try {
    rows = await sequelize.query<StoredRow>(
      'SELECT setting_key, setting_value, is_secret FROM crm_tenant_settings',
      { type: QueryTypes.SELECT },
    );
  } catch (error) {
    // Single-company deployment that has not run
    // 20261211_company_profile_and_settings.sql yet: env values still apply.
    if (isMultiTenant()) throw error;
  }
  const values = new Map<string, string>();
  for (const row of rows) {
    if (row.setting_value === null || row.setting_value === '') continue;
    try {
      values.set(row.setting_key, row.is_secret ? decryptSecret(row.setting_value) : row.setting_value);
    } catch (error) {
      console.error(`Setting ${row.setting_key} could not be decrypted (encryption key changed?)`, error);
    }
  }
  cache.set(scope, { values, expires: Date.now() + CACHE_TTL_MS });
  return values;
}

/** The setting's value for the current company, or '' when not configured. */
export async function getSetting(key: SettingKey): Promise<string> {
  const definition = definitionOf(key);
  const stored = (await storedValues()).get(key);
  if (stored) return stored;
  if (!isMultiTenant() && definition.env) {
    const fromEnv = process.env[definition.env];
    if (fromEnv) return fromEnv;
  }
  return definition.defaultValue ?? '';
}

export type SettingSummary = {
  key: SettingKey;
  label: string;
  secret: boolean;
  /** Non-secret settings only. */
  value?: string;
  /** Whether a value is in effect, and where it comes from. */
  source: 'workspace' | 'server' | 'default' | 'unset';
};

/** Every setting for the admin screen; secret values are never included. */
export async function describeSettings(): Promise<SettingSummary[]> {
  const stored = await storedValues();
  return (Object.keys(SETTING_DEFINITIONS) as SettingKey[]).map((key) => {
    const definition = definitionOf(key);
    const envValue = !isMultiTenant() && definition.env ? process.env[definition.env] : undefined;
    const storedValue = stored.get(key);
    const source: SettingSummary['source'] = storedValue
      ? 'workspace'
      : envValue
        ? 'server'
        : definition.defaultValue
          ? 'default'
          : 'unset';
    const effective = storedValue || envValue || definition.defaultValue || '';
    return {
      key,
      label: definition.label,
      secret: Boolean(definition.secret),
      ...(definition.secret ? {} : { value: effective }),
      source,
    };
  });
}

export class SettingValidationError extends Error {}

/**
 * Stores settings for the current company. A value of '' clears the setting
 * (falling back to the server default in single-tenant mode).
 */
export async function updateSettings(changes: Record<string, unknown>, actorId: number): Promise<void> {
  const entries: Array<[SettingKey, string]> = [];
  for (const [key, raw] of Object.entries(changes)) {
    if (!isSettingKey(key)) throw new SettingValidationError(`Unknown setting: ${key}`);
    if (raw !== null && typeof raw !== 'string') throw new SettingValidationError(`${key} must be text`);
    const value = (raw ?? '').trim();
    const max = definitionOf(key).maxLength ?? 500;
    if (value.length > max) throw new SettingValidationError(`${definitionOf(key).label} is too long`);
    if (key === 'meta.crm_endpoint' && value && !/^https:\/\//i.test(value)) {
      throw new SettingValidationError('The external lead endpoint must be an https:// URL');
    }
    if (key === 'intake.api_keys' && value && value.split(',').some((k) => k.trim().length < 16)) {
      throw new SettingValidationError('Each intake API key must be at least 16 characters');
    }
    entries.push([key, value]);
  }

  await sequelize.transaction(async (transaction) => {
    for (const [key, value] of entries) {
      const secret = Boolean(definitionOf(key).secret);
      if (!value) {
        await sequelize.query('DELETE FROM crm_tenant_settings WHERE setting_key = :key', {
          replacements: { key },
          transaction,
        });
        continue;
      }
      await sequelize.query(
        `INSERT INTO crm_tenant_settings (setting_key, setting_value, is_secret, updated_by)
         VALUES (:key, :value, :secret, :actorId)
         ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value), is_secret = VALUES(is_secret), updated_by = VALUES(updated_by)`,
        {
          replacements: { key, value: secret ? encryptSecret(value) : value, secret: secret ? 1 : 0, actorId },
          transaction,
        },
      );
    }
  });
  cache.delete(await tenantKeyPrefix());
}
