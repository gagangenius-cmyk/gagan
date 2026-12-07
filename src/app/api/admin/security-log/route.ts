import { NextRequest, NextResponse } from 'next/server';
import { QueryTypes } from 'sequelize';
import { sequelize } from '@/lib/sequelize';
import { requireAuth, isAuthError } from '@/lib/apiAuth';
import { safeErrorMessage } from '@/lib/apiError';
import { SECURITY_AUDIT_RETENTION_DAYS } from '@/lib/securityAudit';

export const dynamic = 'force-dynamic';

const PAGE_SIZE = 50;

// The workspace's security log, newest first. Filters: event (prefix, e.g.
// "auth."), outcome, actor (employee id), from / to (YYYY-MM-DD, UTC), page.
export async function GET(request: NextRequest) {
  const auth = requireAuth(request, ['settings.manage']);
  if (isAuthError(auth)) return auth;
  const params = request.nextUrl.searchParams;
  const conditions: string[] = [];
  const replacements: Record<string, unknown> = {};

  const event = params.get('event');
  if (event && /^[a-z_.]{1,60}$/.test(event)) {
    conditions.push(event.endsWith('.') ? 'event LIKE :eventPrefix' : 'event = :event');
    replacements.event = event;
    replacements.eventPrefix = `${event}%`;
  }
  const outcome = params.get('outcome');
  if (outcome === 'success' || outcome === 'failure') {
    conditions.push('outcome = :outcome');
    replacements.outcome = outcome;
  }
  const actor = params.get('actor');
  if (actor && /^\d{1,10}$/.test(actor)) {
    conditions.push("actor_type = 'employee' AND actor_id = :actor");
    replacements.actor = actor;
  }
  const from = params.get('from');
  if (from && /^\d{4}-\d{2}-\d{2}$/.test(from)) {
    conditions.push('occurred_at >= :from');
    replacements.from = `${from} 00:00:00`;
  }
  const to = params.get('to');
  if (to && /^\d{4}-\d{2}-\d{2}$/.test(to)) {
    conditions.push('occurred_at < :to + INTERVAL 1 DAY');
    replacements.to = `${to} 00:00:00`;
  }
  const page = Math.max(1, Math.min(1000, Number(params.get('page')) || 1));
  const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

  try {
    const [rows, [count]] = await Promise.all([
      sequelize.query(
        // sql-safe: whereClause is built from fixed fragments above; values are replacements
        `SELECT id, occurred_at, event, outcome, actor_type, actor_id, actor_name, target_type, target_id, ip, user_agent, detail
           FROM crm_security_audit_log ${whereClause}
          ORDER BY id DESC LIMIT :limit OFFSET :offset`,
        { replacements: { ...replacements, limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE }, type: QueryTypes.SELECT },
      ),
      sequelize.query<{ total: number }>(
        // sql-safe: as above
        `SELECT COUNT(*) AS total FROM crm_security_audit_log ${whereClause}`,
        { replacements, type: QueryTypes.SELECT },
      ),
    ]);
    const total = Number(count?.total) || 0;
    return NextResponse.json({
      entries: rows,
      page,
      pages: Math.max(1, Math.ceil(total / PAGE_SIZE)),
      total,
      retentionDays: SECURITY_AUDIT_RETENTION_DAYS(),
    });
  } catch (error) {
    console.error('Security log failed:', error);
    return NextResponse.json({ error: safeErrorMessage(error, 'The security log could not be loaded') }, { status: 500 });
  }
}
