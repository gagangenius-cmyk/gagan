// Self-serve signup: a company creates its own workspace on the platform
// host (SIGNUP_HOSTS), gets {slug}.{TENANT_ROOT_DOMAIN} and a free trial.
//
// Creating a workspace creates a database, so it is guarded hard: off unless
// SIGNUP_ENABLED=true, Cloudflare Turnstile (required in production), a
// per-IP limit and a platform-wide daily cap.

import { z } from 'zod';
import type mysql from 'mysql2/promise';
import { controlPool, getTenantBySlug, SLUG_PATTERN } from '@/lib/tenancy/control';
import { isMultiTenant, normalizeHost } from '@/lib/tenancy/host';
import { provisionTenant } from '@/lib/tenancy/provision';
import { isPlanCode } from './plans';

export const SIGNUP_COUNTRIES = {
  'United Arab Emirates': { currency: 'AED', timezone: 'Asia/Dubai' },
  India: { currency: 'INR', timezone: 'Asia/Kolkata' },
  Qatar: { currency: 'QAR', timezone: 'Asia/Qatar' },
  Kuwait: { currency: 'KWD', timezone: 'Asia/Kuwait' },
} as const;
export type SignupCountry = keyof typeof SIGNUP_COUNTRIES;

const RESERVED_SLUGS = new Set([
  'www', 'app', 'api', 'admin', 'platform', 'billing', 'signup', 'login', 'mail', 'smtp', 'status', 'help',
  'support', 'docs', 'blog', 'static', 'assets', 'cdn', 'dev', 'staging', 'test', 'demo', 'internal',
]);

const strongPassword = z.string()
  .min(12, 'Use at least 12 characters')
  .max(128)
  .refine((value) => /[a-z]/.test(value) && /[A-Z]/.test(value) && /\d/.test(value), 'Use upper and lower case letters and a number');

export const signupSchema = z.object({
  companyName: z.string().trim().min(2).max(120),
  slug: z.string().trim().toLowerCase()
    .regex(SLUG_PATTERN, 'Use 3-42 lowercase letters, digits or hyphens, starting with a letter')
    .refine((slug) => !RESERVED_SLUGS.has(slug), 'That address is reserved'),
  adminName: z.string().trim().min(2).max(100),
  adminEmail: z.string().trim().toLowerCase().email().max(190),
  adminUsername: z.string().trim().regex(/^[a-zA-Z0-9._-]{3,40}$/, 'Use 3-40 letters, digits, dots, dashes or underscores'),
  password: strongPassword,
  country: z.enum(Object.keys(SIGNUP_COUNTRIES) as [SignupCountry, ...SignupCountry[]]),
  turnstileToken: z.string().max(4096).optional(),
});
export type SignupInput = z.infer<typeof signupSchema>;

export const signupEnabled = () => isMultiTenant() && process.env.SIGNUP_ENABLED === 'true' && Boolean(process.env.TENANT_ROOT_DOMAIN);

/** True when signup is served on this host. */
export function isSignupHost(host: string): boolean {
  const allowed = (process.env.SIGNUP_HOSTS || '').split(',').map(normalizeHost).filter(Boolean);
  return allowed.includes(normalizeHost(host));
}

export const workspaceHost = (slug: string) => `${slug}.${normalizeHost(process.env.TENANT_ROOT_DOMAIN)}`;

export class SignupError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export async function verifyTurnstile(token: string | undefined, ip: string): Promise<boolean> {
  const secret = process.env.SIGNUP_TURNSTILE_SECRET;
  if (!secret) {
    // Development convenience only; production refuses to run signup without it.
    return process.env.NODE_ENV !== 'production';
  }
  if (!token) return false;
  try {
    const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ secret, response: token, remoteip: ip }),
      signal: AbortSignal.timeout(8000),
    });
    const result = (await response.json()) as { success?: boolean };
    return result.success === true;
  } catch (error) {
    console.error('Turnstile verification failed:', error);
    return false;
  }
}

async function signupsInLastDay(): Promise<number> {
  const [[row]] = await controlPool().query<mysql.RowDataPacket[]>(
    `SELECT COUNT(*) AS total FROM control_audit_log
      WHERE actor = 'signup' AND action IN ('tenant.provisioned', 'tenant.provision_failed')
        AND created_at > NOW() - INTERVAL 1 DAY`,
  );
  return Number(row?.total) || 0;
}

export async function createWorkspace(input: SignupInput): Promise<{ host: string }> {
  const dailyCap = Number(process.env.SIGNUP_DAILY_LIMIT) || 25;
  if ((await signupsInLastDay()) >= dailyCap) {
    throw new SignupError('We are not taking new signups right now. Please try again tomorrow or contact us.', 503);
  }
  if (await getTenantBySlug(input.slug)) {
    throw new SignupError('That workspace address is taken - try another', 409);
  }

  const trialPlan = isPlanCode(process.env.TRIAL_PLAN) ? process.env.TRIAL_PLAN : 'pro';
  const trialDays = Number(process.env.TRIAL_DAYS) || 14;
  const country = SIGNUP_COUNTRIES[input.country];
  const host = workspaceHost(input.slug);

  try {
    await provisionTenant({
      slug: input.slug,
      name: input.companyName,
      hosts: [host],
      admin: { name: input.adminName, username: input.adminUsername, email: input.adminEmail, password: input.password },
      adminMustChangePassword: false,
      branch: { name: 'Head Office', country: input.country },
      company: { legalName: input.companyName, timezone: country.timezone, currency: country.currency },
      status: 'trialing',
      plan: trialPlan,
      trialDays,
      discardOnFailure: true,
      actor: 'signup',
    });
  } catch (error) {
    // Lost a race for the slug (unique key) - anything else is ours.
    if ((error as { code?: string }).code === 'ER_DUP_ENTRY') {
      throw new SignupError('That workspace address is taken - try another', 409);
    }
    throw error;
  }
  return { host };
}
