// Server-side staff sessions: short-lived access JWT + rotating refresh token.
//
//   auth-token     JWT, 15 minutes, carries `sid`. Verified statelessly by
//                  requireAuth() on every request (no DB hit).
//   refresh-token  32 random bytes, httpOnly, stored only as a SHA-256 hash in
//                  crm_auth_sessions. Exchanged at POST /api/auth/refresh for a
//                  new pair; every exchange re-reads the employee (status,
//                  role, permissions) from the database, so deactivation and
//                  role/permission changes apply within ACCESS_TOKEN_TTL
//                  instead of after a 24h token expires. Logout and password
//                  changes revoke sessions server-side.
//
// Rotation & theft detection: each refresh replaces the token. The previous
// token stays accepted for ROTATION_GRACE_MS (parallel tabs/requests racing
// the same refresh) and only yields an access token. A previous token used
// after the grace window means it was copied - the whole session is revoked.

import crypto from 'crypto';
import { QueryTypes } from 'sequelize';
import type { NextResponse } from 'next/server';
import { sequelize } from '@/lib/sequelize';
import { runOnce } from '@/lib/runOnce';

export const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;
// All session timestamps are computed and compared by the database (NOW()),
// never in Node: the app server's local timezone and the DB server's differ,
// and mixing the two clocks made fresh rotations look hours old.
const REFRESH_IDLE_TTL_DAYS = 7;       // sliding: unused for 7 days -> expired
const REFRESH_ABSOLUTE_TTL_DAYS = 30;  // hard cap: sign in again after 30 days
const ROTATION_GRACE_SECONDS = 30;
const REFRESH_IDLE_TTL_MS = REFRESH_IDLE_TTL_DAYS * 24 * 60 * 60 * 1000;

export const ACCESS_COOKIE = 'auth-token';
export const REFRESH_COOKIE = 'refresh-token';

const hashToken = (token: string) => crypto.createHash('sha256').update(token).digest('hex');
const newRefreshToken = () => crypto.randomBytes(32).toString('base64url');

export const ensureSessionsTable = () => runOnce('sessions.ensureTable', async () => {
  await sequelize.query(`
    CREATE TABLE IF NOT EXISTS crm_auth_sessions (
      id CHAR(36) NOT NULL PRIMARY KEY,
      employee_id INT NOT NULL,
      refresh_hash CHAR(64) NOT NULL,
      previous_hash CHAR(64) NULL,
      rotated_at DATETIME NULL,
      user_agent VARCHAR(255) NULL,
      ip VARCHAR(64) NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      last_used_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      expires_at DATETIME NOT NULL,
      absolute_expires_at DATETIME NOT NULL,
      revoked_at DATETIME NULL,
      revoked_reason VARCHAR(40) NULL,
      UNIQUE KEY uq_auth_sessions_refresh (refresh_hash),
      KEY idx_auth_sessions_previous (previous_hash),
      KEY idx_auth_sessions_employee (employee_id, revoked_at)
    )
  `);
});

type SessionMeta = { ip?: string; userAgent?: string | null };

export async function createSession(employeeId: number, meta: SessionMeta = {}) {
  await ensureSessionsTable();
  const id = crypto.randomUUID();
  const refreshToken = newRefreshToken();
  // sql-safe: TTL values are numeric module constants
  await sequelize.query(
    `INSERT INTO crm_auth_sessions (id, employee_id, refresh_hash, user_agent, ip, expires_at, absolute_expires_at)
     VALUES (:id, :employeeId, :hash, :userAgent, :ip,
             NOW() + INTERVAL ${REFRESH_IDLE_TTL_DAYS} DAY, NOW() + INTERVAL ${REFRESH_ABSOLUTE_TTL_DAYS} DAY)`,
    {
      replacements: {
        id,
        employeeId,
        hash: hashToken(refreshToken),
        userAgent: (meta.userAgent || '').slice(0, 255) || null,
        ip: (meta.ip || '').slice(0, 64) || null,
      },
    },
  );
  return { sessionId: id, refreshToken };
}

type SessionRow = {
  id: string;
  employee_id: number;
  revoked_at: string | Date | null;
  /** 1 when the row is past its idle or absolute expiry (evaluated by MySQL). */
  is_expired: number;
  /** 1 when rotated within the grace window (evaluated by MySQL). */
  in_grace: number;
};

const SESSION_COLUMNS = `id, employee_id, revoked_at,
  (expires_at <= NOW() OR absolute_expires_at <= NOW()) AS is_expired,
  (rotated_at IS NOT NULL AND rotated_at >= NOW() - INTERVAL ${ROTATION_GRACE_SECONDS} SECOND) AS in_grace`;

export type RotationResult =
  | { ok: true; employeeId: number; sessionId: string; refreshToken: string | null }
  | { ok: false; reason: 'unknown' | 'expired' | 'revoked' }
  | { ok: false; reason: 'reused'; employeeId: number; sessionId: string };

