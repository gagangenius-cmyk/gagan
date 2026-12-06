import { NextResponse } from 'next/server';
import { QueryTypes } from 'sequelize';
import { sequelize } from '@/lib/sequelize';
import { getRecordVisibilityScope, isBranchManagerOrCeo, isCeo } from '@/lib/roleChecks';

type ScopeActor = {
  id: number;
  branch?: string | number | null;
  region?: string | number | null;
  role?: string | number | null;
  roleName?: string | null;
  type?: string | null;
  permissions?: string[];
};

// Finance verifies/records payments for every branch's clients (e.g.
// /admin/balance-payments/pay loads /api/leads/[id] for any client), so these
// permissions grant company-wide record access regardless of role tier.
const COMPANY_WIDE_RECORD_PERMISSIONS = ['all', 'finance.view', 'finance.manage'];

function hasCompanyWideRecordAccess(auth: ScopeActor): boolean {
  if (getRecordVisibilityScope(auth) === 'all') return true;
  return COMPANY_WIDE_RECORD_PERMISSIONS.some((p) => auth.permissions?.includes(p));
}

/**
 * Record-level "may this user see/touch this specific lead" check, for routes
 * that take a lead ID from the URL/body. Mirrors the list-level visibility in
 * src/app/api/leads/route.ts via getRecordVisibilityScope():
 *   all    -> any lead
 *   branch -> leads in the user's branch
 *   region -> leads in the user's region
 *   own    -> leads the user is counselor/assignee of, or owns an opportunity on
 * Returns a ready-to-return 404/403 NextResponse, or null if access is allowed.
 * Without this, any authenticated user could read or edit any lead just by
 * changing the ID in the request (IDOR).
 */
export async function checkLeadRecordAccess(auth: ScopeActor, leadId: number): Promise<NextResponse | null> {
  if (hasCompanyWideRecordAccess(auth)) return null;
  const scope = getRecordVisibilityScope(auth);

  const [lead] = await sequelize.query<{
    branch: number | null;
    region: number | null;
    assignTo: number | null;
    Counsilor: number | null;
  }>(
    'SELECT branch, region, assignTo, Counsilor FROM crm_forum_leads WHERE id = :leadId LIMIT 1',
    { replacements: { leadId }, type: QueryTypes.SELECT },
  );
  if (!lead) return NextResponse.json({ error: 'Lead not found' }, { status: 404 });

  let allowed: boolean;
  if (scope === 'branch') {
    allowed = Number(lead.branch) === Number(auth.branch);
  } else if (scope === 'region') {
    allowed = Number(lead.region) === Number(auth.region);
  } else {
    allowed = Number(lead.Counsilor) === Number(auth.id) || Number(lead.assignTo) === Number(auth.id);
    if (!allowed) {
      // Also mirrors the leads list's opportunities tab, which shows a
      // counselor unclaimed leads (no counselor/assignee and no opportunity
      // assigned to anyone yet) so they can pick them up.
      const unassigned = lead.Counsilor == null && lead.assignTo == null;
      const [opp] = await sequelize.query<{ opportunityCount: number; ownsOpportunity: number | null; hasAssignedOpportunity: number | null }>(
        `SELECT
           COUNT(*) AS opportunityCount,
           MAX(assignedTo = :userId OR createdBy = :userId) AS ownsOpportunity,
           MAX(assignedTo IS NOT NULL) AS hasAssignedOpportunity
         FROM crm_opportunities WHERE leadId = :leadId`,
        { replacements: { leadId, userId: auth.id }, type: QueryTypes.SELECT },
      );
      allowed = Number(opp?.ownsOpportunity) === 1
        || (unassigned && Number(opp?.opportunityCount) > 0 && Number(opp?.hasAssignedOpportunity) !== 1);
    }
  }

  return allowed ? null : NextResponse.json({ error: 'You do not have access to this lead' }, { status: 403 });
}

/**
 * Same as checkLeadRecordAccess, for routes keyed by an opportunity ID: the
 * caller may access the opportunity if they may access its parent lead, or if
 * they are the opportunity's own assignee/creator.
 */
export async function checkOpportunityRecordAccess(auth: ScopeActor, opportunityId: number): Promise<NextResponse | null> {
  if (hasCompanyWideRecordAccess(auth)) return null;

  const [opp] = await sequelize.query<{ leadId: number | null; assignedTo: number | null; createdBy: number | null }>(
    'SELECT leadId, assignedTo, createdBy FROM crm_opportunities WHERE id = :opportunityId LIMIT 1',
    { replacements: { opportunityId }, type: QueryTypes.SELECT },
  );
  if (!opp) return NextResponse.json({ error: 'Opportunity not found' }, { status: 404 });
  if (Number(opp.assignedTo) === Number(auth.id) || Number(opp.createdBy) === Number(auth.id)) return null;
  if (!opp.leadId) return NextResponse.json({ error: 'You do not have access to this opportunity' }, { status: 403 });

  return checkLeadRecordAccess(auth, Number(opp.leadId));
}

/**
 * Branch Manager may only write to a client/lead in their own branch; CEO
 * (and every other role - e.g. a counselor editing their own lead) is
 * unaffected. Returns a ready-to-return 403 NextResponse if the write should
 * be blocked, or null if it may proceed. Callers with the lead row already
 * in hand (e.g. PUT /api/leads/[id]) should compare branches inline instead
 * of calling this - it exists for callers (like the client-portal action
 * routes) that only have a leadId and would otherwise need a fresh query.
 */
export async function checkLeadBranchScope(auth: ScopeActor, leadId: number): Promise<NextResponse | null> {
  if (!isBranchManagerOrCeo(auth) || isCeo(auth)) return null;

  const [row] = await sequelize.query<{ branch: number | null }>(
    'SELECT branch FROM crm_forum_leads WHERE id = :leadId LIMIT 1',
    { replacements: { leadId }, type: QueryTypes.SELECT },
  );
  if (row && Number(row.branch) !== Number(auth.branch || 0)) {
    return NextResponse.json({ error: 'You can only update clients in your own branch' }, { status: 403 });
  }
  return null;
}
