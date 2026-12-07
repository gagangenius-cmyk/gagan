// Security log of the current workspace (crm_security_audit_log): who signed
// in, who failed to, who changed a password, a user's access, a role, a
// setting, and who exported data. Written in the workspace's own database
// so each company sees only its own events.
//
// Fire-and-forget: a failed audit write is reported but never fails the
// request being audited. Never put secrets (passwords, codes, tokens) in
// `detail`.

import { QueryTypes } from 'sequelize';
import { sequelize } from '@/lib/sequelize';
import { getClientIp } from '@/lib/rateLimiter';
import { captureError } from '@/lib/errorTracking';

export type SecurityEvent =
  | 'auth.login'
  | 'auth.mfa_verify'
  | 'auth.logout'
  | 'auth.mfa_enrolled'
  | 'auth.mfa_disabled'
  | 'auth.password_changed'
  | 'auth.password_reset_by_admin'
  | 'auth.session_reuse'
  | 'client.login'
  | 'client.password_changed'
  | 'user.created'
  | 'user.updated'
  | 'user.status_changed'
  | 'role.created'
  | 'role.updated'
  | 'role.deleted'
  | 'permissions.updated'
  | 'settings.updated'
  | 'data.exported'
  | 'privacy.subject_exported'
  | 'privacy.subject_erased';

export type SecurityActor = { type?: 'employee' | 'client' | 'system' | 'platform'; id?: number | string | null; name?: string | null };

export type SecurityEventInput = {
  event: SecurityEvent;
  outcome?: 'success' | 'failure';
  actor?: SecurityActor | null;
  target?: { type: string; id?: number | string | null } | null;
  detail?: Record<string, unknown> | null;
  request?: Request | null;
};

const clip = (value: unknown, max: number) => (value === null || value === undefined || value === '' ? null : String(value).slice(0, max));

export async function recordSecurityEvent(input: SecurityEventInput): Promise<void> {
  try {
    const request = input.request ?? null;
    await sequelize.query(
      `INSERT INTO crm_security_audit_log (event, outcome, actor_type, actor_id, actor_name, target_type, target_id, ip, user_agent, detail)
       VALUES (:event, :outcome, :actorType, :actorId, :actorName, :targetType, :targetId, :ip, :userAgent, :detail)`,
      {
        replacements: {
          event: input.event,
          outcome: input.outcome ?? 'success',
          actorType: input.actor?.type ?? 'employee',
          actorId: clip(input.actor?.id, 40),
          actorName: clip(input.actor?.name, 150),
          targetType: clip(input.target?.type, 40),
          targetId: clip(input.target?.id, 64),
          ip: request ? clip(getClientIp(request), 64) : null,
          userAgent: request ? clip(request.headers.get('user-agent'), 255) : null,
          detail: input.detail ? JSON.stringify(input.detail) : null,
        },
        type: QueryTypes.INSERT,
      },
    );
  } catch (error) {
    console.error(`Security audit write failed (${input.event}):`, error);
    captureError(error, { route: 'securityAudit', extra: { event: input.event } });
  }
}

/** The signed-in employee as an audit actor. */
export const employeeActor = (user: { id: number; name?: string | null } | null | undefined): SecurityActor | null =>
  user ? { type: 'employee', id: user.id, name: user.name ?? null } : null;

export const SECURITY_AUDIT_RETENTION_DAYS = () => Math.max(30, Number(process.env.SECURITY_AUDIT_RETENTION_DAYS) || 400);

/** Deletes events past the retention period (nightly, per workspace). */
export async function purgeOldSecurityEvents(): Promise<number> {
  const [, meta] = (await sequelize.query(
    'DELETE FROM crm_security_audit_log WHERE occurred_at < UTC_TIMESTAMP() - INTERVAL :days DAY',
    { replacements: { days: SECURITY_AUDIT_RETENTION_DAYS() } },
  )) as [unknown, { affectedRows?: number }];
  return Number(meta?.affectedRows) || 0;
}