/**
 * Validates a refresh token and rotates it. `refreshToken` in the result is
 * null when a just-rotated token was replayed inside the grace window (the
 * caller then only issues a new access token and leaves the cookie alone).
 */
export async function rotateSession(refreshToken: string, meta: SessionMeta = {}): Promise<RotationResult> {
  if (!refreshToken || refreshToken.length > 200) return { ok: false, reason: 'unknown' };
  await ensureSessionsTable();
  const hash = hashToken(refreshToken);

  return sequelize.transaction(async (transaction) => {
    const [current] = await sequelize.query<SessionRow>(
      `SELECT ${SESSION_COLUMNS} FROM crm_auth_sessions WHERE refresh_hash = :hash LIMIT 1 FOR UPDATE`,
      { replacements: { hash }, type: QueryTypes.SELECT, transaction },
    );

    if (!current) {
      const [previous] = await sequelize.query<SessionRow>(
        `SELECT ${SESSION_COLUMNS} FROM crm_auth_sessions WHERE previous_hash = :hash LIMIT 1 FOR UPDATE`,
        { replacements: { hash }, type: QueryTypes.SELECT, transaction },
      );
      if (!previous) return { ok: false, reason: 'unknown' } as const;
      if (previous.revoked_at) return { ok: false, reason: 'revoked' } as const;
      if (Number(previous.in_grace) === 1) {
        return { ok: true, employeeId: previous.employee_id, sessionId: previous.id, refreshToken: null } as const;
      }
      await sequelize.query(
        `UPDATE crm_auth_sessions SET revoked_at = NOW(), revoked_reason = 'refresh_reuse' WHERE id = :id`,
        { replacements: { id: previous.id }, transaction },
      );
      console.warn(`[sessions] refresh token reuse detected; session ${previous.id} (employee ${previous.employee_id}) revoked`);
      return { ok: false, reason: 'reused', employeeId: previous.employee_id, sessionId: previous.id } as const;
    }

    if (current.revoked_at) return { ok: false, reason: 'revoked' } as const;
    if (Number(current.is_expired) === 1) {
      return { ok: false, reason: 'expired' } as const;
    }

    const next = newRefreshToken();
    // sql-safe: TTL values are numeric module constants
    await sequelize.query(
      `UPDATE crm_auth_sessions
       SET previous_hash = refresh_hash, refresh_hash = :nextHash, rotated_at = NOW(), last_used_at = NOW(),
           expires_at = LEAST(NOW() + INTERVAL ${REFRESH_IDLE_TTL_DAYS} DAY, absolute_expires_at),
           ip = COALESCE(:ip, ip), user_agent = COALESCE(:userAgent, user_agent)
       WHERE id = :id`,
      {
        replacements: {
          id: current.id,
          nextHash: hashToken(next),
          ip: (meta.ip || '').slice(0, 64) || null,
          userAgent: (meta.userAgent || '').slice(0, 255) || null,
        },
        transaction,
      },
    );
    return { ok: true, employeeId: current.employee_id, sessionId: current.id, refreshToken: next } as const;
  });
}

export async function revokeSessionByRefreshToken(refreshToken: string, reason = 'logout'): Promise<void> {
  if (!refreshToken) return;
  await ensureSessionsTable();
  const hash = hashToken(refreshToken);
  await sequelize.query(
    `UPDATE crm_auth_sessions SET revoked_at = NOW(), revoked_reason = :reason
     WHERE (refresh_hash = :hash OR previous_hash = :hash) AND revoked_at IS NULL`,
    { replacements: { hash, reason } },
  );
}

/** Signs an employee out everywhere (password change/reset, deactivation). */
export async function revokeAllSessionsForEmployee(employeeId: number, reason: string, exceptSessionId?: string): Promise<void> {
  await ensureSessionsTable();
  await sequelize.query(
    `UPDATE crm_auth_sessions SET revoked_at = NOW(), revoked_reason = :reason
     WHERE employee_id = :employeeId AND revoked_at IS NULL ${exceptSessionId ? 'AND id <> :exceptSessionId' : ''}`,
    { replacements: { employeeId, reason, exceptSessionId: exceptSessionId || null } },
  );
}

const cookieBase = {
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'lax' as const,
  path: '/',
};

export function setSessionCookies(response: NextResponse, accessToken: string, refreshToken: string | null): void {
  response.cookies.set(ACCESS_COOKIE, accessToken, { ...cookieBase, maxAge: ACCESS_TOKEN_TTL_SECONDS });
  if (refreshToken) {
    response.cookies.set(REFRESH_COOKIE, refreshToken, { ...cookieBase, maxAge: Math.floor(REFRESH_IDLE_TTL_MS / 1000) });
  }
}

export function clearSessionCookies(response: NextResponse): void {
  response.cookies.set(ACCESS_COOKIE, '', { ...cookieBase, maxAge: 0 });
  response.cookies.set(REFRESH_COOKIE, '', { ...cookieBase, maxAge: 0 });
}
