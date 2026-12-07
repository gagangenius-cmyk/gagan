import { describe, expect, it } from 'vitest';
import { billingGate, billingLock } from '@/lib/billing/gate';
import { featureForApiPath, featureForPagePath, planAllows } from '@/lib/billing/plans';

const now = Date.parse('2026-12-07T12:00:00Z');
const base = { plan: 'starter', trialEndsAt: null as string | null, paidUntil: null as string | null };

describe('billingLock', () => {
  it.each([
    ['no trial, not paid: open (operator-set)', base, null],
    ['trial running: open', { ...base, trialEndsAt: '2026-12-10 00:00:00' }, null],
    ['trial over', { ...base, trialEndsAt: '2026-12-06 00:00:00' }, 'trial_ended'],
    ['paid period ignores an old trial', { ...base, trialEndsAt: '2026-01-01 00:00:00', paidUntil: '2027-01-01 00:00:00' }, null],
    ['within the 7-day grace', { ...base, paidUntil: '2026-12-01 12:00:00' }, null],
    ['exactly 7 days after', { ...base, paidUntil: '2026-11-30 12:00:00' }, null],
    ['beyond the grace', { ...base, paidUntil: '2026-11-30 11:59:00' }, 'subscription_expired'],
    ['dates are UTC', { ...base, trialEndsAt: '2026-12-07 11:59:00' }, 'trial_ended'],
  ])('%s', (_name, state, expected) => {
    expect(billingLock(state, now)).toBe(expected);
  });
});

describe('plan features', () => {
  it.each([
    ['/api/admin/operations/search', null],
    ['/api/admin/ops-dashboard', 'operations'],
    ['/api/admin/hr/handbook', null],
    ['/api/admin/hr/payslips/123', 'hr'],
    ['/api/hr/self/leave', null],
    ['/api/hr/recruitment/candidates', 'hr'],
    ['/api/admin/ops-dashboardx', null],
  ])('API %s -> %s', (route, feature) => {
    expect(featureForApiPath(route)).toBe(feature);
  });

  it('gates pages', () => expect(featureForPagePath('/admin/meta-leads/settings')).toBe('meta_leads'));
  it('operator-managed (no plan) allows everything', () => expect(planAllows(null, 'hr')).toBe(true));
  it('an unknown plan gets starter features', () => expect(planAllows('gold', 'operations')).toBe(false));
});

describe('billingGate when the subscription is locked', () => {
  const locked = { ...base, trialEndsAt: '2026-12-01 00:00:00' };
  it.each([
    ['GET', '/api/leads', true],
    ['POST', '/api/leads', false],
    ['POST', '/api/auth/login', true],
    ['POST', '/api/billing/payments', true],
    ['POST', '/api/billing/payments/5', true],
    ['POST', '/api/web-to-leads', true],
    ['POST', '/api/authx', false],
  ])('%s %s allowed=%s', (method, route, allowed) => {
    expect(billingGate(locked, method, route, now).allowed).toBe(allowed);
  });

  it('a feature outside the plan asks for an upgrade', () => {
    const result = billingGate(base, 'GET', '/api/admin/automation-rules', now);
    expect(result).toMatchObject({ allowed: false, code: 'plan_upgrade_required' });
  });
});
