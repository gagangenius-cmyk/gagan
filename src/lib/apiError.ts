import { NextResponse } from 'next/server';

export function apiError(error: unknown, fallback = 'Request failed', status = 500) {
  const message = error instanceof Error ? error.message : fallback;
  console.error(fallback, error);
  return NextResponse.json({ success: false, error: fallback, ...(process.env.NODE_ENV === 'development' ? { detail: message } : {}) }, { status });
}

// Database/driver errors describe our schema (SQL text, table and column
// names, constraint names) - useful to an attacker, useless to a user.
const isInternalError = (error: unknown): boolean => {
  if (!(error instanceof Error)) return true;
  const e = error as Error & { code?: unknown; sql?: unknown; original?: unknown; parent?: unknown };
  if (e.name?.startsWith('Sequelize')) return true;
  if (e.sql || e.original || e.parent) return true;
  if (typeof e.code === 'string' && /^(ER_|ECONN|ETIMEDOUT|ENOTFOUND|EPIPE|PROTOCOL_)/.test(e.code)) return true;
  return /\b(SQL|ER_[A-Z_]+|Unknown column|syntax|Duplicate entry|foreign key|ECONNREFUSED|Table '.*' doesn't exist)\b/i.test(e.message);
};

/**
 * Message that is safe to send to the browser: a thrown validation/business
 * error's own message (e.g. "This client is not fully verified yet") passes
 * through, but database/driver errors are replaced with `fallback`. In
 * development the real message is always returned to ease debugging.
 */
export function safeErrorMessage(error: unknown, fallback = 'Request failed'): string {
  if (process.env.NODE_ENV === 'development') {
    return error instanceof Error ? error.message : fallback;
  }
  if (isInternalError(error)) return fallback;
  return (error as Error).message || fallback;
}

export function invalidRequest(error: string) {
  return NextResponse.json({ success: false, error }, { status: 400 });
}
