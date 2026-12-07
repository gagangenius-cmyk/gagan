// Subscription plans and what each one unlocks. Pure data - imported by the
// request proxy, server code and the browser alike; prices live in Stripe
// (see stripe.ts for the env vars that name them).
//
// A tenant with no plan (plan NULL in the control plane) is operator-managed
// - the original DM workspace, or a company set up by hand - and has every
// feature with no limits.

export const PLAN_CODES = ['starter', 'pro', 'enterprise'] as const;
export type PlanCode = (typeof PLAN_CODES)[number];

export const FEATURES = {
  operations: 'Operations console, team allocation and assignments',
  accounts: 'Accounts and finance',
  automation: 'Automation rules',
  meta_leads: 'Meta (Facebook / Instagram) lead ads',
  hr: 'HR, leave and payroll',
  custom_domain: 'Custom domain',
} as const;
export type Feature = keyof typeof FEATURES;

export type PlanDefinition = {
  code: PlanCode;
  name: string;
  description: string;
  features: readonly Feature[];
  /** Users included in the base price. */
  includedSeats: number;
  /** Most active users allowed (extra seats beyond the included ones are billed per seat); null = no cap. */
  maxSeats: number | null;
  /** Most active branches; null = no cap. */
  maxBranches: number | null;
  /** Bought through self-serve checkout (otherwise "contact us"). */
  selfServe: boolean;
};

export const PLANS: Record<PlanCode, PlanDefinition> = {
  starter: {
    code: 'starter',
    name: 'Starter',
    description: 'Leads, appointments, follow-ups, agreements and the client portal.',
    features: [],
    includedSeats: 3,
    maxSeats: 10,
    maxBranches: 1,
    selfServe: true,
  },
  pro: {
    code: 'pro',
    name: 'Pro',
    description: 'Everything in Starter, plus operations, accounts, automation and Meta lead ads.',
    features: ['operations', 'accounts', 'automation', 'meta_leads'],
    includedSeats: 10,
    maxSeats: 50,
    maxBranches: 5,
    selfServe: true,
  },
  enterprise: {
    code: 'enterprise',
    name: 'Enterprise',
    description: 'Everything in Pro, plus HR and payroll, unlimited branches and a custom domain.',
    features: ['operations', 'accounts', 'automation', 'meta_leads', 'hr', 'custom_domain'],
    includedSeats: 25,
    maxSeats: null,
    maxBranches: null,
    selfServe: false,
  },
};

export const isPlanCode = (value: unknown): value is PlanCode =>
  typeof value === 'string' && (PLAN_CODES as readonly string[]).includes(value);

export const planDefinition = (plan: string | null | undefined): PlanDefinition | null =>
  isPlanCode(plan) ? PLANS[plan] : null;

/** True when the plan includes the feature. No plan = operator-managed = everything. */
export function planAllows(plan: string | null | undefined, feature: Feature): boolean {
  if (plan === null || plan === undefined || plan === '') return true;
  const definition = planDefinition(plan);
  // An unknown plan code (typo, retired plan) gets the smallest plan's features, not all.
  return (definition ?? PLANS.starter).features.includes(feature);
}

// ── which feature a path belongs to ──────────────────────────────────────────
// Only modules that stand on their own are gated. Endpoints the lead and
// case workflows call on every plan (the visa operation wizards, case
// transfer, employee lookup, attendance presence for lead assignment, the
// handbook, employee documents) are deliberately left out.

type PathRule = { prefix: string; feature: Feature; except?: string[] };

const API_RULES: PathRule[] = [
  { prefix: '/api/admin/ops-assignments', feature: 'operations' },
  { prefix: '/api/admin/ops-dashboard', feature: 'operations' },
  { prefix: '/api/admin/ops-follow-ups', feature: 'operations' },
  { prefix: '/api/admin/operations/team-allocation', feature: 'operations' },
  { prefix: '/api/admin/operations/conversations', feature: 'operations' },
  { prefix: '/api/admin/operations/access-control', feature: 'operations' },
  { prefix: '/api/admin/operations/case-status', feature: 'operations' },
  { prefix: '/api/admin/accounts', feature: 'accounts' },
  { prefix: '/api/admin/finance', feature: 'accounts' },
  { prefix: '/api/admin/automation-rules', feature: 'automation' },
  { prefix: '/api/admin/meta-leads', feature: 'meta_leads' },
  { prefix: '/api/webhooks/meta', feature: 'meta_leads' },
  { prefix: '/api/admin/hr', feature: 'hr', except: ['/api/admin/hr/handbook', '/api/admin/hr/employees'] },
  { prefix: '/api/hr', feature: 'hr', except: ['/api/hr/self'] },
];

const PAGE_RULES: PathRule[] = [
  { prefix: '/admin/operations-console', feature: 'operations' },
  { prefix: '/admin/operations-management', feature: 'operations' },
  { prefix: '/admin/operations-team-allocation', feature: 'operations' },
  { prefix: '/admin/ops-assign', feature: 'operations' },
  { prefix: '/admin/ops-my-assignments', feature: 'operations' },
  { prefix: '/admin/ops-dashboard', feature: 'operations' },
  { prefix: '/admin/ops-follow-ups', feature: 'operations' },
  { prefix: '/admin/ops-conversations', feature: 'operations' },
  { prefix: '/admin/ops-report', feature: 'operations' },
  { prefix: '/admin/ops-clients', feature: 'operations' },
  { prefix: '/admin/ops-crm-entry', feature: 'operations' },
  { prefix: '/admin/accounts', feature: 'accounts' },
  { prefix: '/admin/finance', feature: 'accounts' },
  { prefix: '/admin/automation-rules', feature: 'automation' },
  { prefix: '/admin/meta-leads', feature: 'meta_leads' },
  { prefix: '/admin/hr', feature: 'hr' },
  { prefix: '/admin/my-leave', feature: 'hr' },
  { prefix: '/admin/my-payslips', feature: 'hr' },
  { prefix: '/admin/my-resignation', feature: 'hr' },
  { prefix: '/admin/ops-leave-list', feature: 'hr' },
];

const underPrefix = (pathname: string, prefix: string) => pathname === prefix || pathname.startsWith(`${prefix}/`);

function matchRule(rules: PathRule[], pathname: string): Feature | null {
  const path = pathname.replace(/\/+$/, '') || '/';
  for (const rule of rules) {
    if (!underPrefix(path, rule.prefix)) continue;
    if (rule.except?.some((excluded) => underPrefix(path, excluded))) return null;
    return rule.feature;
  }
  return null;
}

export const featureForApiPath = (pathname: string) => matchRule(API_RULES, pathname);
export const featureForPagePath = (pathname: string) => matchRule(PAGE_RULES, pathname);
